/**
 * A COPY OF A STORE THE APP CANNOT READ (cloud session 20). My parts, My
 * materials and the EX motor library read a stored value that does not parse,
 * or is not a list, as empty. Writing over it lost whatever it held, and
 * refusing to write left the user nothing in the app that could recover. So a
 * write first copies the value to this side key, verbatim, and then starts a
 * new list. Copies are kept for recovery by hand, never restored as live rows.
 */
export const unreadableBackupKey = (key: string): string => `${key}.unreadable-backup`;
const BACKUP_SLOTS = 3;
const backupKeys = (key: string) => Array.from({ length: BACKUP_SLOTS }, (_, i) => unreadableBackupKey(key) + (i ? `.${i + 1}` : ''));

/** Copies occupy append-only slots, so the count changes only when there is a new copy. */
export const unreadableBackupCount = (key: string): number =>
  backupKeys(key).filter(side => localStorage.getItem(side) !== null).length;

function backupSlot(key: string, raw: string): { key: string; same: boolean } | undefined {
  let free: string | undefined;
  for (const side of backupKeys(key)) {
    const held = localStorage.getItem(side);
    if (held === raw) return { key: side, same: true };
    if (held === null) free ??= side;
  }
  return free === undefined ? undefined : { key: free, same: false };
}

export function hasUnreadableBackup(key: string, raw: string): boolean {
  return backupSlot(key, raw)?.same === true;
}

export function canBackUpUnreadableStore(key: string, raw: string): boolean {
  try { return backupSlot(key, raw) !== undefined; }
  catch { return false; }
}

/** Three verbatim recovery copies per store; never overwrite an older copy. */
export function backUpUnreadableStore(key: string, raw: string): boolean {
  return unreadableStoreBackupResult(key, raw) === 'backed-up';
}

export function unreadableStoreBackupResult(key: string, raw: string): 'backed-up' | 'slots-full' | 'storage' {
  try {
    const slot = backupSlot(key, raw);
    if (!slot) return 'slots-full';
    if (!slot.same) localStorage.setItem(slot.key, raw);
    return 'backed-up';
  } catch { return 'storage'; }
}
