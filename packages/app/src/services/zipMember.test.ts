import { Deflate, Gunzip, Inflate, Zip, ZipDeflate, gunzipSync, gzipSync, strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it, vi } from 'vitest';
import { InflatedFileTooLargeError, gunzipCapped, MAX_ZIP_ENTRIES, MAX_ZIP_MEMBER_BYTES, unzipMember, zipMembers } from './zipMember.js';

/**
 * The zip reader both design importers share, attacked directly. The import-
 * level tests (the right member is chosen, the declared-size cap, an empty
 * archive) live in orkFileHardening.test.ts and rocksimFileHardening.test.ts;
 * these are the archive-structure attacks from the 2026-09-22 audit, which
 * never reach an importer's own code at all.
 */

const u32 = (d: Uint8Array, at: number, v: number): void =>
  new DataView(d.buffer, d.byteOffset, d.byteLength).setUint32(at, v, true);
const u16 = (d: Uint8Array, at: number, v: number): void =>
  new DataView(d.buffer, d.byteOffset, d.byteLength).setUint16(at, v, true);

it('round 2 #3 refuses inflated-size padding without trying to inflate it', () => {
  let seed = 1;
  const data = Uint8Array.from({ length: 4096 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed >>> 24;
  });
  const bytes = zipSync({ 'curve.rse': data });
  const directory = bytes.length - 22 - 46 - 'curve.rse'.length;
  expect(new DataView(bytes.buffer).getUint32(directory + 20, true)).toBeGreaterThan(1025);
  u32(bytes, directory + 24, 1);
  const inflated = vi.spyOn(Inflate.prototype, 'push');
  try {
    const result = zipMembers(bytes, new Set(['curve.rse']), '.ork', 1024 * 1024, 4 * 1024 * 1024);
    expect(inflated).not.toHaveBeenCalled();
    expect(result.get('curve.rse')).toMatchObject({ message: expect.stringContaining('too many compressed bytes') });
  } finally {
    inflated.mockRestore();
  }
});

it('round 2 #3 charges compressed bytes before inflating members', () => {
  const data = Uint8Array.from({ length: 150 }, (_, i) => i & 255);
  const bytes = zipSync({ a: data, b: data });
  const inflated = vi.spyOn(Inflate.prototype, 'push');
  try {
    const result = zipMembers(bytes, new Set(['a', 'b']), '.ork', 200, 300);
    expect(inflated).toHaveBeenCalledTimes(1);
    expect(result.get('a')).toEqual(data);
    expect(result.get('b')).toMatchObject({ message: expect.stringContaining('combined') });
  } finally {
    inflated.mockRestore();
  }
});

it('10 walks a 10,000-entry directory once for multiple exact names', () => {
  const contents = strToU8('payload');
  const entries = Object.fromEntries(Array.from({ length: MAX_ZIP_ENTRIES }, (_, i) => [`entry-${i}`, contents]));
  const zip = zipSync(entries, { level: 0 });
  const directoryNameRead = vi.spyOn(zip, 'subarray');
  const results = zipMembers(zip, new Set(['entry-1', 'entry-9999', 'missing']), '.ork', 32, 64);
  expect(results).toEqual(new Map([['entry-1', contents], ['entry-9999', contents]]));
  expect(directoryNameRead).toHaveBeenCalledTimes(MAX_ZIP_ENTRIES);
});

