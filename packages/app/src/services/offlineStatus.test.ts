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
  expect(postMessage).toHaveBeenCalledWith({ type: 'MMR_PRECACHE_READY' }, expect.any(Array));
  expect(store.getSnapshot()).toMatchObject({ kind: 'unavailable', reason: 'download missing' });
  expect(open).not.toHaveBeenCalled();
});

it('Dec21:S11-b1 asks the controlling worker when the install says the offline copy is ready', async () => {
  start();
  await settle();
  const postMessage = vi.fn((_message, [port]: [MessagePort]) => port.postMessage({ ready: false }));
  sw.controller = { ...controller, postMessage } as unknown as ServiceWorker;
  options.onOfflineReady?.();
  expect(postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'MMR_PRECACHE_READY' }, expect.any(Array));
  await vi.waitFor(() => expect(store.getSnapshot()).toMatchObject({ kind: 'unavailable', reason: 'download missing' }));
});

it('Dec21:S11-b1 repairs on load and reconnect and publishes the returned state', async () => {
  const win = new EventTarget();
  const nav = { serviceWorker: sw, onLine: true };
  vi.stubGlobal('window', win);
  vi.stubGlobal('navigator', nav);
  let finish!: (ready: boolean) => void;
  const attempts = vi.fn<(reply: (ready: boolean) => void) => void>()
    .mockImplementationOnce(reply => { finish = reply; })
    .mockImplementationOnce(reply => reply(false))
    .mockImplementationOnce(reply => reply(true));
  const postMessage = vi.fn(({ type }, [port]: [MessagePort]) => {
    if (type === 'MMR_PRECACHE_REPAIR') attempts(ready => port.postMessage({ ready }));
    else port.postMessage({ ready: false });
  });
  sw.controller = { ...controller, postMessage } as unknown as ServiceWorker;
  start();
  await vi.waitFor(() => expect(attempts).toHaveBeenCalledTimes(1));
  expect(store.getSnapshot()).toMatchObject({ kind: 'unavailable', reason: 'download missing' });
  finish(false);
  await vi.waitFor(() => expect(store.getSnapshot()).toMatchObject({ kind: 'unavailable', reason: 'download missing' }));
  nav.onLine = false;
  await store.recheck();
  expect(attempts).toHaveBeenCalledTimes(1);
  nav.onLine = true;
  win.dispatchEvent(new Event('online'));
  await vi.waitFor(() => expect(attempts).toHaveBeenCalledTimes(2));
  win.dispatchEvent(new Event('online'));
  await vi.waitFor(() => expect(store.getSnapshot()).toMatchObject({ kind: 'ready' }));
  expect(attempts).toHaveBeenCalledTimes(3);
  expect(open).not.toHaveBeenCalled();
});

it('hand r3 keeps the request for a repair through a newer probe, and a plain return to the tab asks for none', async () => {
  const win = new EventTarget();
  vi.stubGlobal('window', win);
  vi.stubGlobal('navigator', { serviceWorker: sw, onLine: true });
  const waiting: (() => void)[] = [];
  const repaired = vi.fn<() => boolean>().mockReturnValueOnce(false).mockReturnValue(true);
  const postMessage = vi.fn(({ type }, [port]: [MessagePort]) => {
    if (type === 'MMR_PRECACHE_REPAIR') port.postMessage({ ready: repaired() });
    else waiting.push(() => port.postMessage({ ready: false }));
  });
  sw.controller = { ...controller, postMessage } as unknown as ServiceWorker;
  const answerAll = async (questions: number) => {
    await vi.waitFor(() => expect(waiting).toHaveLength(questions));
    waiting.splice(0).forEach(answer => answer());
    await new Promise(resolve => setTimeout(resolve, 20));
  };
  start();
  await settle();
  win.dispatchEvent(new Event('pageshow'));
  await answerAll(2);
  expect(repaired).toHaveBeenCalledTimes(1);
  expect(store.getSnapshot()).toMatchObject({ kind: 'unavailable', reason: 'download missing' });
  win.dispatchEvent(new Event('pageshow'));
  await answerAll(1);
  expect(repaired).toHaveBeenCalledTimes(1);
  win.dispatchEvent(new Event('online'));
  await settle();
  win.dispatchEvent(new Event('pageshow'));
  await answerAll(2);
  expect(repaired).toHaveBeenCalledTimes(2);
  expect(store.getSnapshot()).toMatchObject({ kind: 'ready' });
});

