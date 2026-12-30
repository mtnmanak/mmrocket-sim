import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { registerSW } from 'virtual:pwa-register';
import { createOfflineStatusStore, offlineStatusText } from './offlineStatus.js';
import { precacheCacheName } from './precacheGuard.js';
import * as precacheGuard from './precacheGuard.js';
import { swUpdate } from './swUpdate.js';

type Options = NonNullable<Parameters<typeof registerSW>[0]>;
const scope = 'https://mmrsim.example/app/';
const controller = { scriptURL: `${scope}sw.js`, state: 'activated' } as ServiceWorker;
const reg = { scope, active: controller } as ServiceWorkerRegistration;
let sw: EventTarget & { controller: ServiceWorker | null; getRegistration: ReturnType<typeof vi.fn> };
let keys: ReturnType<typeof vi.fn>;
let entries: ReturnType<typeof vi.fn>;
let open: ReturnType<typeof vi.fn>;
let options: Options;
let store: ReturnType<typeof createOfflineStatusStore>;
let register: ReturnType<typeof vi.fn<typeof registerSW>>;
let stop: (() => void) | undefined;
const registered = vi.fn();
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

beforeEach(() => {
  store = createOfflineStatusStore();
  sw = Object.assign(new EventTarget(), { controller: null as ServiceWorker | null, getRegistration: vi.fn().mockResolvedValue(reg) });
  keys = vi.fn().mockResolvedValue([precacheCacheName(scope)]);
  entries = vi.fn().mockResolvedValue([new Request(`${scope}index.html`)]);
  open = vi.fn().mockResolvedValue({ keys: entries });
  vi.stubGlobal('navigator', { serviceWorker: sw });
  vi.stubGlobal('caches', { keys, open });
  register = vi.fn<typeof registerSW>((value) => {
    options = value!;
    return async () => {};
  });
  registered.mockClear();
});
afterEach(() => { stop?.(); stop = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
function start() { stop = store.start(register, registered); }

it('Dec21:S11-b1 rejects a populated cache when the controlling worker is missing its shell', async () => {
  const postMessage = vi.fn((_message, [port]: [MessagePort]) => port.postMessage({ ready: false }));
  sw.controller = { ...controller, postMessage } as unknown as ServiceWorker;
  entries.mockResolvedValue([new Request(`${scope}assets/new-entry.js`)]);
  await store.recheck();
  expect(postMessage).toHaveBeenCalledWith({ type: 'MMR_PRECACHE_REPAIR' }, expect.any(Array));
  expect(store.getSnapshot()).toMatchObject({ kind: 'unavailable', reason: 'download missing' });
  expect(open).not.toHaveBeenCalled();
});

it('Dec21:S11-b1 asks the controlling worker when the install says the offline copy is ready', async () => {
  start();
  await settle();
  const postMessage = vi.fn((_message, [port]: [MessagePort]) => port.postMessage({ ready: false }));
  sw.controller = { ...controller, postMessage } as unknown as ServiceWorker;
  options.onOfflineReady?.();
  expect(postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'MMR_PRECACHE_REPAIR' }, expect.any(Array));
  await vi.waitFor(() => expect(store.getSnapshot()).toMatchObject({ kind: 'unavailable', reason: 'download missing' }));
});

/** A page with a worker that answers at once with what `answer` holds; null: it stays silent. */
function live(answer: { ready: boolean | null; repairing?: boolean } | null, onLine = true) {
  vi.useFakeTimers();
  vi.stubGlobal('MessageChannel', class {
    port1 = { onmessage: undefined as ((event: { data: unknown }) => void) | undefined, close() {} };
    port2 = { postMessage: (data: unknown) => this.port1.onmessage?.({ data }), close() {} };
  });
  const win = new EventTarget();
  const nav = { serviceWorker: sw, onLine };
  vi.stubGlobal('window', win);
  vi.stubGlobal('navigator', nav);
  const page = { answer, nav, asked: [] as string[], back: async (event = 'pageshow') => { win.dispatchEvent(new Event(event)); await settle(); },
    pass: async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await settle(); } };
  const postMessage = vi.fn(({ type }, [port]: [{ postMessage: (data: unknown) => void }]) => {
    page.asked.push(type === 'MMR_PRECACHE_REPAIR' ? 'repair' : 'ready');
    if (page.answer) port.postMessage(page.answer);
  });
  sw.controller = { ...controller, postMessage } as unknown as ServiceWorker;
  return page;
}
const MISSING = { kind: 'unavailable', reason: 'download missing' };

