/**
 * Offline planning, S3 upload, and public verification of the
 * curated catalogue. No fetch or child command runs when this module is imported.
 * plan --motors <file> --curves <file> --previous <manifest|none> --out <dir>
 *      --source-run-id <id> --fetched-at <artifact created_at> --source-attempt <n> --commit <sha>
 *      [--previous-motors <file>] [--previous-curves <file>] [--inputs <inputs.json>] [--summary <file>]
 * freeze --motors <file> --curves <file> --out <dir> (before dependency installation)
 * upload --plan <dir> | verify --base <public URL> --plan <dir>
 * For the exact id diff, plan reads --previous-motors/--previous-curves if supplied,
 * otherwise downloads and hash-checks the previous files from the public URL.
 * Commit provenance prefers --commit, then GITHUB_SHA, then local git rev-parse HEAD.
 * Plan joins the nozzle snapshot from that commit, even in a different checkout.
 * Manifest retention: keep current, the previous current (rollback), and every
 * id in the live manifest's retainedSnapshotIds (explicit released-reader pins).
 * App readers select current; saved overlays hold their own paths and hashes,
 * so they do not look up old ids in the manifest. The API uses its bundled
 * files; Motor Dashboard's curated-copy reader likewise selects current.
 * Immutable snapshot objects are NEVER deleted: old self-contained references
 * remain usable. Before releasing a reader that looks up a historical id, add
 * that id to retainedSnapshotIds; never remove a pin a released reader may use.
 * Refuse a manifest above the readers' 256 KiB limit rather than dropping pins.
 * catalogue-limits.mjs decides whether the owner is asked before the upload.
 */
import { isMain } from '../../../scripts/is-main.mjs';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, appendFileSync } from 'node:fs';
import { atomicWriteFileSync as writeFileSync } from './atomic-write.mjs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { hasSimFileIdentity } from './simfile-identity.mjs';
import { curveFileIdentity, curveFileMultiset, diffCurveFiles } from './curve-file-diff.mjs';
import { publicationReview, reviewSummary } from './catalogue-limits.mjs';
import { projectNozzleRow } from '../src/services/nozzleProjection.mjs';
import { catalogueIdsMatch } from './fetch-motor-db.mjs';
import { noteField } from '../src/services/noteField.ts';
import { hasCurveCurationMetadata, hasTraceableCurveId, isQuarantinedCurveFile, QUARANTINED_CURVE_FILES } from '../src/services/curveCuration.mjs';
import { DEFAULT_MAX_JSON_BYTES, getBytesCapped } from '../src/services/net.ts';

const THRUSTCURVE_SOURCE = 'thrustcurve.org API v1, curated by MMRocket Sim (github.com/mtnmanak/mmrocket-sim)';
const NOZZLE_SOURCE = 'nozzle data curated by MMRocket Sim uses Mountain Man Rockets\' own caliper measurements for blocks with exitSource "measured" and manufacturer documents for all other blocks';
const SOURCE = `${THRUSTCURVE_SOURCE}; ${NOZZLE_SOURCE}`;
const CONTENT_TYPE = 'application/json; charset=utf-8';
const IMMUTABLE = 'public, max-age=31536000, immutable';
const MANIFEST_CACHE = 'public, max-age=300';
const BUCKET = 'mmr-motor-catalogue';
const REQUEST_TIMEOUT_MS = 30_000;
const PUBLIC_BASE = 'https://catalogue.mountainmanrockets.com/';
const APP_ORIGIN = 'https://mmrsim.mountainmanrockets.com';
const NOZZLE_PATH = 'packages/app/src/data/nozzles.json';
const run = (command, args, options) => spawnSync(command, args, { ...options, encoding: 'utf8' });
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const publicBytes = async (url, maxBytes, fetchImpl, cache) => Buffer.from(await getBytesCapped(url, {
  maxBytes, fetchImpl, cache, timeoutMs: REQUEST_TIMEOUT_MS,
}));

async function verifiedPublicBytes(url, maxBytes, fetchImpl, expectedCache, cache) {
  let headers;
  const bytes = await publicBytes(url, maxBytes, async (address, init) => {
    const response = await fetchImpl(address, { ...init, headers: { Origin: APP_ORIGIN } });
    headers = response.headers;
    return response;
  }, cache);
  const origin = headers?.get('access-control-allow-origin');
  if (origin !== APP_ORIGIN && origin !== '*') throw new Error(`Access-Control-Allow-Origin does not allow ${APP_ORIGIN}`);
  const policy = value => (value ?? '').toLowerCase().split(',').map(part => part.trim()).sort();
  if (!isDeepStrictEqual(policy(headers?.get('cache-control')), policy(expectedCache))) {
    throw new Error(`Cache-Control must serve ${expectedCache}`);
  }
  return bytes;
}
// Match catalogueClient.ts. Measured as UTF-8 bytes, before JSON parsing.
export const SNAPSHOT_MAX_BYTES = { motors: 4 * 1024 * 1024, curves: 8 * 1024 * 1024 };
function checkSnapshotSize(kind, bytes) {
  const limit = SNAPSHOT_MAX_BYTES[kind];
  if (Buffer.byteLength(bytes) > limit) throw new Error(`${kind} snapshot exceeds browser size limit (${limit} bytes)`);
}
const jsonBytes = (value) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
const date = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const snapshotId = (id) => typeof id === 'string' && /^\d{4}-\d{2}-\d{2}(?:\.[2-9]|\.[1-9]\d+)?$/.test(id)
  && date(id.slice(0, 10));
const integer = (n) => Number.isSafeInteger(n) && n >= 0;
const timestamp = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(s)
  && date(s.slice(0, 10)) && Number.isFinite(Date.parse(s));
export const checkedTimestamp = (s) => timestamp(s)
  && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(s);
const runId = (s) => typeof s === 'string' && /^[1-9]\d*$/.test(s);
const commitId = (s) => /^[0-9a-f]{40}$/.test(s ?? '');
const currentEntry = (manifest) => manifest?.snapshots.find((s) => s.id === manifest.current);
const withoutPublishedAt = ({ publishedAt: _publishedAt, ...entry }) => entry;
const withId = (entry, id) => ({ ...entry, id,
  motors: { ...entry.motors, path: `v1/${id}/motors.json` },
  curves: { ...entry.curves, path: `v1/${id}/motorCurves.json` } });
function assertNewer(entry, live) {
  const current = currentEntry(live);
  // Legacy dates cannot establish which same-day fetch was newer. Compare both
  // generated dates conservatively until a precise fetchedAt is published.
  const stale = current && (current.fetchedAt
    ? Date.parse(entry.fetchedAt) <= Date.parse(current.fetchedAt)
    : entry.motors.generated <= current.motors.generated);
  if (stale || (checkedTimestamp(live?.checkedAt) && Date.parse(entry.fetchedAt) <= Date.parse(live.checkedAt))) {
    throw new Error(`Input fetchedAt ${entry.fetchedAt} is not newer than live ${current.id} (${current.fetchedAt ?? current.motors.generated}); re-run the refresh`);
  }
}
const digest = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const canonical = (v) => Array.isArray(v) ? v.map(canonical)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v;

// Plan-time comparison only: retain full content, including duplicate identities,
// but ignore each motor's file order. Published bytes and manifest hashes stay exact.
export function unorderedCurveContentHash(bytes) {
  const doc = JSON.parse(Buffer.from(bytes).toString('utf8'));
  const curves = Object.fromEntries(Object.entries(doc.curves).map(([id, files]) => [id,
    curveFileMultiset(files)]));
  return contentHash(jsonBytes({ ...doc, curves }));
}

