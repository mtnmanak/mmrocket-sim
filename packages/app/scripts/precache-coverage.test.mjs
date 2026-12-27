/**
 * precache-coverage.mjs is the post-build check that the offline service worker
 * precaches every file the build ships (vite.config.ts runs it after each
 * `vite build`). Its failure mode would be silence — a check that passes
 * everything — so these pin that it reports a gap, reads both manifest shapes
 * workbox writes, and refuses to answer from a manifest it cannot read.
 */
import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkDist, duplicatePrecacheUrls, precachedUrls, uncachedFiles } from './precache-coverage.mjs';

// The prompt-mode sw.js shape (minified by workbox), cut to five entries.
const SW_MIN = 'define(["./workbox-9c191d2f"],function(e){"use strict";importScripts("sw-update-protocol-v1.js","sw-build-0.210.js"),'
  + 'self.addEventListener("message",e=>{e.data&&"SKIP_WAITING"===e.data.type&&self.skipWaiting()}),'
  + 'e.clientsClaim(),e.precacheAndRoute([{url:"sw-update-protocol-v1.js",revision:"protocol"},'
  + '{url:"sw-build-0.210.js",revision:"build"},'
  + '{url:"index.html",revision:"670f93746ee9d9471ade235d6a6ef449"},'
  + '{url:"assets/index-C7tKBouI.js",revision:null},'
  + '{url:"assets/rajdhani-latin-600-normal-CXCVEoA9.woff2",revision:null}],{})});';

