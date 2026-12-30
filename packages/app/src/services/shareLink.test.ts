import { deflateSync, strToU8 } from 'fflate';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeShareFragment, encodeShareFragment, hasSharePayload, MAX_FRAGMENT_CHARS, MAX_INFLATED_BYTES, SHARE_TOO_LARGE_ERROR_NAME, shareLinkOpenFailure } from './shareLink.js';

it('r3 identifies unavailable parts code instead of blaming a share link', () => {
  const note = shareLinkOpenFailure(new TypeError('Failed to fetch dynamically imported module'));
  expect(note).toContain('Save this tab’s design as an .ork file');
  expect(note).toContain('reload the page');
  expect(note).not.toContain('damaged');
});
import { refuseTooManyInstances } from '../tree/sanitize.js';
import { exportOrk } from './orkFile.js';

it('S4a-1 reports an instance refusal as a limit, keeping the readable reason', () => {
  let error: unknown;
  try { refuseTooManyInstances([{ type: 'podset', instanceCount: 32, children: [
    { type: 'podset', instanceCount: 32, children: [{ type: 'podset', instanceCount: 32 }] },
  ] }]); } catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(Error);
  expect(shareLinkOpenFailure(error)).toMatch(/10,000/);
  expect(shareLinkOpenFailure(error)).not.toContain('damaged');
});

// These tests run in vitest's node environment: Node ≥ 21.2 ships the same
// CompressionStream / DecompressionStream / Blob / Response / atob globals
// the browser code path uses, so nothing is mocked — if an environment ever
// lacks them, polyfill HERE (test-only), never in the service.
const missing = ['CompressionStream', 'DecompressionStream', 'Blob', 'Response', 'atob']
  .filter((g) => !(g in globalThis));
if (missing.length) {
  throw new Error(`share-link tests need globals this runtime lacks: ${missing.join(', ')}`);
}

/** A small but realistic .ork-shaped payload (repetitive, like real XML). */
const XML = `<?xml version='1.0' encoding='utf-8'?>
<openrocket version="1.8"><rocket><name>Alpha “Ⅲ” — 3°</name>
<subcomponents>${'<bodytube><length>0.3</length><radius>0.0125</radius></bodytube>'.repeat(20)}
</subcomponents></rocket></openrocket>`;

