import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkMotorCorrections, checkNozzleSource, checkOpenMeteoShape, checkThrustCurve, checkOpenMeteoTerms, main, motorCorrectionVerdicts, OPEN_METEO_HOURLY_UNITS,
  openMeteoHourlyProblems, DEFAULT_CHECKS, checkCorrections, checkHead, checkOpenRocketReleases, OPENROCKET_RELEASE_SEEN, checkWatch, aerotechDocumentLinks,
} from '../../../scripts/check-upstream.mjs';
import {
  auditFix, checkAdvisories, npmAdvisories, runtimeNodes, wranglerAdvisories, wranglerPins,
} from '../../../scripts/upstream-advisories.mjs';
import { RETIRED_CORRECTIONS, retired } from './motor-corrections.testSupport.mjs';
import { CORRECTIONS, MATERIAL_CORRECTIONS, UPSTREAM_WATCH } from './apply-preset-corrections.mjs';
import { createThrustcurveFetch, ThrustcurveChallengeError, ThrustcurveUnavailableError } from './thrustcurve-client.mjs';
import * as thrustcurveClient from './thrustcurve-client.mjs';
import { parseOrc } from './fetch-component-presets.mjs';
import { catalogueIdHash } from './fetch-motor-db.mjs';

const moduleFixture = vi.hoisted(() => ({ missingSemver: false }));
vi.mock('node:module', async original => {
  const module = await original();
  return { ...module, createRequire: url => {
    const require = module.createRequire(url);
    return Object.assign(name => {
      if (name === 'semver' && moduleFixture.missingSemver) {
        throw Object.assign(new Error('Cannot find module semver'), { code: 'MODULE_NOT_FOUND' });
      }
      return require(name);
    }, require);
  } };
});

const noPublishedCatalogue = async () => { throw new Error('offline catalogue fixture'); };

it('S5b-b3 refuses a truncated motor correction search', async () => {
  await expect(checkMotorCorrections(async () => ({ matches: 2, results: [] }), [retired('F52C')]))
    .rejects.toThrow(/motor search: .* returned 0 of 2 matches/);
});

it.each(['missing', 'invalid'])('Dec21:S5b-8 names %s nozzle data in the incomplete verdict', async kind => {
  const check = DEFAULT_CHECKS.find(fn => fn.name === 'checkNozzles');
  const read = path => {
    if (path.endsWith('nozzles.json') && kind === 'missing') throw new Error('file missing');
    return '{';
  };
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(await main([Object.assign(() => check(read), { section: check.section })], () => {})).toBe(2);
  expect(log.mock.calls.flat().join('\n')).toContain(check.section + ' — could not run');
  expect(error.mock.calls.flat().join('\n')).toContain('nozzles.json is missing or unreadable');
});

it.each([
  ['S5b-9', [{ designation: 'A', availability: 'OOP' }]],
  ['S5b-b5', [{ designation: 'A', availability: 'OOP' }, { designation: 'B', availability: 'available' }]],
])('Dec21:%s detects stale nozzle coverage', async (_row, entries) => {
  const check = DEFAULT_CHECKS.find(fn => fn.name === 'checkNozzles');
  const motors = entries.map(entry => ({ ...entry, manufacturerAbbrev: 'Loki', diameter: 98 }));
  const nozzles = { motors: [], coverage: { byManufacturer: { Loki: { byCasingDiameterMm: {
    98: { inProduction: 1, withNozzleRow: 0, withExitDiameter: 0, missing: ['A'] },
  } } } } };
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  expect(await main([() => check(path => JSON.stringify(path.endsWith('nozzles.json') ? nozzles : { motors }))], () => {})).toBe(1);
  const message = log.mock.calls.flat().join('\n');
  expect(message).toContain('coverage for Loki 98 mm');
  if (entries.length === 2) {
    expect(message).toContain('(no row for: A), the catalogue now gives');
    expect(message).toContain('(no row for: B).');
  }
});

it('S10a-b3 notices a changed Loki case at the same casing diameter', async () => {
  const check = DEFAULT_CHECKS.find(fn => fn.name === 'checkNozzles');
  const motor = { motorId: 'id', designation: 'J300LR', manufacturerAbbrev: 'Loki', diameter: 54, caseInfo: '54/2000' };
  const nozzle = { motorId: 'id', designation: 'J300LR', catalogDesignation: 'J300LR', casingDiameterMm: 54,
    caseFamily: '54/1200', exitSource: 'loki-case-table', exitDiameterM: 0.0254 };
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  await main([() => check(path => JSON.stringify({ motors: [path.endsWith('nozzles.json') ? nozzle : motor] }))], () => {});
  expect(log.mock.calls.flat().join('\n')).toContain('catalogue lists case 54/2000, nozzle case table used 54/1200');
});

it('NOZZLE-SOURCE-1 flags a nozzle size that differs from thrustcurve.org and only notes one-sided values', async () => {
  const rows = [
    { motorId: 'a', designation: 'J510W', manufacturer: 'AeroTech', exitDiameterM: 0.017475, throatDiameterM: 0.009525 },
    { motorId: 'b', designation: 'K76WN', manufacturer: 'AeroTech', exitDiameterM: 0.01588, throatDiameterM: 0.0075 },
    { motorId: 'c', designation: 'X1', manufacturer: 'AeroTech', throatDiameterM: 0.0075 },
  ];
  const live = [
    { motorId: 'a', designation: 'J510W', nozzleExitDiameter: 17.48, nozzleThroatDiameter: 9.53 },
    { motorId: 'b', designation: 'K76WN', nozzleExitDiameter: 20.62, nozzleThroatDiameter: 7.5 },
    { motorId: 'c', designation: 'X1' }, { motorId: 'd', designation: 'X2', nozzleExitDiameter: 5 },
  ];
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const run = (results, matches = results.length) => main([() => checkNozzleSource(async () => ({ matches, results }), () => JSON.stringify({ motors: rows }))], () => {});
  expect(await run(live)).toBe(1);
  const said = log.mock.calls.flat().join('\n');
  expect(said).toContain('AeroTech K76WN: thrustcurve.org gives a 20.62 mm nozzle exit, nozzles.json 15.88 mm.');
  expect(said).toContain('all 2 nozzle throats that both publish are the same');
  expect(said).toContain('nozzle exit on only thrustcurve.org: X2');
  expect(said).toContain('nozzle throat on only this app: X1');
  expect(await run(live.map(m => (m.motorId === 'b' ? { ...m, nozzleExitDiameter: 15.88 } : m)))).toBe(0);
  log.mockClear();
  rows[1].alternatives = [{ exitDiameterM: 0.0123 }];
  expect(await run(live)).toBe(1);
  log.mockClear();
  rows[1].alternatives = [{ exitDiameterM: 0.02062 }];
  expect(await run(live)).toBe(0);
  expect(log.mock.calls.flat().join('\n')).toContain("the exit of the motor's other published nozzle: K76WN");
  log.mockClear();
  expect(await run(live.filter(m => m.motorId !== 'b').map(m => (m.motorId === 'c' ? { ...m, nozzleThroatDiameter: 7.5 } : m)))).toBe(0);
  expect(log.mock.calls.flat().join('\n')).toContain('nozzle exit on only this app: K76WN');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(await run([])).toBe(2);
  expect(await run(live, 306)).toBe(2);
  expect(await run(live.slice(0, 1))).toBe(2);
  expect(await run(live.map(m => (m.motorId === 'b' ? { ...m, nozzleExitDiameter: '15.88' } : m)))).toBe(2);
  expect(await run(live.map(({ motorId, designation }) => ({ motorId, designation, exitMm: 5 })))).toBe(2);
  expect(await run(live.map(m => ({ ...m, motorId: 'new-' + m.motorId })))).toBe(2);
});