// Root generation dates and refresh bookkeeping do not trigger publication.
// A motor's updatedOn and the nested nozzleData dates are source data.
export function contentHash(bytes) {
  const { generated: _generated, catalogueGenerated: _catalogueGenerated, catalogueIdSha256: _catalogueIdSha256,
    advertisedSimulatorFiles: _advertisedSimulatorFiles, ...content } = JSON.parse(Buffer.from(bytes).toString('utf8'));
  return hash(JSON.stringify(canonical(content)));
}

// At 2×, two Cesaroni motors with concordant certified burn time and impulse
// also qualify. At 3× only the clear peak outlier, Contrail I747-HP, qualifies.
const CURVE_PEAK_RATIO = 3;

function dataConflicts(row, files) {
  const { avgThrustN, maxThrustN } = row;
  const conflicts = [];
  if (Number.isFinite(avgThrustN) && Number.isFinite(maxThrustN) && avgThrustN > maxThrustN) {
    conflicts.push({ code: 'AVG_ABOVE_MAX', text: `The record lists ${avgThrustN} N average thrust and ${maxThrustN} N maximum thrust.` });
  }
  if (Number.isFinite(maxThrustN) && maxThrustN > 0) {
    const peaks = [];
    for (const { simfileId, samples } of files) {
      if (!Array.isArray(samples)) continue;
      const peak = samples.reduce((max, point) => Number.isFinite(point?.[1]) ? Math.max(max, point[1]) : max, 0);
      if (peak > CURVE_PEAK_RATIO * maxThrustN) {
        peaks.push({ code: 'CURVE_PEAK_ABOVE_MAX', ...(simfileId === undefined ? {} : { simfileId }),
          text: `The curve peaks at ${peak} N against the record's ${maxThrustN} N maximum thrust.` });
      }
    }
    conflicts.push(...peaks.sort((a, b) => (a.simfileId ?? '').localeCompare(b.simfileId ?? '') || a.text.localeCompare(b.text)));
  }
  for (const { motorId, simfileId, reason } of QUARANTINED_CURVE_FILES) {
    if (row.motorId === motorId) conflicts.push({ code: 'CURVE_QUARANTINED', simfileId,
      text: `Withheld simulator file ${simfileId} because ${reason}.` });
  }
  return conflicts;
}

export function nozzleCasingDiffers(motor, nozzle) {
  return Number.isFinite(motor?.diameter) && Number.isFinite(nozzle?.casingDiameterMm)
    && motor.diameter !== nozzle.casingDiameterMm;
}

const lokiCaseKey = value => typeof value === 'string' ? value.trim().toLowerCase().replace(/\s*[/-]\s*/g, '/') : '';

export function nozzleCaseDiffers(motor, nozzle) {
  if (!motor || nozzle?.exitSource !== 'loki-case-table') return false;
  const currentCase = lokiCaseKey(motor.caseInfo);
  return !currentCase || currentCase !== lokiCaseKey(nozzle.caseFamily);
}

/** Attach public nozzle data and known record/curve conflicts before planning. */
export function joinCatalogueNozzles(motorsBytes, nozzles, curvesBytes) {
  checkSnapshotSize('motors', motorsBytes);
  const motors = JSON.parse(Buffer.from(motorsBytes).toString('utf8'));
  if (!Array.isArray(motors?.motors)) throw new Error('Invalid catalogue motor list');
  if (!Array.isArray(nozzles?.motors) || !date(nozzles.generated) || !date(nozzles.catalogueGenerated)
    || typeof nozzles.source !== 'string' || typeof nozzles.rule !== 'string') throw new Error('Invalid committed nozzle snapshot');
  const { generated, catalogueGenerated, source, rule } = nozzles;
  const ids = new Set(motors.motors.map(row => row.motorId));
  const byId = new Map();
  let unusedNozzleRows = 0;
  for (const row of nozzles.motors) {
    if (!row.motorId) continue;
    if (!ids.has(row.motorId)) {
      unusedNozzleRows++;
      continue;
    }
    const { motorId, ...nozzle } = projectNozzleRow(row);
    byId.set(motorId, nozzle);
  }
  const curves = curvesBytes === undefined ? {} : JSON.parse(Buffer.from(curvesBytes).toString('utf8'))?.curves;
  let count = 0;
  const nozzleDiameterConflicts = [];
  const nozzleCaseConflicts = [];
  const rows = motors.motors.map(row => {
    let nozzle = byId.get(row.motorId);
    const diameterDiffers = nozzleCasingDiffers(row, nozzle);
    if (diameterDiffers || nozzleCaseDiffers(row, nozzle)) {
      const name = noteField(`${row.manufacturerAbbrev ?? row.manufacturer ?? ''} ${row.designation ?? ''} (${row.motorId})`.trim(), 160);
      if (diameterDiffers) nozzleDiameterConflicts.push(`${name} lists ${row.diameter} mm with a ${nozzle.casingDiameterMm} mm nozzle casing`);
      else nozzleCaseConflicts.push(`${name} lists case ${noteField(row.caseInfo || '(unknown)')} with a nozzle inferred for ${noteField(nozzle.caseFamily || '(unknown)')}`);
      nozzle = undefined;
    }
    const files = curves && Object.hasOwn(curves, row.motorId) ? curves[row.motorId] : undefined;
    const conflicts = dataConflicts(row, Array.isArray(files)
      ? files.filter(file => hasSimFileIdentity(file) && hasTraceableCurveId(row.motorId, file.simfileId)
        && !isQuarantinedCurveFile(file.simfileId)) : []);
    if (nozzle) count++;
    return { ...row, ...(nozzle ? { nozzle } : {}), ...(conflicts.length ? { dataConflicts: conflicts } : {}) };
  });
  // A single mismatch can be withheld and reviewed. Multiple mismatches suggest a stale join.
  const conflicts = [...nozzleDiameterConflicts, ...nozzleCaseConflicts];
  if (conflicts.length > 1) {
    const label = nozzleCaseConflicts.length ? 'nozzle casing' : 'nozzle casing diameter';
    throw new Error(`${conflicts.length} ${label} conflicts; rebuild the nozzle database:\n${conflicts.join('\n')}`);
  }
  return { motorsBytes: Buffer.from(JSON.stringify({ ...motors,
    source: `${motors.source ?? THRUSTCURVE_SOURCE}; ${NOZZLE_SOURCE}`,
    ...(Array.isArray(motors.fields) ? { fields: [...motors.fields, 'nozzle', 'dataConflicts'] } : {}),
    nozzleData: { generated, catalogueGenerated, source, rule, count }, motors: rows,
  })), unusedNozzleRows, nozzleDiameterConflicts, nozzleCaseConflicts };
}

/** Freeze the two builtin-only fetchers' output before npm can execute dependencies. */
export function freezeInputs({ motorsBytes, curvesBytes }, dir) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'motors-full.json'), motorsBytes);
  writeFileSync(join(dir, 'motorCurves.json'), curvesBytes);
  writeFileSync(join(dir, 'inputs.json'), jsonBytes({ schema: 1,
    motors: hash(motorsBytes), curves: hash(curvesBytes) }));
}

export function validateInputs(file, { motorsBytes, curvesBytes }) {
  const inputs = JSON.parse(readFileSync(file, 'utf8'));
  if (inputs.schema !== 1 || inputs.motors !== hash(motorsBytes) || inputs.curves !== hash(curvesBytes)) {
    throw new Error('Catalogue input artifact sha256 mismatch');
  }
}

