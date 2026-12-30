// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import { addRun, addRuns, deleteRun, loadRuns, MAX_RUNS, restoreRun, runsToCsv, runsToTable } from './simStore.js';
import { formatRunLabel, type BatchMountRecord, type DeploymentReport, type SimRun } from './simReport.js';
import { strFromU8, unzipSync } from 'fflate';
import { testMotor, testResolution } from './autoDelay.testSupport.js';
import { IMPERIAL_UNITS } from '../prefs/units.js';
import { tableToXlsx } from './xlsx.js';

afterEach(() => localStorage.clear());
it.each(['INCOMPLETE_FLIGHT', 'SIM_ABORT'])('J23 exports no passing verdict for %s', key => {
  const run = row('cutoff', { velocityAtDeployment: 5, safeLandingRate: true, safeLiftoffSpeed: true,
    safeThrustToWeight: true, staticMarginOk: true, simWarnings: [{ key, message: key }] });
  const table = runsToTable([run]);
  for (const label of ['Safe deployment', 'Landing rate OK', 'Lift-off speed OK', 'Thrust:weight OK', 'Static margin OK']) {
    expect(table.rows[0]![table.headers.indexOf(label)], label).toBe('');
  }
  expect(table.rows[0]![table.headers.indexOf('Comments')]).toMatch(/incomplete/i);
});
const mounts: BatchMountRecord[] = [
  { mountId: 'a', mountName: 'MMT 1', role: 'candidate', motor: 'M1780NT', count: 1 },
  { mountId: 'b', mountName: 'MMT 2', role: 'kept', motor: 'K1499N', count: 1 },
];
const row = (id: string, fields: Partial<SimRun> = {}) => ({ id, when: 0, motor: 'M1780NT', rocket: 'Batch',
  manufacturer: 'Test', comments: '', delayS: 5, ...fields }) as SimRun;

it('S3b-1 exports the descent of the recovery group just before landing', () => {
  const run = row('three groups', { deployments: [
    { device: 'Streamer', time: 5, descentRate: 30, isLanding: false },
    { device: 'Drogue', time: 20, descentRate: 15, isLanding: false },
    { device: 'Main', time: 50, descentRate: 5, isLanding: true },
  ] as DeploymentReport[] });
  const { headers, rows } = runsToTable([run]);
  const column = headers.indexOf('Drogue descent rate (m/s)');
  expect(rows[0]?.[column]).toBe(15);
  const [, values] = runsToCsv([run]).split('\n').map(line => line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/));
  expect(values?.[column]).toBe('15');
});

it('appends the wind-angle reserve to CSV and XLSX and leaves legacy cells empty', () => {
  const newer = row('new', { windAngleReserve: {
    exitAngleRad: 5 * Math.PI / 180, marginCal: 1.23, zeroAngleRad: 15 * Math.PI / 180,
    zeroCrosswindMs: 10, zeroStatus: 'crossing',
  } });
  const legacy = row('old', { rodExitAoa: 1 });
  const batch = row('batch', { batch: true, windAngleReserve: newer.windAngleReserve });
  const restored = addRuns([newer, legacy, batch]);
  expect(restored.find(run => run.id === 'new')?.windAngleReserve).toEqual(newer.windAngleReserve);
  const table = runsToTable([newer, legacy, batch], IMPERIAL_UNITS);
  const tail = [
    'A barometric altimeter would read (ft)', 'Launch guide length (m)', 'Wind profile', 'App version', 'Group delays (s)',
    'Wind reserve exit angle (deg)', 'Wind reserve exit margin (cal)',
    'Wind reserve zero-margin angle (deg)', 'Wind reserve zero-margin crosswind (mph)',
  ];
  expect(table.headers.slice(-9)).toEqual(tail);
  expect(table.rows.map(r => r.slice(-4))).toEqual([[5, 1.23, 15, 22.37], ['', '', '', ''], ['', '', '', '']]);
  const csv = runsToCsv([newer, legacy, batch], IMPERIAL_UNITS).trimEnd().split(/\r?\n/);
  expect(csv[0]?.endsWith(tail.join(','))).toBe(true);
  expect(csv[1]).toMatch(/,5,1.23,15,22.37$/);
  expect(csv.slice(2).map(row => row.split(',').slice(-9))).toEqual([Array(9).fill(''), Array(9).fill('')]);
  const sheet = strFromU8(unzipSync(tableToXlsx(table.headers, table.rows))['xl/worksheets/sheet1.xml']!);
  const rows = sheet.match(/<row\b.*?<\/row>/g)!;
  expect(rows[0]).toMatch(/Weather place.*Wind reserve exit angle.*Wind reserve exit margin.*Wind reserve zero-margin angle.*Wind reserve zero-margin crosswind/);
  expect(rows[1]).toMatch(/<v>5<\/v>.*<v>1.23<\/v>.*<v>15<\/v>.*<v>22.37<\/v><\/c><\/row>$/);
  expect(rows[2]).not.toContain('<v>1.23</v>');
  expect(rows[3]).not.toContain('<v>1.23</v>');
});

