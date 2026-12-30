/**
 * Does the service worker precache everything the build ships?
 *
 * WHY. The app is used at launch sites with no signal, and it works there only
 * because the sw.js vite-plugin-pwa generates precaches the whole build. WHAT it
 * precaches is decided by a glob in vite.config.ts (workbox.globPatterns), and
 * that glob names file EXTENSIONS. A build output of a type it does not name — an
 * .svg icon, a .wasm module, a .json data chunk — ships, works online, and is
 * silently missing offline, so the feature that needs it fails at the field,
 * where nobody can report it. The same goes for a file workbox SKIPS for being
 * over maximumFileSizeToCacheInBytes (6 MB; the entry chunk is 2.9 MB and grows
 * with every release) — a build warning nobody reads in CI. Nothing checked
 * either (audit 2026-09-22); now vite.config.ts runs checkDist after every
 * `vite build` and fails the build on a gap.
 *
 * NOT PRECACHED, ON PURPOSE:
 *   sw.js, workbox-<hash>.js  the service worker and its runtime: the browser's
 *                             own update check fetches them, never the precache
 *   version.json              the update check must reach the server, not a
 *                             cached copy of itself (services/versionCheck.ts);
 *                             it is copied into dist after the build today, and
 *                             is named here so moving it into public/ cannot
 *                             turn a deliberate exclusion into a failed build
 *   _headers                  Cloudflare Pages' header rules, read by the host,
 *                             never fetched by the app
 *
 * Node-only (it reads the disk); imported by vite.config.ts, typed for it by
 * precache-coverage.d.mts beside it.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ts from 'typescript';

// releases/: the public release-notes page (scripts/release-notes.mjs) — the
// whole changelog as one page, kept off every user's download on purpose.
// sitemap.xml: crawler discovery with build dates; never used by the offline app.
// 404.html: the host's error page. Let the network supply its HTTP status.
// brand/: four vendored mmr-brand files the running app never loads — the sync
// manifest, the JSON copy of the tokens (the app reads the CSS; chartTheme.ts,
// Rocket3D.tsx and PlotImage.tsx import this file at BUILD time, through
// vite.config's virtual:mmr-brand-tokens, so Vite bundles the values and the
// app never fetches it),
// the two font licences and the icon sprite's usage note. They ship because
// sync-brand.mjs vendors the folder whole and --verify checks every file.
export const DELIBERATELY_UNCACHED = [
  /^(?:LICENSE|THIRD-PARTY-NOTICES)\.txt$/,
  /^sw\.js$/, /^workbox-[0-9a-f]+\.js$/, /^version\.json$/, /^_headers$/, /^releases\//, /^sitemap\.xml$/, /^404\.html$/,
  /^brand\/brand-manifest\.json$/, /^brand\/tokens\.json$/, /^brand\/fonts\/OFL-[A-Za-z]+\.txt$/, /^brand\/icons\/USAGE\.md$/,
];

// Workbox generateSW binds its runtime to a parameter of the AMD factory.
// Other objects can have a method with the same name, including inside the factory.
function precacheCalls(swSource) {
  const source = ts.createSourceFile('sw.js', swSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const calls = [];
  function findCalls(node, binding) {
    // The minifier combines consecutive calls into a comma expression.
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.CommaToken) {
      findCalls(node.left, binding);
      findCalls(node.right, binding);
      return;
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'mmrGuardPrecacheInstall') {
      const install = node.arguments[0];
      if (install && ts.isArrowFunction(install)) findCalls(install.body, binding);
      return;
    }
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    const { expression: receiver, name } = node.expression;
    const manifest = node.arguments[0];
    if (!ts.isIdentifier(receiver) || receiver.text !== binding || name.text !== 'precacheAndRoute'
      || !manifest || !ts.isArrayLiteralExpression(manifest)) return;
    calls.push(node);
  }
  for (const statement of source.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) continue;
    const { expression: name, arguments: [dependencies, wrapped] } = statement.expression;
    // Workbox's unminified output parenthesises the factory: define([...], (function (workbox) {...})).
    let factory = wrapped;
    while (factory && ts.isParenthesizedExpression(factory)) factory = factory.expression;
    if (!ts.isIdentifier(name) || name.text !== 'define' || !dependencies || !ts.isArrayLiteralExpression(dependencies)
      || !factory || !ts.isFunctionExpression(factory)) continue;
    const index = dependencies.elements.findIndex(dep => ts.isStringLiteral(dep) && /^\.\/workbox-[\da-f]+(?:\.js)?$/i.test(dep.text));
    const binding = factory.parameters[index]?.name;
    if (!binding || !ts.isIdentifier(binding)) continue;
    for (const bodyStatement of factory.body.statements) {
      if (ts.isExpressionStatement(bodyStatement)) findCalls(bodyStatement.expression, binding.text);
    }
  }
  return calls;
}

export function wrapPrecacheInstall(swSource) {
  const calls = precacheCalls(swSource);
  if (calls.length !== 1) throw new Error('Expected one generated Workbox precacheAndRoute call.');
  const start = calls[0].getStart();
  const end = calls[0].getEnd();
  return `${swSource.slice(0, start)}mmrGuardPrecacheInstall(() => ${swSource.slice(start, end)})${swSource.slice(end)}`;
}

export function precacheManifest(swSource) {
  const entries = [];
  for (const call of precacheCalls(swSource)) {
    for (const entry of call.arguments[0].elements) {
      if (ts.isStringLiteral(entry)) entries.push({ url: entry.text, revision: null });
      if (!ts.isObjectLiteralExpression(entry)) continue;
      const property = name => entry.properties.find(prop => ts.isPropertyAssignment(prop)
        && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) && prop.name.text === name)?.initializer;
      const url = property('url');
      const revision = property('revision');
      if (url && ts.isStringLiteral(url)) {
        entries.push({ url: url.text, revision: revision && ts.isStringLiteral(revision) ? revision.text : null });
      }
    }
  }
  return entries;
}

const manifestUrls = swSource => precacheManifest(swSource).map(({ url }) => decodeURIComponent(url));

/** The distinct URLs in a generated sw.js precache manifest. */
export function precachedUrls(swSource) {
  return new Set(manifestUrls(swSource));
}