it('Dec21:S11-b1 asks for missing files on load and looks again while the worker downloads them, soon at first', async () => {
  const page = live({ ready: false, repairing: true });
  start();
  await settle();
  expect(page.asked).toEqual(['repair']);
  expect(store.getSnapshot()).toMatchObject(MISSING);
  for (const [wait, asked] of [[499, 1], [1, 2], [1000, 3], [2000, 4], [4999, 4], [1, 5]] as const) {
    await page.pass(wait);
    expect(page.asked, `${wait}`).toHaveLength(asked);
  }
  // Six minutes on a slow line: the page goes on looking every five seconds.
  await page.pass(6 * 60_000);
  expect(page.asked).toHaveLength(5 + 72);
  expect(store.getSnapshot()).toMatchObject(MISSING);
  page.answer = { ready: true, repairing: false };
  await page.pass(5000);
  expect(store.getSnapshot()).toMatchObject({ kind: 'ready' });
  const asked = page.asked.length;
  await page.pass(24 * 3_600_000);
  expect(page.asked).toHaveLength(asked);
  expect(open).not.toHaveBeenCalled();
});

it('looks soon again after each new try', async () => {
  const page = live({ ready: false, repairing: true });
  start();
  await page.pass(3500);
  expect(page.asked).toHaveLength(4);
  page.answer = { ready: false, repairing: false };
  await page.pass(5000);
  expect(page.asked).toHaveLength(5);
  page.answer = { ready: false, repairing: true };
  await page.pass(10_000);
  expect(page.asked).toHaveLength(6);
  await page.pass(500);
  expect(page.asked).toHaveLength(7);
});

it.each(['pageshow', 'online'])('looks less and less often for files that cannot be had, and at once on %s', async event => {
  const page = live({ ready: false, repairing: false });
  start();
  await settle();
  for (const [wait, asked] of [[9_999, 1], [1, 2], [29_999, 2], [1, 3], [60_000, 4], [300_000, 5], [299_999, 5], [1, 6]] as const) {
    await page.pass(wait);
    expect(page.asked, `${wait}`).toHaveLength(asked);
  }
  await page.back(event);
  expect(page.asked).toHaveLength(7);
  await page.pass(10_000);
  expect(page.asked).toHaveLength(8);
  page.answer = { ready: true };
  await page.back(event);
  expect(store.getSnapshot()).toMatchObject({ kind: 'ready' });
});

it('without a connection asks only whether the files are there, and nothing more until it is back', async () => {
  const page = live({ ready: false }, false);
  start();
  await settle();
  expect(page.asked).toEqual(['ready']);
  await page.pass(3_600_000);
  expect(page.asked).toEqual(['ready']);
  page.nav.onLine = true;
  await page.back('online');
  expect(page.asked).toEqual(['ready', 'repair']);
});

it('goes on looking when the worker ends or is too busy to answer during a download', async () => {
  const page = live({ ready: false, repairing: true });
  start();
  await settle();
  page.answer = null;
  await page.back();
  await page.pass(1000);
  expect(store.getSnapshot()).toMatchObject(MISSING);
  page.answer = { ready: true };
  await page.pass(10_000);
  expect(store.getSnapshot()).toMatchObject({ kind: 'ready' });
  expect(open).not.toHaveBeenCalled();
});

it.each([true, false])('S11-b2 asks once more before claiming readiness, online=%s', async online => {
  const page = live(null, online);
  start();
  await page.pass(1000);
  // Nothing tells it from a worker of before the protocol: the entries are counted.
  expect(store.getSnapshot()).toEqual({ kind: 'unknown' });
  page.answer = { ready: false, repairing: true };
  await page.pass(10_000);
  expect(store.getSnapshot()).toMatchObject(MISSING);
});

