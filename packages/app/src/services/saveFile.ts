import { noteField } from './noteField.js';
/**
 * The one place the app hands a file to the user.
 *
 * A tester on Windows 10 + Chrome reported: *"When I click on save ORK or
 * others it just overwrites the open ORK file with no dialog. I do not get to
 * say where to save it either… I did a save as a CDX1 with an ORK file loaded
 * and I don't know where it went."*
 *
 * That is not a browser fault and it is not a Chrome incompatibility. Every
 * save in this app was the `<a download>` blob trick, which **never** shows a
 * dialog unless the browser's "Ask where to save each file" setting is on (off
 * by default in Chrome). The file went straight to the Downloads folder under
 * the rocket's name — and because opening a file seeds the rocket's name from
 * the filename, saving reproduced that name exactly, which reads as
 * "it overwrote my file". The v0.068 changelog's claim that the Save As button
 * "asks where to put the file every time" was simply not true of any browser
 * at default settings.
 *
 * So: use the File System Access API where it exists (Chrome and Edge, which
 * is what most testers are on) and get a real Save-As dialog with an editable
 * name and a folder choice. Everywhere else, keep the download — but SAY so,
 * naming the file that was written, so "I don't know where it went" cannot
 * happen twice.
 */

/** `showSaveFilePicker` is not in TypeScript's DOM lib yet. */
interface SaveFilePickerOptions {
  suggestedName?: string;
  types?: { description?: string; accept: Record<string, string[]> }[];
}
interface FsWritable {
  write(data: BlobPart): Promise<void>;
  close(): Promise<void>;
}
interface FsFileHandle {
  name: string;
  isSameEntry?(other: FsFileHandle): Promise<boolean>;
  createWritable(): Promise<FsWritable>;
}
type PickerWindow = Window & {
  showSaveFilePicker?: (opts?: SaveFilePickerOptions) => Promise<FsFileHandle>;
};

export interface SaveOptions {
  /** Prefilled, editable in the picker; the literal filename in the fallback. */
  suggestedName: string;
  mime: string;
  /** Extensions for this MIME, with the leading dot (e.g. ['.ork']). */
  extensions: string[];
  /** Shown as the file-type label in the picker's dropdown. */
  description: string;
  /**
   * App's own Save .ork/.rkt/.CDX1. App applies its destination rules to that
   * outcome itself, so `onCompletedSave` listeners are not told about it.
   */
  designSave?: boolean;
}

export type SaveOutcome =
  /** Written where the user chose, through a real Save-As dialog. */
  | { kind: 'saved'; name: string; destination?: object }
  /**
   * Handed to the browser's download machinery — folder not our choice.
   * `fellBack` is set when a Save-As dialog WAS used and the write to the
   * chosen folder then failed, so the caller can say the file went somewhere
   * else instead of reporting a clean save.
   */
  | { kind: 'downloaded'; name: string; fellBack?: string }
  /** The user pressed Cancel in the dialog. Say nothing; do nothing. */
  | { kind: 'cancelled' };

const completedSaveListeners = new Set<(destination: object) => void>();
export type ExportReceipt = (message: string) => void;
const exportDownloadFallbackListeners = new Set<() => ExportReceipt>();

/** Capture the receipt destination before an export opens its picker. */
export function onExportDownloadFallback(listener: () => ExportReceipt): () => void {
  exportDownloadFallbackListeners.add(listener);
  return () => { exportDownloadFallbackListeners.delete(listener); };
}

/** Capture before asynchronous preparation when the export can outlive its design. */
export function captureExportDownloadFallback(): ExportReceipt {
  const receipts = [...exportDownloadFallbackListeners].flatMap(capture => {
    try { return [capture()]; } catch { return []; }
  });
  return message => {
    for (const receipt of receipts) {
      try { receipt(message); } catch { /* a receipt must not interrupt other listeners */ }
    }
  };
}

/**
 * Hears every completed picker write's destination token, from any writer
 * except a `designSave`: a file the app wrote over the one the design was last
 * saved to no longer holds that design (audit, v0.194 closure check). Returns
 * the unsubscribe.
 */
export function onCompletedSave(listener: (destination: object) => void): () => void {
  completedSaveListeners.add(listener);
  return () => { completedSaveListeners.delete(listener); };
}

function announceCompletedSave(destination: object): void {
  for (const listener of [...completedSaveListeners]) {
    // The file is written: a listener's failure must not turn that into an error.
    try { listener(destination); } catch { /* reported nowhere: the save stands */ }
  }
}

