/// <reference types="vitest/config" />
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { lazyModulesInEntry, startupPreloadLinks } from './scripts/lazy-chunks.mjs';
import { checkDist, duplicatePrecacheUrls, precacheManifest, wrapPrecacheInstall } from './scripts/precache-coverage.mjs';
import { checkDistHtml } from './scripts/served-headers.mjs';
import { bundleLicences } from './scripts/bundle-licences.mjs';
import { releaseNotesPlugin } from './scripts/release-notes.mjs';
import { sitemapPlugin } from './scripts/sitemap.mjs';
import { CHANGELOG, PRE_VERSIONING_NOTE } from './src/changelog';
import { XML_JS_SETUP, XML_JS_SUITES } from './scripts/xml-js-suites.mjs';
import { assertWorkspaceLinks } from '../../scripts/check-workspace-links.mjs';
import { ProjectShardSequencer } from './scripts/project-shard-sequencer.mjs';
import { APP_VERSION } from './src/version.js';

assertWorkspaceLinks();

/** Emit before PWA's closeBundle scans dist; versioned imports bypass stale HTTP cache. */
export function workerBuild(version: string) {
  const fileName = `sw-build-${version}.js`;
  return {
    importScripts: ['sw-update-protocol-v1.js', fileName],
    plugin: {
      name: 'sw-build-version',
      apply: 'build',
      generateBundle() {
        this.emitFile({ type: 'asset', fileName, source: `self.__MMR_BUILD_VERSION = ${JSON.stringify(version)};` });
      },
    } satisfies Plugin,
  };
}
const workerIdentity = workerBuild(APP_VERSION);
const licences = bundleLicences();
export const APP_NAVIGATION = /^\/(?:index\.html)?(?:\?.*)?$/;

