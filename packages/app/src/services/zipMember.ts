import { noteField, noteText } from './noteField.js';
import { Gunzip, Inflate, strFromU8 } from 'fflate';

/**
 * The ONE zip reader for the design-file importers (.ork, and a .rkt someone
 * zipped). Both open UNTRUSTED files — a .ork is passed around the beta thread
 * and by email — and `unzipSync(bytes)` with no options inflates EVERY
 * central-directory entry into memory before anything looks at a single byte
 * of XML.
 *
 * That is the decompression-bomb vector shareLink.ts already documents for the
 * URL fragment (MAX_INFLATED_BYTES + inflateCapped, shareLink.ts:23-94):
 * DEFLATE tops out near 1032:1, so a 1 MB crafted archive expands to ~1 GB and
 * the tab dies on an allocation failure that NO try/catch around the import can
 * catch — App.tsx's included — so the user loses the design they had open with
 * nothing on screen saying why. shareLink's stream reader cannot serve this
 * path (it reads a raw-deflate stream, not a zip), hence this module.
 *
 * Three properties do the work, and all three matter:
 *
 *  - the central directory is walked HERE, bounded, not by fflate's
 *    `unzipSync`. That reader's enumeration loop trusts the entry count a zip64
 *    end record declares (32 bits of it) and keeps going after the buffer ends —
 *    reads past the end return 0, so it never errors. The 8 September version
 *    of this file called that pass "free" because its filter returned false;
 *    it was not. A 98-byte crafted .ork declaring 2^32 entries grew the heap
 *    ~250 MB/s to an uncatchable out-of-memory crash, and without the array
 *    the loop alone was ~420 s of frozen main thread (audit 2026-09-22). The
 *    count is now refused before a single record is read when it passes
 *    MAX_ZIP_ENTRIES or cannot fit in the file at all (every record is at
 *    least CD_RECORD_BYTES long), and every record is bounds- and
 *    signature-checked as it is read.
 *  - only the design member and explicitly requested, bounded attachments
 *    are inflated. Real .ork files carry megabytes of decals beside a small rocket.ork
 *    (ninja_4in_54mm-MMT.ork: 4.5 MB of PNG/JPG against 32 KB of XML), and a
 *    crafted one can park a bomb beside a small valid rocket.ork.
 *  - that entry is refused on its declared `originalSize` BEFORE anything is
 *    inflated, and then inflated as a STREAM, in cap-scaled chunks of compressed
 *    bytes, stopping the moment the output passes that declared size. The
 *    declared size alone bounded memory but not time: `inflateSync` into a
 *    fixed buffer keeps decoding the member's TRUE stream and drops what does
 *    not fit, so a member whose directory size was patched small cost ~1.75 s
 *    of main thread per GB of real output — about two minutes at App's 64 MB
 *    file limit, behind a "page unresponsive" prompt (audit 2026-09-22).
 */

/**
 * Per-entry inflated-size ceiling.
 *
 * Deliberately far above shareLink's 4 MB fragment cap: a .ork's XML carries
 * every simulation's per-timestep `<databranch>`, so real files dwarf a shared
 * design. Measured across the 50-file .ork/.rkt corpus in this repo, the
 * largest member is the 15.16 MB `rocket.ork` inside
 * `Wildman Mach 2 this one.ork` (4.2 MB zipped) — a file posted to the beta
 * thread and the one this repo's bare-`auto` radius handling was written for.
 * 64 MiB clears that four times over while still bounding one allocation to
 * something a browser tab survives. Raise it only against a measured real
 * file, never to make a crafted one open. A GZIP-compressed file is held to
 * the same ceiling (gunzipCapped below).
 * @internal Exported for services/orkFileHardening.test.ts, services/rocksimFileHardening.test.ts and services/zipMember.test.ts; no other module imports it.
 */
export const MAX_ZIP_MEMBER_BYTES = 64 * 1024 * 1024;

