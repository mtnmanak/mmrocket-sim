import { gunzipCapped, inflatedSizeRefusal, InflatedFileTooLargeError, MAX_ZIP_MEMBER_BYTES, unzipMember } from './zipMember.js';

const MAX_LARGE_ORK_BYTES = 128 * 1024 * 1024;
const POINT_PATH = ['openrocket', 'simulations', 'simulation', 'flightdata', 'databranch', 'datapoint'];
const MAX_TAG_CHARS = 256 * 1024;
const SECTIONS = [['<!--', '-->'], ['<![CDATA[', ']]>'], ['<?', '?>']] as const;
const UTF8_REQUIRED = 'This app can read a design file this large only when it is UTF-8 text. Save it as UTF-8 if it uses UTF-16 or another encoding.';

/** Strip only point text while the archive stream is checked. Keep markup around
 * it, so the usual XML parser still checks the retained document's structure. */
export function stripLargeOrkPoints() {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let pending = '';
  let section: { end: string; strip: boolean } | undefined;
  let tag: { pieces: string[]; length: number; quote: number } | undefined;
  const path: string[] = [];
  let simulation = 0;
  let lastAffected = 0;
  let affected = 0;
  /** Count a simulation once, and only when text of a stored point is left out. */
  const leftOut = () => {
    if (lastAffected === simulation) return;
    lastAffected = simulation;
    affected++;
  };

  function scan(chunk: string, final = false) {
    const text = pending + chunk;
    const kept: string[] = [];
    let at = 0;
    while (at < text.length) {
      if (tag) {
        const start = at;
        let complete = false;
        while (at < text.length) {
          if (++tag.length > MAX_TAG_CHARS) {
            throw new Error(`An XML tag exceeds the ${MAX_TAG_CHARS.toLocaleString('en-US')}-character limit for files this large.`);
          }
          const ch = text.charCodeAt(at++);
          if (tag.quote) {
            if (ch === tag.quote) tag.quote = 0;
          } else if (ch === 34 || ch === 39) tag.quote = ch;
          else if (ch === 62) { complete = true; break; }
          else if (ch === 60) throw new Error('Incomplete XML tag.');
        }
        tag.pieces.push(text.slice(start, at));
        if (!complete) break;
        const token = tag.pieces.join('');
        tag = undefined;
        const name = /^<\/?([^\s<>/"']+)/.exec(token)?.[1];
        if (!name) throw new Error('Incomplete XML tag.');
        if (token.startsWith('</')) {
          if (path.pop() !== name) throw new Error('Unmatched XML tag in the oversized .ork file.');
        } else if (!token.endsWith('/>')) {
          path.push(name);
          if (path.length > 1024) throw new Error('Too many nested XML elements in the oversized .ork file.');
          if (path.length === 3 && path[0] === 'openrocket' && path[1] === 'simulations' && name === 'simulation') simulation++;
        }
        kept.push(token);
        continue;
      }
      if (section) {
        const endAt = text.indexOf(section.end, at);
        if (endAt < 0) {
          const end = Math.max(at, text.length - section.end.length + 1);
          if (!section.strip) kept.push(text.slice(at, end));
          else if (end > at) leftOut();
          at = end;
          break;
        }
        if (!section.strip) kept.push(text.slice(at, endAt));
        else if (endAt > at) leftOut();
        kept.push(section.end);
        at = endAt + section.end.length;
        section = undefined;
        continue;
      }
      const inPoint = path.length === POINT_PATH.length && POINT_PATH.every((tag, i) => tag === path[i]);
      const markup = text.indexOf('<', at);
      const end = markup < 0 ? text.length : markup;
      if (!inPoint) kept.push(text.slice(at, end));
      else if (end > at) leftOut();
      at = end;
      if (markup < 0) break;
      const special = SECTIONS.find(([start]) => text.startsWith(start, at));
      if (special) {
        const [start, endToken] = special;
        kept.push(start);
        section = { end: endToken, strip: inPoint && start === '<![CDATA[' };
        at += start.length;
        continue;
      }
      if (text.length - at < 9 && SECTIONS.some(([start]) => start.startsWith(text.slice(at)))) break;
      if (text.startsWith('<!', at)) {
        throw new Error('This app can read a design file this large only without a DOCTYPE or other XML markup declaration.');
      }
      at++;
      tag = { pieces: ['<'], length: 1, quote: 0 };
    }
    pending = text.slice(at);
    if (final && (pending || section || tag || path.length)) {
      throw new Error('Incomplete XML in the oversized .ork file.');
    }
    const bytes = encoder.encode(kept.join(''));
    size += bytes.length;
    if (size > MAX_ZIP_MEMBER_BYTES) {
      throw inflatedSizeRefusal(size, MAX_ZIP_MEMBER_BYTES, 'The retained design XML has reached');
    }
    if (bytes.length) chunks.push(bytes);
  }

  function decode(bytes?: Uint8Array) {
    let text: string;
    try {
      text = decoder.decode(bytes, { stream: bytes !== undefined });
    } catch {
      throw new Error(UTF8_REQUIRED);
    }
    if (text.includes('\0')) {
      throw new Error(UTF8_REQUIRED);
    }
    return text;
  }

  return {
    push: (bytes: Uint8Array) => scan(decode(bytes)),
    finish() {
      scan(decode(), true);
      const bytes = new Uint8Array(size);
      let at = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, at);
        at += chunk.length;
      }
      return { bytes, affected };
    },
  };
}