const destinations: { handle: FsFileHandle; token: object }[] = [];
let destinationQueue = Promise.resolve();

/** Picker handles can be new objects for the same file; basenames are not identities. */
function destinationOf(handle: FsFileHandle): Promise<object> {
  const result = destinationQueue.then(async () => {
    for (const previous of destinations) {
      if (handle === previous.handle) return previous.token;
      try {
        if (await handle.isSameEntry?.(previous.handle)) return previous.token;
      } catch { /* An unreadable old handle cannot prove this is the same file. */ }
    }
    const token = {};
    destinations.push({ handle, token });
    return token;
  });
  destinationQueue = result.then(() => {});
  return result;
}

function pickerAvailable(): boolean {
  return typeof window !== 'undefined'
    && window.isSecureContext === true
    && typeof (window as PickerWindow).showSaveFilePicker === 'function';
}

function viaDownload(data: BlobPart, mime: string, name: string): SaveOutcome {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = name;
  // In the document, not detached: Firefox has historically ignored a click on
  // an anchor that is not in the tree.
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Deferred, not on the next line. Chrome usually starts the fetch during
  // click(), but a multi-megabyte workbook can lose that race — and every one
  // of the ten copies of this dance in the app revoked synchronously.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return { kind: 'downloaded', name };
}

/**
 * "text/csv;charset=utf-8" → "text/csv". The picker's `accept` keys must be a
 * bare type/subtype: Chrome throws TypeError on one carrying parameters, which
 * the catch below reads as "no picker" — so the Run table and Flight data CSVs
 * (built with a charset) went straight to Downloads while the XLSX beside them
 * got a Save As dialog (audit 2026-09-22). Only the picker gets the essence;
 * the Blob keeps its full type.
 */
function mimeEssence(mime: string): string {
  return mime.split(';', 1)[0]!.trim() || 'application/octet-stream';
}

/** Narrows the union so `fellBack` can be spread onto a viaDownload result. */
function asDownloaded(o: SaveOutcome): { kind: 'downloaded'; name: string } {
  return o as { kind: 'downloaded'; name: string };
}

let pendingSaves = 0;
const pendingSaveWaiters = new Set<() => void>();
export function isSavingFile(): boolean {
  return pendingSaves > 0;
}

/** Wait until the writes that can hold a reload have settled, including cancellations. */
export function afterFileSaves(): Promise<void> {
  return isSavingFile() ? new Promise(resolve => pendingSaveWaiters.add(resolve)) : Promise.resolve();
}

/** Hold reload while a file save is preparing its inputs. */
export function holdFileSave(): () => void {
  pendingSaves++;
  return () => {
    pendingSaves--;
    if (isSavingFile()) return;
    pendingSaveWaiters.forEach(resolve => resolve());
    pendingSaveWaiters.clear();
  };
}

/**
 * Save `data` as a file, through a real Save-As dialog where the browser has
 * one. Never throws for an ordinary refusal: a cancelled dialog resolves to
 * `cancelled`, and any picker failure falls back to the download path.
 */
export async function saveFile(data: BlobPart, opts: SaveOptions): Promise<SaveOutcome> {
  const release = holdFileSave();
  try {
    return await saveWithPickerOrDownload(data, opts);
  } finally {
    release();
  }
}

async function saveWithPickerOrDownload(data: BlobPart, opts: SaveOptions): Promise<SaveOutcome> {
  if (pickerAvailable()) {
    let handle: FsFileHandle | null = null;
    // The picker call gets its OWN try, because AbortError means two entirely
    // different things on either side of it. Here it is the user pressing
    // Cancel — silent, no file, nothing to report.
    try {
      handle = await (window as PickerWindow).showSaveFilePicker!({
        suggestedName: opts.suggestedName,
        types: [{ description: opts.description, accept: { [mimeEssence(opts.mime)]: opts.extensions } }],
      });
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return { kind: 'cancelled' };
      // Everything else is a reason to fall back rather than to fail: a
      // copy embedded in a cross-origin iframe elsewhere raises
      // SecurityError, and a picker opened after an `await` has lost its
      // transient user activation and raises NotAllowedError/SecurityError.
      // The user asked for a file; they should get one.
      handle = null;
    }
    if (handle) {
      let destination: object;
      try {
        destination = await destinationOf(handle);
        const w = await handle.createWritable();
        await w.write(data);
        await w.close();
      } catch (e) {
        // Past the picker, a failure is a real failure — a full disk, a
        // revoked permission, a file locked by another program. AbortError
        // here is NOT the user cancelling; treating it as one would report
        // "cancelled" for a save that was attempted and lost. Fall back to
        // the download so the work still reaches disk, and SAY that is what
        // happened rather than claiming a plain success.
        return {
          ...asDownloaded(viaDownload(data, opts.mime, opts.suggestedName)),
          fellBack: e instanceof Error ? e.message : String(e),
        };
      }
      // Outside the try: nothing a listener does can become a fallback download.
      if (!opts.designSave) announceCompletedSave(destination);
      return { kind: 'saved', name: handle.name || opts.suggestedName, destination };
    }
  }
  return viaDownload(data, opts.mime, opts.suggestedName);
}