it('asks a worker from before the protocol twice, not for ever', async () => {
  const page = live(null);
  start();
  await page.pass(3_600_000);
  expect(page.asked).toHaveLength(2);
  expect(store.getSnapshot()).toEqual({ kind: 'unknown' });
  await page.back();
  await page.pass(3_600_000);
  expect(page.asked).toHaveLength(4);
});

it('asks nothing more once the page has stopped it', async () => {
  const page = live({ ready: false, repairing: true });
  start();
  await settle();
  stop?.(); stop = undefined;
  await page.pass(3_600_000);
  expect(page.asked).toHaveLength(1);
});

it('asks the old worker nothing while an update takes over, and asks again by itself when it did not happen', async () => {
  const page = live({ ready: false, repairing: true });
  const unregister = vi.fn();
  const applying = vi.spyOn(swUpdate, 'getSnapshot').mockReturnValue({ kind: 'ready', applying: true });
  entries.mockResolvedValue([]);
  start();
  await settle();
  expect(await precacheGuard.guardPrecache({ ...reg, active: sw.controller, unregister } as unknown as ServiceWorkerRegistration)).toBe('unknown');
  await page.pass(9_999);
  expect(page.asked).toEqual([]);
  expect(unregister).not.toHaveBeenCalled();
  expect(store.getSnapshot().kind).toBe('unknown');
  applying.mockRestore();
  await page.pass(1);
  expect(page.asked).toEqual(['repair']);
  expect(store.getSnapshot()).toMatchObject(MISSING);
});

it('goes on asking while the app only checks for an update', async () => {
  const postMessage = vi.fn((_message, [port]: [MessagePort]) => port.postMessage({ ready: true }));
  sw.controller = { ...controller, postMessage } as unknown as ServiceWorker;
  vi.spyOn(swUpdate, 'getSnapshot').mockReturnValue({ kind: 'idle', applying: true, checking: true });
  await store.recheck();
  await vi.waitFor(() => expect(store.getSnapshot()).toMatchObject({ kind: 'ready' }));
});

it('hand r3 leaves the status alone when a worker that has answered before misses one question', async () => {
  vi.useFakeTimers();
  let silent = false;
  const postMessage = vi.fn((_message, [port]: [MessagePort]) => { if (!silent) port.postMessage({ ready: true }); });
  sw.controller = { ...controller, postMessage } as unknown as ServiceWorker;
  await store.recheck();
  expect(store.getSnapshot()).toMatchObject({ kind: 'ready' });
  const shown = store.getSnapshot();
  silent = true;
  entries.mockResolvedValue([]);
  const probe = store.recheck();
  await vi.advanceTimersByTimeAsync(1000);
  await probe;
  expect(store.getSnapshot()).toBe(shown);
  expect(open).not.toHaveBeenCalled();
});

it('Dec21:S11-b1 reports an explicit storage failure without falling back, and looks again later', async () => {
  const page = live({ ready: null });
  start();
  await settle();
  expect(store.getSnapshot()).toMatchObject({ kind: 'unavailable', reason: 'could not verify' });
  await page.pass(9_999);
  expect(page.asked).toHaveLength(1);
  page.answer = { ready: true };
  await page.pass(1);
  expect(store.getSnapshot()).toMatchObject({ kind: 'ready' });
  expect(keys).not.toHaveBeenCalled();
});

it('looks again after an error of the browser', async () => {
  const page = live({ ready: true });
  sw.getRegistration.mockRejectedValueOnce(new Error('Try again'));
  start();
  await settle();
  expect(store.getSnapshot()).toMatchObject({ kind: 'unavailable', reason: 'could not verify', detail: 'Try again' });
  await page.pass(10_000);
  expect(store.getSnapshot()).toMatchObject({ kind: 'ready' });
});

it('asks nothing when it is stopped while the browser looks up the registration', async () => {
  const page = live({ ready: false });
  let found!: (value: unknown) => void;
  sw.getRegistration.mockReturnValueOnce(new Promise(resolve => { found = resolve; }));
  start();
  await settle();
  stop?.(); stop = undefined;
  found(reg);
  await page.pass(3_600_000);
  expect(page.asked).toEqual([]);
});