it('compares Tripoli readings when ThrustCurve has them and notes missing corroboration', async () => {
  const row = { motorId: 'tripoli', designation: 'I80', manufacturer: 'RATT', exitSource: 'tripoli-sheet',
    exitDiameterM: .01397, throatDiameterM: .006731 };
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const live = { motorId: row.motorId, designation: row.designation };
  const run = async (remote) => main([() => checkNozzleSource(async () => ({ matches: 1, results: [remote] }),
    () => JSON.stringify({ motors: [row] }))], () => {});
  expect(await run(live)).toBe(0);
  expect(log.mock.calls.flat().join('\n')).toContain('RATT nozzle exit on only this app: I80');
  expect(await run({ ...live, nozzleExitDiameter: 14.5 })).toBe(1);
  expect(log.mock.calls.flat().join('\n')).toContain('RATT I80: thrustcurve.org gives a 14.5 mm nozzle exit');
});

it('Dec21:S5b-b12 keeps the trailing slash of an unquoted href', () => {
  expect(aerotechDocumentLinks('<a href=one.pdf/>Other</a><a href=two.pdf>Valid</a>', 'https://example.com/'))
    .toEqual(['https://example.com/two.pdf']);
});
const offlineSection4 = () => Object.assign(() => checkThrustCurve(undefined, noPublishedCatalogue), checkThrustCurve);
const fixtureSection4b = Object.assign(() => checkMotorCorrections(undefined, RETIRED_CORRECTIONS), checkMotorCorrections);

const { unexpectedFetch } = vi.hoisted(() => {
  const unexpectedFetch = vi.fn(() => { throw new Error('unexpected network request'); });
  vi.stubGlobal('fetch', unexpectedFetch);
  return { unexpectedFetch };
});
vi.mock('node:child_process', () => ({
  spawnSync: vi.fn(() => { throw new Error('unexpected subprocess'); }),
}));

