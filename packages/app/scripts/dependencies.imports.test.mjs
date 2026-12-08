import { readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

const app = fileURLToPath(new URL('../', import.meta.url));
// These module IDs are supplied by the brand-token and PWA Vite plugins.
const virtualModules = new Set(['virtual:mmr-brand-tokens', 'virtual:pwa-register']);

function importSpecifiers(file, source) {
  const specifiers = [];
  function visit(node) {
    let specifier;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) specifier = node.moduleSpecifier;
    if (ts.isExternalModuleReference(node)) specifier = node.expression;
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) specifier = node.argument.literal;
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) specifier = node.arguments[0];
    if (specifier && ts.isStringLiteralLike(specifier)) specifiers.push(specifier.text);
    ts.forEachChild(node, visit);
  }
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest));
  return specifiers;
}

it('recognizes static, dynamic and type-only imports without scanning strings as code', () => {
  expect(importSpecifiers('probe.ts', `
    import { a } from '@scope/first';
    export * from 'second/subpath';
    const load = () => import(\`third\`);
    type Fourth = import('fourth').Type;
    const fifth = require('fifth');
    const example = "import('example')";
  `)).toEqual(['@scope/first', 'second/subpath', 'third', 'fourth', 'fifth']);
});

it('declares every literal bare package import in app source and scripts', () => {
  const declared = new Set();
  for (const path of ['../package.json', '../../../package.json']) {
    const manifest = JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
    for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const name of Object.keys(manifest[section] ?? {})) declared.add(name);
    }
  }
  const missing = [];
  for (const subdir of ['src', 'scripts']) {
    const entries = readdirSync(join(app, subdir), { recursive: true, withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !/\.[cm]?[jt]sx?$/.test(entry.name)) continue;
      const file = join(entry.parentPath, entry.name);
      for (const specifier of importSpecifiers(file, readFileSync(file, 'utf8'))) {
        if (specifier.startsWith('.') || specifier.startsWith('/') || isBuiltin(specifier) || virtualModules.has(specifier)
          || /^(?:https?|file|data):/.test(specifier)) continue;
        const name = specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
        if (!declared.has(name)) missing.push(`${relative(app, file).replaceAll('\\', '/')}: ${specifier}`);
      }
    }
  }
  expect(missing.sort()).toEqual([]);
}, 30_000);
