#!/usr/bin/env node
/**
 * Vigilance check on the third-party data this app ships.
 *
 * Eric, 2026-08-31, on the openrocket-database centering-ring issue he had
 * just reported upstream: *"i have no way of knowing whether they will fix the
 * issue on their end, so maintain vigilance on anything we rely on from third
 * party sources."*
 *
 * This is that check. It is READ-ONLY and network-bound: it fetches nothing
 * into the repo and writes no file. Run it before a release, or any time the
 * preset/motor pipelines are about to be re-run:
 *
 *     node scripts/check-upstream.mjs
 *
 * WHAT IT WATCHES, and why each one can hurt us
 *
 *  1. openrocket-database `orc/*.ORC` — the component-preset source. We ship
 *     hand-keyed corrections to it, row by row and field by field, in the
 *     CORRECTIONS table of packages/app/scripts/apply-preset-corrections.mjs
 *     (count it there; a count stated here went stale at "four"). If upstream
 *     FIXES a row, our correction becomes a no-op that should be retired; if
 *     upstream MOVES a row to a third value,
 *     the correction's known-bad guard will abort the next regeneration, and
 *     it is much better to learn that here than mid-pipeline.
 *     The correction table is IMPORTED, not restated — one list, not two.
 *  2. openrocket-database HEAD — the commit our snapshot is understood
 *     against. A new commit is not a problem; not knowing about it is.
 *  3. OpenRocket 24.12 `Databases.java` — the built-in material table, which
 *     packages/app/src/data/materials.ts transcribes verbatim so .ork files
 *     exchange materials by name with the desktop. Two of its five elastic
 *     shock-cord line densities are ~10x too light UPSTREAM (19 mm flat at
 *     0.0012 kg/m is lighter than the 2 mm round above it, which is not
 *     physically possible), and this repo deliberately does NOT diverge —
 *     diverging would make our files disagree with desktop's on the same
 *     material name. So we watch: if upstream ever corrects them, materials.ts
 *     must be re-transcribed in the same sitting. Skipped with a note when the
 *     reference checkout is not on this machine.
 * 3a. OpenRocket's own releases. The app reads the newest file format it has
 *     looked at (26.11 beta 1, format 1.11) and flies the 24.12 model; the next
 *     beta, the release candidate and the final each need a look at the notes,
 *     the file format and the claims that compare with desktop OR (board rows
 *     OR2611-*, Tier 0 row 163). A new release moves this one value once: read
 *     it, then set OPENROCKET_RELEASE_SEEN.
 *  4. ThrustCurve — the motor database source. `packages/app/src/data/
 *     motors.json` is a committed snapshot and thrust curves are fetched
 *     live in-app, so an API shape change breaks the running app, not just
 *     the build. 4b watches the catalogue rows this app CORRECTS
 *     (packages/app/scripts/motor-corrections.mjs, imported, not restated),
 *     the way section 1 watches the parts catalogue's: fixed upstream, an
 *     entry is a no-op to retire; moved to a third figure, the next
 *     `npm run motors:refresh` refuses to write.
 *  5. The nozzle database against that catalogue. `packages/app/src/data/
 *     nozzles.json` is keyed to motorIds and designations that thrustcurve.org
 *     owns, and it can only be rebuilt on the machine holding
 *     `docs/RCS Schematics` — so when upstream renames or retires a motor, the
 *     drift has to be REPORTED somewhere a person reads before a release
 *     rather than failing a test nobody on CI can clear (2026-09-08, from
 *     review; nozzle-db.test.mjs reports the same thing and explains the
 *     split). Local files only — no network in this section.
 * 5a. The same database against ThrustCurve's own nozzle exits and throats
 *     (theirs since December 2026). Both sides read the same drawings, so a
 *     difference means that one of the two was corrected: find out which.
 * 5b. AeroTech's certification index links and the bytes of the PDFs behind
 *     shipped delay bands or withheld scan candidates (b10 DELAY). An index
 *     change or an in-place PDF replacement needs a fresh read, never an
 *     automatic data update. Other PDFs' in-place changes are not watched.
 *  6. Open-Meteo's terms (https://open-meteo.com/en/terms). The weather
 *     dialog's intro and the guide's "What leaves your browser" tell the user
 *     what Open-Meteo does with a request, and the only source allowed for
 *     that is Open-Meteo's own published text (review of 2026-09-23: the first
 *     build's copy claimed more than the terms said). The free tier the app
 *     uses rests on the same page's definition of non-commercial use — the
 *     owner's 2026-09-21 ruling that mountainmanrockets.com, a non-profit
 *     hobby site with no subscriptions or advertising, fits it (reaffirmed
 *     2026-11-18 after the page reworded its example list, board row 147). The sentences
 *     those rest on are quoted in OPEN_METEO_TERMS below; if any stops
 *     appearing, the copy (WeatherDialog.tsx WEATHER_DIALOG_COPY.intro,
 *     user-guide.md) or the ruling needs a fresh look before the release.
 * 6b. The SHAPE of Open-Meteo's forecast, archive, elevation and place-search
 *     answers, in the units the weather parser asserts. The parser refuses a
 *     changed shape and writes nothing, so it fails safe, but for every user
 *     at once; this reports it first (a September risk-list leftover).
 *  7. Security advisories in the lockfile and deploy.yml's exact wrangler pin.
 *     REPORT ONLY: scope and fix route are printed, never applied or counted
 *     as MOVED. An unavailable audit or gh command is a warning, not a gate.
 *
 * EXIT CODES
 *   0  everything as expected (upstream still broken where we say it is)
 *   1  something MOVED — read the report; a correction may be retirable, or
 *      a row may have drifted to a value neither we nor the table know
 *   2  the check could not run (network/parse). Not a data verdict.
 *      These codes cover sections 1–6 only; section 7 never changes them.
 *
 * A note on scope, so nobody widens this by accident: the point is to DETECT,
 * never to auto-apply. Nothing here edits presets.json — that is
 * apply-preset-corrections.mjs's job, and it runs only inside the regeneration
 * pipeline in its documented order.
 */

import { isMain } from './is-main.mjs';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAdvisories } from './upstream-advisories.mjs';
import { publishedCatalogueCheck } from './catalogue-freshness.mjs';
import { markupAttributes, markupTagEnd } from './markup-scan.mjs';
import { childElements, convertLength, convertMass, elementBlocks, numericToken, round } from '../packages/app/scripts/fetch-component-presets.mjs';

import { CORRECTIONS, UPSTREAM_WATCH } from '../packages/app/scripts/apply-preset-corrections.mjs';
import { MOTOR_CORRECTIONS } from '../packages/app/scripts/motor-corrections.mjs';
import { catalogueIdsMatch } from '../packages/app/scripts/fetch-motor-db.mjs';
import { nozzleCaseDiffers, nozzleCasingDiffers } from '../packages/app/scripts/catalogue-publish.mjs';
import { noteField } from '../packages/app/src/services/noteField.ts';
import { manufacturerAbbreviations } from '../packages/app/scripts/thrustcurve-api-shapes.mjs';
import { RETRYABLE_STATUSES, ThrustcurveChallengeError, ThrustcurveUnavailableError, thrustcurveFetch } from '../packages/app/scripts/thrustcurve-client.mjs';
import { getBytesCapped } from '../packages/app/src/services/net.ts';

const here = dirname(fileURLToPath(import.meta.url));
const RAW = 'https://raw.githubusercontent.com/openrocket/openrocket-database/master/orc';
const GH_API = 'https://api.github.com/repos/openrocket/openrocket-database';
const TC_API = 'https://www.thrustcurve.org/api/v1';
const UA = { 'User-Agent': 'mmrocket-sim-upstream-check' };

let moved = 0;
let checked = 0;
const notes = [];
const coverageNotes = [];

const say = (s = '') => console.log(s);
const flag = (s) => { moved++; console.log('  ** ' + s); };

const failedHosts = new Set();

