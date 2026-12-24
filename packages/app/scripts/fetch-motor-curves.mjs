/**
 * Regenerates src/data/motorCurves.json — every simulator file thrustcurve.org
 * holds for every motor in src/data/motors.json, so the app can FLY any
 * catalogued motor with no network at all.
 *
 * Usage: node packages/app/scripts/fetch-motor-curves.mjs [--allow-partial]
 *        node packages/app/scripts/fetch-motor-curves.mjs --add-digests
 *        (run AFTER fetch-motor-db.mjs — this file is keyed by that one's ids)
 *
 * WITHDRAWN CURVES: first confirm the missing files really were withdrawn.
 * Then run with --allow-partial to replace the old bundle without those files
 * (exit 0, but no complete flag: this partial bundle cannot be published).
 * Run again WITHOUT --allow-partial. The new baseline no longer expects the
 * withdrawn curves; a successful full fetch restores complete: true. Review
 * the removed files before approving publication. A network outage is not a
 * withdrawal; retry later rather than accepting missing curves.
 *
 * WHY THIS EXISTS (2026-09-05). From the repo's first day the app shipped three
 * thrust curves written BY HAND as MVP placeholders — an A8-3, B6-4 and C6-5 —
 * and they were the only motors that flew offline. Their masses were the real
 * published figures; their curves were invented approximations, and the C6-5
 * integrated to 10.40 Ns against a certified 8.85. A matching bug then made the
 * importer prefer them over the database for two months. The owner's ruling
 * was to remove the whole "built-in motor" concept rather than patch it: there
 * is to be ONE source of motor truth, and offline is served by shipping the
 * real curves, not a parallel hand-written set.
 *
 * Measured 2026-09-05 before writing this: 23.4 sample points per motor on
 * average, ~305 bytes per curve stored as [t, F] pairs, so the ENTIRE catalogue
 * is about a third of a megabyte — smaller than motors.json itself, and gzip
 * takes it to roughly 80 KB over the wire. Cheap enough to just ship.
 *
 * WHAT IS STORED, AND WHY ALL OF IT
 *
 * Every usable simulator file per motor, not a pre-chosen one. Choosing the
 * right file is the runtime's job (thrustcurve.ts pickSampleFile), and it must
 * be the SAME choice whether the files came from this bundle or from a live
 * download — otherwise a motor would fly one curve offline and another online.
 * Storing all files and letting the runtime pick keeps one rule in one place.
 * The cost is about 1.7x the single-file size. Still under a megabyte.
 *
 * Samples are rounded to 4 decimals of a second and 2 of a newton. A RASP
 * file carries three significant figures anyway, so nothing real is lost.
 *
 * The raw .eng/.rse text is NOT stored — only the two header masses the
 * runtime reads out of it (thrustcurve.ts headerMasses), because those masses
 * win over the catalogue's when present and the runtime must behave the same
 * from the bundle as from the wire — and the file's desktop OpenRocket digest
 * (`digests`, motor-digest.mjs), which names the file a desktop .ork was
 * flown with: thrustcurve.ts flies that file when a design's <digest> names
 * it (2026-10-11). The digest reads mN and an .rse's own masses, so it cannot
 * be computed from the rounded samples afterwards; it is computed here, from
 * the raw text, or not at all. `--add-digests` adds it to the bundle on disk
 * without refreshing anything else (see addDigests).
 *
 * A FAILED BATCH WRITES NOTHING (audit 2026-09-22). A batch that failed to
 * download used to be reported AFTER motorCurves.json had been overwritten
 * with the rest, so a run one batch short left a bundle fifty motors short on
 * disk: the refresh workflow's non-zero exit kept it out of a PR, and nothing
 * kept it from being committed by hand. The decision is now made before the
 * write — any failed batch exits 1 with the file as it was, unless
 * `--allow-partial` says a short bundle is wanted. The work is exported and
 * the CLI runs only when this file is the entry point, so
 * fetch-motor-curves.test.mjs drives it against a stubbed API.
 */