/** Fail closed on future schemas and malformed history; never silently discard it. */
export function validatePreviousManifest(manifest) {
  if (manifest === undefined) return;
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error('Invalid previous manifest object');
  if (manifest.schema !== 1) throw new Error(`Unknown previous manifest schema: ${manifest.schema}`);
  if (!Array.isArray(manifest.snapshots) || !manifest.snapshots.length
    || !snapshotId(manifest.current)) throw new Error('Invalid previous manifest history/current');
  const ids = new Set();
  for (const entry of manifest.snapshots) {
    if (!snapshotId(entry.id) || ids.has(entry.id)) throw new Error('Invalid or duplicate previous snapshot id');
    ids.add(entry.id);
    if ((entry.fetchedAt !== undefined && !timestamp(entry.fetchedAt))
      || (entry.sourceAttempt !== undefined && !runId(entry.sourceAttempt))
      || (entry.sourceRunId !== undefined && !runId(entry.sourceRunId))) throw new Error('Invalid snapshot fetch provenance');
    for (const [kind, file] of [['motors', 'motors.json'], ['curves', 'motorCurves.json']]) {
      const meta = entry[kind];
      if (!meta || meta.path !== `v1/${entry.id}/${file}` || !integer(meta.bytes)
        || !digest(meta.sha256) || (meta.contentSha256 !== undefined && !digest(meta.contentSha256)) || !date(meta.generated)) {
        throw new Error(`Invalid previous snapshot ${kind} metadata: ${entry.id}`);
      }
    }
    if (!integer(entry.motors.count) || !integer(entry.curves.motors) || !integer(entry.curves.files)
      || entry.curves.catalogueGenerated !== entry.motors.generated) {
      throw new Error(`Invalid previous snapshot counts/dates: ${entry.id}`);
    }
  }
  if (!ids.has(manifest.current)) throw new Error('Previous current snapshot is missing from history');
  if (manifest.retainedSnapshotIds !== undefined && (!Array.isArray(manifest.retainedSnapshotIds)
    || manifest.retainedSnapshotIds.some(id => !ids.has(id)))) throw new Error('Invalid retained snapshot ids');
}

/** Plan immutable files and ONE entry, never an authoritative future manifest. */
export function planPublication({ motorsBytes, curvesBytes, previousManifest, previousManifestBytes,
  previousMotorsBytes, previousCurvesBytes, previousSnapshotUnavailable = false, commit, sourceRunId, fetchedAt, sourceAttempt }) {
  checkSnapshotSize('motors', motorsBytes);
  checkSnapshotSize('curves', curvesBytes);
  validatePreviousManifest(previousManifest);
  if (!runId(sourceRunId) || !checkedTimestamp(fetchedAt)) throw new Error('Valid sourceRunId and fetchedAt are required (UTC ending in Z)');
  if (!commitId(commit)) throw new Error('A valid 40-hex commit is required');
  if (sourceAttempt !== undefined && !runId(String(sourceAttempt))) throw new Error('Invalid source attempt');
  const motors = JSON.parse(Buffer.from(motorsBytes).toString('utf8'));
  const curves = JSON.parse(Buffer.from(curvesBytes).toString('utf8'));
  if (curves.catalogueGenerated !== motors.generated) {
    throw new Error('Pair mismatch: curves.catalogueGenerated must equal motors.generated');
  }
  if (!date(motors.generated) || !date(curves.generated) || !Array.isArray(motors.motors)
    || !motors.motors.length || motors.count !== motors.motors.length
    || !curves.curves || Array.isArray(curves.curves) || typeof curves.curves !== 'object'
    || curves.complete !== true || !integer(curves.motors) || !integer(curves.files)
    || Object.keys(curves.curves).length !== curves.motors
    || !Object.values(curves.curves).every(Array.isArray)
    || Object.values(curves.curves).reduce((n, files) => n + files.length, 0) !== curves.files) {
    throw new Error('Invalid catalogue/curve dates, counts, or incomplete curve bundle. '
      + 'For a partial recovery baseline, confirm withdrawal first. Run again WITHOUT --allow-partial before publishing '
      + 'to produce a complete bundle with fetch-motor-curves.mjs; then create a new publication plan.');
  }
  if (!Object.entries(curves.curves).every(([id, files]) => files.every(file => hasSimFileIdentity(file)
    && hasTraceableCurveId(id, file.simfileId) && hasCurveCurationMetadata(file)))) {
    throw new Error('Invalid simulator-file metadata in curve bundle.');
  }
  if (Object.values(curves.curves).some(files => files.some(file => isQuarantinedCurveFile(file.simfileId)))) {
    throw new Error('Quarantined simulator file in curve bundle. Recurate before publishing.');
  }
  if (motors.motors.some(m => m.delayAdjustable !== undefined && typeof m.delayAdjustable !== 'boolean')) {
    throw new Error('Invalid catalogue delayAdjustable. Expected a boolean when supplied.');
  }
  const ids = new Set(motors.motors.map((m) => m.motorId));
  if (!catalogueIdsMatch(motors, curves)) throw new Error('Pair mismatch: catalogue motor IDs differ from the curve bundle stamp');
  if (Object.keys(curves.curves).some((id) => !ids.has(id))) throw new Error('Pair mismatch: curve motor id absent from catalogue rows');
  const motorsHash = hash(motorsBytes), curvesHash = hash(curvesBytes);
  const current = previousManifest?.snapshots.find((s) => s.id === previousManifest.current);
  const baseManifestSha256 = previousManifest === undefined ? 'absent' : hash(previousManifestBytes ?? jsonBytes(previousManifest));
  if (previousManifestBytes && !isDeepStrictEqual(JSON.parse(Buffer.from(previousManifestBytes).toString('utf8')), previousManifest)) {
    throw new Error('Previous manifest bytes differ from parsed manifest');
  }
  const contentMatches = (kind, next, previous) => {
    if (!current) return false;
    const meta = current[kind];
    if (previous && hash(previous) !== meta.sha256) throw new Error(`Previous ${kind} sha256 mismatch`);
    return meta.sha256 === hash(next) || (meta.contentSha256 ?? (previous && contentHash(previous))) === contentHash(next);
  };
  let fileOrderOnlyMotors = 0;
  const curvesMatch = () => {
    if (contentMatches('curves', curvesBytes, previousCurvesBytes)) return true;
    // The recorded contentSha256 remains order-sensitive. Only verified prior
    // bytes can establish that a mismatch is entirely within-motor file order.
    if (!previousCurvesBytes || unorderedCurveContentHash(previousCurvesBytes) !== unorderedCurveContentHash(curvesBytes)) return false;
    const before = JSON.parse(Buffer.from(previousCurvesBytes).toString('utf8')).curves;
    fileOrderOnlyMotors = Object.keys(curves.curves).filter(id => !isDeepStrictEqual(before[id], curves.curves[id])).length;
    return true;
  };
  // A missing/corrupt current object needs an approved repair even if its recorded
  // content hash matches. Otherwise every later refresh would skip that repair.
  if (!previousSnapshotUnavailable && contentMatches('motors', motorsBytes, previousMotorsBytes) && curvesMatch()) {
    if (Date.parse(fetchedAt) < Date.parse(motors.generated)) throw new Error('Checked date predates motor data');
    const lastCheck = Math.max(Date.parse(current.fetchedAt ?? current.motors.generated),
      checkedTimestamp(previousManifest.checkedAt) ? Date.parse(previousManifest.checkedAt) : 0);
    return { liveEntry: current, changed: false, checkedUpdate: Date.parse(fetchedAt) > lastCheck,
      snapshotId: current.id, baseManifestSha256, entry: current, uploads: [],
      ...(fileOrderOnlyMotors ? { fileOrderOnlyMotors } : {}),
      input: { commit, sourceRunId, fetchedAt, sourceAttempt },
      alreadyPublished: current.sourceRunId === sourceRunId && current.motors.sha256 === motorsHash && current.curves.sha256 === curvesHash };
  }
  assertNewer({ fetchedAt, motors }, previousManifest);
  if (Date.parse(fetchedAt) < Date.parse(motors.generated)) throw new Error('Checked date predates motor data');
  const used = new Set(previousManifest?.snapshots.map((s) => s.id));
  let id = motors.generated;
  // Earlier same-day IDs may have been pruned while their immutable objects remain.
  let suffix = 1;
  for (const prior of used) {
    if (prior.slice(0, 10) === motors.generated) suffix = Math.max(suffix, Number(prior.split('.')[1] ?? 1) + 1);
  }
  if (suffix > 1) id = `${motors.generated}.${suffix}`;
  const entry = {
    id, commit, sourceRunId, fetchedAt, ...(sourceAttempt === undefined ? {} : { sourceAttempt: String(sourceAttempt) }),
    motors: { path: `v1/${id}/motors.json`, bytes: Buffer.byteLength(motorsBytes), sha256: motorsHash,
      contentSha256: contentHash(motorsBytes), count: motors.count, generated: motors.generated },
    curves: { path: `v1/${id}/motorCurves.json`, bytes: Buffer.byteLength(curvesBytes), sha256: curvesHash,
      contentSha256: contentHash(curvesBytes),
      motors: curves.motors, files: curves.files, generated: curves.generated, catalogueGenerated: curves.catalogueGenerated },
  };
  return { liveEntry: current, changed: true, snapshotId: id, baseManifestSha256, entry, uploads: [
    { key: entry.motors.path, bytes: Buffer.from(motorsBytes), contentType: CONTENT_TYPE, cacheControl: IMMUTABLE },
    { key: entry.curves.path, bytes: Buffer.from(curvesBytes), contentType: CONTENT_TYPE, cacheControl: IMMUTABLE },
  ] };
}

