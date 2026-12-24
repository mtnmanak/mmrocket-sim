// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { fetchLatestVersion, setSwRegistration, useVersionCheck } from './versionCheck.js';
import { versionEarlierThan } from './session.js';

/**
 * The version check has to be right in the two directions that cost something:
 * it must never tell an up-to-date user to reload, and it must never treat a
 * page of HTML as a version.
 *
 * The development server can answer a missing `/version.json` with
 * `index.html` at HTTP 200 because the file is added to the production build.
 */

const jsonRes = (body: unknown, ok = true) => new Response(JSON.stringify(body), { status: ok ? 200 : 404 });

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('Dec21:S11-b6 reads the deployed version during a worker check without asking the worker to update again', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonRes({ version: '0.001' }))
    .mockResolvedValueOnce(jsonRes({ version: '9.9.9' })).mockRejectedValueOnce(new Error('offline'))
    .mockImplementationOnce(() => new Promise(() => {}));
  const update = vi.fn();
  setSwRegistration({ update } as unknown as ServiceWorkerRegistration);
  const root = createRoot(document.createElement('div'));
  let check: ReturnType<typeof useVersionCheck>;
  function Probe() { check = useVersionCheck(); return null; }
  try {
    await act(async () => root.render(createElement(Probe)));
    expect(check!.state.kind).toBe('current');
    await act(async () => check!.recheck('version-only'));
    expect(check!.state).toMatchObject({ kind: 'stale', latest: { version: '9.9.9' } });
    await act(async () => check!.recheck('version-only'));
    expect(check!.state.kind).toBe('stale');
    vi.useFakeTimers();
    await act(async () => check!.recheck('version-only'));
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(check!.state).toMatchObject({ kind: 'stale', latest: { version: '9.9.9' } });
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(update).not.toHaveBeenCalled();
  } finally { setSwRegistration(undefined); act(() => root.unmount()); }
});

it('Dec21:S11-b6 keeps a confirmed update on an offline return until a later check succeeds', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let time = 0;
  const now = () => time;
  const update = vi.fn().mockResolvedValue(undefined);
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonRes({ version: '9.9.9' }))
    .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(jsonRes({ version: '0.001' }));
  setSwRegistration({ update } as unknown as ServiceWorkerRegistration);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const root = createRoot(document.createElement('div'));
  let check: ReturnType<typeof useVersionCheck>;
  function Probe() { check = useVersionCheck(now); return null; }
  try {
    await act(async () => root.render(createElement(Probe)));
    time = 3_600_000;
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(update).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(check!.state).toEqual({ kind: 'stale', latest: { version: '9.9.9' } });
    await act(async () => check!.recheck());
    expect(check!.state).toEqual({ kind: 'current', version: '0.001' });
  } finally { setSwRegistration(undefined); act(() => root.unmount()); }
});

it('J6 rechecks on return after the wall clock moves backwards', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let time = 100_000;
  const now = () => time;
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(jsonRes({ version: '0.001' })));
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const root = createRoot(document.createElement('div'));
  let check: ReturnType<typeof useVersionCheck>;
  function Probe() { check = useVersionCheck(now); return null; }
  try {
    await act(async () => root.render(createElement(Probe)));
    time = 0;
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(check!.state).toEqual({ kind: 'current', version: '0.001' });
  } finally { act(() => root.unmount()); }
});

describe('fetchLatestVersion', () => {
  it.each([false, true])('S7d-b9 stops reading an oversized response (declared size: %s)', async declared => {
    const chunk = new TextEncoder().encode(`{"version":"0.074","note":"${'x'.repeat(32 * 1024)}"}`);
    const cancel = vi.fn();
    let pulls = 0;
    const res = new Response(new ReadableStream<Uint8Array>({
      pull(controller) { if (++pulls === 1) controller.enqueue(chunk); else controller.close(); },
      cancel,
    }, { highWaterMark: 0 }), declared ? { headers: { 'content-length': String(chunk.length) } } : {});
    const json = vi.spyOn(res, 'json');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(res);
    await expect(fetchLatestVersion()).resolves.toBeNull();
    expect(json).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();
    expect(pulls).toBe(declared ? 0 : 1);
  });
  it('cancels an unread HTTP refusal body', async () => {
    const cancel = vi.fn();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new ReadableStream<Uint8Array>({ cancel }), { status: 503 }));
    await expect(fetchLatestVersion()).resolves.toBeNull();
    expect(cancel).toHaveBeenCalledOnce();
  });
  it('reads a well-formed version.json', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonRes({ version: '0.074', released: '2026-08-27', note: 'hello' }));
    await expect(fetchLatestVersion()).resolves.toEqual({
      version: '0.074', released: '2026-08-27', note: 'hello',
    });
  });

  it('busts every cache in the path', async () => {
    const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonRes({ version: '0.074' }));
    await fetchLatestVersion();
    const [url, init] = f.mock.calls[0]!;
    // The service worker does not precache it, but the HTTP cache, the CDN and
    // any corporate proxy still would.
    expect(String(url)).toMatch(/^\.\/version\.json\?t=\d+$/);
    expect((init as RequestInit).cache).toBe('no-store');
  });

  it('refuses an SPA-fallback HTML page answered at HTTP 200', async () => {
    // What the Vite development server can return.
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('<!doctype html><title>App</title>'));
    await expect(fetchLatestVersion()).resolves.toBeNull();
  });

  it('refuses valid JSON that is not a version', async () => {
    for (const body of [null, 'nope', {}, { version: 42 }, { version: 'latest' }, { version: '' }]) {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonRes(body));
      await expect(fetchLatestVersion()).resolves.toBeNull();
    }
  });

  it('never rejects — offline, blocked and 404 all resolve to null', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(fetchLatestVersion()).resolves.toBeNull();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonRes({ version: '0.074' }, false));
    await expect(fetchLatestVersion()).resolves.toBeNull();
  });

  it('drops fields that are present but the wrong type, keeping the version', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonRes({ version: '0.074', released: 7, note: null }));
    await expect(fetchLatestVersion()).resolves.toEqual({ version: '0.074' });
  });
});