/** Try the ordinary cap first so smaller designs go through byte for byte.
 * Explicit caps (including the Worker's) always refuse instead of recovering. */
export function unpackDesignXml(bytes: Uint8Array, extensions: string | readonly string[], kind: string,
  maxBytes?: number): { bytes: Uint8Array; affected?: number } {
  const zip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  const gzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (!zip && !gzip) return { bytes };
  if (bytes.length > MAX_ZIP_MEMBER_BYTES) {
    throw inflatedSizeRefusal(bytes.length, MAX_ZIP_MEMBER_BYTES, 'This compressed design file is', 'compressed');
  }
  const inflate = (cap?: number, consume?: (chunk: Uint8Array) => void) => zip
    ? unzipMember(bytes, extensions, kind, cap, consume) : gunzipCapped(bytes, kind, cap, consume);
  try {
    return { bytes: inflate(maxBytes) };
  } catch (error) {
    if (maxBytes !== undefined || !(error instanceof InflatedFileTooLargeError)) throw error;
    let strip: ReturnType<typeof stripLargeOrkPoints> | undefined = stripLargeOrkPoints();
    let refusal: unknown;
    let size = 0;
    // Verify the archive even when its XML cannot be filtered. A refusal in
    // the XML reader only describes the XML, while the archive verifies its bytes.
    inflate(MAX_LARGE_ORK_BYTES, chunk => {
      size += chunk.length;
      if (!strip) return;
      try {
        strip.push(chunk);
      } catch (error) {
        refusal = error;
        strip = undefined;
      }
    });
    let filtered: { bytes: Uint8Array; affected: number };
    try {
      if (!strip) throw refusal;
      filtered = strip.finish();
    } catch (reason) {
      if (!(reason instanceof Error) || reason instanceof InflatedFileTooLargeError) throw reason;
      const limit = inflatedSizeRefusal(size, MAX_ZIP_MEMBER_BYTES, 'This design file expands to');
      throw new InflatedFileTooLargeError(limit.maxBytes, `${limit.message} ${reason.message}`, size);
    }
    if (!filtered.affected) throw error;
    return filtered;
  }
}

export function oversizedFlightDataMessage(count: number): string {
  return `The stored flight data of ${count.toLocaleString('en-US')} ${count === 1 ? 'simulation was' : 'simulations was'} too large to read in full. The design, motors and launch settings were read. Run a new simulation to see flight plots.`;
}