export function inflatedSizeRefusal(size: number, limit: number, subject: string, kind = 'inflated'): InflatedFileTooLargeError {
  const show = (bytes: number) => `${(bytes / (1024 * 1024)).toLocaleString('en-US', { maximumFractionDigits: 2 })} MiB (${bytes.toLocaleString('en-US')} bytes)`;
  return new InflatedFileTooLargeError(limit, `${subject} ${show(size)}. The ${kind} size limit is ${show(limit)}.`, size);
}

/** Distinct from damaged XML/archives so API callers can report a size refusal. */
export class InflatedFileTooLargeError extends Error {
  readonly maxBytes: number;
  readonly sizeBytes?: number;
  constructor(maxBytes: number, message: string, sizeBytes?: number) {
    super(message);
    this.maxBytes = maxBytes;
    this.sizeBytes = sizeBytes;
    this.name = 'InflatedFileTooLargeError';
  }
}

/**
 * Most central-directory entries an archive may declare. A real .ork holds the
 * rocket plus its decals — a handful of entries, a few dozen at most — so
 * 10,000 refuses nothing genuine while bounding the walk to milliseconds.
 */
export const MAX_ZIP_ENTRIES = 10_000;
const MAX_DIRECTORY_RECORDS = 2 * MAX_ZIP_ENTRIES;

/**
 * The fixed part of a central-directory record (APPNOTE 4.3.12), before its
 * name, extra field and comment. A declared count whose records cannot fit in
 * the file is a lie about the file, whatever the count.
 */
const CD_RECORD_BYTES = 46;

/**
 * Compressed bytes handed to the inflater per push. The API's 16 MiB cap
 * uses 4 KiB; the browser's 64 MiB cap uses 16 KiB. At DEFLATE's ~1032:1
 * ceiling, 4/16/64 KiB pushes produce about 4/16/64 MiB before a cap check.
 * Allowing an unfinished token and a buffered stored block, output per push
 * stays below 5/17/65 MiB respectively, bounding overshoot past the output cap.
 * fflate can retain a power-of-two output buffer plus a sliced copy: about
 * 12/48/192 MiB transiently at those ceilings, in addition to caller buffers.
 * Moderate pushes also avoid fflate's fixed buffer-copy cost every 256 bytes.
 */
const inflateChunk = (maxBytes: number): number => Math.min(64 * 1024, Math.max(4 * 1024, Math.floor(maxBytes / 4096)));

const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_DIGITAL_SIGNATURE = 0x05054b50;
const SIG_LOCAL = 0x04034b50;

// Little-endian readers. A read past the end yields 0 (`undefined | 0`), the
// same convention fflate uses — which is exactly why every walk below checks
// its bounds explicitly instead of waiting for a signature to go missing.
const b2 = (d: Uint8Array, b: number): number => d[b]! | (d[b + 1]! << 8);
const b4 = (d: Uint8Array, b: number): number =>
  (d[b]! | (d[b + 1]! << 8) | (d[b + 2]! << 16) | (d[b + 3]! << 24)) >>> 0;
const b8 = (d: Uint8Array, b: number): number => b4(d, b) + b4(d, b + 4) * 4294967296;

/** One central-directory entry: what fflate's filter used to see, plus where it lives. */
interface ZipEntry {
  name: string;
  /** 0 = stored, 8 = deflate; anything else is refused if it is chosen. */
  compression: number;
  /** Compressed size (bytes in the archive). */
  size: number;
  /** Declared inflated size — the number the cap is checked against. */
  originalSize: number;
  crc: number;
  /** Offset of the entry's LOCAL header, after which its data begins. */
  localHeader: number;
}

