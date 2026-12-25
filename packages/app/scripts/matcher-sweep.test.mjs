import { describe, expect, it, vi } from 'vitest';
import { audit, classify, classifySweep, parseResults } from './matcher-sweep.classify.mjs';
import { matcherBoosterEnabled } from './matcher-inventory.mjs';
import { Window } from 'happy-dom';
import { gzipSync, strToU8, zipSync } from 'fflate';
import { mutations, replaceMutationAnchor, runMutations } from './matcher-sweep.mutate.mjs';
import { appendFileSync, existsSync, readFileSync, readdirSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { main, resetSweepOutput, sourceHash } from './matcher-sweep.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { catalogueSweepExitCode } from './matcher-sweep.catalogue.mjs';
import { resolveMatcherCommit } from './matcher-sweep.revision.mjs';
import { readVerifiedInput } from './matcher-sweep.input.mjs';
import { matchDbMotor, MOTOR_DB } from '../src/services/motorDb.js';
import { matchImportedMotor, resolveDbRow } from '../src/services/motorMatch.js';
import { G80_EQUIVALENT, MOTOR_MATCH_POLICY as P } from '../src/services/motorMatchPolicy.js';
import { importCdx1, parseCdx1Engine } from '../src/services/rasaeroFile.js';
import { importRkt } from '../src/services/rocksimFile.js';
import { exportOrk, importOrk } from '../src/services/orkFile.js';
import { defaultTree, motorMounts } from '../src/tree/treeModel.js';
import { decodeXml } from '../src/services/xmlUtil.js';
import { planImport, planConfigSwitch, resolveImportMotors } from '../src/services/importApply.js';
import { DEFAULT_CONDITIONS } from '../src/services/launchConditions.js';
import { runMatcherInput } from './matcher-sweep.worker.mjs';
import ts from 'typescript';

it('round 2 #19 reports the final match when the curve comes from the .ork', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'matcher-file-curve-'));
  for (const name of ['DOMParser', 'XMLSerializer', 'localStorage', 'fetch']) vi.stubGlobal(name, undefined);
  try {
    const tree = defaultTree();
    const digest = '3'.repeat(32);
    const motors = { [motorMounts(tree)[0].id]: {
      designation: 'ZQ77N', manufacturer: 'Fixture Works', diameter: 0.018, length: 0.07, delay: 5, digest,
    } };
    const xml = exportOrk({ name: 'File curve fixture', tree, motors, activeConfigId: 'flight',
      configs: [{ id: 'flight', name: 'Flight', isDefault: true, motors }] });
    const curve = '<engine code="X77" dia="18" len="70" initWt="25" propWt="10"><data>'
      + '<eng-data t="0" f="0"/><eng-data t="0.1" f="100"/><eng-data t="1" f="0"/></data></engine>';
    const bytes = zipSync({ 'rocket.ork': strToU8(xml), [`thrustcurves/${digest}.rse`]: strToU8(curve) });
    const path = join(dir, 'curve.ork');
    writeFileSync(path, bytes);
    const lib = { importOrk, decodeXml, matchImportedMotor, matchDbMotor, resolveDbRow, MOTOR_DB,
      resolveImportMotors, planImport, planConfigSwitch, DEFAULT_CONDITIONS };
    const rows = [];
    await runMatcherInput({ key: 'curve.ork', path, sha256: createHash('sha256').update(bytes).digest('hex') },
      { baseline: lib, current: lib }, row => rows.push(row));
    expect(rows).toMatchObject([
      { side: 'baseline', status: 'ok', refs: [{ loaded: false }] },
      { side: 'current', status: 'ok', refs: [{ loaded: true, designation: 'ZQ77N', id: expect.stringMatching(/^ex:file-/) }] },
    ]);
  } finally {
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('ABS-IMPORT-1 inventories an oversized .ork on the current side', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'matcher-large-ork-'));
  for (const name of ['DOMParser', 'XMLSerializer', 'localStorage', 'fetch']) vi.stubGlobal(name, undefined);
  try {
    const xml = '<openrocket version="1.10"><rocket><name>Large fixture</name><subcomponents><stage>'
      + '<subcomponents><bodytube><length>0.25</length><radius>0.015</radius></bodytube></subcomponents>'
      + '</stage></subcomponents></rocket><simulations><simulation><flightdata><databranch><datapoint>'
      + '1,'.repeat(33 * 1024 * 1024) + '</datapoint></databranch></flightdata></simulation></simulations></openrocket>';
    const bytes = gzipSync(new TextEncoder().encode(xml));
    const path = join(dir, 'large.ork');
    writeFileSync(path, bytes);
    const lib = { importOrk, decodeXml, resolveImportMotors, planImport, planConfigSwitch, DEFAULT_CONDITIONS };
    const results = [];
    await runMatcherInput({ key: 'large.ork', path, sha256: createHash('sha256').update(bytes).digest('hex') },
      { baseline: lib, current: lib }, row => results.push(row));
    expect(results).toMatchObject([
      { side: 'baseline', status: 'error' },
      { side: 'current', status: 'ok', notes: expect.arrayContaining([expect.stringMatching(/stored flight data.*too large/)]) },
    ]);
  } finally {
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('changes the working fingerprint when worker code, sample repair or engine exports change', () => {
  const root = mkdtempSync(join(tmpdir(), 'matcher-hash-'));
  try {
    const src = join(root, 'packages/app/src'), scripts = join(root, 'packages/app/scripts');
    mkdirSync(src, { recursive: true });
    mkdirSync(scripts, { recursive: true });
    writeFileSync(join(src, 'matcher.ts'), 'export const run = true;');
    for (const name of ['motor-samples.mjs', 'matcher-sweep.loader.mjs', 'matcher-sweep.worker.mjs']) {
      const path = join(scripts, name);
      writeFileSync(path, 'export const run = true;');
      const before = sourceHash(root);
      writeFileSync(path, 'export const run = false;');
      expect(sourceHash(root)).not.toBe(before);
    }
    const engine = join(root, 'packages/engine');
    mkdirSync(engine, { recursive: true });
    const pkg = join(engine, 'package.json');
    writeFileSync(pkg, '{"exports":"./dist/one.js"}');
    const before = sourceHash(root);
    writeFileSync(pkg, '{"exports":"./dist/two.js"}');
    expect(sourceHash(root)).not.toBe(before);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('rejects an unknown baseline option before creating a sweep output directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'matcher-cli-'));
  try {
    const out = join(root, 'out');
    const run = spawnSync(process.execPath, [fileURLToPath(new URL('./matcher-sweep.mjs', import.meta.url)),
      '--manifest', 'unused.tsv', '--out', out, '--basline', 'wanted-ref'], { cwd: root, encoding: 'utf8' });
    if (run.error) throw run.error;
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/Unknown option '--basline'/);
    expect(run.stderr).toContain('--baseline <ref>');
    expect(existsSync(out)).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it.each([
  ['matcher-sweep.catalogue-run', 4],
  ['matcher-sweep.classify', 1],
  ['matcher-sweep.variants', 4],
  ['matcher-sweep.worker', 4],
  ['matcher-sweep.mutate', 1],
])('%s refuses unknown flags before doing work', (name, status) => {
  const script = fileURLToPath(new URL(`./${name}.mjs`, import.meta.url));
  const loader = name === 'matcher-sweep.worker'
    ? ['--experimental-loader', new URL('./matcher-sweep.loader.mjs', import.meta.url).href]
    : [];
  const cwd = mkdtempSync(join(tmpdir(), 'matcher-options-'));
  try {
    const run = spawnSync(process.execPath, [...loader, script, '--not-a-flag'], {
      cwd, encoding: 'utf8', timeout: 20_000, env: { ...process.env, MATCHER_OUT: join(cwd, 'results') },
    });
    if (run.error) throw run.error;
    expect(run.status, run.stderr).toBe(status);
    expect(run.stdout + run.stderr).toContain('No flags.');
    expect(readdirSync(cwd)).toEqual([]);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}, 30_000);

it.each(['packages/app/scripts/work-output', 'packages/app'])('rejects overlapping --out %s before writing', out => {
  const root = mkdtempSync(join(tmpdir(), 'matcher-cli-'));
  try {
    const scripts = join(root, 'packages/app/scripts');
    mkdirSync(scripts, { recursive: true });
    const run = spawnSync(process.execPath, [fileURLToPath(new URL('./matcher-sweep.mjs', import.meta.url)),
      '--manifest', 'unused.tsv', '--out', out], { cwd: root, encoding: 'utf8' });
    if (run.error) throw run.error;
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/--out overlaps a hashed source tree.*\.matcher-sweep/);
    expect(readdirSync(join(root, 'packages/app'))).toEqual(['scripts']);
    expect(readdirSync(scripts)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

describe('matcher sweep launcher and classifier', () => {
  function withSweep(test) {
    const cwd = mkdtempSync(join(tmpdir(), 'matcher-run-'));
    try {
      const out = join(cwd, 'out');
      const fixture = 'first-sim-unloadable.rkt';
      const dir = join(cwd, 'packages/app/src/services/__fixtures__');
      const data = join(cwd, 'packages/app/src/data');
      const engine = join(cwd, 'packages/engine');
      for (const folder of [out, dir, data, engine]) mkdirSync(folder, { recursive: true });
      writeFileSync(join(dir, fixture), 'fixture bytes');
      for (const file of ['motors.json', 'motorCurves.json']) writeFileSync(join(data, file), '{}');
      const pkg = join(engine, 'package.json');
      writeFileSync(pkg, '{"exports":"./dist/one.js"}');
      writeFileSync(join(cwd, 'files.tsv'), `sample\t${join(dir, fixture)}\nfx:${fixture}\t${join(dir, fixture)}\n`);
      const appendResults = env => {
        for (const { key, sha256 } of JSON.parse(readFileSync(env.MATCHER_LIST, 'utf8'))) {
          for (const side of ['baseline', 'current']) {
            appendFileSync(env.MATCHER_OUT, JSON.stringify({ key, sha256, side, status: 'ok', raw: [], refs: [] }) + '\n');
          }
        }
      };
      const run = (batch, spawn, destination = 'out') => main(['--manifest', 'files.tsv', '--out', destination, '--batch', String(batch)], {
        cwd, resolveCommit: () => 'baseline', freeMemory: () => Infinity, spawn,
      });
      test({ run, cwd, out, appendResults, pkg });
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  }

  it('refuses an overlapping output even when the sweep is ready to write', () => withSweep(({ run, cwd }) => {
    const destination = 'packages/app/scripts/work-output';
    const worker = vi.fn();
    expect(() => run(2, worker, destination)).toThrow(/--out overlaps a hashed source tree/);
    expect(existsSync(join(cwd, destination))).toBe(false);
    expect(worker).not.toHaveBeenCalled();
  }));

  it.each(['abc', '0', '-1', '1.5'])('Dec21:S10b-g12 preserves a previous sweep with --limit=%s', limit => withSweep(({ cwd, out }) => {
    const result = join(out, 'complete.json');
    writeFileSync(result, 'previous');
    const spawn = vi.fn(() => ({ status: 0 }));
    expect(() => main(['--manifest', 'files.tsv', '--out', 'out', `--limit=${limit}`],
      { cwd, spawn, resolveCommit: () => 'baseline', freeMemory: () => Infinity })).toThrow(/limit.*positive integer/i);
    expect(readFileSync(result, 'utf8')).toBe('previous');
    expect(spawn).not.toHaveBeenCalled();
  }));

  it('Dec21:S10b-16 refuses a required fixture key pointing to another design', () => withSweep(({ cwd }) => {
    const other = join(cwd, 'another.rkt');
    writeFileSync(other, 'another design');
    const fixture = join(cwd, 'packages/app/src/services/__fixtures__/first-sim-unloadable.rkt');
    writeFileSync(join(cwd, 'files.tsv'), `fx:first-sim-unloadable.rkt\t${fixture}\nfx:first-sim-unloadable.rkt\t${other}\n`);
    const spawn = vi.fn(() => ({ status: 0 }));
    expect(() => main(['--manifest', 'files.tsv', '--out', 'out'],
      { cwd, spawn, resolveCommit: () => 'baseline', freeMemory: () => Infinity })).toThrow(/fixture.*first-sim-unloadable/i);
    expect(spawn).not.toHaveBeenCalled();
  }));

  it('accepts a bare option terminator after the matcher sweep options', () => withSweep(({ cwd, out, appendResults }) => {
    const spawn = vi.fn((_exe, _args, { env }) => {
      appendResults(env);
      return { status: 0 };
    });
    main(['--manifest', 'files.tsv', '--out', 'out', '--'],
      { cwd, spawn, resolveCommit: () => 'baseline', freeMemory: () => Infinity });
    expect(classifySweep(out)).toMatchObject({ pass: true, files: 2 });
  }));

  it('resets reused output in main and classifies only the completed metadata and results', () => withSweep(({ run, out, appendResults }) => {
    for (const name of ['meta.json', 'results.jsonl', 'batches.jsonl', 'complete.json']) writeFileSync(join(out, name), 'old\n');
    writeFileSync(join(out, 'classification.json'), '{"pass":true}');
    const spawn = vi.fn((_exe, _args, { env }) => {
      expect(readFileSync(join(out, 'results.jsonl'), 'utf8')).toBe('');
      expect(readFileSync(join(out, 'batches.jsonl'), 'utf8')).toBe('');
      expect(existsSync(join(out, 'complete.json'))).toBe(false);
      expect(existsSync(join(out, 'classification.json'))).toBe(false);
      appendResults(env);
      return { status: 0 };
    });
    run(2, spawn);
    expect(spawn).toHaveBeenCalledOnce();
    expect(classifySweep(out)).toMatchObject({ pass: true, files: 2 });
    for (const name of ['meta.json', 'results.jsonl']) {
      const path = join(out, name);
      const original = readFileSync(path);
      appendFileSync(path, '\n');
      expect(() => classifySweep(out)).toThrow(/completion record does not match/);
      writeFileSync(path, original);
    }
    rmSync(join(out, 'complete.json'));
    expect(() => classifySweep(out)).toThrow(/Missing or unreadable sweep completion record/);
  }));

  it.each([
    { batch: 1, records: 2, label: 'before the next worker' },
    { batch: 2, records: 4, label: 'after the final worker writes every pair' },
  ])('aborts when engine exports change $label', ({ batch, records }) => withSweep(({ run, out, appendResults, pkg }) => {
    writeFileSync(join(out, 'classification.json'), '{"pass":true}');
    const spawn = vi.fn((_exe, _args, { env }) => {
      appendResults(env);
      writeFileSync(pkg, '{"exports":"./dist/two.js"}');
      return { status: 0 };
    });
    expect(() => run(batch, spawn)).toThrow(/Working sources changed/);
    expect(spawn).toHaveBeenCalledOnce();
    expect(parseResults(readFileSync(join(out, 'results.jsonl'), 'utf8'))).toHaveLength(records);
    expect(() => classifySweep(out)).toThrow(/Missing or unreadable sweep completion record/);
    expect(existsSync(join(out, 'classification.json'))).toBe(false);
  }));
});

it('starts every matcher run with empty results and batch logs in a reused directory', () => {
  const out = mkdtempSync(join(tmpdir(), 'matcher-output-'));
  try {
    for (const name of ['meta.json', 'results.jsonl', 'batches.jsonl']) writeFileSync(join(out, name), 'old\n');
    resetSweepOutput(out, { baseline: 'new' });
    expect(JSON.parse(readFileSync(join(out, 'meta.json'), 'utf8'))).toEqual({ baseline: 'new' });
    for (const name of ['results.jsonl', 'batches.jsonl']) expect(readFileSync(join(out, name), 'utf8')).toBe('');
  } finally { rmSync(out, { recursive: true, force: true }); }
});

it.each(['length', 'baseline', 'digest'])('census metadata describes the importer row with %s evidence', async evidence => {
  const base = { ...MOTOR_DB[0], manufacturerAbbrev: 'Estes', designation: 'C6W', commonName: 'C6',
    diameter: 18, length: 100, motorId: 'long', availability: 'regular', delays: '5' };
  const catalogue = [base, { ...base, designation: 'C6T', motorId: 'short', length: 70 }];
  const ref = { designation: 'C6', manufacturer: 'Estes', diameter: 0.018, length: 0.07, delay: 5,
    ...(evidence === 'digest' ? { digest: 'synthetic' } : {}) };
  const lib = {
    MOTOR_DB: catalogue,
    matchDbMotor: (name, diameter, _rows, maker, context) => matchDbMotor(name, diameter, catalogue, maker, context),
    resolveDbRow: (ref, _deps, owners) => resolveDbRow(ref, { catalogue }, owners),
    bundledDigestOwners: async digest => {
      expect(digest).toBe('synthetic');
      return ['long'];
    },
  };
  if (evidence === 'baseline') {
    delete lib.resolveDbRow;
    delete lib.bundledDigestOwners;
    ref.digest = 'old-baseline-digest';
  }
  const cachedMatch = ref => matchImportedMotor(evidence === 'baseline' ? { ...ref, length: 0 } : ref, { catalogue,
    digestOwners: async () => evidence === 'digest' ? ['long'] : [], fetchSpec: async m => ({
    designation: m.designation, diameter: 0.018, length: m.length / 1000, cgX: 0.035,
    ejectionDelay: 5, times: [0, 1], thrusts: [0, 1], masses: [0.02, 0.01],
  }) });
  // Execute the worker's actual inventory loop without starting its corpus/process lifecycle.
  const worker = readFileSync(new URL('./matcher-sweep.worker.mjs', import.meta.url), 'utf8');
  const loop = worker.slice(worker.indexOf('      for (const [ci, cfg]'), worker.indexOf('      const referenceIndex'));
  expect(loop).toContain('refs.push(');
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  const refs = [];
  await new AsyncFunction('lib', 'imported', 'cachedMatch', 'refs', 'G80_EQUIVALENT', 'resolved', loop)(lib,
    { chosenConfigId: 'one', configs: [{ id: 'one', motors: { mount: ref } }] }, cachedMatch, refs, G80_EQUIVALENT,
    { working: { mount: await cachedMatch(ref) } });
  expect(refs).toHaveLength(1);
  expect(refs[0].id).toBe(evidence === 'length' ? 'short' : 'long');
  if (evidence === 'length') {
    expect(refs[0].reason).toContain("file's motor length");
    expect(refs[0].rivals).toEqual([]);
  } else {
    expect(refs[0].reason).toBeUndefined();
    expect(refs[0].rivals).toEqual(evidence === 'digest' ? [] : ['short']);
    expect(refs[0].designation).toBe('C6W');
  }
});

it.each([true, false])('records the G80 substitution reason only after a successful curve load: %s', async loaded => {
  const original = { ...MOTOR_DB[0], motorId: P.estesG80, manufacturerAbbrev: 'Estes', designation: 'G80', commonName: 'G80', diameter: 29 };
  const target = { ...original, motorId: P.aeroTechG80, manufacturerAbbrev: 'AeroTech', designation: 'G80T' };
  const rival = { ...original, motorId: 'rival', manufacturerAbbrev: 'Other', length: original.length + 10 };
  const catalogue = [original, target, rival];
  const ref = { designation: 'G80', manufacturer: '', diameter: 0.029, length: 0, delay: 7 };
  const lib = { MOTOR_DB: catalogue, resolveDbRow: ref => resolveDbRow(ref, { catalogue }) };
  const how = lib.resolveDbRow(ref).how;
  expect(how.curveEquivalent.motorId).toBe(target.motorId);
  expect(how.rivals.length).toBeGreaterThan(0);
  const cachedMatch = loaded ? ref => matchImportedMotor(ref, { catalogue, exMotors: [], fetchSpec: async m => ({
    designation: m.designation, diameter: 0.029, length: m.length / 1000, cgX: 0.035,
    ejectionDelay: 7, times: [0, 1], thrusts: [0, 1], masses: [0.02, 0.01],
  }) }) : async () => ({ note: 'curve unavailable', missing: 'curve' });
  const worker = readFileSync(new URL('./matcher-sweep.worker.mjs', import.meta.url), 'utf8');
  const loop = worker.slice(worker.indexOf('      for (const [ci, cfg]'), worker.indexOf('      const referenceIndex'));
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  const refs = [];
  await new AsyncFunction('lib', 'imported', 'cachedMatch', 'refs', 'G80_EQUIVALENT', 'resolved', loop)(lib,
    { chosenConfigId: 'one', configs: [{ id: 'one', motors: { mount: ref } }] }, cachedMatch, refs, G80_EQUIVALENT,
    { working: { mount: await cachedMatch(ref) } });
  expect(refs[0].id).toBe(loaded ? target.motorId : original.motorId);
  expect(refs[0].reason).toBe(loaded ? G80_EQUIVALENT : how.reason);
  expect(refs[0].loaded).toBe(loaded);
  expect(refs[0].rivals).toEqual(loaded ? [] : how.rivals.map(m => m.motorId));
});

it('catalogue census has a maintained runner with its command and population', () => {
  const runner = readFileSync(new URL('./matcher-sweep.catalogue-run.mjs', import.meta.url), 'utf8');
  expect(runner).toContain('--experimental-loader ./packages/app/scripts/matcher-sweep.loader.mjs');
  expect(runner).toContain('Unit: unique (maker or makerless, lower-case designation) keys');
  expect(runner).toContain('...catalogueRivalCensus(before, after)');
  expect(runner).toContain('process.exitCode = catalogueSweepExitCode(report.baseline, report.changedPicks)');
  expect(runner).toContain("process.argv[2] ?? join(tmpdir(), 'catalogue-rivals.json')");
  // Dec21:S10b-g13 exercises the wiring to the interrupted-write guard in atomic-write.test.mjs.
  expect(runner).toMatch(/atomicWriteFileSync\(output,/);
  expect(runner).not.toContain('.lane/');
});

it('Dec21:S10b-2 rejects a census report path that would replace its catalogue', () => {
  const script = fileURLToPath(new URL('./matcher-sweep.catalogue-run.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [script, 'packages/app/src/data/../data/motors.json'],
    { encoding: 'utf8', timeout: 20_000 });
  if (run.error) throw run.error;
  expect(run.status, run.stderr).toBe(4);
  expect(run.stderr).toContain('report-file other than motors.json');
});

it('Dec21:S10b-2 rejects a census report path through a catalogue directory junction', () => {
  const script = fileURLToPath(new URL('./matcher-sweep.catalogue-run.mjs', import.meta.url));
  const cwd = mkdtempSync(join(tmpdir(), 'matcher-catalogue-'));
  try {
    const data = join(cwd, 'packages/app/src/data');
    const catalogue = join(data, 'motors.json');
    const alias = join(cwd, 'alias');
    mkdirSync(data, { recursive: true });
    writeFileSync(catalogue, 'original catalogue bytes\n');
    symlinkSync(data, alias, 'junction');
    const run = spawnSync(process.execPath, [script, join(alias, 'motors.json')],
      { cwd, encoding: 'utf8', timeout: 20_000 });
    if (run.error) throw run.error;
    expect(run.status, run.stderr).toBe(4);
    expect(run.stderr).toContain('report-file other than motors.json');
    expect(readFileSync(catalogue, 'utf8')).toBe('original catalogue bytes\n');
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

it('Dec21:S10b-b10 refuses to publish a census if the catalogue changed after loading', () => {
  const script = fileURLToPath(new URL('./matcher-sweep.catalogue-run.mjs', import.meta.url));
  const dataUrl = code => `data:text/javascript,${encodeURIComponent(code)}`;
  const loader = dataUrl(`
    export async function resolve(specifier, context, next) {
      if (!context.parentURL?.endsWith('/matcher-sweep.catalogue-run.mjs')) return next(specifier, context);
      let code;
      if (specifier === 'node:fs') {
        code = 'export const readFileSync = () => String(globalThis.catalogueChanged); export const writeFileSync = () => { throw new Error("unexpected direct write"); };';
      } else if (specifier === './atomic-write.mjs') {
        code = 'export const atomicWriteFileSync = () => { throw new Error("unexpected atomic write"); };';
      } else if (specifier === './matcher-sweep.revision.mjs') {
        code = 'export const resolveMatcherCommit = () => "baseline";';
      } else if (specifier.endsWith('/motorDb.ts')) {
        code = 'globalThis.catalogueChanged = true; export const MOTOR_DB = [];';
      }
      return code ? { url: 'data:text/javascript,' + encodeURIComponent(code), shortCircuit: true } : next(specifier, context);
    }
  `);
  const run = spawnSync(process.execPath, [
    '--import', dataUrl(`import { register } from 'node:module'; register(${JSON.stringify(loader)});`), script,
  ], { encoding: 'utf8', timeout: 20_000 });
  if (run.error) throw run.error;
  expect(run.status).toBe(1);
  expect(run.stderr).toContain('Motor catalogue changed during the census');
});

it('fails changed picks for both spellings of the unchanged-picks baseline', () => {
  const full = '43ce77d7dedf4ec55d2372b018d8dd3ee62c4f53';
  const short = full.slice(0, 8);
  // CI's shallow checkout need not contain the historical commit.
  const resolveCommit = revision => revision === short ? full : revision;
  for (const baseline of [short, full, 'other']) {
    for (const changedPicks of [[], [{}]]) {
      expect(catalogueSweepExitCode(baseline, changedPicks, resolveCommit)).toBe(baseline !== 'other' && changedPicks.length ? 1 : 0);
    }
  }
  const head = resolveMatcherCommit('HEAD');
  expect(resolveMatcherCommit(head.slice(0, 12))).toBe(head);
});

it('ignores legacy and current-format entries compiled with different settings', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'matcher-cache-'));
  const path = new URL('../src/prefs/decimal.ts', import.meta.url);
  const legacyKey = createHash('sha256')
    .update(fileURLToPath(path).replaceAll('\\', '/') + readFileSync(path, 'utf8')).digest('hex');
  writeFileSync(join(dir, `${legacyKey}.txt`), 'compiled with obsolete settings');
  vi.stubEnv('MATCHER_CACHE', dir);
  try {
    const { load, transpileCacheKey } = await import('./matcher-sweep.loader.mjs');
    const modulePath = fileURLToPath(path).replaceAll('\\', '/');
    const source = readFileSync(path, 'utf8');
    const options = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX };
    for (const settings of [{ options: { ...options, inlineSourceMap: true } }, { version: 'old', options }]) {
      const alternateKey = transpileCacheKey(modulePath, source, settings);
      writeFileSync(join(dir, `${alternateKey}.txt`), 'compiled with obsolete settings');
    }
    const result = await load(path.href, {}, () => { throw new Error('loader did not handle TypeScript'); });
    const expected = ts.transpileModule(source, { fileName: modulePath, compilerOptions: options }).outputText;
    expect(result.source).not.toContain('compiled with obsolete settings');
    expect(result.source).toContain('export const DECIMAL');
    expect(result.source).toBe(expected);
    const currentKey = transpileCacheKey(modulePath, source, { version: ts.version, options });
    expect(readFileSync(join(dir, `${currentKey}.txt`), 'utf8')).toBe(expected);
    const keyFor = opts => transpileCacheKey(fileURLToPath(path), 'same source', opts);
    expect(keyFor({ version: 'old' })).not.toBe(keyFor({ version: 'current' }));
    expect(keyFor({ options: { inlineSourceMap: true } })).not.toBe(keyFor({ options: { inlineSourceMap: false } }));
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('catalogue census includes makerless length lookups and counts keys separately from requests', async () => {
  const { catalogueRivalCensus } = await import('./matcher-sweep.catalogue.mjs');
  const row = { ...MOTOR_DB[0], designation: 'C6W', commonName: 'C6', manufacturerAbbrev: 'Estes', diameter: 18, length: 70 };
  const rival = { ...row, motorId: 'rival', length: 74 };
  const before = { MOTOR_DB: [row], displayDesignation: name => name,
    matchDbMotor: () => ({ motor: row, rivals: [] }) };
  const calls = [];
  const after = { ...before, MOTOR_DB: [row, rival], matchDbMotor: (name, diameter, catalogue, maker, _context, _units, _outcome, identity) => {
    expect(catalogue).toBe(after.MOTOR_DB);
    calls.push({ name, diameter, maker, length: identity.lengthMm });
    return { motor: row, rivals: maker === undefined && identity.lengthMm ? [rival] : [] };
  } };
  const result = catalogueRivalCensus(before, after);
  expect(calls).toHaveLength(24); // two names, two makers, two diameters, three lengths (absent/70/74)
  expect(result.lookups).toBe(24);
  expect(result.designationKeys).toBe(4);
  expect(result.keysGainingRivals).toBe(2);
  expect(result.lookupsGainingRivals).toBe(8);
  expect(result.scopes['makerless/with-length'].lookupsGainingRivals).toBe(8);
  expect(result.scopes['named/no-length'].lookupsGainingRivals).toBe(0);
  expect(result.changedPicks).toEqual([]);
});

it('Dec21:S10b-b9 checks removed baseline-only picks without growing the current census', async () => {
  const { catalogueRivalCensus } = await import('./matcher-sweep.catalogue.mjs');
  const row = { ...MOTOR_DB[0], commonName: 'KEEP', designation: 'KEEP' };
  const removed = { ...row, commonName: 'REMOVED', designation: 'REMOVED', motorId: 'removed' };
  const lib = MOTOR_DB => ({ MOTOR_DB, displayDesignation: name => name, matchDbMotor(name) {
    const motor = MOTOR_DB.find(row => row.designation === name);
    return motor && { motor, rivals: [] };
  } });
  const after = lib([row]);
  const result = catalogueRivalCensus(lib([row, removed]), after);
  const same = catalogueRivalCensus(after, after);
  expect(result.lookups).toBe(same.lookups);
  expect(result.scopes).toEqual(same.scopes);
  expect(result.changedPicks).toContainEqual(expect.objectContaining({ before: 'removed', after: null }));
});

it('refuses corpus bytes changed after manifest creation or between baseline and current reads', () => {
  const dir = mkdtempSync(join(tmpdir(), 'matcher-input-'));
  try {
    const path = join(dir, 'sample.ork');
    const original = Buffer.from('<rocket><name>before</name></rocket>');
    writeFileSync(path, original);
    const file = { path, sha256: createHash('sha256').update(original).digest('hex') };
    expect(readVerifiedInput(file)).toEqual(original);
    writeFileSync(path, '<rocket><name>after</name></rocket>');
    expect(() => readVerifiedInput(file)).toThrow('Corpus input changed');
    const worker = readFileSync(new URL('./matcher-sweep.worker.mjs', import.meta.url), 'utf8');
    expect(worker).toContain('const data = readVerifiedInput(file);');
    expect(worker).not.toContain('readFileSync(file.path)');
    const census = readFileSync(new URL('../src/services/motorDigest.census.test.ts', import.meta.url), 'utf8');
    expect(census).toContain('const bytes = new Uint8Array(readVerifiedInput(file));');
    expect(census.indexOf('readVerifiedInput(file)')).toBeLessThan(census.indexOf('seen.has(file.sha256)'));
    expect(census).not.toContain('readFileSync(file.path)');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('handles stray boosters outside a simulation without an inventory error', async () => {
  const win = new Window();
  try {
    const doc = new win.DOMParser().parseFromString('<RASAero><Booster1Engine>G80</Booster1Engine>'
      + '<Booster2Engine>G80</Booster2Engine><SimulationList><Simulation>'
      + '<IncludeBooster1>true</IncludeBooster1><Booster1Engine>G80</Booster1Engine>'
      + '</Simulation></SimulationList></RASAero>', 'text/xml');
    const engines = [...doc.querySelectorAll('Booster1Engine, Booster2Engine')];
    expect(engines.map(el => matcherBoosterEnabled(el, el.closest('Simulation') ?? undefined))).toEqual([false, false, true]);
  } finally { await win.happyDOM.close(); }
});

it('reconciles exact CDX1 suffixes and individual RockSim mount assignments', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'matcher-reconciliation-'));
  try {
    const exact = MOTOR_DB.find(m => m.manufacturerAbbrev === 'Quest' && /-\d+$/.test(m.designation));
    expect(exact).toBeDefined();
    const design = readFileSync(new URL('../src/services/__fixtures__/vb38-dragstudy02.CDX1', import.meta.url), 'utf8');
    const cdx = design.replace(/<SustainerEngine>[^<]*<\/SustainerEngine>/,
      `<SustainerEngine>${exact.designation}  (QU)</SustainerEngine>`)
      .replace('<SimulationList>', '<Notes><Simulation><SustainerEngine>ignored</SustainerEngine></Simulation></Notes><SimulationList>');
    const mount = serial => `<BodyTube><Name>Mount ${serial}</Name><SerialNo>${serial}</SerialNo><OD>26</OD><ID>24</ID><Len>400</Len><IsMotorMount>1</IsMotorMount></BodyTube>`;
    const engine = (serial, delay) => `<EngineSet><EngineCount>1</EngineCount><EngineCode>W4F-Synthetic</EngineCode><EngineMfg>Unknown</EngineMfg><MountSerialNo>${serial}</MountSerialNo><EjectionDelay>${delay}</EjectionDelay></EngineSet>`;
    const simulation = `<SimulationResults><Unknown>${engine(9, 3)}</Unknown><Stage3Engines>${engine(7, 3)}${engine(8, 5)}</Stage3Engines></SimulationResults>`;
    const rkt = `<RockSimDocument><DesignInformation><RocketDesign><Name>Fixture</Name><StageCount>1</StageCount><Stage3Parts>${mount(7)}${mount(8)}</Stage3Parts></RocketDesign></DesignInformation>${simulation.repeat(2)}</RockSimDocument>`;
    const ambiguous = rkt.replaceAll(engine(8, 5), engine(8, 3));
    const oneMount = simulation => `<RockSimDocument><DesignInformation><RocketDesign><Name>Fixture</Name><StageCount>1</StageCount><Stage3Parts>${mount(7)}</Stage3Parts></RocketDesign></DesignInformation>${simulation}</RockSimDocument>`;
    const oneSimulation = (serial, ejection, ignition) => `<SimulationResults><Stage3Engines>${engine(serial, ejection).replace('</EngineSet>', `<IgnitionDelay>${ignition}</IgnitionDelay></EngineSet>`)}</Stage3Engines></SimulationResults>`;
    const decimals = oneMount(oneSimulation(7, '3', '0') + oneSimulation(' 7 ', '3.0', '0.0'));
    const unknownRoute = oneMount(oneSimulation(7, 3, 0) + oneSimulation(99, 3, 0));
    const current = { importRkt, importCdx1, parseCdx1Engine, decodeXml, MOTOR_DB, resolveDbRow,
      matchImportedMotor, resolveImportMotors, planImport, planConfigSwitch, DEFAULT_CONDITIONS };
    // A frozen importer returns configurations but ignores the diagnostic out parameter.
    // The test takes the same fallback regardless of what code is committed.
    const baseline = { ...current, importRkt: input => importRkt(input), parseCdx1Engine: undefined };
    for (const name of ['DOMParser', 'XMLSerializer', 'localStorage', 'fetch']) vi.stubGlobal(name, undefined);
    const results = [];
    for (const [key, xml] of [['suffix.cdx1', cdx], ['mounts.rkt', rkt], ['ambiguous.rkt', ambiguous],
      ['decimals.rkt', decimals], ['unknown-route.rkt', unknownRoute]]) {
      const path = join(dir, key);
      writeFileSync(path, xml);
      await runMatcherInput({ key, path, sha256: createHash('sha256').update(xml).digest('hex') }, { baseline, current },
        row => results.push(row));
    }
    const suffix = results.find(row => row.key === 'suffix.cdx1' && row.side === 'current');
    // Dec21:S10b-b8: only SimulationList children count toward the importer's ordinals.
    expect.soft(suffix).toMatchObject({ status: 'ok', raw: [
      { original: 'ignored', resolved: [], excluded: expect.stringContaining('ineligible') },
      { designation: exact.designation, config: 'rasaero-sim-1', resolved: [0] },
    ] });
    const pair = results.filter(row => row.key === 'mounts.rkt');
    for (const mounts of pair) {
      expect.soft(mounts).toMatchObject({ status: 'ok', raw: [
        { mount: '9', resolved: [], excluded: expect.any(String) }, { mount: '7', resolved: [0] }, { mount: '8', resolved: [1] },
        { mount: '9', resolved: [], excluded: expect.any(String) },
        { mount: '7', resolved: [0], reconciliation: 'folded duplicate simulation' },
        { mount: '8', resolved: [1], reconciliation: 'folded duplicate simulation' },
      ] });
      expect(mounts.refs.map(row => row.ref.statedDelay)).toEqual([3, 5]);
    }
    const meta = { selectedFiles: 1, expectedFiles: 1 };
    expect.soft(audit(meta, pair)).toMatchObject({ pass: true, failures: [], table: { unchanged: 6 } });
    const decimalPair = results.filter(row => row.key === 'decimals.rkt');
    for (const decimal of decimalPair) {
      expect.soft(decimal).toMatchObject({ status: 'ok', raw: [
        { mount: '7', resolved: [0], reconciliation: 'direct' },
        { mount: '7', resolved: [0], reconciliation: 'folded duplicate simulation' },
      ] });
      expect.soft(decimal.refs).toHaveLength(1);
    }
    expect.soft(audit(meta, decimalPair)).toMatchObject({ pass: true, failures: [], table: { unchanged: 2 } });
    const unknownPair = results.filter(row => row.key === 'unknown-route.rkt');
    expect.soft(unknownPair.find(row => row.side === 'baseline').raw[1]).toMatchObject({
      resolved: [], unresolved: expect.stringContaining('mount attribution'),
    });
    expect.soft(audit(meta, unknownPair)).toMatchObject({ pass: false, table: { UNVERIFIABLE: 1 } });
    const ambiguousPair = results.filter(row => row.key === 'ambiguous.rkt');
    const frozen = ambiguousPair.find(row => row.side === 'baseline');
    expect.soft(frozen.raw.filter(row => row.mount !== '9')).toHaveLength(4);
    for (const row of frozen.raw.filter(row => row.mount !== '9')) {
      expect.soft(row).toMatchObject({ resolved: [], unresolved: expect.stringContaining('mount attribution') });
    }
    expect(audit(meta, ambiguousPair)).toMatchObject({ pass: false, table: { unchanged: 2, UNVERIFIABLE: 4 } });
  } finally {
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

it('classifies empty JSONL as an incomplete manifest rather than a JSON error', () => {
  const report = audit({ selectedFiles: 0, expectedFiles: 1 }, parseResults('\n \n'));
  expect(report.pass).toBe(false);
  expect(report.failures).toContain('Partial manifest');
  expect(parseResults('{"key":"one"}\n\n')).toEqual([{ key: 'one' }]);
});

describe('mutation harness anchor guards', () => {
  it('keeps every listed mutant anchored to current source exactly once', () => {
    for (const [name, file, anchor, replacement] of mutations) {
      const url = new URL(file.startsWith('../scripts/') ? file : `../src/services/${file}`, import.meta.url);
      const source = readFileSync(url, 'utf8');
      expect(replaceMutationAnchor(source, anchor, replacement, name), name).not.toBe(source);
    }
  });
  it('guards retained folded evidence with a live source anchor', () => {
    const source = readFileSync(new URL('../src/services/rocksimFile.ts', import.meta.url), 'utf8');
    const [name, , anchor, replacement] = mutations.find(([name]) => name === 'config-evidence-folding');
    expect(replaceMutationAnchor(source, anchor, replacement, name)).not.toBe(source);
  });
  it('does not linearly search simulation nodes for RASAero nozzle notes', () => {
    const source = readFileSync(new URL('../src/services/rasaeroFile.ts', import.meta.url), 'utf8');
    expect(source).not.toContain('sims.indexOf(');
  });
  it('does not rewrite CDATA inside comments or linearly search simulations per motor', () => {
    const source = readFileSync(new URL('./matcher-sweep.worker.mjs', import.meta.url), 'utf8');
    expect(source).not.toContain('.replace(/<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>/g');
    expect(source).not.toContain('sims.indexOf(');
    expect(source).not.toContain(".closest('Simulation')");
  });
  it('refuses missing and ambiguous anchors before replacing source', () => {
    expect(() => replaceMutationAnchor('one', 'absent', 'x', 'missing')).toThrow('expected 1 hit, found 0');
    expect(() => replaceMutationAnchor('one one', 'one', 'x', 'duplicate')).toThrow('expected 1 hit, found 2');
    expect(replaceMutationAnchor('one two', 'one', 'x', 'unique')).toBe('x two');
  });

  it('mutates physical-evidence multiple sets separately from diagnostic burn time', () => {
    const source = readFileSync(new URL('../src/services/rocksimMotorEvidence.ts', import.meta.url), 'utf8');
    const [, , anchor, replacement] = mutations.find(([name]) => name === 'rkt-evidence-multiple-sets');
    const changed = replaceMutationAnchor(source, anchor, replacement, 'rkt-evidence-multiple-sets');
    const split = source.indexOf('export function rocksimMotorEvidence');
    expect(changed.slice(0, split)).toBe(source.slice(0, split));
    expect(changed.slice(split)).not.toBe(source.slice(split));
  });
});
describe('ci-6: mutation harness baseline (fake spawn, nothing written)', () => {
  const anchor = (name) => mutations.find(([n]) => n === name)[2];
  const text = `start\n${anchor('g80-maker')}\n${anchor('sweep-parse')}\nend\n`;
  const fake = (statuses) => {
    const files = new Map(), writes = [], spawned = [];
    const read = (path) => { if (!files.has(path)) files.set(path, text); return files.get(path); };
    const write = (path, text) => { writes.push(path); if (files.has(path)) files.set(path, text); };
    const spawn = (_node, args) => {
      spawned.push(args[2]);
      const status = statuses.shift() ?? 1;
      return { status, stdout: status === 1 ? 'AssertionError' : '', stderr: '' };
    };
    return { files, writes, spawned, options: { root: '/repo', vitest: 'vitest.mjs', spawn, read, write, mkdir: () => {}, log: () => {} } };
  };

  it('aborts non-zero before mutating anything when a target suite fails unmutated', () => {
    const f = fake([0, 1]);
    expect(runMutations(['g80-maker', 'sweep-parse'], f.options)).toBe(1);
    expect(f.spawned).toEqual(['src/services/motorMatch.policy.test.ts', 'scripts/matcher-sweep.test.mjs']);
    expect(f.writes.filter((path) => f.files.has(path))).toEqual([]);
  });

  it('runs each selected target unmutated first, then the mutants, and restores every source', () => {
    const f = fake([0, 0, 1, 1]);
    expect(runMutations(['g80-maker', 'sweep-parse'], f.options)).toBe(0);
    expect(f.spawned).toEqual(['src/services/motorMatch.policy.test.ts', 'scripts/matcher-sweep.test.mjs',
      'src/services/motorMatch.policy.test.ts', 'scripts/matcher-sweep.test.mjs']);
    expect(f.files.size).toBe(2);
    for (const [path, now] of f.files) expect(now, path).toBe(text);
    const survived = fake([0, 0, 0, 1]);
    expect(runMutations(['g80-maker', 'sweep-parse'], survived.options)).toBe(1);
  });

  it('refuses an unknown mutant name instead of running nothing and passing', () => {
    const f = fake([0, 1]);
    expect(runMutations(['g80-maker', 'no-such-mutant'], f.options)).toBe(1);
    expect(f.spawned).toEqual([]);
  });

  it('preflights the entire selection before starting any suites or writes', () => {
    const f = fake([0, 0, 1, 1]);
    expect(runMutations(['g80-maker', 'open-note'], f.options)).toBe(1);
    expect(f.spawned).toEqual([]);
    expect(f.writes).toEqual([]);
  });
});

describe('matcher sweep accounting (no local corpus needed)', () => {
  const meta = { selectedFiles: 1, expectedFiles: 1 };
  const record = side => ({ key: 'fixture', side, status: 'ok', sha256: 'hash', raw: [{ ordinal: 0, designation: 'C6', resolved: [0] }], refs: [{ id: 'c6', loaded: true }] });
  it.each([
    { opened: 'unloadable' },
    { openNote: undefined },
    { switches: [{ config: 'other' }] },
    { switches: [] },
  ])('fails an unexplained import-plan change even when motor references agree: %j', patch => {
    const plan = { opened: 'flyable', openNote: 'open caution', switches: [{ config: 'other', note: 'switch caution' }] };
    const report = audit(meta, [{ ...record('baseline'), ...plan }, { ...record('current'), ...plan, ...patch }]);
    expect(report.pass).toBe(false);
    expect(report.noteChanges).toBe(0);
    expect(report.planChanges).toEqual([expect.objectContaining({ key: 'fixture' })]);
  });
  it('accepts only the reviewed per-file before and after plans for an oracle-approved improvement', () => {
    const before = { opened: 'default', openNote: 'Motor unavailable', switches: [{ config: 'other', note: null }] };
    const after = { ...before, openNote: null };
    const raw = [{ ordinal: 0, designation: 'G80', resolved: [0] }];
    const b = { ...record('baseline'), ...before, raw, refs: [{ id: null, loaded: false }] };
    const c = { ...record('current'), ...after, raw, refs: [{ id: '5f4294d20002310000000068', loaded: true }] };
    const reviewed = { fixture: { before, after } };
    expect(audit(meta, [b, c], reviewed)).toMatchObject({ pass: true, table: { 'none→right': 1 },
      planChanges: [{ key: 'fixture', fields: ['openNote'], before, after }] });
    expect(audit(meta, [b, { ...c, opened: 'other' }], reviewed).pass).toBe(false);
    expect(audit(meta, [{ ...b, openNote: 'Different caution' }, c], reviewed).pass).toBe(false);
    expect(audit(meta, [{ ...b, key: 'elsewhere' }, { ...c, key: 'elsewhere' }], reviewed).pass).toBe(false);
  });
  it('classifies against independent allowed identities, including unavailable and unknown truth', () => {
    const right = { id: 'right', loaded: true }, wrong = { id: 'wrong', loaded: true }, none = { id: null, loaded: false };
    expect(classify(right, wrong, ['right'])).toBe('right→wrong');
    expect(classify(right, none, ['right'])).toBe('right→nothing');
    expect(classify(none, wrong, ['right'])).toBe('none→wrong');
    expect(classify(none, right, ['right'])).toBe('none→right');
    expect(classify(wrong, right, ['right'])).toBe('wrong→right');
    expect(classify(wrong, none, [])).toBe('wrong→nothing');
    expect(classify(wrong, { id: 'wrong2', loaded: true }, ['right'])).toBe('wrong→wrong');
    expect(classify(wrong, right, null)).toBe('UNVERIFIABLE');
  });
  it('requires complete paired input, parsing, ordinals and raw/importer reconciliation', () => {
    const b = record('baseline'), c = record('current');
    expect(audit(meta, [b, c]).pass).toBe(true);
    expect(audit({ ...meta, expectedFiles: 2 }, [b, c]).pass).toBe(false);
    expect(audit({ selectedFiles: 2, expectedFiles: 2 }, [b, c]).pass).toBe(false);
    expect(audit(meta, [b]).pass).toBe(false);
    expect(audit(meta, [b, { ...c, status: 'error' }]).pass).toBe(false);
    expect(audit(meta, [b, { ...c, raw: [] }]).pass).toBe(false);
    expect(audit(meta, [b, { ...c, raw: [{ ordinal: 0, designation: 'C6' }] }]).pass).toBe(false);
    expect(audit(meta, [b, { ...c, refs: [...c.refs, { id: 'hidden', loaded: true }] }]).pass).toBe(false);
    expect(audit(meta, [b, { ...c, refs: [{ id: 'unknown-change', loaded: true }] }]).pass).toBe(false);
    expect(audit(meta, [b, { ...c, sha256: 'changed-input' }]).pass).toBe(false);
  });
  it('rejects each forbidden transition even when the oracle is known', () => {
    const b = record('baseline'), c = record('current');
    b.raw[0].designation = c.raw[0].designation = 'G80';
    const right = { id: '5f4294d20002310000000068', loaded: true };
    const wrong = { id: 'different-motor', loaded: true };
    const none = { id: null, loaded: false };
    for (const [from, to] of [[right, wrong], [right, none], [none, wrong]]) {
      expect(audit(meta, [{ ...b, refs: [from] }, { ...c, refs: [to] }]).pass).toBe(false);
    }
  });
});
