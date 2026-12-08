// From the repo root (PowerShell):
// $env:MATCHER_BASELINE='b41a3b62'; node --no-warnings --experimental-loader ./packages/app/scripts/matcher-sweep.loader.mjs ./packages/app/scripts/matcher-sweep.catalogue-run.mjs
// Optional first argument: output JSON path (default: catalogue-rivals.json in the OS temp folder).
// Use 43ce77d7 to check unchanged picks. An explicit path must have an existing parent folder.
// Unit: unique (maker or makerless, lower-case designation) keys gaining at
// least one rival for any enumerated diameter/length request. Not motor/flight counts.
// This deliberately measures matchDbMotor; the importer's relaxed-diameter retry
// is outside this population. Actual imports are measured by the tester corpus.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as before from '../../../.matcher-sweep/baseline/packages/app/src/services/motorDb.ts';
import * as after from '../src/services/motorDb.ts';
import { catalogueRivalCensus, catalogueSweepExitCode } from './matcher-sweep.catalogue.mjs';
import { resolveMatcherCommit } from './matcher-sweep.revision.mjs';

const report = { baseline: resolveMatcherCommit(process.env.MATCHER_BASELINE), node: process.version,
  catalogueSha256: createHash('sha256').update(readFileSync('packages/app/src/data/motors.json')).digest('hex'),
  ...catalogueRivalCensus(before, after) };
const output = process.argv[2] ?? join(tmpdir(), 'catalogue-rivals.json');
writeFileSync(output, JSON.stringify(report, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({ ...report, changedPicks: report.changedPicks.length, gained: report.gained.length }, null, 2));
process.exitCode = catalogueSweepExitCode(report.baseline, report.changedPicks);