function readCentralDirectory(d: Uint8Array, kind: string): ZipEntry[] {
  const damaged = (why: string) => new Error(`Not a readable ${kind} archive — ${why}.`);
  // A comment can contain the signature. Require the recorded comment length
  // and directory span to agree before walking any entries.
  const first = Math.max(0, d.length - 22 - 65535);
  let error: Error | undefined;
  let empty = false;
  const offsets: number[] = [];
  let remainingRecords = MAX_DIRECTORY_RECORDS;
  let remainingFieldBytes = d.length;
  const budgetError = new Error(`This archive's directory requires more than the limit of ${MAX_DIRECTORY_RECORDS.toLocaleString('en-US')} record checks or ${d.length.toLocaleString('en-US')} bytes of directory fields.`);
  const chargeFields = (bytes: number) => {
    remainingFieldBytes -= bytes;
    if (remainingFieldBytes < 0) throw budgetError;
  };
  for (let e = d.length - 22; e >= first; e--) {
    if (b4(d, e) !== SIG_EOCD || e + 22 + b2(d, e + 20) !== d.length) continue;
    let count = b2(d, e + 8);
    let size = b4(d, e + 12);
    let offset = b4(d, e + 16);
    let end = e;
    const locator = e - 20;
    if (locator >= 0 && b4(d, locator) === SIG_ZIP64_LOCATOR) {
      const ze = b8(d, locator + 8);
      if (ze + 56 <= locator && b4(d, ze) === SIG_ZIP64_EOCD && ze + 12 + b8(d, ze + 4) === locator) {
        count = b8(d, ze + 32);
        size = b8(d, ze + 40);
        offset = b8(d, ze + 48);
        end = ze;
      }
    }
    if (count > MAX_ZIP_ENTRIES) {
      error ??= new Error(`This archive lists ${count.toLocaleString('en-US')} entries, past the `
        + `${MAX_ZIP_ENTRIES.toLocaleString('en-US')} this app will read — that is not a rocket design.`);
    } else if (count * CD_RECORD_BYTES > d.length) {
      error ??= damaged(`its directory lists ${count} entries, more than ${d.length} bytes can hold`);
    } else if (count && b4(d, offset) !== SIG_CENTRAL) {
      error ??= damaged(`directory entry 1 of ${count} is missing`);
    } else if (offset + size !== end || count * CD_RECORD_BYTES > size || (count === 0 && size !== 0)
      || (end === e && count !== b2(d, e + 10))) {
      error ??= damaged('its central directory has invalid bounds');
    } else if (count === 0) {
      empty = true;
    } else {
      // A plausible record in the comment can still point to a damaged directory.
      try {
        // Dec26:S1a-g1: reject bad spans before reading names or ZIP64 fields.
        let o = offset;
        for (let i = 0; i < count; i++) {
          if (remainingRecords-- === 0) throw budgetError;
          if (o + CD_RECORD_BYTES > end || b4(d, o) !== SIG_CENTRAL) {
            throw damaged(`directory entry ${i + 1} of ${count} is missing`);
          }
          offsets[i] = o;
          o += CD_RECORD_BYTES + b2(d, o + 28) + b2(d, o + 30) + b2(d, o + 32);
          if (o > end) throw damaged(`directory entry ${i + 1} of ${count} runs past the end of the central directory`);
        }
        // APPNOTE 4.3.13: one optional directory digital-signature record.
        if (o + 6 <= end && b4(d, o) === SIG_DIGITAL_SIGNATURE) o += 6 + b2(d, o + 4);
        if (o !== end) throw damaged('its central directory has invalid bounds');
        return readDirectoryEntries(d, count, offsets, damaged, chargeFields);
      } catch (cause) {
        if (!(cause instanceof Error)) throw cause;
        if (cause === budgetError) throw error ? new Error(`${error.message} ${cause.message}`) : cause;
        error ??= cause;
      }
    }
  }
  if (empty) return [];
  throw error ?? damaged('it has no end-of-directory record');
}

/**
 * Walk the central directory within the validated span. ZIP64 extra fields
 * and the UTF-8 name flag follow fflate's entry reader.
 */
