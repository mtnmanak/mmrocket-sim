/**
 * THE APP'S NETWORK SURFACE, IN ONE PLACE (weather build, 2026-09-22).
 *
 * Every outside host the app ever asks for something, and the helpers a new
 * request should be built on: a deadline that tells a timeout from a caller's
 * cancel, and a JSON read that is capped by size and reports every way a
 * request can fail as one typed error.
 *
 * `networkSurface.test.ts` holds the host list against the source and the
 * user guide's "What needs the network" paragraph, so a new outside host
 * cannot be fetched without being listed here and named there.
 *
 * No React here: the RockSim reader, the batch runner, the import planner,
 * motorMatch and the weather proposal reach this module through thrustcurve.ts
 * or openMeteo.ts, and `launchConditions.test.ts` holds them React-free (the
 * .ork and .CDX1 readers reach neither). The online/offline hook a button gates
 * on is hooks/useOnline.ts.
 */

/**
 * Every outside origin the app fetches from. The version badge's
 * `./version.json` is same-origin and is not listed. connect-src in
 * public/_headers lists exactly these, plus self, data: examples and the
 * Cloudflare beacon host; scripts/served-headers.test.mjs holds it.
 */
export const NETWORK_HOSTS: readonly string[] = [
  // thrust-curve downloads (services/thrustcurve.ts download.json).
  'https://www.thrustcurve.org',
  // The motor catalogue check and its curves file (services/catalogueClient.ts).
  'https://catalogue.mountainmanrockets.com',
  'https://www.mountainmanrockets.com',
  // The weather lookup (services/openMeteo.ts): forecasts and terrain height,
  // the ERA5 archive for dates more than 92 days back, and place search.
  'https://api.open-meteo.com',
  'https://archive-api.open-meteo.com',
  'https://geocoding-api.open-meteo.com',
];

/**
 * The things in the app that reach the network, as the user guide counts them
 * ("Five things in the app itself ever reach out", Files, Units, and Offline
 * Use). `networkSurface.test.ts` holds the guide's count word to this list's
 * length and its paragraph to naming every host above, so a new feature that
 * reaches out cannot ship without the guide saying so.
 */
export const NETWORK_FEATURES = [
  'the version badge',
  'the site navigation band',
  '↻ Check for newer motors',
  'a thrust-curve download',
  '☁ Get weather',
] as const;

/** A request's deadline, merged with the caller's own cancellation. */
export interface Deadline {
  /** undefined only where AbortController does not exist at all. */
  signal: AbortSignal | undefined;
  /** True when OUR timer fired, as opposed to the caller cancelling. */
  timedOut: () => boolean;
  /** Always call: clears the timer and unsubscribes from the caller's signal. */
  done: () => void;
}

/**
 * Combines the caller's cancellation with our own deadline.
 *
 * Hand-rolled rather than AbortSignal.any(), which is Chrome 116 / Safari 17.4
 * (2023-24) and would break an older iPad, and rather than a bare
 * AbortSignal.timeout(), whose abort is indistinguishable from the caller's
 * once the two are merged. Telling them apart is the point: a timeout has to
 * read as "the network stalled", a caller abort as "you pressed Stop".
 *
 * Moved here unchanged from thrustcurve.ts (weather build), which imports it,
 * so the thrust-curve download and the weather requests share one definition.
 */
export function deadline(caller: AbortSignal | undefined, ms: number): Deadline {
  if (typeof AbortController !== 'function') {
    return { signal: caller, timedOut: () => false, done: () => { /* nothing to undo */ } };
  }
  const ctrl = new AbortController();
  let expired = false;
  const timer = setTimeout(() => { expired = true; ctrl.abort(); }, ms);
  const relay = (): void => ctrl.abort(caller?.reason);
  if (caller?.aborted) ctrl.abort(caller.reason);
  else caller?.addEventListener('abort', relay, { once: true });
  return {
    signal: ctrl.signal,
    timedOut: () => expired,
    done: () => {
      clearTimeout(timer);
      caller?.removeEventListener('abort', relay);
    },
  };
}

/**
 * Every way a request can fail before there is an answer to read. `http` and
 * `redirected` come only from getBytesCapped, which refuses an error status
 * and a moved answer itself, where getJsonCapped hands the status back.
 */