// npm-error is the verbatim JSON from this sandbox's 2026-09-30 audit attempt.
// npm-audit is a reduced reconstruction of item6-advisories.md §5's recorded
// pre-v0.141 esbuild/vite-node results; the original scratchpad is unavailable.
// wrangler records the fields from github.com/advisories/GHSA-36p8-mvp6-cv38
// (2026-09-30), wrapped as gh --paginate --slurp output. Edge cases below are
// synthetic. None of these tests calls the registry or GitHub.
const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/advisories/${name}.json`, import.meta.url), 'utf8'));
const audit = fixture('npm-audit');
const github = fixture('wrangler');
const workflow = 'run: npm install --no-save --no-package-lock wrangler@4.136.3\nwranglerVersion: "4.136.3"';
const lock = { packages: {
  'packages/app': { dependencies: { react: '*', '@scope/shared': '*', linked: '*' }, devDependencies: { esbuild: '*' } },
  'packages/engine': { dependencies: { engineDep: '*' } },
  'packages/api': {},
  'packages/lib': { dependencies: { react: '*' } },
  'node_modules/linked': { link: true, resolved: 'packages/lib' },
  'node_modules/react': { dependencies: { cycle: '*' } },
  'node_modules/cycle': { dependencies: { react: '*' } },
  'node_modules/@scope/shared': { optionalDependencies: { optional: '*', absent: '*' }, peerDependencies: { peer: '*' } },
  'node_modules/optional': {},
  'node_modules/peer': {},
  'node_modules/engineDep': {},
  'node_modules/esbuild': { dev: true },
  'node_modules/vite-node': { dev: true },
  'node_modules/vite': { version: '5.4.20' },
  'node_modules/vitest': { version: '3.2.0' },
  'node_modules/tool/node_modules/react': { dev: true },
  'node_modules/rootOnly': {},
  '': { dependencies: { rootOnly: '*' } },
} };
const result = (json, status = 0) => ({ stdout: JSON.stringify(json), stderr: '', status });
const reader = (path) => path.endsWith('package-lock.json') ? JSON.stringify(lock) : workflow;
function runSection(npm = result(audit, 1), gh = result(github), read = reader) {
  const say = vi.fn();
  const run = vi.fn().mockReturnValueOnce(npm).mockReturnValue(gh);
  checkAdvisories('.', say, run, read);
  return { output: say.mock.calls.flat().join('\n'), run };
}

afterEach(() => vi.restoreAllMocks());

it.each([
  ['GitHub raw .orc', () => checkWatch(undefined, [{ file: 'timeout-fixture.orc' }]), 'text'],
  ['GitHub API', () => checkHead(), 'json'],
  ['Open-Meteo', () => checkOpenMeteoTerms(), 'text'],
])('times out a stalled %s response body after receiving headers', async (_name, check, reader) => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const deadline = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(10));
  const read = vi.fn(signal => new Promise((_, reject) => {
    if (!signal) reject(new Error('missing deadline'));
    else if (signal.aborted) reject(signal.reason);
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  vi.stubGlobal('fetch', async (_url, { signal }) => ({ ok: true, [reader]: () => read(signal) }));
  try {
    await expect(check()).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(read).toHaveBeenCalledTimes(1);
    expect(deadline).toHaveBeenCalledWith(30_000);
  } finally {
    vi.stubGlobal('fetch', unexpectedFetch);
  }
});

it.each([
  ['unconfigured', () => null,
    'no reference checkout configured on this machine (openrocketSource in ~/.machine/machine.json or OPENROCKET_SRC)'],
  ['misconfigured', () => { throw new Error('path does not exist'); }, 'reference checkout configuration: path does not exist'],
  ['unreadable', () => 'missing-fixture-checkout',
    'missing-fixture-checkout/core/src/main/java/info/openrocket/core/database/Databases.java not readable'],
])('Dec21:S5b-b6 names the %s materials reference in the closing summary', async (_case, openrocketSrcRoot, reason) => {
  vi.doMock('../../../scripts/openrocket-src.mjs', () => ({ openrocketSrcRoot }));
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const check = DEFAULT_CHECKS.find(fn => fn.name === 'checkMaterials');
    expect(await main([check], () => {})).toBe(0);
    const output = log.mock.calls.flat().join('\n');
    expect(output).toContain('not a verdict');
    expect(log.mock.calls.at(-1)?.[0]).toBe('  3. OpenRocket 24.12 built-in materials — skipped: ' + reason);
    expect(output).not.toMatch(/\bAll \d+ watched/);
  } finally {
    vi.doUnmock('../../../scripts/openrocket-src.mjs');
  }
});

it.each([
  ['NB20-2', 'mm', '0.422', 0, 'still the known-bad value'],
  ['NB20-2', 'in', '0.710', 1, 'UPSTREAM HAS FIXED THIS'],
  ['NB50-2', 'in', '0.950', 1, 'UPSTREAM HAS FIXED THIS'],
  ['NB80-4', 'in', '2.558', 1, 'UPSTREAM HAS FIXED THIS'],
  ['NB80-4', 'mm', '64.9732', 1, 'UPSTREAM HAS FIXED THIS'],
  ['NB80-4', 'furlong', '2.558', 1, 'upstream changed'],
])('J4 r3 watches %s diameter units %s', async (partNo, unit, value, status, message) => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const correction = CORRECTIONS.find(c => c.upstream?.file === 'BMS.ORC' && c.upstream.partNo === partNo);
  const xml = `<BulkHead><PartNumber>${partNo}</PartNumber><OutsideDiameter Unit="${unit}">${value}</OutsideDiameter></BulkHead>`;
  expect(await main([() => checkCorrections(async () => xml, [correction])], () => {})).toBe(status);
  expect(log.mock.calls.flat().join('\n')).toContain(message);
});

it.each(['2.558in', '2.558,', '2.558 extra', '2.558mm'])('A25:2-2 investigates nonnumeric upstream diameter %j', async value => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const correction = { key: 'BulkHead|test|synthetic', fields: { outsideDiameter: { bad: 0.002558, good: 0.0649732 } },
    upstream: { file: 'synthetic.orc', element: 'BulkHead', partNo: 'synthetic', fields: { OutsideDiameter: { bad: '2.558', good: '64.9732' } } } };
  const xml = `<BulkHead><Manufacturer>BMS</Manufacturer><PartNumber>synthetic</PartNumber><OutsideDiameter Unit="in">${value}</OutsideDiameter></BulkHead>`;
  expect(await main([() => checkCorrections(async () => xml, [correction])], () => {})).toBe(1);
  const text = log.mock.calls.flat().join('\n');
  expect(text).toContain('upstream changed');
  expect(text).not.toContain('UPSTREAM HAS FIXED THIS');
  expect(text).not.toContain('still the known-bad value');
  const parsed = parseOrc(`<Components>${xml}</Components>`, 'BMS.ORC', new Map());
  expect(parsed.presets).toHaveLength(0);
  expect(parsed.skippedComponents).toBe(1);
  expect(parsed.warnings.join(' ')).toContain('bad OutsideDiameter');
});

it.each([
  ['CenteringRing|balsamachining|cr5060w', 'OutsideDiameter', 'mm', '40.4622', 'UPSTREAM HAS FIXED THIS'],
  ['CenteringRing|balsamachining|cr5060w', 'OutsideDiameter', 'mm', '1.283', 'upstream changed'],
  ['TubeCoupler|semroc|htc11', 'InsideDiameter', 'mm', '27.6352', 'UPSTREAM HAS FIXED THIS'],
  ['NoseCone|rocketarium|bt80knosecone825long', 'Mass', 'kg', '0.072', 'UPSTREAM HAS FIXED THIS'],
])('J4 r3 watches equivalent units for sibling %s', async (key, tag, unit, value, message) => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const correction = CORRECTIONS.find(c => c.key === key);
  const { element, partNo } = correction.upstream;
  const xml = `<${element}><PartNumber>${partNo}</PartNumber><${tag} Unit="${unit}">${value}</${tag}></${element}>`;
  expect(await main([() => checkCorrections(async () => xml, [correction])], () => {})).toBe(1);
  expect(log.mock.calls.flat().join('\n')).toContain(message);
});

it.each(['in', 'mm'])('J4 r3 watches the uncorrected ring unit %s', async unit => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const watch = UPSTREAM_WATCH[0];
  const xml = watch.partNos.map(partNo => `<CenteringRing><PartNumber>${partNo}</PartNumber><OutsideDiameter Unit="${unit}">1.238</OutsideDiameter></CenteringRing>`).join('');
  expect(await main([() => checkWatch(async () => xml, [watch])], () => {})).toBe(unit === 'in' ? 0 : 1);
  expect(log.mock.calls.flat().join('\n')).toContain(unit === 'in' ? 'unchanged' : 'upstream moved a row we watch');
});

describe('recovery material upstream watch', () => {
  const descriptor = { file: 'giantleaprocketry.orc', name: 'Rip stop nylon', bad: '0.06685', units: 'g/m2' };
  const correction = { key: 'Parachute|giantleap|tac24', upstreamMaterial: descriptor };
  const material = (density = '0.06685', units = 'g/m2') =>
    `<Material${units ? ` UnitsOfMeasure="${units}"` : ''}><Name>Rip stop nylon</Name><Density>${density}</Density><Type>SURFACE</Type></Material>`;

  it('watches the raw density and unit label for all six TAC corrections', () => {
    const rows = MATERIAL_CORRECTIONS.filter(c => /^Parachute\|giantleap\|tac/.test(c.key));
    expect(rows).toHaveLength(6);
    for (const row of rows) {
      expect(row.upstreamMaterial).toEqual(descriptor);
      expect(row.unwatched).toBeUndefined();
    }
  });

  it.each([
    ['unchanged', material(), 0, 'UnitsOfMeasure = g/m2'],
    ['unit label fixed only', material('0.06685', 'kg/m2'), 1, 'UnitsOfMeasure = kg/m2, was g/m2'],
    ['unit label removed', material('0.06685', ''), 1, 'UnitsOfMeasure = null, was g/m2'],
    ['density changed only', material('66.85'), 1, 'density = 66.85, was 0.06685'],
    ['density removed', material().replace('<Density>0.06685</Density>', ''), 1, 'density = null, was 0.06685'],
    ['material removed', '<Materials/>', 1, 'is GONE from upstream'],
    ['density unit takes precedence', material().replace('<Density>', '<Density UnitsOfMeasure="kg/m2">'), 1,
      'UnitsOfMeasure = kg/m2, was g/m2'],
  ])('reports %s without network', async (_case, xml, status, message) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const getOrc = vi.fn(async () => xml);
    expect(await main([() => checkCorrections(getOrc, [correction])], () => {})).toBe(status);
    expect(getOrc).toHaveBeenCalledExactlyOnceWith('giantleaprocketry.orc');
    expect(log.mock.calls.flat().join('\n')).toContain(message);
    expect(unexpectedFetch).not.toHaveBeenCalled();
  });

  it('preserves density-only descriptors without requiring a unit label', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { units: _units, ...legacy } = descriptor;
    expect(await main([() => checkCorrections(async () => material('0.06685', ''), [
      { ...correction, upstreamMaterial: legacy },
    ])], () => {})).toBe(0);
    expect(log.mock.calls.flat().join('\n')).not.toContain('UnitsOfMeasure');
  });
});

it.each(['İstanbul<script>hidden</script>', '<p title="x > y">Delay < 5</p>'])('reads Open-Meteo terms after %s', async prefix => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  await checkOpenMeteoTerms(async () => prefix + '<p>We do not share this data with any third party.</p>');
  expect(log.mock.calls.flat().join('\n')).toContain('ok   still says: “We do not share this data with any third party.”');
});

it.each(['<!--', '<script>', '<style>', '<p '])('refuses unclosed Open-Meteo HTML spans (%s)', async opener => {
  await expect(checkOpenMeteoTerms(async () => opener.repeat(10_000))).rejects.toThrow(/unclosed HTML/);
});

describe('lockfile runtime reachability', () => {
  it('classifies API-only production parsers and their dependencies as runtime', () => {
    const api = structuredClone(lock);
    api.packages['packages/api'] = { dependencies: { saxes: '1' } };
    api.packages['node_modules/saxes'] = { dependencies: { xmlchars: '1' } };
    api.packages['node_modules/xmlchars'] = {};
    const report = structuredClone(audit);
    report.vulnerabilities.esbuild.nodes = ['node_modules/xmlchars'];
    expect(runtimeNodes(api).has('node_modules/saxes')).toBe(true);
    expect(npmAdvisories(report, api)[0]).toContain('(RUNTIME)');
  });
  it('walks app/engine/api production edges, including workspaces, peers, optionals and cycles', () => {
    expect([...runtimeNodes(lock)].sort()).toEqual([
      'packages/app', 'packages/engine', 'packages/api', 'packages/lib', 'node_modules/linked',
      'node_modules/react', 'node_modules/cycle', 'node_modules/@scope/shared',
      'node_modules/optional', 'node_modules/peer', 'node_modules/engineDep',
    ].sort());
  });
  it('resolves nested and workspace-local packages before a hoisted copy', () => {
    const nested = structuredClone(lock);
    nested.packages['packages/app/node_modules/react'] = {};
    nested.packages['node_modules/@scope/shared/node_modules/peer'] = {};
    const nodes = runtimeNodes(nested);
    expect(nodes.has('packages/app/node_modules/react')).toBe(true);
    expect(nodes.has('node_modules/@scope/shared/node_modules/peer')).toBe(true);
    expect(nodes.has('node_modules/peer')).toBe(false);
  });
  it.each(['packages/app', 'packages/engine', 'packages/api'])('refuses missing workspace %s', (workspace) => {
    const broken = structuredClone(lock);
    delete broken.packages[workspace];
    expect(() => runtimeNodes(broken)).toThrow('workspace');
  });
});

it('includes a closing summary note when a watched upstream material disappears', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const correction = { key: 'Parachute|synthetic|one', upstreamMaterial: {
      file: 'synthetic.orc', name: 'Missing cloth', bad: '1', units: 'g/m2',
    } };
    expect(await main([() => checkCorrections(async () => '<OpenRocketComponent><Materials/></OpenRocketComponent>', [correction])], () => {})).toBe(1);
    const output = log.mock.calls.flat().join('\n');
    expect(output).toContain('MOVED:');
    expect(output.slice(output.lastIndexOf('MOVED:'))).toContain('\n  - material gone: synthetic.orc Missing cloth');
  } finally { log.mockRestore(); }
});

it.each([
  ['date', 'motor catalogue date unreadable'],
  ['future', 'motor catalogue date is in the future'],
  ['curves', 'curve bundle missing or unreadable'],
  ['date mismatch', 'curve bundle out of step with the catalogue'],
  ['ID mismatch', 'curve bundle out of step with the catalogue'],
  ['metadata', 'motor metadata shape changed'],
  ['manufacturers', 'motor metadata has no manufacturers'],
])('includes the closing summary for an unreadable or empty %s', async (kind, note) => {
  const generated = kind === 'date' ? 'unreadable'
    : new Date(Date.now() + (kind === 'future' ? 86_400_000 : 0)).toISOString().slice(0, 10);
  const stamp = catalogueIdHash([]);
  const readData = path => {
    if (path.endsWith('motors.json')) {
      return JSON.stringify({ generated, motors: [], catalogueIdSha256: stamp });
    }
    if (kind === 'curves') throw new Error('missing curve bundle');
    return JSON.stringify({
      catalogueGenerated: kind === 'date mismatch' ? '2000-01-01' : generated,
      catalogueIdSha256: kind === 'ID mismatch' ? catalogueIdHash([{ motorId: 'another' }]) : stamp,
      motors: 0, files: 0,
    });
  };
  const getJson = async url => url.includes('search.json') ? { matches: 0 }
    : kind === 'metadata' ? {} : { manufacturers: [] };
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  expect(await main([() => checkThrustCurve(getJson, noPublishedCatalogue, readData)], () => {})).toBe(1);
  const output = log.mock.calls.flat().join('\n');
  if (kind === 'date mismatch') expect(output).toContain('a half refresh');
  if (kind === 'ID mismatch') expect(output).toContain('built for different motor IDs');
  expect(output.slice(output.lastIndexOf('MOVED:'))).toContain(`\n  - ${note}`);
  expect(unexpectedFetch).not.toHaveBeenCalled();
});

it.each([
  ['descriptor', () => checkCorrections(async () => '', [{ key: 'synthetic' }]), 'missing upstream descriptor: synthetic'],
  ['correction row', () => checkCorrections(async () => '<Components/>', [{ key: 'synthetic', upstream: {
    file: 'synthetic.orc', element: 'BodyTube', partNo: 'missing', fields: {},
  } }]), 'row gone: synthetic.orc missing'],
  ['watch row', () => checkWatch(async () => '<Components/>', [{
    file: 'synthetic.orc', element: 'BodyTube', partNos: ['missing'], field: 'Length', expect: '1',
  }]), 'watched row gone: synthetic.orc missing'],
])('includes the closing summary for a missing %s', async (_kind, check, note) => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  expect(await main([check], () => {})).toBe(1);
  const output = log.mock.calls.flat().join('\n');
  expect(output.slice(output.lastIndexOf('MOVED:'))).toContain(`\n  - ${note}`);
});

describe('npm audit records', () => {
  it('reports every own advisory and inherited-only vulnerability with its fix target', () => {
    expect(npmAdvisories(audit, lock)).toEqual([
      expect.stringContaining('esbuild moderate (dev/build-only) https://github.com/advisories/GHSA-67mh-4wv8-2f99 — MAJOR: vite@8.3.1'),
      'vite-node moderate (dev/build-only) only through vite — MAJOR: vitest@5.0.1',
    ]);
  });
  it('keeps distinct advisories, deduplicates repeated records, and uses each advisory severity', () => {
    const report = structuredClone(audit);
    const first = report.vulnerabilities.esbuild.via[0];
    report.vulnerabilities.esbuild.via.push({ ...first }, { ...first, url: 'https://example.test/second', severity: 'high' });
    expect(npmAdvisories(report, lock)).toHaveLength(3);
    expect(npmAdvisories(report, lock)[1]).toContain('esbuild high');
  });
  it.each([
    [['node_modules/tool/node_modules/react', 'node_modules/react'], 'RUNTIME'],
    [['node_modules/tool/node_modules/react'], 'dev/build-only'],
    [['node_modules/rootOnly'], 'dev/build-only'],
    [['missing'], 'scope unknown'],
    [[], 'scope unknown'],
    [undefined, 'scope unknown'],
  ])('classifies installed paths %j as %s', (nodes, scope) => {
    const report = structuredClone(audit);
    report.vulnerabilities.esbuild.nodes = nodes;
    expect(npmAdvisories(report, lock)[0]).toContain(`(${scope})`);
  });
  it('reports the deployed Wrangler tree and keeps runtime advisories visible', () => {
    const deployedLock = JSON.parse(readFileSync(new URL('../../../package-lock.json', import.meta.url), 'utf8'));
    const report = { vulnerabilities: Object.fromEntries(['undici', 'miniflare', 'react', 'vitest'].map(name => [name, {
      nodes: [`node_modules/${name}`], via: [{ severity: 'low', url: 'https://example.test/advisory', title: 'Test advisory' }],
    }])) };
    expect(npmAdvisories(report, deployedLock)).toEqual([
      expect.stringContaining('undici low (deployment)'),
      expect.stringContaining('miniflare low (deployment)'),
      expect.stringContaining('react low (RUNTIME)'),
      expect.stringContaining('vitest low (dev/build-only)'),
    ]);
  });
  it('reports runtime advisories even when Wrangler lock entries cannot be projected', () => {
    const incompleteLock = JSON.parse(readFileSync(new URL('../../../package-lock.json', import.meta.url), 'utf8'));
    delete incompleteLock.packages['node_modules/undici'].integrity;
    const report = { vulnerabilities: Object.fromEntries(['undici', 'react'].map(name => [name, {
      nodes: [`node_modules/${name}`], via: [{ severity: 'low', url: 'https://example.test/advisory', title: 'Test advisory' }],
    }])) };
    const { output } = runSection(result(report, 1), result([[]]), path =>
      path.endsWith('package-lock.json') ? JSON.stringify(incompleteLock) : workflow);
    expect(output).toContain('react low (RUNTIME)');
    expect(output).toContain('undici low (scope unknown)');
    expect(output).toContain('deployment scope could not be determined (No locked registry package at node_modules/undici)');
    expect(output).not.toContain('could not check npm advisories');
  });
  it.each([
    [true, 'in range: npm audit fix'], [false, 'no fix available'],
    [{ name: 'vite', version: '8.3.1', isSemVerMajor: true }, 'MAJOR: vite@8.3.1', '7.0.0'],
    [{ name: 'vite', version: '5.4.22', isSemVerMajor: false }, 'outside declared range (non-major): vite@5.4.22'],
    [undefined, 'fix unknown'], [{}, 'fix unknown'],
  ])('routes fixAvailable %j honestly', (fix, route, installed) => expect(auditFix(fix, installed)).toBe(route));
  it('S5b-15 labels a proposed version below the lockfile version as a downgrade', () => {
    const name = 'vite-plugin-pwa';
    const node = `node_modules/${name}`;
    const locked = { packages: { ...lock.packages, [node]: { version: '1.3.0' } } };
    const report = { vulnerabilities: { [name]: { severity: 'low', nodes: [node], via: ['vite'],
      fixAvailable: { name, version: '1.1.0', isSemVerMajor: true } } } };
    expect(npmAdvisories(report, locked)[0]).toContain('downgrade: vite-plugin-pwa@1.1.0');
  });
  it('S5b-15 keeps npm advisory lines when the app dependencies are absent', () => {
    moduleFixture.missingSemver = true;
    try {
      const { output } = runSection(result(audit, 1), result([[]]));
      expect(output).toContain('outside declared range: vite@8.3.1');
      expect(output).toContain('esbuild moderate (dev/build-only)');
      expect(output).toContain('vite-node moderate (dev/build-only)');
    } finally { moduleFixture.missingSemver = false; }
  });
  it.each([null, {}, { vulnerabilities: [] }, { vulnerabilities: 'bad' }, fixture('npm-error')])('refuses malformed or failed audit %j', (report) => {
    expect(() => npmAdvisories(report, lock)).toThrow();
  });
  it('accepts a clean report', () => expect(npmAdvisories({ vulnerabilities: {} }, lock)).toEqual([]));
  it('does not mistake an error with partial results for a clean audit', () => {
    expect(() => npmAdvisories({ ...fixture('npm-error'), vulnerabilities: {} }, lock)).toThrow('request to');
  });
});

describe('Wrangler outside the lockfile', () => {
  it('reads both active pins and ignores commented examples', () => {
    expect(wranglerPins(`# wrangler@1.0.0\n${workflow} # exact\n# wranglerVersion: '2.0.0'`)).toEqual(['4.136.3']);
    expect(wranglerPins('wranglerVersion: \'4.136.3\'')).toEqual(['4.136.3']);
    expect(wranglerPins(`${workflow}\nrun: npm i wrangler@5.0.0`)).toEqual(['4.136.3', '5.0.0']);
  });
  it.each(['# wrangler@4.0.0', 'wranglerVersion: "4"', 'run: npm i wrangler@4.0.0-beta.1', 'wranglerVersion: "4.0.0-beta.1"'])('refuses an absent/non-exact stable pin: %s', (text) => {
    expect(() => wranglerPins(text)).toThrow('no exact');
  });
  it('reports recorded advisory metadata, exact-pin fixes and all pages', () => {
    const lines = wranglerAdvisories([...github, ...github], '3.0.0');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('wrangler@3.0.0 high (deploy CLI) GHSA-36p8-mvp6-cv38');
    expect(lines[0]).toContain('outside exact pin: wrangler@3.114.17');
    expect(lines[0]).toContain('MAJOR: wrangler@4.59.1');
  });
  it('reports missing patches and ignores other packages and ecosystems', () => {
    const pages = structuredClone(github);
    pages[0][0].vulnerabilities = [
      { package: { ecosystem: 'npm', name: 'wrangler' }, first_patched_version: null },
      { package: { ecosystem: 'npm', name: 'other' }, first_patched_version: '99.0.0' },
      { package: { ecosystem: 'pip', name: 'wrangler' }, first_patched_version: '99.0.0' },
    ];
    expect(wranglerAdvisories(pages, '4.0.0')[0]).toContain('no fix published');
  });
  it.each([{}, [null], [{ message: 'API error' }], github[0]])('refuses malformed API pages %j', (pages) => {
    expect(() => wranglerAdvisories(pages, '4.0.0')).toThrow();
  });
});

