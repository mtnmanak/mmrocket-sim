/**
 * The public release-notes page, `releases/index.html` in the built app
 * (https://mmrsim.mountainmanrockets.com/releases/), rendered from the app's
 * own CHANGELOG (src/changelog.ts) during `vite build` by the plugin in
 * vite.config.ts. Eric, 2026-10-02: the TRF posts had grown to three posts a
 * release, so the forum gets one short post and links here for the detail.
 *
 * ONE SOURCE, TWO VIEWS. Both readers use src/changelog.ts: the app's
 * What's new dialog shows the newest summary and links to earlier releases;
 * this page leads with each summary and keeps the full notes. Every release
 * has an anchor, `#v<version>` (`#v0.151`), so a forum post can link
 * straight to its own release.
 *
 * NOT OFFLINE, ON PURPOSE. The changelog is ~560 KB of text, which App.tsx
 * already keeps out of the startup chunk (scripts/lazy-chunks.mjs); precaching
 * this page would put it on every user's download. vite.config.ts leaves it
 * out of the precache (globIgnores), lists it in DELIBERATELY_UNCACHED
 * (scripts/precache-coverage.mjs), and keeps the service worker's navigation
 * fallback away from /releases/, which would otherwise answer the page's URL
 * with the app itself for anyone who has the app installed.
 *
 * Static HTML with no script: escaped text only (escapeHtml), so nothing in a
 * changelog entry can become markup.
 */

import { readFileSync } from 'node:fs';
import { releaseAnchor } from '../src/releaseLinks.mjs';
export { RELEASES_URL, releaseAnchor } from '../src/releaseLinks.mjs';

const SOURCE_URL = 'https://github.com/mtnmanak/mmrocket-sim';

/** The vendored brand fonts (public/brand/fonts.css), relative to /releases/. */
export const BRAND_FONTS = '../brand/fonts.css';

/** HTML-escape text for an element body or a double-quoted attribute. */
export function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}


/**
 * The page's palette is the mmr-brand 1.0.2 primitives (brand rollout D9, Eric,
 * 2026-10-26), written as literals because the page is self-contained static
 * HTML: light = paper ground, white cards, navy text; dark = navy ground,
 * navy-raised cards, paper text. Links are blue on light and sky on dark (D1);
 * nothing on this page is an orange word, so the orange-ink / orange-soft pair
 * is not defined. No shadows, gradients or left stripes (brand SPEC). Fonts are
 * the app's vendored brand fonts (../brand/fonts.css from /releases/): headings
 * Archivo 800, prose Archivo 400 capped near 70ch (D6), version numbers and
 * dates IBM Plex Mono with tabular figures (the heading's version link at 600:
 * fonts.css ships Plex Mono at 400/500/600 only, so it must not inherit 800). Contrast, measured: navy on paper
 * 14.50, slate 6.03, link 5.49; paper on navy 14.50, slate-light 8.32, sky 7.96;
 * on the dark card (#123859) paper 11.54, slate-light 6.62, sky 6.34.
 */
const STYLE = `
:root{color-scheme:light dark;--bg:#f6faff;--panel:#ffffff;--text:#03254f;--muted:#45637b;--border:#b3cadc;--link:#006aab;--focus:#006aab;--font:"Archivo","Helvetica Neue",Arial,sans-serif;--font-data:"IBM Plex Mono",Consolas,"Liberation Mono",monospace}
@media (prefers-color-scheme:dark){:root{--bg:#03254f;--panel:#123859;--text:#f6faff;--muted:#a9c3d9;--border:#557793;--link:#6bc6f3;--focus:#6bc6f3}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:400 16px/1.6 var(--font)}
main{max-width:calc(70ch + 32px);margin:0 auto;padding:24px 16px 64px}
a{color:var(--link)}
a:focus-visible,summary:focus-visible{outline:3px solid var(--focus);outline-offset:2px;border-radius:2px}
h1,h2{font-family:var(--font);font-weight:800;line-height:1.25}
h1{font-size:1.6rem;margin:0 0 4px}
.lead{color:var(--muted);margin:0 0 20px}
nav.toc{background:var(--panel);border:1px solid var(--border);border-radius:8px;padding:12px 16px;margin-bottom:28px}
nav.toc summary{cursor:pointer;font-weight:600}
nav.toc ol{list-style:none;margin:10px 0 0;padding:0;max-height:360px;overflow:auto}
nav.toc li{margin:2px 0;font-size:.92rem}
nav.toc li>a,section.release h2>a,.d{font-family:var(--font-data);font-variant-numeric:tabular-nums}
section.release h2>a{font-weight:600}
nav.toc .d{color:var(--muted);margin:0 6px}
section.release{border-top:1px solid var(--border);padding-top:18px;margin-top:18px}
section.release h2{font-size:1.25rem;margin:0}
section.release h2 .d{font-size:.85rem;font-weight:400;color:var(--muted);margin-left:8px}
.lead-h{font-weight:600;margin:12px 0 4px}
.summary{color:var(--text)}
.title{color:var(--muted);margin:4px 0 10px}
section.release li{margin-bottom:8px}
.pre{color:var(--muted);white-space:pre-line;border-top:1px solid var(--border);margin-top:28px;padding-top:14px;font-size:.92rem}
footer{color:var(--muted);font-size:.85rem;margin-top:32px}
`.trim();