describe('the staleness decision', () => {
  it('a newer deployed version is stale', () => {
    expect(versionEarlierThan('0.073', '0.074')).toBe(true);
  });

  it('the same version is NOT stale', () => {
    expect(versionEarlierThan('0.073', '0.073')).toBe(false);
  });

  it('a build AHEAD of the CDN is current, not stale', () => {
    // A developer on a local build, or an edge that has not caught up. Telling
    // either of them to reload would be wrong, and reloading would not help.
    expect(versionEarlierThan('0.074', '0.073')).toBe(false);
  });

  it('compares numerically, so 0.100 is newer than 0.71', () => {
    // The reason this comparator exists rather than a string compare: today's
    // zero padding is what makes lexical order accidentally right.
    expect(versionEarlierThan('0.71', '0.100')).toBe(true);
    expect(versionEarlierThan('0.100', '0.71')).toBe(false);
    expect(versionEarlierThan('0.999', '1.0.0')).toBe(true);
  });
});

it.each(['fetch', 'body', 'worker'] as const)('S1c-8: times out a stalled %s and allows a fresh retry', async (stall) => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  const host = document.createElement('div');
  const root = createRoot(host);
  let check: ReturnType<typeof useVersionCheck>;
  let signal: AbortSignal | null | undefined;
  const pending = new Promise<never>(() => {});
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
    signal = init?.signal;
    return stall === 'fetch' ? pending : Promise.resolve(new Response(new ReadableStream({ pull: () => pending })));
  });
  function Probe() { check = useVersionCheck(); return createElement('span', null, check.state.kind); }
  try {
    await act(async () => root.render(createElement(Probe)));
    if (stall === 'worker') {
      setSwRegistration({ update: () => pending } as unknown as ServiceWorkerRegistration);
      await act(async () => check.recheck());
    }
    await act(async () => vi.advanceTimersByTimeAsync(10000));
    expect(check!.state.kind).toBe('unknown');
    expect(check!.checking).toBe(false);
    if (stall !== 'worker') expect(signal?.aborted).toBe(true);
    setSwRegistration(undefined);
    fetch.mockImplementation(() => Promise.resolve(jsonRes({ version: '0.001' })));
    await act(async () => check.recheck());
    expect(check!.state.kind).toBe('current');
  } finally {
    act(() => root.unmount());
    setSwRegistration(undefined);
    vi.useRealTimers();
  }
});

it('checks on visible return and persisted pageshow, at most hourly within one hook instance including explicit checks', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  const root = createRoot(host);
  let time = 0;
  const now = () => time;
  let check: ReturnType<typeof useVersionCheck>;
  const update = vi.fn().mockResolvedValue(undefined);
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(jsonRes({ version: '0.001' })));
  setSwRegistration({ update } as unknown as ServiceWorkerRegistration);
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  function Probe() { check = useVersionCheck(now); return null; }
  const pageShow = (persisted: boolean) => {
    const event = new Event('pageshow');
    Object.defineProperty(event, 'persisted', { value: persisted });
    window.dispatchEvent(event);
  };
  try {
    await act(async () => root.render(createElement(Probe)));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(update).not.toHaveBeenCalled();
    time = 3_599_999;
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(fetch).toHaveBeenCalledTimes(1);
    time = 3_600_000;
    visibility.mockReturnValue('hidden');
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(fetch).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue('visible');
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenCalledTimes(1);
    expect(check!.state).toEqual({ kind: 'current', version: '0.001' });
    expect(update.mock.invocationCallOrder[0]).toBeLessThan(fetch.mock.invocationCallOrder[1]!);
    await act(async () => pageShow(true));
    expect(fetch).toHaveBeenCalledTimes(2);
    time += 3_600_000;
    await act(async () => pageShow(false));
    expect(fetch).toHaveBeenCalledTimes(2);
    await act(async () => pageShow(true));
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(update).toHaveBeenCalledTimes(2);
    expect(check!.state).toEqual({ kind: 'current', version: '0.001' });
    time += 100;
    await act(async () => check.recheck());
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(check!.state).toEqual({ kind: 'current', version: '0.001' });
    time += 3_599_999;
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(fetch).toHaveBeenCalledTimes(4);
  } finally {
    act(() => root.unmount());
    setSwRegistration(undefined);
  }
  time += 3_600_000;
  document.dispatchEvent(new Event('visibilitychange'));
  expect(fetch).toHaveBeenCalledTimes(4);
});

it('keeps the hourly throttle independent for simultaneous hook instances', async () => {
  let firstTime = 0;
  const firstNow = () => firstTime;
  const secondNow = () => 1_800_000;
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(jsonRes({ version: '0.001' })));
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const host = document.createElement('div');
  const root = createRoot(host);
  let first: ReturnType<typeof useVersionCheck>;
  let second: ReturnType<typeof useVersionCheck>;
  function First() { first = useVersionCheck(firstNow); return null; }
  function Second() { second = useVersionCheck(secondNow); return null; }
  try {
    await act(async () => root.render(createElement('div', null, createElement(First), createElement(Second))));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(second!.state).toEqual({ kind: 'current', version: '0.001' });
    firstTime = 3_600_000;
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(first!.state).toEqual({ kind: 'current', version: '0.001' });
  } finally { act(() => root.unmount()); }
});