it('drops a corrupt saved reserve before Results can render it', () => {
  const windAngleReserve = { exitAngleRad: '5', marginCal: 1.2, zeroAngleRad: null, zeroCrosswindMs: null, zeroStatus: 'beyond' };
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([row('bad'), { ...row('bad'), windAngleReserve }]));
  expect(loadRuns()[1]).not.toHaveProperty('windAngleReserve');
});

it('S3b-b3 exports the numeric deployment speed and qualifies an imported source', () => {
  const table = runsToTable([row('import', { importedSummary: true, velocityAtDeployment: 25 }),
    row('native', { velocityAtDeployment: 25 }), row('unavailable', { importedSummary: true })]);
  const at = (name: string) => table.headers.indexOf(name);
  expect(table.rows.map(r => r[at('Velocity at deployment (m/s)')])).toEqual([25, 25, '']);
  expect(table.rows.map(r => r[at('Deployment velocity source')]))
    .toEqual(['Imported summary (basis and device unknown)', '', '']);
});

it('S7a-1 exports no provisional delay for an all-unlit Launch or an unavailable Batch loadout', () => {
  const table = runsToTable([row('launch', { delayS: 7, batchMounts: [{ ...mounts[0]!, ignition: 'never' }] }),
    row('batch', { delayS: 7, batch: true, batchLoadoutUnavailable: true, batchTargetMountIds: ['a'] }),
    row('lit', { delayS: 7, batchMounts: [mounts[0]!] })]);
  const delay = table.headers.indexOf('Delay (s)');
  expect(table.rows.map(r => r[delay])).toEqual(['Did not ignite', 'Per-mount delays unavailable', 7]);
});

it('keeps the Batch workbook scalar only when the recorded primary ignited', () => {
  const batchMounts = mounts.map((m, i) => ({ ...m, role: 'candidate' as const, ignition: i === 0 ? 'never' as const : undefined }));
  const delayResolution = testResolution([['a', testMotor(false, 5)], ['b', testMotor(false, 3)]], [5, 3]);
  const records = [row('unlit', { batch: true, batchMounts, delayResolution, delayMountId: 'a', delayS: 5 }),
    row('lit', { batch: true, batchMounts, delayResolution, delayMountId: 'b', delayS: 3 })];
  const { headers, rows } = runsToTable(records);
  expect(rows.map(r => r[headers.indexOf('Delay (s)')])).toEqual(['MMT 1: did not ignite; MMT 2: 3', 3]);
  expect(rows.map(r => r[headers.indexOf('Delay by mount (s)')])).toEqual(['', 'MMT 1: did not ignite; MMT 2: 3']);
});

it('Dec21:S5a-28 exports both mount states for a mixed-ignition Launch', () => {
  const run = row('mixed-ignition', {
    batchMounts: [mounts[0]!, { ...mounts[1]!, ignition: 'never' }],
    delayMountId: 'a',
    delayResolution: testResolution([['a', testMotor(false, 5)], ['b', testMotor(false, 3)]], [5, 3]),
  });
  const qualified = 'MMT 1: 5; MMT 2: did not ignite';
  const [csvHeaders, csvValues] = runsToCsv([run]).split('\n').map(line => line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/));
  expect(csvValues![csvHeaders!.indexOf('Delay (s)')]).toBe(qualified);
  const { headers, rows } = runsToTable([run]);
  expect(rows[0]![headers.indexOf('Delay (s)')]).toBe(5);
  expect(rows[0]![headers.indexOf('Delay by mount (s)')]).toBe(qualified);
  const sheet = strFromU8(unzipSync(tableToXlsx(headers, rows))['xl/worksheets/sheet1.xml']!);
  expect(sheet).toMatch(/<c r="L2" s="\d+"><v>5<\/v><\/c>/);
  expect(sheet).toContain(`>${qualified}<`);
});

