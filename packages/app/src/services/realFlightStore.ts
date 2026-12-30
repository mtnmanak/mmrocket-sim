import { MAX_REAL_FLIGHTS, validRealFlight, type RealFlight } from './realFlights.js';

const DB_NAME = 'online-openrocket.real-flights.v1';
const STORE = 'flights';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) { reject(new Error('Browser storage is unavailable.')); return; }
    const request = indexedDB.open(DB_NAME, 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'id' });
    };
    request.onerror = () => reject(request.error ?? new Error('Browser storage could not be opened.'));
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Another tab is blocking browser storage.'));
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      if (blocked) db.close();
      else resolve(db);
    };
  });
}

interface FlightChanges<T> { value: T; put?: RealFlight[]; remove?: string }
type Operation<T> = (records: ReadonlyMap<string, RealFlight>) => FlightChanges<T>;
function applyChanges<T>(rows: Map<string, RealFlight>, changes: FlightChanges<T>) {
  const removed = changes.remove !== undefined && rows.delete(changes.remove);
  for (const row of changes.put ?? []) rows.set(row.id, row);
  return { value: changes.value, changed: removed || !!changes.put?.length,
    records: [...rows.values()].sort((a, b) => b.recordedAt - a.recordedAt) };
}

async function transaction<T>(mode: IDBTransactionMode, operation: Operation<T>) {
  const db = await openDatabase();
  try {
    return await new Promise<ReturnType<typeof applyChanges<T>>>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const store = tx.objectStore(STORE);
      let result: ReturnType<typeof applyChanges<T>>;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error ?? new Error('Browser storage could not be updated.'));
      const request = store.getAll(undefined, MAX_REAL_FLIGHTS);
      request.onsuccess = () => {
        try {
          const rows = new Map((request.result as unknown[]).filter(validRealFlight).map(row => [row.id, row]));
          const changes = operation(rows);
          if (changes.remove !== undefined) store.delete(changes.remove);
          for (const row of changes.put ?? []) store.put(row);
          result = applyChanges(rows, changes);
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
          tx.abort();
        }
      };
    });
  } finally { db.close(); }
}

function storageNotice(error: unknown) {
  const session = 'Real flights are kept for this session only. Export them to keep a copy.';
  return error instanceof Error && error.name === 'QuotaExceededError'
    ? `Browser storage is full. ${session}`
    : `${error instanceof Error && error.message === 'Another tab is blocking browser storage.'
      ? error.message : 'Browser storage for real flights is unavailable.'} ${session}`;
}

export function createRealFlightStore() {
  let snapshot: { records: readonly RealFlight[]; notice: string; ready: boolean } = { records: [], notice: '', ready: false };
  const listeners = new Set<() => void>();
  let queue = Promise.resolve();
  let channel: BroadcastChannel | undefined;

  function run<T>(mode: IDBTransactionMode, operation: Operation<T>): Promise<T> {
    const next = queue.then(async () => {
      let notice = snapshot.notice;
      let result: ReturnType<typeof applyChanges<T>> | undefined;
      if (!notice) {
        try { result = await transaction(mode, operation); }
        catch (error) { notice = storageNotice(error); }
      }
      if (!result) {
        const rows = new Map(snapshot.records.map(row => [row.id, row]));
        result = applyChanges(rows, operation(rows));
      }
      snapshot = { records: result.records, notice, ready: true };
      if (!notice && mode === 'readwrite' && result.changed) announceWrite();
      listeners.forEach(listener => listener());
      return result.value;
    });
    queue = next.then(() => undefined, () => undefined);
    return next;
  }

  const load = () => run('readonly', () => ({ value: undefined }));
  const refresh = () => { void load(); };
  const storageChanged = (event: StorageEvent) => { if (event.key === DB_NAME) refresh(); };
  function announceWrite() {
    try {
      if (channel) channel.postMessage(null);
      else globalThis.localStorage?.setItem(DB_NAME, `${Date.now()}/${Math.random()}`);
    } catch { /* Other tabs can refresh on focus if messaging is unavailable. */ }
  }

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      if (!listeners.size && typeof window !== 'undefined') {
        try {
          channel = new window.BroadcastChannel(DB_NAME);
          channel.onmessage = refresh;
        } catch { /* Storage and focus can also notify this tab. */ }
        window.addEventListener('storage', storageChanged);
        window.addEventListener('focus', refresh);
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size && typeof window !== 'undefined') {
          channel?.close();
          channel = undefined;
          window.removeEventListener('storage', storageChanged);
          window.removeEventListener('focus', refresh);
        }
      };
    },
    load,
    save: (flight: RealFlight, original?: RealFlight) => run<string>('readwrite', records => {
      if (!validRealFlight(flight)) return { value: 'Check the date and measured values before saving.' };
      const current = records.get(flight.id);
      if (original && JSON.stringify(current) !== JSON.stringify(original))
        return { value: 'This flight was changed in another tab. Open it again.' };
      if (!original && current) return { value: 'A real flight with this ID is already saved.' };
      if (!original && records.size >= MAX_REAL_FLIGHTS) return { value: 'The 500 real flight slots are full. Export or delete a flight to make room.' };
      return { value: '', put: [flight] };
    }),
    remove: (id: string) => run('readwrite', records => ({ value: records.get(id), remove: id })),
    import: (flights: readonly RealFlight[]) => run('readwrite', records => {
      const seen = new Set(records.keys());
      const put: RealFlight[] = [];
      let duplicates = 0;
      let full = 0;
      for (const flight of flights) {
        if (seen.has(flight.id)) duplicates++;
        else {
          seen.add(flight.id);
          if (records.size + put.length >= MAX_REAL_FLIGHTS) full++;
          else put.push(flight);
        }
      }
      return { value: { imported: put.length, duplicates, full }, put };
    }),
  };
}

export type RealFlightStore = ReturnType<typeof createRealFlightStore>;
