import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { presetKey } from './manufacturers.mjs';
import { CORRECTIONS, describeCd, setAt } from './apply-preset-corrections.mjs';

it('J4 r2 S10b-g1 watches the corrected upstream decimal strings without float residue', () => {
  const target = partNo => CORRECTIONS.find(c => c.upstream?.partNo === partNo).upstream.fields.OutsideDiameter.good;
  expect(target('NB20-2')).toBe('18.034');
  expect(target('NB80-4')).toBe('64.9732');
});

const here = dirname(fileURLToPath(import.meta.url));
// Scratch copies live in the OS temp folder, as every other script test's do: a
// folder of copied .mjs files under scripts/ is read mid-test by the repository
// scans (repository-policy.test.mjs walks this folder) and outlives a crashed run.
const scratch = tmpdir();
const shipped = JSON.parse(readFileSync(join(here, '../src/data/presets.json'), 'utf8'));
const rocketariumRing = 'CenteringRing|rocketarium|cr5080w';
const correctedRingDescription = '2.556 x 0.978 x 0.125 in lite-ply';
const shippedRing = shipped.presets.find(p => presetKey(p) === rocketariumRing);
it('S3d-g5 ships the corrected Rocketarium CR5080-W description and dimensions in metres', () => {
  expect(shippedRing).toMatchObject({ description: correctedRingDescription,
    insideDiameter: 0.0248412, outsideDiameter: 0.0649224, length: 0.003175 });
});
// r3 leaves catalogue regeneration to Claude. Existing CLI fixtures start from
// the corrected baseline; the recovery cases below independently reinsert all
// five bad LOC densities, then require their exact removal and repeat safety.
const locLineKeys = ['36', '50', '58', '78', '86'].map(p => `Parachute|locprecision|lp${p}`);
for (const key of locLineKeys) delete shipped.presets.find(p => presetKey(p) === key).lineMaterial.density;
const retiredMasses = {
  'BodyTube|apogee|10064': [0.0081],
  'TubeCoupler|quest|10100': [0.0283495231],
  'TubeCoupler|quest|10104': [0.0283495231],
  'Transition|semroc|ta5055lr': [0.020128161401],
  'BodyTube|quest|10311': [0.001417476155],
  'EngineBlock|quest|14005': [0.000283495231],
  'Transition|semroc|bc1050r': [0.030900980179],
  'NoseCone|fliskits|ncb201o': [0.000283495231],
  'NoseCone|fliskits|ncb25p': [0.000283495231],
  'EngineBlock|quest|14101': [0.00001],
  'BodyTube|quest|10315': [0.000283495231],
  'BodyTube|fliskits|bt50529': [0.0005953399851],
  'NoseCone|semroc|bnc3a': [0.000283495231],
  'BodyTube|quest|9527': [0.001417476155],
  'NoseCone|rocketarium|bt80knosecone825long': [0.076],
  'NoseCone|rocketarium|bt70nosecone75long': [0.059],
  'NoseCone|aerotech|11261': [0.0680389],
  'Transition|semroc|btc20bbr': [0.00595339985625],
  'Parachute|rocketman|tc24': [0.015],
};
const replacementMasses = {
  'NoseCone|rocketarium|bt80knosecone825long': 0.072,
  'NoseCone|rocketarium|bt70nosecone75long': 0.062,
  'NoseCone|aerotech|11261': 0.106,
  'Parachute|rocketman|tc24': 0.023,
};
/**
 * Corrections upstream has since made itself (RETIRED_MASS_CORRECTIONS): no
 * longer applied or watched, their bad masses still retired. Value: the mass
 * the shipped row holds, upstream's own.
 */
const retiredCorrections = { 'Transition|semroc|btc20bbr': 0.0232466089625 };
const serialize = (db) => JSON.stringify(db, null, 1) + '\n';