it.each([
  ['65 mounts', Array.from({ length: 65 }, (_, i) => ({ ...mounts[i === 0 ? 0 : 1]!, mountId: `m${i}` }))],
  ['oversized name', [mounts[0]!, { ...mounts[1]!, mountName: 'b'.repeat(1025) }]],
] as const)('keeps the Launch count and omits the unverified breakdown for %s', (_case, vector) => {
  const run = { ...row('bounds', { motorCount: vector.length, batchMounts: [...vector], boosterMotors: ['Other motor'] }),
    completeMotorCount: true } as SimRun;
  for (const current of [run, addRun(run)[0]!, loadRuns()[0]!]) {
    expect.soft(formatRunLabel(current)).toBe('Batch · M1780NT (Test) · mount breakdown unavailable');
    const table = runsToTable([current]);
    expect(table.rows[0]![table.headers.indexOf('Motor count scope')]).toBe('installed in complete flight');
    expect(table.rows[0]![table.headers.indexOf('Motor count')]).toBe(vector.length);
  }
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{ ...run, completeMotorCount: undefined }]));
  const legacy = loadRuns()[0]!;
  expect(legacy.batchMounts).toBeUndefined();
  expect(legacy.completeMotorCount).toBe(true);
});

it('identifies the motor whose scalars accompany a mixed Launch loadout in CSV and XLSX', () => {
  const launch = row('mixed', { motor: 'C6', manufacturer: 'Estes', motorDiameterMm: 18, motorType: 'Single-use',
    motorCount: 2, batchMounts: [
      { mountId: 'a', mountName: 'Sustainer', role: 'candidate', motor: 'Estes C6', count: 1 },
      { mountId: 'b', mountName: 'Booster', role: 'kept', motor: 'AeroTech G40W', count: 1 },
    ] });
  const { headers, rows } = runsToTable([launch]);
  expect(rows[0]![headers.indexOf('Designation')]).toBe('Estes C6 in Sustainer (reported motor); AeroTech G40W in Booster');
  expect(rows[0]![headers.indexOf('Reported motor')]).toBe('Estes C6 in Sustainer');
  const csv = runsToCsv([launch]).split('\n');
  expect(csv[0]).toContain('Reported motor');
  expect(csv[1]).toContain('Estes C6 in Sustainer');
  const sheet = strFromU8(unzipSync(tableToXlsx(headers, rows))['xl/worksheets/sheet1.xml']!);
  expect(sheet).toContain('Reported motor');
  expect(sheet).toContain('>Estes C6 in Sustainer<');
  expect(sheet).toContain('>18<');
});

it('scopes the first booster numbers and exports a failure on a second branch', () => {
  const launch = row('three-stages', { motorCount: 3, branches: [
    { name: 'Middle stage', apogee: 120, landingRate: 4, safeLandingRate: true, tumbles: false, deployments: [] },
    { name: 'Bottom stage', apogee: 80, landingRate: 9, safeLandingRate: false, tumbles: false, deployments: [] },
  ] });
  const { headers, rows } = runsToTable([launch]);
  const cell = (label: string) => rows[0]![headers.indexOf(label)];
  expect(cell('First booster branch')).toBe('Middle stage');
  expect(cell('First booster landing OK')).toBe('yes');
  expect(cell('All booster landings OK')).toBe('NO');
  expect(runsToCsv([launch])).toContain('Middle stage,NO');
});