/**
 * The whole page. `changelog` is CHANGELOG (newest first, as the dialog shows
 * it), `preNote` is PRE_VERSIONING_NOTE. A pure function of its inputs, so the
 * page a build writes is reproducible and a test can pin it.
 */
export function renderReleaseNotes(changelog, preNote) {
  if (!Array.isArray(changelog) || changelog.length === 0) {
    throw new Error('release notes: the changelog is empty, so there is no page to write');
  }
  const seen = new Set();
  for (const e of changelog) {
    if (!e || typeof e.version !== 'string' || !Array.isArray(e.items)) {
      throw new Error(`release notes: a changelog entry has no version or items (${JSON.stringify(e).slice(0, 80)})`);
    }
    if (!/^\d+(\.\d+)*$/.test(e.version) || e.version.trim() !== e.version) {
      throw new Error(`release notes: invalid version ${JSON.stringify(e.version)}; expected dot-separated integers`);
    }
    const date = new Date(`${e.date}T00:00:00Z`);
    if (typeof e.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(e.date)
      || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== e.date) {
      throw new Error(`release notes: invalid release date ${JSON.stringify(e.date)} for v${e.version}`);
    }
    if (e.summary !== undefined && (!Array.isArray(e.summary) || e.summary.length === 0
      || e.summary.some((line) => typeof line !== 'string' || line.trim().length === 0))) {
      throw new Error('release notes: summary must be a non-empty array of non-empty strings');
    }
    if (seen.has(e.version)) throw new Error(`release notes: v${e.version} appears twice, so its anchor would too`);
    seen.add(e.version);
  }
  const newest = changelog[0];
  const toc = changelog.map((e) => `<li><a href="#${escapeHtml(releaseAnchor(e.version))}">v${escapeHtml(e.version)}</a>`
    + `<span class="d">${escapeHtml(e.date)}</span>${escapeHtml(e.title)}</li>`).join('\n');
  const sections = changelog.map((e) => [
    `<section class="release" id="${escapeHtml(releaseAnchor(e.version))}">`,
    `<h2><a href="#${escapeHtml(releaseAnchor(e.version))}">v${escapeHtml(e.version)}</a><span class="d">${escapeHtml(e.date)}</span></h2>`,
    `<p class="title">${escapeHtml(e.title)}</p>`,
    ...(e.summary ? [
      '<p class="lead-h">In short</p><ul class="summary">',
      ...e.summary.map((line) => `<li>${escapeHtml(line)}</li>`),
      '</ul><p class="lead-h">Full notes</p>',
    ] : []),
    '<ul>',
    ...e.items.map((item) => `<li>${escapeHtml(item)}</li>`),
    '</ul>',
    '</section>',
  ].join('\n')).join('\n');
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<link rel="canonical" href="https://mmrsim.mountainmanrockets.com/releases/">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="theme-color" content="#03254F">',
    '<title>MMRocket Sim release notes</title>',
    `<meta name="description" content="Every release of MMRocket Sim, newest first. Latest: v${escapeHtml(newest.version)}, ${escapeHtml(newest.date)}.">`,
    // The app ships the brand at /brand/; this page is /releases/, so one level up.
    `<link rel="stylesheet" href="${BRAND_FONTS}">`,
    `<style>${STYLE}</style>`,
    '</head>',
    '<body>',
    '<main>',
    '<h1>MMRocket Sim release notes</h1>',
    `<p class="lead">Every release of the app, newest first. The latest is <a href="#${escapeHtml(releaseAnchor(newest.version))}">v${escapeHtml(newest.version)}</a> (${escapeHtml(newest.date)}). `
      + 'The app’s version badge shows a short summary of the newest release; these are the full notes. '
      + '<a href="../">Open the app</a>.</p>',
    '<nav class="toc" aria-label="Releases">',
    '<details open><summary>All releases</summary>',
    '<ol>',
    toc,
    '</ol>',
    '</details>',
    '</nav>',
    sections,
    `<p class="pre">${escapeHtml(preNote)}</p>`,
    `<footer>MMRocket Sim is free software under the GPL v3 or later, derived from OpenRocket. <a href="${SOURCE_URL}">Source code</a>.</footer>`,
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

/** The page's path inside the built app. */
export const RELEASES_FILE = 'releases/index.html';

/**
 * The Vite plugin that writes the page during `vite build` (and only then).
 * Lives here, not in vite.config.ts, so release-notes.test.mjs can run the
 * real thing: a plugin quietly switched off (`apply: 'serve'`) or writing the
 * wrong file would otherwise pass every assertion about the renderer.
 */
export function releaseNotesPlugin(changelog, preNote) {
  return {
    name: 'release-notes-page',
    apply: 'build',
    generateBundle() {
      const source = renderReleaseNotes(changelog, preNote);
      const { released, version } = JSON.parse(readFileSync(new URL('../../../version.json', import.meta.url), 'utf8'));
      if (changelog[0].date !== released) {
        throw new Error(`release notes: latest changelog date ${changelog[0].date} disagrees with version.json released (${released})`);
      }
      if (changelog[0].version !== version) {
        throw new Error(`release notes: latest changelog version ${changelog[0].version} disagrees with version.json (${version})`);
      }
      this.emitFile({ type: 'asset', fileName: RELEASES_FILE, source });
    },
  };
}