const recoveryCorrections = [
  ...['stc236', 'std440', 'std660'].map(p => [`Streamer|fliskits|${p}`, 90, 0.09]),
  ...['rs118', 'rs124', 'rs136', 'rs224', 'rs236', 'rsw36', 'sm1a'].map(p => [`Streamer|semroc|${p}`, 90, 0.09]),
  ...['24', '36', '48', '60', '72', '84'].map(p => [`Parachute|giantleap|tac${p}`, 0.00006685, 0.06685]),
  ['Parachute|estes|302262', undefined, 0.0235],
  ...['12', '16', '20', '24', '32'].map(p => [`Parachute|semroc|cp${p}`, undefined, 0.0235]),
  ['Streamer|publicmissiles|pmltbd123', undefined, 0.046952679179544],
  ...['14', '18', '24', '30', '36'].map(p => [`Parachute|semroc|pn${p}`, undefined, 0.06685]),
  ...['036', '048', '060', '072', '084', '096', '120'].map(p => [`Parachute|fruitychutes|ifc${p}n`, undefined, 0.003718285, 'lineMaterial']),
  ...locLineKeys.map(key => [key, 0.186020865374, undefined, 'lineMaterial']),
];

it.each(locLineKeys)('r3 durably removes the impossible LOC LINE density on %s', key => {
  const c = CORRECTIONS.find(c => c.key === key && c.fields['lineMaterial.density']);
  expect(c?.fields).toEqual({ 'lineMaterial.density': { bad: 0.186020865374, good: undefined } });
  expect(c?.why).toBeTruthy();
  expect(c?.unwatched).toBeTruthy();
});

it('r3 setAt removes a nested LINE density without losing its material identity', () => {
  const row = { lineMaterial: { name: 'nylon', type: 'LINE', density: 0.186020865374 } };
  setAt(row, 'lineMaterial.density', undefined);
  expect(Object.hasOwn(row.lineMaterial, 'density')).toBe(false);
  expect(row.lineMaterial).toEqual({ name: 'nylon', type: 'LINE' });
  expect(() => setAt({}, 'lineMaterial.density', undefined)).toThrow('MISSING PARENT');
});

it('J4 V211-5 setAt refuses a missing dotted parent with its path', () => {
  expect(() => setAt({}, 'material.density', 0.0235)).toThrow('material.density');
});