function readDirectoryEntries(d: Uint8Array, count: number, offsets: readonly number[],
  damaged: (why: string) => Error, chargeFields: (bytes: number) => void): ZipEntry[] {
  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    const o = offsets[i]!;
    const nameStart = o + CD_RECORD_BYTES;
    const extraStart = nameStart + b2(d, o + 28);
    const extraEnd = extraStart + b2(d, o + 30);
    let size = b4(d, o + 20);
    let originalSize = b4(d, o + 24);
    let localHeader = b4(d, o + 42);
    const wideSize = size === 0xffffffff;
    const wideOriginal = originalSize === 0xffffffff;
    const wideOffset = localHeader === 0xffffffff;
    if (wideSize || wideOriginal || wideOffset) {
      // The zip64 extra field (id 1) carries the 64-bit values in the fixed
      // order original size, compressed size, local-header offset — each
      // present only when its 32-bit field is saturated (fflate `z64hs`).
      let found = false;
      for (let x = extraStart; x + 4 <= extraEnd; x += 4 + b2(d, x + 2)) {
        chargeFields(4);
        const fieldEnd = x + 4 + b2(d, x + 2);
        if (fieldEnd > extraEnd) throw damaged(`directory entry ${i + 1} has a truncated zip64 extra field`);
        if (b2(d, x) !== 1) continue;
        const required = 8 * (Number(wideOriginal) + Number(wideSize) + Number(wideOffset));
        if (b2(d, x + 2) < required) throw damaged(`directory entry ${i + 1} has truncated zip64 sizes`);
        chargeFields(required);
        if (wideOriginal) originalSize = b8(d, x + 4);
        if (wideSize) size = b8(d, x + 4 + 8 * Number(wideOriginal));
        if (wideOffset) localHeader = b8(d, x + 4 + 8 * (Number(wideOriginal) + Number(wideSize)));
        found = true;
        break;
      }
      if (!found) throw damaged(`directory entry ${i + 1} of ${count} has no zip64 sizes`);
    }
    entries.push({
      name: '',
      compression: b2(d, o + 10),
      size,
      originalSize,
      crc: b4(d, o + 16),
      localHeader,
    });
  }
  for (let i = 0; i < count; i++) {
    const o = offsets[i]!;
    const length = b2(d, o + 28);
    chargeFields(length);
    const start = o + CD_RECORD_BYTES;
    entries[i]!.name = strFromU8(d.subarray(start, start + length), !(b2(d, o + 8) & 0x800));
  }
  return entries;
}

/** Entries that are not design data and must never be chosen or inflated. */
function isUsableEntry(f: ZipEntry): boolean {
  if (f.name.endsWith('/')) return false; // directory record, zero bytes
  // macOS zips a file alongside `__MACOSX/._name` AppleDouble sidecars. One of
  // those sorting first is why a perfectly good .rkt used to decode as binary
  // junk and be reported to the user as an XML parse error.
  if (f.name.startsWith('__MACOSX/')) return false;
  return !(f.name.split('/').pop() ?? '').startsWith('._');
}

/**
 * Inflate the ONE member of `bytes` that the importer wants: the first entry
 * whose name ends in `extension`, else the first entry that is real data.
 *
 * `kind` names the format in the error messages (".ork" / ".rkt"); every one
 * of them reaches the user through App.tsx's "Could not open that … file: "
 * prefix.
 */
export function unzipMember(bytes: Uint8Array, extension: string | readonly string[], kind: string,
  maxBytes = MAX_ZIP_MEMBER_BYTES, consume?: (chunk: Uint8Array) => void): Uint8Array {
  const usable = readCentralDirectory(bytes, kind).filter(isUsableEntry);
  const extensions = typeof extension === 'string' ? [extension] : extension;
  const chosen = extensions.map(ext => usable.find(f => f.name.toLowerCase().endsWith(ext))).find(Boolean) ?? usable[0];
  if (!chosen) throw new Error(`Empty ${kind} archive`);
  return inflateEntry(bytes, chosen, kind, maxBytes, consume);
}