/** Exact full-row and simulator-file diffs for the approval, with missing evidence explicit. */
export function publicationSummary(plan, { motorsBytes, curvesBytes, previousMotorsBytes, previousCurvesBytes,
  unavailable = [], hasPrevious = false, nozzleJoin } = {}) {
  const entry = plan.entry;
  const before = previousMotorsBytes ? JSON.parse(Buffer.from(previousMotorsBytes).toString('utf8')).motors : [];
  const { motors: after, nozzleData } = JSON.parse(Buffer.from(motorsBytes).toString('utf8'));
  const priorRows = new Map(before.map((m) => [m.motorId, m]));
  const rows = new Map(after.map((m) => [m.motorId, m]));
  const added = [...rows.keys()].filter((id) => !priorRows.has(id));
  const removed = [...priorRows.keys()].filter((id) => !rows.has(id));
  const changed = [...rows.keys()].filter((id) => priorRows.has(id) && !isDeepStrictEqual(priorRows.get(id), rows.get(id)));
  const priorCurves = previousCurvesBytes ? JSON.parse(Buffer.from(previousCurvesBytes).toString('utf8')).curves : {};
  const curves = JSON.parse(Buffer.from(curvesBytes).toString('utf8')).curves;
  const curveChanges = [], fileSets = [], samples = [], other = [], fileAdded = [], fileRemoved = [];
  for (const id of new Set([...Object.keys(priorCurves), ...Object.keys(curves)])) {
    const summaryKey = (file) => typeof file?.simfileId === 'string' && file.simfileId !== '' ? file.simfileId : curveFileIdentity(file);
    const { added: addedFiles, removed: removedFiles, revised, samplesChanged: sampleChange } = diffCurveFiles(
      Object.hasOwn(priorCurves, id) ? priorCurves[id] : [], Object.hasOwn(curves, id) ? curves[id] : []);
    const anyChange = addedFiles.length || removedFiles.length || revised;
    if (anyChange) curveChanges.push(id);
    if (addedFiles.length || removedFiles.length) fileSets.push(id);
    if (sampleChange) samples.push(id);
    if (anyChange && !sampleChange && !addedFiles.length && !removedFiles.length) other.push(id);
    fileAdded.push(...addedFiles.map((file) => `${id}/${summaryKey(file)}`));
    fileRemoved.push(...removedFiles.map((file) => `${id}/${summaryKey(file)}`));
  }
  const rowCount = hasPrevious && !previousMotorsBytes ? 'UNAVAILABLE' : added.length + removed.length + changed.length;
  const curveCount = hasPrevious && !previousCurvesBytes ? 'UNAVAILABLE' : curveChanges.length;
  const priorEntry = plan.liveEntry;
  const contentState = (kind, next, previous) => {
    const oldHash = previous ? contentHash(previous) : priorEntry?.[kind].contentSha256;
    return !hasPrevious ? 'new' : !oldHash ? 'unknown' : oldHash === contentHash(next) ? 'unchanged' : 'changed';
  };
  const motorContent = contentState('motors', motorsBytes, previousMotorsBytes);
  const curveContent = contentState('curves', curvesBytes, previousCurvesBytes);
  const identicalBytes = (previousMotorsBytes ? hash(previousMotorsBytes) : priorEntry?.motors.sha256) === hash(motorsBytes)
    && (previousCurvesBytes ? hash(previousCurvesBytes) : priorEntry?.curves.sha256) === hash(curvesBytes);
  const datesOnly = !hasPrevious ? 'no' : [motorContent, curveContent].includes('unknown') ? 'unknown'
    : motorContent === 'unchanged' && curveContent === 'unchanged' ? identicalBytes ? 'n/a (identical bytes)' : 'yes' : 'no';
  const otherContent = [];
  for (const [kind, next, previous, payload] of [['motors', motorsBytes, previousMotorsBytes, 'motors'],
    ['curves', curvesBytes, previousCurvesBytes, 'curves']]) {
    if (!previous) continue;
    const beforeDoc = JSON.parse(Buffer.from(previous)), afterDoc = JSON.parse(Buffer.from(next));
    const keys = new Set([...Object.keys(beforeDoc), ...Object.keys(afterDoc)]);
    const roots = [...keys].filter((key) => !['generated', 'catalogueGenerated', 'catalogueIdSha256', 'advertisedSimulatorFiles', payload].includes(key)
      && !isDeepStrictEqual(beforeDoc[key], afterDoc[key]));
    if (roots.length) otherContent.push(`${kind} root fields: ${roots.join(', ')}`);
    const order = (doc) => kind === 'motors' ? doc.motors.map((row) => row.motorId)
      : Object.fromEntries(Object.entries(doc.curves).map(([id, files]) => [id, files.map(curveFileIdentity).sort()]));
    if (!isDeepStrictEqual(order(beforeDoc), order(afterDoc))) otherContent.push(`${kind} row/file identity or array order`);
  }
  const source = plan.input ?? entry;
  const repo = 'mtnmanak/mmrocket-sim';
  const lines = [
    `Source: [refresh run ${source.sourceRunId}](https://github.com/${repo}/actions/runs/${source.sourceRunId}) (artifact attempt ${source.sourceAttempt ?? 'unknown (legacy)'}).`,
    `Commit: [${source.commit.slice(0, 7)}](https://github.com/${repo}/commit/${source.commit}).`,
    `Artifact created_at: ${source.fetchedAt}.`,
    `LIVE snapshot: ${priorEntry?.id ?? 'none'}; fetched: ${priorEntry?.fetchedAt ?? priorEntry?.motors.generated ?? 'n/a (legacy/first)'}.`,
    ...(plan.changed ? [`NEW snapshot: ${plan.snapshotId}; fetched: ${entry.fetchedAt}.`,
      'The final snapshot id may gain a suffix at upload time if an orphan occupies this id.']
      : [plan.alreadyPublished ? `already published as ${plan.snapshotId}` : `No content change; keeping live snapshot ${plan.snapshotId}.`]),
    ...(!plan.changed && plan.fileOrderOnlyMotors ? [`Only curve file order changed for ${plan.fileOrderOnlyMotors} motor${plan.fileOrderOnlyMotors === 1 ? '' : 's'}; nothing is published.`] : []),
    ...(plan.checkedUpdate ? [`Record checked ${source.fetchedAt} (run ${source.sourceRunId}); only manifest.json changes, with no new snapshot.`] : []),
    ...unavailable.map((reason) => `**UNAVAILABLE: ${reason}**`),
    `Catalogue rows: ${rowCount} ${hasPrevious ? 'changed' : 'added'} · Curves: ${curveCount} motors changed · Dates only: ${datesOnly}`,
    `Content vs recorded hash: motors ${motorContent}, curves ${curveContent}${hasPrevious && motorContent === 'unchanged' && curveContent === 'unchanged' ? ' (identical content)' : ''}.`,
    `Other content changes: ${otherContent.join('; ') || 'none identified'}.`,
    '', '### Curated motor catalogue publication', '',
    `Snapshot: ${plan.snapshotId}; changed=${plan.changed}.`,
    `Motors: ${entry.motors.count} (${entry.motors.bytes} bytes).`,
    `Curves: ${entry.curves.motors} motors, ${entry.curves.files} files (${entry.curves.bytes} bytes).`];
  if (nozzleJoin) {
    const { rawMotorsBytes, unusedNozzleRows, nozzleDiameterConflicts = [], nozzleCaseConflicts = [] } = nozzleJoin;
    lines.push(`Frozen input sha256: motors ${hash(rawMotorsBytes)}; curves ${hash(curvesBytes)}.`,
      `Joined candidate sha256: motors ${hash(motorsBytes)}.`,
      `Nozzle data: ${nozzleData.count} catalogue rows joined. ${unusedNozzleRows} keyed nozzle row${unusedNozzleRows === 1 ? '' : 's'} had no catalogue match. Motors input: ${rawMotorsBytes.length} bytes before the join, ${motorsBytes.length} after.`);
    for (const conflict of [...nozzleDiameterConflicts, ...nozzleCaseConflicts]) lines.push(`Nozzle withheld: ${conflict}.`);
  } else {
    lines.push(`Input sha256: motors ${hash(motorsBytes)}; curves ${hash(curvesBytes)}.`);
  }
  if (!hasPrevious) lines.push('First publication: all rows and curve files are new.');
  const list = (label, ids) => `${label}: ${ids.length}; first 20 ids: ${ids.slice(0, 20).join(', ') || 'none'}.`;
  if (!hasPrevious || previousMotorsBytes) {
    lines.push(`Motor ids: ${added.length} added, ${removed.length} removed, ${changed.length} changed.`);
    lines.push(list('Rows added', added), list('Rows removed', removed), list('Rows changed', changed));
  }
  lines.push('', '#### Curves');
  if (!hasPrevious || previousCurvesBytes) {
    lines.push(list('Motors with curve changes', curveChanges), list('Motors with simfile ids added/removed', fileSets),
      list('Simfile ids added (motor/file)', fileAdded), list('Simfile ids removed (motor/file)', fileRemoved),
      list('Motors with existing simfile samples changed', samples), list('Motors with other file metadata changed', other));
  }
  return `${lines.map((line) => line && !line.startsWith('#') ? `- ${line}` : line).join('\n')}\n`;
}