describe('recovery material density corrections CLI', () => {
  let dir, path, script, db;
  beforeEach(() => {
    dir = mkdtempSync(join(scratch, 'preset-recovery-corrections-'));
    mkdirSync(join(dir, 'scripts'));
    copyFileSync(join(here, '../../../scripts/is-main.mjs'), join(dir, 'scripts/is-main.mjs'));
    mkdirSync(join(dir, 'packages/app/scripts'), { recursive: true });
    mkdirSync(join(dir, 'packages/app/src/data'), { recursive: true });
    for (const file of ['apply-preset-corrections.mjs', 'manufacturers.mjs', 'atomic-write.mjs']) {
      copyFileSync(join(here, file), join(dir, 'packages/app/scripts', file));
    }
    script = join(dir, 'packages/app/scripts/apply-preset-corrections.mjs');
    path = join(dir, 'packages/app/src/data/presets.json');
    db = structuredClone(shipped);
    for (const [key, bad, , field = 'material'] of recoveryCorrections) {
      expect(db.presets.filter(p => presetKey(p) === key)).toHaveLength(1);
      db.presets.find(p => presetKey(p) === key)[field].density = bad;
    }
  });
  afterEach(() => {
    if (dir && dirname(dir) === scratch) rmSync(dir, { recursive: true, force: true });
  });
  const run = () => spawnSync(process.execPath, [script], { encoding: 'utf8' });

  it('S13a-7-3 replaces the copied Rocketarium ring description alongside its geometry', () => {
    const ring = db.presets.find(p => presetKey(p) === rocketariumRing);
    Object.assign(ring, { description: '2.178x1.00x.05thk lite-ply', outsideDiameter: 0.0553212,
      insideDiameter: 0.0254, length: 0.00127 });
    writeFileSync(path, serialize(db));
    const first = run();
    expect(first.status, first.stdout + first.stderr).toBe(0);
    const fixed = JSON.parse(readFileSync(path, 'utf8')).presets.find(p => presetKey(p) === rocketariumRing);
    expect(fixed.description).toBe(correctedRingDescription);
    expect([fixed.outsideDiameter, fixed.insideDiameter, fixed.length]).toEqual([0.0649224, 0.0248412, 0.003175]);
    const second = run();
    expect(second.status, second.stdout + second.stderr).toBe(0);
    expect(second.stdout).toContain('0 field(s) applied');
  });

  it('changes exactly the reviewed densities, preserves listed masses, and is idempotent', () => {
    writeFileSync(path, serialize(db));
    const first = run();
    expect(first.status, first.stdout + first.stderr).toBe(0);
    expect(first.stdout).toContain('40 field(s) applied');
    for (const [key, , good, field = 'material'] of recoveryCorrections) db.presets.find(p => presetKey(p) === key)[field].density = good;
    expect(readFileSync(path, 'utf8')).toBe(serialize(db));
    const second = run();
    expect(second.status, second.stdout + second.stderr).toBe(0);
    expect(second.stdout).toContain('0 field(s) applied');
    expect(readFileSync(path, 'utf8')).toBe(serialize(db));
  });

  it.each(recoveryCorrections)('refuses an unexpected density on %s without writing', (key, _bad, _good, field = 'material') => {
    db.presets.find(p => presetKey(p) === key)[field].density = 0.12345;
    const raw = serialize(db);
    writeFileSync(path, raw);
    const result = run();
    expect(result.status, result.stdout + result.stderr).toBe(1);
    expect(result.stderr).toContain(`UNEXPECTED VALUE at ${key} ${field}.density`);
    expect(readFileSync(path, 'utf8')).toBe(raw);
  });

  it.each(['missing', 'name', 'type'])('J4 V211-5 refuses a %s corrected material without writing', surprise => {
    const row = db.presets.find(p => presetKey(p) === 'Parachute|semroc|cp12');
    if (surprise === 'missing') delete row.material;
    else row.material[surprise] = 'unexpected';
    const raw = serialize(db);
    writeFileSync(path, raw);
    const result = run();
    expect(result.status, result.stdout + result.stderr).not.toBe(0);
    expect(result.stderr).toContain('Parachute|semroc|cp12 material.density');
    expect(readFileSync(path, 'utf8')).toBe(raw);
  });

  it.each(['missing', 'name', 'type'])('r3 refuses a %s LOC LINE material before removing density', surprise => {
    const row = db.presets.find(p => presetKey(p) === locLineKeys[0]);
    if (surprise === 'missing') delete row.lineMaterial;
    else row.lineMaterial[surprise] = 'unexpected';
    const raw = serialize(db);
    writeFileSync(path, raw);
    const result = run();
    expect(result.status, result.stdout + result.stderr).not.toBe(0);
    expect(result.stderr).toContain(`UNEXPECTED MATERIAL at ${locLineKeys[0]} lineMaterial.density`);
    expect(readFileSync(path, 'utf8')).toBe(raw);
  });

  it.each(['missing', 'duplicate'])('refuses a %s recovery row without writing', surprise => {
    const key = recoveryCorrections[0][0];
    if (surprise === 'missing') db.presets = db.presets.filter(p => presetKey(p) !== key);
    else db.presets.push(structuredClone(db.presets.find(p => presetKey(p) === key)));
    const raw = serialize(db);
    writeFileSync(path, raw);
    const result = run();
    expect(result.status, result.stdout + result.stderr).toBe(1);
    expect(result.stderr).toContain(key);
    expect(readFileSync(path, 'utf8')).toBe(raw);
  });
});