/**
 * The files (dist-relative, forward slashes) the service worker would NOT have
 * offline. Throws on a manifest with no entries at all: that is a sw.js whose
 * format this parser no longer reads, and an empty answer would pass everything.
 */
export function uncachedFiles(files, swSource) {
  const cached = precachedUrls(swSource);
  if (cached.size === 0) {
    throw new Error('sw.js lists no precache entries — has workbox changed its output format?');
  }
  return files.filter((f) => !cached.has(f) && !DELIBERATELY_UNCACHED.some((re) => re.test(f)));
}

/**
 * URLs the precache manifest lists more than once. vite-plugin-pwa adds
 * includeAssets and the manifest icons on top of globPatterns, so one file
 * matched by both appears twice (v0.194 shipped six such pairs). Workbox
 * tolerates a duplicate only while both copies carry the SAME revision; the
 * moment they differ it throws add-to-cache-list-conflicting-entries when the
 * worker starts, and the app has no offline copy. Refusing duplicates at build
 * time keeps that from ever being one config edit away.
 */
export function duplicatePrecacheUrls(swSource) {
  const seen = new Set();
  const dupes = new Set();
  for (const url of manifestUrls(swSource)) {
    if (seen.has(url)) dupes.add(url);
    seen.add(url);
  }
  return [...dupes].sort();
}

/** uncachedFiles for a built dist/ directory: every file under it, against its sw.js. */
export function checkDist(distDir) {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else files.push(relative(distDir, path).split(sep).join('/'));
    }
  };
  walk(distDir);
  if (!files.includes('sw.js')) {
    throw new Error(`no sw.js in ${distDir} — the PWA plugin did not generate a service worker`);
  }
  for (const file of ['404.html', 'LICENSE.txt', 'THIRD-PARTY-NOTICES.txt']) {
    if (!files.includes(file)) throw new Error(`The build must include ${file}.`);
  }
  // Safari before 16.4 refuses a regular expression with a lookbehind. One that is built while the app loads
  // stops the whole app there (v0.259 to v0.268), and no other browser shows it.
  const lookbehind = files.filter(file => /\.(?:js|html)$/.test(file) && /\(\?<[=!]/.test(readFileSync(join(distDir, file), 'utf8')));
  if (lookbehind.length > 0) throw new Error(`A regular expression with a lookbehind stops the app in Safari before 16.4: ${lookbehind.join(', ')}.`);
  const notices = readFileSync(join(distDir, 'THIRD-PARTY-NOTICES.txt'), 'utf8');
  const workboxNotices = new Set(Array.from(notices.matchAll(/^(workbox-[\w-]+) \S+ — /gm), ([, name]) => name));
  for (const file of files.filter(name => /^workbox-[0-9a-f]+\.js$/.test(name))) {
    const runtime = readFileSync(join(distDir, file), 'utf8');
    for (const [, module] of runtime.matchAll(/workbox:([\w-]+):\d+[\w.+-]*/g)) {
      const name = `workbox-${module}`;
      if (!workboxNotices.has(name)) throw new Error(`THIRD-PARTY-NOTICES.txt must include ${name}.`);
    }
  }
  const worker = readFileSync(join(distDir, 'sw.js'), 'utf8');
  if (!worker.includes("type !== 'MMR_PRECACHE_READY'")) {
    throw new Error('The built sw.js must include the offline copy check.');
  }
  return uncachedFiles(files.sort(), worker);
}
