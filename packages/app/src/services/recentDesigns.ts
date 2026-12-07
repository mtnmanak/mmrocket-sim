/** C-A2: file copies, never paths or reconstructed imports; shared across this site's tabs. */
export const MAX_RECENT_DESIGNS = 8;
export const MAX_RECENT_BYTES = 32 * 1024 * 1024;
export const MAX_RECENT_FILE_BYTES = 8 * 1024 * 1024;
const DB_NAME = 'online-openrocket.recent-designs.v1';
const STORE = 'files';

interface RecentDesignRecord { name: string; openedAt: number; bytes: ArrayBuffer; revision?: string }
export interface RecentDesign { name: string; openedAt: number; size: number; revision?: string }

function validRecord(value: unknown): value is RecentDesignRecord {
  if (!value || typeof value !== 'object') return false;
  const e = value as Partial<RecentDesignRecord>;
  return typeof e.name === 'string' && e.name.length > 0 && e.name.length <= 1024
    && typeof e.openedAt === 'number'
    && Number.isSafeInteger(e.openedAt) && e.openedAt >= 0 && e.openedAt <= 8.64e15 && e.bytes instanceof ArrayBuffer
    && e.bytes.byteLength <= MAX_RECENT_FILE_BYTES;
}

/** Also validates old/corrupt records before display or writes. Version 1 has no older schema to migrate. */
export function boundedRecentDesigns(values: readonly unknown[]): RecentDesignRecord[] {
  const rows = values.filter(validRecord).sort((a, b) => b.openedAt - a.openedAt
    || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const seen = new Set<string>();
  let bytes = 0;
  return rows.filter(e => {
    if (seen.has(e.name) || seen.size >= MAX_RECENT_DESIGNS || bytes + e.bytes.byteLength > MAX_RECENT_BYTES) return false;
    seen.add(e.name);
    bytes += e.bytes.byteLength;
    return true;
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) { reject(new Error('Browser storage is unavailable.')); return; }
    const request = indexedDB.open(DB_NAME, 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'name' });
    };
    request.onerror = () => reject(request.error ?? new Error('Browser storage could not be opened.'));
    request.onblocked = () => { blocked = true; reject(new Error('Another tab is blocking browser storage. Close it and try again.')); };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      if (blocked) db.close();
      else resolve(db);
    };
  });
}

async function transaction<T>(mode: IDBTransactionMode,
  work: (store: IDBObjectStore, done: (result: T) => void) => void): Promise<T> {
  const db = await openDatabase();
  return new Promise<T>((resolve, reject) => {
    let result: T;
    let tx: IDBTransaction | undefined;
    try {
      tx = db.transaction(STORE, mode);
      tx.oncomplete = () => { db.close(); resolve(result); };
      tx.onabort = () => { db.close(); reject(tx?.error ?? new Error('Browser storage could not be updated.')); };
      work(tx.objectStore(STORE), value => { result = value; });
    } catch (error) { tx?.abort(); db.close(); reject(error instanceof Error ? error : new Error(String(error))); }
  });
}

export async function listRecentDesigns(): Promise<RecentDesign[]> {
  return transaction('readonly', (store, done) => {
    const request = store.getAll();
    request.onsuccess = () => done(boundedRecentDesigns(request.result).map(e => ({
      name: e.name, openedAt: e.openedAt, size: e.bytes.byteLength,
      ...(typeof e.revision === 'string' ? { revision: e.revision } : {}),
    })));
  });
}

/** Returns a separate file so the existing file door owns parsing, notes and unsaved-work handling. */
export function recentDesignFile(name: string): Promise<File | null>;
export function recentDesignFile(name: string, expected: RecentDesign): Promise<File | null | 'changed'>;
export async function recentDesignFile(name: string, expected?: RecentDesign): Promise<File | null | 'changed'> {
  return transaction('readonly', (store, done) => {
    const request = store.get(name);
    request.onsuccess = () => {
      const record: unknown = request.result;
      if (!validRecord(record)) { done(null); return; }
      const revision = typeof record.revision === 'string' ? record.revision : undefined;
      if (expected && (expected.revision !== revision || expected.openedAt !== record.openedAt
        || expected.size !== record.bytes.byteLength)) { done('changed'); return; }
      done(new File([record.bytes], record.name));
    };
  });
}

/** Errors here must never undo a successful file open/save or replace its import notes. */
export async function rememberRecentDesign(name: string, bytes: ArrayBuffer): Promise<string | null> {
  if (bytes.byteLength > MAX_RECENT_FILE_BYTES) return 'This file is over 8 MiB, so the app did not keep a copy in Recent.';
  if (!validRecord({ name, bytes, openedAt: 0 })) return 'The app could not keep this filename in Recent. Save a file to keep this design.';
  try {
    await transaction<void>('readwrite', (store, done) => {
      const request = store.getAll();
      request.onsuccess = () => {
        try {
          const previous = boundedRecentDesigns(request.result);
          // getRandomValues is also available when randomUUID requires a secure context.
          const revision = crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4)),
            word => word.toString(16).padStart(8, '0')).join('');
          const entry = { name, bytes, revision,
            openedAt: Math.max(Date.now(), (previous[0]?.openedAt ?? 0) + 1) };
          const next = boundedRecentDesigns([entry, ...previous.filter(e => e.name !== name)]);
          // C-A2: one read/write transaction serializes tabs, including Clear recent.
          // Only the readable copies the cap evicts are deleted, and only the new
          // one is written: a record the list cannot read (a newer build's) is
          // kept as stored, and replaced only by the same file opened again
          // (cloud session 20, the My parts rule of audit S7-3).
          const kept = new Set(next.map(e => e.name));
          for (const e of request.result as unknown[]) if (validRecord(e) && !kept.has(e.name)) store.delete(e.name);
          if (kept.has(name)) store.put(entry);
          done(undefined);
        } catch { store.transaction.abort(); }
      };
    });
    return null;
  } catch {
    return 'The app could not keep a copy in Recent. Save a file to keep this design.';
  }
}

export async function clearRecentDesigns(): Promise<void> {
  await transaction<void>('readwrite', (store, done) => { store.clear(); done(undefined); });
}