describe('report-only execution, without network', () => {
  it('does not execute the CLI when imported for testing', () => {
    expect(unexpectedFetch).not.toHaveBeenCalled();
    expect(spawnSync).not.toHaveBeenCalled();
  });
  it('accepts npm exit 1, uses bounded read-only commands and paginates GitHub', () => {
    const { output, run } = runSection();
    expect(output).toContain('esbuild moderate');
    expect(output).toContain('GHSA-36p8-mvp6-cv38');
    expect(output).not.toContain('warn could not check');
    expect(output).toContain('Bundled dependencies inside Wrangler, including its bundled undici');
    expect(run).toHaveBeenNthCalledWith(1, 'npm audit --package-lock-only --json --include=dev --include=optional --include=peer', expect.objectContaining({ shell: true, timeout: 30_000 }));
    expect(run).toHaveBeenNthCalledWith(2, 'gh', ['api', '--paginate', '--slurp', '/advisories?ecosystem=npm&affects=wrangler@4.136.3&per_page=100'], expect.objectContaining({ timeout: 30_000 }));
  });
  it('reports both clean results', () => {
    const { output } = runSection(result({ vulnerabilities: {} }), result([[]]));
    expect(output).toContain('ok   npm audit: no advisories');
    expect(output).toContain('wrangler@4.136.3 (deploy CLI): no direct package advisories');
    expect(output).toContain('Bundled dependencies inside Wrangler, including its bundled undici');
    expect(output).not.toContain('ok   wrangler@4.136.3');
  });
  it('preserves the spawn error reason', () => {
    const failure = { status: null, error: new Error('ENOENT'), stdout: '' };
    expect(runSection(failure, failure).output.match(/ENOENT/g)).toHaveLength(2);
  });
  it.each([
    result(fixture('npm-error'), 1), { status: 1, stdout: 'not JSON' },
    { status: 2, stdout: '{"vulnerabilities":{}}', stderr: 'offline' },
    { status: null, error: new Error('ETIMEDOUT'), stdout: '{"vulnerabilities":{}}' },
  ])('warns for npm failure and still checks Wrangler: %j', (failure) => {
    const { output, run } = runSection(failure);
    expect(output).toContain('warn could not check npm advisories');
    expect(output).not.toContain('ok   npm audit');
    expect(output).toContain('GHSA-36p8-mvp6-cv38');
    expect(run).toHaveBeenCalledTimes(2);
  });
  it.each([
    { status: null, error: new Error('ENOENT'), stdout: '[[]]' },
    { status: 1, stdout: '[[]]', stderr: 'offline' },
    { status: 0, stdout: 'not JSON' }, result({ message: 'rate limit' }),
  ])('warns for missing/offline/bad gh: %j', (failure) => {
    const { output } = runSection(result(audit, 1), failure);
    expect(output).toContain('esbuild moderate');
    expect(output).toContain('warn could not check wrangler@4.136.3 advisories');
    expect(output).not.toContain('ok   wrangler');
  });
  it('warns when the workflow is unreadable or has no pin', () => {
    for (const read of [() => { throw new Error('ENOENT'); }, () => '']) {
      expect(runSection(result(audit), result(github), read).output).toContain('warn could not check wrangler advisories');
    }
  });
  it('warns about mismatched pins and checks both even if the first request fails', () => {
    const say = vi.fn();
    const run = vi.fn().mockReturnValueOnce(result(audit, 1))
      .mockReturnValueOnce({ status: 1, stderr: 'offline' }).mockReturnValue(result([[]]));
    checkAdvisories('.', say, run, (path) => path.endsWith('.json') ? JSON.stringify(lock) : `${workflow}\nwranglerVersion: '5.0.0'`);
    const output = say.mock.calls.flat().join('\n');
    expect(output).toContain('different wrangler pins');
    expect(output).toContain('could not check wrangler@4.136.3');
    expect(output).toContain('wrangler@5.0.0 (deploy CLI): no direct package advisories');
  });
  it('keeps exit 0 despite findings, missing commands, and an unexpected reporter error', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    for (const run of [vi.fn().mockReturnValueOnce(result(audit, 1)).mockReturnValue(result(github)),
      () => { throw new Error('ENOENT'); }]) {
      expect(await main([], (root, say) => checkAdvisories(root, say, run, reader))).toBe(0);
    }
    expect(await main([], () => { throw new Error('unexpected'); })).toBe(0);
  });
  it('still reports advisories after an earlier failure and preserves exit 2', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const report = vi.fn();
    expect(await main([() => { throw new Error('earlier network failure'); }], report)).toBe(2);
    expect(report).toHaveBeenCalledOnce();
  });
});

