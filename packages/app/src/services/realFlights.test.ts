import { afterEach, describe, expect, it, vi } from 'vitest';
import { blueRavenFilesError, readRealFlightLog } from './realFlightLog.js';
import { BLUE_RAVEN_MAX_BYTES } from './flightLog/blueRaven.js';
import { createRealFlightStore } from './realFlightStore.js';
import { MAX_REAL_FLIGHT_IMPORT_BYTES, readRealFlightArchive, realFlightArchive, realFlightId,
  realFlightMeasurements } from './realFlights.js';
import { recordedFlight, recordedLog, sharedRealFlightDatabase } from './realFlights.testSupport.js';

afterEach(() => vi.unstubAllGlobals());
const archiveFile = (text: string) => new File([text], 'real-flights.json');

describe('real flight archives', () => {
  it('round trips version 1 with SI numbers and Unicode', async () => {
    const row = { ...recordedFlight(), notes: 'Pressão e vento — 日本語' };
    expect(await readRealFlightArchive(archiveFile(JSON.stringify(realFlightArchive([row]))))).toEqual([row]);
  });
  it.each([
    ['unknown schema version', JSON.stringify({ ...realFlightArchive([]), schemaVersion: 2 })],
    ['wrong type', JSON.stringify(realFlightArchive([recordedFlight()])).replace('"apogeeM":100', '"apogeeM":"100"')],
    ['unknown prototype field', JSON.stringify(realFlightArchive([recordedFlight()])).replace('"notes":""', '"notes":"","__proto__":{"polluted":true}')],
    ['nested prototype field', JSON.stringify(realFlightArchive([recordedFlight()])).replace('"simulated":{', '"simulated":{"constructor":{"prototype":{"polluted":true}},')],
    ['overlong notes', JSON.stringify(realFlightArchive([{ ...recordedFlight(), notes: 'x'.repeat(2001) }]))],
    ['date rollover', JSON.stringify(realFlightArchive([{ ...recordedFlight(), date: '2026-02-31' }]))],
    ['no measurement', JSON.stringify(realFlightArchive([{ ...recordedFlight(), apogeeM: null, topSpeedMs: null }]))],
    ['negative log apogee', JSON.stringify(realFlightArchive([{ ...recordedFlight(), apogeeM: null, log: recordedLog(-10) }]))],
    ['oversized individual record', JSON.stringify(realFlightArchive([{
      ...recordedFlight(), rocket: '\u0000'.repeat(2048), configuration: '\u0000'.repeat(2048), motor: '\u0000'.repeat(2048),
      log: { names: ['high', 'low'], padTemperatureK: 285, padTemperatureFromSimulation: true, gravityMs2: 9.8,
        liftoff: null, burnout: null, apogeeM: null, pressureApogeeM: null, topSpeed: null, boardTopSpeedMs: null,
        bins: [], notes: Array<string>(12).fill('\u0000'.repeat(512)), reasons: [] },
    }]))],
    ['501 complete records', JSON.stringify(realFlightArchive(Array.from({ length: 501 }, (_, i) => recordedFlight(String(i)))))],
    ['one million array entries', '{"format":"mmrocket-real-flights","schemaVersion":1,"records":[' + 'null,'.repeat(999_999) + 'null]}'],
  ])('refuses %s', async (_label, text) => {
    await expect(readRealFlightArchive(archiveFile(text))).rejects.toThrow('up to 500 valid records');
    expect(Object.prototype).not.toHaveProperty('polluted');
  });
  it('checks file size before reading and names malformed JSON', async () => {
    const text = vi.fn(async () => '{}');
    await expect(readRealFlightArchive({ size: MAX_REAL_FLIGHT_IMPORT_BYTES + 1, text })).rejects.toThrow('32 MiB');
    expect(text).not.toHaveBeenCalled();
    await expect(readRealFlightArchive(archiveFile('{'))).rejects.toThrow('could not be read as real flights JSON');
  });
});

