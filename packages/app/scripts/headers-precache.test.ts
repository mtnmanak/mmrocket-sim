import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { build, loadConfigFromFile } from 'vite';
import { expect, it, vi } from 'vitest';

type WorkerEvent = {
  data?: { type: string };
  ports?: { postMessage: (result: { ready: boolean | null }) => void }[];
  request?: Request;
  respondWith?: (response: Promise<Response>) => void;
  waitUntil: (promise: Promise<unknown>) => void;
};
class ExtendableEvent {
  constructor(event: WorkerEvent) { Object.assign(this, event); }
}
class FetchEvent extends ExtendableEvent {}

async function checkEmittedWorker(dist: string, source: string, shellHtml: string) {
  const scope = 'https://app.test/sim/';
  const cacheName = `workbox-precache-v2-${scope}`;
  const listeners = new Map<string, ((event: WorkerEvent) => void)[]>();
  const entries = new Map<string, Response>();
  const match = vi.fn(async (key: string | Request) => entries.get(typeof key === 'string' ? key : key.url)?.clone());
  const put = vi.fn(async (key: string, response: Response) => { entries.set(key, response); });
  const remove = vi.fn(async (key: string | Request) => entries.delete(typeof key === 'string' ? key : key.url));
  let cacheExists = false;
  const open = vi.fn(async () => {
    cacheExists = true;
    return { match, put, delete: remove, keys: async () => [...entries.keys()].map(key => new Request(key)) };
  });
  const fetch = vi.fn<(request: string | Request, init?: RequestInit) => Promise<Response>>();
  const runtime: Record<string, unknown> = {};
  let manifest: { url: string; revision: string | null }[] = [];
  const define = ([dependency]: string[], factory: (runtime: unknown) => void) => {
    if (dependency === 'exports') { factory(runtime); return; }
    const precacheAndRoute = runtime.precacheAndRoute as (files: typeof manifest, options: unknown) => void;
    factory({ ...runtime, precacheAndRoute: (files: typeof manifest, options: unknown) => {
      manifest = files;
      precacheAndRoute(files, options);
    } });
  };
  const location = new URL('sw.js', scope);
  const globals = { AbortController, URL, Request, Response, ExtendableEvent, FetchEvent, location, define, fetch,
    navigator: { userAgent: 'worker fixture' }, __WB_DISABLE_DEV_LOGS: true,
    setTimeout, importScripts() {}, registration: { scope }, clients: { claim: vi.fn() },
    addEventListener(name: string, listener: (event: WorkerEvent) => void) {
      const events = listeners.get(name) ?? [];
      events.push(listener);
      listeners.set(name, events);
    }, caches: {
      open, match: async (key: string | Request, options: { cacheName: string }) => {
        expect(options.cacheName).toBe(cacheName);
        return match(key);
      }, has: async () => cacheExists, keys: async () => [cacheName],
    },
  };
  const context = createContext({ ...globals, self: globals });
  const runtimeFile = readdirSync(dist).find(file => /^workbox-[\da-f]+\.js$/.test(file))!;
  runInContext(readFileSync(join(dist, runtimeFile), 'utf8'), context);
  runInContext(source, context);

  async function dispatch(name: string, event: Omit<WorkerEvent, 'waitUntil'>) {
    const work: Promise<unknown>[] = [];
    const init: WorkerEvent = { ...event, waitUntil: promise => { work.push(promise); } };
    for (const listener of listeners.get(name) ?? []) {
      listener((name === 'fetch' ? new FetchEvent(init) : new ExtendableEvent(init)) as WorkerEvent);
    }
    await Promise.all(work);
  }
  async function ask(type = 'MMR_PRECACHE_READY') {
    const postMessage = vi.fn();
    await dispatch('message', { data: { type }, ports: [{ postMessage }] });
    expect(postMessage).toHaveBeenCalledOnce();
    return postMessage.mock.calls[0]![0];
  }
  const repair = () => ask('MMR_PRECACHE_REPAIR');
  const key = (url: string) => {
    const file = manifest.find(entry => entry.url === url)!;
    const address = new URL(file.url, scope);
    if (file.revision) address.searchParams.set('__WB_REVISION__', file.revision);
    return address.href;
  };
  const page = () => new Response(shellHtml, { headers: { 'Content-Type': 'text/html' } });
  const asset = () => new Response('asset', { headers: { 'Content-Type': 'application/octet-stream' } });
  const font = 'practice.woff2';
  const startup = manifest.find(({ url }) => /^assets\/index-.*\.js$/.test(url))!.url;
  const fill = () => manifest.forEach(({ url }) => entries.set(key(url), url === 'index.html' ? page() : asset()));
  const network = async (request: string | Request) => String(request instanceof Request ? request.url : request).endsWith('/index.html') ? page() : asset();

  expect(await ask()).toEqual({ ready: false });
  expect(open).not.toHaveBeenCalled();
  fetch.mockImplementation(network);
  expect(await repair()).toEqual({ ready: true });
  expect(fetch).toHaveBeenCalledTimes(manifest.length);
  expect([...entries.keys()].sort()).toEqual(manifest.map(({ url }) => key(url)).sort());
  expect(await ask()).toEqual({ ready: true });

  for (const file of ['manifest.webmanifest', 'og-card.jpg']) {
    entries.delete(key(file));
    expect(await ask(), file).toEqual({ ready: false });
    entries.set(key(file), asset());
  }
  entries.delete(key(font));
  fetch.mockClear();
  const redirected = asset();
  Object.defineProperty(redirected, 'redirected', { value: true });
  fetch.mockResolvedValueOnce(redirected);
  expect(await Promise.all([repair(), repair()])).toEqual([{ ready: true }, { ready: true }]);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(`${scope}${font}`, { cache: 'reload', signal: expect.any(AbortSignal) });
  expect(entries.get(key(font))?.redirected).toBe(false);
  expect(await entries.get(key(font))?.clone().text()).toBe('asset');

  entries.set(key(startup), page());
  fetch.mockReset().mockRejectedValue(new Error('offline'));
  const prior = [...entries.keys()].filter(entry => entry !== key(startup));
  expect(await repair()).toEqual({ ready: false });
  expect([...entries.keys()]).toEqual(prior);
  expect(remove).toHaveBeenCalledExactlyOnceWith(key(startup));

  entries.delete(key(font));
  fetch.mockReset().mockImplementation(async request => request === `${scope}${font}` ? new Response(null, { status: 503 }) : asset());
  expect(await repair()).toEqual({ ready: false });
  expect(entries.has(key(startup))).toBe(true);
  expect(entries.has(key(font))).toBe(false);
  fetch.mockResolvedValueOnce(page());
  expect(await repair()).toEqual({ ready: false });
  expect(entries.has(key(font))).toBe(false);

  entries.delete(key(startup));
  fetch.mockImplementation(network);
  put.mockImplementationOnce(async () => { throw new Error('Quota exceeded'); });
  expect(await repair()).toEqual({ ready: false });
  expect([key(font), key(startup)].filter(entry => entries.has(entry))).toHaveLength(1);

  entries.delete(key('index.html'));
  fetch.mockImplementation(async request => request === `${scope}index.html`
    ? new Response(shellHtml.replace(startup, 'assets/index-newer.js') + `<!-- ${startup} -->`) : asset());
  expect(await repair()).toEqual({ ready: false });
  expect(entries.has(key('index.html'))).toBe(false);
  // The same module with other served headers is a newer build's page too.
  const marker = /(name="mmr-headers-revision" content=")[^"]+/;
  expect(shellHtml).toMatch(marker);
  fetch.mockImplementation(async request => request === `${scope}index.html`
    ? new Response(shellHtml.replace(marker, '$1newer')) : asset());
  expect(await repair()).toEqual({ ready: false });
  expect(entries.has(key('index.html'))).toBe(false);

  // A new version takes over: a download that hangs ends at once, and the next repair starts afresh.
  entries.set(key('index.html'), page());
  entries.delete(key(font));
  fetch.mockReset().mockImplementation((_request, init) => new Promise((_resolve, reject) => {
    init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason as Error));
  }));
  const hanging = repair();
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  await ask('MMR_PRECACHE_STOP');
  expect(await hanging).toEqual({ ready: false });
  fetch.mockImplementation(network);
  expect(await repair()).toEqual({ ready: true });
  // Without a repair there is nothing to end.
  await ask('MMR_PRECACHE_STOP');
  expect(await ask()).toEqual({ ready: true });

  fetch.mockClear();
  match.mockRejectedValue(new Error('Cache Storage unavailable'));
  expect(await ask()).toEqual({ ready: null });
  expect(await repair()).toEqual({ ready: null });
  expect(fetch).not.toHaveBeenCalled();
  match.mockImplementation(async key => entries.get(typeof key === 'string' ? key : key.url)?.clone());

  fill();
  entries.set(key(startup), page());
  fetch.mockImplementation(network);
  await dispatch('activate', {});
  const route = async (address: string) => {
    const respondWith = vi.fn();
    await dispatch('fetch', { request: new Request(new URL(address, scope)), respondWith });
    return await (respondWith.mock.calls[0]?.[0] as Promise<Response> | undefined)?.then(response => response.text());
  };
  expect(entries.has(key(startup))).toBe(false);
  expect(await route(startup)).toBe('asset');
  expect(await route('?mode=test')).toBe(shellHtml);
  expect(await route('index.html?mode=test')).toBe(shellHtml);
  expect(await route('old-bookmark/?mode=test')).toBeUndefined();
}

