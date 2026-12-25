/** Cloudflare Pages headers are reviewed source; check the exact deployed HTML. */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { markupTagEnd } from '../../../scripts/markup-scan.mjs';

const asciiLower = (value) => value.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
const resourceAttributeReferences = { Tab: '\t', NewLine: '\n', sol: '/', plus: '+' };

function decodeResourceAttribute(value) {
  // These are the named references that can contribute to an ASCII resource token or its separators.
  return value.replace(/&(?:#(?:[xX]([\da-fA-F]+)|(\d+));?|(Tab|NewLine|sol|plus);)/g, (_ref, hex, decimal, name) => {
    if (name) return resourceAttributeReferences[name];
    const codePoint = hex ? Number.parseInt(hex, 16) : Number.parseInt(decimal, 10);
    if (codePoint === 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return '\ufffd';
    return String.fromCodePoint(codePoint);
  });
}

/** Path rules and their ordered header pairs; comments and blank lines are ignored. */
export function parseHeaders(text) {
  const blocks = Object.create(null);
  let headers;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      headers = blocks[line.trim()] ??= [];
    } else {
      const match = line.trim().match(/^([^:]+):\s*(.*)$/);
      if (!headers || !match) throw new Error(`Invalid header rule: ${line}`);
      headers.push([match[1], match[2]]);
    }
  }
  return blocks;
}

/** Browsers use the first occurrence of a duplicate CSP directive. */
export function cspDirectives(value) {
  const directives = new Map();
  for (const part of value.split(';')) {
    const [rawName, ...sources] = part.trim().split(/\s+/);
    const name = asciiLower(rawName);
    if (name && !directives.has(name)) directives.set(name, sources);
  }
  return directives;
}

function* scanPageElements(text) {
  const tags = /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-z][^\t\n\f\r /<>]*)/gi;
  const attributes = /([^\t\n\f\r "'<>/=]+)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"|'([^']*)'|([^\t\n\f\r >]*)))?/g;
  // Depth of open <svg>/<math> elements. In foreign content `title`, `style` and `textarea` are ordinary elements,
  // and a self-closing element (`<title/>`, `<script/>`) has no body to pair with a later closing tag.
  let foreign = 0;
  for (let match; (match = tags.exec(text));) {
    if (!match[2]) continue; // Comment.
    const start = match.index;
    const attrsStart = tags.lastIndex;
    const attrsEnd = markupTagEnd(text, start);
    if (attrsEnd < 0) break;
    // Skip the entire tag so that quoted markup never starts a new element.
    tags.lastIndex = attrsEnd + 1;
    const name = asciiLower(match[2]);
    const opensForeign = name === 'svg' || name === 'math';
    if (match[1]) {
      if (opensForeign && foreign > 0) foreign--;
      continue;
    }
    const selfClosing = text[attrsEnd - 1] === '/';
    if (opensForeign && !selfClosing) foreign++;
    let body = '';
    const rawText = foreign > 0
      ? name === 'script' && !selfClosing
      : ['script', 'style', 'title', 'textarea'].includes(name);
    if (rawText) {
      const close = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, 'gi');
      close.lastIndex = tags.lastIndex;
      const endTag = close.exec(text);
      // Foreign markup can spell a raw-text name without supplying an HTML closing tag.
      if (!endTag) continue;
      const end = markupTagEnd(text, endTag.index);
      if (end < 0) continue;
      body = text.slice(tags.lastIndex, endTag.index).replace(/\r\n?/g, '\n');
      tags.lastIndex = end + 1;
    }
    if (!['script', 'link', 'style'].includes(name)) continue;
    const attrs = new Map();
    for (const [, key, doubleQuoted, singleQuoted, bare] of text.slice(attrsStart, attrsEnd).matchAll(attributes)) {
      const attribute = asciiLower(key);
      if (attrs.has(attribute)) continue;
      const value = doubleQuoted ?? singleQuoted ?? bare ?? '';
      attrs.set(attribute, attribute === 'type' || attribute === 'rel' ? decodeResourceAttribute(value) : value);
    }
    yield { name, attrs, body, start, end: tags.lastIndex };
  }
}

/** Script elements and their source offsets in the original HTML. */
export function scriptElements(html) {
  return [...scanPageElements(html)].filter(({ name }) => name === 'script');
}

function scanPageResources(html) {
  const hashes = [];
  let hasModule = false;
  let hasManifest = false;
  let hasStylesheet = false;
  let hasInlineStyle = false;
  for (const { name, attrs, body } of scanPageElements(html)) {
    if (name === 'link') {
      if (!attrs.get('href')) continue;
      const rel = asciiLower(attrs.get('rel') ?? '').split(/[\t\n\f\r ]+/);
      hasManifest ||= rel.includes('manifest');
      hasStylesheet ||= rel.includes('stylesheet');
    } else if (name === 'style') {
      hasInlineStyle = true;
    } else {
      const type = asciiLower(attrs.get('type') ?? '');
      if (attrs.has('src')) {
        if (attrs.get('src') && /^[\t\n\f\r ]*module[\t\n\f\r ]*$/.test(type)) hasModule = true;
      } else if (type !== 'application/ld+json') {
        hashes.push(`sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}`);
      }
    }
  }
  return { hashes, hasModule, hasManifest, hasStylesheet, hasInlineStyle };
}

