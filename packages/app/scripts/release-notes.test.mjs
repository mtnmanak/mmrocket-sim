import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CHANGELOG, PRE_VERSIONING_NOTE } from '../src/changelog.ts';
import { APP_VERSION } from '../src/version.ts';
import { DELIBERATELY_UNCACHED } from './precache-coverage.mjs';
import { APP_NAVIGATION } from '../vite.config.ts';
import {
  BRAND_FONTS, escapeHtml, releaseAnchor, releaseNotesPlugin, RELEASES_FILE, renderReleaseNotes,
} from './release-notes.mjs';

/**
 * The public release-notes page (releases/index.html, 2026-10-02): one page,
 * rendered from CHANGELOG, every release anchored so a TRF post can link to
 * its own. These pin what the page must carry and that the service worker
 * leaves it alone.
 */

const page = renderReleaseNotes(CHANGELOG, PRE_VERSIONING_NOTE);
const HERE = dirname(fileURLToPath(import.meta.url));
const fontsCss = readFileSync(join(HERE, '..', 'public', 'brand', 'fonts.css'), 'utf8');
const tokensCss = readFileSync(join(HERE, '..', 'public', 'brand', 'tokens.css'), 'utf8');

describe('the release-notes page', () => {
  it('opens on the release this build is, and names it as the latest', () => {
    expect(CHANGELOG[0].version).toBe(APP_VERSION);
    expect(page).toContain(`The latest is <a href="#v${APP_VERSION}">v${APP_VERSION}</a>`);
  });

  it('carries every release once, newest first, each with its own anchor and contents link', () => {
    let last = -1;
    for (const e of CHANGELOG) {
      const id = releaseAnchor(e.version);
      const at = page.indexOf(`<section class="release" id="${id}">`);
      expect(at, `v${e.version}`).toBeGreaterThan(last);
      expect(page.split(`id="${id}"`).length - 1, `v${e.version} anchored once`).toBe(1);
      expect(page, `v${e.version} in the contents`).toContain(`<li><a href="#${id}">v${e.version}</a>`);
      last = at;
    }
  });

  it('carries every item and title word for word (escaped), and the note from before versioning', () => {
    for (const e of CHANGELOG) {
      expect(page).toContain(`<p class="title">${escapeHtml(e.title)}</p>`);
      for (const item of e.items) expect(page).toContain(`<li>${escapeHtml(item)}</li>`);
    }
    expect(page).toContain(escapeHtml(PRE_VERSIONING_NOTE));
  });

  it('lets no changelog text become markup', () => {
    const html = renderReleaseNotes([{
      version: '9.999', date: '2099-01-01', title: 'A <b>title</b> & "quotes"',
      items: ['<script>alert(1)</script> and <img src=x onerror=alert(1)>'],
    }], 'pre <i>note</i>');
    expect(html).not.toMatch(/<script|<img|<b>|<i>/);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('A &lt;b&gt;title&lt;/b&gt; &amp; &quot;quotes&quot;');
  });

  it('refuses an empty changelog and a version that appears twice', () => {
    expect(() => renderReleaseNotes([], '')).toThrow(/empty/);
    const e = { version: '1.0', date: '2024-02-29', title: 't', items: [] };
    expect(() => renderReleaseNotes([e, e], '')).toThrow(/twice/);
  });

  it.each(['', 'v0.197', '0.197#x', '0.197 x', '0.197"', '.197', '0.', '0..197', '-1.0', '1e3', '1\n'])('rejects invalid version %j', (version) => {
    expect(() => renderReleaseNotes([{ version, items: [] }], '')).toThrow(/invalid version/);
  });

  it.each(['0', '0.1000', '0.197.1', '1.0'])('accepts numeric version segments %s', (version) => {
    expect(renderReleaseNotes([{ version, date: '2024-02-29', items: [] }], '')).toContain(`id="v${version}"`);
  });

  it.each(['2026-02-31', '2025-02-29', '2026-00-01', '2026-1-01'])('Dec21:S10b-17 rejects %s', date => {
    expect(() => renderReleaseNotes([{ version: '1.0', date, items: [] }], '')).toThrow(/invalid release date/);
  });

  it('Dec21:S10b-17 refuses a valid date that disagrees with version.json at build time', () => {
    const entry = { ...CHANGELOG[0], date: '2000-01-01' };
    const plugin = releaseNotesPlugin([entry], PRE_VERSIONING_NOTE);
    expect(() => plugin.generateBundle.call({ emitFile() {} })).toThrow(/version.json.*released/);
  });

  it('S10b-b14 refuses a stale latest entry on the same release date', () => {
    const emitted = [];
    const plugin = releaseNotesPlugin([{ ...CHANGELOG[0], version: '0.1' }], PRE_VERSIONING_NOTE);
    expect(() => plugin.generateBundle.call({ emitFile: entry => emitted.push(entry) })).toThrow(/version 0\.1 disagrees with version.json/);
    expect(emitted).toEqual([]);
  });

  it('is plain HTML with no script, and links back to the app and its source', () => {
    expect(page.startsWith('<!doctype html>')).toBe(true);
    expect(page).not.toMatch(/<script/i);
    expect(page).toContain('<a href="../">Open the app</a>');
    expect(page).toContain('https://github.com/mtnmanak/mmrocket-sim');
  });
});