/**
 * Section 4b watches the thrustcurve.org rows motor-corrections.mjs corrects
 * (board Tier 1 row 6), the way section 1 watches the parts catalogue's: the
 * day thrustcurve.org fixes one, the correction is a no-op to retire; the day it
 * moves one to a third figure, the next catalogue refresh will refuse to write.
 * The verdicts are a pure function, tested here; the module's own "moved" count
 * is shared by every check in a run, so nothing here makes it move.
 */
describe('thrustcurve.org rows this app corrects', () => {
  it('watches each fixture correction field independently', () => {
    for (const c of RETIRED_CORRECTIONS) {
      const bad = Object.fromEntries(Object.entries(c.fields).map(([f, v]) => [f, v.bad]));
      expect(motorCorrectionVerdicts(c, bad).every((v) => !v.moved)).toBe(true);
      for (const [field, { good }] of Object.entries(c.fields)) {
        const verdicts = motorCorrectionVerdicts(c, { ...bad, [field]: good });
        expect(verdicts.filter((v) => v.moved)).toEqual([
          expect.objectContaining({ note: `retire motor correction ${c.manufacturer} ${c.designation} ${field}` }),
        ]);
        expect(motorCorrectionVerdicts(c, { ...bad, [field]: good + 0.123 }).filter((v) => v.moved))
          .toEqual([expect.objectContaining({ note: `investigate motor correction ${c.manufacturer} ${c.designation} ${field}` })]);
      }
    }
  });

  it('reports only the field that moves in a two-field correction', () => {
    const correction = { manufacturer: 'Example', designation: 'X1', fields: {
      length: { bad: 80, good: 100 },
      maxThrustN: { bad: 20, good: 25 },
    } };
    for (const [live, field, action] of [
      [{ length: 100, maxThrustN: 20 }, 'length', 'retire'],
      [{ length: 80, maxThrustN: 25 }, 'maxThrustN', 'retire'],
      [{ length: 101, maxThrustN: 20 }, 'length', 'investigate'],
      [{ length: 80, maxThrustN: 26 }, 'maxThrustN', 'investigate'],
    ]) {
      const verdicts = motorCorrectionVerdicts(correction, live);
      expect(verdicts.filter(v => !v.moved)).toHaveLength(1);
      expect(verdicts.filter(v => v.moved).map(v => v.note)).toEqual([`${action} motor correction Example X1 ${field}`]);
    }
  });

  const contrail = retired('J234-BG');
  const liveRow = (length) => ({ motorId: contrail.motorId, designation: 'J234-BG', length });

  it('says the correction is still needed while thrustcurve.org serves the known-bad figure', () => {
    expect(motorCorrectionVerdicts(contrail, liveRow(9122))).toEqual([
      expect.objectContaining({ moved: false, line: expect.stringMatching(/length = 9122 \(still the known-bad value/) }),
    ]);
  });

  it('flags a row thrustcurve.org has fixed, for retirement', () => {
    const [v] = motorCorrectionVerdicts(contrail, liveRow(922));
    expect(v.moved).toBe(true);
    expect(v.line).toMatch(/HAS FIXED THIS\. Retire the entry/);
  });

  it('flags a third figure, which the next refresh will refuse to write', () => {
    const [v] = motorCorrectionVerdicts(contrail, liveRow(914));
    expect(v.moved).toBe(true);
    expect(v.line).toMatch(/expected the known-bad 9122 or the corrected 922\. The next catalogue refresh WILL refuse/);
  });

  it('flags a motor thrustcurve.org no longer lists under that name', () => {
    const [v] = motorCorrectionVerdicts(contrail, undefined);
    expect(v.moved).toBe(true);
    expect(v.line).toMatch(/no longer found on thrustcurve\.org/);
  });

  it('asks thrustcurve.org for every corrected motor by maker and designation, and reads its own row', async () => {
    // thrustcurve.org as it stands: every corrected row still carries its known-bad figure.
    const asked = [];
    const getJson = async (url) => {
      asked.push(url);
      const c = RETIRED_CORRECTIONS.find((x) => x.designation === new URL(url).searchParams.get('designation'));
      const bad = Object.fromEntries(Object.entries(c.fields).map(([f, { bad }]) => [f, bad]));
      const good = Object.fromEntries(Object.entries(c.fields).map(([f, { good }]) => [f, good]));
      return { matches: 2, results: [{ motorId: 'someone-else', ...good }, { motorId: c.motorId, ...bad }] };
    };
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await checkMotorCorrections(getJson, RETIRED_CORRECTIONS);
    const printed = log.mock.calls.flat().join('\n');
    expect(asked).toHaveLength(RETIRED_CORRECTIONS.length);
    for (const c of RETIRED_CORRECTIONS) {
      const u = new URL(asked.find((a) => a.includes(encodeURIComponent(c.designation))));
      expect(u.pathname).toBe('/api/v1/search.json');
      expect(Object.fromEntries(u.searchParams)).toMatchObject({ manufacturer: c.manufacturer, designation: c.designation, availability: 'all' });
      expect(printed).toContain(`ok   ${c.manufacturer} ${c.designation}`);
    }
    expect(printed).not.toContain('**');
  });

  it('makes no network requests when there are no motor corrections to watch', async () => {
    const getJson = vi.fn();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await checkMotorCorrections(getJson, []);
    expect(getJson).not.toHaveBeenCalled();
  });
});

describe('Open-Meteo answer shape (section 6b)', () => {
  const fx = (name) => JSON.parse(readFileSync(new URL(`../src/services/__fixtures__/open-meteo/${name}.json`, import.meta.url), 'utf8'));

  it('S5b-8 requires exactly one site for an array answer', () => {
    const item = fx('archive-blackrock-2025-06-14');
    expect(openMeteoHourlyProblems([item], 1190)).toEqual([]);
    expect(openMeteoHourlyProblems([item, item], 1190)).toEqual(['expected 1 site, received 2']);
  });

  it('S5b-b5 refuses a place list with only invalid names or coordinates', async () => {
    const results = [{ name: ' ', latitude: 12, longitude: 30 }, { name: 'North', latitude: 91, longitude: 0 },
      { name: 'West', latitude: 0, longitude: -181 }];
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const status = await main([() => checkOpenMeteoShape(async url => url.includes('/search') ? { results }
      : url.includes('/elevation') ? { elevation: [1190] } : fx('archive-blackrock-2025-06-14'))], () => {});
    expect(status).toBe(1);
    expect(log.mock.calls.flat().join('\n')).toContain('place search: no result with valid latitude, longitude and name');
  });

  it('S5b-b8 excludes an unreachable weather response from the count', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const status = await main([() => checkOpenMeteoShape(async url => {
      if (url.includes('archive-api')) throw new Error('offline fixture');
      return fx('archive-blackrock-2025-06-14');
    })], () => {});
    expect(status).toBe(2);
    expect(log.mock.calls.flat().join('\n')).toContain('0 of 1 completed watched values');
  });

  it('watches the units and variables the weather parser asserts, not a copy that drifted', async () => {
    const { HOURLY_UNITS, HOURLY_VARS } = await import('../src/services/openMeteo.ts');
    expect(OPEN_METEO_HOURLY_UNITS).toEqual(HOURLY_UNITS);
    expect(Object.keys(OPEN_METEO_HOURLY_UNITS).filter((k) => k !== 'time')).toEqual([...HOURLY_VARS]);
  });

  it('reads a recorded answer, and names a changed unit, a ragged series and a missing block', () => {
    const body = fx('archive-blackrock-2025-06-14');
    expect(openMeteoHourlyProblems(body, 1190)).toEqual([]);
    const kmh = structuredClone(body);
    kmh.hourly_units.wind_speed_10m = 'km/h';
    expect(openMeteoHourlyProblems(kmh, 1190)).toEqual(['wind_speed_10m in km/h, not m/s']);
    const ragged = structuredClone(body);
    ragged.hourly.wind_gusts_10m.pop();
    expect(openMeteoHourlyProblems(ragged, 1190)).toEqual(['hourly.wind_gusts_10m does not match hourly.time']);
    expect(openMeteoHourlyProblems({}, 1190)).toEqual(['no hourly / hourly_units']);
    expect(openMeteoHourlyProblems(body, 1500)).toEqual(['elevation 1190 for 1500 m asked']);
  });

  it('Dec21:S5b-b7 refuses a response with no usable surface data', () => {
    const body = fx('archive-blackrock-2025-06-14');
    for (const key of ['temperature_2m', 'surface_pressure', 'wind_speed_10m']) body.hourly[key].fill(null);
    expect(openMeteoHourlyProblems(body, 1190)).toEqual(['no usable surface weather data']);
    body.hourly.wind_speed_10m[0] = 0;
    expect(openMeteoHourlyProblems(body, 1190)).toEqual([]);
  });

  it.each([8.64e12 + 1, -8.64e12 - 1])('S7d-7 r3 reports hourly timestamp %s outside the JavaScript calendar', unix => {
    const body = fx('archive-blackrock-2025-06-14');
    body.hourly.time[0] = unix;
    expect(openMeteoHourlyProblems(body, 1190)).toEqual(['no usable hourly.time']);
  });

  it('asks each endpoint once and reports nothing moved for the recorded answers', async () => {
    const urls = [];
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await checkOpenMeteoShape(async (url) => {
      urls.push(url);
      if (url.includes('/v1/elevation')) return fx('elevation-blackrock');
      if (url.includes('/v1/search')) return fx('geocode-gerlach');
      return fx(url.includes('archive-api') ? 'archive-blackrock-2025-06-14' : 'forecast-blackrock-1190m');
    }, new Date('2026-10-09T12:00:00Z'));
    const lines = log.mock.calls.map((c) => String(c[0]));
    log.mockRestore();
    expect(urls).toHaveLength(4);
    expect(urls[0]).toContain('start_date=2026-10-09');
    expect(lines.filter((l) => l.startsWith('  ok')).length).toBe(4);
    expect(lines.some((l) => l.startsWith('  **'))).toBe(false);
  });
});