describe('share-link codec', () => {
  it('keeps the v0.100 link XML identical with any suffix, including hostile input', async () => {
    const old = readFileSync(new URL('./__fixtures__/share-link-v0.100.txt', import.meta.url), 'utf8').trim();
    const xml = await decodeShareFragment(old);
    expect(xml).toContain('Reference Rocket');
    for (const suffix of ['&motor=5f4294d2000231000000001d&delay=5', '&motor=ABC', '&motor=<script>',
      '&motor=', '&motor=abc#', '&motor=abc%26', '&x='.repeat(3414), '&motor=bad&motor=bad']) {
      expect(await decodeShareFragment(old + suffix)).toBe(xml);
      expect(await decodeShareFragment(old.slice(1) + suffix)).toBe(xml);
    }
  });
  it('shares the kernel default hollow wall after a filled body tube is made hollow', async () => {
    const tree = { components: [{ type: 'stage' as const, children: [
      { type: 'bodytube' as const, length: 0.2, outerRadius: 0.0125, filled: false },
    ] }] };
    const shared = await decodeShareFragment(await encodeShareFragment(exportOrk({ name: 'Hollowed tube', tree })));
    expect(shared).toContain('<thickness>0.0003</thickness>');
  });
  it('round-trips XML exactly, non-ASCII included', async () => {
    const frag = await encodeShareFragment(XML);
    expect(await decodeShareFragment(frag)).toBe(XML);
  });

  it('Dec21:S1a-7 refuses malformed UTF-8 that survived decompression', async () => {
    const bytes = Buffer.from(XML.replace('Alpha', 'Caf!'));
    bytes[bytes.indexOf('Caf!') + 3] = 0xc3;
    const fragment = '#d=1.' + Buffer.from(deflateSync(bytes)).toString('base64url');
    await expect(decodeShareFragment(fragment)).rejects.toThrow();
  });

  it('produces a #d=1.<base64url> fragment that is URL-safe end to end', async () => {
    const frag = await encodeShareFragment(XML);
    expect(frag.startsWith('#d=1.')).toBe(true);
    // Everything after the version dot stays inside the base64url alphabet —
    // no '+', '/', '=', '&' or '#' to be mangled by URL parsers or chat apps.
    expect(frag.slice('#d=1.'.length)).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(hasSharePayload(frag)).toBe(true);
    expect(hasSharePayload('#other')).toBe(false);
  });

  it('actually compresses (repetitive XML shrinks well below plain base64)', async () => {
    const frag = await encodeShareFragment(XML);
    const uncompressed = btoa(unescape(encodeURIComponent(XML)));
    expect(frag.length).toBeLessThan(uncompressed.length / 2);
  });

  it('accepts the fragment with or without the leading #', async () => {
    const frag = await encodeShareFragment(XML);
    expect(await decodeShareFragment(frag.slice(1))).toBe(XML);
  });

  it('rejects a payload from a future format version with a clear message', async () => {
    await expect(decodeShareFragment('#d=9.AAAA')).rejects.toThrow(/newer version/);
  });

  it('rejects malformed payloads instead of returning garbage', async () => {
    await expect(decodeShareFragment('#d=')).rejects.toThrow();
    await expect(decodeShareFragment('#loaded=true')).rejects.toThrow();
    // Characters outside the base64url alphabet.
    await expect(decodeShareFragment('#d=1.!!not-base64!!')).rejects.toThrow();
    // Valid base64 of bytes that are not a deflate stream.
    await expect(decodeShareFragment('#d=1.AAAAAAAA')).rejects.toThrow();
  });

  it('names a damaged stream plainly, and keeps the browser\'s own error as its cause', async () => {
    // The rethrow replaces Chromium's misleading "Failed to fetch" for the
    // user, but the original is what a bug report needs (audit 2026-09-22).
    const err = await decodeShareFragment('#d=1.AAAAAAAA').then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('the compressed data is corrupt or cut short');
    expect((err as Error).cause).toBeDefined();
  });

  it('rejects a truncated link (the chat-app failure mode)', async () => {
    const frag = await encodeShareFragment(XML);
    await expect(decodeShareFragment(frag.slice(0, Math.floor(frag.length / 2))))
      .rejects.toThrow();
  });

  it('aborts a decompression bomb at the inflated-size cap instead of materializing it', async () => {
    // A REAL crafted bomb: 32 MB of one repeated byte deflates to ~32 KB —
    // the same ~1000:1 ratio as the measured 49 KB → 12 MB attack fragment.
    const bomb = '#d=1.' + Buffer.from(deflateSync(strToU8('A'.repeat(32 * 1024 * 1024)))).toString('base64url');
    expect(bomb.length).toBeLessThan(64 * 1024); // it IS a plausible-size link
    const error = await decodeShareFragment(bomb).then(() => null, (e: unknown) => e);
    expect(error).toMatchObject({ name: SHARE_TOO_LARGE_ERROR_NAME, message: expect.stringContaining('expands past 4 MB') });
    expect(shareLinkOpenFailure(error)).toBe("Couldn't open the design because this link expands past the 4 MiB limit. Ask for the .ork file.");
    // Not a time budget: the refusal is what is tested. Building a 32 MB input
    // and deflating it took 5.3 s on a loaded desktop (232 ms idle), past
    // vitest's 5 s default — room for a slow runner, not a stopwatch.
  }, 30_000);

  it('still round-trips a normal design under the bomb cap', async () => {
    // A realistic large design (~340 KB of XML) stays well inside the cap.
    const big = `<openrocket><rocket><name>Big</name><subcomponents>${
      '<bodytube><length>0.3</length><radius>0.0125</radius></bodytube>'.repeat(5000)
    }</subcomponents></rocket></openrocket>`;
    expect(await decodeShareFragment(await encodeShareFragment(big))).toBe(big);
  });

  it('S1d-b9 names the limit for an oversized fragment and asks for the design file', async () => {
    const fragment = `#d=1.${'a'.repeat(MAX_FRAGMENT_CHARS)}`;
    const error = await decodeShareFragment(fragment).then(() => null, (e: unknown) => e);
    expect(shareLinkOpenFailure(error)).toMatch(/exceeds the .*character limit\. Ask for the \.ork file\./);
  });
});

