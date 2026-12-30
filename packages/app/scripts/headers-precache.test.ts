import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { build, loadConfigFromFile } from 'vite';
import { expect, it, vi } from 'vitest';

type WorkerEvent = {
  type?: string;
  data?: { type: string };
  ports?: { postMessage: (result: { ready: boolean | null; repairing: boolean }) => void }[];
  request?: Request;
  respondWith?: (response: Promise<Response>) => void;
  waitUntil: (promise: Promise<unknown>) => void;
};
class ExtendableEvent {
  constructor(event: WorkerEvent) { Object.assign(this, event); }
}
class FetchEvent extends ExtendableEvent {}

async function checkEmittedWorker(dist: string, source: string, shellHtml: string,
  previous: { sw: string; html: string; revision: string }) {
  const scope = 'https://app.test/sim/';
  const cacheName = `workbox-precache-v2-${scope}`;
  const entries = new Map<string, Response>();
  const match = vi.fn(async (key: string | Request) => entries.get(typeof key === 'string' ? key : key.url)?.clone());
  const put = vi.fn(async (key: string | Request, response: Response) => {
    entries.set(typeof key === 'string' ? key : key.url, response);
  });
  const remove = vi.fn(async (key: string | Request) => entries.delete(typeof key === 'string' ? key : key.url));
  let cacheExists = false;
  const open = vi.fn(async () => {
    cacheExists = true;
    return { match, put, delete: remove, keys: async () => [...entries.keys()].map(key => new Request(key)) };
  });
  const fetch = vi.fn<(request: string | Request, init?: RequestInit) => Promise<Response>>();
  let manifest: { url: string; revision: string | null }[] = [];
  const location = new URL('sw.js', scope);
  let clock = 0;
  /** The timers of a minute, to be run by hand: how long a download may stay silent. */
  const minutes = new Map<number, () => void>();
  let timers = 0;
  const globals = { performance: { now: () => clock }, AbortController, Blob, Headers, URL, Request, Response, ExtendableEvent, FetchEvent, location, fetch,
    navigator: { userAgent: 'worker fixture' }, __WB_DISABLE_DEV_LOGS: true,
    setTimeout: (run: () => void, ms: number) => {
      if (ms !== 60_000) return setTimeout(run, ms);
      minutes.set(--timers, run);
      return timers;
    },
    clearTimeout: (id: number | undefined) => { if (id !== undefined && id < 0) minutes.delete(id); else clearTimeout(id); }, importScripts() {}, registration: { scope },
    caches: {
      open, match: async (key: string | Request, options: { cacheName: string }) => {
        expect(options.cacheName).toBe(cacheName);
        return match(key);
      }, has: async () => cacheExists, keys: async () => [cacheName],
    },
  };
  const runtimeFile = readdirSync(dist).find(file => /^workbox-[\da-f]+\.js$/.test(file))!;
  const runtimeSource = readFileSync(join(dist, runtimeFile), 'utf8');
  function boot(workerSource: string, captureManifest = false) {
    const runtime: Record<string, unknown> = {};
    const listeners = new Map<string, ((event: WorkerEvent) => void)[]>();
    const skipWaiting = vi.fn();
    const define = ([dependency]: string[], factory: (runtime: unknown) => void) => {
      if (dependency === 'exports') { factory(runtime); return; }
      const precacheAndRoute = runtime.precacheAndRoute as (files: typeof manifest, options: unknown) => void;
      factory({ ...runtime, precacheAndRoute: (files: typeof manifest, options: unknown) => {
        if (captureManifest) manifest = files;
        precacheAndRoute(files, options);
      } });
    };
    const self = { ...globals, define, skipWaiting, clients: { claim: vi.fn() },
      addEventListener(name: string, listener: (event: WorkerEvent) => void) {
        const events = listeners.get(name) ?? [];
        events.push(listener);
        listeners.set(name, events);
      },
    };
    const context = createContext({ ...self, self });
    runInContext(runtimeSource, context);
    runInContext(workerSource, context);

    async function dispatch(name: string, event: Omit<WorkerEvent, 'waitUntil'>) {
      const work: Promise<unknown>[] = [];
      const init: WorkerEvent = { ...event, type: name, waitUntil: promise => { work.push(promise); } };
      for (const listener of listeners.get(name) ?? []) {
        listener((name === 'fetch' ? new FetchEvent(init) : new ExtendableEvent(init)) as WorkerEvent);
      }
      await Promise.all(work);
    }
    return { dispatch, skipWaiting };
  }
  const { dispatch, skipWaiting } = boot(source, true);
  const older = boot(previous.sw);
  async function ask(type = 'MMR_PRECACHE_READY') {
    const postMessage = vi.fn();
    await dispatch('message', { data: { type }, ports: [{ postMessage }] });
    expect(postMessage).toHaveBeenCalledOnce();
    return postMessage.mock.calls[0]![0];
  }
  /** Ask for the files, wait for the download that this starts, ask again. */
  const repair = async () => {
    clock += 5000;
    let answer = await ask('MMR_PRECACHE_REPAIR');
    await vi.waitFor(async () => { answer = await ask(); expect(answer.repairing).toBe(false); });
    return answer;
  };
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

  const oldKey = `${scope}index.html?__WB_REVISION__=${previous.revision}`;
  const moduleTag = shellHtml.match(/<script\b[^>]+type="module"[^>]+><\/script>/)![0];
  const headersTag = shellHtml.match(/<meta\b[^>]+name="mmr-headers-revision"[^>]+>/)![0];
  const serve = (html: string) => fetch.mockImplementation(async request =>
    (request instanceof Request ? request.url : request) === `${scope}index.html`
      ? new Response(html, { headers: { 'Content-Type': 'text/html' } }) : asset());
  const route = async (address: string, send = dispatch) => {
    const respondWith = vi.fn();
    await send('fetch', { request: new Request(new URL(address, scope)), respondWith });
    return await (respondWith.mock.calls[0]?.[0] as Promise<Response> | undefined)?.then(response => response.text());
  };
  serve(previous.html);
  await older.dispatch('install', {});
  await older.dispatch('activate', {});
  for (const html of ['<html>Network filter</html>', `<!-- ${moduleTag}${headersTag} -->`,
    `<script>const saved = '${moduleTag.replace('</script>', '')}${headersTag}';</script>`,
    `<template>${moduleTag}${headersTag}</template>`]) {
    serve(html);
    await expect(dispatch('install', {})).rejects.toThrow(/app shell/i);
    fetch.mockRejectedValue(new Error('offline'));
    expect(await route('index.html', older.dispatch)).toBe(previous.html);
    expect(skipWaiting).not.toHaveBeenCalled();
    expect(entries.has(key('index.html'))).toBe(false);
  }
  serve(shellHtml);
  await dispatch('install', {});
  expect(await route('index.html', older.dispatch)).toBe(previous.html);
  await dispatch('message', { data: { type: 'SKIP_WAITING' } });
  expect(skipWaiting).toHaveBeenCalledOnce();
  await dispatch('activate', {});
  expect(entries.has(oldKey)).toBe(false);
  expect(await route('index.html')).toBe(shellHtml);
  // A bad shell cannot leave a first visit controlled by a worker with no page.
  entries.clear();
  serve(shellHtml.replace(moduleTag, ''));
  await expect(dispatch('install', {})).rejects.toThrow(/app shell/i);
  expect(entries.has(key('index.html'))).toBe(false);

  const beacon = shellHtml.replace('</body>', "<script defer src='https://static.cloudflareinsights.com/beacon.min.js'></script></body>");
  serve(beacon);
  await dispatch('install', {});
  expect(await entries.get(key('index.html'))?.clone().text()).toBe(beacon);
  expect(await ask()).toEqual({ ready: true, repairing: false });
  entries.clear();
  serve(shellHtml);
  await dispatch('install', {});
  await dispatch('activate', {});
  expect(await ask()).toEqual({ ready: true, repairing: false });
  entries.clear();
  open.mockClear();
  fetch.mockClear();
  remove.mockClear();

  expect(await ask()).toEqual({ ready: false, repairing: false });
  expect(open).not.toHaveBeenCalled();
  fetch.mockImplementation(network);
  expect(await repair()).toEqual({ ready: true, repairing: false });
  expect(fetch).toHaveBeenCalledTimes(manifest.length);
  expect([...entries.keys()].sort()).toEqual(manifest.map(({ url }) => key(url)).sort());
  expect(await ask()).toEqual({ ready: true, repairing: false });

  const marker = /(name="mmr-headers-revision" content=")[^"]+/;
  expect(shellHtml).toMatch(marker);
  for (const stale of [shellHtml.replace(startup, 'assets/index-newer.js'), shellHtml.replace(marker, '$1newer'), '<html>Network filter</html>']) {
    entries.set(key('index.html'), new Response(stale, { headers: { 'Content-Type': 'text/html' } }));
    expect(await ask()).toEqual({ ready: false, repairing: false });
    fetch.mockClear();
    expect(await repair()).toEqual({ ready: true, repairing: false });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(`${scope}index.html`, { cache: 'reload', signal: expect.any(AbortSignal) });
    expect(remove).toHaveBeenCalledExactlyOnceWith(key('index.html'));
    remove.mockClear();
  }

  for (const file of ['manifest.webmanifest', 'og-card.jpg']) {
    entries.delete(key(file));
    expect(await ask(), file).toEqual({ ready: false, repairing: false });
    entries.set(key(file), asset());
  }
  entries.delete(key(font));
  fetch.mockClear();
  const redirected = new Response('asset', { headers: { 'Content-Type': 'application/octet-stream', 'Content-Encoding': 'br', 'Content-Length': '3' } });
  Object.defineProperty(redirected, 'redirected', { value: true });
  fetch.mockResolvedValueOnce(redirected);
  expect(await Promise.all([repair(), repair()])).toEqual([{ ready: true, repairing: false }, { ready: true, repairing: false }]);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(`${scope}${font}`, { cache: 'reload', signal: expect.any(AbortSignal) });
  expect(minutes.size).toBe(0);
  expect(entries.get(key(font))?.redirected).toBe(false);
  expect(entries.get(key(font))?.headers.get('Content-Type')).toBe('application/octet-stream');
  expect(entries.get(key(font))?.headers.has('Content-Encoding')).toBe(false);
  expect(entries.get(key(font))?.headers.has('Content-Length')).toBe(false);
  expect(await entries.get(key(font))?.clone().text()).toBe('asset');

  entries.set(key(startup), page());
  fetch.mockReset().mockRejectedValue(new Error('offline'));
  const prior = [...entries.keys()].filter(entry => entry !== key(startup));
  expect(await repair()).toEqual({ ready: false, repairing: false });
  expect([...entries.keys()]).toEqual(prior);
  expect(remove).toHaveBeenCalledExactlyOnceWith(key(startup));

  entries.delete(key(font));
  fetch.mockReset().mockImplementation(async request => request === `${scope}${font}` ? new Response(null, { status: 503 }) : asset());
  expect(await repair()).toEqual({ ready: false, repairing: false });
  expect(entries.has(key(startup))).toBe(true);
  expect(entries.has(key(font))).toBe(false);
  fetch.mockResolvedValueOnce(page());
  expect(await repair()).toEqual({ ready: false, repairing: false });
  expect(entries.has(key(font))).toBe(false);

  entries.delete(key(startup));
  fetch.mockImplementation(network);
  put.mockImplementationOnce(async () => { throw new Error('Quota exceeded'); });
  expect(await repair()).toEqual({ ready: false, repairing: false });
  expect([key(font), key(startup)].filter(entry => entries.has(entry))).toHaveLength(1);

  entries.delete(key('index.html'));
  fetch.mockImplementation(async request => request === `${scope}index.html`
    ? new Response(shellHtml.replace(startup, 'assets/index-newer.js') + `<!-- ${startup} -->`) : asset());
  expect(await repair()).toEqual({ ready: false, repairing: false });
  expect(entries.has(key('index.html'))).toBe(false);
  // The same module with other served headers is a newer build's page too.
  fetch.mockImplementation(async request => request === `${scope}index.html`
    ? new Response(shellHtml.replace(marker, '$1newer')) : asset());
  expect(await repair()).toEqual({ ready: false, repairing: false });
  expect(entries.has(key('index.html'))).toBe(false);

  // A download that hangs belongs to no event, so a new version can take over; the worker says that it runs and starts no second one.
  entries.set(key('index.html'), page());
  entries.delete(key(font));
  clock += 5000;
  let deliver!: (response: Response) => void;
  fetch.mockReset().mockReturnValue(new Promise(resolve => { deliver = resolve; }));
  expect(await ask('MMR_PRECACHE_REPAIR')).toEqual({ ready: false, repairing: true });
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  expect(await ask('MMR_PRECACHE_REPAIR')).toEqual({ ready: false, repairing: true });
  expect(await ask()).toEqual({ ready: false, repairing: true });
  expect(fetch).toHaveBeenCalledOnce();
  deliver(new Response(null, { status: 503 }));
  await vi.waitFor(async () => expect(await ask()).toEqual({ ready: false, repairing: false }));
  // Three at a time, each with its own minute.
  fill();
  for (const { url } of manifest.slice(0, 5)) entries.delete(key(url));
  clock += 5000;
  const waiting: (() => void)[] = [];
  fetch.mockReset().mockImplementation(request => new Promise(resolve => { waiting.push(() => { void network(request).then(resolve); }); }));
  await ask('MMR_PRECACHE_REPAIR');
  await vi.waitFor(() => expect(waiting).toHaveLength(3));
  await ask();
  expect(waiting).toHaveLength(3);
  expect(minutes.size).toBe(3);
  waiting[0]!();
  await vi.waitFor(() => expect(waiting).toHaveLength(4));
  waiting[1]!();
  await vi.waitFor(() => expect(waiting).toHaveLength(5));
  for (const answer of waiting.slice(2)) answer();
  await vi.waitFor(async () => expect(await ask()).toEqual({ ready: true, repairing: false }));
  entries.delete(key(font));

  // A minute without a byte ends a download: before the answer, in the middle of it, and where a read does not end with its request.
  // Each byte starts the minute again.
  for (const started of [false, true, 'deaf'] as const) {
    clock += 5000;
    let feed!: ReadableStreamDefaultController<Uint8Array>;
    fetch.mockReset().mockImplementation((_request, init) => {
      const lost = (fail: (reason: unknown) => void) => init!.signal!.addEventListener('abort', () => fail(init!.signal!.reason));
      return started ? Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start(controller) { feed = controller; if (started !== 'deaf') lost(reason => controller.error(reason)); } })))
        : new Promise((_resolve, reject) => { lost(reject); });
    });
    await ask('MMR_PRECACHE_REPAIR');
    await vi.waitFor(() => expect(minutes.size).toBe(1));
    if (started) {
      await vi.waitFor(() => expect(feed).toBeDefined());
      const [first] = minutes.keys();
      feed.enqueue(new Uint8Array([1]));
      await vi.waitFor(() => expect([...minutes.keys()]).not.toContain(first));
      expect(minutes.size).toBe(1);
    }
    expect((await ask()).repairing).toBe(true);
    [...minutes.values()][0]!();
    await vi.waitFor(async () => expect(await ask()).toEqual({ ready: false, repairing: false }));
    expect(minutes.size).toBe(0);
    expect(entries.has(key(font))).toBe(false);
  }
  // After a failure the next one waits five seconds.
  fetch.mockReset().mockImplementation(network);
  clock += 4999;
  expect(await ask('MMR_PRECACHE_REPAIR')).toEqual({ ready: false, repairing: false });
  clock += 1;
  expect(await ask('MMR_PRECACHE_REPAIR')).toEqual({ ready: false, repairing: true });
  await vi.waitFor(async () => expect(await ask()).toEqual({ ready: true, repairing: false }));

  fetch.mockClear();
  match.mockRejectedValue(new Error('Cache Storage unavailable'));
  expect(await ask()).toEqual({ ready: null, repairing: false });
  expect(await repair()).toEqual({ ready: null, repairing: false });
  expect(fetch).not.toHaveBeenCalled();
  match.mockImplementation(async key => entries.get(typeof key === 'string' ? key : key.url)?.clone());

  fill();
  entries.set(key(startup), page());
  fetch.mockImplementation(network);
  await dispatch('activate', {});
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
      if (!revision) throw new Error('The emitted worker did not revise index.html.');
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

    await checkEmittedWorker(join(root, 'dist'), cspOnly.sw, cspOnly.html, before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
