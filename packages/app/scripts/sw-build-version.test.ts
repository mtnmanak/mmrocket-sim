import { expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { APP_NAVIGATION, workerBuild, workerPrecacheCheck } from '../vite.config.js';

it.each(['0.210', '0.211', '1.2.3'])('emits worker identity for %s before workbox scans the output', version => {
  const { plugin, importScripts } = workerBuild(version);
  const emitFile = vi.fn();
  // Vite writes generateBundle assets before PWA's closeBundle generates sw.js.
  plugin.generateBundle.call({ emitFile } as unknown as ThisParameterType<typeof plugin.generateBundle>);
  expect(plugin.apply).toBe('build');
  expect(emitFile).toHaveBeenCalledExactlyOnceWith({
    type: 'asset', fileName: `sw-build-${version}.js`, source: `self.__MMR_BUILD_VERSION = "${version}";`,
  });
  expect(importScripts).toEqual(['sw-update-protocol-v1.js', `sw-build-${version}.js`]);
});

it('changes the import filename with the build version to avoid a cached import from another release', () => {
  expect(workerBuild('0.210').importScripts[1]).not.toBe(workerBuild('0.211').importScripts[1]);
});

it('Dec21:S11-b1 checks every manifest entry without modifying the precache', async () => {
  const shellHtml = '<meta name="mmr-headers-revision" content="test-revision">'
    + '<script type="module" src="./assets/index-this-build.js"></script>';
  const source = workerPrecacheCheck([
    { url: 'index.html', revision: 'this-shell' },
    { url: 'assets/index-this-build.js', revision: null },
    { url: 'assets/other.js', revision: null },
  ], shellHtml);
  const scope = 'https://app.test/sim/';
  const shell = `${scope}index.html?__WB_REVISION__=this-shell`;
  const chunk = `${scope}assets/index-this-build.js`;
  const main = `${scope}assets/other.js`;
  const html = new Response(shellHtml, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  const script = new Response('', { headers: { 'Content-Type': 'text/javascript' } });
  const cached = new Map([[chunk, script], [main, script], [`${scope}index.html?__WB_REVISION__=another-shell`, html]]);
  const match = vi.fn(async (key: string) => cached.get(key)?.clone());
  const open = vi.fn();
  let onMessage!: (event: unknown) => void;
  runInNewContext(source, { URL, caches: { match, open }, self: {
    registration: { scope }, addEventListener: (name: string, cb: typeof onMessage) => { if (name === 'message') onMessage = cb; },
  } });
  const ask = async (ready: boolean) => {
    const postMessage = vi.fn();
    const waitUntil = vi.fn();
    onMessage({ data: { type: 'MMR_PRECACHE_READY' }, ports: [{ postMessage }], waitUntil });
    await waitUntil.mock.calls[0]![0];
    expect(postMessage).toHaveBeenCalledExactlyOnceWith({ ready, repairing: false });
  };
  await ask(false);
  cached.set(shell, html);
  await ask(true);
  cached.delete(main);
  await ask(false);
  cached.set(main, html);
  await ask(false);
  expect(cached.get(main)).toBe(html);
  expect(open).not.toHaveBeenCalled();
  expect(match).toHaveBeenCalledWith(shell, { cacheName: `workbox-precache-v2-${scope}` });
});

it('Dec21:S11-b2 ships a top-level 404 page with a root link and no asset requests', () => {
  const page = readFileSync(new URL('../public/404.html', import.meta.url), 'utf8');
  expect(page).toContain('This address does not exist');
  expect(page).toMatch(/<a href="\/">/);
  expect(page).not.toMatch(/<(?:script|link|img|iframe)\b|\burl\s*\(/i);
});

it('Dec21:S11-b5 allows the shell fallback only at the app address', () => {
  const configText = readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8');
  expect(configText).toContain('navigateFallbackAllowlist: [APP_NAVIGATION]');
  for (const path of ['/', '/?print=1', '/?tour=1', '/index.html', '/index.html?share=1']) {
    expect(APP_NAVIGATION.test(path), path).toBe(true);
  }
  for (const path of ['/old-bookmark/', '/missing.js', '/releases', '/releases/?ref=forum', '/sitemap.xml', '/api/guide', '/other/index.html']) {
    expect(APP_NAVIGATION.test(path), path).toBe(false);
  }
});

it.each([
  ['release-notes', 'RELEASES_NAVIGATION'],
  ['sitemap', 'SITEMAP_NAVIGATION'],
])('Dec21:S11-b5 removes the retired navigation export from %s and its declarations', (module, retiredExport) => {
  for (const extension of ['mjs', 'd.mts']) {
    expect(readFileSync(new URL(`./${module}.${extension}`, import.meta.url), 'utf8')).not.toContain(retiredExport);
  }
});