export type NetErrorKind = 'timeout' | 'aborted' | 'network' | 'not-json' | 'too-large' | 'http' | 'redirected';

/** A failed request, by kind — the caller words the message for its reader. */
export class NetError extends Error {
  readonly kind: NetErrorKind;
  constructor(kind: NetErrorKind, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'NetError';
    this.kind = kind;
  }
}

/**
 * An answer — returned for a 4xx/5xx too, so its reason can be shown. `json`
 * is the parsed body, or `undefined` for an ERROR status whose body was not
 * JSON (a server's HTML error page): the status is then all there is to say.
 * `JSON.parse` never yields `undefined`, so the two cannot be confused.
 */
export interface JsonAnswer {
  status: number;
  json: unknown;
}

/**
 * HTTP 511 Network Authentication Required — the status a well-behaved
 * captive portal answers with (RFC 6585 §6), so its sign-in page reads as one.
 */
const CAPTIVE_PORTAL_STATUS = 511;

/**
 * The most a JSON answer may be, by default. One weather request is about
 * 7 KB and a place search about 1 KB; 256 KB is far beyond any real answer
 * and still small enough that a runaway one costs nothing.
 */
export const DEFAULT_MAX_JSON_BYTES = 256 * 1024;

/**
 * GET a URL and read its body as JSON — within a deadline, and never more than
 * `maxBytes` of it. The only fetch a new feature should need.
 *
 * - A SUCCESS answer that is not JSON is `not-json`: a captive portal at a
 *   launch site answers 200 (or 511) with its sign-in page, and "the service
 *   is broken" would be the wrong thing to tell someone standing in front of
 *   one. An ERROR status with a non-JSON body is not that — it is the
 *   service's own error page (a 502 or 503 while it is down), and telling
 *   the user to sign in to Wi-Fi would send them the wrong way — so it comes
 *   back as `{ status, json: undefined }` for the caller to report the
 *   status.
 * - The body is read CAPPED, chunk by chunk (the `shareLink.ts` inflate
 *   pattern), so a runaway answer stops being read at the cap instead of being
 *   held whole first; a stated Content-Length over it is refused unread.
 * - Reading the body is inside the deadline: a connection that answers its
 *   headers and then stalls hangs in the read, not in fetch().
 * - A non-2xx status is NOT an error here: `{ status, json }` comes back so the
 *   caller can quote the service's own reason.
 *
 * The weather requests go through here. The motor-catalogue check reads the
 * curated catalogue through getBytesCapped instead, because it hashes the
 * bytes before it parses them.
 */
export async function getJsonCapped(url: string, opts: {
  signal?: AbortSignal;
  timeoutMs: number;
  maxBytes?: number;
  fetchImpl?: typeof fetch;
  cache?: RequestCache;
  credentials?: RequestCredentials;
  referrerPolicy?: ReferrerPolicy;
}): Promise<JsonAnswer> {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_JSON_BYTES;
  // Called through a wrapper, never as a bare reference: an unbound
  // `window.fetch` throws "Illegal invocation" in some browsers.
  const doFetch = opts.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const limit = deadline(opts.signal, opts.timeoutMs);
  try {
    const res = await doFetch(url, {
      signal: limit.signal,
      ...(opts.cache !== undefined ? { cache: opts.cache } : {}),
      ...(opts.credentials !== undefined ? { credentials: opts.credentials } : {}),
      ...(opts.referrerPolicy !== undefined ? { referrerPolicy: opts.referrerPolicy } : {}),
    });
    const text = await readTextCapped(res, maxBytes);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (err) {
      const ok = res.status >= 200 && res.status < 300;
      if (!ok && res.status !== CAPTIVE_PORTAL_STATUS) return { status: res.status, json: undefined };
      throw new NetError('not-json', `The answer from ${hostOf(url)} was not JSON.`, { cause: err });
    }
    return { status: res.status, json };
  } catch (err) {
    if (err instanceof NetError) throw err;
    if (limit.timedOut()) {
      throw new NetError('timeout', `${hostOf(url)} did not answer within ${opts.timeoutMs / 1000} s.`, { cause: err });
    }
    if (opts.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw new NetError('aborted', 'The request was cancelled.', { cause: err });
    }
    throw new NetError('network', `Could not reach ${hostOf(url)}.`, { cause: err });
  } finally {
    limit.done();
  }
}