/** Staged data contains no credentials; plan.json is portable between runner jobs. */
export function stagePublication(plan, outDir) {
  mkdirSync(outDir, { recursive: true });
  const uploads = plan.uploads.map(({ bytes, ...meta }) => {
    const file = join(outDir, meta.key);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
    return { ...meta, size: bytes.length, sha256: hash(bytes) };
  });
  writeFileSync(join(outDir, 'plan.json'), jsonBytes({ ...plan, uploads, schema: 1 }));
}

/** Check staged bytes and order again before a credential-bearing job uses them. */
export function readPublication(dir) {
  const plan = JSON.parse(readFileSync(join(dir, 'plan.json'), 'utf8'));
  if (plan.schema !== 1 || typeof plan.changed !== 'boolean') throw new Error('Invalid staged plan schema/verdict');
  if (plan.checkedUpdate !== undefined && typeof plan.checkedUpdate !== 'boolean') throw new Error('Invalid staged checked-update verdict');
  if (plan.baseManifestSha256 !== 'absent' && !digest(plan.baseManifestSha256)) throw new Error('Invalid staged base manifest hash');
  validatePreviousManifest({ schema: 1, current: plan.snapshotId, snapshots: [plan.entry] });
  for (const kind of ['motors', 'curves']) {
    if (plan.entry[kind].bytes > SNAPSHOT_MAX_BYTES[kind]) throw new Error(`${kind} snapshot exceeds browser size limit`);
  }
  if (plan.snapshotId !== plan.entry.id) throw new Error('Invalid staged current snapshot');
  if (plan.checkedUpdate && (plan.changed || !checkedTimestamp(plan.input?.fetchedAt) || !runId(plan.input?.sourceRunId))) {
    throw new Error('Invalid staged checked-date provenance');
  }
  const keys = plan.changed ? [`v1/${plan.snapshotId}/motors.json`, `v1/${plan.snapshotId}/motorCurves.json`] : [];
  if (!isDeepStrictEqual(plan.uploads?.map((u) => u.key), keys)) throw new Error('Invalid staged upload order/keys');
  for (const upload of plan.uploads) {
    const bytes = readFileSync(join(dir, upload.key));
    if (bytes.length !== upload.size || hash(bytes) !== upload.sha256
      || upload.contentType !== CONTENT_TYPE
      || upload.cacheControl !== IMMUTABLE) {
      throw new Error(`Staged bytes or headers changed: ${upload.key}`);
    }
    upload.bytes = bytes;
  }
  if (plan.changed) {
    const entry = plan.entry;
    for (const [i, meta] of [[0, entry.motors], [1, entry.curves]]) {
      if (hash(plan.uploads[i].bytes) !== meta.sha256 || plan.uploads[i].size !== meta.bytes) {
        throw new Error('Staged snapshot differs from manifest');
      }
    }
    const checked = planPublication({ motorsBytes: plan.uploads[0].bytes, curvesBytes: plan.uploads[1].bytes, commit: entry.commit, sourceRunId: entry.sourceRunId, fetchedAt: entry.fetchedAt, sourceAttempt: entry.sourceAttempt });
    for (const kind of ['motors', 'curves']) {
      if (!isDeepStrictEqual({ ...checked.entry[kind], path: entry[kind].path }, entry[kind])) {
        throw new Error(`Staged ${kind} metadata differs from entry`);
      }
    }
  }
  return plan;
}