it('r2 distinguishes same-named booster branches by their recorded stage', () => {
  const branches = [
    { name: 'Booster', stageId: 'left', apogee: 120, landingRate: 4, safeLandingRate: true, tumbles: false, deployments: [] },
    { name: 'Booster', stageId: 'right', apogee: 80, landingRate: null, safeLandingRate: null, tumbles: false, deployments: [] },
  ];
  const records = [row('left-first', { branches }), row('right-first', { branches: [...branches].reverse() })];
  const { headers, rows } = runsToTable(records);
  expect(rows.map(r => r[headers.indexOf('First booster branch')])).toEqual(['Booster (stage left)', 'Booster (stage right)']);
  expect(rows.map(r => r[headers.indexOf('All booster landings OK')])).toEqual(['', '']);
});

it('exports the first booster ending and leaves it blank when unrecorded', () => {
  const branch = { name: 'Booster', apogee: 80, landingRate: null, safeLandingRate: null, tumbles: false, deployments: [] };
  const records = [
    row('ground', { branches: [{ ...branch, flightEnd: 'ground-separation' }] }),
    row('airborne', { branches: [{ ...branch, flightEnd: 'airborne' }] }),
    row('landed', { branches: [{ ...branch, landingRate: 4 }] }),
    row('legacy', { branches: [branch] }),
  ];
  const { headers, rows } = runsToTable(records);
  const i = headers.indexOf('First booster ending');
  expect(i).toBe(headers.length - 1);
  expect(rows.map(r => r[i])).toEqual(['separated on the ground', 'recording ended before landing', 'landed', '']);
  expect(runsToCsv(records)).toContain(',recording ended before landing');
  const sheet = strFromU8(unzipSync(tableToXlsx(headers, rows))['xl/worksheets/sheet1.xml']!);
  expect(sheet).toContain('>First booster ending<');
  expect(sheet).toContain('>separated on the ground<');
});

const runTableTail = ['Safety limits', 'Sweep status', 'Roll rate note', 'Motor ID scope'];
const conditionalTails = [[], ...runTableTail.map(name => [name]), runTableTail].map(conditional => ({ conditional }));
it.each(conditionalTails)('preserves the v0.289 headings with conditional columns $conditional', ({ conditional }) => {
  const options = conditional.includes('Sweep status') ? { partialSweep: 'Stopped' } : undefined;
  const launch = row('launch', {
    motorConfig: conditional.includes('Motor ID scope') ? 'mixed 4+2' : undefined,
    cantedFins: conditional.includes('Roll rate note'),
    safetyLimits: conditional.includes('Safety limits') ? { minRodExitVelocity: 25 } : undefined,
  });
  const staged = { ...launch, branches: [{ name: 'Booster', apogee: 80, landingRate: 4,
    safeLandingRate: true, tumbles: false, deployments: [] }] };
  const csvHeaders = (run: SimRun) => runsToCsv([run], undefined, undefined, null, options)
    .split('\n')[0]!.split(',');
  const sheetHeaders = (run: SimRun) => {
    const { headers, rows } = runsToTable([run], undefined, undefined, null, options);
    const sheet = strFromU8(unzipSync(tableToXlsx(headers, rows))['xl/worksheets/sheet1.xml']!);
    return [...sheet.match(/<row\b.*?<\/row>/)![0].matchAll(/<t[^>]*>(.*?)<\/t>/g)].map(match => match[1]!);
  };
  for (const headings of [csvHeaders, sheetHeaders]) {
    const previous = headings(launch);
    expect(previous).not.toContain('First booster ending');
    expect(previous.filter(name => runTableTail.includes(name))).toEqual(conditional);
    expect.soft(headings(staged)).toEqual([...previous, 'First booster ending']);
  }
});

it('labels the count of two single-motor stages without calling them a cluster', () => {
  const launch = row('two-stages', { motorCount: 2, batchMounts: mounts });
  const { headers, rows } = runsToTable([launch]);
  expect(rows[0]![headers.indexOf('Motor count')]).toBe(2);
  expect(headers).not.toContain('Motors (cluster)');
  expect(rows[0]![headers.indexOf('Motor count scope')]).toBe('installed in complete flight');
});

