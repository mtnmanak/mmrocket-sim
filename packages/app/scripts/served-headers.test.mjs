import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NETWORK_HOSTS } from '../src/services/net.ts';
import { CHANGELOG, PRE_VERSIONING_NOTE } from '../src/changelog.ts';
import { renderReleaseNotes } from './release-notes.mjs';
import {
  checkDistHtml, checkServedHeaders, cspDirectives, inlineScriptHashes, parseHeaders, scriptElements,
} from './served-headers.mjs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const html = read('../index.html');
const headersText = read('../public/_headers');
const blocks = parseHeaders(headersText);
const headers = new Map(blocks['/*']);
const csp = cspDirectives(headers.get('Content-Security-Policy'));

it('Dec21:S5b-g8 rejects a comma-joined policy even when connect-src stays the same', () => {
  const value = headers.get('Content-Security-Policy');
  const combined = headersText.replace(value, `${value}; script-src-attr 'none', default-src 'none'`);
  expect(checkServedHeaders(readFileSync(new URL('../index.html', import.meta.url), 'utf8'), combined))
    .toEqual(expect.arrayContaining([expect.stringContaining('Expected one Content-Security-Policy'),
      expect.stringContaining("Expected 'self' in default-src")]));
});

it('Dec21:S5b-g8 rejects a second policy on a separate path', () => {
  const withSecondPath = `${headersText.trimEnd()}\n/index.html\n  Content-Security-Policy: default-src 'none'\n`;
  expect(checkServedHeaders(html, withSecondPath))
    .toEqual(expect.arrayContaining([expect.stringContaining('Expected one Content-Security-Policy'),
      expect.stringContaining("Expected 'self' in default-src")]));
});