const scrub = (message, env) => [env.AWS_ACCESS_KEY_ID, env.AWS_SECRET_ACCESS_KEY, env.R2_ACCESS_KEY_ID, env.R2_SECRET_ACCESS_KEY]
  .filter(Boolean).reduce((s, secret) => s.split(secret).join('[REDACTED]'), String(message));

/** A checked-only PUT may change exactly these two fields, never snapshot data. */
export function validateCheckUpdate(live, next, now = new Date()) {
  const strip = ({ checkedAt: _at, checkedRunId: _run, ...rest }) => rest;
  if (!isDeepStrictEqual(strip(live), strip(next))) throw new Error('Checked update changes more than checked fields');
  if (!checkedTimestamp(next.checkedAt) || !runId(next.checkedRunId)
    || Date.parse(next.checkedAt) < Date.parse(currentEntry(live).motors.generated)
    || Date.parse(next.checkedAt) > new Date(now).getTime()) throw new Error('Invalid checked date or run');
  const lastCheck = Math.max(Date.parse(currentEntry(live).fetchedAt ?? currentEntry(live).motors.generated),
    checkedTimestamp(live.checkedAt) ? Date.parse(live.checkedAt) : 0);
  if (Date.parse(next.checkedAt) <= lastCheck) throw new Error('Checked date is not newer than live');
}

