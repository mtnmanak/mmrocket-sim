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
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { catalogueIdHash } from './fetch-motor-db.mjs';
import { noteField } from '../src/services/noteField.ts';
import { digestMotorFile, hasSingleMotorHeader, motorHeaderMasses } from './motor-digest.mjs';
import { sampleListProblem } from './motor-samples.mjs';
import { hasSimFileIdentity } from './simfile-identity.mjs';
import { hasCurveCurationMetadata, hasTraceableCurveId, isQuarantinedCurveFile, PREFERRED_CURVE_FILES, QUARANTINED_CURVE_FILES, simfileCreatedDate } from '../src/services/curveCuration.mjs';
import { RETRYABLE_STATUSES, ThrustcurveChallengeError, ThrustcurveUnavailableError, thrustcurveFetch } from './thrustcurve-client.mjs';

const API = 'https://www.thrustcurve.org/api/v1';
const HERE = dirname(fileURLToPath(import.meta.url));
const DB = join(HERE, '..', 'src', 'data', 'motors.json');
const OUT = join(HERE, '..', 'src', 'data', 'motorCurves.json');

/** thrustcurve.org accepts a list of motorIds per download; keep batches polite. */
export const BATCH = 50;
const PAUSE_MS = 250;
const motorLabel = m => noteField(`${m.manufacturerAbbrev ?? ''} ${m.designation ?? m.motorId}`.trim());
const preferredOwners = new Map(PREFERRED_CURVE_FILES.map(({ simfileId, motorId }) => [simfileId, motorId]));
const quarantinedOwners = new Map(QUARANTINED_CURVE_FILES.map(({ simfileId, motorId }) => [simfileId.toLowerCase(), motorId]));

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
    if (isQuarantinedCurveFile(f.simfileId)) continue;
    if (malformedHeldIdentity(bundle, f)) throw new Error(MALFORMED_HELD_IDENTITY);
    const compact = checkedCompactFile(bundle, f);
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
  let added = 0, changed = 0, missing = 0, replaced = 0;
  const unverifiable = [];
  for (const [motorId, files] of Object.entries(bundle.curves)) {
    for (const file of files) {
      const { digests: old, fileCreated: _created, preferred: _preferred, ...held } = file;
      const compact = fresh.get(motorId)?.get(file.simfileId);
      if (!compact) { missing++; delete file.digests; continue; }
      const { digests, fileCreated: _freshCreated, preferred: _freshPreferred, ...rest } = compact;
      // A broken raw header may also lose the downloaded masses. In a digest-only
      // pass the held samples and masses stay as they were.
      const comparable = old && !digests && rest.masses === undefined && held.masses !== undefined
        ? { ...rest, masses: held.masses } : rest;
      if (!isDeepStrictEqual(comparable, held)) { changed++; delete file.digests; continue; }
      if (digests) {
        if (!old) added++;
        else if (!isDeepStrictEqual(digests, old)) replaced++;
        file.digests = digests;
      } else if (old) {
        unverifiable.push({ motorId, simfileId: file.simfileId });
      }
    }
  }
  return { added, changed, missing, replaced, unverifiable };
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