it('looks once more when the worker stays silent after an install', async () => {
  const page = live(null);
  sw.controller = null;
  start();
  await settle();
  sw.controller = { ...controller, postMessage: (message: { type: string }, [port]: [{ postMessage: (data: unknown) => void }]) => {
    page.asked.push(message.type);
    if (page.answer) port.postMessage(page.answer);
  } } as unknown as ServiceWorker;
  options.onOfflineReady?.();
  await page.pass(1000);
  expect(store.getSnapshot()).toMatchObject({ kind: 'ready' });
  page.answer = { ready: false, repairing: true };
  await page.pass(10_000);
  expect(store.getSnapshot()).toMatchObject(MISSING);
});

it('Dec21:S11-b1 uses the install result after one second if the readiness probe gets no answer', async () => {
  vi.useFakeTimers();
  start();
  await settle();
  sw.controller = { ...controller, postMessage: vi.fn() } as unknown as ServiceWorker;
  options.onOfflineReady?.();
  await vi.advanceTimersByTimeAsync(999);
  expect(store.getSnapshot().kind).toBe('unknown');
  await vi.advanceTimersByTimeAsync(1);
  expect(store.getSnapshot().kind).toBe('ready');
});

it('retries repair of a controlling worker’s empty precache on reconnect', async () => {
  const win = new EventTarget();
  vi.stubGlobal('window', win);
  sw.controller = controller;
  entries.mockResolvedValue([]);
  const repair = vi.spyOn(precacheGuard, 'guardPrecache').mockResolvedValue('reloaded');
  start();
  await settle();
  expect(store.getSnapshot()).toMatchObject({ kind: 'unavailable', reason: 'download missing' });
  win.dispatchEvent(new Event('online'));
  await settle();
  expect(repair).toHaveBeenCalledWith(reg);
});

it.each(['reloaded', 'server-silent'] as const)('gives a silent server one lifecycle retry when the browser stayed online (%s)', async outcome => {
  const win = new EventTarget();
  vi.stubGlobal('window', win);
  vi.stubGlobal('navigator', { serviceWorker: sw, onLine: true });
  sw.controller = controller;
  entries.mockResolvedValue([]);
  const repair = vi.spyOn(precacheGuard, 'guardPrecache').mockResolvedValueOnce('server-silent').mockResolvedValue(outcome);
  start();
  options.onRegisteredSW?.('./sw.js', reg);
  await settle();
  expect(repair).toHaveBeenCalledTimes(1);
  win.dispatchEvent(new Event('pageshow'));
  await settle();
  expect(repair).toHaveBeenCalledTimes(2);
  win.dispatchEvent(new Event('pageshow'));
  await settle();
  expect(repair).toHaveBeenCalledTimes(2);
});

it.each(['reloaded', 'server-silent'] as const)('queues an online event during registration repair (%s)', async outcome => {
  const win = new EventTarget();
  vi.stubGlobal('window', win);
  sw.controller = controller;
  entries.mockResolvedValue([]);
  let finish!: (outcome: precacheGuard.PrecacheGuardOutcome) => void;
  const repair = vi.spyOn(precacheGuard, 'guardPrecache')
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValue('reloaded');
  start();
  options.onRegisteredSW?.('./sw.js', reg);
  win.dispatchEvent(new Event('online'));
  await settle();
  expect(repair).toHaveBeenCalledTimes(1);
  finish(outcome);
  await settle();
  expect(repair).toHaveBeenCalledTimes(outcome === 'server-silent' ? 2 : 1);
});

it('carries the reconnect through a pageshow that supersedes the online probe', async () => {
  const win = new EventTarget();
  const nav = { serviceWorker: sw, onLine: false };
  vi.stubGlobal('window', win);
  vi.stubGlobal('navigator', nav);
  sw.controller = controller;
  entries.mockResolvedValue([]);
  const repair = vi.spyOn(precacheGuard, 'guardPrecache').mockResolvedValueOnce('offline').mockResolvedValue('reloaded');
  start();
  options.onRegisteredSW?.('./sw.js', reg);
  await settle();
  nav.onLine = true;
  win.dispatchEvent(new Event('online'));
  win.dispatchEvent(new Event('pageshow'));
  await settle();
  expect(repair).toHaveBeenCalledTimes(2);
  expect(repair).toHaveBeenLastCalledWith(reg);
});