it('restores an undated run even after new flights evict its original successor', () => {
  const list = Array.from({ length: MAX_RUNS }, (_, i) => row(`old-${i}`, { when: MAX_RUNS - i }));
  list[MAX_RUNS - 2] = { ...list[MAX_RUNS - 2]!, when: { toString: 0, valueOf: 0 } } as unknown as SimRun;
  addRuns(list);
  const deleted = loadRuns().find(r => r.id === `old-${MAX_RUNS - 2}`)!;
  deleteRun(deleted.id);
  addRuns([row('new-2', { when: 1002 }), row('new-1', { when: 1001 })]);
  const restored = restoreRun(deleted, `old-${MAX_RUNS - 1}`);
  expect(restored).toHaveLength(MAX_RUNS);
  expect(restored.at(-1)?.id).toBe(deleted.id);
});

it('r2 restores a dated run past a surviving unorderable timestamp', () => {
  const malformed = { ...row('undated'), when: { toString: 0, valueOf: 0 } } as unknown as SimRun;
  addRuns([row('later', { when: 9 }), malformed, row('earlier', { when: 1 })]);
  expect(restoreRun(row('restored', { when: 5 }), 'evicted').map(r => r.id))
    .toEqual(['later', 'undated', 'restored', 'earlier']);
});

it('r2 keeps a missed deployment caution after history hydration', () => {
  addRuns([row('missed', { missedRecoveryDeployment: true }),
    { ...row('malformed'), missedRecoveryDeployment: 'true' } as unknown as SimRun]);
  const saved = loadRuns();
  expect(saved.find(r => r.id === 'missed')?.missedRecoveryDeployment).toBe(true);
  expect(saved.find(r => r.id === 'malformed')).not.toHaveProperty('missedRecoveryDeployment');
  const table = runsToTable(saved);
  expect(table.rows[saved.findIndex(r => r.id === 'missed')]?.[table.headers.indexOf('Safe deployment')]).toBe('caution');
});

it.each(['batch', 'launch', 'archived', 'one-target batch'])('S3a-1 exports distinct delay fields for %s', kind => {
  const batch = kind === 'batch' || kind === 'one-target batch';
  const batchMounts = kind === 'batch' ? mounts.map(m => ({ ...m, role: 'candidate' as const, motor: mounts[0]!.motor }))
    : kind === 'archived' ? undefined : mounts;
  const delayResolution = testResolution([['a', testMotor(false, 5)], ['b', testMotor(false, 3)]], [5, 3]);
  Object.assign(delayResolution.mounts[0]!, { mountName: 'MMT 1', rawOptimum: 6.4, recommendedDelay: 6 });
  Object.assign(delayResolution.mounts[1]!, { mountName: 'MMT 2', rawOptimum: 2.7, recommendedDelay: 3 });
  const run = row('staggered', { batch, batchMounts, delayResolution, optimumDelayS: 6.4, recommendedDelayS: 6 });
  const table = runsToTable([run]);
  const [csvHeaders, csvValues] = runsToCsv([run]).split('\n').map(line => line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/));
  for (const [header, details, primary, qualified] of [
    ['Delay (s)', 'Delay by mount (s)', 5, 'MMT 1: 5; MMT 2: 3'],
    ['Optimal delay (s)', 'Optimal delay by mount (s)', 6.4, 'MMT 1: 6.4; MMT 2: 2.7'],
    ['Recommended delay (s)', 'Recommended delay by mount (s)', 6, 'MMT 1: 6; MMT 2: 3'],
  ] as const) {
    const expected = kind === 'one-target batch' ? `MMT 1: ${primary}` : qualified;
    expect(csvValues![csvHeaders!.indexOf(header)]).toBe(expected);
    expect(table.rows[0]![table.headers.indexOf(header)]).toBe(primary);
    if (kind === 'one-target batch') expect(table.headers).not.toContain(details);
    else expect(table.rows[0]![table.headers.indexOf(details)]).toBe(expected);
  }
  const identityColumns = ['Motor ID', 'Mount path', 'Mount composition', 'Design fingerprint', 'Weather place'];
  const barometerColumn = 'A barometric altimeter would read (m)';
  expect(csvHeaders!.slice(87, -5)).toEqual([...identityColumns, barometerColumn, 'Launch guide length (m)', 'Wind profile', 'App version', 'Group delays (s)']);
  expect(table.headers.slice(87, -5)).toEqual(kind === 'one-target batch' ? [...identityColumns, barometerColumn, 'Launch guide length (m)', 'Wind profile', 'App version', 'Group delays (s)'] : [
    ...identityColumns, 'Delay by mount (s)', 'Optimal delay by mount (s)', 'Recommended delay by mount (s)', barometerColumn, 'Launch guide length (m)', 'Wind profile', 'App version', 'Group delays (s)',
  ]);
  expect(table.headers.at(-1)).toBe('Motor ID scope');
  expect(table.rows[0]!.slice(87, 92)).toEqual(['', '', '', '', '']);
  if (kind === 'one-target batch') {
    const xml = strFromU8(unzipSync(tableToXlsx(table.headers, table.rows))['xl/worksheets/sheet1.xml']!);
    expect(xml).toMatch(/<c r="L2" s="\d+"><v>5<\/v><\/c>/);
  }
});