import { isMain } from '../../../scripts/is-main.mjs';
import { atomicWriteFileSync } from './atomic-write.mjs';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { digestMotorFile, hasSingleMotorHeader, motorHeaderMasses } from './motor-digest.mjs';
import { sampleListProblem } from './motor-samples.mjs';
import { hasSimFileIdentity } from './simfile-identity.mjs';
import { hasCurveCurationMetadata, hasTraceableCurveId, isQuarantinedCurveFile, PREFERRED_CURVE_FILES, simfileCreatedDate } from '../src/services/curveCuration.mjs';
import { RETRYABLE_STATUSES, ThrustcurveChallengeError, ThrustcurveUnavailableError, thrustcurveFetch } from './thrustcurve-client.mjs';

const API = 'https://www.thrustcurve.org/api/v1';
const HERE = dirname(fileURLToPath(import.meta.url));
const DB = join(HERE, '..', 'src', 'data', 'motors.json');
const OUT = join(HERE, '..', 'src', 'data', 'motorCurves.json');

/** thrustcurve.org accepts a list of motorIds per download; keep batches polite. */
export const BATCH = 50;
const PAUSE_MS = 250;
const preferredOwners = new Map(PREFERRED_CURVE_FILES.map(({ simfileId, motorId }) => [simfileId, motorId]));

/** Reapply local metadata and withholding after the upstream checks have run. */
export function curateCurveBundle(bundle) {
  for (const [motorId, files] of Object.entries(bundle.curves)) {
    const retained = files.filter(file => !isQuarantinedCurveFile(file.simfileId) && hasTraceableCurveId(motorId, file.simfileId));
    for (const file of retained) {
      const fileCreated = simfileCreatedDate(file.simfileId);
      if (fileCreated === undefined) delete file.fileCreated;
      else file.fileCreated = fileCreated;
      if (preferredOwners.get(file.simfileId) === motorId) file.preferred = true;
      else delete file.preferred;
    }
    if (retained.length) bundle.curves[motorId] = retained;
    else delete bundle.curves[motorId];
  }
  bundle.motors = Object.keys(bundle.curves).length;
  bundle.files = Object.values(bundle.curves).reduce((count, files) => count + files.length, 0);
  return bundle;
}

/**
 * The two masses in a RASP or RockSim header, parsed by the same helper as
 * thrustcurve.ts. The file text identifies the format; a pair is kept
 * only if both are finite and positive and the propellant does not outweigh
 * the loaded motor. A bundled curve must yield exactly the masses a live
 * download of the same file would. RockSim states grams and a RASP header
 * kilograms; both come out in grams.
 */
export function headerMasses(file) {
  if (!file.data) return null;
  let text;
  try { text = Buffer.from(file.data, 'base64').toString('utf8'); } catch { return null; }
  return motorHeaderMasses(text);
}

/**
 * One downloaded simulator file as the bundle stores it, or null when its
 * samples are unusable: [t, F] pairs rounded to 4 decimals of a second and 2
 * of a newton, plus the header masses when the file states them.
 */
export function compactFile(f) {
  if (!hasSimFileIdentity(f) || !hasTraceableCurveId(f.motorId, f.simfileId)) return null;
  const s = f.samples;
  if (!Array.isArray(s) || !s.every(p => p && Number.isFinite(p.time) && Number.isFinite(p.thrust))) return null;
  const samples = s.map((p) => [Number(p.time.toFixed(4)) || 0, Number(p.thrust.toFixed(2)) || 0]);
  if (sampleListProblem(samples.map(([time, thrust]) => ({ time, thrust }))) !== null) return null;
  const compact = {
    simfileId: f.simfileId,
    source: f.source,
    format: f.format,
    samples,
  };
  const masses = headerMasses(f);
  if (masses) compact.masses = masses;
  const digests = rawDigests(f);
  if (digests.length) compact.digests = digests;
  return compact;
}

/**
 * Desktop OpenRocket's digest of a single-engine download. Multiple engines
 * cannot be tied to the one trace the API supplied. Read as ISO-8859-1,
 * desktop's charset for both formats.
 */
