// node packages/app/scripts/sync-bp-engine.mjs [--check] [--source <bp_calculator checkout>]
//
// RECOVERY-CHARGES-1. The black-powder formulas have ONE home: src/engine.js of the
// BP Calculator (https://bp.mountainmanrockets.com). This script copies that file into
// the app, so both tools give the same number for the same rocket, and records which
// version was copied together with test values computed by the ORIGINAL file.
// Never edit the copy: change the BP Calculator, then run this again.
//
// --check changes nothing and exits 1 when the copy differs from the source checkout.
// The unit test beside the copy checks it without the source checkout (CI has none).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { loadMachineProfile } from '../../../scripts/machine-profile.mjs';

const OUT = path.join(import.meta.dirname, '../src/vendor/bp-calculator');
const EXPORTS = ['compute', 'PIN_TYPES', 'K_CLASSIC', 'P_SEA', 'ALT_FLOOR_P', 'SF_FLOOR'];

const args = process.argv.slice(2);
const at = args.indexOf('--source');
const source = at >= 0 ? args[at + 1] : path.join(loadMachineProfile()?.gitRoot ?? 'C:/git', 'bp_calculator');
const git = (...a) => execFileSync('git', ['-C', source, ...a], { encoding: 'utf8' }).trim();

if (git('status', '--porcelain', '--', 'src/engine.js')) {
  console.error('src/engine.js has uncommitted changes in the BP Calculator checkout: commit them there first.');
  process.exit(2);
}
const text = readFileSync(path.join(source, 'src/engine.js'), 'utf8').replace(/\r\n/g, '\n');
const body = text.replace(/\n\/\* node-only:start \*\/[\s\S]*?\/\* node-only:end \*\/\n?/, '\n').trimEnd() + '\n';
if (!text.includes('node-only:start') || body.includes('module.exports')) throw new Error('src/engine.js has no node-only block any more: check how it exports before copying it.');
const version = JSON.parse(readFileSync(path.join(source, 'package.json'), 'utf8')).version;
const commit = git('log', '-1', '--format=%H', '--', 'src/engine.js');
const sha256 = createHash('sha256').update(body).digest('hex');

const engine = [
  `// COPY of src/engine.js from the BP Calculator v${version} (commit ${commit}). DO NOT EDIT.`,
  '// Written by packages/app/scripts/sync-bp-engine.mjs; the body between the marks is unchanged.',
  "// The author of the BP Calculator (Mountain Man Rockets) licenses this copy under the app's own",
  '// licence, GPL-3.0-or-later (27 December 2026). The model is Thomas B. Fetter\'s (NAR 15551),',
  '// "Using Black Powder for Parachute Deployment", NARCON 2025.',
  '/* bp-engine:start */',
  body.trimEnd(),
  '/* bp-engine:end */',
  `export { ${EXPORTS.join(', ')} };`,
  '',
].join('\n');

// Test values come from the ORIGINAL file, over the range the app can ask for.
const original = createRequire(import.meta.url)(path.join(source, 'src/engine.js'));
const base = { target: 'force', method: 'direct', deployLoc: 'aft', dia: 3.9, len: 12, pack: 0.7,
  pins: [{ type: '2-56', count: 3, f: 31 }], nosefric: 2, emargin: 40, mr: 15, nose: 2, shoulder: 2.925, stroke: 3.9,
  psi: 14, useBand: false, useAlt: true, alt: 1000, ambF: 70, pistonAbs: 0.75, margin: 0 };
const pins = (type, count) => ({ pins: count ? [{ type, count, f: original.PIN_TYPES[type].f }] : [] });
const cases = [
  { dia: 3, len: 15, pack: 1, ...pins('2-56', 2), mr: 8, nose: 0.5, shoulder: 3, useAlt: false },
  {}, { useAlt: false }, { margin: 25 }, { pack: 0 }, { pack: 0.5 }, { pack: 1 }, { emargin: 0 }, { emargin: 100 },
  ...[-500, 0, 5000, 10000, 20000, 25000, 30000, 36000, 45000, 60000].map(alt => ({ alt })),
  ...[-20, 20, 100, 120].map(ambF => ({ ambF })),
  { dia: 0.95, len: 6, ...pins('2-56', 0), mr: 1, nose: 0.1, shoulder: 0.7 },
  { dia: 1.525, len: 8, ...pins('styrene', 2), mr: 2, nose: 0.3 },
  { dia: 2.15, len: 10, ...pins('2-56', 2), nosefric: 5 },
  { dia: 6, len: 24, ...pins('4-40', 4), mr: 45, nose: 6 },
  { dia: 7.815, len: 36, ...pins('6-32', 4), nosefric: 20 },
  { dia: 11.8, len: 48, ...pins('8-32', 6), nosefric: 40 },
  { nose: 0 }, { mr: 2, nose: 2 }, { dia: 0.5, len: 200, ...pins('8-32', 50), alt: 60000 },
];
const pick = r => Object.fromEntries(['charge', 'flight', 'charge40', 'overCharge', 'Ptarget', 'Freq', 'Fshear', 'vnc', 'eta', 'altBlend', 'Vgeo', 'Patm']
  .map(k => [k, Number.isFinite(r[k]) ? Number(r[k].toPrecision(12)) : null]));
const vectors = `${JSON.stringify({ version, commit, sha256, base,
  cases: cases.map(input => ({ input, result: pick(original.compute({ ...base, ...input })) })) }, null, 1)}\n`;

const files = { 'engine.mjs': engine, 'vectors.json': vectors };
if (args.includes('--check')) {
  const stale = Object.entries(files).filter(([name, want]) => {
    try { return readFileSync(path.join(OUT, name), 'utf8') !== want; } catch { return true; }
  }).map(([name]) => name);
  console.log(stale.length ? `STALE against the BP Calculator v${version}: ${stale.join(', ')}` : `Up to date with the BP Calculator v${version}.`);
  process.exitCode = stale.length ? 1 : 0;
} else {
  mkdirSync(OUT, { recursive: true });
  for (const [name, want] of Object.entries(files)) writeFileSync(path.join(OUT, name), want);
  console.log(`Copied the engine of the BP Calculator v${version} with ${cases.length} test values.`);
}
