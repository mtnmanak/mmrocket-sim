// ESLint flat config for the whole monorepo.
//
// WHY THIS EXISTS. Ten `// eslint-disable-next-line` comments were sitting in the
// source — seven in src/App.tsx, one in src/components/StatTiles.tsx, two in
// src/services/lemivSweep.test.ts — with NO ESLint installed anywhere in the repo.
// They read as deliberate, reviewed overrides of rules that no tool would ever
// apply. The react-hooks/exhaustive-deps ones sit over effects and memos;
// the failure they invite is a new effect that copies a
// neighbour's `[physicsKey]` dep array, keeps a stale `launch` closure, and quietly
// simulates the PREVIOUS pad conditions while looking reviewed.
//
// WHY THE RULE SET IS SMALL. `npm run lint` is a deploy gate here — a push to main
// IS the production deploy — and a config that prints hundreds of errors on day one
// gets switched off. Everything below was run against this tree before being turned
// on, and every deviation from the recommended sets names the sites that forced it.
//
// Deliberately NOT enabled, with the measured reason:
//   - the type-aware typescript-eslint CONFIGS (recommendedTypeChecked and up):
//     fourteen type-aware RULES are on, in their own block below, each at 0 hits
//     in shipped source when it went on; recommendedTypeCheckedOnly would add
//     11 more, not all of them measured here. Both figures are recounted from
//     the installed typescript-eslint by
//     packages/app/scripts/eslint-config.guards.test.mjs
//   - @typescript-eslint/no-non-null-assertion: 13,650 hits (1,425 outside tests) on
//     2026-10-17, up from 4,433 / 631 on 2026-09-23 and 2,902 / 576 on 2026-09-08 as the suites grew; load-bearing
//     under the base tsconfig's noUncheckedIndexedAccess. The figure read "~284"
//     until 2026-09-08, which was 10x low — a reader sizing the cleanup off it would
//     have budgeted an afternoon for a week. It only grows; re-measure before acting
//     on it: npx eslint . --rule '{"@typescript-eslint/no-non-null-assertion":"error"}'
//   - the React-Compiler rules shipped in eslint-plugin-react-hooks v6/v7
//     (set-state-in-effect, purity, immutability, …): only rules-of-hooks and
//     exhaustive-deps are wired up, because those are the two the source already
//     writes suppression comments for
//   - react-refresh/only-export-components: modules deliberately export both a
//     component and its helpers so the helpers can be unit-tested. Re-measure
//     the affected modules before enabling this rule (reviewed 2026-11-19).
//   - four jsx-a11y recommended rules: deliberate interaction patterns still
//     report hits; the app-only block below records the measured exceptions.
//   - Prettier: it would rewrite every line and wreck `git blame` on a history this
//     project reads constantly (the CHANGELOG and the audits cite commits)
// (tsconfig.base.json records the one compiler flag declined the same way,
// exactOptionalPropertyTypes.)
//
// TEST FILE NAMES, going forward (audit 2026-09-22; also in README.md):
// `<module>.<aspect>.test.ts` beside the module, `.tsx` when the test renders JSX —
// FinPointsEditor.pointer.test.tsx tests FinPointsEditor.tsx's pointer handling.
// A name whose first segment names no module beside it makes finding a module's
// tests a grep: 33 of the 197 files in packages/app/src did on 2026-09-22. They
// keep their names; renaming buys churn in `git log` and nothing else. A test of
// something that is not a module is named for what it checks: shipped data
// (packages/app/scripts/preset-density.test.mjs), the dependency tree
// (scripts/dependencies.threeTypes.test.mjs reads package-lock.json), and this
// config, whose guard is scripts/eslint-config.guards.test.mjs — not
// eslint.config.*, because the test exclude drops `eslint.config.*` with the other
// tools' config names (vitest 2's default list, kept in packages/app/vite.config.ts).
//
// The file extension is .mjs because the root package.json has no "type": "module".

import js from '@eslint/js';
import { includeIgnoreFile } from 'eslint/config';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import globals from 'globals';
import { builtinModules } from 'node:module';
import { fileURLToPath } from 'node:url';
import { gitInfoExclude } from './scripts/git-info-exclude.mjs';

// `typeof <member> === 'number'` (or `!==`, `==`, `!=`; `x?.[k]` too): true of
// NaN and of ±Infinity. The source rules below check standalone comparisons
// and comparisons used inside logical expressions.
const TYPEOF_NUMBER = 'BinaryExpression[operator=/^[!=]==?$/]:matches('
  + "[left.operator='typeof'][left.argument.type=/^(MemberExpression|ChainExpression)$/][right.value='number'], "
  + "[right.operator='typeof'][right.argument.type=/^(MemberExpression|ChainExpression)$/][left.value='number'])";
// Shape 1: standing on its own — the whole test of a conditional or an `if`,
// a value, a return, an arrow body — rather than one operand of `&&` / `||`.
const LONE_TYPEOF_NUMBER = `${TYPEOF_NUMBER}:not(LogicalExpression > BinaryExpression)`;
// Keep this option when App.tsx adds its own no-restricted-syntax entries.
const LONE_NUMBER_READ_RESTRICTION = {
  selector: LONE_TYPEOF_NUMBER,
  message: 'typeof-number accepts NaN and Infinity (typeof NaN is "number"), which the kernel reads '
    + 'as absent. Read the field with num / numOpt / numOrNull from tree/nodeNum.ts.',
};

