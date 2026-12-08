// @vitest-environment happy-dom
/**
 * Digest census — a MEASUREMENT DRIVER, not a test (the lemivSweep pattern).
 * Inert in CI and in `npm test`: it skips unless DIGEST_CENSUS names the
 * manifest scripts/digest-census.mjs writes, which also downloads the raw
 * data files it reads. Run it through that script:
 *
 *   node packages/app/scripts/digest-census.mjs
 *
 * For every motor reference with a `<digest>` in every design it is given, it
 * asks what this app flies from the bundle — the importer and matcher pass
 * the reference's digest to the bundle-only resolver — and
 * compares the shipped digests with the stored one. Raw files must agree
 * with the bundle before the report can rule out a digest:
 *   MATCH     the stored digest is the flown file's (or one with the same digest);
 *   MISMATCH  it is another bundled file of the same motor — the app flies a
 *             different curve than desktop did;
 *   OTHER     it is a bundled file of ANOTHER catalogue motor — the app matched
 *             a different motor than desktop loaded;
 *   NONE      no bundled file has it (a file changed or withdrawn upstream, or
 *             a desktop-only motor);
 *   UNAVAILABLE raw digest evidence is incomplete for that conclusion;
 *   UNMATCHED the app loads no catalogue motor for the reference.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { strFromU8 } from 'fflate';
import { importOrk, type OrkMotorRef } from './orkFile.js';
import { matchImportedMotor } from './motorMatch.js';
import { MOTOR_DB } from './motorDb.js';
import { bundledOnlyFetchSpec, bundledSimFiles, fileImpulseNs, flownCurve, headerMasses, motorCurveFiles, pickSampleFile, type CurveFiles, type TcSimFile } from './thrustcurve.js';
import { digestMotorFile } from './motorDigest.js';
import { gunzipCapped, unzipMember } from './zipMember.js';
import { readVerifiedInput } from '../../scripts/matcher-sweep.input.mjs';

const MANIFEST = process.env['DIGEST_CENSUS'];

interface Manifest {
  files: { path: string; corpus: string; sha256: string }[];
  raw: string;
  results: string;
}
interface RawFile { motorId: string; format?: string; data: string }
type BundleCurves = Record<string, Pick<TcSimFile, 'simfileId' | 'digests'>[]>;

type Verdict = 'MATCH' | 'MISMATCH' | 'OTHER' | 'NONE' | 'UNAVAILABLE' | 'UNMATCHED';

/** The file's XML, for the two things importOrk does not report: its version and its raw digests. */
function xmlOf(bytes: Uint8Array): string {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return strFromU8(unzipMember(bytes, '.ork', '.ork'));
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) return strFromU8(gunzipCapped(bytes, '.ork'));
  return strFromU8(bytes);
}

async function resolveCensusMotor(ref: OrkMotorRef) {
  const result = await matchImportedMotor(ref, { fetchSpec: bundledOnlyFetchSpec }).catch(() => null);
  if (!result?.motor) return null;
  const read = motorCurveFiles(result.motor.spec);
  return read ? { motor: result.motor, read } : null;
}

function indexDigestEvidence(curves: BundleCurves, raw: Record<string, RawFile>) {
  const digestOf = new Map<string, string[]>();
  const owners = new Map<string, { motorId: string; simfileId: string }[]>();
  const confirmed = new Set<string>();
  let unreadableRawFiles = 0;
  let unconfirmedRawFiles = 0;
  for (const [motorId, files] of Object.entries(curves)) {
    for (const { simfileId, digests = [] } of files) {
      if (!simfileId) throw new Error('Missing bundled simulator file ID');
      digestOf.set(simfileId, digests);
      for (const digest of digests) {
        const entries = owners.get(digest) ?? [];
        entries.push({ motorId, simfileId });
        owners.set(digest, entries);
      }
      const file = raw[simfileId];
      const fresh = file?.motorId === motorId ? digestMotorFile(Buffer.from(file.data, 'base64').toString('latin1'), file.format) : [];
      if (!fresh.length) unreadableRawFiles++;
      // Compare desktop digests, which retain detail the compact samples omit.
      else if (fresh.every(digest => digests.includes(digest)) && digests.every(digest => fresh.includes(digest))) confirmed.add(simfileId);
      else unconfirmedRawFiles++;
    }
  }
  return { digestOf, owners, confirmed, unreadableRawFiles, unconfirmedRawFiles };
}