/**
 * ONE SERVICE'S STOP SKIPS ONLY WHAT NEEDS IT (audit S2-1, 2026-10-28). Each
 * check names the services it reads in `needs` (set beside DEFAULT_CHECKS),
 * and its printed heading in `section`. A stop is thrustcurve.org's challenge
 * or unavailable latch, its 403/429 or retryable outage status, or a 429 from any other host; the run
 * then skips only the later checks that need that service. thrustcurve.org's
 * own traffic needs no loop-wide stop: the client's latch sends nothing more.
 */
const serviceOf = (hostname) => /(^|\.)(github\.com|githubusercontent\.com)$/.test(hostname) ? 'GitHub'
  : hostname === 'www.thrustcurve.org' ? 'thrustcurve.org'
    : /(^|\.)open-meteo\.com$/.test(hostname) ? 'Open-Meteo' : hostname;
function stoppedService(err) {
  if (err instanceof ThrustcurveChallengeError || err instanceof ThrustcurveUnavailableError) return 'thrustcurve.org';
  let hostname = '';
  try { hostname = new URL(err.url).hostname; } catch { /* no URL: not a stop */ }
  const service = serviceOf(hostname);
  if (err.status === 429 && hostname) return service;
  return (err.status === 403 || RETRYABLE_STATUSES.includes(err.status)) && service === 'thrustcurve.org' ? service : null;
}
/** Services that stopped this run → the section they stopped in; and the closing summary's lines. */
const stops = new Map();
const unrun = [];
const optionalSkips = [];
const stopIn = (service, section) => { if (!stops.has(service)) stops.set(service, section); };

async function request(url, read, signal, init = {}) {
  const host = new URL(url).host;
  if (failedHosts.delete(host)) await new Promise(resolve => setTimeout(resolve, 250));
  try {
    // thrustcurve.org goes through the shared paced client (its operator's rate limit, 27 Oct 2026).
    const isThrustCurve = new URL(url).hostname === 'www.thrustcurve.org';
    const send = isThrustCurve ? thrustcurveFetch : fetch;
    if (!isThrustCurve) signal ??= init.signal ?? AbortSignal.timeout(30_000);
    const res = await send(url, { ...init, headers: UA, ...(signal ? { signal } : {}) });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw Object.assign(new Error(`HTTP ${res.status} for ${url}`), { status: res.status });
    }
    return await read(res);
  } catch (err) {
    failedHosts.add(host);
    err.url = url;
    throw err;
  }
}
const text = url => request(url, res => res.text());
const json = (url, init) => request(url, res => res.json(), undefined, init);