/**
 * Audit S2-1: one service's stop skips only the later checks that need that
 * service. Stand-ins carry the heading (`section`) and services (`needs`)
 * the real checks declare; nothing here reaches the network.
 */
describe('a stop on one service skips only the checks that need it', () => {
  const stand = (section, needs, body = async () => {}) => Object.assign(vi.fn(body), { section, needs });
  const sections = () => ({
    head: stand('3. openrocket-database HEAD', ['GitHub']),
    materials: stand('3. OpenRocket 24.12 built-in materials', []),
    tc: stand('4. ThrustCurve API and the bundled motor catalogue', []),
    tcRows: stand('4b. thrustcurve.org rows this app corrects', ['thrustcurve.org']),
    nozzles: stand('5. The nozzle database against the bundled catalogue', []),
    aerotech: stand('5b. AeroTech published delay documents', []),
    terms: stand('6. Open-Meteo’s terms', ['Open-Meteo']),
    shape: stand('6b. Open-Meteo’s answers', ['Open-Meteo']),
    rows: stand('1. openrocket-database rows this app corrects', ['GitHub']),
  });
  const run = async (checks) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const status = await main(checks, () => {});
    return { status, out: log.mock.calls.flat().join('\n') };
  };
  const summary = (out) => out.slice(out.lastIndexOf('Some checks could not run'));

  it.each([
    ['a challenge', () => new ThrustcurveChallengeError('https://www.thrustcurve.org/api/v1/search.json', 403)],
    ['the unavailable latch on a 503', () => new ThrustcurveUnavailableError('https://www.thrustcurve.org/api/v1/search.json', 503)],
    ['a thrustcurve.org 403', () => Object.assign(new Error('HTTP 403'), { status: 403, url: 'https://www.thrustcurve.org/api/v1/search.json' })],
    ['a returned final thrustcurve.org 503', () => Object.assign(new Error('HTTP 503'), { status: 503, url: 'https://www.thrustcurve.org/api/v1/search.json' })],
    ...[500, 520, 521, 522, 523, 525, 526, 530].map(status => [`a returned thrustcurve.org ${status}`,
      () => Object.assign(new Error(`HTTP ${status}`), { status, url: 'https://www.thrustcurve.org/api/v1/search.json' })]),
  ])('%s in section 4 skips 4b without calling it, runs 5, 5b, 6 and 6b, names 4b, and exits 2', async (_what, error) => {
    const c = sections();
    c.tc.mockImplementation(async () => { throw error(); });
    const { status, out } = await run([c.tc, c.tcRows, c.nozzles, c.aerotech, c.terms, c.shape]);
    expect(status).toBe(2);
    expect(c.tcRows).not.toHaveBeenCalled();
    for (const later of [c.nozzles, c.aerotech, c.terms, c.shape]) expect(later).toHaveBeenCalledOnce();
    expect(summary(out)).toContain('4b. thrustcurve.org rows this app corrects — skipped: thrustcurve.org stopped answering in 4. ThrustCurve API');
    expect(summary(out)).toContain('4. ThrustCurve API and the bundled motor catalogue — could not run');
    expect(summary(out)).not.toMatch(/\b5b?\. .*(skipped|could not run)/);
  });

  it('a GitHub 429 skips only the later GitHub sections, names them, and exits 2', async () => {
    const c = sections();
    c.head.mockImplementation(async () => { throw Object.assign(new Error('HTTP 429'), { status: 429, url: 'https://api.github.com/repos/x/y/commits' }); });
    const { status, out } = await run([c.head, c.materials, c.tc, c.tcRows, c.rows, c.terms]);
    expect(status).toBe(2);
    expect(c.rows).not.toHaveBeenCalled();
    for (const later of [c.materials, c.tc, c.tcRows, c.terms]) expect(later).toHaveBeenCalledOnce();
    expect(summary(out)).toContain('1. openrocket-database rows this app corrects — skipped: GitHub stopped answering in 3. openrocket-database HEAD');
    expect(summary(out)).toContain('3. openrocket-database HEAD — could not run');
    expect(summary(out)).not.toContain('built-in materials —');
  });

  it('keeps a single reset on the population probe non-blocking and runs metadata and 4b', async () => {
    const c = sections();
    const fetchImpl = vi.fn().mockRejectedValueOnce(new Error('ECONNRESET'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ manufacturers: [{ abbrev: 'A', name: 'A' }] })));
    const client = createThrustcurveFetch({ fetchImpl, intervalMs: 0 });
    const section4 = Object.assign(() => checkThrustCurve(async (url, init) => (await client(url, init)).json(), noPublishedCatalogue),
      { section: c.tc.section, needs: [] });
    const { status, out } = await run([section4, c.tcRows]);
    // Local catalogue-age verdicts still apply; the probe must not cause exit 2.
    expect(status).not.toBe(2);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(c.tcRows).toHaveBeenCalledOnce();
    expect(out).toContain('could not reach thrustcurve.org to compare catalogue size');
    expect(out).not.toContain('Some checks could not run');
  });

  it.each(['headers', 'body'])('default sequence keeps a %s probe stall advisory but latches required deadlines', async phase => {
    // Run the default ordering, dependencies and real sections 4/4b; unrelated
    // services are stand-ins so this integration test stays entirely offline.
    const checks = DEFAULT_CHECKS.map(check => check === checkThrustCurve ? offlineSection4()
      : check === checkMotorCorrections ? fixtureSection4b : stand(check.section, check.needs));
    const execute = async failedPath => {
      const asked = [];
      const client = createThrustcurveFetch({ intervalMs: 0, fetchImpl: async url => {
        asked.push(url);
        const path = url.includes('maxResults=1') ? 'probe' : url.includes('metadata.json') ? 'metadata' : '4b';
        if (path === failedPath) {
          const cause = new Error(`thrustcurve.org ${phase} deadline exceeded`);
          if (phase === 'headers') throw cause;
          return { status: 200, ok: true, json: async () => { throw cause; } };
        }
        const correction = RETIRED_CORRECTIONS.find(c => url.includes(encodeURIComponent(c.designation)));
        const body = path === 'metadata' ? { manufacturers: [{ abbrev: 'A', name: 'A' }] }
          : path === '4b' ? { matches: 1, results: [{ ...correction, ...Object.fromEntries(
            Object.entries(correction.fields).map(([key, value]) => [key, value.bad]),
          ) }] } : { matches: 1 };
        return new Response(JSON.stringify(body));
      } });
      vi.spyOn(thrustcurveClient, 'thrustcurveFetch').mockImplementation(client);
      return { ...await run(checks), asked };
    };
    const baseline = await execute(null);
    const probe = await execute('probe');
    expect(probe.status).toBe(baseline.status);
    expect(probe.status).not.toBe(2);
    expect(probe.out).toContain('partly run: catalogue population probe failed');
    expect(probe.out).toContain(`${phase} deadline exceeded`);
    expect(probe.out).toContain('metadata.json: 1 manufacturers live');
    expect(probe.asked.length).toBe(2 + RETIRED_CORRECTIONS.length);
    expect(probe.out).not.toContain('Some checks could not run');
    for (const required of ['metadata', '4b']) {
      const result = await execute(required);
      expect(result.status).toBe(2);
      expect(result.asked).toHaveLength(required === 'metadata' ? 2 : 3);
      if (required === 'metadata') expect(summary(result.out)).toContain('4b. thrustcurve.org rows this app corrects — skipped');
    }
    for (const check of checks.filter(check => check.section !== checkThrustCurve.section && !check.needs.includes('thrustcurve.org'))) {
      expect(check).toHaveBeenCalledTimes(4);
    }
  });

  it.each([503, 429])('default sequence treats a probe-only HTTP %s as a note and runs metadata and 4b', async probeStatus => {
    const checks = DEFAULT_CHECKS.map(check => check === checkThrustCurve ? offlineSection4()
      : check === checkMotorCorrections ? fixtureSection4b : stand(check.section, check.needs));
    const execute = async (status, failMetadata = false) => {
      let clock = 0;
      const asked = [];
      const client = createThrustcurveFetch({ intervalMs: 0, retries: 0,
        now: () => clock, sleep: async ms => { clock += ms; }, log: () => {},
        fetchImpl: async url => {
          asked.push({ url, at: clock });
          if (url.includes('maxResults=1')) return new Response(JSON.stringify({ matches: 1 }), {
            status: status ?? 200, headers: { 'retry-after': '45' },
          });
          if (url.includes('metadata.json')) return new Response(JSON.stringify({ manufacturers: [{ abbrev: 'A', name: 'A' }] }),
            { status: failMetadata ? 503 : 200 });
          const correction = RETIRED_CORRECTIONS.find(c => url.includes(encodeURIComponent(c.designation)));
          return new Response(JSON.stringify({ matches: 1, results: [{ ...correction, ...Object.fromEntries(
            Object.entries(correction.fields).map(([key, value]) => [key, value.bad]),
          ) }] }));
        },
      });
      vi.spyOn(thrustcurveClient, 'thrustcurveFetch').mockImplementation(client);
      return { ...await run(checks), asked };
    };
    const baseline = await execute(null);
    const probe = await execute(probeStatus);
    expect(probe.status).toBe(baseline.status);
    expect(probe.status).not.toBe(2);
    expect(probe.out).toContain('partly run: catalogue population probe failed');
    expect(probe.out).toContain(`HTTP ${probeStatus}`);
    expect(probe.out.slice(probe.out.indexOf('Coverage notes:'))).toContain('partly run: catalogue population probe failed');
    expect(probe.out.indexOf('Coverage notes:')).toBeGreaterThan(probe.out.indexOf('metadata.json: 1 manufacturers live'));
    expect(probe.out).toContain('metadata.json: 1 manufacturers live');
    expect(probe.asked).toHaveLength(2 + RETIRED_CORRECTIONS.length);
    expect(probe.asked[1].at - probe.asked[0].at).toBe(45_000);
    expect(probe.out).not.toContain('Some checks could not run');
    const requiredFailure = await execute(probeStatus, true);
    expect(requiredFailure.status).toBe(2);
    expect(requiredFailure.asked).toHaveLength(2);
    expect(summary(requiredFailure.out)).toContain('4b. thrustcurve.org rows this app corrects — skipped');
    for (const check of checks.filter(check => check.section !== checkThrustCurve.section && !check.needs.includes('thrustcurve.org'))) {
      expect(check).toHaveBeenCalledTimes(3);
    }
  });

  it('default sequence stops on a plain probe HTTP 403 (audit S2-1): nothing more is asked and 4b is skipped', async () => {
    const checks = DEFAULT_CHECKS.map(check => check === checkThrustCurve ? offlineSection4()
      : check === checkMotorCorrections ? fixtureSection4b : stand(check.section, check.needs));
    let clock = 0;
    const asked = [];
    const client = createThrustcurveFetch({ intervalMs: 0, retries: 0,
      now: () => clock, sleep: async ms => { clock += ms; }, log: () => {},
      fetchImpl: async url => { asked.push(url); return new Response('{}', { status: url.includes('maxResults=1') ? 403 : 200 }); },
    });
    vi.spyOn(thrustcurveClient, 'thrustcurveFetch').mockImplementation(client);
    const result = await run(checks);
    expect(asked).toHaveLength(1);
    expect(summary(result.out)).toContain('4b. thrustcurve.org rows this app corrects — skipped');
  });

  it('checkThrustCurve notes a challenge on its probe, runs its local checks, asks nothing more, and 4b is skipped', async () => {
    const c = sections();
    const getJson = vi.fn(async (url) => { throw Object.assign(new ThrustcurveChallengeError(url, 403), { url }); });
    const section4 = Object.assign(() => checkThrustCurve(getJson, noPublishedCatalogue), { section: '4. ThrustCurve API and the bundled motor catalogue', needs: [] });
    const { status, out } = await run([section4, c.tcRows, c.nozzles]);
    expect(status).toBe(2);
    expect(getJson).toHaveBeenCalledOnce();
    expect(out).toMatch(/motorCurves\.json (built from this catalogue|was built from)/);
    expect(out).toContain('metadata.json not asked');
    expect(c.tcRows).not.toHaveBeenCalled();
    expect(c.nozzles).toHaveBeenCalledOnce();
    expect(summary(out)).toContain('4. ThrustCurve API and the bundled motor catalogue — partly run: thrustcurve.org stopped answering');
    expect(summary(out)).toContain('4b. thrustcurve.org rows this app corrects — skipped');
  });

  it('a 429 from any other host stops nothing else', async () => {
    const c = sections();
    c.aerotech.mockImplementation(async () => { throw Object.assign(new Error('HTTP 429'), { status: 429, url: 'https://www.rocketmotorparts.com/page' }); });
    const { status, out } = await run([c.aerotech, c.terms, c.shape, c.rows, c.tcRows]);
    expect(status).toBe(2);
    for (const later of [c.terms, c.shape, c.rows, c.tcRows]) expect(later).toHaveBeenCalledOnce();
    expect(summary(out)).toContain('5b. AeroTech published delay documents — could not run');
  });

  it('declares a heading the check prints, and its services, on every default check', async () => {
    const source = readFileSync(new URL('../../../scripts/check-upstream.mjs', import.meta.url), 'utf8');
    const module = await import('../../../scripts/check-upstream.mjs');
    const checks = module.DEFAULT_CHECKS;
    expect(checks).toHaveLength(12);
    for (const check of checks) {
      expect(source).toContain(`say('${check.section}`);
      expect(Array.isArray(check.needs)).toBe(true);
    }
    expect(checks.filter((c) => c.needs.includes('thrustcurve.org')).map((c) => c.section.split(' ')[0])).toEqual(['4b.', '5a.']);
    expect(checks.filter((c) => c.needs.includes('GitHub')).map((c) => c.section.split(' ')[0])).toEqual(['1.', '2.', '3.', '3a.']);
  });
});