/** Read exact member names, with an independent result for each present member. */
export function zipMembers(bytes: Uint8Array, exactNames: ReadonlySet<string>, kind: string,
  maxPerMember: number, maxTotal: number): Map<string, Uint8Array | Error> {
  const results = new Map<string, Uint8Array | Error>();
  if (!exactNames.size) return results;
  const selected = new Map<string, ZipEntry | null>();
  for (const entry of readCentralDirectory(bytes, kind)) {
    if (!exactNames.has(entry.name)) continue;
    selected.set(entry.name, selected.has(entry.name) ? null : entry);
  }
  let remaining = maxTotal;
  for (const [name, entry] of selected) {
    if (!entry) {
      results.set(name, new Error(`“${noteField(name)}” occurs twice in this archive.`));
      continue;
    }
    if (entry.size > entry.originalSize + 1024) {
      results.set(name, new Error(`“${noteField(name)}” has too many compressed bytes for its declared inflated size.`));
      continue;
    }
    const charged = Math.max(entry.size, entry.originalSize);
    if (charged > maxPerMember) {
      results.set(name, inflatedSizeRefusal(charged, maxPerMember, `“${noteField(name)}” in this archive requires`));
      continue;
    }
    if (charged > remaining) {
      results.set(name, new Error(`“${noteField(name)}” exceeds the archive's combined ${maxTotal / (1024 * 1024)} MiB limit for these members.`));
      continue;
    }
    // Charge accepted declarations even if the stream or checksum later fails.
    remaining -= charged;
    try {
      results.set(name, inflateEntry(bytes, entry, kind, maxPerMember));
    } catch (error) {
      results.set(name, error instanceof Error ? error : new Error(String(error)));
    }
  }
  return results;
}

function inflateEntry(bytes: Uint8Array, chosen: ZipEntry, kind: string,
  maxBytes: number, consume?: (chunk: Uint8Array) => void): Uint8Array {
  if (chosen.originalSize > maxBytes) {
    throw inflatedSizeRefusal(chosen.originalSize, maxBytes, `“${noteField(chosen.name)}” in this archive expands to`);
  }
  const damaged = (why: string) =>
    new Error(`Not a readable ${kind} archive — “${noteField(chosen.name)}” ${why}.`);
  const verified = (out: Uint8Array): Uint8Array => {
    if (out.length !== chosen.originalSize) throw damaged('does not match its declared size');
    if (crc32(out) !== chosen.crc) throw damaged('does not match its own checksum');
    return out;
  };
  const lh = chosen.localHeader;
  if (lh + 30 > bytes.length || b4(bytes, lh) !== SIG_LOCAL) throw damaged('has no local header');
  const start = lh + 30 + b2(bytes, lh + 26) + b2(bytes, lh + 28);
  const end = start + chosen.size;
  if (end > bytes.length) throw damaged('runs past the end of the file');

  // The declared size passed the cap above, so it IS the ceiling here: the
  // output buffer is sized from it (as fflate's `inflateSync(…, { out: new
  // u8(su) })` was), and output past it is refused instead of being decoded
  // and dropped. Output past a false-small declaration is a damaged archive at
  // ANY cap — not a size refusal: memory is bounded by the declaration, and
  // only an honestly declared member over the cap is "too large".
  const overflow = new Error(
    `“${noteField(chosen.name)}” in this archive inflates past the ${chosen.originalSize.toLocaleString('en-US')} `
    + 'bytes its directory declares — the archive is damaged or crafted, not a rocket design.');
  if (chosen.compression === 0) {
    if (chosen.size > chosen.originalSize) throw overflow;
    if (consume) {
      const member = verified(bytes.subarray(start, end));
      const step = 256 * 1024;
      for (let p = 0; p < member.length; p += step) consume(member.subarray(p, p + step));
      return new Uint8Array();
    }
    return verified(bytes.slice(start, end));
  }
  if (chosen.compression !== 8) {
    throw damaged(`uses compression method ${chosen.compression}, which this app cannot read`);
  }
  const out = new Uint8Array(consume ? 0 : chosen.originalSize);
  const chunkBytes = consume ? 4096 : inflateChunk(maxBytes);
  let total = 0;
  let checksum = -1;
  const inflater = new Inflate((chunk) => {
    if (total + chunk.length > chosen.originalSize) throw overflow;
    if (consume) {
      checksum = crcState(chunk, checksum);
      consume(chunk);
    } else out.set(chunk, total);
    total += chunk.length;
  });
  try {
    for (let p = start; p < end; p += chunkBytes) {
      const q = Math.min(p + chunkBytes, end);
      inflater.push(bytes.subarray(p, q), q === end);
    }
  } catch (err) {
    if (err === overflow || err instanceof InflatedFileTooLargeError) throw err;
    // fflate's own errors ("invalid block type", "unexpected EOF") are real
    // but terse; say which archive member they are about.
    throw damaged(`is damaged (${noteText(err instanceof Error ? err.message : String(err))})`);
  }
  if (!consume) return verified(out.subarray(0, total));
  if (total !== chosen.originalSize) throw damaged('does not match its declared size');
  if (((checksum ^ -1) >>> 0) !== chosen.crc) throw damaged('does not match its own checksum');
  return out;
}

