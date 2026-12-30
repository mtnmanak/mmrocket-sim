import { CHUNK_LOAD_GUIDANCE, isChunkLoadError } from './lazyLoadFailure.js';

/**
 * Share-link codec: a whole .ork design travels inside the URL FRAGMENT as
 * `#d=<version>.<base64url(deflate-raw(xml))>`.
 *
 * The FRAGMENT is the deliberate choice of carrier: browsers never send it on
 * the wire, so a shared rocket touches no server log — and the service-worker
 * cache keys on the path, so one precached app shell serves every link.
 *
 * Framing: the payload starts with a version prefix ("1.") so the format can
 * evolve — a future encoder can switch algorithms and old builds fail with a
 * clear "newer version" message instead of feeding garbage to the inflater.
 * base64url has no '.', so the first '.' always delimits the version.
 *
 * Compression is the browser-native CompressionStream ('deflate-raw', no
 * zlib/gzip header — the framing already identifies the format, headers are
 * pure overhead in a URL). Node ≥ 21.2 has the same globals, so the unit
 * tests run the identical code path.
 */

import { TOO_MANY_PARTS_ERROR_NAME, TOO_MANY_INSTANCES_ERROR_NAME } from '../tree/sanitize.js';

const SHARE_PREFIX = '#d=';
const VERSION = '1';

/**
 * Decompression bomb cap. deflate's ~1000:1 ratio makes a 49 KB crafted
 * fragment inflate to 12 MB of perfectly valid XML (664 KB → 500 MB, 2.6 GB
 * RSS — measured), so the inflater must be stopped by OUTPUT size, not input
 * size. Real designs are tens of KB compressed and well under 4 MB as XML.
 */
export const MAX_INFLATED_BYTES = 4 * 1024 * 1024;

/**
 * Cheap pre-decode sanity cap for callers holding the raw fragment: no
 * legitimate share link approaches 1 MB of base64url (the copy path already
 * warns at 64 KB), so anything longer is refused before base64/inflate ever
 * run. Characters, not bytes — the fragment is ASCII by construction.
 */
export const MAX_FRAGMENT_CHARS = 1024 * 1024;

/** Does this location.hash carry a share payload? */
export function hasSharePayload(hash: string): boolean {
  return hash.startsWith(SHARE_PREFIX);
}

/** Pump bytes through a CompressionStream and collect them. */
async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  // Blob → stream → Response drains the transform without a hand-rolled
  // reader loop. Fine for COMPRESSION: output is smaller than the input the
  // app itself produced. Decompression must never use this path — it drains
  // the whole stream before any size can be checked (the bomb vector).
  const stream = new Blob([bytes as BlobPart]).stream()
    .pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Keep the diagnostic reasons recognized by the session debug log.
const FRAGMENT_CAP_MESSAGE = 'the link is far longer than any real design — refusing to decode it';
const INFLATE_CAP_MESSAGE = `this link expands past ${MAX_INFLATED_BYTES / (1024 * 1024)} MB — that is not a rocket design`;

/**
 * Inflate with a hard output cap: a manual reader loop that aborts the moment
 * the running total passes the cap, instead of materializing whatever the
 * stream expands to (Response.arrayBuffer() has no brake).
 */
async function inflateCapped(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream()
    .pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_INFLATED_BYTES) {
        throw shareSizeError(INFLATE_CAP_MESSAGE);
      }
      chunks.push(value);
    }
  } finally {
    // Stop the inflater the moment the loop exits early (cap or corrupt
    // stream); on a finished stream this is a resolved no-op.
    reader.cancel().catch(() => { /* already errored — nothing to release */ });
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  // Chunked: String.fromCharCode(...bytes) overflows the argument limit on
  // large designs (spread puts every byte on the call stack).
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  // atob throws on anything outside the alphabet — that IS the validation.
  const bin = atob(b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), '='));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The browser-can't error, named so the caller does not call the link damaged. */
const UNSUPPORTED_ERROR_NAME = 'ShareLinkUnsupportedError';

/**
 * Can this browser inflate 'deflate-raw' at all? An older iPad (Safari before
 * 16.4) has no DecompressionStream, and Chromium before 103 has one without
 * this format. Either way every link failed inside the inflater and was
 * reported as damaged — "ask for the link again", for a link that would fail
 * the same way every time (audit 2026-09-22). Constructing one is the only
 * test that sees the second case: the class exists and the format throws.
 */
function canInflateDeflateRaw(): boolean {
  try {
    new DecompressionStream('deflate-raw');
    return true;
  } catch {
    return false;
  }
}

function canDeflateRaw(): boolean {
  try {
    new CompressionStream('deflate-raw');
    return true;
  } catch {
    return false;
  }
}