// Give equivalent static field spellings the same key. Comparisons involving
// a call or a computed expression with side effects cannot establish a guard.
function fieldPath(node) {
  if (node.type === 'Identifier') return ['identifier', node.name];
  if (node.type === 'ThisExpression') return ['this'];
  if (['ChainExpression', 'TSAsExpression', 'TSTypeAssertion', 'TSNonNullExpression'].includes(node.type)) {
    return fieldPath(node.expression);
  }
  if (node.type !== 'MemberExpression') return null;
  const object = fieldPath(node.object);
  if (object === null) return null;
  if (!node.computed && node.property.type === 'Identifier') return [object, node.property.name];
  if (node.computed && node.property.type === 'Literal') return [object, String(node.property.value)];
  const property = fieldPath(node.property);
  return property === null ? null : [object, 'computed', property];
}
function fieldKey(node) {
  const path = fieldPath(node);
  return path === null ? null : JSON.stringify(path);
}

function usesGlobalNumber(node, sourceCode) {
  if (node.type !== 'Identifier' || node.name !== 'Number') return false;
  for (let scope = sourceCode.getScope(node); scope; scope = scope.upper) {
    const binding = scope.set.get('Number');
    if (binding) return binding.defs.length === 0;
  }
  return true;
}

// A bound or the global Number.isFinite/isInteger on this field is false for NaN.
// AND needs either side to force false, while OR needs both (and vice versa
// for true). Calls and callbacks are barriers other than the two Number checks.
// This checks the condition's result for NaN. It does not track reads that run
// before a later finite check in the same condition.
function forcesNaNResult(node, field, wanted, sourceCode) {
  if (node.type === 'UnaryExpression' && node.operator === '!') {
    return forcesNaNResult(node.argument, field, !wanted, sourceCode);
  }
  if (node.type === 'LogicalExpression' && node.operator !== '??') {
    const left = forcesNaNResult(node.left, field, wanted, sourceCode);
    const right = forcesNaNResult(node.right, field, wanted, sourceCode);
    return (node.operator === '||') === wanted ? left || right : left && right;
  }
  if (wanted) return false;
  if (node.type === 'BinaryExpression' && /^[<>]=?$/.test(node.operator)) {
    return fieldKey(node.left) === field || fieldKey(node.right) === field;
  }
  return node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && !node.callee.computed
    && /^is(Finite|Integer)$/.test(node.callee.property.name) && usesGlobalNumber(node.callee.object, sourceCode)
    && node.arguments.length > 0 && fieldKey(node.arguments[0]) === field;
}

const compoundNumberGuard = {
  create(context) {
    return {
      [`LogicalExpression > ${TYPEOF_NUMBER}`](node) {
        const typeofOperand = node.left.operator === 'typeof' ? node.left : node.right;
        const field = fieldKey(typeofOperand.argument);
        let condition = node.parent;
        let rejects = node.operator.startsWith('!');
        // Parentheses do not create AST nodes. Each enclosing ! flips the
        // result the full condition must force for NaN.
        while (condition.parent?.type === 'LogicalExpression'
          || (condition.parent?.type === 'UnaryExpression' && condition.parent.operator === '!')) {
          condition = condition.parent;
          if (condition.type === 'UnaryExpression') rejects = !rejects;
        }
        if (field !== null && forcesNaNResult(condition, field, rejects, context.sourceCode)) return;
        context.report({
          node,
          message: 'This compound test can let NaN through. Check the same field on every path, '
            + 'or use num / numOpt / numOrNull from tree/nodeNum.ts.',
        });
      },
    };
  },
};

/**
 * The pure-JS XML parser is for Node and Workers only (headless step 2,
 * 2026-10-01). Shared by the src/** block and App.tsx's own block, because a
 * later no-restricted-imports entry replaces an earlier one for the same file.
 */
// Named exports and test-only helpers stay separate from shipped modules
// (audit 2026-10-11, lint delta items 1-2).
const NAMED_EXPORT_RESTRICTION = { selector: 'ExportDefaultDeclaration', message: 'named exports only' };
const TEST_SUPPORT_RESTRICTION = {
  group: ['**/*.testSupport', '**/*.testSupport.*'],
  message: 'Test support belongs in tests, never in shipped source.',
};