it.each(['stopped', 'superseded'] as const)('never repairs from a %s reconnect probe', async which => {
  const win = new EventTarget();
  vi.stubGlobal('window', win);
  sw.controller = controller;
  const repair = vi.spyOn(precacheGuard, 'guardPrecache').mockResolvedValue('reloaded');
  start();
  await settle();
  let finish!: (value: string[]) => void;
  keys.mockReturnValueOnce(new Promise<string[]>(resolve => { finish = resolve; }));
  win.dispatchEvent(new Event('online'));
  await settle();
  if (which === 'stopped') { stop?.(); stop = undefined; }
  else await store.recheck();
  finish([]);
  await settle();
  expect(repair).not.toHaveBeenCalled();
});

it('J6 notices a removed precache on return without a direct recheck', async () => {
  const win = new EventTarget();
  vi.stubGlobal('window', win);
  sw.controller = controller;
  start();
  await settle();
  expect(store.getSnapshot().kind).toBe('unknown');
  entries.mockResolvedValue([]);
  win.dispatchEvent(new Event('pageshow'));
  await settle();
  expect(store.getSnapshot().kind).toBe('unavailable');
  stop?.(); stop = undefined;
  const calls = entries.mock.calls.length;
  win.dispatchEvent(new Event('online'));
  await settle();
  expect(entries).toHaveBeenCalledTimes(calls);
});

