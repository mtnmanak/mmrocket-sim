// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import { addRun, addRuns, deleteRun, loadRuns, MAX_RUNS, restoreRun, runsToCsv, runsToTable } from './simStore.js';
import { formatRunLabel, type BatchMountRecord, type SimRun } from './simReport.js';
import { strFromU8, unzipSync } from 'fflate';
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
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
    row('bad', { batch: true, batchMounts: [mounts[0]!, { ...mounts[1]!, count: 0 }] }), row('good', { batchMounts: mounts }),
  ]));
  const loaded = loadRuns();
  expect(loaded.map(r => r.id)).toEqual(['bad', 'good']);
  expect(loaded[0]).not.toHaveProperty('batchMounts');
  expect(loaded[1]?.batchMounts).toEqual(mounts);
});

it('appends batch tail columns shared by CSV and XLSX, preserving all previous positions', () => {
  const table = runsToTable([row('batch', { batch: true, batchMounts: mounts }), row('ordinary', { batchMounts: mounts }), row('legacy', { batch: true })]);
  expect(table.headers.slice(0, -7)).toEqual([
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
    'Hybrid band upper (Mach)', 'Travel for 15.0 m/s (m)', 'Overrides', 'Status', 'Wind gusts σ at pad (m/s)',
  ]);
  expect(table.headers.slice(-7)).toEqual(['Batch candidate mount', 'Batch other mounts', 'Motor count scope', 'Guide-exit value sources',
    'Reported motor', 'First booster branch', 'All booster landings OK']);
  expect(table.rows.map(r => r.slice(-7, -5))).toEqual([['MMT 1', 'K1499N in MMT 2'], ['', ''], ['', '']]);
  expect(table.rows[0]?.[table.headers.indexOf('Motor count')]).toBe(1);
  expect(table.rows[0]?.[table.headers.indexOf('Flight config')]).toBe('Batch · M1780NT in MMT 1; K1499N in MMT 2');
  expect(table.rows[2]?.[table.headers.indexOf('Flight config')]).toBe('');
  const csv = runsToCsv([row('batch', { batch: true, batchMounts: mounts })]).split('\n');
  expect(csv[0]).toBe(table.headers.join(','));
  expect(csv[1]?.endsWith(',MMT 1,K1499N in MMT 2,candidate group,CG: unavailable; CP: unavailable; Static margin: unavailable,,,')).toBe(true);
});

it('Round 2 keeps duplicate mount numbering across both export columns and rejects truthy flags', () => {
  const batchMounts = [mounts[0]!, mounts[1]!, { ...mounts[1]!, mountId: 'c' }, { ...mounts[1]!, mountId: 'd' }]
    .map(m => ({ ...m, mountName: 'Inner Tube' }));
  const table = runsToTable([row('batch', { batch: true, batchMounts }), row('bad-flag', { batch: 'true' as never, batchMounts })]);
  expect(table.rows[0]?.slice(-7, -5)).toEqual(['Inner Tube 1', 'K1499N in Inner Tube 2, Inner Tube 3, Inner Tube 4']);
  expect(table.rows[1]?.slice(-7, -5)).toEqual(['', '']);
  const csv = runsToCsv([row('batch', { batch: true, batchMounts })]);
  expect(csv).toContain('Inner Tube 1,"K1499N in Inner Tube 2, Inner Tube 3, Inner Tube 4"');
});