/**
 * The file-note sentence for a link that would not open: which browser to use
 * when this one cannot unpack links at all, the part limit's own sentence for
 * a design over it, otherwise that the link looks damaged. Each keeps the
 * reason, so a report quoting it says which it was.
 */
export function shareLinkOpenFailure(e: unknown): string {
  if (isChunkLoadError(e)) return `The code or parts catalogue needed to open the link could not be downloaded. ${CHUNK_LOAD_GUIDANCE}`;
  if (e instanceof Error && e.name === SHARE_TOO_LARGE_ERROR_NAME) {
    const limit = e.message === FRAGMENT_CAP_MESSAGE
      ? `the link exceeds the ${MAX_FRAGMENT_CHARS.toLocaleString('en-US')}-character limit`
      : `this link expands past the ${MAX_INFLATED_BYTES / (1024 * 1024)} MiB limit`;
    return `Couldn't open the design because ${limit}. Ask for the .ork file.`;
  }
  // A design over the part limit (board row 84) decoded fine: not a damaged link either.
  if (e instanceof Error && [UNSUPPORTED_ERROR_NAME, TOO_MANY_PARTS_ERROR_NAME, TOO_MANY_INSTANCES_ERROR_NAME].includes(e.name)) {
    return `Couldn't open the design in this link: ${e.message}`;
  }
  return 'Couldn\'t open the design in this link — it looks damaged or cut short (chat apps sometimes'
    + ' truncate very long links). Ask for the link again, or for the .ork file.'
    + ` (${e instanceof Error ? e.message : String(e)})`;
}

/** Either share-link size cap (XML bytes or fragment characters); the message is unchanged. */
export const SHARE_TOO_LARGE_ERROR_NAME = 'ShareLinkTooLargeError';

function shareSizeError(message: string): Error {
  const error = new Error(message);
  error.name = SHARE_TOO_LARGE_ERROR_NAME;
  return error;
}

/** Encode a .ork XML string as a URL fragment ("#d=1.…"). */
export async function encodeShareFragment(xml: string): Promise<string> {
  const tooLarge = () => shareSizeError('This design is too large for a share link — send the .ork file instead.');
  const bytes = new TextEncoder().encode(xml);
  if (bytes.length > MAX_INFLATED_BYTES) throw tooLarge();
  if (!canDeflateRaw()) {
    const err = new Error('this browser can\'t create share links. Use Chrome or Edge 103,'
      + ' Firefox 113 or Safari 16.4 (iPhone and iPad: iOS 16.4) or later — or send the .ork file instead.');
    err.name = UNSUPPORTED_ERROR_NAME;
    throw err;
  }
  const deflated = await deflate(bytes);
  const fragment = `${SHARE_PREFIX}${VERSION}.${toBase64Url(deflated)}`;
  if (fragment.length > MAX_FRAGMENT_CHARS) throw tooLarge();
  return fragment;
}

/**
 * Decode a share fragment (with or without the leading '#') back to the .ork
 * XML string. Throws on anything malformed — wrong shape, unknown version,
 * corrupt base64, truncated deflate stream — and on a browser that cannot
 * inflate at all; the caller turns that into a user-facing note
 * (`shareLinkOpenFailure` tells the two apart).
 */
export async function decodeShareFragment(hash: string): Promise<string> {
  if (hash.length > MAX_FRAGMENT_CHARS) {
    throw shareSizeError(FRAGMENT_CAP_MESSAGE);
  }
  // Base64url never contains '&'; suffix parameters cannot damage the payload.
  const m = /^#?d=([0-9]+)\.(.+)$/.exec(hash.split('&', 1)[0]!);
  if (!m) throw new Error('not a share link (missing the d=<version>.<data> payload)');
  if (m[1] !== VERSION) {
    throw new Error(`this link was made by a newer version of the app (format ${m[1]!})`);
  }
  if (!canInflateDeflateRaw()) {
    const err = new Error('this browser can\'t unpack share links. Open the link in Chrome or Edge 103,'
      + ' Firefox 113 or Safari 16.4 (iPhone and iPad: iOS 16.4) or later — or ask for the .ork'
      + ' file, which opens here.');
    err.name = UNSUPPORTED_ERROR_NAME;
    throw err;
  }
  let inflated: Uint8Array;
  try {
    inflated = await inflateCapped(fromBase64Url(m[2]!));
  } catch (e) {
    // The cap error already names its condition — let it through untouched.
    if (e instanceof Error && e.name === SHARE_TOO_LARGE_ERROR_NAME) throw e;
    // Chromium surfaces a bad deflate stream as a generic "Failed to fetch"
    // (the stream read) — name the actual condition instead, and keep the
    // original as `cause` for whoever debugs a report of it.
    throw new Error('the compressed data is corrupt or cut short', { cause: e });
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(inflated);
}
