// From the repo root (PowerShell):
// $env:MATCHER_BASELINE='b41a3b62'; node --no-warnings --experimental-loader ./packages/app/scripts/matcher-sweep.loader.mjs ./packages/app/scripts/matcher-sweep.catalogue-run.mjs
// Optional first argument: output JSON path (default: catalogue-rivals.json in the OS temp folder).
// Use 43ce77d7 to check unchanged picks. An explicit path must have an existing parent folder.
// Unit: unique (maker or makerless, lower-case designation) keys gaining at
// least one rival for any enumerated diameter/length request. Not motor/flight counts.
// This deliberately measures matchDbMotor; the importer's relaxed-diameter retry
// is outside this population. Actual imports are measured by the tester corpus.
import { readFileSync } from 'node:fs';
import { atomicWriteFileSync } from './atomic-write.mjs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { catalogueRivalCensus, catalogueSweepExitCode } from './matcher-sweep.catalogue.mjs';
import { resolveMatcherCommit } from './matcher-sweep.revision.mjs';
import { resolveFromExistingParent } from './matcher-sweep.mjs';

const cataloguePath = 'packages/app/src/data/motors.json';
const output = process.argv[2] ?? join(tmpdir(), 'catalogue-rivals.json');
if (process.argv.length > 3 || !output.trim() || output.startsWith('-')
  || !relative(resolveFromExistingParent(resolve(cataloguePath)), resolveFromExistingParent(resolve(output)))) {
  console.error('Usage: matcher-sweep.catalogue-run.mjs [report-file other than motors.json]. No flags.');
  process.exitCode = 4;
} else {
  const catalogueHash = () => createHash('sha256').update(readFileSync(cataloguePath)).digest('hex');
  const catalogueSha256 = catalogueHash();
  const before = await import('../../../.matcher-sweep/baseline/packages/app/src/services/motorDb.ts');
  const after = await import('../src/services/motorDb.ts');
  const report = { baseline: resolveMatcherCommit(process.env.MATCHER_BASELINE), node: process.version,
    catalogueSha256, ...catalogueRivalCensus(before, after) };
  if (catalogueHash() !== catalogueSha256) {
    throw new Error('Motor catalogue changed during the census. Run again with a stable catalogue.');
  }
  atomicWriteFileSync(output, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify({ ...report, changedPicks: report.changedPicks.length, gained: report.gained.length }, null, 2));
  process.exitCode = catalogueSweepExitCode(report.baseline, report.changedPicks);
}