/** The CRC-32 table (the IEEE polynomial gzip uses), built on first use. */
let crcTable: Int32Array | null = null;

/** CRC-32 of `d`, as a gzip trailer states it. fflate computes one but exports none. */
export function crc32(d: Uint8Array): number {
  return (crcState(d, -1) ^ -1) >>> 0;
}

function crcState(d: Uint8Array, c: number): number {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c;
    }
  }
  for (let i = 0; i < d.length; i++) c = crcTable[(c ^ d[i]!) & 255]! ^ (c >>> 8);
  return c;
}

/** Maximum concatenated gzip members; real design files normally have one. */
const MAX_GZIP_MEMBERS = 1000;

/** Find one complete RFC 1952 header without repeatedly buffering its fields. */
function gzipHeaderEnd(bytes: Uint8Array, at: number): number {
  // An incomplete header goes to fflate once, in the final push. Preserve its
  // existing damaged-file/checksum refusal instead of inventing a new error.
  if (at + 10 > bytes.length) return bytes.length;
  if (bytes[at] !== 0x1f || bytes[at + 1] !== 0x8b || bytes[at + 2] !== 8) {
    throw new Error('invalid gzip data');
  }
  const flags = bytes[at + 3]!;
  let end = at + 10;
  if (flags & 4) {
    if (end + 2 > bytes.length) return bytes.length;
    end += 2 + b2(bytes, end);
    if (end > bytes.length) return bytes.length;
  }
  for (const flag of [8, 16]) {
    if (!(flags & flag)) continue;
    const zero = bytes.indexOf(0, end);
    if (zero < 0) return bytes.length;
    end = zero + 1;
  }
  if (flags & 2) end += 2;
  return Math.min(end, bytes.length);
}

/**
 * Inflate a GZIP-compressed design file (magic 1f 8b): the form older
 * OpenRocket releases saved a compressed .ork in, which desktop 24.12 still
 * opens (GeneralRocketLoader.loadStep1 wraps it in a GZIPInputStream). It had
 * no read path here until the 2026-09-30 audit, so its bytes reached the XML
 * parser and a valid file was reported as "Not a valid .ork file".
 *
 * Under the SAME ceiling as a zip member, enforced the same way: as a STREAM,
 * in cap-scaled chunks of compressed bytes, refused the moment the output
 * passes maxBytes. Nothing can be refused up front: a gzip's only
 * size field is its trailer's, modulo 2^32 and describing the LAST member
 * alone, so the stream is the one place a bomb can be stopped.
 *
 * Up to MAX_GZIP_MEMBERS are read, and every accepted member's
 * trailer is then checked as GZIPInputStream checks it — CRC-32 and length — because
 * fflate checks neither, and its streaming Gunzip can hand back a file CUT
 * SHORT as a shorter file with no error at all (measured 2026-10-01: 179 of
 * 2,418 truncations of a 17 KB document; its final push finds the input
 * already consumed and returns). A damaged file is refused, never passed on
 * in part. Stricter than desktop on purpose: member count is capped, and bytes
 * after the last member, which GZIPInputStream skips when they do not begin another, are
 * refused here with the rest, because the last trailer is found by position.
 */