it.each([
  { cap: 16 * 1024 * 1024, pushBytes: 4096, maxPushes: 800 },
  { cap: undefined, pushBytes: 16384, maxPushes: 200 },
  { cap: 512 * 1024 * 1024, pushBytes: 65536, maxPushes: 50 },
])('opens multi-MiB ZIP and gzip members with cap-scaled pushes: %j', ({ cap, pushBytes, maxPushes }) => {
  let seed = 1;
  const data = Uint8Array.from({ length: 3 * 1024 * 1024 }, () =>
    (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 24);
  const zip = zipSync({ 'rocket.ork': data });
  const gz = gzipSync(data);
  for (const kind of ['zip', 'gzip'] as const) {
    const spy = vi.spyOn(kind === 'zip' ? Inflate.prototype : Gunzip.prototype, 'push');
    try {
      const out = kind === 'zip' ? unzipMember(zip, '.ork', '.ork', cap) : gunzipCapped(gz, '.ork', cap);
      expect(out.length).toBe(data.length);
      expect(out.every((byte, i) => byte === data[i])).toBe(true);
      expect(spy.mock.calls.length).toBeLessThanOrEqual(maxPushes);
      expect(Math.max(...spy.mock.calls.map(([chunk]) => chunk.length))).toBe(pushBytes);
    } finally { spy.mockRestore(); }
  }
});

// RFC 1952 optional fields, including FHCRC; use the writer's CRC rather than
// the reader's checksum helper when constructing the header checksum.
function gzipWithLongHeader(field: 'FNAME' | 'FCOMMENT' | 'FEXTRA', data: Uint8Array): Uint8Array {
  const gz = gzipSync(data, { mtime: 0 });
  const extra = field === 'FEXTRA';
  const length = extra ? 65535 : 512 * 1024;
  const header = new Uint8Array(10 + (extra ? 2 : 0) + length + (extra ? 0 : 1));
  header.set(gz.subarray(0, 10));
  header[3] = (extra ? 4 : field === 'FNAME' ? 8 : 16) | 2;
  header.fill(0x61, extra ? 12 : 10, header.length - (extra ? 0 : 1));
  if (extra) {
    u16(header, 10, length);
    u16(header, 14, length - 4); // one extra subfield: ID, LEN, data
  }
  const checksum = gzipSync(header, { mtime: 0 }).subarray(-8, -6);
  const bytes = new Uint8Array(header.length + 2 + gz.length - 10);
  bytes.set(header);
  bytes.set(checksum, header.length);
  bytes.set(gz.subarray(10), header.length + 2);
  return bytes;
}

describe('gzip optional header work stays linear', () => {
  it.each(['FNAME', 'FCOMMENT', 'FEXTRA'] as const)('copies long %s headers within 8 input lengths per member', field => {
    const data = strToU8('<openrocket/>');
    const member = gzipWithLongHeader(field, data);
    for (const count of [1, 2]) {
      const bytes = new Uint8Array(member.length * count);
      for (let i = 0; i < count; i++) bytes.set(member, i * member.length);
      let copied = 0;
      const original = Uint8Array.prototype.set;
      const spy = vi.spyOn(Uint8Array.prototype, 'set').mockImplementation(function (this: Uint8Array, source, offset) {
        copied += source.length;
        original.call(this, source, offset);
      });
      let out: Uint8Array;
      try { out = gunzipCapped(bytes, '.ork'); } finally { spy.mockRestore(); }
      expect(new TextDecoder().decode(out)).toBe('<openrocket/>'.repeat(count));
      // Deterministic copy budget on the real inflater, independent of CPU speed.
      expect.soft(copied, `${field}, ${count} member(s)`).toBeLessThanOrEqual(8 * bytes.length);
    }
  });

  it.each(['FNAME', 'FCOMMENT', 'FEXTRA'] as const)('keeps DEFLATE output bounded after long %s headers', field => {
    const bytes = gzipWithLongHeader(field, new Uint8Array(64 * 1024 * 1024));
    let maxOutput = 0;
    const original = Gunzip.prototype.push;
    const spy = vi.spyOn(Gunzip.prototype, 'push').mockImplementation(function (this: Gunzip, chunk, final) {
      const ondata = this.ondata;
      this.ondata = (out, last) => { maxOutput = Math.max(maxOutput, out.length); ondata(out, last); };
      try { original.call(this, chunk, final); } finally { this.ondata = ondata; }
    });
    try {
      expect(() => gunzipCapped(bytes, '.ork', 16 * 1024 * 1024)).toThrow(InflatedFileTooLargeError);
      expect(maxOutput).toBeGreaterThan(0);
      expect(maxOutput).toBeLessThanOrEqual(5 * 1024 * 1024);
    } finally { spy.mockRestore(); }
  });
});

it.each(['reserved flags', 'header checksum', 'trailer checksum'] as const)(
  'S1a-b8 refuses gzip members with damaged %s even after a valid member', field => {
    const data = strToU8('<openrocket/>');
    const ordinary = gzipSync(data, { mtime: 0 });
    const header = ordinary.slice(0, 10);
    header[3] = 2; // FHCRC
    const member = new Uint8Array(ordinary.length + 2);
    member.set(header);
    member.set(gzipSync(header, { mtime: 0 }).subarray(-8, -6), 10);
    member.set(ordinary.subarray(10), 12);
    expect(gunzipCapped(member, '.ork')).toEqual(data);

    const damageAt = field === 'reserved flags' ? 3 : field === 'header checksum' ? 10 : member.length - 8;
    member[damageAt] = member[damageAt]! ^ (field === 'reserved flags' ? 0x20 : 1);
    const combined = new Uint8Array(ordinary.length + member.length);
    combined.set(ordinary);
    combined.set(member, ordinary.length);
    const message = field === 'trailer checksum' ? 'does not match its own checksum' : field;
    for (const bytes of [member, combined]) {
      expect.soft(() => gunzipCapped(bytes, '.ork')).toThrow(message);
    }
  },
);

it.each([0x20, 0x40, 0x80])('S1a-b8 refuses reserved gzip flag %i without FHCRC', flag => {
  const member = gzipSync(strToU8('<openrocket/>'), { mtime: 0 });
  const combined = new Uint8Array(member.length * 2);
  combined.set(member);
  member[3] = flag;
  combined.set(member, member.length);
  for (const bytes of [member, combined]) {
    expect.soft(() => gunzipCapped(bytes, '.ork')).toThrow('reserved flags');
  }
});

it('does not pass ZIP local headers, extra fields or data descriptors to the inflater', () => {
  const data = strToU8('<openrocket/>');
  const chunks: Uint8Array[] = [];
  const writer = new Zip((err, chunk) => { if (err) throw err; chunks.push(chunk); });
  const entry = new ZipDeflate('rocket.ork');
  entry.extra = { 0x1234: new Uint8Array(65531) };
  writer.add(entry);
  entry.push(data, true);
  writer.end();
  const bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
  const view = new DataView(bytes.buffer);
  expect(view.getUint16(28, true)).toBe(65535);
  expect(view.getUint16(6, true) & 8).toBe(8); // trailing descriptor, no local sizes
  const start = 30 + view.getUint16(26, true) + view.getUint16(28, true);
  const end = start + view.getUint32(centralRecord(bytes, 'rocket.ork') + 20, true);
  expect(view.getUint32(end, true)).toBe(0x08074b50);
  let pushed = 0;
  const original = Inflate.prototype.push;
  const spy = vi.spyOn(Inflate.prototype, 'push').mockImplementation(function (this: Inflate, chunk, final) {
    expect(chunk.byteOffset).toBe(bytes.byteOffset + start + pushed);
    pushed += chunk.length;
    original.call(this, chunk, final);
  });
  try {
    expect(new TextDecoder().decode(unzipMember(bytes, '.ork', '.ork'))).toBe('<openrocket/>');
    expect(pushed).toBe(end - start);
  } finally { spy.mockRestore(); }
});

it.each(['gzip', 'zip', 'false-small zip'] as const)('bounds each inflater push before refusing a highly compressible %s', kind => {
  const cap = 16 * 1024 * 1024;
  const source = new Uint8Array(64 * 1024 * 1024);
  const bytes = kind === 'gzip' ? gzipSync(source) : zipSync({ 'rocket.ork': source });
  if (kind === 'false-small zip') u32(bytes, centralRecord(bytes, 'rocket.ork') + 24, 1024);
  let maxInput = 0;
  let maxOutput = 0;
  const proto = kind === 'gzip' ? Gunzip.prototype : Inflate.prototype;
  const original = proto.push;
  const spy = vi.spyOn(proto, 'push').mockImplementation(function (this: Inflate, chunk, final) {
    maxInput = Math.max(maxInput, chunk.length);
    const ondata = this.ondata;
    this.ondata = (out, last) => { maxOutput = Math.max(maxOutput, out.length); ondata(out, last); };
    try { original.call(this, chunk, final); } finally { this.ondata = ondata; }
  });
  try {
    expect(() => kind === 'gzip' ? gunzipCapped(bytes, '.ork', cap) : unzipMember(bytes, '.ork', '.ork', cap))
      .toThrow(kind === 'false-small zip' ? /inflates past/ : InflatedFileTooLargeError);
    // An honest oversized ZIP is rejected from its directory, without a push.
    if (kind !== 'zip') expect(maxOutput).toBeGreaterThan(0);
    expect.soft(maxInput).toBeLessThanOrEqual(4096);
    expect.soft(maxOutput).toBeLessThanOrEqual(5 * 1024 * 1024);
  } finally { spy.mockRestore(); }
});

/** Offset of the central-directory record for `name` (fields at +10, +24 …). */
function centralRecord(zip: Uint8Array, name: string): number {
  const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  for (let b = 0; b + 46 <= zip.length; b++) {
    if (dv.getUint32(b, true) !== 0x02014b50) continue;
    const nameLen = dv.getUint16(b + 28, true);
    if (new TextDecoder().decode(zip.subarray(b + 46, b + 46 + nameLen)) === name) return b;
  }
  throw new Error(`no central-directory record for ${name}`);
}

/**
 * The audit's 98-byte file: a zip64 end record declaring 2^32 - 1 entries, its
 * locator, and a classic end record whose own count is nonzero (fflate returns
 * an empty archive at once on a zero). Nothing else — no entry exists.
 */
function zip64CountBomb(): Uint8Array {
  const f = new Uint8Array(98);
  u32(f, 0, 0x06064b50); // [0,56) zip64 end-of-central-directory record
  u32(f, 4, 44); // record size excluding signature and size field
  u32(f, 32, 0xffffffff); // total entries
  u32(f, 48, 0); //            central directory offset
  u32(f, 56, 0x07064b50); // [56,76) zip64 locator
  u32(f, 64, 0); //            offset of the zip64 end record
  u32(f, 76, 0x06054b50); // [76,98) classic end record
  u16(f, 76 + 8, 1);
  return f;
}

/**
 * A single-member ZIP64 archive built by hand — fflate never writes one for a
 * small file, and real .ork writers do for large ones. Every 32-bit size and
 * offset field is saturated, so all three values come from the zip64 extra.
 */
function zip64Archive(name: string, data: Uint8Array, compressed: Uint8Array, method: number): Uint8Array {
  const nm = strToU8(name);
  const extra = new Uint8Array(4 + 24);
  u16(extra, 0, 1);
  u16(extra, 2, 24);
  u32(extra, 4, data.length); // original size (low word; high word 0)
  u32(extra, 12, compressed.length); // compressed size
  u32(extra, 20, 0); // local-header offset
  const local = new Uint8Array(30 + nm.length);
  u32(local, 0, 0x04034b50);
  u16(local, 8, method);
  u16(local, 26, nm.length);
  local.set(nm, 30);
  const central = new Uint8Array(46 + nm.length + extra.length);
  u32(central, 0, 0x02014b50);
  u16(central, 10, method);
  // ZIP and GZIP state the same CRC-32; use an independent writer for it.
  const gz = gzipSync(data);
  const crc = new DataView(gz.buffer, gz.byteOffset, gz.byteLength).getUint32(gz.length - 8, true);
  u32(local, 14, crc);
  u32(central, 16, crc);
  u32(central, 20, 0xffffffff);
  u32(central, 24, 0xffffffff);
  u16(central, 28, nm.length);
  u16(central, 30, extra.length);
  u32(central, 42, 0xffffffff);
  central.set(nm, 46);
  central.set(extra, 46 + nm.length);
  const cdOffset = local.length + compressed.length;
  const end64 = new Uint8Array(56);
  u32(end64, 0, 0x06064b50);
  u32(end64, 4, 44); // record size excluding signature and size field
  u32(end64, 24, 1);
  u32(end64, 32, 1);
  u32(end64, 40, central.length);
  u32(end64, 48, cdOffset);
  const locator = new Uint8Array(20);
  u32(locator, 0, 0x07064b50);
  u32(locator, 8, cdOffset + central.length);
  const end = new Uint8Array(22);
  u32(end, 0, 0x06054b50);
  u16(end, 8, 0xffff);
  u16(end, 10, 0xffff);
  u32(end, 12, 0xffffffff);
  u32(end, 16, 0xffffffff);
  const parts = [local, compressed, central, end64, locator, end];
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

describe('the central-directory walk is bounded', () => {
  // Substitute only the initial field budget (the second length read). The
  // directory scan and bounds checks still see the archive's actual length.
  function withFieldBudget(zip: Uint8Array, budget: number): Uint8Array {
    const length = zip.length;
    let reads = 0;
    Object.defineProperty(zip, 'length', { get: () => ++reads === 2 ? budget : length });
    return zip;
  }

  it('Dec26:S1a-g1 charges name bytes before reading the directory name', () => {
    const name = 'rocket.ork';
    const zip = withFieldBudget(zipSync({ [name]: new Uint8Array() }), name.length - 1);
    const reads = vi.spyOn(zip, 'subarray');
    expect(() => unzipMember(zip, '.ork', '.ork')).toThrow(/bytes of directory fields/);
    expect(reads).not.toHaveBeenCalled();
  });

  it('Dec26:S1a-g1 charges ZIP64 extra-field headers and sizes before reading names', () => {
    const data = strToU8('fixture');
    const zip = withFieldBudget(zip64Archive('x', data, data, 0), 4 + 24 - 1);
    const reads = vi.spyOn(zip, 'subarray');
    expect(() => unzipMember(zip, 'x', '.ork')).toThrow(/bytes of directory fields/);
    expect(reads).not.toHaveBeenCalled();
  });

  it.each(['wrong comment length', 'invalid directory bounds', 'empty directory', 'overstated entry count'] as const)(
    'S1a-b7 ignores a ZIP end record in a comment with %s', reason => {
      const data = strToU8('<openrocket/>');
      const zip = zipSync({ 'rocket.ork': data });
      const end = zip.length - 22;
      const central = centralRecord(zip, 'rocket.ork');
      const directorySize = end - central;
      // For the overstated count, leave room for a second entry but no record.
      const prefix = reason === 'wrong comment length' ? directorySize
        : reason === 'overstated entry count' ? 46 : 0;
      const comment = new Uint8Array(prefix + 22);
      u32(comment, prefix, 0x06054b50);
      if (reason === 'wrong comment length') {
        // This directory passes the span and walk checks. Choosing it uses a bad local-header offset.
        comment.set(zip.subarray(central, end));
        u32(comment, 42, zip.length);
        u16(comment, prefix + 8, 1);
        u16(comment, prefix + 10, 1);
        u32(comment, prefix + 12, directorySize);
        u32(comment, prefix + 16, zip.length);
        u16(comment, prefix + 20, 1);
      } else if (reason === 'empty directory') {
        u32(comment, prefix + 16, zip.length);
      } else if (reason === 'overstated entry count') {
        u16(comment, prefix + 8, 2);
        u16(comment, prefix + 10, 2);
        u32(comment, prefix + 12, zip.length + prefix - central);
        u32(comment, prefix + 16, central);
      }
      const withComment = new Uint8Array(zip.length + comment.length);
      withComment.set(zip);
      withComment.set(comment, zip.length);
      u16(withComment, zip.length - 2, comment.length);
      expect(unzipMember(withComment, '.ork', '.ork')).toEqual(data);
    });

  it.each([
    { extraName: 'decals/a.png', first: true },
    { extraName: 'readme.txt', first: false },
  ])('S1a-b7 ignores a comment end record that leaves directory bytes after $extraName', ({ extraName, first }) => {
    const design = strToU8('<openrocket/>');
    const extra = strToU8('not a design');
    const zip = zipSync(first ? { [extraName]: extra, 'rocket.ork': design } : { 'rocket.ork': design, [extraName]: extra });
    const directoryOffset = centralRecord(zip, extraName);
    const commentEndRecord = zip.length;
    const withComment = new Uint8Array(zip.length + 22);
    withComment.set(zip);
    u16(withComment, zip.length - 2, 22);
    u32(withComment, commentEndRecord, 0x06054b50);
    u16(withComment, commentEndRecord + 8, 1);
    u16(withComment, commentEndRecord + 10, 1);
    u32(withComment, commentEndRecord + 12, commentEndRecord - directoryOffset);
    u32(withComment, commentEndRecord + 16, directoryOffset);
    const centralStart = centralRecord(zip, first ? extraName : 'rocket.ork');
    const names = vi.spyOn(withComment, 'subarray');
    expect(unzipMember(withComment, '.ork', '.ork')).toEqual(design);
    // Dec26:S1a-g1: only the two names in the validated directory are read.
    expect(names.mock.calls.filter(([start]) => start! >= centralStart)).toHaveLength(2);
  });

  it('Dec26:S1a-g1 shares the record budget across directory candidates and keeps the first error', () => {
    const archive = zipSync(Object.fromEntries(Array.from({ length: MAX_ZIP_ENTRIES }, (_, i) => [
      `entry-${i}.ork`, new Uint8Array(),
    ])), { level: 0 });
    const offset = new DataView(archive.buffer).getUint32(archive.length - 6, true);
    const comment = (candidates: number) => {
      const bytes = new Uint8Array(archive.length + 22 * candidates);
      bytes.set(archive);
      u16(bytes, archive.length - 2, 22 * candidates);
      for (let i = 0; i < candidates; i++) {
        const at = archive.length + 22 * i;
        u32(bytes, at, 0x06054b50);
        u16(bytes, at + 8, MAX_ZIP_ENTRIES);
        u16(bytes, at + 10, MAX_ZIP_ENTRIES);
        u32(bytes, at + 12, at - offset);
        u32(bytes, at + 16, offset);
        u16(bytes, at + 20, bytes.length - at - 22);
      }
      return bytes;
    };
    expect(unzipMember(comment(1), '.ork', '.ork')).toHaveLength(0);
    expect(() => unzipMember(comment(2), '.ork', '.ork')).toThrow(/invalid bounds.*20,000 record checks/);
  });

  it.each([
    ['record offset', 20 + 22 - 12],
    ['entry count', 98 - 32 - 4],
    ['directory size', 98 - 40 - 4],
    ['directory offset', 98 - 48 - 4],
  ] as const)('S1a-g5 reads the high word of the ZIP64 %s', (_field, highWordFromEnd) => {
    const data = strToU8('<openrocket/>');
    const zip = zip64Archive('rocket.ork', data, data, 0);
    u32(zip, zip.length - highWordFromEnd, 1);
    expect(() => unzipMember(zip, '.ork', '.ork')).toThrow();
  });

  it('S1a-g5 reads entry-level ZIP64 without a ZIP64 end record', () => {
    const data = strToU8('<openrocket/>');
    const full = zip64Archive('rocket.ork', data, data, 0);
    const classic = new Uint8Array(full.length - 76);
    classic.set(full.subarray(0, full.length - 98));
    classic.set(full.subarray(full.length - 22), classic.length - 22);
    const end = classic.length - 22;
    u16(classic, end + 8, 1);
    u16(classic, end + 10, 1);
    u32(classic, end + 12, 46 + 'rocket.ork'.length + 28);
    u32(classic, end + 16, 30 + 'rocket.ork'.length + data.length);
    expect(unzipMember(classic, '.ork', '.ork')).toEqual(data);
  });

  it('S1a-g5 refuses ZIP64 values outside their declared subfield', () => {
    const data = strToU8('<openrocket/>');
    const file = zip64Archive('rocket.ork', data, data, 0);
    const cd = centralRecord(file, 'rocket.ork');
    u16(file, cd + 46 + 'rocket.ork'.length + 2, 5);
    expect(() => unzipMember(file, '.ork', '.ork')).toThrow(/Not a readable.*truncated zip64/i);
  });

  it('Dec21:S5a-18 refuses an over-limit ZIP64 entry count', () => {
    // Before: fflate's enumeration trusted the declared 4,294,967,295 and read
    // zeros past the end of a 98-byte buffer for ever — the heap grew ~250 MB/s
    // to an out-of-memory crash no try/catch can catch (reproduced 2026-09-22:
    // FATAL ERROR at a 256 MB heap). Now it is a thrown Error, which App.tsx
    // shows as "Could not open that .ork file: This archive lists …".
    expect(() => unzipMember(zip64CountBomb(), '.ork', '.ork'))
      .toThrow(/lists 4,294,967,295 entries, past the 10,000 this app will read/);
  });

  it('refuses a count past MAX_ZIP_ENTRIES even when every record is real', () => {
    const files: Record<string, Uint8Array> = {};
    for (let i = 0; i <= MAX_ZIP_ENTRIES; i++) files[`d/${i}`] = new Uint8Array(0);
    expect(() => unzipMember(zipSync(files, { level: 0 }), '.ork', '.ork'))
      .toThrow(/past the 10,000 this app will read/);
  });

  it('refuses a count the file has no room for', () => {
    // Under MAX_ZIP_ENTRIES, but 500 records of at least 46 bytes cannot fit
    // in a file this size: the directory is lying about the file.
    const zip = zipSync({ 'rocket.ork': strToU8('<openrocket/>') });
    u16(zip, zip.length - 22 + 8, 500);
    expect(() => unzipMember(zip, '.ork', '.ork')).toThrow(/Not a readable \.ork archive/);
  });

  it('refuses a directory record that is not where the end record says', () => {
    const zip = zipSync({ 'rocket.ork': strToU8('<openrocket/>') });
    u32(zip, zip.length - 22 + 16, 1); // central-directory offset -> inside the data
    expect(() => unzipMember(zip, '.ork', '.ork')).toThrow(/directory entry 1 of 1 is missing/);
  });

  it('refuses a file with no end record, instead of scanning past its start', () => {
    expect(() => unzipMember(strToU8('PK not a zip'), '.rkt', '.rkt'))
      .toThrow(/Not a readable \.rkt archive — it has no end-of-directory record/);
  });

  it('reads a real ZIP64 archive exactly as fflate does', () => {
    // All three sizes live in the zip64 extra field, the path the count bomb
    // shares its end records with — refusing the bomb must not refuse this.
    const data = strToU8(`<openrocket>${'x'.repeat(5000)}</openrocket>`);
    const deflated = zipSync({ 'rocket.ork': data });
    const cd = centralRecord(deflated, 'rocket.ork');
    const dv = new DataView(deflated.buffer);
    const compressedSize = dv.getUint32(cd + 20, true);
    const localNameLen = dv.getUint16(26, true) + dv.getUint16(28, true);
    const compressed = deflated.slice(30 + localNameLen, 30 + localNameLen + compressedSize);
    const zip = zip64Archive('rocket.ork', data, compressed, 8);
    expect(unzipSync(zip)['rocket.ork']).toEqual(data); // the fixture is a real zip64 file
    expect(unzipMember(zip, '.ork', '.ork')).toEqual(data);
    const stored = zip64Archive('rocket.ork', data, data, 0);
    expect(unzipMember(stored, '.ork', '.ork')).toEqual(data);
  });
});

describe('the chosen member is inflated as a bounded stream', () => {
  it('refuses a member that inflates past the size its directory declares', () => {
    // Before: `inflateSync` into a buffer of the declared size decoded the
    // member's WHOLE true stream and dropped what did not fit — 1,874 ms for a
    // gigabyte of real output behind a 1,000-byte declaration (measured
    // 2026-09-22), and then it RETURNED the truncated 1,000 bytes as though
    // they were the file. Now the stream stops at the declared size and says so.
    const zip = zipSync({ 'rocket.ork': new Uint8Array(4 * 1024 * 1024) });
    u32(zip, centralRecord(zip, 'rocket.ork') + 24, 1000);
    expect(() => unzipMember(zip, '.ork', '.ork'))
      .toThrow(/“rocket\.ork” in this archive inflates past the 1,000 bytes its directory declares/);
  });

  it('refuses a stored member longer than its declared size', () => {
    const zip = zipSync({ 'rocket.ork': [strToU8('<openrocket/>'), { level: 0 }] });
    u32(zip, centralRecord(zip, 'rocket.ork') + 24, 4);
    expect(() => unzipMember(zip, '.ork', '.ork')).toThrow(/inflates past the 4 bytes/);
  });

  it('names the member when its compressed data is damaged', () => {
    const zip = zipSync({ 'rocket.ork': strToU8('<openrocket>' + 'abc'.repeat(3000) + '</openrocket>') });
    const cd = centralRecord(zip, 'rocket.ork');
    const dataAt = 30 + new DataView(zip.buffer).getUint16(26, true) + new DataView(zip.buffer).getUint16(28, true);
    zip.fill(0xff, dataAt, dataAt + new DataView(zip.buffer).getUint32(cd + 20, true));
    expect(() => unzipMember(zip, '.ork', '.ork'))
      .toThrow(/Not a readable \.ork archive — “rocket\.ork” is damaged \(/);
  });

  it('returns exactly what unzipSync returns, across members, methods and sizes', () => {
    // Several KB of structured XML so the member spans more than one inflate
    // push; a stored decal beside it; and the member chosen by extension.
    const xml = strToU8(`<openrocket>${Array.from({ length: 40000 }, (_, i) =>
      `<p x="${i * 0.001}" y="${(i * 7919) % 1000}"/>`).join('')}</openrocket>`);
    const zip = zipSync({
      'decals/a.png': [new Uint8Array(3000).map((_, i) => (i * 31) & 255), { level: 0 }],
      'rocket.ork': xml,
    });
    const got = unzipMember(zip, '.ork', '.ork');
    expect(got.length).toBe(xml.length);
    const ref = unzipSync(zip)['rocket.ork']!;
    // A byte loop, not toEqual: a deep diff of a megabyte array costs a second.
    expect(got.every((b, i) => b === ref[i])).toBe(true);
  });
});

/**
 * A GZIP-compressed .ork (magic 1f 8b), the form older OpenRocket releases
 * saved, which desktop 24.12 still opens (audit 2026-09-30). A gzip states no
 * size it can be held to — its trailer is modulo 2^32 and describes only the
 * last member — so the only defence against a bomb is the stream itself.
 */
describe('a GZIP design file is inflated as a bounded stream', () => {
  const MIB = 1024 * 1024;
  const join = (...parts: Uint8Array[]): Uint8Array => {
    const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  };
  /**
   * `count` members of one mebibyte of zeros each, back to back: a valid
   * multi-member stream (desktop's GZIPInputStream reads them as one file)
   * that inflates about a thousand times over — ~1 KB per MiB.
   */
  const zeroMembers = (count: number): Uint8Array => {
    const one = gzipSync(new Uint8Array(MIB));
    return join(...Array.from({ length: count }, () => one));
  };

  it('returns exactly what gunzipSync returns, across many pushes', () => {
    const xml = strToU8(`<openrocket>${Array.from({ length: 40000 }, (_, i) =>
      `<p x="${i * 0.001}" y="${(i * 7919) % 1000}"/>`).join('')}</openrocket>`);
    const gz = gzipSync(xml);
    expect(gz.length).toBeGreaterThan(64 * 1024); // more than one push
    const got = gunzipCapped(gz, '.ork');
    expect(got.length).toBe(xml.length);
    const ref = gunzipSync(gz);
    expect(got.every((b, i) => b === ref[i])).toBe(true);
  });

  it('reads every member of a multi-member stream, as desktop does', () => {
    const got = gunzipCapped(join(gzipSync(strToU8('<openrocket>')), gzipSync(strToU8('</openrocket>'))), '.ork');
    expect(new TextDecoder().decode(got)).toBe('<openrocket></openrocket>');
  });

  it('refuses a file cut short, wherever it was cut, instead of passing on what it read', () => {
    // fflate's streaming Gunzip returns some truncations as a shorter file with
    // no error (measured: 179 of 2,418 cuts of this document) and checks no
    // trailer. Every cut must be refused, by fflate or by the trailer check.
    const gz = gzipSync(strToU8(`<openrocket>${Array.from({ length: 4000 }, (_, i) =>
      `<p x="${i * 0.001}" y="${(i * 7919) % 1000}"/>`).join('')}</openrocket>`));
    let passed = 0;
    let byTrailer = 0;
    for (let keep = 1; keep < gz.length; keep += 7) {
      try {
        gunzipCapped(gz.subarray(0, keep), '.ork');
        passed++;
      } catch (err) {
        const message = (err as Error).message;
        expect(message).toMatch(/^Not a readable compressed \.ork file — it is damaged \(/);
        if (message.includes('does not match its own checksum')) byTrailer++;
      }
    }
    expect(passed).toBe(0);
    expect(byTrailer).toBeGreaterThan(0); // the cuts fflate alone lets through
    // One of them, measured: fflate returns 2,595 of its 9,025 bytes, no error.
    const small = gzipSync(strToU8(`<openrocket>${'abc'.repeat(3000)}</openrocket>`));
    expect(() => gunzipCapped(small.subarray(0, small.length - 20), '.ork'))
      .toThrow(/does not match its own checksum — the file is cut short or corrupted/);
  }, 30_000);

  /**
   * A stored (level 0) member — its text sits in the file as written — with
   * one character of that text replaced. Searched from past the 10-byte
   * header, whose timestamp is fixed here: gzipSync stamps the current time,
   * and a byte of the clock was once found instead of the text.
   */
  const storedWithTypo = (text: string, from: string, to: string): Uint8Array => {
    const gz = gzipSync(strToU8(text), { level: 0, mtime: 0 });
    const at = gz.indexOf(from.charCodeAt(0), 10);
    expect(at).toBeGreaterThan(10);
    expect(new TextDecoder().decode(gunzipCapped(gz, '.ork'))).toBe(text); // sound before the change
    gz[at] = to.charCodeAt(0);
    return gz;
  };

  it('refuses a member whose data no longer matches its checksum', () => {
    // Stored blocks inflate whatever bytes they hold, so a changed byte comes
    // back as a same-length file with one wrong character in it — the shape
    // that could open with a wrong number and nothing said.
    const gz = storedWithTypo('<openrocket><length>0.3</length></openrocket>', '3', '9');
    expect(() => gunzipCapped(gz, '.ork')).toThrow(/does not match its own checksum/);
  });

  it('checks every member’s trailer, not only the last one', () => {
    const first = storedWithTypo('<openrocket>', 'o', 'O');
    expect(() => gunzipCapped(join(first, gzipSync(strToU8('</openrocket>'))), '.ork'))
      .toThrow(/part 1 of 2 does not match its own checksum/);
  });

  it('refuses bytes after the last member', () => {
    // Stricter than desktop, whose GZIPInputStream skips bytes there that do
    // not begin another member: the last trailer is found at the end.
    const gz = gzipSync(strToU8('<openrocket/>'));
    for (const pad of [1, 2, 8]) {
      expect(() => gunzipCapped(join(gz, new Uint8Array(pad)), '.ork'), String(pad))
        .toThrow(/^Not a readable compressed \.ork file — it is damaged/);
    }
  });

  it('names a header it cannot read', () => {
    expect(() => gunzipCapped(new Uint8Array([0x1f, 0x8b, 0x07, 0, 0, 0, 0, 0, 0, 0, 0, 0]), '.rkt'))
      .toThrow(/^Not a readable compressed \.rkt file — it is damaged \(invalid gzip data\)\.$/);
  });

  it('accepts output right up to the zip cap', () => {
    expect(MAX_ZIP_MEMBER_BYTES % MIB).toBe(0);
    expect(gunzipCapped(zeroMembers(MAX_ZIP_MEMBER_BYTES / MIB), '.ork').length).toBe(MAX_ZIP_MEMBER_BYTES);
  });

  it('refuses one byte past the cap, with words a user can read', () => {
    const bomb = join(zeroMembers(MAX_ZIP_MEMBER_BYTES / MIB), gzipSync(new Uint8Array(1)));
    expect(() => gunzipCapped(bomb, '.ork'))
      .toThrow(/inflated to at least 64 MiB \(67,108,865 bytes\).*limit is 64 MiB/);
  });

  it('stops at the cap WHILE inflating: nothing after it is ever decoded', () => {
    // Past the cap, then a member whose deflate data is garbage. Checked as
    // the stream runs, the cap refuses the file before the garbage is reached;
    // inflated whole and measured after, the garbage is reached first and the
    // refusal reads "damaged" — after the whole bomb was already in memory.
    const garbage = gzipSync(strToU8('<openrocket/>'));
    garbage.fill(0xff, 10, garbage.length - 8); // header kept, deflate data destroyed
    expect(() => gunzipCapped(garbage, '.ork')).toThrow(/damaged/); // the tail on its own
    const bomb = join(zeroMembers(MAX_ZIP_MEMBER_BYTES / MIB + 1), garbage);
    expect(() => gunzipCapped(bomb, '.ork')).toThrow(/inflated to at least .*limit is 64 MiB/);
  });

  it('stops at the cap WHILE inflating ONE member, not only between members', () => {
    // The test above holds at member granularity alone: fflate hands over each
    // member's output as that member ends, even when the whole file is pushed
    // at once. A bomb is as easily ONE member (zeros deflate about 1,000:1),
    // and pushed whole, all of it is inflated before the cap sees a byte: a
    // 519 KiB file of 512 MiB of zeros peaked at 1,075 MiB that way, against
    // 239 MiB in INFLATE_CHUNK pushes (measured 2026-10-01, Node 24).
    //
    // Built from one deflate segment of 1 MiB of zeros ending on a sync flush:
    // byte-aligned and referring to nothing before it, so copies back to back
    // are one sound stream.
    const segment = (() => {
      const parts: Uint8Array[] = [];
      const deflate = new Deflate((c) => { parts.push(c); });
      deflate.push(new Uint8Array(MIB), false);
      deflate.flush(true);
      return join(...parts);
    })();
    const header = new Uint8Array([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff]);
    const sound = join(header, segment, segment,
      new Uint8Array([1, 0, 0, 0xff, 0xff]), // an empty final block
      gzipSync(new Uint8Array(2 * MIB)).subarray(-8)); // the trailer 2 MiB of zeros has
    expect(gunzipCapped(sound, '.ork').length).toBe(2 * MIB);
    // The same, then a block of type 3, which does not exist (0x07: BFINAL, type 3).
    const damagedAfter = (mib: number): Uint8Array => join(header,
      ...Array.from({ length: mib }, () => segment), new Uint8Array([0x07]), new Uint8Array(8));
    expect(() => gunzipCapped(damagedAfter(1), '.ork')).toThrow(/damaged \(invalid block type\)/);
    // 160 MiB in one member. Its first two 64 KiB pushes inflate past the cap
    // on their own, and the damage lies after them: in chunks the cap refuses
    // the file there; pushed whole, the damage is reached first and the file
    // is called damaged, once all 160 MiB has been held.
    const bomb = damagedAfter(160);
    const twoPushes = 2 * 64 * 1024;
    expect(Math.floor((twoPushes - header.length) / segment.length) * MIB).toBeGreaterThan(MAX_ZIP_MEMBER_BYTES);
    expect(bomb.length - 9).toBeGreaterThan(twoPushes); // where the 0x07 sits
    expect(() => gunzipCapped(bomb, '.ork')).toThrow(/inflated to at least .*limit is 64 MiB/);
  });
});


describe('ZIP member integrity', () => {
  const original = '<openrocket><radius>0.025</radius></openrocket>';
  const changed = original.replace('0.025', '0.095');

  it('refuses a stored member with a valid-text byte flipped', () => {
    const zip = zipSync({ 'rocket.ork': strToU8(original) }, { level: 0 });
    expect(new TextDecoder().decode(unzipMember(zip, '.ork', '.ork'))).toBe(original);
    const dv = new DataView(zip.buffer);
    const start = 30 + dv.getUint16(26, true) + dv.getUint16(28, true);
    zip[start + original.indexOf('2')] = '9'.charCodeAt(0);
    expect(new TextDecoder().decode(unzipSync(zip)['rocket.ork'])).toBe(changed);
    expect(() => unzipMember(zip, '.ork', '.ork')).toThrow(/does not match its own checksum/);
  });

  it('refuses a deflated member re-zipped with a stale CRC', () => {
    const old = zipSync({ 'rocket.ork': strToU8(original) });
    const zip = zipSync({ 'rocket.ork': strToU8(changed) });
    const crc = new DataView(old.buffer).getUint32(centralRecord(old, 'rocket.ork') + 16, true);
    u32(zip, centralRecord(zip, 'rocket.ork') + 16, crc);
    u32(zip, 14, crc);
    expect(new TextDecoder().decode(unzipSync(zip)['rocket.ork'])).toBe(changed);
    expect(() => unzipMember(zip, '.ork', '.ork')).toThrow(/does not match its own checksum/);
  });

  it.each([0, 6] as const)('refuses a short member at compression level %i', (level) => {
    const zip = zipSync({ 'rocket.ork': strToU8(original) }, { level });
    u32(zip, centralRecord(zip, 'rocket.ork') + 24, original.length + 100);
    expect(() => unzipMember(zip, '.ork', '.ork')).toThrow(/does not match its declared size/);
  });
});


it('S1a-2 caps empty gzip members before decoding the next payload', () => {
  const empty = gzipSync(new Uint8Array(0));
  const members = (count: number) => {
    const bytes = new Uint8Array(empty.length * count);
    for (let i = 0; i < count; i++) bytes.set(empty, empty.length * i);
    return bytes;
  };
  expect(gunzipCapped(members(1000), '.ork')).toHaveLength(0);
  for (const kind of ['.ork', '.rkt', '.CDX1']) {
    expect(() => gunzipCapped(members(1001), kind)).toThrow(/^This compressed .*more than 1,000 gzip members/);
  }
});

describe('optional inflated-byte cap', () => {
  it('refuses an oversized ZIP declaration before decoding damaged data', () => {
    const zip = zipSync({ 'rocket.ork': new Uint8Array(1025) });
    const cd = centralRecord(zip, 'rocket.ork');
    const view = new DataView(zip.buffer);
    const start = 30 + view.getUint16(26, true) + view.getUint16(28, true);
    zip.fill(0xff, start, start + view.getUint32(cd + 20, true));
    expect(() => unzipMember(zip, '.ork', '.ork', 1024)).toThrow(InflatedFileTooLargeError);
  });

  it.each([0, 6] as const)('refuses output past a false-small declaration as damaged, not too large, at level %s', level => {
    // Incompressible bytes, so the large deflated member spans several INFLATE_CHUNK pushes and the overrun lands on
    // a LATER output chunk, not the first (zero bytes compress to a single push, which hid a first-chunk-only guard).
    let seed = 1;
    const noise = (n: number) => Uint8Array.from({ length: n }, () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 24);
    for (const [data, declared, cap] of [[noise(1025), 1000, 1024], [noise(300_000), 100_000, 200_000]] as const) {
      const zip = zipSync({ 'rocket.ork': data }, { level });
      const cd = centralRecord(zip, 'rocket.ork');
      if (data.length > 64 * 1024) expect(new DataView(zip.buffer).getUint32(cd + 20, true)).toBeGreaterThan(3 * 64 * 1024);
      u32(zip, cd + 24, declared);
      let error: unknown;
      try { unzipMember(zip, '.ork', '.ork', cap); } catch (e) { error = e; }
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(InflatedFileTooLargeError);
      expect((error as Error).message).toMatch(/damaged or crafted/);
    }
  });

  it('bounds ZIP and gzip output at the supplied cap, leaving the default unchanged', () => {
    const data = new Uint8Array(1025);
    const zip = zipSync({ 'rocket.ork': data });
    const gzip = gzipSync(data);
    expect(() => unzipMember(zip, '.ork', '.ork', 1024)).toThrow(InflatedFileTooLargeError);
    expect(() => gunzipCapped(gzip, '.ork', 1024)).toThrow(InflatedFileTooLargeError);
    expect(unzipMember(zip, '.ork', '.ork', 1025).length).toBe(1025);
    expect(gunzipCapped(gzip, '.ork', 1025).length).toBe(1025);
    expect(unzipMember(zip, '.ork', '.ork').length).toBe(1025);
    expect(gunzipCapped(gzip, '.ork').length).toBe(1025);
  });
});

/**
 * APPNOTE 4.3.13 (W2L r3 review, fixed by Claude): an optional digital-signature
 * record may close the central directory. The exact-end walk must allow one
 * well-formed record; the base opened such a file.
 */
describe('central-directory digital signature', () => {
  const withSignature = (sigData: Uint8Array): Uint8Array => {
    const zip = zipSync({ 'rocket.ork': strToU8('<openrocket/>') });
    const eocd = zip.length - 22;
    const record = new Uint8Array(6 + sigData.length);
    u32(record, 0, 0x05054b50);
    u16(record, 4, sigData.length);
    record.set(sigData, 6);
    const out = new Uint8Array(zip.length + record.length);
    out.set(zip.subarray(0, eocd), 0);
    out.set(record, eocd);
    out.set(zip.subarray(eocd), eocd + record.length);
    const view = new DataView(out.buffer);
    view.setUint32(eocd + record.length + 12, view.getUint32(eocd + record.length + 12, true) + record.length, true);
    return out;
  };
  it.each([0, 5])('opens a design whose directory ends with a %d-byte signature record', n => {
    const bytes = withSignature(new Uint8Array(n).fill(7));
    expect(new TextDecoder().decode(unzipMember(bytes, '.ork', '.ork'))).toBe('<openrocket/>');
  });
  it('still refuses bytes after the signature record', () => {
    const bytes = withSignature(new Uint8Array(2));
    // Claim two more directory bytes than the record covers: the walk no longer ends exactly.
    const view = new DataView(bytes.buffer);
    const eocd = bytes.length - 22;
    const size = view.getUint32(eocd + 12, true);
    view.setUint32(eocd + 12, size - 2, true);
    view.setUint32(eocd + 16, view.getUint32(eocd + 16, true) + 2, true);
    expect(() => unzipMember(bytes, '.ork', '.ork')).toThrow();
  });
});