/** Authoritative base check before ANY writes, resumable immutable files, conditional pointer LAST. */
export async function uploadPublication(dir, {
  runCommand = run,
  env = process.env,
  now = new Date(),
} = {}) {
  const plan = readPublication(dir);
  if (!plan.changed && !plan.checkedUpdate) return;
  if (!/^[a-f0-9]{32}$/i.test(env.CLOUDFLARE_ACCOUNT_ID ?? '')) throw new Error('Missing/invalid CLOUDFLARE_ACCOUNT_ID');
  const childEnv = { ...env, AWS_REQUEST_CHECKSUM_CALCULATION: 'when_required', AWS_RESPONSE_CHECKSUM_VALIDATION: 'when_required' };
  const common = ['--bucket', BUCKET, '--region', 'auto', '--endpoint-url',
    `https://${env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`];
  const temp = mkdtempSync(join(tmpdir(), 'catalogue-upload-'));
  const aws = async (operation, key, extra = []) => {
    try { return await runCommand('aws', ['s3api', operation, ...common, '--key', key, ...extra], { env: childEnv }); }
    catch (error) {
      // eslint-disable-next-line preserve-caught-error -- Raw command errors may contain credentials; propagate only scrubbed text.
      throw new Error(scrub(`AWS ${operation} ${key}: ${error.message}`, env));
    }
  };
  const success = (r) => !r.error && r.status === 0;
  const absent = (r, operation) => !r.error && r.status != null && r.status !== 0
    && (operation === 'get-object'
      ? /\(NoSuchKey\) when calling the GetObject operation:/.test(String(r.stderr))
      : /\(404\) when calling the HeadObject operation:/.test(String(r.stderr)));
  const failure = (context, r) => new Error(scrub(`${context}: ${r.stderr ?? ''} ${r.error?.message ?? ''}`.trim(), env));
  const stale = (live) => new Error(`the live catalogue moved on to ${live?.current ?? 'none'} — re-run the refresh`);
  const receipt = (bytes, id) => {
    writeFileSync(join(dir, 'uploaded-manifest.json'), bytes);
    writeFileSync(join(dir, 'uploaded.json'), jsonBytes({ snapshotId: id, sha256: hash(bytes) }));
  };
  const own = (live) => {
    const entry = currentEntry(live);
    return entry && entry.id.slice(0, 10) === plan.entry.motors.generated
      && isDeepStrictEqual(withoutPublishedAt(entry), withId(plan.entry, entry.id));
  };
  const matchingObject = async (upload, head) => {
    head ??= await aws('head-object', upload.key);
    if (!success(head)) return false;
    const file = join(temp, 'existing.json'), got = await aws('get-object', upload.key, [file]);
    if (!success(got)) throw failure(`Existing snapshot GET failed: ${upload.key}`, got);
    const headers = JSON.parse(head.stdout);
    return hash(readFileSync(file)) === upload.sha256
      && headers.ContentType === upload.contentType && headers.CacheControl === upload.cacheControl;
  };
  const getLive = async () => {
    const file = join(temp, 'manifest.json'), result = await aws('get-object', 'manifest.json', [file]);
    if (success(result)) {
      const bytes = readFileSync(file), manifest = JSON.parse(bytes.toString('utf8'));
      validatePreviousManifest(manifest);
      return { bytes, manifest, etag: JSON.parse(result.stdout).ETag };
    }
    if (absent(result, 'get-object')) return {};
    throw failure('Live manifest GET failed', result);
  };
  try {
    const initial = await getLive(), live = initial.manifest;
    if ((initial.bytes ? hash(initial.bytes) : 'absent') !== plan.baseManifestSha256) {
      if (plan.changed && own(live)) { receipt(initial.bytes, live.current); return 'already live'; }
      if (plan.checkedUpdate && live?.checkedAt === plan.input.fetchedAt && live?.checkedRunId === plan.input.sourceRunId
        && isDeepStrictEqual(currentEntry(live), plan.entry)) { receipt(initial.bytes, live.current); return 'already checked'; }
      throw stale(live);
    }
    if (live && (typeof initial.etag !== 'string' || !initial.etag.length)) {
      throw new Error('Live manifest GET returned no ETag; refusing an unconditional PUT');
    }
    if (plan.checkedUpdate) {
      if (!live || live.current !== plan.snapshotId || !isDeepStrictEqual(currentEntry(live), plan.entry)) {
        throw new Error('Checked update differs from live snapshot');
      }
      const manifest = { ...live, checkedAt: plan.input.fetchedAt, checkedRunId: plan.input.sourceRunId };
      validateCheckUpdate(live, manifest, now);
      const manifestBytes = jsonBytes(manifest), file = join(temp, 'checked-manifest.json');
      if (manifestBytes.length > DEFAULT_MAX_JSON_BYTES) throw new Error('Checked manifest exceeds 256 KiB');
      writeFileSync(file, manifestBytes);
      let failed;
      try {
        const put = await aws('put-object', 'manifest.json', ['--body', file, '--content-type', CONTENT_TYPE,
          '--cache-control', MANIFEST_CACHE, '--if-match', initial.etag]);
        if (!success(put)) failed = failure('Checked manifest conditional PUT failed', put);
      } catch (error) { failed = error; }
      if (failed) {
        let latest;
        try { latest = await getLive(); } catch { throw failed; }
        if (!latest.bytes || hash(latest.bytes) !== hash(manifestBytes)) throw failed;
      }
      receipt(manifestBytes, live.current);
      return 'checked';
    }
    assertNewer(plan.entry, live);
    if (!checkedTimestamp(plan.entry.fetchedAt)
      || Date.parse(plan.entry.fetchedAt) < Date.parse(plan.entry.motors.generated)
      || Date.parse(plan.entry.fetchedAt) > new Date(now).getTime()) throw new Error('Invalid checked date for motor data');
    const used = new Set(live?.snapshots.map((entry) => entry.id));
    let entry = plan.entry, pending, uploads;
    // A different orphan is never overwritten. Choose the next available ID,
    // preflighting BOTH files before writing anything for the chosen candidate.
    for (let attempt = 0; attempt < 20; attempt++) {
      if (attempt) {
        const suffix = Number(entry.id.split('.')[1] ?? 1) + 1;
        entry = withId(entry, `${entry.motors.generated}.${suffix}`);
      }
      if (used.has(entry.id)) continue;
      uploads = plan.uploads.map((upload, i) => ({ ...upload, key: entry[i === 0 ? 'motors' : 'curves'].path, originalKey: upload.key }));
      pending = [];
      let collision = false;
      for (const upload of uploads) {
        const head = await aws('head-object', upload.key);
        if (success(head)) {
          if (!await matchingObject(upload, head)) { collision = true; break; }
        } else if (absent(head, 'head-object')) pending.push(upload);
        else throw failure(`Snapshot HEAD failed: ${upload.key}`, head);
      }
      if (!collision) break;
      pending = undefined;
    }
    if (!pending) throw new Error('No free snapshot ID after 20 tries; different bytes or headers in orphan objects');
    const publishedAt = new Date(now).toISOString();
    entry = { ...entry, publishedAt };
    // Preserve schema-1 extensions; only the pointer/publication fields change.
    const retained = new Set([live?.current, ...(live?.retainedSnapshotIds ?? [])]);
    const manifest = { ...live, schema: 1, current: entry.id, publishedAt, commit: entry.commit, source: SOURCE,
      checkedAt: entry.fetchedAt, checkedRunId: entry.sourceRunId,
      snapshots: [entry, ...(live?.snapshots ?? []).filter(snapshot => retained.has(snapshot.id))] };
    validatePreviousManifest(manifest);
    const manifestBytes = jsonBytes(manifest), finalFile = join(temp, 'final-manifest.json');
    if (manifestBytes.length > DEFAULT_MAX_JSON_BYTES) throw new Error('Retained manifest exceeds the readers\' 256 KiB limit; no pins were dropped');
    writeFileSync(finalFile, manifestBytes);
    for (const upload of pending) {
      let failed;
      try {
        const put = await aws('put-object', upload.key, ['--body', resolve(dir, upload.originalKey), '--content-type', upload.contentType,
          '--cache-control', upload.cacheControl, '--if-none-match', '*']);
        if (!success(put)) failed = failure(`Upload failed: ${upload.key}; publication stopped`, put);
      } catch (error) { failed = error; }
      if (failed) {
        let matches = false;
        try { matches = await matchingObject(upload); } catch { /* Keep the original PUT diagnostic. */ }
        if (!matches) throw failed;
      }
    }
    let failed;
    try {
      const put = await aws('put-object', 'manifest.json', ['--body', finalFile, '--content-type', CONTENT_TYPE,
        '--cache-control', MANIFEST_CACHE, ...(live ? ['--if-match', initial.etag] : ['--if-none-match', '*'])]);
      if (!success(put)) failed = failure('Manifest conditional PUT failed; publication stopped', put);
    } catch (error) { failed = error; }
    if (failed) {
      // A lost response (including a CLI retry's PreconditionFailed) can mean
      // this very publication is live. Confirm it authoritatively before failing.
      let latest;
      try { latest = await getLive(); } catch { throw failed; }
      if (own(latest.manifest)) { receipt(latest.bytes, latest.manifest.current); return 'already live'; }
      if ((latest.bytes ? hash(latest.bytes) : 'absent') !== plan.baseManifestSha256) throw stale(latest.manifest);
      throw failed;
    }
    receipt(manifestBytes, entry.id);
    return 'published';
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

/** Six one-minute retry delays, plus bounded requests, cover the five-minute manifest cache. */
export async function verifyPublication(dir, { base, fetchImpl = fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)), attempts = 7, delayMs = 60_000,
} = {}) {
  const plan = readPublication(dir);
  if (!plan.changed && !plan.checkedUpdate) return;
  let receipt, finalBytes;
  try {
    receipt = JSON.parse(readFileSync(join(dir, 'uploaded.json'), 'utf8'));
    finalBytes = readFileSync(join(dir, 'uploaded-manifest.json'));
  } catch {
    throw new Error('Missing or unreadable uploaded.json or uploaded-manifest.json receipt');
  }
  if (!receipt || !snapshotId(receipt.snapshotId) || receipt.sha256 !== hash(finalBytes)) throw new Error('Invalid uploaded manifest receipt');
  const finalManifest = JSON.parse(finalBytes);
  validatePreviousManifest(finalManifest);
  if (!checkedTimestamp(finalManifest.checkedAt) || !runId(finalManifest.checkedRunId)
    || Date.parse(finalManifest.checkedAt) < Date.parse(currentEntry(finalManifest).motors.generated)) {
    throw new Error('Invalid uploaded checked-date receipt');
  }
  if (finalManifest.current !== receipt.snapshotId || !isDeepStrictEqual(
    withoutPublishedAt(currentEntry(finalManifest)), plan.changed ? withId(plan.entry, receipt.snapshotId) : withoutPublishedAt(plan.entry))) {
    throw new Error('Invalid uploaded manifest entry');
  }
  if (plan.checkedUpdate && (finalManifest.checkedAt !== plan.input.fetchedAt || finalManifest.checkedRunId !== plan.input.sourceRunId)) {
    throw new Error('Invalid uploaded checked-date receipt');
  }
  const root = new URL(base);
  if (root.protocol !== 'https:') throw new Error('Verification base must use HTTPS');
  root.pathname = `${root.pathname.replace(/\/$/, '')}/`;
  root.search = ''; root.hash = '';
  let verified = false;
  let lastError;
  for (let i = 0; i < attempts; i++) {
    try {
      lastError = undefined;
      const bytes = await verifiedPublicBytes(new URL('manifest.json', root).href, DEFAULT_MAX_JSON_BYTES, fetchImpl, MANIFEST_CACHE, 'no-cache');
      const manifest = JSON.parse(bytes.toString('utf8'));
      if (manifest.current === receipt.snapshotId && hash(bytes) === receipt.sha256) {
        verified = true; break;
      }
    } catch (error) { lastError = error; }
    if (i + 1 < attempts) await sleep(delayMs);
  }
  const reason = error => error ? ` (${error.message})` : '';
  if (!verified) throw new Error(`Public manifest did not converge to the planned current snapshot/hash${reason(lastError)}`);
  const entry = currentEntry(finalManifest);
  for (const { path: key, bytes: declaredBytes, sha256 } of [entry.motors, entry.curves]) {
    let verified = false;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        lastError = undefined;
        const bytes = await verifiedPublicBytes(new URL(key, root).href, declaredBytes, fetchImpl, IMMUTABLE);
        if (bytes.length === declaredBytes && hash(bytes) === sha256) { verified = true; break; }
      } catch (error) { lastError = error; }
      if (attempt + 1 < attempts) await sleep(delayMs);
    }
    if (!verified) throw new Error(`Public snapshot did not converge to sha256: ${key}${reason(lastError)}`);
  }
}