export function gunzipCapped(bytes: Uint8Array, kind: string, maxBytes = MAX_ZIP_MEMBER_BYTES,
  consume?: (chunk: Uint8Array) => void): Uint8Array {
  const damaged = (why: string) => new Error(`Not a readable compressed ${kind} file — it is damaged (${why}).`);
  const tooMany = new Error(`This compressed ${kind} file has more than ${MAX_GZIP_MEMBERS.toLocaleString('en-US')} gzip members, past the limit this app will open.`);
  const chunks: Uint8Array[] = [];
  const chunkBytes = consume ? 4096 : inflateChunk(maxBytes);
  let total = 0;
  const members = [{ at: 0, out: 0, checksum: -1 }];
  const gunzip = new Gunzip((chunk) => {
    if (total + chunk.length > maxBytes) {
      throw inflatedSizeRefusal(total + chunk.length, maxBytes, `This compressed ${kind} file inflated to at least`);
    }
    const member = members.at(-1)!;
    member.checksum = crcState(chunk, member.checksum);
    if (consume) consume(chunk);
    else if (chunk.length) chunks.push(chunk);
    total += chunk.length;
  });
  // Where each member starts, in the file and in the output. fflate reports
  // each one after the first as it reaches its header, by which time every
  // byte the previous member inflated to has been delivered.
  gunzip.onmember = (at) => {
    if (members.length >= MAX_GZIP_MEMBERS) throw tooMany;
    members.push({ at, out: total, checksum: -1 });
  };
  try {
    for (let p = 0; p < bytes.length;) {
      let q = Math.min(p + chunkBytes, bytes.length);
      // fflate 0.8.x exposes only completed headers via onmember. Its pending
      // header state is needed here to avoid quadratic buffering BEFORE that
      // callback, including when a later member starts inside the last push.
      // v - 1 is the header offset in pending input p; zero means DEFLATE.
      // Fail closed if an upstream change removes this framing contract.
      const state = gunzip as unknown as { v: number; p: Uint8Array };
      if (!Number.isInteger(state.v) || !(state.p instanceof Uint8Array)) {
        throw new Error('unsupported gzip inflater framing');
      }
      if (state.v) {
        const header = p - state.p.length + state.v - 1;
        if (header < bytes.length) q = Math.max(q, gzipHeaderEnd(bytes, header));
      }
      // A large push contains only a complete header (and any pending trailer),
      // never more than chunkBytes new DEFLATE bytes.
      gunzip.push(bytes.subarray(p, q), q === bytes.length);
      p = q;
    }
  } catch (err) {
    if (err instanceof InflatedFileTooLargeError || err === tooMany) throw err;
    throw damaged(err instanceof Error ? err.message : String(err));
  }
  const out = new Uint8Array(consume ? 0 : total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  // Each member's 8-byte trailer ends where the next member begins, the last
  // one where the file ends: CRC-32, then the length modulo 2^32 (the cap
  // keeps every length far below that).
  for (let i = 0; i < members.length; i++) {
    const from = members[i]!;
    const end = members[i + 1]?.at ?? bytes.length;
    const size = (members[i + 1]?.out ?? total) - from.out;
    if (end - 8 < from.at + 10 || b4(bytes, end - 4) !== size || b4(bytes, end - 8) !== ((from.checksum ^ -1) >>> 0)) {
      throw damaged(`${members.length > 1 ? `part ${i + 1} of ${members.length} ` : ''}`
        + 'does not match its own checksum — the file is cut short or corrupted');
    }
    const flags = bytes[from.at + 3]!;
    if (flags & 0xe0) throw damaged('gzip header sets reserved flags');
    const headerEnd = gzipHeaderEnd(bytes, from.at);
    if (headerEnd >= end - 8) throw damaged('gzip header is incomplete');
    if (flags & 2 && b2(bytes, headerEnd - 2) !== (crc32(bytes.subarray(from.at, headerEnd - 2)) & 0xffff)) {
      throw damaged('gzip header checksum does not match');
    }
  }
  return out;
}