/**
 * Save for export handlers; await it so download failures reach their local catch.
 *
 * The shared export notice reports a chosen-destination fallback. Callers
 * handle rejected writes locally.
 */
export async function downloadBlob(blob: Blob, filename: string, description = 'File',
  onFallback: ExportReceipt = captureExportDownloadFallback()): Promise<void> {
  await downloadBlobWithOutcome(blob, filename, description, onFallback);
}

/** Exports with the same fallback notice, returning the outcome to the caller. */
export async function downloadBlobWithOutcome(blob: Blob, filename: string, description = 'File',
  onFallback: ExportReceipt = captureExportDownloadFallback()): Promise<SaveOutcome> {
  const dot = filename.lastIndexOf('.');
  const ext = dot > 0 ? filename.slice(dot) : '';
  const out = await saveFile(blob, {
    suggestedName: filename,
    mime: blob.type || 'application/octet-stream',
    extensions: ext ? [ext] : [],
    description,
  });
  const message = exportDownloadFallbackNote(out);
  if (message) {
    try { onFallback(message); } catch { /* the browser download already started */ }
  }
  return out;
}

/** Receipt for an export that had to change its chosen destination. */
export function exportDownloadFallbackNote(out: SaveOutcome): string | undefined {
  if (out.kind !== 'downloaded' || out.fellBack === undefined) return undefined;
  const reason = out.fellBack ? ` (${noteField(out.fellBack)})` : '';
  return `Couldn't write to the folder you chose${reason}. Check your browser's downloads for “${noteField(out.name)}”.`;
}

/**
 * Firefox's own Save As, named for a save that became a download. A web page
 * cannot open a save dialog in Firefox (no `showSaveFilePicker`), but Firefox
 * opens one for every download when this setting is on; with it off, its
 * default, the file goes straight to the download folder (Eric's Firefox 157
 * check, 2026-10-11). Desktop Firefox only: where Android's build keeps the
 * setting was not checked, so it is not named there.
 */
export function downloadSettingHint(
  ua: string = typeof navigator === 'undefined' ? '' : navigator.userAgent,
): string | null {
  return /Firefox\//.test(ua) && !/Android|Mobile/.test(ua)
    ? 'To choose the name and folder every time, turn on Firefox’s Settings → General → Downloads →'
      + ' “Always ask you where to save files”.'
    : null;
}

/**
 * What the file note says after a save — where the file went, and under it
 * whatever the written file could not carry (`losses`, from a writer such as
 * exportRkt's `notes`), which makes it a warning. null for a cancelled dialog:
 * the user pressed Cancel, an app that reports on that is an app that nags,
 * and no file exists to have lost anything.
 */
export function saveOutcomeNote(
  out: SaveOutcome, losses: readonly string[] = [], hint: string | null = downloadSettingHint(),
): { text: string; severity: 'info' | 'warn' } | null {
  if (out.kind === 'cancelled') return null;
  const lossLines = losses.length ? `\n${losses.join('\n')}` : '';
  if (out.kind === 'saved') {
    return { text: `Saved “${noteField(out.name)}”.${lossLines}`, severity: losses.length ? 'warn' : 'info' };
  }
  const fellBack = out.fellBack !== undefined;
  const reason = out.fellBack ? ` (${noteField(out.fellBack)})` : '';
  return {
    text: (fellBack
      // The dialog opened and then the write failed — a full disk, a locked
      // file, a revoked permission. Reporting a plain success there would
      // send the user looking in the folder they picked.
      ? `Couldn't write to the folder you chose${reason} — `
        + `“${noteField(out.name)}” went to your browser's download folder instead.`
      // With the setting on, Firefox asked where, so "the download folder"
      // may not be where it went.
      : hint ? `Saved “${noteField(out.name)}” as a download — to your download folder, unless Firefox asked you where. ${hint}`
      : `Saved “${noteField(out.name)}” to your browser's download folder.`) + lossLines,
    severity: fellBack || losses.length ? 'warn' : 'info',
  };
}