/** CLI errors return non-zero without echoing command environments or credentials. */
export async function main(argv = process.argv.slice(2), { env = process.env, stdout = (s) => process.stdout.write(s),
  stderr = (s) => console.error(s), runCommand = run, fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now, attempts = 7, delayMs = 60_000,
} = {}) {
  try {
    const [command, ...args] = argv;
    const allowed = { plan: ['motors', 'curves', 'previous', 'out', 'summary', 'previous-motors', 'previous-curves', 'inputs', 'source-run-id', 'fetched-at', 'source-attempt', 'commit'],
      freeze: ['motors', 'curves', 'out'], upload: ['plan'], verify: ['base', 'plan'], 'fetch-previous': ['base', 'out'] };
    if (!Object.hasOwn(allowed, command)) throw new Error('Expected fetch-previous, freeze, plan, upload, or verify subcommand');
    const { values } = parseArgs({ args, options: Object.fromEntries(allowed[command].map((k) => [k, { type: 'string' }])) });
    for (const [key, value] of Object.entries(values)) if (!value.trim()) throw new Error(`--${key} requires a value`);
    const required = command === 'plan' ? ['motors', 'curves', 'previous', 'out', 'source-run-id', 'fetched-at'] : allowed[command];
    for (const key of required) if (!values[key]) throw new Error(`Missing --${key}`);
    if (command === 'upload') {
      const result = await uploadPublication(values.plan, { env, runCommand, now }) ?? 'unchanged';
      const receiptFile = join(values.plan, 'uploaded.json');
      const id = result === 'unchanged' ? '' : JSON.parse(readFileSync(receiptFile, 'utf8')).snapshotId;
      const message = result === 'unchanged' ? result : `${result} as ${id}`;
      stdout(`${message}\n`);
      // The upload has finished: a summary that cannot be written must not turn it red (owner 113-13c).
      if (env.GITHUB_STEP_SUMMARY) {
        try { appendFileSync(env.GITHUB_STEP_SUMMARY, `Catalogue publication: ${message}\n`); } catch (error) {
          stderr(scrub(`Catalogue publication: the step summary could not be written: ${error.message}`, env));
        }
      }
    }
    else if (command === 'verify') await verifyPublication(values.plan, { base: values.base, fetchImpl, sleep, attempts, delayMs });
    else if (command === 'freeze') freezeInputs({ motorsBytes: readFileSync(values.motors), curvesBytes: readFileSync(values.curves) }, values.out);
    else if (command === 'fetch-previous') {
      const base = new URL(values.base);
      if (base.protocol !== 'https:') throw new Error('Previous manifest base must use HTTPS');
      base.pathname = `${base.pathname.replace(/\/$/, '')}/`;
      let status;
      let bytes;
      try {
        bytes = await publicBytes(new URL('manifest.json', base).href, DEFAULT_MAX_JSON_BYTES, async (url, init) => {
          const response = await fetchImpl(url, init);
          status = response.status;
          return response;
        }, 'no-cache');
      } catch (error) {
        if (error.kind !== 'http' || status !== 404) throw error;
        stdout('none\n');
        return 0;
      }
      if (status !== 200) throw new Error(`Previous manifest GET failed: HTTP ${status}`);
      validatePreviousManifest(JSON.parse(bytes.toString('utf8')));
      writeFileSync(values.out, bytes);
      stdout(`${values.out}\n`);
    }
    else {
      const previousManifestBytes = values.previous === 'none' ? undefined : readFileSync(values.previous);
      const previousManifest = previousManifestBytes === undefined ? undefined : JSON.parse(previousManifestBytes.toString('utf8'));
      validatePreviousManifest(previousManifest);
      const rawMotorsBytes = readFileSync(values.motors), curvesBytes = readFileSync(values.curves);
      if (values.inputs) validateInputs(values.inputs, { motorsBytes: rawMotorsBytes, curvesBytes });
      let commit = values.commit ?? env.GITHUB_SHA;
      if (commit === undefined) {
        const result = await runCommand('git', ['rev-parse', 'HEAD'], { env });
        if (result.error || result.status !== 0) throw new Error('Cannot determine commit: set GITHUB_SHA or run inside a git checkout');
        commit = String(result.stdout).trim();
      }
      if (!commitId(commit)) throw new Error('A valid 40-hex commit is required');
      const source = await runCommand('git', ['show', `${commit}:${NOZZLE_PATH}`], { env, maxBuffer: 16 * 1024 * 1024 });
      if (source.error || source.status !== 0) throw new Error(`Cannot read committed nozzle snapshot at ${commit}:${NOZZLE_PATH}`);
      let nozzles;
      try { nozzles = JSON.parse(source.stdout); } catch { throw new Error('Invalid JSON in committed nozzle snapshot'); }
      const { motorsBytes, unusedNozzleRows, nozzleDiameterConflicts, nozzleCaseConflicts } = joinCatalogueNozzles(rawMotorsBytes, nozzles, curvesBytes);
      const previousBytes = {}, unavailable = [];
      if (previousManifest) {
        const current = previousManifest.snapshots.find((s) => s.id === previousManifest.current);
        for (const kind of ['motors', 'curves']) {
          let lastError;
          for (let attempt = 0; attempt < (values[`previous-${kind}`] ? 1 : attempts); attempt++) {
            try {
              let data;
              if (values[`previous-${kind}`]) data = readFileSync(values[`previous-${kind}`]);
              else data = await publicBytes(new URL(current[kind].path, PUBLIC_BASE).href,
                Math.min(current[kind].bytes, SNAPSHOT_MAX_BYTES[kind]), fetchImpl);
              checkSnapshotSize(kind, data);
              if (data.length !== current[kind].bytes) throw new Error('snapshot byte count mismatch');
              if (hash(data) !== current[kind].sha256) throw new Error('sha256 mismatch');
              const doc = JSON.parse(data.toString('utf8'));
              if (kind === 'motors' ? !Array.isArray(doc.motors) : !doc.curves || typeof doc.curves !== 'object' || !Object.values(doc.curves).every(Array.isArray)) {
                throw new Error('invalid snapshot document');
              }
              previousBytes[kind] = data;
              lastError = undefined;
              break;
            } catch (error) { lastError = error; }
            if (attempt + 1 < attempts && !values[`previous-${kind}`]) await sleep(delayMs);
          }
          if (lastError) unavailable.push(`previous ${kind} diff (${current.id}): ${lastError.message}`);
        }
      }
      const previousMotorsBytes = previousBytes.motors, previousCurvesBytes = previousBytes.curves;
      const plan = planPublication({ motorsBytes, curvesBytes, previousManifest, previousManifestBytes, previousMotorsBytes, previousCurvesBytes,
        previousSnapshotUnavailable: unavailable.length > 0, commit, sourceRunId: values['source-run-id'], fetchedAt: values['fetched-at'], sourceAttempt: values['source-attempt'] });
      const summary = publicationSummary(plan, { motorsBytes, curvesBytes, previousMotorsBytes, previousCurvesBytes,
        unavailable, hasPrevious: !!previousManifest, nozzleJoin: { rawMotorsBytes, unusedNozzleRows, nozzleDiameterConflicts, nozzleCaseConflicts } });
      // A run that changes only the checked date changes nothing for a flight, so it never asks.
      const verdict = plan.changed ? publicationReview({ motorsBytes, curvesBytes, previousMotorsBytes, previousCurvesBytes }) : publicationReview({ motorsBytes, curvesBytes, previousMotorsBytes: motorsBytes, previousCurvesBytes: curvesBytes });
      const text = `${reviewSummary(verdict)}${summary}`;
      stagePublication(plan, values.out);
      if (values.summary) writeFileSync(values.summary, text);
      else stderr(text);
      if (plan.alreadyPublished) stderr(`already published as ${plan.snapshotId}`);
      stdout(`changed=${plan.changed}\nsnapshot=${plan.snapshotId}\nupdate=${plan.changed || !!plan.checkedUpdate}\nreview=${verdict.review}\n`);
    }
    return 0;
  } catch (error) {
    const line = scrub(`Catalogue publication: ${error.message}`, env);
    stderr(line);
    // A failed step copies no summary of its own; record why it failed there.
    if (env.GITHUB_STEP_SUMMARY) try { appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`); } catch { /* the log still has it */ }
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = await main();