describe('row 122: served headers match the app and its deployed scripts', () => {
  it('has one path rule, exactly four headers, and respects the Pages line limit', () => {
    expect(Object.keys(blocks)).toEqual(['/*']);
    expect(blocks['/*'].map(([name]) => name).sort()).toEqual([
      'Content-Security-Policy', 'Permissions-Policy', 'Referrer-Policy', 'X-Content-Type-Options',
    ]);
    expect(headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(headers.get('Permissions-Policy')).toBe('camera=(), microphone=(), geolocation=(self)');
    expect(checkServedHeaders(html, headersText)).toEqual([]);
  });

  it('allows framing only by the same origin', () => {
    expect(csp.get('frame-ancestors')).toEqual(["'self'"]);
  });

  it('pins exactly the inline script hashes and allows only self and the beacon script origin', () => {
    const hashes = inlineScriptHashes(html);
    expect(hashes).toHaveLength(4); // S6-4 adds the ES5 browser-requirements gate.
    expect(new Set(csp.get('script-src'))).toEqual(new Set([
      "'self'", 'https://static.cloudflareinsights.com', ...hashes.map((hash) => `'${hash}'`),
    ]));
  });

  it('keeps connect-src equal to the app origins, inline example data and analytics', () => {
    expect(new Set(csp.get('connect-src'))).toEqual(new Set([
      "'self'", 'data:', ...NETWORK_HOSTS, 'https://cloudflareinsights.com',
    ]));
  });

  it('allows both analytics hosts named in the guide network paragraph', () => {
    const paragraph = read('../user-guide.md').split('\n').find((line) => line.startsWith('**What needs the network'));
    expect(paragraph).toBeTruthy();
    const hosts = [...paragraph.matchAll(/\b(?:static\.)?cloudflareinsights\.com\b/g)].map(([host]) => host);
    expect(new Set(hosts)).toEqual(new Set(['static.cloudflareinsights.com', 'cloudflareinsights.com']));
    const scriptSources = csp.get('script-src-elem') ?? csp.get('script-src') ?? csp.get('default-src');
    const connectSources = csp.get('connect-src') ?? csp.get('default-src');
    expect(scriptSources).toContain('https://static.cloudflareinsights.com');
    expect(connectSources).toContain('https://cloudflareinsights.com');
  });

  it('keeps base, objects, workers, images, fonts and inline styles compatible', () => {
    for (const name of ['default-src', 'base-uri', 'worker-src', 'font-src']) {
      expect(csp.get(name)).toEqual(["'self'"]);
    }
    expect(csp.get('object-src')).toEqual(["'none'"]);
    expect(csp.get('img-src')).toEqual(["'self'", 'data:', 'blob:']);
    expect(csp.get('style-src')).toEqual(["'self'", "'unsafe-inline'"]);
    expect([...csp.keys()].sort()).toEqual([
      'base-uri', 'connect-src', 'default-src', 'font-src', 'frame-ancestors',
      'img-src', 'object-src', 'script-src', 'style-src', 'worker-src',
    ]);
  });

  it('reports added or changed inline scripts, removed scripts, and deleted hashes', () => {
    expect(checkServedHeaders(`${html}<script>newScript()</script>`, headersText)).toEqual([
      expect.stringContaining('Missing inline script hash'),
    ]);
    const changed = html.replace("var theme = 'dark'", "var theme = 'light'");
    expect(changed).not.toBe(html);
    expect(checkServedHeaders(changed, headersText)).toEqual([
      expect.stringContaining('Missing inline script hash'), expect.stringContaining('Stale inline script hash'),
    ]);
    const withExample = html.replace('<head>', `<head><meta data-example="<script>example()</script>">`);
    const [{ start, end }] = scriptElements(withExample);
    const removed = withExample.slice(0, start) + withExample.slice(end);
    expect(checkServedHeaders(removed, headersText)).toEqual([expect.stringContaining('Stale inline script hash')]);
    const hash = inlineScriptHashes(html)[0];
    expect(checkServedHeaders(html, headersText.replace(`'${hash}'`, '')))
      .toEqual([expect.stringContaining('Missing inline script hash')]);
  });

  it('rejects oversized lines, unsafe script sources and missing or malformed policies', () => {
    const boundary = `  Boundary: ${'x'.repeat(2_000 - '  Boundary: '.length)}`;
    expect(boundary).toHaveLength(2_000);
    expect(checkServedHeaders(html, `${headersText}\n${boundary}`)).toEqual([]);
    expect(checkServedHeaders(html, `${headersText}\n#${'x'.repeat(2_000)}`))
      .toEqual([expect.stringContaining('exceeds 2,000 characters')]);
    for (const source of ["'unsafe-inline'", "'unsafe-eval'", "'strict-dynamic'", "'UNSAFE-INLINE'", "'UNSAFE-EVAL'", "'STRICT-DYNAMIC'"]) {
      expect(checkServedHeaders(html, headersText.replace("script-src 'self'", `script-src 'self' ${source}`)))
        .toEqual([expect.stringContaining(`Forbidden ${source}`)]);
    }
    expect(checkServedHeaders('', '/*\n  Referrer-Policy: no-referrer'))
      .toEqual(['Expected one Content-Security-Policy for /*']);
    expect(checkServedHeaders('', '  orphan: header')).toEqual([expect.stringContaining('Invalid header rule')]);
  });

  it('uses case-insensitive directive names and the first duplicate', () => {
    expect(checkServedHeaders(html, headersText.replace('script-src', 'Script-Src'))).toEqual([]);
    expect(cspDirectives("Script-Src 'self'; script-src 'unsafe-inline'").get('script-src')).toEqual(["'self'"]);
  });

  it('checks hashes and unsafe sources in script-src-elem and the default-src fallback', () => {
    const policy = (value) => `/*\n  Content-Security-Policy: ${value}\n`;
    const hash = inlineScriptHashes('<script>ok()</script>')[0];
    for (const directive of ['script-src-elem', 'default-src']) {
      const prefix = directive === 'script-src-elem' ? `script-src '${hash}'; ` : '';
      expect(checkServedHeaders('<script>ok()</script>', policy(`${prefix}${directive} '${hash}'`))).toEqual([]);
      expect(checkServedHeaders('<script>ok()</script>', policy(`${prefix}${directive} 'self'`)))
        .toContainEqual(expect.stringContaining(`in ${directive}`));
      expect(checkServedHeaders('', policy(`${prefix}${directive} '${hash}'`)))
        .toContainEqual(expect.stringContaining(`Stale inline script hash '${hash}' in ${directive}`));
      for (const source of ["'unsafe-inline'", "'UNSAFE-EVAL'", "'strict-dynamic'"]) {
        expect(checkServedHeaders('', policy(`${directive} ${source}`)))
          .toContain(`Forbidden ${source} in ${directive}`);
      }
    }
    expect(checkServedHeaders(html, headersText.replace("; style-src", "; script-src-elem 'unsafe-inline'; style-src")))
      .toContain("Forbidden 'unsafe-inline' in script-src-elem");
  });

  it('recognizes only real src attributes, respecting quoted values and tag delimiters', () => {
    const expected = inlineScriptHashes('<script>paint()</script>');
    expect(inlineScriptHashes('<script data-note="paint when module src fails">paint()</script>')).toEqual(expected);
    expect(inlineScriptHashes("<script data-note='> src = nope'>paint()</script>")).toEqual(expected);
    expect(inlineScriptHashes('<script data-note="src" SRC = "/app.js"></script><script src></script>')).toEqual([]);
  });

  it('consumes quoted attributes on enclosing tags before looking for scripts', () => {
    const example = `<div data-example="<script>example()</script>">Help</div>
      <p data-example='> <SCRIPT>example()</SCRIPT>'>More help</p>`;
    expect(inlineScriptHashes(example)).toEqual([]);
    expect(inlineScriptHashes(`${example}<script>paint()</script>`))
      .toEqual(inlineScriptHashes('<script>paint()</script>'));
    expect(checkServedHeaders(`${html}${example}`, headersText)).toEqual([]);
  });

  it('requires the hash of a script after a self-closing SVG title', () => {
    const body = 'paint()';
    const hash = `sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}`;
    const page = html.replace('</body>', `<svg><title/></svg><script>${body}</script></body>`);
    expect(checkServedHeaders(page, headersText)).toEqual([
      `Missing inline script hash '${hash}' in script-src`,
    ]);
  });

  it('does not pair a self-closing foreign title or style with a later closing tag', () => {
    const body = 'paint()';
    const hash = `sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}`;
    for (const markup of [
      `<svg><title/></svg><script>${body}</script><svg><title>Icon</title></svg>`,
      `<svg><style/></svg><script>${body}</script><style>.x{}</style>`,
      `<math><title/></math><script>${body}</script><svg><title>Icon</title></svg>`,
    ]) {
      expect(inlineScriptHashes(markup)).toContain(hash);
      expect(checkServedHeaders(html.replace('</body>', `${markup}</body>`), headersText))
        .toContain(`Missing inline script hash '${hash}' in script-src`);
    }
    // An HTML title outside foreign content is still raw text: markup inside it is not a script.
    expect(inlineScriptHashes('<title><script>x()</script></title>')).toEqual([]);
  });

  it('ignores HTML comments outside scripts and preserves comments in script bodies', () => {
    expect(inlineScriptHashes('<!-- <script>old()</script> -->')).toEqual([]);
    const body = '<!-- old() -->\npaint()';
    expect(inlineScriptHashes(`<script>${body}</script>`)).toEqual([
      `sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}`,
    ]);
  });

  it('does not hash JSON-LD data, but still checks executable and unknown script types', () => {
    for (const attributes of ['type="application/ld+json"', "TYPE = 'APPLICATION/LD+JSON'", 'type=application/ld+json']) {
      expect(inlineScriptHashes(`<script ${attributes}>{"name":"MMRocket Sim"}</script>`)).toEqual([]);
      expect(checkServedHeaders(`${html}<script ${attributes}>{}</script>`, headersText)).toEqual([]);
    }
    for (const type of ['', 'module', 'text/javascript', 'unknown', 'application/ld+jsonx']) {
      expect(inlineScriptHashes(`<script type="${type}">paint()</script>`)).toHaveLength(1);
    }
    // HTML uses the first duplicate attribute: a later data type cannot hide code.
    expect(inlineScriptHashes('<script type="module" type="application/ld+json">paint()</script>')).toHaveLength(1);
  });

  it('normalizes CRLF and lone CR to LF before hashing script bodies', () => {
    const expected = inlineScriptHashes('<script>first()\nsecond()\nthird()</script>');
    expect(inlineScriptHashes('<script>first()\r\nsecond()\rthird()</script>')).toEqual(expected);
  });

  it('pins a non-ASCII UTF-8 hash against both crypto and a known vector', () => {
    const body = 'café µ 🚀';
    const vector = 'sha256-XKI7Xbcvmcq2qswQIF4OeoFUzWDlte7nB1uI4t94ZXA=';
    expect(`sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}`).toBe(vector);
    expect(inlineScriptHashes(`<script>${body}</script>`)).toEqual([vector]);
  });

  const hashes = inlineScriptHashes(html).map((hash) => `'${hash}'`).join(' ');
  const withDirectives = (directives) => headersText.replace('; style-src', `; ${directives}; style-src`);

  it.each([
    ['inline style override', withDirectives("style-src-elem 'self'"), [
      'Expected inline styles to be allowed by style-src-elem',
    ], html.replace('</head>', '<style>body{margin:0}</style></head>')],
    ['Dec21:S11-4 stylesheet override', withDirectives("style-src-elem 'none'"), [
      "Expected 'self' in style-src-elem for stylesheets",
    ]],
    ['Dec21:S11-b7 sandbox override', withDirectives('sandbox'), ['Unexpected CSP directive: sandbox']],
    ['manifest-src', withDirectives("manifest-src 'none'"), [expect.stringContaining('manifest-src')]],
    ['script-src without self', headersText.replace("script-src 'self' ", 'script-src '), [
      "Expected 'self' in script-src for the app entry module",
    ]],
    ['script-src-elem without self', withDirectives(`script-src-elem https://static.cloudflareinsights.com ${hashes}`), [
      "Expected 'self' in script-src-elem for the app entry module",
    ]],
    ['script-src-elem without self and an encoded module type', withDirectives(`script-src-elem https://static.cloudflareinsights.com ${hashes}`), [
      "Expected 'self' in script-src-elem for the app entry module",
    ], html.replace('type="module"', 'type="m&#111;dule"')],
    ['script-src-elem without the beacon', withDirectives(`script-src-elem 'self' ${hashes}`), [
      'Expected https://static.cloudflareinsights.com in script-src-elem for the Cloudflare analytics beacon',
    ]],
    ['default-src', headersText.replace("default-src 'self'", "default-src 'none'"), [expect.stringContaining('default-src')]],
    ['permitted overrides', withDirectives(`manifest-src 'self'; script-src-elem 'self' https://static.cloudflareinsights.com ${hashes}`), []],
  ])('checks the source and emitted module and manifest policies with %s', (_name, policy, problems, source = html) => {
    const dist = mkdtempSync(join(tmpdir(), 'served-headers-'));
    try {
      const emitted = source.replace('/src/bootstrap.ts', './assets/bootstrap-test.js')
        .replace('</head>', '<link rel="manifest" href="./manifest.webmanifest"></head>');
      writeFileSync(join(dist, 'index.html'), emitted);
      expect([checkServedHeaders(source, policy), checkDistHtml(dist, policy)]).toEqual([problems, problems]);
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });

  it.each([
    ['plain', 'manifest'],
    ['CRLF-separated', 'manifest\r\nicon'],
    ['encoded space', 'manifest&#32;icon'],
    ['named tab', 'manifest&Tab;icon'],
  ])('checks a manifest-only page with a %s rel value', (_name, rel) => {
    const policy = "/*\n  Content-Security-Policy: default-src 'self'; manifest-src 'none'\n";
    expect(checkServedHeaders(`<link rel="${rel}" href="./manifest.webmanifest">`, policy))
      .toEqual(["Expected 'self' in manifest-src for the PWA manifest"]);
  });

  it('checks every emitted HTML page against the combined policy hash inventory', () => {
    const dist = mkdtempSync(join(tmpdir(), 'served-headers-'));
    try {
      mkdirSync(join(dist, 'releases'));
      mkdirSync(join(dist, 'other', 'nested'), { recursive: true });
      writeFileSync(join(dist, 'index.html'), html);
      writeFileSync(join(dist, 'releases', 'index.html'), '<p>No script</p>');
      expect(checkDistHtml(dist, headersText)).toEqual([]);
      const release = '<script>releaseOnly()</script>';
      const hash = inlineScriptHashes(release)[0];
      writeFileSync(join(dist, 'releases', 'index.html'), release);
      expect(checkDistHtml(dist, headersText)).toEqual([expect.stringContaining(`Missing inline script hash '${hash}'`)]);
      const approved = headersText.replace("script-src 'self'", `script-src 'self' '${hash}'`);
      expect(checkDistHtml(dist, approved)).toEqual([]);
      writeFileSync(join(dist, 'other', 'nested', 'page.html'), '<script>anotherPage()</script>');
      expect(checkDistHtml(dist, approved)).toEqual([expect.stringContaining('Missing inline script hash')]);
      // A hash can be shared across pages; an inert non-HTML asset is not a page.
      writeFileSync(join(dist, 'other', 'nested', 'page.html'), release);
      writeFileSync(join(dist, 'other', 'text.txt'), '<script>notHtml()</script>');
      expect(checkDistHtml(dist, approved)).toEqual([]);
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });

  it('hashes exact UTF-8 script text and ignores external scripts', () => {
    expect(inlineScriptHashes('<script src="/app.js"></script><script SRC ="/other.js"></script>')).toEqual([]);
    // SHA-256 of an empty UTF-8 body; whitespace is still part of a nonempty script.
    expect(inlineScriptHashes('<script></script>')).toEqual(['sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=']);
    expect(inlineScriptHashes('<script> </script>')).not.toEqual(inlineScriptHashes('<script></script>'));
    expect(cspDirectives("script-src 'self'; script-src 'unsafe-inline'").get('script-src')).toEqual(["'self'"]);
    expect(parseHeaders('# comment\n/*\n  Example: https://host/path\n')).toEqual({ '/*': [['Example', 'https://host/path']] });
  });

  it('renders the complete release notes without scripts, including hostile text', () => {
    expect(renderReleaseNotes(CHANGELOG, PRE_VERSIONING_NOTE)).not.toMatch(/<script\b/i);
    expect(renderReleaseNotes([{ version: '1.0', date: '2024-02-29', title: '<script>alert(1)</script>', items: ['<script>bad()</script>'] }], '<script>hostilePreNote()</script>'))
      .not.toMatch(/<script\b/i);
  });
});