it('asks the old worker nothing while an update takes over, and asks again afterwards', async () => {
  const postMessage = vi.fn(({ type }, [port]: [MessagePort]) => port.postMessage({ ready: type === 'MMR_PRECACHE_REPAIR' }));
  const unregister = vi.fn();
  sw.controller = { ...controller, postMessage } as unknown as ServiceWorker;
  const applying = vi.spyOn(swUpdate, 'getSnapshot').mockReturnValue({ kind: 'ready', applying: true });
  entries.mockResolvedValue([]);
  start();
  await settle();
  expect(await precacheGuard.guardPrecache({ ...reg, active: sw.controller, unregister } as unknown as ServiceWorkerRegistration)).toBe('unknown');
  expect(postMessage).not.toHaveBeenCalled();
  expect(unregister).not.toHaveBeenCalled();
  expect(store.getSnapshot().kind).toBe('unknown');
  applying.mockRestore();
  await store.recheck();
  await vi.waitFor(() => expect(store.getSnapshot()).toMatchObject({ kind: 'ready' }));
  expect(postMessage.mock.calls.map(([message]) => message.type)).toEqual(['MMR_PRECACHE_READY', 'MMR_PRECACHE_REPAIR']);
});

it('asks for a failed repair again on the next return to the tab, five seconds after its end at the earliest', async () => {
  const win = new EventTarget();
  vi.stubGlobal('window', win);
  vi.stubGlobal('navigator', { serviceWorker: sw, onLine: true });
  let now = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const repairs = vi.fn();
  const postMessage = vi.fn(({ type }, [port]: [MessagePort]) => {
    if (type === 'MMR_PRECACHE_REPAIR') repairs();
    port.postMessage({ ready: false });
  });
  sw.controller = { ...controller, postMessage } as unknown as ServiceWorker;
  const back = async () => { win.dispatchEvent(new Event('pageshow')); await new Promise(resolve => setTimeout(resolve, 20)); };
  start();
  await vi.waitFor(() => expect(repairs).toHaveBeenCalledTimes(1));
  now += 4_999;
  await back();
  expect(repairs).toHaveBeenCalledTimes(1);
  now += 1;
  await back();
  expect(repairs).toHaveBeenCalledTimes(2);
  await back();
  expect(repairs).toHaveBeenCalledTimes(2);
});

it.each([['online', 2], ['pageshow', 1]] as const)('a repair that fails: with %s meanwhile there are %i in all', async (event, attempts) => {
  const win = new EventTarget();
  vi.stubGlobal('window', win);
  vi.stubGlobal('navigator', { serviceWorker: sw, onLine: true });
  const finish: (() => void)[] = [];
  const postMessage = vi.fn(({ type }, [port]: [MessagePort]) => {
    if (type === 'MMR_PRECACHE_REPAIR') finish.push(() => port.postMessage({ ready: false }));
    else port.postMessage({ ready: false });
  });
  sw.controller = { ...controller, postMessage } as unknown as ServiceWorker;
  start();
  await vi.waitFor(() => expect(finish).toHaveLength(1));
  win.dispatchEvent(new Event(event));
  await settle();
  finish[0]!();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(finish).toHaveLength(attempts);
  // A return right after the failure does not start another one.
  finish.at(-1)!();
  await new Promise(resolve => setTimeout(resolve, 20));
  win.dispatchEvent(new Event('pageshow'));
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(finish).toHaveLength(attempts);
  expect(store.getSnapshot()).toMatchObject({ kind: 'unavailable', reason: 'download missing' });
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

it.each(['readiness', 'repair'] as const)('Dec21:S11-b1 reports explicit storage failure from %s without falling back', async which => {
  const postMessage = vi.fn(({ type }, [port]: [MessagePort]) => {
    port.postMessage({ ready: which === 'readiness' || type === 'MMR_PRECACHE_REPAIR' ? null : false });
  });
  sw.controller = { ...controller, postMessage } as unknown as ServiceWorker;
  start();
  await vi.waitFor(() => expect(store.getSnapshot()).toMatchObject({ kind: 'unavailable', reason: 'could not verify' }));
  expect(postMessage.mock.calls.map(([message]) => message.type)).toEqual(which === 'readiness'
    ? ['MMR_PRECACHE_READY'] : ['MMR_PRECACHE_READY', 'MMR_PRECACHE_REPAIR']);
  expect(keys).not.toHaveBeenCalled();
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
  expect(store.getSnapshot().kind).toBe('ready');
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

  it('recognizes a later load without another offline-ready callback', async () => {
    sw.controller = controller;
    start();
    await settle();
    expect(store.getSnapshot()).toMatchObject({ kind: 'ready', detail: expect.stringContaining('1 precache entries') });
    expect(open).toHaveBeenCalledWith(precacheCacheName(scope));
  });

  it('checks when the worker takes control, and clears readiness when control is lost', async () => {
    start();
    sw.controller = controller;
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
    expect(store.getSnapshot().kind).toBe('ready');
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
    sw.controller = controller;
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