function describeCensusCurve(
  digest: string,
  { files, flown, usual }: Pick<CurveFiles, 'files' | 'flown' | 'usual'>,
  evidence: ReturnType<typeof indexDigestEvidence>,
) {
  const { digestOf, owners, confirmed, unreadableRawFiles, unconfirmedRawFiles } = evidence;
  const result = {
    flown: flown.simfileId,
    usual: usual.simfileId,
    files: files.map(f => ({ simfileId: f.simfileId, format: f.format, source: f.source, digests: digestOf.get(f.simfileId ?? '') ?? null })),
  };
  const has = (f: TcSimFile) => (digestOf.get(f.simfileId ?? '') ?? []).includes(digest);
  if (has(flown)) return { ...result, verdict: 'MATCH' satisfies Verdict };
  if (!confirmed.has(flown.simfileId ?? '')) return { ...result, verdict: 'UNAVAILABLE' satisfies Verdict };
  const named = files.find(has);
  if (named) {
    const impulse = (f: TcSimFile) => f.samples ? Math.round(fileImpulseNs({ samples: flownCurve(f.samples).samples }) * 10) / 10 : null;
    // The desktop digest can distinguish files whose compacted curves and
    // header masses make them fly identically here. Compare masses to 1e-9.
    const a = headerMasses(flown), b = headerMasses(named);
    const near = (x: number, y: number) => Math.abs(x - y) <= 1e-9 * Math.max(Math.abs(x), Math.abs(y));
    const sameFlight = !!named.samples && JSON.stringify(flownCurve(flown.samples!).samples) === JSON.stringify(flownCurve(named.samples).samples)
      && (a === null || b === null ? a === b : near(a.totalWeightG, b.totalWeightG) && near(a.propWeightG, b.propWeightG));
    return { ...result, verdict: 'MISMATCH' satisfies Verdict, digestFile: named.simfileId, flownNs: impulse(flown), digestNs: impulse(named),
      sameFlight, flownMasses: a, digestMasses: b };
  }
  if (files.some(file => !confirmed.has(file.simfileId ?? ''))) return { ...result, verdict: 'UNAVAILABLE' satisfies Verdict };
  if (owners.has(digest)) return { ...result, verdict: 'OTHER' satisfies Verdict, digestOwners: owners.get(digest) };
  return { ...result, verdict: (unreadableRawFiles || unconfirmedRawFiles ? 'UNAVAILABLE' : 'NONE') satisfies Verdict };
}

it('records the usable bundled sibling the imported digest selects', async () => {
  for (const candidate of MOTOR_DB) {
    const files = await bundledSimFiles(candidate.motorId);
    if (files.length < 2) continue;
    const usual = pickSampleFile(files, candidate);
    const sibling = files.find(f => f.samples && f.simfileId && f !== usual
      && f.digests?.some(digest => files.filter(other => other.digests?.includes(digest)).length === 1));
    if (!usual || !sibling) continue;
    const digest = sibling.digests!.find(d => files.filter(f => f.digests?.includes(d)).length === 1)!;
    const selected = await resolveCensusMotor({
      designation: candidate.designation, manufacturer: candidate.realManufacturer ?? candidate.manufacturerAbbrev,
      diameter: candidate.diameter / 1000, length: candidate.length / 1000, delay: 0, digest,
    });
    if (selected?.motor.meta.motorId !== candidate.motorId) continue;
    const evidence = indexDigestEvidence({ [candidate.motorId]: files }, {});
    expect(describeCensusCurve(digest, selected.read, evidence)).toMatchObject({
      flown: sibling.simfileId, usual: usual.simfileId, verdict: 'MATCH',
    });
    return;
  }
  throw new Error('No usable bundled sibling distinguished by its digest');
});

describe('digest census verdicts', () => {
  const motorId = 'synthetic';
  const rasp = (thrust: number) => `; synthetic motor\nG40 29 120 5 0.035 0.1 Test\n0.1 ${thrust}\n1 0\n`;
  const raw = (text: string) => ({ motorId, format: 'RASP', data: Buffer.from(text).toString('base64') });
  const flown = { simfileId: 'flown', digests: digestMotorFile(rasp(40), 'RASP') };
  const sibling = { simfileId: 'sibling', digests: digestMotorFile(rasp(41), 'RASP') };
  const files = [flown, sibling];
  const selection = { files, flown, usual: flown };
  const evidence = (flownRaw: string, siblingRaw: string) => indexDigestEvidence({ [motorId]: files }, {
    flown: raw(flownRaw), sibling: raw(siblingRaw),
  });
  const absent = digestMotorFile(rasp(44), 'RASP')[0]!;

  it('reports UNAVAILABLE for a negative verdict when a bundled sibling is unreadable', () => {
    expect(describeCensusCurve(absent, selection, evidence(rasp(40), rasp(41))).verdict).toBe('NONE');
    expect(describeCensusCurve(absent, selection, evidence(rasp(40), 'unreadable')).verdict).toBe('UNAVAILABLE');
  });

  it('uses shipped digests for a same-ID upstream revision and withholds negative verdicts', () => {
    const revised = evidence(rasp(42), rasp(41));
    const digest = flown.digests[0]!;
    expect(digest).toBeTruthy();
    expect(describeCensusCurve(digest, selection, revised)).toMatchObject({ verdict: 'MATCH', flown: flown.simfileId });
    expect(describeCensusCurve(absent, selection, revised).verdict).toBe('UNAVAILABLE');
    expect(describeCensusCurve(digestMotorFile(rasp(42), 'RASP')[0]!, selection, revised).verdict).toBe('UNAVAILABLE');
    expect(revised.unconfirmedRawFiles).toBe(1);
  });

  it('withholds a negative verdict when duplicate raw digests hide a missing shipped digest', () => {
    const multi = { ...flown, digests: digestMotorFile(rasp(40) + rasp(42), 'RASP') };
    expect(multi.digests).toHaveLength(2);
    const selection = { files: [multi], flown: multi, usual: multi };
    const revised = indexDigestEvidence({ [motorId]: [multi] }, { flown: raw(rasp(40) + rasp(40)) });
    expect(describeCensusCurve(absent, selection, revised).verdict).toBe('UNAVAILABLE');
  });
});