/** Read the two build markers in HTML, skipping comments, raw text and inert markup. */
function shellIdentity(html: string) {
  const tags = /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-z][\w:-]*)(?=[\s/>])((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi;
  const attributes = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let moduleSrc: string | undefined;
  let headersRevision: string | undefined;
  let inactive = 0;
  for (let match; (match = tags.exec(html));) {
    if (!match[2]) continue;
    const [, closing, tag, markup = ''] = match;
    const name = tag.toLowerCase();
    if (['template', 'svg', 'math'].includes(name)) {
      if (closing) inactive = Math.max(0, inactive - 1);
      else if (name === 'template' || !markup.endsWith('/')) inactive++;
      continue;
    }
    if (closing) continue;
    if (['script', 'style', 'title', 'textarea', 'noscript', 'xmp', 'iframe', 'noembed', 'noframes'].includes(name)) {
      const endTag = new RegExp(`</${name}\\s*>`, 'gi');
      endTag.lastIndex = tags.lastIndex;
      if (!endTag.exec(html)) break;
      tags.lastIndex = endTag.lastIndex;
    }
    if (inactive || (name !== 'script' && name !== 'meta')) continue;
    const attrs = new Map<string, string>();
    for (const [, key = '', doubleQuoted, singleQuoted, bare] of markup.matchAll(attributes)) {
      const lower = key.toLowerCase();
      if (!attrs.has(lower)) attrs.set(lower, doubleQuoted ?? singleQuoted ?? bare ?? '');
    }
    if (name === 'script' && attrs.get('type')?.trim().toLowerCase() === 'module') moduleSrc ??= attrs.get('src');
    if (name === 'meta' && attrs.get('name') === 'mmr-headers-revision') headersRevision ??= attrs.get('content');
  }
  return { moduleSrc, headersRevision };
}

/** Use the actual Workbox revisions for this worker, even for a same-version rebuild. */
export function workerPrecacheCheck(manifest: ReturnType<typeof precacheManifest>, shellHtml: string): string {
  const { moduleSrc: shellModule, headersRevision: shellHeaders } = shellIdentity(shellHtml);
  if (!shellModule || !shellHeaders || !manifest.some(({ url }) => url === 'index.html')) {
    throw new Error('The offline manifest must include index.html with its startup module and headers revision.');
  }
  return `
const mmrGuardPrecacheInstall = (() => {
  const scope = self.registration.scope;
  const cacheName = 'workbox-precache-v2-' + scope;
  const files = ${JSON.stringify(manifest)}.map(({ url, revision }) => {
    const address = new URL(url, scope);
    const key = new URL(address);
    if (revision) key.searchParams.set('__WB_REVISION__', revision);
    return { url, address: address.href, key: key.href, page: address.pathname.toLowerCase().endsWith('.html') };
  });
  const wrongKind = (file, response) => !file.page
    && response.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase() === 'text/html';
  const identity = ${shellIdentity};
  const wrongShell = async (file, body) => {
    if (file.url !== 'index.html') return false;
    try {
      const { moduleSrc, headersRevision } = identity(await body.text());
      return !moduleSrc || new URL(moduleSrc, file.address).href !== new URL(${JSON.stringify(shellModule)}, file.address).href
        || headersRevision !== ${JSON.stringify(shellHeaders)};
    } catch { return true; }
  };
  const check = async () => {
    const present = await Promise.all(files.map(async file => {
      const response = await caches.match(file.key, { cacheName });
      return !!response && !wrongKind(file, response) && !await wrongShell(file, response);
    }));
    return present.every(Boolean);
  };
  const inspect = async cache => (await Promise.all(files.map(async file => {
    const response = await cache.match(file.key);
    if (!response) return file;
    if (!wrongKind(file, response) && !await wrongShell(file, response)) return null;
    await cache.delete(file.key);
    return file;
  }))).filter(Boolean);

  // Take poisoned startup files out of circulation before this worker serves requests.
  self.addEventListener('activate', event => event.waitUntil((async () => {
    if (await caches.has(cacheName)) await inspect(await caches.open(cacheName));
  })().catch(() => { /* Cache Storage can be unavailable. */ })));

  // Slow is fine, silent is not: a download that brings nothing for a minute is given up. The page's questions keep this worker awake,
  // so nothing else would end it.
  const download = async file => {
    const stop = new AbortController();
    let silence, reader;
    const alive = () => {
      clearTimeout(silence);
      silence = setTimeout(() => {
        stop.abort();
        reader?.cancel().catch(() => {}); // Not every browser ends a read with the request.
      }, 60000);
    };
    try {
      alive();
      const response = await fetch(file.address, { cache: 'reload', signal: stop.signal });
      if (!response.ok || wrongKind(file, response)) return null;
      reader = response.body.getReader();
      const parts = [];
      for (;;) {
        alive();
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
      }
      if (stop.signal.aborted) return null;
      const body = new Blob(parts);
      if (await wrongShell(file, body)) return null;
      // A fresh Response carries the bytes and headers without a redirected URL. These two describe the compressed transfer, not the bytes.
      const headers = new Headers(response.headers);
      headers.delete('Content-Encoding');
      headers.delete('Content-Length');
      return new Response(body, { status: response.status, statusText: response.statusText, headers });
    } catch { return null; } finally { clearTimeout(silence); }
  };
  const repair = async () => {
    const cache = await caches.open(cacheName);
    const missing = await inspect(cache);
    // Three at a time: on a slow line the last of many would wait longer than the minute of silence.
    const next = async () => {
      for (let file = missing.shift(); file; file = missing.shift()) {
        const response = await download(file);
        if (response) await cache.put(file.key, response).catch(() => {}); // Full: the others may still fit.
      }
    };
    await Promise.all([next(), next(), next()]);
    return check();
  };
  // No event waits for the repair: a browser hands over to a new version only when the old worker has no event left. The page asks
  // again every few seconds while files are missing, and that keeps this worker awake. A repair that failed is not repeated at once.
  let repairing, restUntil = 0;
  const startRepair = () => {
    if (repairing || performance.now() < restUntil) return;
    repairing = repair().catch(() => false).then(complete => {
      repairing = undefined;
      if (!complete) restUntil = performance.now() + 5000;
    });
  };
  self.addEventListener('message', event => {
    const type = event.data?.type;
    if ((type !== 'MMR_PRECACHE_READY' && type !== 'MMR_PRECACHE_REPAIR') || !event.ports[0]) return;
    event.waitUntil(check().catch(() => null).then(ready => {
      if (ready === false && type === 'MMR_PRECACHE_REPAIR') startRepair();
      event.ports[0].postMessage({ ready, repairing: !!repairing });
    }));
  });
  // Workbox registers its install listener through precacheAndRoute. Validate the exact
  // response it cached, after its install promise settles and before the browser can activate.
  return registerPrecache => {
    const add = self.addEventListener;
    self.addEventListener = function (type, listener, options) {
      if (type !== 'install') return add.call(this, type, listener, options);
      return add.call(this, type, event => {
        const pending = [];
        const wait = event.waitUntil;
        event.waitUntil = promise => { pending.push(promise); wait.call(event, promise); };
        try { listener(event); } finally { event.waitUntil = wait; }
        event.waitUntil(Promise.all(pending).then(async () => {
          const file = files.find(file => file.url === 'index.html');
          const cache = await caches.open(cacheName);
          const response = await cache.match(file.key);
          if (response && response.ok && !await wrongShell(file, response)) return;
          if (response) await cache.delete(file.key);
          throw new Error('The app shell did not match this worker.');
        }));
      }, options);
    };
    try { registerPrecache(); } finally { self.addEventListener = add; }
  };
})();
`;
}

/** Workbox caches the shell response with its headers. Header-only deploys must revise it too. */
function servedHeadersRevision(): Plugin {
  let headersFile = '';
  return {
    name: 'served-headers-revision',
    apply: 'build',
    configResolved(config) {
      headersFile = resolve(config.publicDir, '_headers');
    },
    transformIndexHtml: {
      order: 'post',
      handler(_html, { path }) {
        if (path !== '/index.html') return;
        const revision = createHash('sha256').update(readFileSync(headersFile)).digest('hex');
        return [{ tag: 'meta', attrs: { name: 'mmr-headers-revision', content: revision }, injectTo: 'head' }];
      },
    },
  };
}

/** Keep full notes in the build-time HTML, but ship only what the dialog reads. */
function compactChangelog(): Plugin {
  return {
    name: 'compact-changelog',
    apply: 'build',
    enforce: 'pre',
    transform(_code, id) {
      if (!id.replaceAll('\\', '/').endsWith('/src/changelog.ts')) return null;
      const entries = CHANGELOG.slice(0, 11).map(({ version, date, title, summary, items }, index) => ({
        version, date, title,
        ...(index === 0 ? { items: summary ?? items } : {}),
      }));
      return { code: `export const CHANGELOG = ${JSON.stringify(entries)};`, map: null };
    },
  };
}

/**
 * Fails `vite build` when the offline precache misses a built file (audit
 * 2026-09-22): globPatterns below names extensions, so an output of a new type
 * would ship, work online, and be missing at a field with no signal. Runs after
 * VitePWA has written sw.js — `order: 'post'` plus `sequential` puts it behind
 * the plugin's own closeBundle, which generates the service worker. The check
 * and its deliberate exclusions live in scripts/precache-coverage.mjs.
 */
function precacheCoversBuild(): Plugin {
  let outDir = '';
  let written = false;
  return {
    name: 'precache-covers-build',
    apply: 'build',
    enforce: 'post',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    buildStart() { written = false; },
    writeBundle() { written = true; },
    closeBundle: {
      order: 'post',
      sequential: true,
      handler() {
        // A build that failed earlier has no files to check: a complaint here
        // about a missing index.html would hide the real reason.
        if (!written) return;
        const worker = resolve(outDir, 'sw.js');
        const source = readFileSync(worker, 'utf8');
        const dupes = duplicatePrecacheUrls(source);
        if (dupes.length > 0) {
          throw new Error(`the service worker precaches ${dupes.length} URL(s) twice, which workbox `
            + `refuses as soon as the two revisions differ (no offline copy at all): ${dupes.join(', ')}. `
            + 'A file matched by workbox.globPatterns must not also be in includeAssets or the '
            + 'manifest icons (includeManifestIcons).');
        }
        // Include the guard in the main worker script so the browser checks this data on
        // every update, including a rebuild with the same versioned imports.
        const guard = workerPrecacheCheck(precacheManifest(source), readFileSync(resolve(outDir, 'index.html'), 'utf8'));
        writeFileSync(worker, guard + wrapPrecacheInstall(source));
        const missing = checkDist(outDir);
        if (missing.length > 0) {
          throw new Error(`the service worker does not precache ${missing.length} built file(s), `
            + `so they would be missing offline: ${missing.join(', ')}. Add the extension to `
            + 'workbox.globPatterns in vite.config.ts, or, if it must never be cached, to '
            + 'DELIBERATELY_UNCACHED in scripts/precache-coverage.mjs with the reason.');
        }
        const headerProblems = checkDistHtml(
          outDir,
          readFileSync(resolve(outDir, '_headers'), 'utf8'),
        );
        if (headerProblems.length > 0) {
          throw new Error(`Served headers do not match the build: ${headerProblems.join('; ')}. `
            + 'Review the emitted HTML and the policy in public/_headers.');
        }
      },
    },
  };
}

/**
 * Fails `vite build` when the startup graph carries the user guide, the changelog
 * or either dialog that reads them (audit 2026-09-22, row 510). App.tsx
 * lazy-loads the two dialogs so their ~730 KB of text is not loaded and parsed
 * before the app draws, and one import from anything on the startup path —
 * main.tsx included, which no test runs — would fold it back with nothing else
 * visibly wrong. The check and its module list live in scripts/lazy-chunks.mjs.
 */
function lazyTextsStayLazy(): Plugin {
  let root = '';
  return {
    name: 'lazy-texts-stay-lazy',
    apply: 'build',
    configResolved(config) {
      root = config.root;
    },
    transformIndexHtml: {
      order: 'post',
      handler(_html, context) {
        return context.bundle ? startupPreloadLinks(context.bundle, root) : [];
      },
    },
    generateBundle(_options, bundle) {
      const folded = lazyModulesInEntry(bundle, root);
      if (folded.length > 0) {
        this.error(`the startup graph carries ${folded.length} module(s) that must load only when `
          + `their dialog opens: ${folded.join(', ')}. Something the page loads at startup imports `
          + 'one of them. Remove that import, or make it a dynamic import(); '
          + 'App.lazyDialogs.test.tsx names the module when the importer is under AppRoot.');
      }
    },
  };
}

/**
 * `virtual:mmr-brand-tokens`: the vendored public/brand/tokens.json as an ES
 * module, for the few source files that need brand values in JS (chartTheme's
 * no-stylesheet fallback, the 3D scene ink, the saved plot image's fonts).
 * Importing '../public/brand/tokens.json' directly bundled fine, but the dev
 * server requests it as /public/brand/tokens.json?import, and Vite warns on
 * every load that public files cannot be imported from JavaScript. The file
 * stays where sync-brand.mjs vendors it; nothing is copied.
 */
function brandTokensModule(): Plugin {
  const id = 'virtual:mmr-brand-tokens';
  let file = '';
  return {
    name: 'mmr-brand-tokens',
    configResolved(config) {
      file = resolve(config.publicDir || resolve(config.root, 'public'), 'brand', 'tokens.json');
    },
    resolveId(source) {
      return source === id ? `\0${id}` : null;
    },
    load(loaded) {
      if (loaded !== `\0${id}`) return null;
      this.addWatchFile(file);
      return `export default ${JSON.stringify(JSON.parse(readFileSync(file, 'utf8')))};`;
    },
  };
}

// base './' keeps the build relocatable; the hosted app refuses cross-origin
// framing (public/_headers).
export default defineConfig({
  plugins: [
    react(),
    compactChangelog(),
    brandTokensModule(),
    workerIdentity.plugin,
    servedHeadersRevision(),
    licences.plugin,
    // PWA/offline: remote launch sites (Black Rock…) have no internet, so the
    // ENTIRE build precaches — 27 files, about 7.6 MB at v0.168 (precacheCoversBuild, the
    // last plugin, fails the build if one is left out): the engine, the parts
    // catalogue, the nozzle database, three.js and the exporters, the fonts, and
    // the bundled thrust curves. Everything lazy-loaded is precached too, so a
    // feature the user never opened online still works offline.
    //
    // The curve line here used to read "fetched from thrustcurve.org … persist in
    // localStorage, so PREVIOUSLY-LOADED motors also work offline". That is
    // pre-v0.107 and it was false for a month: v0.107 bundled every published
    // curve (1,948 files, 1,075 of 1,155 motors), so a motor flies offline whether
    // or not it was ever flown online. It had already propagated into the user
    // guide in two places, which is what a stale comment does (2026-09-15).
    //
    // ONE DELIBERATE EXCLUSION: version.json. globPatterns below has no `json`, so
    // the update check always reaches the real server instead of reading a cached
    // copy of itself — see services/versionCheck.ts.
    VitePWA({
      registerType: 'prompt',
      // ONLY files globPatterns does not already match: anything listed in both is
      // precached twice, which workbox refuses once the two revisions differ
      // (precacheCoversBuild refuses the build). The favicons, touch icon and
      // install icons are matched by globPatterns (ico, svg, png); the OG card (jpg)
      // is not, so it is the one asset named here. includeManifestIcons is off for
      // the same reason, and the plugin adds manifest.webmanifest itself, so
      // globPatterns does not list webmanifest.
      includeAssets: ['og-card.jpg'],
      includeManifestIcons: false,
      // From mmr-brand properties/mmrocket-sim/public/site.webmanifest (that
      // file is excluded from the sync because this plugin writes the manifest).
      manifest: {
        id: '/',
        name: 'MMRocket Sim',
        short_name: 'MMRocket Sim',
        description: 'Free rocket design and flight simulator that runs in your web browser — no install, works on Chromebooks and school computers. OpenRocket-derived physics.',
        theme_color: '#03254F',
        background_color: '#03254F',
        display: 'standalone',
        lang: 'en',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'icon-192-maskable.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
          { src: 'icon-512-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        clientsClaim: true,
        importScripts: workerIdentity.importScripts,
        // woff/woff2: the self-hosted brand fonts (Archivo, IBM Plex Mono) must
        // work offline. svg/ico: the header logo, the icon sprite and the
        // favicons (brand checklist step 4).
        globPatterns: ['**/*.{js,css,html,png,svg,ico,woff,woff2}'],
        // Keep the release notes, sitemap and the host's error page online.
        globIgnores: ['releases/**', 'sitemap.xml', '404.html', 'LICENSE.txt', 'THIRD-PARTY-NOTICES.txt'],
        navigateFallbackAllowlist: [APP_NAVIGATION],
        // Workbox's precache route also maps the directory to index.html in
        // an embedded copy, where the worker's scope may start below '/'.
        ignoreURLParametersMatching: [/^/],
        // The main chunk is 2.68 MB (measured 2026-10-09; it carries the TeaVM kernel
        // AND the React app, so it grows with both) — well over workbox's 2 MB default.
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
      },
    }),
    lazyTextsStayLazy(),
    // The public release-notes page (scripts/release-notes.mjs; Eric, 2026-10-02).
    releaseNotesPlugin(CHANGELOG, PRE_VERSIONING_NOTE),
    sitemapPlugin(),
    precacheCoversBuild(),
  ],
  // A worker bundle runs its own plugin list: the brand tokens module must be
  // there too, or a worker that ever reaches chartTheme fails to resolve it.
  worker: {
    plugins: () => [brandTokensModule(), licences.workerPlugin()],
  },
  base: './',
  // Runtime floor: Object.hasOwn, Array.at, structuredClone and crypto.randomUUID. The entry
  // checks those APIs before importing the app and explains an older browser.
  // Vite lowers syntax; it does not supply these runtime APIs.
  build: {
    target: ['es2020', 'edge98', 'firefox95', 'chrome98', 'safari15.4'],
  },
  // The engine is a linked workspace package (entry imports the ESM artifact
  // vendor/orkengine.mjs). Prebundle it so dev mode resolves it like prod.
  optimizeDeps: {
    include: ['@online-openrocket/engine'],
  },
  // Vitest reads this file too (there is no vitest.config.ts). All four
  // settings keep the suite what it was under vitest 2 (AUDIT row 528,
  // vitest 2 -> 5):
  test: {
    sequence: { sequencer: ProjectShardSequencer },
    // Vitest's own default is 5 s. On GitHub 310 tests took 2.5 to 5 s (30 December 2026), and one that needs
    // 2.8 to 3.9 s went over it on a slower machine and stopped the v0.289 deploy. The limit is there to end a
    // hang, not to measure: a test that must be fast counts its work. A longer test names its own limit.
    testTimeout: 20_000,
    // Vitest 4 cut its default exclude to node_modules and .git. This is
    // vitest 2's own list, so exactly the same files are collected — dist/
    // included, and the `*.config.*` rule that
    // scripts/eslint-config.guards.test.mjs is named around.
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/cypress/**',
      '**/.{idea,git,cache,output,temp}/**',
      '**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build,eslint,prettier}.config.*',
    ],
    // Vitest 5 clears every mock's calls before each test by default. Vitest 2
    // did not, and a `not.toHaveBeenCalled()` written against the old
    // behaviour could only get easier to pass; each file resets what it means
    // to (restoreAllMocks and friends in its own hooks).
    clearMocks: false,
    // Vitest 5 picks its 'minimal' reporter when it detects an AI agent
    // (CLAUDECODE, AI_AGENT), and that one swallows what a passing test
    // prints — the numbers a measurement driver such as
    // services/lemivSweep.test.ts exists to print. Vitest 2's choice, which is
    // also what CI still gets: 'default', plus 'github-actions' there.
    reporters: process.env['GITHUB_ACTIONS'] === 'true' ? ['default', 'github-actions'] : ['default'],
    // A bare vi.useFakeTimers() faked seven things under vitest 2 (this list,
    // read from its defaults); vitest 5 fakes every clock it knows but
    // nextTick and queueMicrotask, so under happy-dom performance,
    // requestAnimationFrame / cancelAnimationFrame, Intl and process.hrtime go
    // onto the fake clock too (probed; re-verification added the last two). Seven
    // files call it bare. They pass either way, measured, and this keeps them
    // on the clocks they were written against. A call that names its own
    // toFake replaces the list.
    fakeTimers: {
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'Date'],
    },
    // TWO projects (headless step 2, 2026-10-01). `app` is the suite as it
    // always was. `jsxml` runs the importer and hardening suites a SECOND time
    // with the pure-JS XML parser installed (services/xmlParseJs.ts, the one a
    // Node or Workers entry uses), so the paths only those unit tests reach —
    // stray configs, wind levels, pods — are held to the same answers under
    // both parsers. The file list, and why each file is in it or not:
    // scripts/xml-js-suites.mjs. `extends: true` gives both projects every
    // setting above.
    projects: [
      { extends: true, test: { name: 'app' } },
      {
        extends: true,
        test: {
          name: 'jsxml',
          include: [...XML_JS_SUITES],
          setupFiles: [XML_JS_SETUP],
          env: { VITEST_XML_PARSER: 'js' },
        },
      },
    ],
  },
});