describe.each(Object.entries(retiredMasses).filter(([key]) => !(key in retiredCorrections)))('%s mass correction CLI', (key, [bad]) => {
  const good = replacementMasses[key];
  const isTarget = (p) => presetKey(p) === key;
  let dir, path, script, db;
  beforeEach(() => {
    dir = mkdtempSync(join(scratch, 'preset-corrections-'));
    mkdirSync(join(dir, 'scripts'));
    copyFileSync(join(here, '../../../scripts/is-main.mjs'), join(dir, 'scripts/is-main.mjs'));
    mkdirSync(join(dir, 'packages/app/scripts'), { recursive: true });
    mkdirSync(join(dir, 'packages/app/src/data'), { recursive: true });
    for (const file of ['apply-preset-corrections.mjs', 'manufacturers.mjs', 'atomic-write.mjs']) {
      copyFileSync(join(here, file), join(dir, 'packages/app/scripts', file));
    }
    script = join(dir, 'packages/app/scripts/apply-preset-corrections.mjs');
    path = join(dir, 'packages/app/src/data/presets.json');
    db = structuredClone(shipped);
    expect(db.presets.filter(isTarget)).toHaveLength(1);
    db.presets.find(isTarget).mass = bad;
  });
  afterEach(() => {
    if (dir && dirname(dir) === scratch) rmSync(dir, { recursive: true, force: true });
  });
  const run = () => spawnSync(process.execPath, [script], { encoding: 'utf8' });

  it('corrects only the known bad mass and is byte-stable on a second run', () => {
    writeFileSync(path, serialize(db));
    const first = run();
    expect(first.status, first.stdout + first.stderr).toBe(0);
    if (good === undefined) delete db.presets.find(isTarget).mass;
    else db.presets.find(isTarget).mass = good;
    expect(readFileSync(path, 'utf8')).toBe(serialize(db));
    const retiredPath = join(dir, 'packages/app/src/data/retiredPresetMasses.json');
    const retired = readFileSync(retiredPath, 'utf8');
    expect(JSON.parse(retired)).toEqual(retiredMasses);
    // The committed browser input must stay in sync with the correction table.
    expect(readFileSync(join(here, '../src/data/retiredPresetMasses.json'), 'utf8')).toBe(retired);
    const second = run();
    expect(second.status, second.stdout + second.stderr).toBe(0);
    expect(second.stdout).toContain('0 field(s) applied');
    expect(readFileSync(path, 'utf8')).toBe(serialize(db));
    expect(readFileSync(retiredPath, 'utf8')).toBe(retired);
  });

  it('generates retired masses for replacement corrections and for already corrected data', () => {
    // Exercise the actual CLI with a replacement correction, not only removal.
    // Scope the replacement to this entry: three parts share the 0.01 oz value.
    const source = readFileSync(script, 'utf8');
    const start = source.indexOf(`key: '${key}',`);
    writeFileSync(script, source.slice(0, start) + source.slice(start).replace(
      `mass: { bad: ${bad}, good: ${good} }`,
      `mass: { bad: ${bad}, good: 0.004 }`,
    ));
    db.presets.find(isTarget).mass = 0.004;
    writeFileSync(path, serialize(db));
    const result = run();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'packages/app/src/data/retiredPresetMasses.json'), 'utf8')))
      .toEqual(retiredMasses);
    expect(readFileSync(path, 'utf8')).toBe(serialize(db));
  });

  it.each(['unexpected mass', 'missing row', 'duplicate key'])('refuses %s without writing', (surprise) => {
    const row = db.presets.find(isTarget);
    if (surprise === 'unexpected mass') row.mass = 0.01;
    if (surprise === 'missing row') db.presets = db.presets.filter((p) => !isTarget(p));
    if (surprise === 'duplicate key') db.presets.push({ ...row });
    const raw = serialize(db);
    writeFileSync(path, raw);
    const result = run();
    expect(result.status, result.stdout + result.stderr).toBe(1);
    expect(result.stderr).toContain(key);
    expect(readFileSync(path, 'utf8')).toBe(raw);
    expect(existsSync(join(dir, 'packages/app/src/data/retiredPresetMasses.json'))).toBe(false);
  });
});