export function rawDigests(file) {
  if (!file.data) return [];
  let text;
  try { text = Buffer.from(file.data, 'base64').toString('latin1'); } catch { return []; }
  // The same gate the browser applies (thrustcurve.ts fileDigests): one header AND one
  // computed digest, so a refreshed bundle never trusts a digest a live download would refuse.
  try {
    if (!hasSingleMotorHeader(text)) return [];
    const digests = digestMotorFile(text, file.format);
    return digests.length === 1 ? digests : [];
  } catch { return []; }
}

/**
 * Adds each file's `digests` to a bundle built before the field existed,
 * changing nothing else: a file gets them only when the file downloaded now,
 * compacted, is exactly the one the bundle holds — a file revised upstream
 * since the bundle was built would otherwise name a curve it does not hold.
 * `results` is download.json's answer (data "both") for the bundle's motors.
 * Returns the counts; the bundle is changed in place.
 */
export function addDigests(bundle, results) {
  const curves = Object.create(null);
  for (const f of results) {
    if (!Object.hasOwn(bundle.curves, f?.motorId)) continue;
    if (malformedHeldIdentity(bundle, f)) throw new Error(MALFORMED_HELD_IDENTITY);
    const compact = compactFile(f);
    if (compact) (curves[f.motorId] ??= []).push(compact);
  }
  return applyDigests(bundle, curves);
}

const usableFileId = id => typeof id === 'string' && id.trim() !== '';

function indexSimFiles(files) {
  const byId = new Map();
  for (const file of files) {
    if (!usableFileId(file.simfileId)) continue;
    const existing = byId.get(file.simfileId);
    if (existing && !isDeepStrictEqual(existing, file)) throw new Error('Conflicting results for the same motor and simulator-file ID');
    byId.set(file.simfileId, file);
  }
  return byId;
}

function applyDigests(bundle, curves) {
  // Build and validate every identity before changing any held digests.
  const fresh = new Map(Object.entries(curves).map(([motorId, files]) => [motorId, indexSimFiles(files)]));
  let added = 0, changed = 0, missing = 0;
  for (const [motorId, files] of Object.entries(bundle.curves)) {
    for (const file of files) {
      const { digests: _old, fileCreated: _created, preferred: _preferred, ...held } = file;
      const compact = fresh.get(motorId)?.get(file.simfileId);
      if (!compact) { missing++; delete file.digests; continue; }
      const { digests, fileCreated: _freshCreated, preferred: _freshPreferred, ...rest } = compact;
      if (!isDeepStrictEqual(rest, held)) { changed++; delete file.digests; continue; }
      if (digests) { file.digests = digests; added++; } else delete file.digests;
    }
  }
  return { added, changed, missing };
}

/**
 * Every usable file for every motor, batch by batch. A batch that fails is
 * recorded in `failed`, one line per motor, and the run goes on — the caller
 * decides what a failure costs. Final retryable statuses stop the run, recording the remaining
 * motors as failed too. `fetchImpl` and `sleep` are injectable so the
 * test can stand in for the network and the courtesy pause.
 */
/** Did `previous` (a bundle, or null) hold at least one curve for this motor? */
const hadCurves = (previous, id) => Object.hasOwn(previous.curves, id)
  && previous.curves[id].some(file => !isQuarantinedCurveFile(file.simfileId));
const MALFORMED_HELD_IDENTITY = 'download.json returned malformed simulator-file identity for a previously held curve';

function malformedHeldIdentity(previous, file) {
  if (!previous || !hadCurves(previous, file.motorId)) return false;
  // Without a usable file ID, the malformed row could describe any held file for this motor.
  return !usableFileId(file.simfileId) || (!hasSimFileIdentity(file)
    && previous.curves[file.motorId].some(held => held.simfileId === file.simfileId));
}

const stopsDownloads = (result) => RETRYABLE_STATUSES.includes(result?.status)
  || result instanceof ThrustcurveChallengeError || result instanceof ThrustcurveUnavailableError;

export function downloadResults(body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.results)
    || !body.results.every(f => f && typeof f === 'object' && !Array.isArray(f)
      && typeof f.motorId === 'string' && f.motorId.length > 0)) {
    throw new Error('download.json: invalid response shape');
  }
  return body.results;
}