/** Hash UTF-8 script text after the browser's HTML newline preprocessing. */
export function inlineScriptHashes(html) {
  return scanPageResources(html).hashes;
}

/** Problems that must stop a build, rather than silently allowing new scripts. */
export function checkServedHeaders(html, headersText) {
  const problems = [];
  for (const [index, line] of headersText.split(/\r?\n/).entries()) {
    if (line.length > 2_000) problems.push(`_headers line ${index + 1} exceeds 2,000 characters`);
  }
  let blocks;
  try {
    blocks = parseHeaders(headersText);
  } catch (error) {
    return [...problems, error.message];
  }
  const policiesFor = pairs => pairs.filter(([name]) => asciiLower(name) === 'content-security-policy')
    .flatMap(([, value]) => value.split(','));
  const policies = Object.values(blocks).flatMap(policiesFor);
  if (policies.length !== 1 || policiesFor(blocks['/*'] ?? []).length !== 1 || !policies[0]?.trim()) {
    problems.push('Expected one Content-Security-Policy for /*');
  }
  const pages = (Array.isArray(html) ? html : [html]).map(scanPageResources);
  const expected = new Set(pages.flatMap(({ hashes }) => hashes));
  for (const policy of policies) checkPolicy(cspDirectives(policy), pages, expected, problems);
  return problems;
}

const allowedDirectives = new Set([
  'default-src', 'base-uri', 'object-src', 'frame-ancestors', 'script-src', 'script-src-elem',
  'style-src', 'style-src-elem', 'font-src', 'img-src', 'worker-src', 'connect-src', 'manifest-src',
]);

function checkPolicy(directives, pages, expected, problems) {
  for (const name of directives.keys()) {
    if (!allowedDirectives.has(name)) problems.push(`Unexpected CSP directive: ${name}`);
  }
  const scriptPolicy = directives.has('script-src') ? 'script-src' : 'default-src';
  const scriptElementPolicy = directives.has('script-src-elem') ? 'script-src-elem' : scriptPolicy;
  const manifestPolicy = directives.has('manifest-src') ? 'manifest-src' : 'default-src';
  const stylePolicy = directives.has('style-src-elem') ? 'style-src-elem'
    : directives.has('style-src') ? 'style-src' : 'default-src';
  const names = new Set([scriptPolicy, scriptElementPolicy]);
  for (const name of names) {
    const scripts = directives.get(name) ?? [];
    const listed = new Set(scripts.filter((source) => /^'sha256-.*'$/.test(source)).map((source) => source.slice(1, -1)));
    for (const hash of expected) {
      if (!listed.has(hash)) problems.push(`Missing inline script hash '${hash}' in ${name}`);
    }
    for (const hash of listed) {
      if (!expected.has(hash)) problems.push(`Stale inline script hash '${hash}' in ${name}`);
    }
    for (const source of scripts) {
      if (["'unsafe-inline'", "'unsafe-eval'", "'strict-dynamic'"].includes(asciiLower(source))) {
        problems.push(`Forbidden ${source} in ${name}`);
      }
    }
  }
  const requireSelf = (name, resource) => {
    const sources = directives.get(name);
    if (sources && !sources.some((source) => asciiLower(source) === "'self'")) {
      problems.push(`Expected 'self' in ${name} for ${resource}`);
    }
  };
  const hasModule = pages.some((page) => page.hasModule);
  if (hasModule) {
    requireSelf(scriptElementPolicy, 'the app entry module');
    const beaconOrigin = 'https://static.cloudflareinsights.com';
    const sources = directives.get(scriptElementPolicy);
    if (sources && !sources.some((source) => asciiLower(source) === beaconOrigin)) {
      problems.push(`Expected ${beaconOrigin} in ${scriptElementPolicy} for the Cloudflare analytics beacon`);
    }
  }
  // Vite injects the same-origin manifest link into the app page at build time.
  if (hasModule || pages.some((page) => page.hasManifest)) requireSelf(manifestPolicy, 'the PWA manifest');
  if (pages.some(page => page.hasStylesheet)) requireSelf(stylePolicy, 'stylesheets');
  if (pages.some(page => page.hasInlineStyle)) {
    const sources = directives.get(stylePolicy);
    if (sources && (!sources.some(source => asciiLower(source) === "'unsafe-inline'")
      || sources.some(source => /^'(?:nonce-|sha(?:256|384|512)-)/i.test(source)))) {
      problems.push(`Expected inline styles to be allowed by ${stylePolicy}`);
    }
  }
}

/** All emitted HTML shares the /* policy, so compare its combined hash set. */
export function checkDistHtml(distDir, headersText) {
  const pages = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.html')) pages.push(readFileSync(path, 'utf8'));
    }
  };
  walk(distDir);
  if (pages.length === 0) throw new Error(`No HTML files in ${distDir}`);
  return checkServedHeaders(pages, headersText);
}