/**
 * GET a URL and return its body's BYTES — within a deadline, never more than
 * `maxBytes` of them — for a caller that must check them (a hash) before it
 * parses anything. getJsonCapped's deadline, abort and NetError handling, with
 * three differences:
 *
 * - A non-2xx status is refused here (`http`): there is no error body worth
 *   quoting, and bytes the caller would hash must be the file it asked for.
 * - The request carries no credentials and refuses a redirect (`redirect:
 *   'error'`), and an answer that says it was redirected, or that came from
 *   another origin than the one asked, is refused too (`redirected`): the
 *   caller decides which host it trusts, and a redirect would let another one
 *   answer for it.
 * - No custom request headers, so a cross-origin GET stays a simple request
 *   and needs no CORS preflight.
 */
export async function getBytesCapped(url: string, opts: {
  signal?: AbortSignal;
  timeoutMs: number;
  maxBytes: number;
  fetchImpl?: typeof fetch;
  cache?: RequestCache;
}): Promise<Uint8Array> {
  const doFetch = opts.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const limit = deadline(opts.signal, opts.timeoutMs);
  try {
    const res = await doFetch(url, {
      signal: limit.signal,
      credentials: 'omit',
      redirect: 'error',
      ...(opts.cache !== undefined ? { cache: opts.cache } : {}),
    });
    if (res.redirected || (res.url && originOf(res.url) !== originOf(url))) {
      void res.body?.cancel().catch(() => { /* already errored */ });
      throw new NetError('redirected', `The answer from ${hostOf(url)} came from somewhere else, so it was not read.`);
    }
    if (res.status < 200 || res.status >= 300) {
      void res.body?.cancel().catch(() => { /* already errored */ });
      throw new NetError('http', `${hostOf(url)} answered HTTP ${res.status}.`);
    }
    return await readBytesCapped(res, opts.maxBytes);
  } catch (err) {
    if (err instanceof NetError) throw err;
    if (limit.timedOut()) {
      throw new NetError('timeout', `${hostOf(url)} did not answer within ${opts.timeoutMs / 1000} s.`, { cause: err });
    }
    if (opts.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw new NetError('aborted', 'The request was cancelled.', { cause: err });
    }
    throw new NetError('network', `Could not reach ${hostOf(url)}.`, { cause: err });
  } finally {
    limit.done();
  }
}

/** A response body as text, refused past `maxBytes`. */
export async function readTextCapped(res: Response, maxBytes: number): Promise<string> {
  if (Number(res.headers?.get('content-length')) > maxBytes) {
    void res.body?.cancel().catch(() => { /* already errored */ });
    throw tooLarge(maxBytes);
  }
  if (!res.body) {
    const text = await res.text();
    if (text.length > maxBytes) throw tooLarge(maxBytes);
    return text;
  }
  return new TextDecoder().decode(await readBytesCapped(res, maxBytes));
}

const tooLarge = (maxBytes: number) => new NetError('too-large', `The answer ran past ${Math.round(maxBytes / 1024)} KB, so it was not read.`);

/** A response body as bytes, refused past `maxBytes` — and the download stopped the moment it is. */
async function readBytesCapped(res: Response, maxBytes: number): Promise<Uint8Array> {
  if (Number(res.headers?.get('content-length')) > maxBytes) {
    void res.body?.cancel().catch(() => { /* already errored */ });
    throw tooLarge(maxBytes);
  }
  if (!res.body) {
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > maxBytes) throw tooLarge(maxBytes);
    return bytes;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) throw tooLarge(maxBytes);
      chunks.push(value);
    }
  } finally {
    // Stop the download the moment the loop exits early; on a finished stream
    // this is a resolved no-op.
    reader.cancel().catch(() => { /* already errored — nothing to release */ });
  }
  const bytes = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    bytes.set(c, off);
    off += c.length;
  }
  return bytes;
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'the server';
  }
}