/**
 * Raw census downloads stop on failure and always pause before returning.
 * `previous` is the bundle the IDs came from, or null: as in fetchCurves, a
 * 200 batch fails when a motor it asked for had curves in `previous` and got
 * no usable raw file. Files for motors it did not ask for are ignored.
 */
export async function downloadRawFiles(ids, {
  fetchImpl = thrustcurveFetch, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  log = s => process.stdout.write(s), previous = null,
} = {}) {
  const raw = Object.create(null);
  for (let i = 0; i < ids.length; i += BATCH) {
    try {
      const batch = ids.slice(i, i + BATCH);
      const res = await fetchImpl(`${API}/download.json`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'mmrocket-sim-upstream-check' },
        body: JSON.stringify({ motorIds: batch, data: 'file' }),
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`thrustcurve.org download failed: HTTP ${res.status}`);
      }
      // A file for a motor this batch did not ask for is not this batch's answer.
      const asked = new Set(batch);
      const listed = downloadResults(await res.json());
      const results = listed.filter(f => asked.has(f.motorId) && typeof f.simfileId === 'string' && f.simfileId
        && typeof f.data === 'string' && f.data);
      const owed = previous ? batch.filter((id) => hadCurves(previous, id)) : [];
      if (owed.length && !results.length) throw new Error('download.json returned no usable raw file for a batch whose motors had curves');
      if (listed.length && !results.length) throw new Error('download.json returned no usable raw file for the requested motors');
      const missing = batch.filter((id) => !results.some((f) => f.motorId === id)
        && (owed.includes(id) || listed.some((f) => f.motorId === id || !asked.has(f.motorId))));
      if (missing.length) {
        throw new Error(`download.json returned no usable raw file for ${missing.length} motor${missing.length === 1 ? '' : 's'} `
          + `${missing.every((id) => owed.includes(id)) ? 'that had curves' : 'requested'}: ${missing.join(', ')}`);
      }
      for (const f of results) {
        const row = { motorId: f.motorId, format: f.format, source: f.source, data: f.data };
        if (raw[f.simfileId] && !isDeepStrictEqual(raw[f.simfileId], row)) {
          throw new Error('Conflicting raw results for the same simulator-file ID');
        }
        raw[f.simfileId] = row;
      }
      log(`  raw files: ${Math.min(i + BATCH, ids.length)} / ${ids.length} motors\r`);
    } finally {
      await sleep(250);
    }
  }
  return raw;
}

/**
 * A previously curved motor needs at least one usable, non-quarantined file.
 * A malformed identity that could name a held curve leaves its status indeterminate.
 * A mislabelled batch retries unanswered motors once individually.
 * Foreign files are never counted or kept.
 */