it('S11-g1 changes the precached shell revision when only the served headers change', async () => {
  const root = mkdtempSync(join(tmpdir(), 'headers-precache-'));
  try {
    const publicDir = join(root, 'public');
    mkdirSync(publicDir);
    writeFileSync(join(root, 'index.html'),
      '<!doctype html><html><head></head><body><script type="module" src="/main.js"></script></body></html>');
    writeFileSync(join(root, 'main.js'), 'document.body.append("Shell");');
    writeFileSync(join(publicDir, 'practice.woff2'), 'fixture font');
    writeFileSync(join(publicDir, 'og-card.jpg'), 'fixture card');
    const SCRIPT_SRC = "script-src 'self' https://static.cloudflareinsights.com";
    const buildWithHeaders = async (permissions: string, csp = SCRIPT_SRC) => {
      writeFileSync(join(publicDir, '_headers'),
        `/*\n  Content-Security-Policy: ${csp}\n  Permissions-Policy: ${permissions}\n`);
      const loaded = await loadConfigFromFile({ command: 'build', mode: 'production' },
        fileURLToPath(new URL('../vite.config.ts', import.meta.url)));
      if (!loaded) throw new Error('App Vite config could not be loaded');
      await build({
        ...loaded.config,
        // The fixture has no React entry or lazy app dialogs to inspect.
        plugins: loaded.config.plugins?.filter((plugin) =>
          !plugin || !('name' in plugin) || plugin.name !== 'lazy-texts-stay-lazy'),
        root,
        configFile: false,
        logLevel: 'error',
      });
      const html = readFileSync(join(root, 'dist', 'index.html'), 'utf8');
      const sw = readFileSync(join(root, 'dist', 'sw.js'), 'utf8');
      const revision = sw.match(/["']?\burl["']?\s*:\s*"index\.html",\s*["']?revision["']?\s*:\s*"([a-f0-9]+)"/)?.[1];
      expect(revision).toBeDefined();
      expect(sw).not.toMatch(/["']?\burl["']?\s*:\s*"_headers"/);
      return { html, revision, sw };
    };

    await expect(buildWithHeaders('geolocation=(self)')).rejects.toThrow('The build must include 404.html.');
    writeFileSync(join(publicDir, '404.html'), '<!doctype html><title>Page missing</title>');
    const before = await buildWithHeaders('geolocation=(self)');
    const rebuilt = await buildWithHeaders('geolocation=(self)');
    expect(rebuilt.revision).toBe(before.revision);

    const after = await buildWithHeaders('geolocation=()');
    expect(after.revision).not.toBe(before.revision);
    expect(after.sw).not.toBe(before.sw);
    expect(after.html).not.toBe(before.html);

    const cspOnly = await buildWithHeaders('geolocation=(self)', `${SCRIPT_SRC}; img-src 'self'`);
    expect(cspOnly.revision).not.toBe(before.revision);
    expect(cspOnly.sw).not.toBe(before.sw);
    expect(cspOnly.html).not.toBe(before.html);

    await checkEmittedWorker(join(root, 'dist'), cspOnly.sw, cspOnly.html);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