it('S3a-1 keeps equal mount delays numeric in the workbook', () => {
  const batchMounts = mounts.map(m => ({ ...m, role: 'candidate' as const, count: 2 }));
  const run = row('equal', { batch: true, motorConfig: 'mixed 2+2', batchMounts, optimumDelayS: 5, recommendedDelayS: 5,
    delayResolution: testResolution([['a', testMotor()], ['b', testMotor()]], [5, 5]) });
  const table = runsToTable([run]);
  for (const header of ['Delay (s)', 'Optimal delay (s)', 'Recommended delay (s)']) {
    expect(table.rows[0]![table.headers.indexOf(header)]).toBe(5);
  }
  const xml = strFromU8(unzipSync(tableToXlsx(table.headers, table.rows))['xl/worksheets/sheet1.xml']!);
  expect(xml).toMatch(/<c r="L2" s="\d+"><v>5<\/v><\/c>/);
  expect(table.headers).not.toContain('Delay by mount (s)');
});

it('r2 exports the scope of the installed count without changing its numeric column', () => {
  const table = runsToTable([row('launch', { motorCount: 2, batchMounts: mounts }),
    row('legacy', { motorCount: 1 }), row('batch', { batch: true, motorCount: 2 }), row('import', { importedSummary: true })]);
  const column = table.headers.indexOf('Motor count scope');
  expect(column).toBeGreaterThan(-1);
  expect(table.rows.map(r => r[column])).toEqual(['installed in complete flight', 'scope unknown', 'candidate group', 'not recorded']);
});

it('round trips complete batch evidence and drops a bad vector without repairing it', () => {
  addRuns([row('new', { batch: true, batchMounts: mounts }), row('legacy', { batch: true })]);
  expect(loadRuns().map(r => r.batchMounts)).toEqual([mounts, undefined]);
  const bad = row('bad', { batch: true, batchMounts: [mounts[0]!, { ...mounts[1]!, count: 0 }] });
  const table = runsToTable([bad, { ...bad, batch: false }]);
  const columns = ['Designation', 'Batch candidate mount', 'Other motors', 'Motor count scope'];
  expect(table.rows.map(cells => columns.map(label => cells[table.headers.indexOf(label)])))
    .toEqual([['M1780NT', '', '', 'candidate group'], ['M1780NT', '', '', 'scope unknown']]);
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
    bad, row('good', { batchMounts: mounts }),
  ]));
  const loaded = loadRuns();
  expect(loaded.map(r => r.id)).toEqual(['bad', 'good']);
  expect(loaded[0]).not.toHaveProperty('batchMounts');
  expect(loaded[1]?.batchMounts).toEqual(mounts);
});

it('S7a-8 preserves Launch count scope and declares missing loadouts across storage and exports', () => {
  const batchMounts = [mounts[0]!, ...Array.from({ length: 64 }, (_, i) => ({ ...mounts[1]!, mountId: `b${i}` }))];
  addRuns([row('launch', { motorCount: 65, batchMounts, completeMotorCount: true }),
    row('batch', { batch: true, motorCount: 1, batchMounts, flightConfig: 'Old partial label' })]);
  const saved = loadRuns();
  expect(saved.map(r => r.batchMounts)).toEqual([undefined, undefined]);
  const table = runsToTable(saved);
  const at = (name: string) => table.headers.indexOf(name);
  expect(table.rows.map(r => r[at('Designation')])).toEqual(['M1780NT (Test) · mount breakdown unavailable', 'Complete motor loadout unavailable']);
  expect(table.rows.map(r => r[at('Motor count scope')])).toEqual(['installed in complete flight', 'candidate group']);
  expect(table.rows[0]?.[at('Motor count')]).toBe(65);
});