export async function fetchCurves(motors, {
  fetchImpl = thrustcurveFetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  log = (s) => process.stdout.write(s),
  previous = null,
} = {}) {
  const curves = Object.create(null);
  let files = 0, points = 0;
  const failed = [];
  let indeterminate = false;
  const needsCurve = m => previous && hadCurves(previous, m.motorId);
  const noUsableFile = 'download.json returned no usable file for a motor that had curves';
  const compactResults = (m, own) => {
    try {
      if (own.some(file => malformedHeldIdentity(previous, file))) throw new Error(MALFORMED_HELD_IDENTITY);
      const usable = own.map(f => [f, compactFile(f)]).filter(([, c]) => c);
      indexSimFiles(usable.map(([, c]) => c));
      if (!usable.length) {
        if (needsCurve(m)) failed.push(`${m.manufacturerAbbrev} ${m.designation}: ${noUsableFile}`);
        else log(`  WARNING ${m.manufacturerAbbrev} ${m.designation}: no usable curve; check simulator-file metadata and samples\n`);
      }
      return usable;
    } catch (error) {
      indeterminate = true;
      failed.push(`${m.manufacturerAbbrev} ${m.designation}: ${error.message}`);
      return [];
    }
  };
  for (let i = 0; i < motors.length; i += BATCH) {
    const batch = motors.slice(i, i + BATCH);
    let listed;
    let stopRequests = false;
    try {
      const res = await fetchImpl(`${API}/download.json`, {
        method: 'POST',
        // Name ourselves, same string as fetch-motor-db.mjs and
        // scripts/check-upstream.mjs. These are 24 POSTs to a volunteer-run
        // service, run weekly from CI since 2026-09-07.
        headers: { 'content-type': 'application/json', 'user-agent': 'mmrocket-sim-upstream-check' },
        body: JSON.stringify({ motorIds: batch.map((m) => m.motorId), data: 'both' }),
      });
      stopRequests = stopsDownloads(res);
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`HTTP ${res.status}`);
      }
      listed = downloadResults(await res.json());
    } catch (err) {
      stopRequests ||= stopsDownloads(err);
      const skipped = stopRequests ? motors.slice(i) : batch;
      failed.push(...skipped.map((m) => `${m.manufacturerAbbrev} ${m.designation}: ${err.message}`));
      if (stopRequests) break;
      continue;
    } finally {
      await sleep(PAUSE_MS);
    }
    // Only files for the motors this batch asked for count, or are kept (audit S2-2).
    const asked = new Set(batch.map((m) => m.motorId));
    const foreign = listed.some(f => !asked.has(f.motorId));
    const answered = new Map();
    for (const f of listed) {
      if (!asked.has(f.motorId) || isQuarantinedCurveFile(f.simfileId)) continue;
      if (!answered.has(f.motorId)) answered.set(f.motorId, []);
      answered.get(f.motorId).push(f);
    }
    const usable = [];
    for (const m of batch) {
      if (answered.has(m.motorId)) usable.push(...compactResults(m, answered.get(m.motorId)));
    }
    const unanswered = batch.filter(m => !answered.has(m.motorId));
    for (const m of unanswered) {
      if (foreign) {
        // A mislabelled batch does not establish absence. Ask each missing ID
        // once on its own, with the same courtesy pause and validation.
        try {
          const res = await fetchImpl(`${API}/download.json`, {
            method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'mmrocket-sim-upstream-check' },
            body: JSON.stringify({ motorIds: [m.motorId], data: 'both' }),
          });
          stopRequests = stopsDownloads(res);
          if (!res.ok) {
            await res.body?.cancel().catch(() => {});
            throw new Error(`HTTP ${res.status}`);
          }
          const retryFiles = downloadResults(await res.json());
          if (!retryFiles.length) {
            // An empty answer is not a withdrawal of curves the last bundle had (ci-3 / owner Q2): fail, as a clean batch does.
            if (needsCurve(m)) throw new Error('individual retry returned no files for a motor that had curves');
            log(`  WARNING ${m.manufacturerAbbrev} ${m.designation}: no published curve; individual retry returned no files\n`);
            continue;
          }
          const own = retryFiles.filter(f => f.motorId === m.motorId);
          if (!own.length) throw new Error('download.json returned no usable file for the requested motor after individual retry');
          usable.push(...compactResults(m, own.filter(f => !isQuarantinedCurveFile(f.simfileId))));
        } catch (err) {
          stopRequests ||= stopsDownloads(err);
          failed.push(`${m.manufacturerAbbrev} ${m.designation}: ${err.message}`);
          if (stopRequests) {
            const remaining = [...unanswered.slice(unanswered.indexOf(m) + 1), ...motors.slice(i + BATCH)];
            failed.push(...remaining.map(m => `${m.manufacturerAbbrev} ${m.designation}: ${err.message}`));
            break;
          }
        } finally {
          await sleep(PAUSE_MS);
        }
      } else if (needsCurve(m)) {
        failed.push(`${m.manufacturerAbbrev} ${m.designation}: ${noUsableFile}`);
      }
    }
    for (const [f, compact] of usable) {
      (curves[f.motorId] ??= []).push(compact);
      files++;
      points += f.samples.length;
    }
    log(`  ${Math.min(i + BATCH, motors.length)} / ${motors.length}\r`);
    if (stopRequests) break;
  }
  log('\n');
  return { curves, files, points, failed, indeterminate };
}

/** motorCurves.json itself; `today` is an ISO date. */
export function curvesDocument({ curves, files, failed = [] }, catalogueGenerated, today) {
  return curateCurveBundle({
    generated: today,
    source: 'thrustcurve.org API v1 download.json (data: both), every simulator file per motor',
    catalogueGenerated,
    ...(failed.length === 0 ? { complete: true } : {}),
    motors: Object.keys(curves).length,
    files,
    curves,
  });
}