function checkedCompactFile(previous, file, onUnusable) {
  const compact = compactFile(file);
  if (!compact && previous && Object.hasOwn(previous.curves, file.motorId)
    && previous.curves[file.motorId].some(held => held.simfileId === file.simfileId)) {
    const message = `download.json returned unusable samples for held simulator file ${noteField(file.simfileId)}`;
    if (!onUnusable) throw new Error(message);
    onUnusable(file.simfileId, message);
  }
  return compact;
}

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
      const results = listed.filter(f => asked.has(f.motorId) && usableFileId(f.simfileId)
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
 * Retry unanswered motors after a mislabelled batch, or if they advertise files
 * but have no held curves.
 * Foreign files are never counted or kept.
 */
export async function fetchCurves(motors, {
  fetchImpl = thrustcurveFetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  log = (s) => process.stdout.write(s),
  previous = null,
  requireHeldDigests = false,
} = {}) {
  const curves = Object.create(null);
  let files = 0, points = 0;
  const failed = [];
  let indeterminate = false;
  const noUsableFile = m => previous && hadCurves(previous, m.motorId)
    ? 'download.json returned no usable file for a motor that had curves'
    : `download.json returned no usable file for a motor with ${m.dataFiles} advertised simulator files`;
  const compactResults = (m, downloaded) => {
    try {
      const own = downloaded.filter(f => !isQuarantinedCurveFile(f.simfileId));
      if (own.some(file => malformedHeldIdentity(previous, file))) throw new Error(MALFORMED_HELD_IDENTITY);
      const problems = [];
      const rejected = new Set();
      const onUnusable = (id, message) => {
        rejected.add(id);
        problems.push(message);
      };
      const usable = own.map(f => checkedCompactFile(previous, f, onUnusable)).filter(Boolean);
      const byId = indexSimFiles(usable);
      // An explicitly withheld file counts toward the upstream total only for
      // its recorded owner. A broken curve with an ID still supplies no coverage.
      const withheld = new Set(downloaded.map(f => f.simfileId).filter(usableFileId).map(id => id.trim().toLowerCase())
        .filter(id => quarantinedOwners.get(id) === m.motorId));
      const short = m.dataFiles > byId.size + withheld.size;
      // Legacy downloads without IDs are accepted only when the catalogue did
      // not advertise a file count for this motor.
      const unkeyed = m.dataFiles > 0 ? [] : usable.filter(file => !usableFileId(file.simfileId));
      const files = [...byId.values(), ...unkeyed];
      if (!files.length) {
        if (!problems.length) {
          if ((previous && hadCurves(previous, m.motorId)) || short) problems.push(noUsableFile(m));
          else log(`  WARNING ${motorLabel(m)}: no usable curve; check simulator-file metadata and samples\n`);
        }
      } else if (previous && hadCurves(previous, m.motorId)) {
        const held = previous.curves[m.motorId];
        const missing = held.filter(file => usableFileId(file.simfileId)
          && !isQuarantinedCurveFile(file.simfileId) && !byId.has(file.simfileId) && !rejected.has(file.simfileId));
        if (requireHeldDigests) {
          const lost = held.filter(file => file.digests?.length
            && byId.has(file.simfileId) && !byId.get(file.simfileId).digests);
          if (lost.length) problems.push(`${lost.length} held simulator file(s) lost usable raw digest evidence: `
            + lost.map(file => noteField(file.simfileId)).join(', '));
        }
        if (missing.length) {
          problems.push(`${missing.length} held simulator file(s) missing: `
            + missing.map(file => noteField(file.simfileId)).join(', ')
            + '. If upstream withdrew or replaced them, refresh locally with --allow-partial, then without it, and bring the result to main');
        }
        const changedSamples = held.filter(file => {
          const fresh = byId.get(file.simfileId);
          return fresh?.digests?.length && isDeepStrictEqual(fresh.digests, file.digests)
            && !isDeepStrictEqual(fresh.samples, file.samples);
        });
        if (changedSamples.length) {
          problems.push('samples changed under an unchanged raw file: '
            + changedSamples.map(file => noteField(file.simfileId)).join(', '));
        }
      }
      if (files.length && short) {
        log(`  WARNING ${motorLabel(m)}: download.json returned fewer simulator files than the ${m.dataFiles} listed\n`);
      }
      if (problems.length) failed.push(`${motorLabel(m)}: ${problems.join('; ')}`);
      return files.map(compact => [m.motorId, compact]);
    } catch (error) {
      indeterminate = true;
      failed.push(`${motorLabel(m)}: ${error.message}`);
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
        // scripts/check-upstream.mjs. The weekly refresh sends 24 batches to
        // this volunteer-run service, plus one request for each unanswered
        // motor that advertises files and has no curve yet (one of 82 motors
        // without curves in the 21 December 2026 catalogue).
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
    const advertised = new Set(batch.filter(m => m.dataFiles > 0).map(m => m.motorId));
    const foreign = listed.some(f => !asked.has(f.motorId));
    const answered = new Map();
    for (const f of listed) {
      if (!asked.has(f.motorId) || (isQuarantinedCurveFile(f.simfileId) && !advertised.has(f.motorId))) continue;
      if (!answered.has(f.motorId)) answered.set(f.motorId, []);
      answered.get(f.motorId).push(f);
    }
    const usable = [];
    for (const m of batch) {
      const own = answered.get(m.motorId);
      if (own) usable.push(...compactResults(m, own));
    }
    const unanswered = batch.filter(m => !answered.has(m.motorId));
    for (const m of unanswered) {
      const held = previous && hadCurves(previous, m.motorId);
      const newAdvertisedMotor = !held && advertised.has(m.motorId);
      if (foreign || newAdvertisedMotor) {
        // Confirm the empty answer for this motor with the same pause and validation.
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
            if (held) throw new Error('individual retry returned no files for a motor that had curves');
            const detail = newAdvertisedMotor ? ` (${m.dataFiles} advertised simulator files)` : '';
            log(`  WARNING ${motorLabel(m)}: no published curve; individual retry returned no files${detail}\n`);
            continue;
          }
          const own = retryFiles.filter(f => f.motorId === m.motorId);
          if (!own.length) throw new Error('download.json returned no usable file for the requested motor after individual retry');
          usable.push(...compactResults(m, own));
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
      } else if (held) {
        failed.push(`${motorLabel(m)}: ${noUsableFile(m)}`);
      }
    }
    for (const [motorId, compact] of usable) {
      (curves[motorId] ??= []).push(compact);
      files++;
      points += compact.samples.length;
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
  allowPartial = false,
} = {}) {
  const db = JSON.parse(readFileSync(dbPath, 'utf8'));
  const motors = (db.motors ?? []).map(m => ({ ...m, dataFiles: Object.hasOwn(db.advertisedSimulatorFiles ?? {}, m.motorId)
    ? db.advertisedSimulatorFiles[m.motorId] : m.dataFiles }));
  if (!motors.length) throw new Error(`${dbPath} has no motors — run fetch-motor-db.mjs first`);
  if (db.catalogueIdSha256 !== undefined && db.catalogueIdSha256 !== catalogueIdHash(motors)) {
    throw new Error(`${dbPath} has an invalid motor ID stamp. Regenerate it with fetch-motor-db.mjs first.`);
  }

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
  const got = await fetchCurves(motors, { fetchImpl, sleep, log, previous, requireHeldDigests: true });
  const { curves, files, points, failed } = got;
  if (failed.length) {
    console.log(`  ${failed.length} motors FAILED to fetch:`);
    for (const failure of failed) console.log(`     ${failure}`);
    if (got.indeterminate) {
      console.error(`Nothing was written; ${outPath} is as it was. Resolve the simulator-file evidence errors and re-run.`);
      return 1;
    }
    if (!allowPartial) {
      console.error(`Nothing was written; ${outPath} is as it was. Re-run, or pass --allow-partial `
        + 'only after confirming withdrawal, to write a bundle without them. '
        + 'Run again WITHOUT --allow-partial before publishing to produce a complete bundle.');
      return 1;
    }
    console.warn(`--allow-partial: writing an incomplete bundle; ${failed.length} motors had download failures. `
      + 'Run again WITHOUT --allow-partial before publishing to produce a complete bundle; confirm withdrawal first.');
  }

  const doc = curvesDocument(got, db.generated, new Date().toISOString().slice(0, 10));
  if (db.catalogueIdSha256 !== undefined) doc.catalogueIdSha256 = db.catalogueIdSha256;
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
  console.log('Before merging a motor refresh, regenerate local nozzle and AeroTech delay data with build-nozzle-db.mjs and extract-aerotech-delays.py.');
  return 0;
}

/**
 * `--add-digests`: download every bundled motor's files again and run
 * addDigests over the bundle on disk. Exit 1, writing nothing, if a batch
 * fails (the same rule as a refresh).
 */
export async function addDigestsMain({ dbPath = DB, outPath = OUT, fetchImpl = thrustcurveFetch, sleep, log } = {}) {
  const bundle = JSON.parse(readFileSync(outPath, 'utf8'));
  const catalogue = JSON.parse(readFileSync(dbPath, 'utf8'));
  const byId = new Map(catalogue.motors.map(m => [m.motorId, m]));
  const motors = Object.keys(bundle.curves).map(motorId => byId.get(motorId) ?? { motorId, designation: motorId });
  const got = await fetchCurves(motors, { fetchImpl, sleep, log, previous: bundle });
  if (got.failed.length) {
    console.error(`${got.failed.length} motors failed to download; nothing was written.\n${got.failed.join('\n')}`);
    return 1;
  }
  let counts;
  try { counts = applyDigests(bundle, got.curves); }
  catch (error) {
    console.error(`${error.message}; nothing was written.`);
    return 1;
  }
  atomicWriteFileSync(outPath, JSON.stringify(bundle));
  console.log(`Wrote ${outPath}: ${counts.added} digests added, ${counts.replaced} replaced, ${counts.unverifiable.length} held `
    + `without a usable new digest; ${counts.changed} files revised upstream and ${counts.missing} no longer downloadable.`);
  for (const { motorId, simfileId } of counts.unverifiable) {
    console.warn(`Kept digest for ${motorLabel(byId.get(motorId) ?? { motorId })}/${noteField(simfileId ?? '')}: raw evidence unusable.`);
  }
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

export async function cli(argv = process.argv.slice(2), actions = { recurate, addDigestsMain, main }) {
  const { values } = parseArgs({ args: argv, options: {
    recurate: { type: 'boolean' }, 'add-digests': { type: 'boolean' }, 'allow-partial': { type: 'boolean' },
  } });
  if (Object.keys(values).length > 1) throw new Error('Choose one of --recurate, --add-digests or --allow-partial');
  if (values.recurate) return actions.recurate();
  if (values['add-digests']) return actions.addDigestsMain();
  return actions.main({ allowPartial: values['allow-partial'] ?? false });
}

if (isMain(import.meta.url)) process.exitCode = await cli();