describe.skipIf(!MANIFEST)('digest census', () => {
  it('measures', { timeout: 1_800_000 }, async () => {
    const manifest = JSON.parse(readFileSync(MANIFEST!, 'utf8')) as Manifest;
    const raw = JSON.parse(readFileSync(manifest.raw, 'utf8')) as Record<string, RawFile>;

    const bundle = JSON.parse(readFileSync(new URL('../data/motorCurves.json', import.meta.url), 'utf8')) as { curves: BundleCurves };
    const evidence = indexDigestEvidence(bundle.curves, raw);

    const seen = new Set<string>();
    const rows: Record<string, unknown>[] = [];
    const designs: Record<string, unknown>[] = [];
    for (const file of manifest.files) {
      const bytes = new Uint8Array(readVerifiedInput(file));
      // Byte-identical copies count once. A renamed or re-saved copy of one
      // design (LEM-IV.ork and its "(1)", "(2)") is another file and counts
      // again, so every "designs" count below is a count of FILES.
      if (seen.has(file.sha256)) continue;
      seen.add(file.sha256);
      let xml: string;
      let result: ReturnType<typeof importOrk>;
      try {
        xml = xmlOf(bytes);
        result = importOrk(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
      } catch (e) {
        designs.push({ path: file.path, error: String(e) });
        continue;
      }
      const version = /<openrocket[^>]*\bversion="([\d.]+)"/.exec(xml)?.[1] ?? '?';
      const rawDigests = (xml.match(/<digest>[^<]*<\/digest>/g) ?? []).length;
      designs.push({ path: file.path, corpus: file.corpus, version, rawDigests });

      // Every configuration's motors, once per (mount, motor, digest).
      const refs = new Map<string, OrkMotorRef>();
      const all = result.configs.length ? result.configs.map((c) => c.motors) : [result.motors];
      for (const motors of all) {
        for (const [mount, ref] of Object.entries(motors)) {
          if (!ref.digest) continue;
          refs.set(`${mount}|${ref.manufacturer}|${ref.designation}|${ref.digest}`, ref);
        }
      }
      for (const ref of refs.values()) {
        const selected = await resolveCensusMotor(ref);
        const row: Record<string, unknown> = {
          path: file.path, version, manufacturer: ref.manufacturer, designation: ref.designation, digest: ref.digest,
        };
        rows.push(row);
        if (!selected) { row.verdict = 'UNMATCHED' satisfies Verdict; continue; }
        const { motor, read } = selected;
        row.motorId = read.motorId;
        row.matched = `${motor.meta.manufacturer} ${motor.spec.designation}`;
        Object.assign(row, describeCensusCurve(ref.digest!, read, evidence));
      }
    }

    const count = (v: Verdict) => rows.filter((r) => r.verdict === v).length;
    const designsWith = (v: Verdict) => new Set(rows.filter((r) => r.verdict === v).map((r) => r.path)).size;
    // `distinctDesigns` and every `designs` are distinct FILES (by bytes), not
    // distinct designs: see the copies note above. Quote them as files.
    const summary = {
      files: manifest.files.length,
      distinctDesigns: seen.size,
      designsWithDigests: new Set(rows.map((r) => r.path)).size,
      // "1.10" is later than "1.4": compare minor numbers, not decimals.
      digestsDroppedPre14: designs.filter((d) => /^1\.[0-3]$/.test(String(d.version)) && (d.rawDigests as number) > 0).length,
      unreadable: designs.filter((d) => d.error).length,
      unreadableRawFiles: evidence.unreadableRawFiles,
      unconfirmedRawFiles: evidence.unconfirmedRawFiles,
      motorsWithDigest: rows.length,
      mismatchFlyingDifferently: {
        motors: rows.filter((r) => r.verdict === 'MISMATCH' && !r.sameFlight).length,
        designs: new Set(rows.filter((r) => r.verdict === 'MISMATCH' && !r.sameFlight).map((r) => r.path)).size,
      },
      ...Object.fromEntries((['MATCH', 'MISMATCH', 'OTHER', 'NONE', 'UNAVAILABLE', 'UNMATCHED'] as const).map((v) => [v, { motors: count(v), designs: designsWith(v) }])),
    };
    writeFileSync(manifest.results, JSON.stringify({ summary, rows, designs }, null, 2));
    console.log(JSON.stringify(summary, null, 2));
    for (const r of rows.filter((x) => x.verdict !== 'MATCH')) {
      console.log([r.verdict, r.path, r.manufacturer, r.designation, r.digest, r.matched ?? '', r.flown ?? '', r.digestFile ?? '',
        r.flownNs ?? '', r.digestNs ?? ''].join('\t'));
    }
    expect(rows.length).toBeGreaterThanOrEqual(0);
  });
});