/**
 * Fetch every curve, decide, and only then write. Resolves to the process
 * exit code: 1, with nothing written, if any batch failed and `allowPartial`
 * is not set.
 */
export async function main({
  dbPath = DB, outPath = OUT, fetchImpl, sleep, log,
  allowPartial = process.argv.includes('--allow-partial'),
} = {}) {
  const db = JSON.parse(readFileSync(dbPath, 'utf8'));
  const motors = db.motors ?? [];
  if (!motors.length) throw new Error(`${dbPath} has no motors — run fetch-motor-db.mjs first`);

  // Read before anything can overwrite it: the empty-batch rule compares with it.
  let previous = null;
  try {
    const held = JSON.parse(readFileSync(outPath, 'utf8'));
    if (held?.curves && typeof held.curves === 'object' && !Array.isArray(held.curves)) previous = held;
    else throw new Error('no curves object');
  } catch (error) {
    (log ?? ((s) => process.stdout.write(s)))(`  no readable previous bundle at ${outPath} (${error.message}); `
      + 'an empty download batch cannot be detected this run\n');
  }
  const got = await fetchCurves(motors, { fetchImpl, sleep, log, previous });
  const { curves, files, points, failed } = got;
  if (failed.length) {
    console.log(`  ${failed.length} motors FAILED to fetch:`);
    failed.slice(0, 10).forEach((f) => console.log(`     ${f}`));
    if (failed.length > 10) console.log(`     ...and ${failed.length - 10} more`);
    if (got.indeterminate) {
      console.error(`Nothing was written; ${outPath} is as it was. Resolve the simulator-file identity errors and re-run.`);
      return 1;
    }
    if (!allowPartial) {
      console.error(`Nothing was written; ${outPath} is as it was. Re-run, or pass --allow-partial `
        + 'only after confirming withdrawal, to write a bundle without them. '
        + 'Run again WITHOUT --allow-partial before publishing to produce a complete bundle.');
      return 1;
    }
    console.warn(`--allow-partial: writing a bundle WITHOUT those ${failed.length} motors. `
      + 'Run again WITHOUT --allow-partial before publishing to produce a complete bundle; confirm withdrawal first.');
  }

  const doc = curvesDocument(got, db.generated, new Date().toISOString().slice(0, 10));
  const json = JSON.stringify(doc);
  atomicWriteFileSync(outPath, json);

  const noCurve = motors.filter((m) => !curves[m.motorId]);
  console.log(`Wrote ${outPath}`);
  console.log(`  ${doc.motors} of ${motors.length} motors have at least one usable curve; ${files} files; ${points} sample points`);
  console.log(`  ${(json.length / 1024).toFixed(0)} KB on disk (${(json.length / doc.motors).toFixed(0)} bytes per motor)`);
  if (noCurve.length) {
    console.log(`  ${noCurve.length} motors have no usable simulator file and will still need one imported to fly:`);
    for (const m of noCurve.slice(0, 15)) console.log(`     ${m.manufacturerAbbrev} ${m.designation} (${m.availability})`);
    if (noCurve.length > 15) console.log(`     ...and ${noCurve.length - 15} more`);
  }
  return 0;
}

/**
 * `--add-digests`: download every bundled motor's files again and run
 * addDigests over the bundle on disk. Exit 1, writing nothing, if a batch
 * fails (the same rule as a refresh).
 */
export async function addDigestsMain({ outPath = OUT, fetchImpl = thrustcurveFetch, sleep, log } = {}) {
  const bundle = JSON.parse(readFileSync(outPath, 'utf8'));
  const motors = Object.keys(bundle.curves).map((motorId) => ({ motorId, manufacturerAbbrev: '', designation: motorId }));
  const got = await fetchCurves(motors, { fetchImpl, sleep, log, previous: bundle });
  if (got.failed.length) {
    console.error(`${got.failed.length} motors failed to download; nothing was written.`);
    return 1;
  }
  let counts;
  try { counts = applyDigests(bundle, got.curves); }
  catch (error) {
    console.error(`${error.message}; nothing was written.`);
    return 1;
  }
  atomicWriteFileSync(outPath, JSON.stringify(bundle));
  console.log(`Wrote ${outPath}: digests on ${counts.added} files; ${counts.changed} revised upstream since the `
    + `bundle was built and ${counts.missing} no longer downloadable, left without one.`);
  return 0;
}