it('r3 round-trips the delay disclosure for a Launch over the mount cap', () => {
  const batchMounts = Array.from({ length: 65 }, (_, i): BatchMountRecord => ({
    ...mounts[0]!, mountId: `mount-${i}`, ignition: 'never',
  }));
  addRuns([row('all-unlit', { delayS: 7, completeMotorCount: true, launchAllUnlit: true }),
    row('legacy-oversized', { delayS: 7, batchMounts })]);
  const saved = loadRuns();
  expect(saved.map(r => r.batchMounts)).toEqual([undefined, undefined]);
  expect(saved.map(r => r.completeMotorCount)).toEqual([true, true]);
  for (const runs of [[saved[0]!, row('raw-oversized', { delayS: 7, batchMounts })], saved]) {
    const table = runsToTable(runs);
    expect(table.rows.map(r => r[table.headers.indexOf('Delay (s)')])).toEqual(['Did not ignite', 'Delay unavailable']);
  }
});

it('S3b-g2 scopes Launch catalogue fields beside the complete loadout', () => {
  const table = runsToTable([row('mixed', { batchMounts: mounts, motorDiameterMm: 75, motorCase: 'Case A' }),
    row('uniform', { batchMounts: mounts.map(m => ({ ...m, motor: 'M1780NT' })) }),
    row('legacy-peers', { boosterMotors: ['K1499N'] })]);
  const at = (name: string) => table.headers.indexOf(name);
  expect(table.rows[0]?.[at('Designation')]).toContain('K1499N in MMT 2');
  expect(table.rows[0]?.[at('Diameter (mm)')]).toBe(75);
  expect(table.rows[0]?.[at('Case')]).toBe('Case A');
  expect(table.rows.map(r => r[at('Reported motor')])).toEqual(['M1780NT in MMT 1', 'M1780NT in MMT 1', 'M1780NT (Test) · mount unavailable']);
});

it('S13b-g7 drops invalid saved target IDs and keeps real multi-mount scope', () => {
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
    row('string', { batch: true, batchTargetMountIds: 'ab' as never }),
    row('mixed', { batch: true, batchTargetMountIds: ['a', 7] as never }),
    row('duplicate', { batch: true, batchTargetMountIds: ['a', 'a'] }),
    row('valid', { batch: true, batchTargetMountIds: ['a', 'b'] }),
  ]));
  const loaded = loadRuns();
  expect(loaded.map(r => r.batchTargetMountIds)).toEqual([undefined, undefined, undefined, ['a', 'b']]);
  const table = runsToTable(loaded);
  expect(table.rows.map(r => r[table.headers.indexOf('Motor count scope')]))
    .toEqual(['candidate group', 'candidate group', 'candidate group', 'installed in candidate mounts']);
});