describe('OpenRocket releases (OR2611-5)', () => {
  const seen = { tag_name: OPENROCKET_RELEASE_SEEN.tag, published_at: OPENROCKET_RELEASE_SEEN.publishedAt, prerelease: true, draft: false };
  const older = { tag_name: 'release-24.12', published_at: '2025-07-27T19:43:53Z', prerelease: false, draft: false };
  const run = async (list) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const status = await main([() => checkOpenRocketReleases(async () => list)], () => {});
    return { status, out: log.mock.calls.flat().join('\n') };
  };

  it('is one of the checks that run by default, and needs GitHub', () => {
    expect(DEFAULT_CHECKS).toContain(checkOpenRocketReleases);
    expect(checkOpenRocketReleases.needs).toEqual(['GitHub']);
  });

  it('is quiet while the release it knows is the newest', async () => {
    const { status, out } = await run([seen, older]);
    expect(status).toBe(0);
    expect(out).toContain('is still the newest release');
  });

  it('names every newer release, wherever it stands in the list, and leaves drafts out', async () => {
    const { status, out } = await run([seen, { tag_name: 'draft-x', draft: true, published_at: null }, { tag_name: 'draft-dated', draft: true, published_at: '2027-03-01T10:00:00Z' }, older,
      { tag_name: 'release-26.11.RC.01', published_at: '2027-01-20T10:00:00Z', prerelease: true, draft: false },
      { tag_name: 'release-26.11', published_at: '2027-02-14T10:00:00Z', prerelease: false, draft: false }]);
    expect(status).toBe(1);
    expect(out).toContain('release-26.11.RC.01 (2027-01-20, a test release), release-26.11 (2027-02-14)');
    expect(out).not.toContain('draft-');
  });

  it.each([null, [], {}, [null], [{ tag_name: 'x' }], [{ tag_name: 'x', published_at: 'soon' }]])('an unreadable answer is not a verdict: %j', async (list) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await run(list)).status).toBe(2);
  });
});