function restrictDynamicImport(pattern, message) {
  // esquery requires slash characters inside selector regexes to use a Unicode escape.
  const source = pattern.source.replace(/\\?\//g, '\\u002f');
  const value = `/${source}/${pattern.flags}`;
  return {
    selector: `ImportExpression:matches([source.type='Literal'][source.value=${value}], `
      + `[source.type='TemplateLiteral'][source.expressions.length=0][source.quasis.length=1][source.quasis.0.value.cooked=${value}])`,
    message,
  };
}

const NODE_BUILTIN_SPECIFIER = `^(?:node:|(?:${builtinModules.join('|')})$)`;
const NODE_BUILTIN_MESSAGE = 'Use browser or Worker APIs in shipped source. Node builtins belong in Node tests and scripts.';
const NODE_BUILTIN_IMPORT = { regex: NODE_BUILTIN_SPECIFIER, caseSensitive: true, message: NODE_BUILTIN_MESSAGE };
const NODE_BUILTIN_DYNAMIC_IMPORT = restrictDynamicImport(new RegExp(NODE_BUILTIN_SPECIFIER), NODE_BUILTIN_MESSAGE);
const DUAL_USE_NODE_BUILTIN_MESSAGE = 'This module also ships to browsers. Keep Node code in a sibling script.';

const JS_XML_PARSER_RESTRICTION = {
  group: ['saxes', 'saxes/**', '@xmldom/*', 'css-select', 'css-select/**',
    '**/xmlParseJs', '**/xmlParseJs.*', '**/xmlParseParity', '**/xmlParseParity.*',
    '**/headless', '**/headless.*', '**/headless/**'],
  message: 'The JS XML parser is for Node and Workers only: the browser parses with its native DOMParser '
    + 'through services/xmlParse.ts. A non-browser ENTRY installs it with setXmlParser(jsXmlParser); '
    + 'nothing the app ships may import it, its packages, or the test-only parity cases.',
};
const TEST_SUPPORT_DYNAMIC_IMPORT = restrictDynamicImport(
  /(?:^|\/)[^/]*\.testSupport(?:\.[^/]*)?$/i, TEST_SUPPORT_RESTRICTION.message);
const JS_XML_PARSER_DYNAMIC_IMPORT = restrictDynamicImport(
  /^(?:saxes|@xmldom\/[^/]+|css-select)(?:\/|$)|(?:^|\/)(?:xmlParse(?:Js|Parity)(?:\.[^/]*)?$|headless(?:\.[^/]*)?(?:\/|$))/i,
  JS_XML_PARSER_RESTRICTION.message);
const BROWSER_GLOBAL_RESTRICTIONS = ['error',
  ...['process', 'Buffer', 'require', '__dirname', '__filename', 'global', 'setImmediate']
    .map((name) => ({ name, message: `${name} is Node-only: it does not exist in the browser this source ships to.` })),
  { name: 'isNaN', message: 'Global isNaN coerces its argument. Use Number.isNaN, or num/numOrNull (tree/nodeNum.ts).' },
  { name: 'isFinite', message: "Global isFinite coerces its argument (isFinite('') is true). Use Number.isFinite." },
];

export default tseslint.config(
  {
    // A suppression that suppresses nothing reads to a reviewer as a decision
    // that was made, and 5 of the 13 in this tree had already rotted into that
    // by 2026-09-08 — the config exists BECAUSE ten disables sat honouring no
    // linter for months. Flat config defaults this to 'warn'; as an error the
    // count cannot climb again. The five stale ones were deleted in the same
    // commit that turned this on.
    linterOptions: { reportUnusedDisableDirectives: 'error' },
  },
  {
    ignores: [
      '**/dist/**',
      '**/.wrangler/**', // generated local Worker bundles, caches and configuration
      '**/node_modules/**',
      'packages/engine/vendor/**', // TeaVM-compiled kernel artifact — generated, never hand-edited
      'packages/app/src/vendor/bp-calculator/engine.mjs', // copied from the BP Calculator by scripts/sync-bp-engine.mjs
      'packages/app/src/data/userGuide.ts', // generated by scripts/build-user-guide.mjs from user-guide.md
      'engine-java/**', // Java kernel and its own build scripts; carved sources are never edited
      'validation/**', // published-data harness, run by hand, not part of any gate
      '**/*.d.ts',
      '**/*.d.mts', // else triple-slash/no-undef noise on src/vite-env.d.ts and scripts/manufacturers.d.mts
    ],
  },
  // Everything .gitignore keeps out of the repo, read from .gitignore itself.
  // Flat config does not read that file, and the folders it lists are where the
  // local-only work lives (docs/, .claude/, .playwright-mcp/, .gemini-inputs/),
  // so a lint from the root reached 51 local-only scripts on the laptop and the
  // pre-push `npm run lint -- --max-warnings 0` failed with 239 errors that CI,
  // a fresh clone, never sees (audit 2026-09-30). Read rather than copied here,
  // so a folder added to .gitignore later is out of the lint the same day
  // (packages/app/scripts/eslint-config.guards.test.mjs probes every one). It
  // drops nothing CI lints: no tracked file matches .gitignore, which
  // `git ls-files -ci --exclude-standard` shows by printing nothing.
  includeIgnoreFile(fileURLToPath(new URL('.gitignore', import.meta.url))),
  // And what .git/info/exclude keeps out, the same way (audit 2026-10-17, O-1). Local-only work folders listed
  // there and not in .gitignore (.b10/ and its siblings) put 30 no-undef errors from .b10/fly/*.mjs into the local
  // `npm run lint -- --max-warnings 0` on the laptop, a gate CI's fresh clone always passed. The file is absent in a
  // worktree (its .git is a file) and holds only comments in CI's checkout, so it is read only when it exists. It
  // drops nothing CI lints: `git ls-files -ci --exclude-standard`, which applies this file too, prints nothing.
  ...(gitInfoExclude(fileURLToPath(new URL('.', import.meta.url)))
    ? [includeIgnoreFile(gitInfoExclude(fileURLToPath(new URL('.', import.meta.url))))]
    : []),

  js.configs.recommended,
  ...tseslint.configs.recommended,

  {
    // Tier 0 row 56 (2026-10-04): 26 recommended rules measured at zero hits,
    // plus label-has-associated-control after recognizing NumField's input
    // and explicitly associating the density-altitude label with its output.
    // Preserve the preset's options, including its intentionally off rules.
    files: ['packages/app/**/*.{ts,tsx}'],
    plugins: { 'jsx-a11y': jsxA11y },
    rules: {
      ...jsxA11y.configs.recommended.rules,
      'jsx-a11y/label-has-associated-control': ['error', { controlComponents: ['NumField'] }],
      // 14 hits: dialog-card / tree-action propagation guards and GuideDialog's
      // delegated anchor clicks. Keyboard behavior belongs to their descendants.
      'jsx-a11y/click-events-have-key-events': 'off',
      // 14 hits: the dialog cards and delegated guide clicks above, plus the
      // stats readout's keyboard movement. Two hits are useDialog test fixtures.
      'jsx-a11y/no-noninteractive-element-interactions': 'off',
      // 5 hits: four named scroll regions (ComparisonChart, ConfigPanel,
      // GuideDialog, WindProfile) and the arrow-key-movable stats readout.
      'jsx-a11y/no-noninteractive-tabindex': 'off',
      // 1 hit: ComponentTree's tree-actions span stops button clicks bubbling.
      'jsx-a11y/no-static-element-interactions': 'off',
      // The plugin cannot inspect clickable()/rove() prop spreads; their
      // keyboard and focus tests remain necessary even with this lint gate.
    },
  },

  {
    // Unused declarations, everywhere, one rule. The base rule is off because the
    // typescript-eslint one is the only one that understands `import type` — the live
    // example is tree/treeModel.ts's type-only import of ComponentType. `^_` opt-outs
    // match the convention already in the source (15 underscore-prefixed params).
    // ignoreRestSiblings is explicit rather than left to the default, which flipped to
    // false somewhere in typescript-eslint 8: `const { id, children, ...rest } = node`
    // is the omit idiom this codebase strips ids with (services/orkFile.test.ts's
    // stripIds; scripts/manufacturers.test.mjs's "did not silently collapse two
    // different parts" check), and naming a field in order to DROP it is a
    // use of that name, not dead code.
    rules: {
      'no-unused-vars': 'off',
      '@typescript-eslint/no-import-type-side-effects': 'error',
      '@typescript-eslint/no-unused-vars': ['error', {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrors: 'none',
        ignoreRestSiblings: true,
      }],
    },
  },

  {
    // ─── Four rules from the recommended sets, retuned against measured sites ───
    //
    // These fire ONLY on code that is deliberate here. Each is documented rather than
    // silently dropped so the next person can see what was checked.
    rules: {
      // 3 hits, all the same thing: a literal U+FEFF inside a regex that strips a BOM
      // from imported file text (the three readers: orkFile.ts importOrk,
      // rasaeroFile.ts importCdx1, rocksimFile.ts importRkt). skipRegExps keeps the
      // rule's real value — a stray non-breaking space in code — without outlawing the
      // character we exist to remove.
      'no-irregular-whitespace': ['error', { skipRegExps: true }],

      // 2 hits (prefs/PrefsContext.tsx's `ok` in the preference writer,
      // services/saveFile.ts's `handle` in saveFile), both the same shape: a defensive
      // initialiser before a try/catch that assigns in both branches. Removing the
      // initialiser is what the rule asks for and is strictly worse — `let handle:
      // FsFileHandle | null = null` is the declaration that gives the variable its type.
      'no-useless-assignment': 'off',

      // 4 hits, each matching a control character on purpose: three in
      // scripts/build-user-guide.mjs's inline(), which uses \x00 and \x01 as
      // sentinels while splitting the user guide, and services/textFold.ts's BREAKS,
      // which folds the \x1c-\x1e separators Python's splitlines() reads as line ends.
      'no-control-regex': 'off',

      // Was a warning over 2 deliberate rethrows (shareLink's decodeShareFragment and
      // thrustcurve's download deadline): Chromium reports a corrupt deflate stream and
      // a stalled body read with messages that name the wrong condition, so the rethrow
      // replaces the MESSAGE. Both now keep the original as `cause` (2026-09-22, pinned
      // by their tests), so the rule costs nothing and refuses the next one.
      'preserve-caught-error': 'error',

      // 4 hits, and 3 are one member of a group of siblings declared together where the
      // others ARE reassigned: tree/solidMesh.ts extrudePolygon's `a` (beside b and c,
      // which the winding-order swap reassigns) and tree/finOutline.ts relativeCcw's
      // dx2/dy2 (beside dpx/dpy/ccw, in a line-for-line transcription of
      // java.awt.geom.Line2D.relativeCCW that is meant to diff against its Java
      // source). Splitting such a group by which member a later branch happens to touch
      // reads worse than the uniform `let`. The fourth is a test's `open`
      // (components/useDialog.test.tsx).
      'prefer-const': 'off',
    },
  },

  {
    // ─── Browser-shipped source ───
    // globals.browser only. That alone does NOT refuse a bare `process` or
    // `require` in .ts: typescript-eslint switches no-undef off there, leaving
    // undefined names to tsc — and packages/engine's tsconfig still sees
    // @types/node. no-restricted-globals below is what makes one a lint error
    // rather than a runtime crash for a user, in both packages.
    files: ['packages/*/src/**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.browser },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { 'react-hooks': reactHooks, mmr: { rules: { 'compound-number-guard': compoundNumberGuard } } },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      // WARN in an editor, but CI runs with --max-warnings 0 (2026-09-22), so a new
      // stale dep array fails the deploy exactly as an error would. The count had sat
      // AT its old ceiling of 8, where one push could clear an old warning, add a real
      // stale closure and stay green. The deliberate exceptions (35 on 2026-10-17, 27 on 2026-09-23:
      // `git grep -c "eslint-disable.*exhaustive-deps" -- packages`) each carry a
      // written reason after `--`, and reportUnusedDisableDirectives above fails any
      // that stops suppressing something.
      'react-hooks/exhaustive-deps': 'warn',
      // The free half of the 2026-09-08 audit's recommendation: all three were
      // MEASURED at zero violations against this tree before being turned on, so
      // each costs nothing today and refuses the next instance. no-explicit-any
      // locks in a genuinely any-free codebase (zero `as any`, zero `: any` and
      // zero tsc-suppression comments, counted the same day). eqeqeq needs the
      // null:'ignore' option
      // to be free — all 105 loose comparisons here are the deliberate `== null`
      // idiom, and plain eqeqeq reports every one of them.
      '@typescript-eslint/no-explicit-any': 'error',
      'no-var': 'error',
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      // Thousands of non-null assertions, load-bearing under noUncheckedIndexedAccess.
      // The header carries the measured count and the command that re-measures it.
      '@typescript-eslint/no-non-null-assertion': 'off',
      // console.log in shipped code is a leak. warn/error survive because the app
      // reports engine failures through them, and debug because engine/kernelLogSink.ts
      // echoes the TeaVM kernel's stdout there behind an explicit opt-in flag.
      'no-console': ['error', { allow: ['warn', 'error', 'debug'] }],

      // Node-only globals. typescript-eslint turns no-undef off for .ts, and tsc
      // accepted them while @types/node was visible to the program — as it still
      // is to packages/engine/src; packages/app's shipped source lost it in the
      // 2026-09-22 tsconfig split (packages/app/tsconfig.json). So
      // `Buffer.from(...)` passed typecheck, lint and the (Node-run) tests, then
      // threw ReferenceError in a user's browser — and `process.env.X` read
      // undefined there (Vite rewrites `process.env` to `{}`) while the tests read
      // the real value. isNaN/isFinite coerce (isFinite('') is true), where every
      // number reader here is Number.isFinite by design (tree/nodeNum.ts).
      // 0 hits in shipped source (2026-09-22, audit Step A); the tests block below
      // turns it off, because tests DO run under Node.
      'no-restricted-globals': BROWSER_GLOBAL_RESTRICTIONS,
      // The rest of Step A, each measured at 0 hits in shipped source the same
      // day, so each is a pure ratchet. The one test-side hit is no-new-func in
      // src/tree/cluster.test.ts, which evaluates the carved Java source's own
      // constant expressions and carries a reasoned suppression. The rules: code
      // from a string (eval, new Function, a string handed to setTimeout);
      // parseInt without a radix; x !== x as a NaN test; a loop that can only
      // run once; a map/filter callback that forgets to return; throwing a
      // non-Error (no stack, no `cause`); for-in without an own-property guard
      // (the prototype-key class services/xmlUtil.ts lookupTable closes);
      // assignment hidden in a return or a comma expression; a = b = c; labels;
      // arguments.caller; extending a built-in prototype; new Number/String/Boolean.
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      radix: 'error',
      'no-self-compare': 'error',
      'no-unreachable-loop': 'error',
      'array-callback-return': 'error',
      'no-throw-literal': 'error',
      'guard-for-in': 'error',
      'no-return-assign': 'error',
      'no-sequences': 'error',
      'no-multi-assign': 'error',
      'no-labels': 'error',
      'no-caller': 'error',
      'no-extend-native': 'error',
      'no-new-wrappers': 'error',

      // A number read off a node, a catalogue row or a file through
      // `typeof x[k] === 'number'` (LONE_TYPEOF_NUMBER and
      // compoundNumberGuard, top of file). `typeof NaN` is 'number', so
      // the test passes a NaN or an infinite field on as a number — into a
      // saved .ork/.rkt, a cut file, the kernel document engineTree builds, a
      // recommendation, a view — where the kernel itself reads it as ABSENT
      // (JSON.stringify sends null, and ComponentFactory falls back).
      // tree/nodeNum.ts is the one reader (Number.isFinite).
      //
      // How it got to 0. 2026-09-22: fourteen private reader FUNCTIONS folded
      // into nodeNum, and this went on for the reader shape. 2026-09-23 (C3a):
      // the 32 inline reads in the five design-file writers and cut-file
      // exports, under a block of their own. 2026-09-23 (audit row 522): every
      // other one in src, and this replaced both — 54 lone tests, counted with
      // this selector: 46 in shipped source (PropertyPanel 12, treeModel 12,
      // recoverySizing 8, App 4, statedLaunchWeight 2, and componentTable,
      // finAlign, importApply, scaleRocket, simStore, solidContext, solidMesh
      // and useNozzleFollow one each), 4 the writer block's condition-only
      // selector had missed (rocksimFile: two override flags that still wrote
      // <KnownMass>NaN</KnownMass>, a `!==` test, a `parent?.[k]` read), and 4
      // in tests. Each now reads through nodeNum with the fallback it had for
      // an absent value, or — where nodeNum cannot take the object (an
      // interface: importApply's configuration, simStore's run) — through a
      // Number.isFinite test (and rasaeroFile.test asserts on every radius
      // present, so a NaN fails it). Every corpus design opens, lowers to the
      // kernel, sizes, tabulates, exports and renders its property panels
      // byte-identically, since only a non-finite field reads differently.
      //
      // The compound shape, from the review of row 522. The lone rule let
      // every && / || operand through, and 15 of main's compound lines in
      // shipped source were exactly this defect, converted by hand in row 522
      // (PropertyPanel 5, buildAllowance 2, treeModel 2, and componentTable,
      // presets, recoverySizing, ScaleDialog, solidContext and solidMesh) —
      // a revert of any of them passed lint. compoundNumberGuard reports
      // all 15 on main's source; on row 522's own tree it found 31 more
      // typeof tests on 24 lines. Converted, as design numbers (12 lines):
      // rocksimFile's base-extension fold, where a NaN override still split
      // the extension out of <BaseExtensionLen> on export, orkFile's
      // keep-the-mark, and nine lines in tests. Kept, each with a disable
      // comment giving its reason at the site (12 lines): the pad-mass
      // records (configSync, padMassReconcile — hardwareMass refuses a
      // non-finite weighing before any arithmetic), the load clamp
      // (sanitize), the scaler's pass-through (scaleRocket), a test's leaf
      // enumerator (scaleRocket.test), the null tests in orkFile's launch
      // reader and the weather chip, the stat chip's position and a set-key
      // count.
      //
      // Tests are included (they read nodes too), and so is packages/engine/src
      // (0 hits; there, test Number.isFinite). NOT matched, on purpose:
      //  - a compound test that rejects NaN for the same field on every path.
      //    A one-sided bound can still let Infinity through.
      //  - `typeof v === 'number'` on a plain variable, which is as often a
      //    union discriminator (`number | undefined`, `RktTrigger | number`)
      //    as a field read. The field reads among them went through nodeNum
      //    too (canopyVent's diameter, rocksimFile's shape parameter, the
      //    panel's field value); what is left is a discriminator, the load
      //    clamp's walk (sanitize), or a value validated where it was set.
      'no-restricted-syntax': ['error', LONE_NUMBER_READ_RESTRICTION, NAMED_EXPORT_RESTRICTION],
      'mmr/compound-number-guard': 'error',
    },
  },

  {
    files: ['packages/{api,app,engine}/src/**/*.{ts,tsx,mts}'],
    ignores: ['**/*.test.*', '**/*.testSupport.*'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [NODE_BUILTIN_IMPORT] }],
      'no-restricted-syntax': ['error', LONE_NUMBER_READ_RESTRICTION, NAMED_EXPORT_RESTRICTION, NODE_BUILTIN_DYNAMIC_IMPORT],
    },
  },

  {
    files: ['packages/{api,app,engine}/src/**/*.{js,mjs}'],
    ignores: ['**/*.test.*', '**/*.testSupport.*'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [NODE_BUILTIN_IMPORT, TEST_SUPPORT_RESTRICTION] }],
      'no-restricted-syntax': ['error', NODE_BUILTIN_DYNAMIC_IMPORT, NAMED_EXPORT_RESTRICTION, TEST_SUPPORT_DYNAMIC_IMPORT],
    },
  },
  {
    files: ['packages/app/src/**/*.{js,mjs}'],
    ignores: ['**/*.test.*', '**/*.testSupport.*', 'packages/app/src/headless/**'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [NODE_BUILTIN_IMPORT, TEST_SUPPORT_RESTRICTION, JS_XML_PARSER_RESTRICTION] }],
      'no-restricted-syntax': ['error', NODE_BUILTIN_DYNAMIC_IMPORT, NAMED_EXPORT_RESTRICTION,
        TEST_SUPPORT_DYNAMIC_IMPORT, JS_XML_PARSER_DYNAMIC_IMPORT],
      'no-restricted-globals': BROWSER_GLOBAL_RESTRICTIONS,
    },
  },

  {
    // App.tsx's `markSaved` (hooks/useDesignDirty.ts) clears the unsaved-work
    // guard, so every place that names it is a place the Open prompt and ✕ New's
    // question can be silenced. Three may: a .ork save, an import and ✕ New —
    // each carries a disable with its reason, and reportUnusedDisableDirectives
    // fails any that stops suppressing a site. Any other reference (a call, a
    // hand-off to a child or a hook, a rename) is an error here. WHY LINT: a new
    // mark is an absence no behavioural test can see unless it drives that
    // action. App.save.test.tsx presses every Save As / Export entry and the
    // flight actions; a mark on Launch passed every test before those
    // were added, and one on the weather dialog's Apply, which no App test
    // presses, still does (AUDIT row 477, review of its fix — the count over
    // App.tsx's text in savedMarkSites.test.ts had been removed). The
    // shorthand destructuring from useDesignDirty is where App takes it, so it
    // is not a site. This block's no-restricted-syntax REPLACES the typeof-number
    // block's options for App.tsx, so it carries them along.
    files: ['packages/app/src/App.tsx'],
    rules: {
      // THE LAUNCH IS ONE PATH (2026-10-01). The Launch button flies through
      // services/simulateDesign.ts's flyBuiltDesign, which the headless Launch
      // (simulateDesign, simulateFile) calls too, and App.simulate.test.tsx
      // holds the two to the same bytes. A flyLaunch or buildSimRun imported
      // back into App would let the button grow a second copy that test cannot
      // see. The re-fly paths (reflyRun) are not the Launch and stay importable.
      // A namespace import is refused too; a dynamic import() is not seen.
      'no-restricted-imports': ['error', {
        paths: [
          {
            name: './services/flightRunner.js',
            importNames: ['flyLaunch'],
            message: 'The Launch is services/simulateDesign.ts flyBuiltDesign, so a headless caller flies what the '
              + 'button flies. Call that, not flyLaunch.',
          },
          {
            name: './services/simReport.js',
            importNames: ['buildSimRun'],
            message: 'A Launch run is built inside services/simulateDesign.ts flyBuiltDesign, the one path the '
              + 'button and the headless Launch share. Call that, not buildSimRun.',
          },
        ],
        // The JS XML parser's rule, which the src/** block below applies to
        // every other browser file: that block skips App.tsx (it would replace
        // this one), so App carries it here.
        patterns: [JS_XML_PARSER_RESTRICTION, TEST_SUPPORT_RESTRICTION, NODE_BUILTIN_IMPORT],
      }],
      'no-restricted-syntax': ['error', LONE_NUMBER_READ_RESTRICTION, NAMED_EXPORT_RESTRICTION, NODE_BUILTIN_DYNAMIC_IMPORT, {
        selector: "Identifier[name='markSaved']:not(ObjectPattern > Property[shorthand=true] > Identifier)",
        message: 'markSaved clears the unsaved-work guard, so the next Open or ✕ New discards without asking. '
          + 'Only a full-fidelity save (.ork), an import and ✕ New may mark; a new site needs '
          + '`// eslint-disable-next-line no-restricted-syntax -- <why this action may mark>`.',
      }],
    },
  },

  {
    // ─── Type-aware rules (audit 2026-09-22, Step C) ───
    // The failures a syntax-only lint cannot see, because they turn on a TYPE:
    //   no-floating-promises   an async call nobody awaits or catches. A
    //                          rejection there is a button that silently does
    //                          nothing — the defect the 2026-09-22 audit found in
    //                          the STL/print-pack and image exports.
    //   no-misused-promises    an async function handed to something that ignores
    //                          its promise (an onClick). JSX attributes stay
    //                          CHECKED: `() => { void f(); }` is the marker that
    //                          says f reports its own failures, and the one
    //                          handler that is written inline carries a reasoned
    //                          disable (PropertyPanel's print export).
    //   await-thenable, only-throw-error, restrict-plus-operands   free (0 hits).
    //   switch-exhaustiveness-check   a switch over a union that neither lists
    //                          every member nor has a default. The two it found
    //                          were benign; orkFile's emitNode now LISTS 'stage'
    //                          rather than taking a default, so a component type
    //                          added later fails here instead of silently
    //                          dropping out of saved .ork files.
    // Measured 2026-09-22 at 3918947 + this package: 3 floating, 4 misused and
    // 2 non-exhaustive, all fixed first (the audit's a7756c5 counts were 6/4/2;
    // two App.tsx sites had been fixed since).
    //
    // COST: the parser now builds a TypeScript program per project. `npx eslint .`
    // went from 7.6 s to 20.1 s here (median of three, same machine and tree; a
    // cold first run took 34.6 s) — about 2.6x, the ratio the audit measured at
    // a7756c5 (4.9 s to 12.6 s). These rules read the engine's types from its
    // built dist/index.d.ts; WITHOUT that build every engine import is an
    // error type and they see less (measured 2026-09-30: a switch over the
    // engine's IgnitionEvent that misses four cases fails lint warm and passes
    // cold). So `npm run lint` builds the engine first; a bare `npx eslint`
    // does not. Each file's program is its own tsconfig project: tsconfig.app or
    // tsconfig.test in packages/app, tsconfig.build or tsconfig.test in
    // packages/engine (each package's tsconfig.json says why).
    files: ['packages/*/src/**/*.{ts,tsx}'],
    languageOptions: {
      // Not import.meta.dirname, which needs Node 20.11: written when the README
      // promised 20. The floor now is package.json's engines.node, the range the
      // toolchain supports (packages/app/scripts/dependencies.nodeEngines.test.mjs).
      parserOptions: { projectService: true, tsconfigRootDir: fileURLToPath(new URL('.', import.meta.url)) },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/only-throw-error': 'error',
      // only-throw-error is no-throw-literal with the type information to see
      // through a variable; running both reports one throw twice.
      'no-throw-literal': 'off',
      '@typescript-eslint/restrict-plus-operands': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': ['error', { considerDefaultExhaustiveForUnions: true }],
      // Six more (audit 2026-09-30, Step A), each measured at 0 hits in both
      // packages' shipped source the same day, so each only refuses the next
      // one: `delete` on an array element (a hole, length unchanged); for-in
      // over an array (string keys, inherited ones included); a promise
      // rejected with a non-Error (no stack, no `cause`); `void` on an
      // expression that is already void; a union or intersection naming the
      // same type twice; and an `async` function with no `await`, which turns
      // a synchronous throw into a rejection somebody has to catch.
      // require-await had 289 hits in tests, nearly all an async signature kept
      // on purpose: 175 `act(async () => …)` calls, whose async form is what
      // makes act flush, and stubs standing in for an async dependency (a
      // fetch, a curve or nozzle lookup), which must return a promise. Only 18
      // were test or hook callbacks. So the tests block turns that one off.
      '@typescript-eslint/no-array-delete': 'error',
      '@typescript-eslint/no-for-in-array': 'error',
      '@typescript-eslint/prefer-promise-reject-errors': 'error',
      '@typescript-eslint/no-meaningless-void-operator': 'error',
      '@typescript-eslint/no-duplicate-type-constituents': 'error',
      '@typescript-eslint/require-await': 'error',
      // Step B (audit 2026-09-30): a union member another member swallows,
      // which reads as a constraint and is none. 9 hits on 2026-10-01, 7 in
      // shipped source and 2 in tests, all fixed first: five `string | 'stage'`
      // parent ids (ComponentTree, addComponent, treeModel's addChild), which
      // are plain string to the compiler and now say what 'stage' means through
      // treeModel's ParentId; schema's fieldLimit and blankValue, whose
      // `EditorComponentType | string` now takes the component type every
      // caller passes; and two test unions with `unknown` in them.
      '@typescript-eslint/no-redundant-type-constituents': 'error',
      // Step B: a template literal interpolating anything but a string or a
      // number, which is how "undefined", "null" or "[object HTMLElement]"
      // reaches text a user reads. The allow options are SPELLED OUT because
      // typescript-eslint merges them over the rule's defaults, which allow
      // any, boolean, nullish and RegExp: `{ allowNumber: true }` alone is the
      // default rule and passes `${maybeUndefined}` (5 hits that way on
      // 2026-10-01, 53 this way). Arrays and never stay refused by default;
      // Error, URL and URLSearchParams stay allowed (its default `allow`).
      // The 53 in shipped source were fixed first. Ten, in four places, could
      // put "undefined" or "null" into what a user reads, and each got a
      // fallback and a test: a motor card's two delay boxes, Batch's
      // weighed-mount note, a refused catalogue row's reason and a RASAero
      // booster refusal. The rest held a value the code already knew was
      // there (`!` or a narrower type) or converted on purpose (`String`).
      // Tests: off (tests block).
      '@typescript-eslint/restrict-template-expressions': ['error', {
        allowAny: false, allowBoolean: false, allowNullish: false, allowRegExp: false, allowNumber: true,
      }],
    },
  },

  {
    // src/tree/ is the geometry layer — no file under it imports React (the one
    // "react" match, in tree/pieces.ts's header, is a comment about keeping
    // @react-three out of the entry bundle). The plugin reads ANY call to a function
    // named `use` as React's `use` hook, and tree/solidMesh.ts's isWatertight() calls
    // a local edge-counting helper called `use()` three times. Three false errors;
    // exhaustive-deps stays on, since it only fires on real hook calls.
    files: ['packages/app/src/tree/**'],
    rules: { 'react-hooks/rules-of-hooks': 'off' },
  },

  {
    // ─── Node-side build scripts and config ───
    // They legitimately read the disk and print progress.
    files: [
      'scripts/**/*.mjs',
      'packages/*/scripts/**/*.mjs',
      'eslint.config.mjs',
      '**/vite.config.ts',
      '**/vitest.config.ts',
    ],
    languageOptions: { globals: { ...globals.node } },
    rules: { 'no-console': 'off' },
  },

  {
    // Runs in Node and hands functions to a browser page.
    files: ['scripts/oldest-browser/start-and-fly.mjs'],
    languageOptions: { globals: { ...globals.node, document: 'readonly' } },
  },

  {
    // Imported directly by sw.js: worker globals, without DOM or Node globals.
    files: ['packages/app/public/sw-update-protocol-*.js'],
    languageOptions: { globals: { ...globals.serviceworker } },
  },

  {
    // These helpers run in Node build scripts and are also bundled for browsers.
    files: [
      'packages/app/src/releaseLinks.mjs',
      'packages/app/scripts/manufacturers.mjs',
      'packages/app/scripts/motor-corrections.mjs',
      'packages/app/scripts/motor-digest.mjs',
      'packages/app/scripts/motor-samples.mjs',
      'packages/app/scripts/simfile-identity.mjs',
      'packages/app/scripts/matcher-engine-name.mjs',
      'packages/app/scripts/aerotech-delay-policy.mjs',
    ],
    rules: {
      'no-console': 'error',
      'no-restricted-globals': BROWSER_GLOBAL_RESTRICTIONS,
      'no-restricted-syntax': ['error', NAMED_EXPORT_RESTRICTION,
        { ...NODE_BUILTIN_DYNAMIC_IMPORT, message: DUAL_USE_NODE_BUILTIN_MESSAGE },
        TEST_SUPPORT_DYNAMIC_IMPORT, JS_XML_PARSER_DYNAMIC_IMPORT,
      ],
      'no-restricted-imports': ['error', {
        patterns: [
          { ...NODE_BUILTIN_IMPORT, message: DUAL_USE_NODE_BUILTIN_MESSAGE },
          JS_XML_PARSER_RESTRICTION, TEST_SUPPORT_RESTRICTION,
        ],
      }],
    },
  },

  {
    // The pure-JS XML parser is for Node and Workers only (headless step 2,
    // 2026-10-01). The browser keeps its native DOMParser behind the seam in
    // services/xmlParse.ts, and nothing the app ships may pull in the JS parser,
    // its three packages (saxes, @xmldom/xmldom, css-select — devDependencies,
    // so still resolvable, and Vite would bundle them silently: ~53 KB gzip) or
    // the test-only parity cases. services/xmlParse.guard.test.ts scans for the
    // same, and also sees a dynamic import(), which this rule does not.
    files: ['packages/app/src/**/*.{ts,tsx}'],
    // App.tsx is left out HERE and carries the same pattern in its own block
    // above: a flat config's later `no-restricted-imports` REPLACES an earlier
    // one for the same file rather than adding to it, so this block silently
    // switched off App's Launch-path rule when the two lanes met (2026-10-01,
    // caught by eslint-config.guards.test.mjs).
    ignores: [
      '**/*.test.*',
      '**/*.testSupport.*',
      'packages/app/src/App.tsx',
      'packages/app/src/services/xmlParseJs.ts',
      'packages/app/src/services/xmlParseJs.setup.ts',
      'packages/app/src/services/xmlParseParity.ts',
      'packages/app/src/headless/**',
    ],
    rules: {
      'no-restricted-imports': ['error', { patterns: [JS_XML_PARSER_RESTRICTION, TEST_SUPPORT_RESTRICTION, NODE_BUILTIN_IMPORT] }],
    },
  },

  {
    // Worker, engine and headless source may use the JS XML parser.
    files: ['packages/{api,engine}/src/**/*.{ts,tsx}', 'packages/app/src/headless/**/*.{ts,tsx}',
      'packages/app/src/services/xmlParseJs.ts'],
    ignores: ['**/*.test.*', '**/*.testSupport.*'],
    rules: { 'no-restricted-imports': ['error', { patterns: [TEST_SUPPORT_RESTRICTION, NODE_BUILTIN_IMPORT] }] },
  },

  {
    // Tests run under Node (vitest), some under happy-dom, and a few print measured
    // sweep numbers on purpose (services/lemivSweep.test.ts) — which is why
    // no-console is off here rather than suppressed line by line.
    // no-restricted-globals is off because the tests run under Node, and 11 sites
    // read `process` on purpose (unhandledRejection hooks, and process.cwd() to
    // find the repo's fixtures). require-await is off for the 289 async
    // signatures tests keep on purpose: act(async …) and async stubs
    // (type-aware block above). restrict-template-expressions is off for the
    // 53 hits in tests on 2026-10-01 (in both packages), not yet fixed: a
    // `| undefined` or `| null` value in an assertion's label, a selector, an
    // expected string, a map key or a test's title, where a literal
    // "undefined" misleads whoever reads a failure, not a user. Re-measure
    // before switching it on here:
    // npx eslint packages/*/src --rule '{"@typescript-eslint/restrict-template-expressions":["error",{"allowAny":false,"allowBoolean":false,"allowNullish":false,"allowRegExp":false,"allowNumber":true}]}'
    files: ['**/*.test.{ts,tsx,mts,mjs,js}'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      'no-console': 'off', 'no-restricted-globals': 'off', '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/restrict-template-expressions': 'off',
    },
  },
);