describe('real flight storage and log boundaries', () => {
  it('uses typed top speed in preference to a usable log, including a typed zero', () => {
    const flight = { ...recordedFlight(), log: recordedLog() };
    expect(realFlightMeasurements(flight)).toMatchObject({ topSpeedMs: 90, airSpeed: null });
    expect(realFlightMeasurements({ ...flight, topSpeedMs: 0 })).toMatchObject({ topSpeedMs: 0, airSpeed: null });
    expect(realFlightMeasurements({ ...flight, topSpeedMs: null })).toMatchObject({ topSpeedMs: 150, airSpeed: { ms: 150 } });
  });
  it('checks log file count and size before reading', async () => {
    const text = vi.fn(async () => '');
    expect(blueRavenFilesError([{ size: 0 }])).toContain('together');
    expect(blueRavenFilesError(Array.from({ length: 4 }, () => ({ size: 0 })))).toContain('together');
    expect(await readRealFlightLog([{ size: 0, text }, { size: BLUE_RAVEN_MAX_BYTES + 1, text }]))
      .toEqual({ ok: false, reason: 'The file exceeds 64 MiB.' });
    expect(text).not.toHaveBeenCalled();
  });
  it('backs up changes in session storage when IndexedDB is refused', async () => {
    const open = vi.fn(() => { throw new DOMException('Blocked', 'SecurityError'); });
    vi.stubGlobal('indexedDB', { open });
    const store = createRealFlightStore();
    await store.load();
    expect(store.getSnapshot().notice).toContain('session only');
    const first = recordedFlight();
    expect(await store.save(first)).toBe('');
    expect(await store.save(first)).toMatch(/already saved/);
    expect(await store.save({ ...first, notes: 'edited' }, first)).toBe('');
    expect(await store.remove(first.id)).toMatchObject({ notes: 'edited' });
    expect(await store.save(first, first)).toBe('This flight was changed in another tab. Open it again.');
    expect(await store.import([first, first, recordedFlight('second')])).toEqual({ imported: 2, duplicates: 1, full: 0 });
    expect(store.getSnapshot().records.map(row => row.runId)).toEqual(['saved', 'saved']);
    expect(open).toHaveBeenCalledOnce();
  });
  it('bounds writes at 500 without evicting prior measurements', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const store = createRealFlightStore();
    const archive = Array.from({ length: 500 }, (_, i) => recordedFlight(String(i)));
    await store.import(archive);
    expect(await store.save(recordedFlight())).toMatch(/500 real flight slots/);
    expect(await store.import([archive[0]!, recordedFlight()])).toEqual({ imported: 0, duplicates: 1, full: 1 });
    expect(store.getSnapshot().records).toEqual(archive);
  });
  it('creates an ID when randomUUID is unavailable', () => {
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
    expect(realFlightId()).toMatch(/^[0-9a-f]{32}$/);
  });
  it.each(['blocked', 'quota'])('reports %s IndexedDB and closes the connection', async failure => {
    const close = vi.fn();
    const open = vi.fn(() => {
      const tx = { objectStore: () => objectStore, oncomplete: () => {}, onabort: () => {},
        error: new DOMException('Full', 'QuotaExceededError') };
      const objectStore = { getAll: () => {
        const request = { result: [recordedFlight('previous')], onsuccess: () => {} };
        queueMicrotask(() => { request.onsuccess(); tx.oncomplete(); });
        return request;
      }, put: () => { queueMicrotask(() => tx.onabort()); tx.oncomplete = () => {}; } };
      const request = { result: { close, transaction: () => tx }, onblocked: () => {}, onsuccess: () => {} };
      queueMicrotask(() => {
        if (failure === 'blocked') request.onblocked();
        request.onsuccess();
      });
      return request;
    });
    vi.stubGlobal('indexedDB', { open });
    const store = createRealFlightStore();
    await store.load();
    expect(await store.save(recordedFlight())).toBe('');
    expect(store.getSnapshot().notice).toContain(failure === 'blocked' ? 'Another tab' : 'storage is full');
    expect(store.getSnapshot().records).toHaveLength(failure === 'blocked' ? 1 : 2);
    expect(close).toHaveBeenCalledTimes(failure === 'blocked' ? 1 : 2);
  });

  it.each(['broadcast', 'storage', 'focus'])('refreshes another tab via %s and refuses an edit opened before the write', async method => {
    class TestChannel extends EventTarget {
      static open = new Set<TestChannel>();
      onmessage?: () => void;
      constructor() { super(); TestChannel.open.add(this); }
      postMessage() { for (const channel of TestChannel.open) if (channel !== this) channel.onmessage?.(); }
      close() { TestChannel.open.delete(this); }
    }
    const tabEvents = Object.assign(new EventTarget(), { BroadcastChannel: method === 'broadcast' ? TestChannel : undefined });
    vi.stubGlobal('window', tabEvents);
    vi.stubGlobal('localStorage', { setItem: (key: string) => {
      if (method === 'storage') tabEvents.dispatchEvent(Object.assign(new Event('storage'), { key }));
    } });
    vi.stubGlobal('indexedDB', sharedRealFlightDatabase());
    const firstTab = createRealFlightStore(), secondTab = createRealFlightStore();
    const first = recordedFlight();
    await firstTab.save(first);
    await secondTab.load();
    const original = secondTab.getSnapshot().records[0]!;
    const stopFirst = firstTab.subscribe(() => {}), stopSecond = secondTab.subscribe(() => {});
    try {
      await firstTab.save({ ...first, apogeeM: 125 }, first);
      if (method === 'focus') tabEvents.dispatchEvent(new Event('focus'));
      await vi.waitFor(() => expect(secondTab.getSnapshot().records[0]?.apogeeM).toBe(125));
      expect(await secondTab.save({ ...original, notes: 'stale' }, original))
        .toBe('This flight was changed in another tab. Open it again.');
      await firstTab.load();
      expect(firstTab.getSnapshot().records[0]).toMatchObject({ apogeeM: 125, notes: '' });
    } finally { stopFirst(); stopSecond(); }
  });
});