describe('offline copy status', () => {
  it('starts silent; registration and a cache without control cannot prove readiness', async () => {
    // Registration still runs the independent repair guard while the status
    // probe must leave the cache alone until this worker controls the page.
    const repair = vi.spyOn(precacheGuard, 'guardPrecache').mockResolvedValue('precache-ok');
    expect(offlineStatusText(store.getSnapshot())).toBe('');
    start();
    options.onRegisteredSW?.('./sw.js', reg);
    await settle();
    expect(store.getSnapshot()).toEqual({ kind: 'unknown' });
    expect(keys).not.toHaveBeenCalled();
    expect(repair).toHaveBeenCalledWith(reg);
    expect(registered).toHaveBeenCalledWith('./sw.js', reg);
    expect(options.immediate).toBe(true);
    expect(options.onNeedReload).toBeUndefined();
  });

  it('publishes the first-install callback, even before control and without storage access', () => {
    start();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    options.onOfflineReady?.();
    expect(offlineStatusText(store.getSnapshot())).toBe('Offline copy ready');
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    options.onOfflineReady?.();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(keys).not.toHaveBeenCalled();
  });

  it('S7d-3 leaves a populated legacy cache unverified without a readiness answer', async () => {
    sw.controller = controller;
    start();
    await settle();
    expect(store.getSnapshot()).toEqual({ kind: 'unknown' });
    expect(open).toHaveBeenCalledWith(precacheCacheName(scope));
  });

  it('checks when the worker takes control, and clears readiness when control is lost', async () => {
    live({ ready: true });
    const worker = sw.controller;
    sw.controller = null;
    start();
    sw.controller = worker;
    sw.dispatchEvent(new Event('controllerchange'));
    await settle();
    expect(store.getSnapshot().kind).toBe('ready');
    sw.controller = null;
    sw.dispatchEvent(new Event('controllerchange'));
    await settle();
    expect(store.getSnapshot().kind).toBe('unknown');
  });

  it.each([{ names: [] }, { names: ['workbox-precache-v2-https://mmrsim.example/other/'] }, { names: ['workbox-runtime'] }])(
    'rejects missing or unrelated precaches ($names), without creating a cache', async ({ names }) => {
      sw.controller = controller;
      keys.mockResolvedValue(names);
      await store.recheck();
      expect(store.getSnapshot()).toMatchObject({ kind: 'unavailable', reason: 'download missing' });
      expect(open).not.toHaveBeenCalled();
    },
  );

  it('rejects an empty precache and notices removal on a subsequent check', async () => {
    sw.controller = controller;
    await store.recheck();
    expect(store.getSnapshot().kind).toBe('unknown');
    entries.mockResolvedValue([]);
    await store.recheck();
    expect(offlineStatusText(store.getSnapshot())).toBe('Offline copy not available — download missing');
  });

  it('requires the registration to belong to the controlling worker', async () => {
    sw.controller = { ...controller, scriptURL: `${scope}other.js` } as ServiceWorker;
    await store.recheck();
    expect(store.getSnapshot().kind).toBe('unknown');
    expect(keys).not.toHaveBeenCalled();
  });

  it('reports unsupported browsers without attempting registration', () => {
    vi.stubGlobal('navigator', {});
    expect(start).not.toThrow();
    expect(offlineStatusText(store.getSnapshot())).toBe('Offline copy not available in this browser');
    expect(register).not.toHaveBeenCalled();
  });

  it('reports registration errors with a short label and detail, then recovers on install', async () => {
    start();
    options.onRegisterError?.(new Error('Network failure with a long URL'));
    await settle();
    expect(store.getSnapshot()).toEqual({ kind: 'unavailable', reason: 'registration failed', detail: 'Network failure with a long URL' });
    options.onOfflineReady?.();
    expect(store.getSnapshot().kind).toBe('ready');
  });

  it('a failed update registration still recognizes an existing offline copy', async () => {
    live({ ready: true });
    start();
    options.onRegisterError?.('offline');
    await settle();
    expect(store.getSnapshot()).toMatchObject({ kind: 'ready', detail: expect.stringContaining('Registration check failed: offline') });
  });

  it.each(['getRegistration', 'keys', 'open', 'entries'])('contains rejected %s promises', async (method) => {
    sw.controller = controller;
    ({ getRegistration: sw.getRegistration, keys, open, entries })[method]!.mockRejectedValue(new Error('Access denied'));
    await expect(store.recheck()).resolves.toBeUndefined();
    expect(store.getSnapshot()).toEqual({ kind: 'unavailable', reason: 'could not verify', detail: 'Access denied' });
  });

  it.each(['serviceWorker', 'caches'])('contains throwing %s getters', async (property) => {
    sw.controller = controller;
    if (property === 'serviceWorker') {
      vi.stubGlobal('navigator', { get serviceWorker() { throw new Error('Blocked'); } });
      expect(start).not.toThrow();
    } else {
      vi.spyOn(globalThis, 'caches', 'get').mockImplementation(() => { throw new Error('Blocked'); });
      await expect(store.recheck()).resolves.toBeUndefined();
    }
    expect(store.getSnapshot()).toMatchObject({ kind: 'unavailable', reason: 'could not verify' });
  });

  it('contains synchronous registration failures without throwing at startup', () => {
    register.mockImplementation(() => { throw new Error('Registration blocked'); });
    expect(start).not.toThrow();
    expect(store.getSnapshot()).toMatchObject({ kind: 'unavailable', detail: 'Registration blocked' });
  });

  it('does not let a pending probe overwrite the offline-ready callback', async () => {
    sw.controller = controller;
    let finish!: (value: string[]) => void;
    keys.mockReturnValue(new Promise<string[]>((resolve) => { finish = resolve; }));
    start();
    await settle();
    options.onOfflineReady?.();
    finish([]);
    await settle();
    expect(store.getSnapshot().kind).toBe('ready');
  });

  it('does not publish a stale successful check after a newer failure', async () => {
    sw.controller = controller;
    let finish!: (value: string[]) => void;
    keys.mockReturnValueOnce(new Promise<string[]>((resolve) => { finish = resolve; }));
    const old = store.recheck();
    await settle();
    keys.mockResolvedValue([]);
    await store.recheck();
    finish([precacheCacheName(scope)]);
    await old;
    expect(store.getSnapshot()).toMatchObject({ kind: 'unavailable', reason: 'download missing' });
  });
});