async function pdfBytes(url) {
  return request(url, async res => {
    const chunks = [];
    let length = 0;
    for await (const chunk of res.body) {
      length += chunk.length;
      if (length > 2_000_000) throw new Error(`PDF exceeds 2 MB for ${url}`);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }, AbortSignal.timeout(30_000));
}

/**
 * Every `<element>` block in an .orc, indexed by its PartNumber. Deliberately
 * a dumb scan and not an XML parse: this file is watched, not consumed, and a
 * parser would add a dependency to a script whose whole job is to be runnable.
 */
export function rowsByPart(xml, element) {
  const out = new Map();
  for (const { body } of elementBlocks(xml, element)) {
    const fields = childElements(body);
    const field = (tag, attribute) => {
      const child = fields.find(child => child.tag === tag);
      return attribute === undefined ? child?.text : child?.attrs[attribute]?.trim();
    };
    const pn = field('PartNumber');
    if (pn === undefined) continue;
    out.set(pn, field);
  }
  return out;
}

/**
 * The raw density and effective UnitsOfMeasure for a named <Material>, or
 * null when no such material is declared. Use the Density attribute before
 * the Material attribute, matching fetch-component-presets.mjs. Parsed by
 * hand: the names carry quotes, commas and inch marks, and building a regex
 * from them is one more thing to get wrong.
 */
function materialIn(xml, name) {
  for (const { attrs, body } of elementBlocks(xml, 'Material')) {
    const fields = childElements(body);
    if (fields.find(child => child.tag === 'Name')?.text === name) {
      const density = fields.find(child => child.tag === 'Density');
      return { density: density?.text ?? null, units: density?.attrs.UnitsOfMeasure || attrs.UnitsOfMeasure || null };
    }
  }
  return null;
}

/** The raw density string; kept for density-only callers. */
export function materialDensityIn(xml, name) {
  return materialIn(xml, name)?.density ?? null;
}

const fileCache = new Map();
async function orc(file) {
  if (!fileCache.has(file)) fileCache.set(file, text(`${RAW}/${file}`));
  return fileCache.get(file);
}

export async function checkCorrections(getOrc = orc, corrections = CORRECTIONS) {
  say('1. openrocket-database rows this app corrects');
  for (const c of corrections) {
    // A material-density correction watches a <Material> block, not a part row.
    if (c.upstreamMaterial) {
      const um = c.upstreamMaterial;
      const cur = materialIn(await getOrc(um.file), um.name);
      checked++;
      if (cur === null) { flag(`${um.file}: material "${um.name}" is GONE from upstream. Our correction keys off it — re-check before the next regeneration.`); notes.push(`material gone: ${um.file} ${um.name}`); continue; }
      const watched = [['density', cur.density, um.bad]];
      if (um.units !== undefined) {
        checked++;
        watched.push(['UnitsOfMeasure', cur.units, um.units]);
      }
      for (const [field, value, expected] of watched) {
        if (value === expected) say(`  ok   ${um.file} material "${um.name}" ${field} = ${value} (still matches the correction's upstream input; our correction is still needed)`);
        else { flag(`${um.file} material "${um.name}" ${field} = ${value}, was ${expected} — upstream changed it. Re-examine ${c.key}: the correction may be retirable.`); notes.push(`upstream moved material ${um.name} ${field} in ${um.file}`); }
      }
      continue;
    }
    if (c.unwatched) {
      say(`  --   ${c.key}: not watched — ${c.unwatched}`);
      continue;
    }
    const u = c.upstream;
    if (!u) { flag(`${c.key}: correction carries no \`upstream\` descriptor — it cannot be watched. Add one.`); notes.push(`missing upstream descriptor: ${c.key}`); continue; }
    const rows = rowsByPart(await getOrc(u.file), u.element);
    const row = rows.get(u.partNo);
    if (!row) { flag(`${u.file} ${u.partNo}: row is GONE from upstream. Our correction keys off it — re-check before the next regeneration.`); notes.push(`row gone: ${u.file} ${u.partNo}`); continue; }
    for (const [tag, { bad, good }] of Object.entries(u.fields)) {
      checked++;
      const cur = row(tag);
      const unit = row(tag, 'Unit');
      // Compare the value the preset pipeline would actually generate. Unit
      // changes can repair a nose block or invalidate an unchanged ring value.
      const convert = tag === 'Mass' ? convertMass
        : ['OutsideDiameter', 'InsideDiameter', 'Length'].includes(tag) ? convertLength : undefined;
      const target = c.fields[tag.charAt(0).toLowerCase() + tag.slice(1)];
      let knownBad = cur === bad, corrected = cur === good;
      if (convert && target) {
        let si;
        try { si = round(convert(numericToken(cur ?? ''), unit, `${u.file} ${u.partNo} ${tag}`)); }
        catch { /* Unknown units cannot match either pipeline input. */ }
        knownBad = Number.isFinite(si) && si === target.bad;
        corrected = Number.isFinite(si) && si === target.good;
      }
      const units = convert ? ` Unit=${unit ?? '(absent)'}` : '';
      if (knownBad) {
        say(`  ok   ${u.file} ${u.partNo} ${tag} = ${cur}${units} (still the known-bad value; our correction is still needed)`);
      } else if (corrected) {
        flag(`${u.file} ${u.partNo} ${tag} = ${cur}${units} — UPSTREAM HAS FIXED THIS. Our correction is now a no-op and should be RETIRED from apply-preset-corrections.mjs (it will still pass: the contract accepts the corrected value). A mass correction moves to RETIRED_MASS_CORRECTIONS there, so saved designs still read its old mass as a catalogue one.`);
        notes.push(`retire correction ${c.key} ${tag}`);
      } else {
        flag(`${u.file} ${u.partNo} ${tag} = ${cur}${units} — upstream changed; expected the known-bad ${bad} or the corrected ${good}. A regeneration WILL abort here.`);
        notes.push(`investigate ${c.key} ${tag}`);
      }
    }
  }
}

export async function checkWatch(getOrc = orc, watches = UPSTREAM_WATCH) {
  say('');
  say('2. openrocket-database rows we watch but do NOT correct');
  for (const w of watches) {
    const rows = rowsByPart(await getOrc(w.file), w.element);
    for (const pn of w.partNos) {
      checked++;
      const row = rows.get(pn);
      if (!row) { flag(`${w.file} ${pn}: row is GONE from upstream.`); notes.push(`watched row gone: ${w.file} ${pn}`); continue; }
      const cur = row(w.field);
      const unit = row(w.field, 'Unit');
      const units = w.unit === undefined ? '' : ` Unit=${unit ?? '(absent)'}`;
      if (cur === w.expect && (w.unit === undefined || unit === w.unit)) say(`  ok   ${w.file} ${pn} ${w.field} = ${cur}${units} (unchanged; ${w.why})`);
      else { flag(`${w.file} ${pn} ${w.field} = ${cur}${units}, was ${w.expect}${w.unit === undefined ? '' : ` Unit=${w.unit}`} — upstream moved a row we watch. Re-read the corrected rows in the same file.`); notes.push(`upstream moved ${w.file} ${pn}`); }
    }
  }
}

export async function checkHead(getJson = json) {
  say('');
  say('3. openrocket-database HEAD');
  const commits = await getJson(`${GH_API}/commits?per_page=1`);
  if (!Array.isArray(commits) || !commits.length || !commits.every(c => c && typeof c.sha === 'string'
    && typeof c.commit?.author?.date === 'string' && typeof c.commit?.message === 'string')) {
    throw new Error('GitHub commits: invalid response shape');
  }
  const [c] = commits;
  say(`  head ${c.sha.slice(0, 10)}  ${c.commit.author.date}  ${c.commit.message.split('\n')[0]}`);
  const open = await getJson(`${GH_API}/issues?state=open&per_page=100`);
  if (!Array.isArray(open) || !open.every(i => i && Number.isFinite(i.number) && typeof i.title === 'string')) {
    throw new Error('GitHub issues: invalid response shape');
  }
  const issues = open.filter((i) => !i.pull_request);
  say(`  ${issues.length} open issue(s), ${open.length - issues.length} open PR(s)`);
  for (const i of issues.slice(0, 10)) say(`       #${i.number} ${i.title}`);
}

/** The newest OpenRocket release this repo has read, by its tag and the time GitHub gives for it. */
export const OPENROCKET_RELEASE_SEEN = { tag: 'release-26.11.beta.01', publishedAt: '2026-11-18T19:48:42Z' };

export async function checkOpenRocketReleases(getJson = json) {
  say('');
  say('3a. OpenRocket releases');
  const list = await getJson('https://api.github.com/repos/openrocket/openrocket/releases?per_page=30');
  // The list is newest first by creation, not by publication, so every entry is compared.
  if (!Array.isArray(list) || !list.length || !list.every(r => r && typeof r.tag_name === 'string'
    && (r.draft === true || (typeof r.published_at === 'string' && Number.isFinite(Date.parse(r.published_at)))))) {
    throw new Error('GitHub releases: invalid response shape');
  }
  checked++;
  const newer = list.filter(r => r.draft !== true && Date.parse(r.published_at) > Date.parse(OPENROCKET_RELEASE_SEEN.publishedAt));
  if (!newer.length) { say(`  ok   ${OPENROCKET_RELEASE_SEEN.tag} is still the newest release`); return; }
  const names = newer.map(r => `${r.tag_name} (${r.published_at.slice(0, 10)}${r.prerelease ? ', a test release' : ''})`).join(', ');
  flag(`OpenRocket has published ${names} since ${OPENROCKET_RELEASE_SEEN.tag}. Read its notes, its file format and what it changes in the calculations, then set OPENROCKET_RELEASE_SEEN.`);
  notes.push(`new OpenRocket release: ${names}`);
}

/**
 * The five LINE elastic-cord densities in OpenRocket 24.12's Databases.java,
 * as materials.ts transcribes them. Two are wrong upstream and we keep them
 * wrong ON PURPOSE — see the header. This is the tripwire for the day that
 * changes.
 */
const ELASTIC_CORD = [
  ['Elastic cord (round 2 mm, 1/16 in)', 0.0018],
  ['Elastic cord (flat 6 mm, 1/4 in)', 0.0043],
  ['Elastic cord (flat 12 mm, 1/2 in)', 0.008],
  ['Elastic cord (flat 19 mm, 3/4 in)', 0.0012],  // ~10x light upstream
  ['Elastic cord (flat 25 mm, 1 in)', 0.0016],    // ~10x light upstream
];

async function checkMaterials() {
  say('');
  say('3. OpenRocket 24.12 built-in materials (local reference checkout)');
  let src;
  try {
    const { openrocketSrcRoot } = await import('./openrocket-src.mjs');
    src = openrocketSrcRoot();
  } catch (error) {
    const reason = 'reference checkout configuration: ' + error.message;
    say(`  skip  ${reason} — not a verdict`);
    optionalSkips.push(`3. OpenRocket 24.12 built-in materials — skipped: ${reason}`);
    return;
  }
  if (!src) {
    const reason = 'no reference checkout configured on this machine (openrocketSource in ~/.machine/machine.json or OPENROCKET_SRC)';
    say(`  skip  ${reason} — not a verdict`);
    optionalSkips.push(`3. OpenRocket 24.12 built-in materials — skipped: ${reason}`);
    return;
  }
  const file = `${src}/core/src/main/java/info/openrocket/core/database/Databases.java`;
  let java;
  try {
    java = readFileSync(file, 'utf8');
  } catch {
    say(`  skip  ${file} not readable — not a verdict`);
    optionalSkips.push(`3. OpenRocket 24.12 built-in materials — skipped: ${file} not readable`);
    return;
  }
  for (const [name, expect] of ELASTIC_CORD) {
    checked++;
    // newMaterial(Material.Type.LINE, "<name>", <density>, MaterialGroup...)
    // Parsed by hand rather than by a built regex: the material names carry
    // parentheses and slashes, and escaping them into a pattern is one more
    // thing to get wrong for no gain.
    const at = java.indexOf(`"${name}"`);
    if (at < 0) {
      flag(`Databases.java: "${name}" is GONE from upstream.`);
      notes.push(`material row gone: ${name}`);
      continue;
    }
    const after = java.slice(at + name.length + 2);
    const cur = Number(after.split(",")[1]);
    if (cur === expect) say(`  ok   ${name} = ${cur} (unchanged)`);
    else {
      flag(`Databases.java "${name}" = ${cur}, was ${expect} — upstream changed a material this app transcribes verbatim. Re-transcribe packages/app/src/data/materials.ts and update its test in the same sitting.`);
      notes.push(`material density moved: ${name} ${expect} -> ${cur}`);
    }
  }
}

/**
 * How old the bundled motor catalogue may be before this check flags it.
 *
 * EIGHT DAYS, because a cron now refreshes it WEEKLY and opens a PR. The
 * question this check asks is therefore no longer "has anyone refreshed it
 * this month" but "did last week's refresh actually get merged" — and at 30
 * days it could not ask that: it printed `ok` over a 13-day-old catalogue
 * whose refresh PR had been sitting open and unnoticed (the owner, 2026-09-18:
 * "the database is 13 days old. That is too long").
 *
 * Eight and not seven so that an ordinary Monday-to-Monday week, plus the
 * hours the scheduled run waits in GitHub's queue, does not flag every time.
 */
const CATALOGUE_MAX_AGE_DAYS = 8;

/**
 * Compares the shipped catalogue's size against what thrustcurve.org says it
 * holds now. A NOTE, never a failure.
 *
 * Its blind spot is stated rather than hidden: this is a population count, so
 * it nets out simultaneous additions and withdrawals, and it cannot see a
 * motor whose FIGURES were corrected without the count changing. A match here
 * is weak evidence, a mismatch is strong.
 */
export function cataloguePopulationNote(bundled, upstream) {
  if (!Number.isFinite(upstream) || upstream <= 0) return null;
  const d = upstream - bundled;
  if (d === 0) {
    return `catalogue population matches thrustcurve.org (${bundled}) — though a count cannot see a corrected figure.`;
  }
  return d > 0
    ? `thrustcurve.org now lists ${upstream} motors, ${d} more than the bundled ${bundled}. Run \`npm run motors:refresh\`, or merge the open refresh PR.`
    : `thrustcurve.org now lists ${upstream} motors, ${-d} FEWER than the bundled ${bundled} — motors have been withdrawn since this catalogue was built.`;
}

const readPublishedCatalogueBytes = (url, options) => getBytesCapped(url, {
  ...options, timeoutMs: 30_000, fetchImpl: (input, init) => fetch(input, { ...init, headers: UA }),
});

export async function checkThrustCurve(getJson = json, getPublishedBytes = readPublishedCatalogueBytes, readData = readFileSync) {
  say('');
  say('4. ThrustCurve API and the bundled motor catalogue');
  const dataDir = join(here, '..', 'packages', 'app', 'src', 'data');
  const snapshot = JSON.parse(readData(join(dataDir, 'motors.json'), 'utf8'));
  const bundled = Array.isArray(snapshot) ? snapshot.length : (snapshot.motors?.length ?? 0);

  // AGE. motors.json was generated 2026-07-04 and not touched again until the
  // 2026-09-05 audit noticed; nothing in the repo would have said so. Now
  // something does. `npm run motors:refresh` regenerates the catalogue AND the
  // curve bundle together.
  checked++;
  const generated = snapshot.generated;
  const stamp = /^\d{4}-\d{2}-\d{2}$/.test(generated ?? '') ? Date.parse(generated) : NaN;
  const validDate = Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === generated;
  const ageDays = validDate ? Math.floor((Date.now() - stamp) / 86_400_000) : NaN;
  let publishedCheck = null;
  if (ageDays > CATALOGUE_MAX_AGE_DAYS) {
    try {
      const curves = JSON.parse(readData(join(dataDir, 'motorCurves.json'), 'utf8'));
      publishedCheck = await publishedCatalogueCheck(snapshot, curves, getPublishedBytes);
    } catch { /* Local curve failure is reported below; age alarm stays. */ }
  }
  if (!Number.isFinite(ageDays)) {
    flag('motors.json carries no readable `generated` date — cannot judge its age. Run `npm run motors:refresh`.');
    notes.push('motor catalogue date unreadable');
  } else if (ageDays < 0) {
    flag(`motors.json was generated ${generated}, after today UTC. Run \`npm run motors:refresh\` with the correct clock.`);
    notes.push('motor catalogue date is in the future');
  } else if (publishedCheck) {
    say(`  ok   motors.json checked ${publishedCheck}, unchanged; data generated ${generated}; ${bundled} motors`);
  } else if (ageDays > CATALOGUE_MAX_AGE_DAYS) {
    flag(`motors.json was generated ${generated} — ${ageDays} days ago, over the ${CATALOGUE_MAX_AGE_DAYS}-day limit. Run \`npm run motors:refresh\` before this release.`);
    notes.push(`motor catalogue ${ageDays} days old`);
  } else {
    say(`  ok   motors.json generated ${generated} (${ageDays} days ago; limit ${CATALOGUE_MAX_AGE_DAYS}); ${bundled} motors`);
  }

  // POPULATION, live. The age check above can only say when we last asked;
  // this says whether the answer would be different now. Deliberately a NOTE
  // and never a failure — it depends on a third-party endpoint being up, and a
  // release must not be blocked by someone else's outage.
  try {
    const probe = await getJson(`${TC_API}/search.json?availability=all&maxResults=1`, { advisory: true });
    const msg = cataloguePopulationNote(bundled, probe?.matches);
    if (msg) say(`  note ${msg}`);
  } catch (e) {
    // An answered advisory status is only a probe note. Only an actual client
    // latch (such as a challenge) can stop the required requests that follow.
    // A plain 403 means the site refused us: stop, as before the lane (audit S2-1); never ask it again this run.
    const service = e instanceof ThrustcurveChallengeError || e instanceof ThrustcurveUnavailableError || e?.status === 403
      ? 'thrustcurve.org' : null;
    if (service) {
      // Noted, not thrown: the curve-bundle checks below read only local files.
      stopIn(service, checkThrustCurve.section);
      const partial = `${checkThrustCurve.section} — partly run: ${service} stopped answering (${e.message})`;
      say(`  note ${partial}`);
      coverageNotes.push(partial);
    } else {
      const partial = `${checkThrustCurve.section} — partly run: catalogue population probe failed (${e.message})`;
      say(`  note ${partial}`);
      coverageNotes.push(partial);
    }
    say(`  note could not reach thrustcurve.org to compare catalogue size (${e.message}) — the age check above still stands.`);
  }

  // The curve bundle is keyed by motorId FROM motors.json, so it must have been
  // built from this exact catalogue — a refresh of one without the other leaves
  // new motors with no curve and stale ids nobody can look up.
  checked++;
  let curves = null;
  try { curves = JSON.parse(readData(join(dataDir, 'motorCurves.json'), 'utf8')); } catch { /* reported below */ }
  if (!curves) {
    flag('motorCurves.json is missing or unreadable — every catalogued motor would need the network to fly. Run `npm run motors:refresh`.');
    notes.push('curve bundle missing or unreadable');
  } else if (curves.catalogueGenerated !== generated) {
    flag(`motorCurves.json was built from the catalogue generated ${curves.catalogueGenerated}, but motors.json is generated ${generated} — a half refresh. Run \`npm run motors:refresh\` (both scripts) to realign them.`);
    notes.push('curve bundle out of step with the catalogue');
  } else if (!catalogueIdsMatch(snapshot, curves)) {
    flag('motorCurves.json was built for different motor IDs than motors.json. Run `npm run motors:refresh` to realign them.');
    notes.push('curve bundle out of step with the catalogue');
  } else {
    say(`  ok   motorCurves.json built from this catalogue: ${curves.motors} of ${bundled} motors carry a curve (${curves.files} files)`);
  }

  // API SHAPE, as before: the in-app browser and both refresh scripts read it.
  if (stops.has('thrustcurve.org')) {
    say('  note metadata.json not asked: thrustcurve.org stopped answering earlier in this run.');
    return;
  }
  const meta = await getJson(`${TC_API}/metadata.json`);
  checked++;
  let mfrs;
  try { mfrs = manufacturerAbbreviations(meta).length; }
  catch (error) { flag(`metadata.json: API shape may have changed (${error.message}). The in-app motor browser reads this shape.`); notes.push('motor metadata shape changed'); return; }
  if (!mfrs) { flag('metadata.json returned no manufacturers — the API shape may have changed. The in-app motor browser reads this shape.'); notes.push('motor metadata has no manufacturers'); }
  else say(`  ok   metadata.json: ${mfrs} manufacturers live`);
}

/**
 * What thrustcurve.org's live row says about one motor-corrections.mjs entry,
 * field by field: still the known-bad figure (the correction is still needed),
 * the corrected one (fixed upstream: retire the entry), a third figure (the next
 * refresh refuses to write), or no row at all. Pure, so the verdicts are tested
 * without the network.
 */
export function motorCorrectionVerdicts(c, live) {
  const name = `${c.manufacturer} ${c.designation}`;
  if (!live) {
    return [{
      moved: true,
      line: `${name} (${c.motorId}) is no longer found on thrustcurve.org under that name — withdrawn or renamed. Re-check it, then retire or re-key its entry in motor-corrections.mjs.`,
      note: `motor correction ${name}: row not found upstream`,
    }];
  }
  return Object.entries(c.fields).map(([field, { bad, good }]) => {
    const cur = live[field];
    if (cur === bad) {
      return { moved: false, line: `${name} ${field} = ${cur} (still the known-bad value; our correction to ${good} is still needed)` };
    }
    if (cur === good) {
      return {
        moved: true,
        line: `${name} ${field} = ${cur} — THRUSTCURVE.ORG HAS FIXED THIS. Retire the entry from motor-corrections.mjs (refreshes still pass meanwhile: the contract accepts the corrected value).`,
        note: `retire motor correction ${name} ${field}`,
      };
    }
    return {
      moved: true,
      line: `${name} ${field} = ${JSON.stringify(cur)} — expected the known-bad ${bad} or the corrected ${good}. The next catalogue refresh WILL refuse to write until the entry is re-examined.`,
      note: `investigate motor correction ${name} ${field}`,
    };
  });
}

/**
 * 4b. The thrustcurve.org rows this app corrects, from the shared table.
 * Each field is watched independently, including partial upstream fixes.
 * `getJson` is the network, injectable for the test.
 */
export async function checkMotorCorrections(getJson = json, corrections = MOTOR_CORRECTIONS) {
  say('');
  say('4b. thrustcurve.org rows this app corrects (packages/app/scripts/motor-corrections.mjs)');
  for (const c of corrections) {
    const qs = new URLSearchParams({ manufacturer: c.manufacturer, designation: c.designation, availability: 'all' });
    const body = await getJson(`${TC_API}/search.json?${qs}`);
    if (!body || !Array.isArray(body.results) || !body.results.every(m => m && typeof m === 'object'
      && typeof m.motorId === 'string' && m.motorId.length > 0)) throw new Error('motor search: invalid response shape');
    if (body.matches !== body.results.length) {
      throw new Error(`motor search: ${c.manufacturer} ${c.designation} returned ${body.results.length} of ${body.matches} matches`);
    }
    const live = body.results.find(m => m.motorId === c.motorId);
    for (const v of motorCorrectionVerdicts(c, live)) {
      checked++;
      if (v.moved) {
        flag(v.line);
        notes.push(v.note);
      } else {
        say(`  ok   ${v.line}`);
      }
    }
  }
}

/**
 * THE NOZZLE DATABASE, WHICH ONLY ONE MACHINE CAN REBUILD.
 *
 * `packages/app/src/data/nozzles.json` is a committed artifact built from
 * local RCS, Loki and Tripoli documents. The RCS set needs a Python
 * extractor. CI lacks the documents, so a test that FAILED on upstream drift would have blocked the weekly
 * motor-refresh PR with no way to clear it (2026-09-08, from review). The test
 * reports that drift instead; this reports it again where a release is being
 * prepared, which is the one moment somebody can act on it.
 *
 * Local files only — this section makes no network call. What it watches:
 *   - a motorId this file names that the catalogue no longer has (retired or
 *     re-issued upstream);
 *   - a designation the catalogue has renamed under a row;
 *   - the coverage the file states about itself, recomputed from the catalogue
 *     — because that is the figure release notes quote, and v0.120's said
 *     "every 98 mm motor" while four in-production 98 mm motors had no row.
 */
function checkNozzles(readData = readFileSync) {
  say('');
  say('5. The nozzle database against the bundled catalogue');
  const dataDir = join(here, '..', 'packages', 'app', 'src', 'data');
  const read = name => {
    try { return JSON.parse(readData(join(dataDir, name), 'utf8')); }
    catch (error) { throw new Error(`${name} is missing or unreadable: ${error.message}`, { cause: error }); }
  };
  const nozzles = read('nozzles.json');
  const snapshot = read('motors.json');
  const byId = new Map(snapshot.motors.map((m) => [m.motorId, m]));
  const joined = nozzles.motors.filter((r) => r.motorId);
  if (nozzles.catalogueGenerated !== snapshot.generated) {
    say(`  note  nozzles.json was keyed against the ${nozzles.catalogueGenerated} catalogue; `
      + `motors.json is now ${snapshot.generated}. Drift below is expected, not a mistake.`);
  }

  checked++;
  const gone = joined.filter((r) => !byId.has(r.motorId));
  const renamed = joined.filter((r) => byId.has(r.motorId)
    && byId.get(r.motorId).designation !== r.catalogDesignation);
  const resized = joined.filter(r => nozzleCasingDiffers(byId.get(r.motorId), r));
  const recased = joined.filter(r => nozzleCaseDiffers(byId.get(r.motorId), r));
  if (!gone.length && !renamed.length && !resized.length && !recased.length) {
    say(`  ok   all ${joined.length} joined rows agree with the catalogue on motor identity and casing evidence`);
  } else {
    for (const r of gone) flag(`nozzles.json ${r.designation}: motorId ${r.motorId} is GONE from the catalogue.`);
    for (const r of renamed) {
      flag(`nozzles.json ${r.designation}: the catalogue now calls ${r.motorId} `
        + `"${byId.get(r.motorId).designation}", the row says "${r.catalogDesignation}".`);
    }
    for (const r of resized) {
      const motor = byId.get(r.motorId);
      flag(`nozzles.json ${noteField(String(r.designation))}: catalogue lists ${motor.diameter} mm, nozzle casing lists ${r.casingDiameterMm} mm.`);
    }
    for (const r of recased) {
      const motor = byId.get(r.motorId);
      flag(`nozzles.json ${noteField(String(r.designation))}: catalogue lists case ${noteField(motor.caseInfo || '(unknown)')}, nozzle case table used ${noteField(r.caseFamily || '(unknown)')}.`);
    }
    notes.push(`${new Set([...gone, ...renamed, ...resized, ...recased]).size} nozzle row(s) drifted against the catalogue — regenerate `
      + 'with `node packages/app/scripts/build-nozzle-db.mjs` on the machine holding the nozzle source documents');
  }

  // COVERAGE, recomputed. The file states it per MANUFACTURER and then per
  // casing diameter. Anything a release note
  // says about "every N mm motor" has to come from here. `withExitDiameter` is
  // recomputed too, because a row is not a number — Loki's N3800 has a row and
  // no exit, and quoting rows as coverage would overstate it.
  checked++;
  const byRow = new Map(joined.map((r) => [r.motorId, r]));
  const stated = nozzles.coverage?.byManufacturer ?? {};
  const off = [];
  const empty = { inProduction: 0, withNozzleRow: 0, withExitDiameter: 0, missing: [] };
  for (const maker of Object.keys(stated)) {
    const now = new Map();
    for (const m of snapshot.motors) {
      if (m.manufacturerAbbrev !== maker || m.availability === 'OOP') continue;
      const mm = String(m.diameter);
      if (!now.has(mm)) now.set(mm, { ...empty, missing: [] });
      const e = now.get(mm);
      e.inProduction++;
      const row = byRow.get(m.motorId);
      if (row) {
        e.withNozzleRow++;
        if (row.exitDiameterM !== undefined) e.withExitDiameter++;
      } else e.missing.push(m.designation);
    }
    const said = stated[maker].byCasingDiameterMm ?? {};
    for (const mm of new Set([...now.keys(), ...Object.keys(said)])) {
      const e = now.get(mm) ?? empty;
      const s = said[mm] ?? empty;
      if (s.inProduction !== e.inProduction || s.withNozzleRow !== e.withNozzleRow
        || s.withExitDiameter !== e.withExitDiameter
        || JSON.stringify([...(s.missing ?? [])].sort()) !== JSON.stringify(e.missing.sort())) {
        off.push([maker, mm, e, s]);
      }
    }
  }
  if (!off.length) {
    const c98 = stated.AeroTech?.byCasingDiameterMm?.['98'];
    const details = c98 ? [`AeroTech 98 mm: ${c98.withExitDiameter} of ${c98.inProduction} in production${c98.missing?.length ? `, no row for ${c98.missing.join(' ')}` : ''}`] : [];
    for (const [maker, coverage] of Object.entries(stated)) {
      if (maker === 'AeroTech') continue;
      const sizes = Object.values(coverage.byCasingDiameterMm ?? {});
      const inProduction = sizes.reduce((n, e) => n + e.inProduction, 0);
      if (inProduction) details.push(`${maker}: ${sizes.reduce((n, e) => n + e.withExitDiameter, 0)} of ${inProduction}`);
    }
    say('  ok   stated coverage matches the catalogue' + (details.length ? ` (${details.join('; ')})` : ''));
  } else {
    for (const [maker, mm, e, s] of off) {
      flag(`nozzles.json coverage for ${maker} ${mm} mm says `
        + `${s.withNozzleRow} rows / ${s.withExitDiameter} exits of ${s.inProduction} `
        + `(no row for: ${s.missing?.join(' ') || 'none'}), the catalogue now gives `
        + `${e.withNozzleRow} / ${e.withExitDiameter} of ${e.inProduction} (no row for: ${e.missing.join(' ') || 'none'}).`);
    }
    notes.push('nozzle coverage figures are stale — regenerate before quoting one in a release note');
  }
}

/** ThrustCurve states nozzle sizes in mm with two decimals. */
const NOZZLE_ROUNDING_MM = 0.0051;

/**
 * 5a. Exits and throats that this app and thrustcurve.org both publish, by motorId.
 * A value on one side only is a note: neither side promises to be complete.
 */
export async function checkNozzleSource(getJson = json, readData = readFileSync) {
  say('');
  say('5a. Nozzle exits and throats against thrustcurve.org');
  const ours = JSON.parse(readData(join(here, '..', 'packages', 'app', 'src', 'data', 'nozzles.json'), 'utf8')).motors.filter(r => r.motorId);
  if (!ours.length) throw new Error('nozzles.json names no motor');
  for (const maker of new Set(ours.map(r => r.manufacturer))) {
    const qs = new URLSearchParams({ manufacturer: maker, availability: 'all', maxResults: '5000' });
    const body = await getJson(`${TC_API}/search.json?${qs}`);
    if (!body || !Array.isArray(body.results) || !body.results.length || !body.results.every(m => m && typeof m === 'object'
      && typeof m.motorId === 'string' && m.motorId.length > 0)) throw new Error('nozzle search: invalid response shape');
    if (body.matches !== body.results.length) throw new Error(`nozzle search: ${maker} returned ${body.results.length} of ${body.matches} matches`);
    const rows = new Map(ours.filter(r => r.manufacturer === maker).map(r => [r.motorId, r]));
    for (const [what, theirKey, ourKey] of [['exit', 'nozzleExitDiameter', 'exitDiameterM'], ['throat', 'nozzleThroatDiameter', 'throatDiameterM']]) {
      let same = 0, different = 0;
      let comparableBaseline = 0;
      const other = [];
      const oneSide = { 'only thrustcurve.org': [], 'only this app': [] };
      for (const motor of body.results) {
        const size = motor[theirKey] ?? 0;
        if (typeof size !== 'number' || !(size >= 0 && size < 1000)) throw new Error(`nozzle search: ${theirKey} is ${JSON.stringify(size)}, not a size in mm`);
        const theirs = size || undefined;
        const row = rows.get(motor.motorId), metres = row?.[ourKey];
        const mine = metres === undefined ? undefined : metres * 1000;
        if (mine !== undefined && theirs !== undefined && row.exitSource !== 'tripoli-sheet') comparableBaseline++;
        if (theirs === undefined && mine === undefined) continue;
        const name = noteField(String(motor.designation));
        if (mine === undefined) oneSide['only thrustcurve.org'].push(name);
        else if (theirs === undefined) oneSide['only this app'].push(name);
        else if (Math.abs(theirs - mine) <= NOZZLE_ROUNDING_MM) same++;
        else if (row.alternatives?.some(a => Math.abs(theirs - a[ourKey] * 1000) <= NOZZLE_ROUNDING_MM)) other.push(name);
        else {
          different++;
          flag(`${maker} ${name}: thrustcurve.org gives a ${theirs} mm nozzle ${what}, nozzles.json ${Number(mine.toFixed(3))} mm.`);
        }
      }
      const listed = new Set(body.results.map(m => m.motorId));
      for (const [id, row] of rows) if (row[ourKey] !== undefined && !listed.has(id)) oneSide['only this app'].push(noteField(String(row.designation)));
      // The joint coverage floor was established for the existing sources.
      // Tripoli's independent readings may be absent from ThrustCurve.
      const expected = [...rows.values()].filter(row => row[ourKey] !== undefined && row.exitSource !== 'tripoli-sheet').length;
      if (expected && comparableBaseline < expected / 2) throw new Error(`only ${comparableBaseline} of ${expected} ${maker} nozzle ${what}s could be compared: thrustcurve.org may have renamed the field or its motor ids`);
      checked++;
      if (other.length) say(`  note ${maker}: thrustcurve.org gives the ${what} of the motor's other published nozzle: ${other.join(', ')}`);
      if (different) notes.push(`${different} ${maker} nozzle ${what}(s) differ from thrustcurve.org. Check the cited nozzle source and catalogue record.`);
      else if (same) say(`  ok   ${maker}: all ${same} nozzle ${what}s that both publish are the same`);
      for (const [side, names] of Object.entries(oneSide)) if (names.length) say(`  note ${maker} nozzle ${what} on ${side}: ${names.join(', ')}`);
    }
  }
}

/** Certification PDF hrefs; labels, whitespace and unrelated page markup are not data drift. */
function stripHtmlSpans(html, textOnly = false) {
  const chunks = [];
  let kept = 0;
  for (let at = 0; at < html.length;) {
    const start = html.indexOf('<', at);
    if (start < 0) break;
    if (html.startsWith('<!--', start)) {
      const end = html.indexOf('-->', start + 4);
      if (end < 0) throw new Error('unclosed HTML comment');
      at = end + 3;
    } else {
      // A literal comparison such as "delay < 5" is text, not a tag.
      if (!/^<\/?[A-Za-z!]/.test(html.slice(start, start + 3))) { at = start + 1; continue; }
      const end = markupTagEnd(html, start);
      if (end < 0) throw new Error('unclosed HTML tag');
      at = end + 1;
      const tag = /^<(script|style)(?=[\s/>]|$)/i.exec(html.slice(start, at))?.[1];
      if (tag) {
        const close = new RegExp(`</${tag}\\s*>`, 'ig');
        close.lastIndex = at;
        if (!close.exec(html)) throw new Error(`unclosed HTML ${tag}`);
        at = close.lastIndex;
      } else if (!textOnly) continue;
    }
    chunks.push(html.slice(kept, start), ' ');
    kept = at;
  }
  chunks.push(html.slice(kept));
  return chunks.join('');
}

export function aerotechDocumentLinks(html, base) {
  const links = new Set();
  const page = stripHtmlSpans(html);
  for (let at = 0; at < page.length;) {
    const start = page.indexOf('<', at);
    if (start < 0) break;
    if (!/^<\/?[A-Za-z!]/.test(page.slice(start, start + 3))) { at = start + 1; continue; }
    const end = markupTagEnd(page, start);
    if (end < 0) throw new Error('unclosed HTML tag');
    at = end + 1;
    const tag = page.slice(start, at);
    if (!/^<a(?=[\s/>]|$)/i.test(tag)) continue;
    const match = [...markupAttributes(tag.slice(2, -1), true)]
      .find(([name]) => name.toLowerCase() === 'href');
    if (!match) continue;
    const href = match[1].replace(/&amp;/gi, '&').replace(/&#(\d+);/g, (_all, n) => String.fromCodePoint(Number(n)));
    const url = new URL(href, base);
    if (url.protocol !== 'https:' || !/\.pdf$/i.test(url.pathname)) continue;
    url.hash = '';
    links.add(url.href);
  }
  if (links.size === 0) throw new Error('no certification PDF links; index unavailable or changed shape');
  return [...links].sort();
}

function aerotechIndexChanges(current, expected) {
  const group = (links) => {
    const byAsset = new Map();
    for (const href of links) {
      const url = new URL(href);
      // W3-DELAY: this maker's S3 bucket prefix is absent from its CDN URLs.
      // Keep the full asset path and query; a filename alone can hide a revision.
      if (url.hostname === 's3.eu-west-1.amazonaws.com') {
        url.pathname = url.pathname.replace(/^\/static\.fw1\.biz\/Templates\//, '/Templates/');
      }
      url.hostname = 'asset.invalid';
      const key = url.href;
      if (!byAsset.has(key)) byAsset.set(key, []);
      byAsset.get(key).push(href);
    }
    return byAsset;
  };
  const added = new Set([...current].filter((url) => !expected.has(url)));
  const removed = new Set([...expected].filter((url) => !current.has(url)));
  const liveAssets = group(current);
  const oldAssets = group(expected);
  const hostMoves = new Map();
  for (const [key, oldUrls] of oldAssets) {
    const liveUrls = liveAssets.get(key);
    // Do not guess which link replaced which when the index contains aliases.
    if (oldUrls.length !== 1 || liveUrls?.length !== 1) continue;
    const [from] = oldUrls;
    const [to] = liveUrls;
    if (!removed.has(from) || !added.has(to) || new URL(from).hostname === new URL(to).hostname) continue;
    removed.delete(from);
    added.delete(to);
    hostMoves.set(from, to);
  }
  return { added: [...added], removed: [...removed], hostMoves };
}

export async function checkAerotechDelays(getText = text, getBytes = pdfBytes,
  snapshot = JSON.parse(readFileSync(join(here, '..', 'packages', 'app', 'scripts', 'aerotech-delay-sources.json'), 'utf8'))) {
  say('');
  say('5b. AeroTech published delay documents (index links and consumed/withheld PDF bytes)');
  const current = new Set(aerotechDocumentLinks(await getText(snapshot.publishedOn), snapshot.publishedOn));
  const expected = new Set(snapshot.indexPdfUrls);
  checked++;
  const { added, removed, hostMoves } = aerotechIndexChanges(current, expected);
  if (hostMoves.size) {
    say(`  note  AeroTech certification index: ${hostMoves.size} PDF host move${hostMoves.size === 1 ? '' : 's'} (same asset path)`);
    for (const [from, to] of hostMoves) say(`  note  certification index HOST MOVE ${from} -> ${to}`);
  }
  if (added.length || removed.length) {
    const note = `AeroTech certification index changed: ${added.length} added, ${removed.length} removed PDF links — re-read the delay sources`;
    flag(note);
    notes.push(note);
    for (const url of added) say(`  ** certification index ADDED ${url} — inspect for new delay measurements`);
    for (const url of removed) say(`  ** certification index REMOVED ${url} — re-read the delay source/join`);
  } else say(`  ok   ${current.size} certification PDF links ${hostMoves.size ? 'accounted for after host moves' : 'unchanged'}`);
  // ONE UNREADABLE DOCUMENT DOES NOT HIDE THE REST (2026-11-18): since the G35W
  // report, one watched source is an archive.org copy, and archive.org answers
  // scripted clients with 429. Read every other document first; the section
  // still fails afterwards, naming each one it could not read.
  const unreadable = [];
  for (const doc of snapshot.documents) {
    // A removed link was already reported; do not keep downloading its stale URL.
    const url = hostMoves.get(doc.url) ?? doc.url;
    if (!current.has(url)) continue;
    let bytes;
    try {
      bytes = Buffer.from(await getBytes(url));
      if (bytes.subarray(0, 5).toString() !== '%PDF-') throw new Error(`not a PDF: ${url}`);
    } catch (err) {
      say(`  !!   ${doc.document}: could not read ${url} (${err.message})`);
      unreadable.push(`${doc.document} (${err.message})`);
      continue;
    }
    checked++;
    if (createHash('sha256').update(bytes).digest('hex') === doc.sha256) say(`  ok   ${doc.document}: source bytes unchanged`);
    else {
      flag(`${doc.document}: source bytes changed at ${url} — re-render/re-read and cross-check before regenerating delays`);
      notes.push(`AeroTech delay source changed: ${doc.document}`);
    }
  }
  if (unreadable.length) {
    throw new Error(`${unreadable.length} AeroTech delay source${unreadable.length === 1 ? '' : 's'} could not be read: ${unreadable.join('; ')}`);
  }
}

/**
 * 6. The sentences of Open-Meteo's terms the app's copy and its free-tier use
 * rest on, VERBATIM from https://open-meteo.com/en/terms as read 2026-09-23
 * (the free-tier sentence re-read 2026-11-18: the page dropped its "Using our
 * service for" lead-in and kept the example as a bare list item).
 * `for` says what depends on each. Matched on the page's text with its tags
 * dropped and its whitespace collapsed, so a re-wrap or new markup is not a
 * change; a reworded sentence is.
 */
const OPEN_METEO_TERMS_URL = 'https://open-meteo.com/en/terms';
const OPEN_METEO_TERMS = [
  { for: 'the free tier (owner ruling 2026-09-21, reaffirmed 2026-11-18: a non-profit hobby site)',
    text: 'Private or non-profit websites or apps that do not have subscriptions or advertising.' },
  { for: 'the free tier (owner ruling 2026-09-21, reaffirmed 2026-11-18: a non-profit hobby site)',
    text: 'You may only use the free API services for non-commercial purposes.' },
  { for: 'the dialog intro and the guide: "may collect IP addresses for technical reasons"',
    text: 'We may collect non-personal information, such as IP addresses, for technical reasons such as server maintenance or prevent misuse' },
  { for: 'the dialog intro and the guide: "server logs, which may contain coordinates"',
    text: 'For troubleshooting purposes, we keep webserver log files that may contain sensitive information such as geographical coordinates.' },
  { for: 'the dialog intro and the guide: "shared with no third party"',
    text: 'We do not share this data with any third party.' },
  { for: 'the dialog intro and the guide: "deleted after 90 days"',
    text: 'All log files will be deleted after a period of 90 days.' },
];

export async function checkOpenMeteoTerms(getText = text) {
  say('');
  say('6. Open-Meteo’s terms, as the weather copy and the free tier quote them');
  const page = stripHtmlSpans(await getText(OPEN_METEO_TERMS_URL), true)
    .replace(/&nbsp;|&#160;/g, ' ').replace(/&#39;|&apos;|&rsquo;/g, '\'').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');
  const flat = (s) => s.replace(/\s+/g, ' ');
  for (const t of OPEN_METEO_TERMS) {
    checked++;
    if (page.includes(flat(t.text))) say(`  ok   still says: “${t.text}”`);
    else {
      flag(`no longer says: “${t.text}” — re-read ${OPEN_METEO_TERMS_URL} and re-check ${t.for}`);
      notes.push(`Open-Meteo's terms moved under ${t.for}`);
    }
  }
}

/**
 * 6b. The SHAPE of Open-Meteo's answers. The parser (packages/app/src/services/
 * openMeteo.ts) refuses a changed shape or unit and writes nothing, so a change
 * fails safe — but then the weather button fails for every user at once, so this
 * says so before one of them does. The variables and units are the parser's own
 * HOURLY_VARS / HOURLY_UNITS, copied because this script cannot import the app's
 * TypeScript; check-upstream.test.mjs pins the copy equal to them.
 */
export const OPEN_METEO_HOURLY_UNITS = {
  time: 'unixtime',
  temperature_2m: '°C',
  surface_pressure: 'hPa',
  wind_speed_10m: 'm/s',
  wind_gusts_10m: 'm/s',
  wind_direction_10m: '°',
};
const OPEN_METEO_POINT = { latitude: '40.879', longitude: '-119.061', elevation: 1190 }; // Black Rock, as the archive fixture

/** What the parser would refuse in one forecast or archive answer; [] when it would read it. */
export function openMeteoHourlyProblems(body, elevationM) {
  if (Array.isArray(body) && body.length !== 1) return [`expected 1 site, received ${body.length}`];
  const item = Array.isArray(body) ? body[0] : body;
  if (!item || typeof item !== 'object' || !item.hourly_units || !item.hourly) return ['no hourly / hourly_units'];
  const out = [];
  for (const [k, want] of Object.entries(OPEN_METEO_HOURLY_UNITS)) {
    if (item.hourly_units[k] !== want) out.push(`${k} in ${item.hourly_units[k] ?? 'no unit'}, not ${want}`);
  }
  if (!Number.isFinite(item.elevation) || Math.abs(item.elevation - elevationM) > 0.5) {
    out.push(`elevation ${item.elevation} for ${elevationM} m asked`);
  }
  const time = item.hourly.time;
  if (!Array.isArray(time) || time.length === 0 || time.some((t) =>
    !Number.isFinite(t) || !Number.isFinite(new Date(t * 1000).getTime()))) out.push('no usable hourly.time');
  else {
    for (const k of Object.keys(OPEN_METEO_HOURLY_UNITS)) {
      if (k !== 'time' && (!Array.isArray(item.hourly[k]) || item.hourly[k].length !== time.length)) {
        out.push(`hourly.${k} does not match hourly.time`);
      }
    }
    if (!['temperature_2m', 'surface_pressure', 'wind_speed_10m']
      .some(key => Array.isArray(item.hourly[key]) && item.hourly[key].some(Number.isFinite))) {
      out.push('no usable surface weather data');
    }
  }
  return out;
}

export async function checkOpenMeteoShape(getJson = json, today = new Date()) {
  say('');
  say('6b. Open-Meteo’s answers, in the shape and units the weather parser reads');
  const p = OPEN_METEO_POINT;
  const vars = Object.keys(OPEN_METEO_HOURLY_UNITS).filter((k) => k !== 'time').join(',');
  const day = today.toISOString().slice(0, 10);
  const hourly = (base, date) => `${base}?latitude=${p.latitude}&longitude=${p.longitude}&elevation=${p.elevation}`
    + `&hourly=${vars}&wind_speed_unit=ms&temperature_unit=celsius&timeformat=unixtime&timezone=auto`
    + `&start_date=${date}&end_date=${date}`;
  const answers = [
    ['forecast', hourly('https://api.open-meteo.com/v1/forecast', day), (b) => openMeteoHourlyProblems(b, p.elevation)],
    ['archive', hourly('https://archive-api.open-meteo.com/v1/archive', '2025-06-14'), (b) => openMeteoHourlyProblems(b, p.elevation)],
    ['elevation', `https://api.open-meteo.com/v1/elevation?latitude=${p.latitude}&longitude=${p.longitude}`,
      (b) => (Array.isArray(b?.elevation) && Number.isFinite(b.elevation[0]) ? [] : ['no elevation[0]'])],
    ['place search', 'https://geocoding-api.open-meteo.com/v1/search?name=Gerlach&count=10&language=en&format=json',
      (b) => (Array.isArray(b?.results) && b.results.some((r) => Number.isFinite(r?.latitude)
        && Math.abs(r.latitude) <= 90 && Number.isFinite(r?.longitude) && Math.abs(r.longitude) <= 180
        && typeof r?.name === 'string' && r.name.trim()) ? [] : ['no result with valid latitude, longitude and name'])],
  ];
  for (const [what, url, problems] of answers) {
    const found = problems(await getJson(url));
    checked++;
    if (found.length === 0) say(`  ok   ${what}: the parser would read it`);
    else {
      flag(`${what}: ${found.join('; ')} — the weather dialog would refuse this answer (${url})`);
      notes.push(`Open-Meteo's ${what} answer changed shape: ${found.join('; ')}`);
    }
  }
}

/** Every section in order, each with the heading it prints and the services it reads (Q3: GitHub's 429 skips only GitHub's). */
export const DEFAULT_CHECKS = [
  [checkCorrections, '1. openrocket-database rows this app corrects', ['GitHub']],
  [checkWatch, '2. openrocket-database rows we watch but do NOT correct', ['GitHub']],
  [checkHead, '3. openrocket-database HEAD', ['GitHub']],
  [checkOpenRocketReleases, '3a. OpenRocket releases', ['GitHub']],
  [checkMaterials, '3. OpenRocket 24.12 built-in materials', []],
  // Its probe and metadata need thrustcurve.org; it handles a stop itself and runs its local checks.
  [checkThrustCurve, '4. ThrustCurve API and the bundled motor catalogue', []],
  [checkMotorCorrections, '4b. thrustcurve.org rows this app corrects', ['thrustcurve.org']],
  [checkNozzles, '5. The nozzle database against the bundled catalogue', []],
  [checkNozzleSource, '5a. Nozzle exits and throats against thrustcurve.org', ['thrustcurve.org']],
  [checkAerotechDelays, '5b. AeroTech published delay documents', []],
  [checkOpenMeteoTerms, '6. Open-Meteo’s terms', ['Open-Meteo']],
  [checkOpenMeteoShape, '6b. Open-Meteo’s answers', ['Open-Meteo']],
].map(([check, section, needs]) => Object.assign(check, { section, needs }));

export async function main(checks = DEFAULT_CHECKS, advisories = checkAdvisories) {
  moved = 0;
  checked = 0;
  notes.length = 0;
  coverageNotes.length = 0;
  fileCache.clear();
  failedHosts.clear();
  stops.clear();
  unrun.length = 0;
  optionalSkips.length = 0;
  let status;
  try {
    say('Upstream vigilance check — READ ONLY, nothing here is written to the repo.');
    say('');
    for (const check of checks) {
      const section = check.section ?? (check.name || 'an unnamed check');
      const blocked = (check.needs ?? []).find((service) => stops.has(service));
      if (blocked) {
        say('');
        say(`${section}: skipped — ${blocked} stopped answering earlier in this run`);
        unrun.push(`${section} — skipped: ${blocked} stopped answering in ${stops.get(blocked)}`);
        continue;
      }
      try { await check(); }
      catch (err) {
        const service = stoppedService(err);
        const outcome = 'could not run';
        console.error(`check ${outcome}: ${err.message}`);
        console.error('(network or parse failure; NOT a verdict on this section\'s data)');
        status = 2;
        unrun.push(`${section} — ${outcome}`);
        if (service) stopIn(service, section);
      }
    }
    if (unrun.length) status = 2;
    say('');
    if (status === 2) {
      say(`Some checks could not run; ${moved} of ${checked} completed watched values MOVED.`);
      for (const line of unrun) say(`  ${line}`);
      for (const n of notes) say(`  - ${n}`);
    } else if (moved === 0) {
      say(optionalSkips.length ? `${checked} watched value(s) checked; none moved.`
        : `All ${checked} watched value(s) in sections 1–6 are where this repo expects them.`);
      status = 0;
    } else {
      say(`${moved} of ${checked} watched value(s) MOVED:`);
      for (const n of notes) say(`  - ${n}`);
      say('');
      say('None of this is applied automatically. Decide, then edit apply-preset-corrections.mjs (parts) '
        + 'or packages/app/scripts/motor-corrections.mjs (motors), or re-read the AeroTech delay sources.');
      status = 1;
    }
    for (const line of optionalSkips) say(`  ${line}`);
    if (coverageNotes.length) {
      say('');
      say('Coverage notes:');
      for (const n of coverageNotes) say(`  - ${n}`);
    }
  } catch (err) {
    console.error('');
    console.error(`check could not run: ${err.message}`);
    console.error('(network, or an upstream URL moved — this is NOT a verdict on the data)');
    status = 2;
  }
  // Run even after an earlier network failure; row 43's report must still be visible.
  try { advisories(join(here, '..'), say); } catch (err) {
    say(`  warn could not check security advisories (${err.message})`);
  }
  return status;
}

if (isMain(import.meta.url)) {
  process.exitCode = await main();
}