describe('a browser that cannot create a share link', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it.each(['missing', 'unsupported format'])('offers a file instead when compression is %s', async kind => {
    vi.stubGlobal('CompressionStream', kind === 'missing' ? undefined : class {
      constructor() { throw new TypeError('Unsupported format'); }
    });
    await expect(encodeShareFragment(XML)).rejects.toMatchObject({
      name: 'ShareLinkUnsupportedError',
      message: expect.stringMatching(/this browser can't create share links.*Chrome or Edge 103.*Firefox 113.*Safari 16\.4.*send the \.ork file/i),
    });
  });
});

describe('a browser that cannot unpack a share link (audit 2026-09-22)', () => {
  // An older iPad (Safari before 16.4) has no DecompressionStream at all, and
  // a Chromium before 103 has one without 'deflate-raw'. Every link then
  // failed inside the inflater and was reported as "damaged or cut short —
  // ask for the link again", sending the user back for a link that fails the
  // same way.
  const REAL = globalThis.DecompressionStream;
  afterEach(() => { vi.unstubAllGlobals(); });

  it('says which browser is needed when DecompressionStream is missing', async () => {
    const frag = await encodeShareFragment(XML);
    vi.stubGlobal('DecompressionStream', undefined);
    const err = await decodeShareFragment(frag).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    const note = shareLinkOpenFailure(err);
    expect(note).toMatch(/this browser/i);
    expect(note).toMatch(/Safari 16\.4/);
    expect(note).not.toMatch(/damaged|ask for the link again/i);
  });

  it('and when it has one without deflate-raw', async () => {
    const frag = await encodeShareFragment(XML);
    vi.stubGlobal('DecompressionStream', class {
      constructor(format: string) {
        if (format !== 'gzip' && format !== 'deflate') {
          throw new TypeError(`Failed to construct 'DecompressionStream': Unsupported format '${format}'`);
        }
        return new REAL(format as CompressionFormat);
      }
    });
    const note = shareLinkOpenFailure(await decodeShareFragment(frag).then(() => null, (e: unknown) => e));
    expect(note).toMatch(/this browser/i);
    expect(note).not.toMatch(/damaged/i);
  });

  it('a genuinely damaged link is still called damaged', async () => {
    const frag = await encodeShareFragment(XML);
    const err = await decodeShareFragment(frag.slice(0, Math.floor(frag.length / 2))).then(() => null, (e: unknown) => e);
    expect(shareLinkOpenFailure(err)).toMatch(/damaged or cut short/);
  });
});


describe('share-link encoder size limits', () => {
  it('refuses XML over the inflated cap even when it compresses well', async () => {
    await expect(encodeShareFragment('A'.repeat(MAX_INFLATED_BYTES + 1)))
      .rejects.toThrow(/too large for a share link.*send the \.ork/);
  });

  it('counts UTF-8 bytes rather than characters', async () => {
    await expect(encodeShareFragment('é'.repeat(MAX_INFLATED_BYTES / 2 + 1)))
      .rejects.toThrow(/too large for a share link/);
  });

  it('round-trips XML exactly at the inflated cap', async () => {
    const xml = 'é'.repeat(MAX_INFLATED_BYTES / 2);
    expect(await decodeShareFragment(await encodeShareFragment(xml))).toBe(xml);
  });

  it('refuses a fragment over the character cap for XML below the byte cap', async () => {
    // Deterministic noise: printable XML text, too varied to compress into a link.
    let seed = 123456789;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    const xml = Array.from({ length: 1200000 }, () => {
      seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
      return alphabet[(seed >>> 0) % alphabet.length];
    }).join('');
    expect(strToU8(xml).length).toBeLessThan(MAX_INFLATED_BYTES);
    expect(5 + Buffer.from(deflateSync(strToU8(xml))).toString('base64url').length).toBeGreaterThan(MAX_FRAGMENT_CHARS);
    await expect(encodeShareFragment(xml)).rejects.toThrow(/too large for a share link/);
  });
});