describe.each(Object.entries(retiredCorrections))('%s: a retired correction', (key, upstreamMass) => {
  const isTarget = (p) => presetKey(p) === key;
  let dir, path, script;
  beforeEach(() => {
    dir = mkdtempSync(join(scratch, 'preset-corrections-'));
    mkdirSync(join(dir, 'scripts'));
    copyFileSync(join(here, '../../../scripts/is-main.mjs'), join(dir, 'scripts/is-main.mjs'));
    mkdirSync(join(dir, 'packages/app/scripts'), { recursive: true });
    mkdirSync(join(dir, 'packages/app/src/data'), { recursive: true });
    for (const file of ['apply-preset-corrections.mjs', 'manufacturers.mjs', 'atomic-write.mjs']) {
      copyFileSync(join(here, file), join(dir, 'packages/app/scripts', file));
    }
    script = join(dir, 'packages/app/scripts/apply-preset-corrections.mjs');
    path = join(dir, 'packages/app/src/data/presets.json');
  });
  afterEach(() => {
    if (dir && dirname(dir) === scratch) rmSync(dir, { recursive: true, force: true });
  });
  const run = () => spawnSync(process.execPath, [script], { encoding: 'utf8' });

  it('is no longer applied or watched, and the shipped row holds the upstream mass', async () => {
    const { CORRECTIONS, RETIRED_MASS_CORRECTIONS } = await import('./apply-preset-corrections.mjs');
    expect(CORRECTIONS.some((c) => c.key === key)).toBe(false);
    expect(RETIRED_MASS_CORRECTIONS.find((r) => r.key === key)?.bad).toBe(retiredMasses[key][0]);
    expect(shipped.presets.filter(isTarget).map((p) => p.mass)).toEqual([upstreamMass]);
  });

  it('leaves the row alone and still retires its old mass', () => {
    const raw = serialize(shipped);
    writeFileSync(path, raw);
    const result = run();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(readFileSync(path, 'utf8')).toBe(raw);
    const retired = readFileSync(join(dir, 'packages/app/src/data/retiredPresetMasses.json'), 'utf8');
    expect(JSON.parse(retired)).toEqual(retiredMasses);
    expect(readFileSync(join(here, '../src/data/retiredPresetMasses.json'), 'utf8')).toBe(retired);
  });

  it('refuses without writing when a regeneration brings the old mass back', () => {
    const db = structuredClone(shipped);
    db.presets.find(isTarget).mass = retiredMasses[key][0];
    const raw = serialize(db);
    writeFileSync(path, raw);
    const result = run();
    expect(result.status, result.stdout + result.stderr).toBe(1);
    expect(result.stderr).toContain(`RETIRED CORRECTION NEEDED AGAIN: ${key}`);
    expect(readFileSync(path, 'utf8')).toBe(raw);
    expect(existsSync(join(dir, 'packages/app/src/data/retiredPresetMasses.json'))).toBe(false);
  });
});

it('writes both Cd figures into a description once, and refuses one that states neither', () => {
  const once = describeCd('SkyAngle Classic 44 [Cd 1.87 (7 oz) 63.6 in^3]', 1.87, 1.21);
  expect(once).toBe('SkyAngle Classic 44 [Cd 1.21, maker states 1.87 (7 oz) 63.6 in^3]');
  expect(describeCd(once, 1.87, 1.21)).toBe(once);
  expect(describeCd('Ballistic Parachute [Cd .97 (3.3 oz) 28.27 in^3]', 0.97, 0.83)).toContain('[Cd 0.83, maker states 0.97 (');
  expect(() => describeCd('SkyAngle Classic 44', 1.87, 1.21)).toThrow('UNEXPECTED DESCRIPTION');
});