it('appends batch tail columns shared by CSV and XLSX, preserving all previous positions', () => {
  const table = runsToTable([row('batch', { batch: true, batchMounts: mounts }), row('ordinary', { batchMounts: mounts }), row('legacy', { batch: true })]);
  expect(table.headers.slice(0, 79)).toEqual([
    'Designation', 'Apogee (ft)', 'Velocity (mph)', 'Manufacturer', 'Diameter (mm)', 'Type', 'Propellant', 'Case',
    'T:W', 'Guide (mph)', 'Accel (Gs)', 'Delay (s)', 'Pad Weight (g)', 'Recovery Weight (g)', 'Date', 'Rocket',
    'Max altitude (m)', 'Max velocity (m/s)', 'Max Mach', 'Max acceleration (m/s2)', 'Max roll rate (r/s)',
    'Time to apogee (s)', 'Time to burnout (s)', 'Time to launch guide exit (s)', 'Velocity at launch guide exit (m/s)',
    'Launch mass (kg)', 'Recovery weight (kg)', 'Angle of attack at launch guide exit (deg)',
    'CG at launch guide exit (m)', 'CP at launch guide exit (m)', 'Static margin at launch guide exit (cal)',
    'Altitude at deployment (m)', 'Velocity at deployment (m/s)', 'Deployments', 'Drogue descent rate (m/s)',
    'Landing rate (m/s)', 'Landing rate OK', 'Landing distance (m)', 'Landing bearing (deg from N)',
    'Ground hit velocity (m/s)', 'Total flight time (s)', 'Optimal delay (s)', 'Recommended delay (s)',
    'Lift-off speed OK', 'Thrust:weight OK', 'Safe deployment', 'Static margin OK', 'Weathercock risk',
    'Motor count', 'Motor config', 'Other motors', 'First booster apogee (m)', 'First booster landing rate (m/s)',
    'First booster landing OK', 'Wind avg (m/s)', 'Aero model', 'Execution time (ms)', 'Sim warnings', 'Comments',
    'Flight config', 'Density altitude (m)', 'Winds aloft (levels)', 'Rail for 15.0 m/s (m)',
    'Max dynamic pressure (Pa)', 'Time at max Q (s)', 'Altitude at max Q (m)', 'Max q·α (Pa·rad)',
    'Max q·α (Pa·deg)', 'Time at max q·α (s)', 'Altitude at max q·α (m)', 'Mach at max q·α',
    'Angle of attack at max q·α (rad)', 'Angle of attack at max q·α (deg)', 'Hybrid band lower (Mach)',
    'Hybrid band upper (Mach)', 'Travel for 15.0 m/s (m)', 'Overrides', 'Status', 'Wind gust setting at pad (m/s)',
  ]);
  expect(table.headers.slice(79, -5)).toEqual(['Batch candidate mount', 'Batch other mounts', 'Motor count scope', 'Guide-exit value sources', 'Deployment velocity source', 'Reported motor', 'First booster branch', 'All booster landings OK', 'Motor ID', 'Mount path', 'Mount composition', 'Design fingerprint', 'Weather place', 'A barometric altimeter would read (m)', 'Launch guide length (m)', 'Wind profile', 'App version', 'Group delays (s)']);
  expect(table.headers.at(-1)).toBe('Motor ID scope');
  expect(table.rows.map(r => r.slice(79, 81))).toEqual([['MMT 1', 'K1499N in MMT 2'], ['', ''], ['', '']]);
  expect(table.rows[0]?.[table.headers.indexOf('Motor count')]).toBe(2);
  expect(table.rows[0]?.[table.headers.indexOf('Other motors')]).toBe('K1499N');
  expect(table.rows[0]?.[table.headers.indexOf('Flight config')]).toBe('Batch · M1780NT in MMT 1; K1499N in MMT 2');
  expect(table.rows[2]?.[table.headers.indexOf('Flight config')]).toBe('');
  const csv = runsToCsv([row('batch', { batch: true, batchMounts: mounts })]).split('\n');
  expect(csv[0]).toBe(table.headers.join(','));
  expect(csv[1]?.endsWith(',MMT 1,K1499N in MMT 2,installed in complete flight,CG: unavailable; CP: unavailable; Static margin: unavailable'
    + ','.repeat(19) + '"Diameter, Motor ID and Mount path: Batch candidate, not the kept motors"')).toBe(true);
});

it('Round 2 keeps duplicate mount numbering across both export columns and rejects truthy flags', () => {
  const batchMounts = [mounts[0]!, mounts[1]!, { ...mounts[1]!, mountId: 'c' }, { ...mounts[1]!, mountId: 'd' }]
    .map(m => ({ ...m, mountName: 'Inner Tube' }));
  const table = runsToTable([row('batch', { batch: true, batchMounts }), row('bad-flag', { batch: 'true' as never, batchMounts })]);
  expect(table.rows[0]?.slice(79, 81)).toEqual(['Inner Tube 1', 'K1499N in Inner Tube 2, Inner Tube 3, Inner Tube 4']);
  expect(table.rows[1]?.slice(79, 81)).toEqual(['', '']);
  const csv = runsToCsv([row('batch', { batch: true, batchMounts })]);
  expect(csv).toContain('Inner Tube 1,"K1499N in Inner Tube 2, Inner Tube 3, Inner Tube 4"');
});
