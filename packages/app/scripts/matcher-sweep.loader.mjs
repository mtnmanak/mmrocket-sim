// Hand-run sweep only. Resolve the baseline directly from an immutable Git tree;
// it never borrows an edited importer or matcher from the working tree.
// TSX is the frozen baseline's alone: a revision from before
// services/launchConditions.ts (audit 2026-09-30, Step 8 item 22) reached
// components/LaunchPanel.tsx from its file readers. The working tree's import
// pipeline loads no React component (services/launchConditions.test.ts holds it
// to that), so a .tsx reached from it is refused, not compiled.
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { atomicWriteFileSync as writeFileSync } from './atomic-write.mjs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { resolveMatcherCommit } from './matcher-sweep.revision.mjs';
const root = process.cwd().replaceAll('\\', '/');
const prefix = `${root}/.matcher-sweep/baseline/`;
const revision = process.env.MATCHER_BASELINE ? resolveMatcherCommit(process.env.MATCHER_BASELINE) : undefined;
const cache = process.env.MATCHER_CACHE;
const compilerOptions = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX };
if (cache) mkdirSync(cache, { recursive: true });
const files = new Set(revision ? execFileSync('git', ['ls-tree', '-r', '--name-only', revision], { encoding: 'utf8' }).trim().split('\n') : []);
function present(path) { return path.startsWith(prefix) ? files.has(path.slice(prefix.length)) : existsSync(path); }
export async function resolve(specifier, context, next) {
  if ((specifier.startsWith('.') || specifier.startsWith('file:')) && context.parentURL?.startsWith('file:')) {
    const url = new URL(specifier, context.parentURL);
    const path = fileURLToPath(url).replaceAll('\\', '/');
    const choices = /\.js$/.test(path) ? [path.replace(/\.js$/, '.ts'), path.replace(/\.js$/, '.tsx'), path] : [path];
    const found = choices.find(present);
    if (found?.endsWith('.tsx') && !found.startsWith(prefix)) {
      throw new Error(`Matcher sweep: ${fileURLToPath(context.parentURL).replaceAll('\\', '/')} imports the React component ${found}; the working tree's import pipeline must load none`);
    }
    if (found) return { url: pathToFileURL(found).href, shortCircuit: true };
  }
  return next(specifier, context);
}
export function transpileCacheKey(path, input, { version = ts.version, options = compilerOptions } = {}) {
  return createHash('sha256').update(JSON.stringify([path, input, version, options])).digest('hex');
}

export async function load(url, context, next) {
  if (url.startsWith('file:')) {
    const path = fileURLToPath(url).replaceAll('\\', '/');
    if (/\.(tsx?|json)$/.test(path) || (path.startsWith(prefix) && /\.m?js$/.test(path))) {
      const frozen = path.startsWith(prefix);
      const currentSource = frozen ? '' : readFileSync(path, 'utf8');
      const key = transpileCacheKey(path, frozen ? revision : currentSource);
      const cached = cache && `${cache}/${key}.txt`;
      if (cached && existsSync(cached)) return { format: 'module', shortCircuit: true, source: readFileSync(cached, 'utf8') };
      const source = path.startsWith(prefix)
        ? execFileSync('git', ['show', `${revision}:${path.slice(prefix.length)}`], { maxBuffer: 40 * 1024 * 1024, encoding: 'utf8' })
        : currentSource;
      const compiled = path.endsWith('.json') ? `export default ${source}`
        : ts.transpileModule(source, { fileName: path, compilerOptions }).outputText;
      if (cached) writeFileSync(cached, compiled);
      return { format: 'module', shortCircuit: true, source: compiled };
    }
    if (/\.(css|png|svg|woff2?)$/.test(path)) return { format: 'module', source: 'export default ""', shortCircuit: true };
  }
  return next(url, context);
}