/** WCAG 2 contrast ratio of two #rrggbb colours. */
function contrast(a, b) {
  const lum = (hex) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The custom properties one `:root{...}` block of the page's style sets. */
function palette(block) {
  return Object.fromEntries([...block.matchAll(/--([a-z-]+):(#[0-9a-f]{6})/g)].map((m) => [m[1], m[2]]));
}

describe('the page wears the brand (mmr-brand 1.0.2, rollout D9)', () => {
  const style = page.slice(page.indexOf('<style>'), page.indexOf('</style>'));
  const light = palette(style.slice(0, style.indexOf('@media (prefers-color-scheme:dark)')));
  const dark = palette(style.slice(style.indexOf('@media (prefers-color-scheme:dark)')));

  it('uses the brand primitives in both themes, links blue/sky (D1)', () => {
    // Re-pinned 2026-10-26 from the old warm palette (#fbfaf7 / #101623, links #b8511d / #f08a4b).
    expect(light).toMatchObject({
      bg: '#f6faff', panel: '#ffffff', text: '#03254f', muted: '#45637b', border: '#b3cadc', link: '#006aab', focus: '#006aab',
    });
    expect(dark).toMatchObject({
      bg: '#03254f', panel: '#123859', text: '#f6faff', muted: '#a9c3d9', border: '#557793', link: '#6bc6f3', focus: '#6bc6f3',
    });
    expect(page).toContain('<meta name="theme-color" content="#03254F">');
  });

  it('every text colour clears 4.5:1 on both the page ground and the card, in both themes', () => {
    for (const [name, p] of [['light', light], ['dark', dark]]) {
      for (const fg of ['text', 'muted', 'link']) {
        for (const bg of ['bg', 'panel']) expect(contrast(p[fg], p[bg]), `${name} ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
      // The summary and every contents link sit on the card, so the ring is checked there too.
      for (const bg of ['bg', 'panel']) expect(contrast(p.focus, p[bg]), `${name} focus ring on ${bg}`).toBeGreaterThanOrEqual(3);
    }
  });

  it('loads the vendored brand fonts from where the app ships them, and sets the brand type', () => {
    expect(page).toContain(`<link rel="stylesheet" href="${BRAND_FONTS}">`);
    // The page is served at /releases/; the app's public/brand/ is served at /brand/.
    expect(new URL(BRAND_FONTS, 'https://mmrsim.mountainmanrockets.com/releases/').pathname).toBe('/brand/fonts.css');
    expect(existsSync(join(HERE, '..', 'public', 'brand', 'fonts.css'))).toBe(true);
    expect(style).toMatch(/--font:"Archivo"/);
    expect(style).toMatch(/--font-data:"IBM Plex Mono"/);
    expect(style).toContain('h1,h2{font-family:var(--font);font-weight:800');
    // The heading's version link is Plex Mono, which fonts.css ships at 400/500/600 only;
    // without this it inherits 800 and the browser synthesises a faux bold.
    expect(style).toContain('section.release h2>a{font-weight:600}');
    const monoWeights = [...fontsCss.matchAll(/font-family:\s*"IBM Plex Mono";[^}]*?font-weight:\s*(\d+)/g)].map((m) => Number(m[1]));
    expect(monoWeights, 'the Plex Mono face the link asks for is shipped').toContain(600);
    expect(style).toContain('font-variant-numeric:tabular-nums');
    expect(style).toContain('max-width:calc(70ch + 32px)');
    expect(style).toContain('outline:3px solid var(--focus)');
  });

  it('copies its colours from the vendored brand tokens, so a brand bump cannot leave it behind', () => {
    // The page stays self-contained (literal hex), so pin each literal to the
    // primitive in public/brand/tokens.css it stands for.
    const prim = Object.fromEntries(
      [...tokensCss.matchAll(/--mmr-c-([a-z-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1], m[2].toLowerCase()]),
    );
    const lightMap = { bg: 'paper', panel: 'white', text: 'navy', muted: 'slate', border: 'line', link: 'link', focus: 'link' };
    const darkMap = { bg: 'navy', panel: 'navy-raised', text: 'paper', muted: 'slate-light', border: 'line-dark', link: 'sky', focus: 'sky' };
    for (const [name, p, map] of [['light', light, lightMap], ['dark', dark, darkMap]]) {
      for (const [v, c] of Object.entries(map)) {
        expect(prim[c], `--mmr-c-${c} in tokens.css`).toMatch(/^#[0-9a-f]{6}$/);
        expect(p[v], `${name} --${v} = --mmr-c-${c}`).toBe(prim[c]);
      }
    }
  });

  it('has no shadows, gradients or left-border stripes', () => {
    expect(style).not.toMatch(/shadow|gradient|border-left/i);
  });
});

describe('the build writes the page (the real plugin)', () => {
  it('runs on build only, and emits releases/index.html with the rendered page', () => {
    const plugin = releaseNotesPlugin(CHANGELOG, PRE_VERSIONING_NOTE);
    // Codex review, 2026-10-02: a plugin switched to 'serve' passed every
    // assertion about the renderer while production builds wrote no page.
    expect(plugin.apply).toBe('build');
    const emitted = [];
    plugin.generateBundle.call({ emitFile: (f) => emitted.push(f) });
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({ type: 'asset', fileName: 'releases/index.html' });
    expect(RELEASES_FILE).toBe('releases/index.html');
    expect(emitted[0].source).toBe(page);
  });
});

describe('the service worker leaves the page alone (it is not offline, on purpose)', () => {
  const config = readFileSync(join(HERE, '..', 'vite.config.ts'), 'utf8');

  it('the build registers the plugin, and the precache skips the page', () => {
    expect(config).toMatch(/releaseNotesPlugin\(CHANGELOG, PRE_VERSIONING_NOTE\)/);
    expect(config).toMatch(/globIgnores: \['releases\/\*\*',/);
    expect(DELIBERATELY_UNCACHED.some((re) => re.test(RELEASES_FILE))).toBe(true);
  });

  it('the navigation fallback does not answer the page address with the app, slash, query or not', () => {
    expect(config).toContain('navigateFallbackAllowlist: [APP_NAVIGATION]');
    // Workbox tests the allowlist against path + query.
    for (const url of ['/releases', '/releases/', '/releases/index.html', '/releases?utm_source=forum',
      '/releases/?utm_source=forum', '/releases/#v0.151'.split('#')[0]]) {
      expect(APP_NAVIGATION.test(url), url).toBe(false);
    }
    for (const url of ['/', '/index.html', '/?d=1']) expect(APP_NAVIGATION.test(url), url).toBe(true);
  });
});


describe('summary leads and full notes', () => {
  it('renders escaped summary before the full items, without dropping either', () => {
    const html = renderReleaseNotes([{
      version: '0.197', date: '2026-11-03', title: 'Release',
      summary: ['<img src=x> & "short"', 'Second summary line', 'Third summary line'], items: ['Detailed item'],
    }], '');
    const summary = '<li>&lt;img src=x&gt; &amp; &quot;short&quot;</li>';
    expect(html).toContain('<p class="lead-h">In short</p><ul class="summary">');
    expect(html).toContain(summary);
    const summaryList = html.match(/<ul class="summary">([\s\S]*?)<\/ul>/)?.[1];
    expect(summaryList?.match(/<li>.*?<\/li>/g)).toEqual([
      summary, '<li>Second summary line</li>', '<li>Third summary line</li>',
    ]);
    expect(html).not.toContain('<img');
    expect(html.indexOf(summary)).toBeLessThan(html.indexOf('<p class="lead-h">Full notes</p>'));
    expect(html.indexOf('<p class="lead-h">Full notes</p>')).toBeLessThan(html.indexOf('<li>Detailed item</li>'));
  });

  it.each([null, 'text', {}, [], [''], ['   '], [7], ['ok', null]])('rejects invalid summary %j', (summary) => {
    expect(() => renderReleaseNotes([{ version: '0.197', date: '2024-02-29', items: [], summary }], '')).toThrow(/summary/);
  });

  it('keeps old releases without summaries and describes the two views accurately', () => {
    const html = renderReleaseNotes([{ version: '0.196', title: 'Old', date: '2024-02-29', items: ['Old item'] }], '');
    expect(html).toContain('<li>Old item</li>');
    expect(html).not.toContain('In short');
    expect(html).not.toContain('Full notes</p>');
    expect(html).toContain('version badge shows a short summary of the newest release; these are the full notes.');
    expect(html).not.toContain('The same notes are in the app');
  });
});