// Native Node cannot resolve motorMass.ts's TypeScript dependencies through their
// .js specifiers. The recuration tests pin this mirror to usableMotorMasses.
function usableMotorMasses(totalWeightG, propWeightG) {
  if (!Number.isFinite(totalWeightG) || !Number.isFinite(propWeightG) || totalWeightG <= 0 || propWeightG <= 0) return false;
  const totalKg = totalWeightG / 1000;
  const propellantKg = propWeightG / 1000;
  const toleranceKg = Math.max(1e-12, 8 * Number.EPSILON * Math.max(totalKg, propellantKg));
  return totalKg <= 1e15 && (propWeightG <= totalWeightG || Math.abs(propellantKg - totalKg) <= toleranceKg);
}

function validateRecuration(bundle) {
  const plainObject = value => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
  if (!plainObject(bundle) || bundle.complete !== true) throw new Error('expected a bundle with complete: true');
  for (const field of ['generated', 'catalogueGenerated']) {
    const date = bundle[field];
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)
      || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
      throw new Error(`${field} must be a real UTC date (YYYY-MM-DD)`);
    }
  }
  if (!plainObject(bundle.curves)) throw new Error('curves must be an object of motor IDs');
  for (const [motorId, files] of Object.entries(bundle.curves)) {
    if (!Array.isArray(files)) throw new Error(`curves.${motorId} must be an array`);
    for (const [index, file] of files.entries()) {
      const where = `curves.${motorId}[${index}]`;
      if (!plainObject(file) || !hasSimFileIdentity(file)) throw new Error(`${where} has invalid simulator-file identity`);
      if (!Array.isArray(file.samples) || !file.samples.every(pair => Array.isArray(pair) && pair.length === 2)) {
        throw new Error(`${where} has invalid samples (expected time and thrust pairs)`);
      }
      const problem = sampleListProblem(file.samples.map(([time, thrust]) => ({ time, thrust })));
      if (problem !== null) throw new Error(`${where} has invalid samples: ${problem}`);
      const { masses, digests } = file;
      if (masses !== undefined && !(plainObject(masses) && Object.values(masses).every(Number.isFinite)
        && usableMotorMasses(masses.totalWeightG, masses.propWeightG))) {
        throw new Error(`${where} (${file.simfileId}) has invalid masses (expected a usable loaded and propellant mass pair in grams)`);
      }
      if (digests !== undefined && !(Array.isArray(digests) && digests.length > 0
        && digests.every(digest => typeof digest === 'string' && /^[0-9a-f]{32}$/.test(digest)))) {
        throw new Error(`${where} has invalid digests (expected a nonempty array of lowercase desktop digests)`);
      }
      if (!hasCurveCurationMetadata(file)) throw new Error(`${where} has invalid fileCreated or preferred metadata`);
    }
    indexSimFiles(files);
  }
}

export function recurate(outPath = OUT) {
  let before, bundle;
  try {
    before = readFileSync(outPath, 'utf8');
    bundle = JSON.parse(before);
    validateRecuration(bundle);
  } catch (error) {
    console.error(`Cannot recurate ${outPath}: ${error.message}. Nothing was written.`);
    return 1;
  }
  const oldFiles = bundle.files;
  const after = JSON.stringify(curateCurveBundle(bundle));
  if (before !== after) atomicWriteFileSync(outPath, after);
  console.log(`${oldFiles} -> ${bundle.files} files, ${Buffer.byteLength(before)} -> ${Buffer.byteLength(after)} bytes`);
  return 0;
}

if (isMain(import.meta.url)) {
  if (process.argv.includes('--recurate')) process.exitCode = recurate();
  else process.exitCode = process.argv.includes('--add-digests') ? await addDigestsMain() : await main();
}