describe('precache coverage — every built file is offline, or deliberately not', () => {
  it('reads the manifest of a minified sw.js, and of an unminified one', () => {
    expect([...precachedUrls(SW_MIN)]).toEqual([
      'sw-update-protocol-v1.js', 'sw-build-0.210.js', 'index.html', 'assets/index-C7tKBouI.js', 'assets/rajdhani-latin-600-normal-CXCVEoA9.woff2',
    ]);
    const dev = 'define(["./workbox-9c191d2f"], function (workbox) {\n'
      + 'workbox.precacheAndRoute([{\n  "url": "index.html",\n  "revision": "abc"\n}], {});\n});';
    expect([...precachedUrls(dev)]).toEqual(['index.html']);
    // Workbox's own unminified generateSW output wraps the factory in parentheses.
    const wrapped = "define(['./workbox-972e0084'], (function (workbox) { 'use strict';\n"
      + 'workbox.precacheAndRoute([{\n  "url": "index.html",\n  "revision": "abc"\n}], {});\n}));';
    expect([...precachedUrls(wrapped)]).toEqual(['index.html']);
  });

  it('names a built file of a type the glob does not cover', () => {
    // The failure this exists for: an .svg (or .wasm, or .json chunk) ships and
    // works online, and is missing offline at the field.
    expect(uncachedFiles([
      'index.html', 'assets/index-C7tKBouI.js', 'assets/rajdhani-latin-600-normal-CXCVEoA9.woff2',
      'assets/logo-Ab12Cd34.svg',
    ], SW_MIN)).toEqual(['assets/logo-Ab12Cd34.svg']);
  });

  it('only reads entries passed to precacheAndRoute for coverage and duplicates', () => {
    const worker = SW_MIN + '\nconst diagnostics = [{url:"needed.wasm"}, {url:"index.html"}];';
    expect(uncachedFiles(['index.html', 'needed.wasm'], worker)).toEqual(['needed.wasm']);
    expect(duplicatePrecacheUrls(worker)).toEqual([]);
    expect(() => uncachedFiles(['needed.wasm'], 'const diagnostic = {url:"needed.wasm"};'))
      .toThrow(/no precache entries/);
  });

  it('ignores a same-name diagnostics method even inside the Workbox factory', () => {
    const diagnostic = 'diagnostic.precacheAndRoute([{url:"needed.wasm"}, {url:"index.html"}])';
    const worker = SW_MIN.replace('e.clientsClaim()', `${diagnostic},e.clientsClaim()`);
    expect(uncachedFiles(['index.html', 'needed.wasm'], worker)).toEqual(['needed.wasm']);
    expect(duplicatePrecacheUrls(worker)).toEqual([]);
    expect(() => uncachedFiles(['needed.wasm'], diagnostic)).toThrow(/no precache entries/);
  });

  it.each([
    ['sw-update-protocol-v1.js', 'protocol'], ['sw-build-0.210.js', 'build'],
  ])('requires the imported %s in the precache exactly once', (file, revision) => {
    expect(uncachedFiles([file], SW_MIN)).toEqual([]);
    const missing = SW_MIN.replace(`{url:"${file}",revision:"${revision}"},`, '');
    expect(uncachedFiles([file], missing)).toEqual([file]);
    const twice = SW_MIN.replace('{url:"index.html",', `{url:"${file}",revision:"other"},{url:"index.html",`);
    expect(duplicatePrecacheUrls(twice)).toEqual([file]);
  });

  it('leaves out the service worker, its runtime, version.json and host header rules on purpose', () => {
    expect(uncachedFiles(['index.html', 'sw.js', 'workbox-9c191d2f.js', 'version.json', '_headers'], SW_MIN)).toEqual([]);
    // Only the runtime's own name: an app chunk that merely starts "workbox-"
    // (vite names one workbox-window.prod.es5-<hash>.js) is still checked.
    expect(uncachedFiles(['workbox-window.prod.es5-BqEJf4Xk.js'], SW_MIN))
      .toEqual(['workbox-window.prod.es5-BqEJf4Xk.js']);
  });

  it('deliberately excludes the crawler sitemap, while still checking other XML assets', () => {
    expect(uncachedFiles(['index.html', 'sitemap.xml', 'assets/design.xml'], SW_MIN)).toEqual(['assets/design.xml']);
  });

  it('names a URL the manifest lists twice (workbox refuses it once the revisions differ)', () => {
    // vite-plugin-pwa appends includeAssets and the manifest icons to the glob
    // matches, so a favicon both globbed and named in includeAssets was listed
    // twice (v0.194 shipped six such pairs, harmless only while the revisions match).
    expect(duplicatePrecacheUrls(SW_MIN)).toEqual([]);
    const twice = SW_MIN.replace('{url:"assets/index-C7tKBouI.js",revision:null},',
      '{url:"favicon.ico",revision:"ab"},{url:"assets/index-C7tKBouI.js",revision:null},{url:"favicon.ico",revision:"ab"},');
    expect(duplicatePrecacheUrls(twice)).toEqual(['favicon.ico']);
  });

  it('refuses to pass anything when it cannot read the manifest at all', () => {
    expect(() => uncachedFiles(['index.html'], 'self.skipWaiting();')).toThrow(/no precache entries/);
  });

  it('walks a real dist directory, subfolders included', () => {
    const dist = mkdtempSync(join(tmpdir(), 'precache-'));
    try {
      mkdirSync(join(dist, 'assets'));
      writeFileSync(join(dist, 'sw.js'), SW_MIN);
      writeFileSync(join(dist, 'workbox-9c191d2f.js'), '');
      for (const f of ['index.html', 'assets/index-C7tKBouI.js',
        'assets/rajdhani-latin-600-normal-CXCVEoA9.woff2', 'assets/engine-0a1b2c3d.wasm']) {
        writeFileSync(join(dist, f), '');
      }
      expect(() => checkDist(dist)).toThrow('The build must include 404.html.');
      writeFileSync(join(dist, '404.html'), '');
      expect(() => checkDist(dist)).toThrow('The build must include LICENSE.txt.');
      writeFileSync(join(dist, 'LICENSE.txt'), '');
      expect(() => checkDist(dist)).toThrow('The build must include THIRD-PARTY-NOTICES.txt.');
      writeFileSync(join(dist, 'THIRD-PARTY-NOTICES.txt'), '');
      expect(() => checkDist(dist)).toThrow(/sw\.js.*offline copy check/);
      writeFileSync(join(dist, 'sw.js'), SW_MIN + "\nself.addEventListener('message', event => {\n"
        + "  const type = event.data?.type;\n  if (type !== 'MMR_PRECACHE_READY' || !event.ports[0]) return;\n});");
      expect(checkDist(dist)).toEqual(['assets/engine-0a1b2c3d.wasm']);
      rmSync(join(dist, 'sw.js'));
      expect(() => checkDist(dist)).toThrow(/no sw\.js/);
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });

  it('Dec21:S5b-2 requires a notice for each rendered Workbox module', () => {
    const dist = mkdtempSync(join(tmpdir(), 'precache-licences-'));
    try {
      for (const file of ['index.html', '404.html', 'LICENSE.txt']) writeFileSync(join(dist, file), '');
      writeFileSync(join(dist, 'sw.js'), SW_MIN + "\nif (type !== 'MMR_PRECACHE_READY') {}");
      writeFileSync(join(dist, 'workbox-9c191d2f.js'), 'try{self["workbox:expiration:7.4.0"]&&_()}catch(e){}');
      const notices = join(dist, 'THIRD-PARTY-NOTICES.txt');
      writeFileSync(notices, 'workbox-expiration-extra 7.4.0 — MIT\n\nLicence text\n');
      expect(() => checkDist(dist)).toThrow('THIRD-PARTY-NOTICES.txt must include workbox-expiration.');
      writeFileSync(notices, 'workbox-expiration 7.4.0 — MIT\n\nLicence text\n');
      expect(checkDist(dist)).toEqual([]);
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });

  it.each(['(?<=\\d)', '(?<![a-z])'])('refuses a built file with the lookbehind %s', pattern => {
    const dist = mkdtempSync(join(tmpdir(), 'precache-lookbehind-'));
    try {
      for (const file of ['index.html', '404.html', 'LICENSE.txt', 'THIRD-PARTY-NOTICES.txt']) writeFileSync(join(dist, file), '');
      writeFileSync(join(dist, 'sw.js'), SW_MIN + "\nif (type !== 'MMR_PRECACHE_READY') {}");
      mkdirSync(join(dist, 'assets'));
      const chunk = join(dist, 'assets', 'index-C7tKBouI.js');
      writeFileSync(chunk, 'const named = /(?<year>\\d{4})/;');
      expect(checkDist(dist)).toEqual([]);
      writeFileSync(chunk, `RegExp(\`${pattern}x\`)`);
      expect(() => checkDist(dist)).toThrow('Safari before 16.4: assets/index-C7tKBouI.js.');
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });
});
