// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { addRuns, loadRuns, runsToCsv, runsToTable } from './simStore.js';
import type { BatchMountRecord, SimRun } from './simReport.js';
import { testMotor, testResolution } from './autoDelay.testSupport.js';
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
  expect(table.rows.map(r => r[column])).toEqual(['installed in complete flight', 'primary mount/group', 'candidate group', 'not recorded']);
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
  expect(table.headers.slice(0, -4)).toEqual([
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
    'Motors (cluster)', 'Motor config', 'Other motors', 'Booster apogee (m)', 'Booster landing rate (m/s)',
    'Booster landing OK', 'Wind avg (m/s)', 'Aero model', 'Execution time (ms)', 'Sim warnings', 'Comments',
    'Flight config', 'Density altitude (m)', 'Winds aloft (levels)', 'Rail for 15.0 m/s (m)',
    'Max dynamic pressure (Pa)', 'Time at max Q (s)', 'Altitude at max Q (m)', 'Max q·α (Pa·rad)',
    'Max q·α (Pa·deg)', 'Time at max q·α (s)', 'Altitude at max q·α (m)', 'Mach at max q·α',
    'Angle of attack at max q·α (rad)', 'Angle of attack at max q·α (deg)', 'Hybrid band lower (Mach)',
    'Hybrid band upper (Mach)', 'Travel for 15.0 m/s (m)', 'Overrides', 'Status', 'Wind gusts σ at pad (m/s)',
  ]);
  expect(table.headers.slice(-4)).toEqual(['Batch candidate mount', 'Batch other mounts', 'Motor count scope', 'Guide-exit value sources']);
  expect(table.rows.map(r => r.slice(-4, -2))).toEqual([['MMT 1', 'K1499N in MMT 2'], ['', ''], ['', '']]);
  expect(table.rows[0]?.[table.headers.indexOf('Motors (cluster)')]).toBe(1);
  expect(table.rows[0]?.[table.headers.indexOf('Flight config')]).toBe('Batch · M1780NT in MMT 1; K1499N in MMT 2');
  expect(table.rows[2]?.[table.headers.indexOf('Flight config')]).toBe('');
  const csv = runsToCsv([row('batch', { batch: true, batchMounts: mounts })]).split('\n');
  expect(csv[0]).toBe(table.headers.join(','));
  expect(csv[1]?.endsWith(',MMT 1,K1499N in MMT 2,candidate group,CG: unavailable; CP: unavailable; Static margin: unavailable')).toBe(true);
});

it('Round 2 keeps duplicate mount numbering across both export columns and rejects truthy flags', () => {
  const batchMounts = [mounts[0]!, mounts[1]!, { ...mounts[1]!, mountId: 'c' }, { ...mounts[1]!, mountId: 'd' }]
    .map(m => ({ ...m, mountName: 'Inner Tube' }));
  const table = runsToTable([row('batch', { batch: true, batchMounts }), row('bad-flag', { batch: 'true' as never, batchMounts })]);
  expect(table.rows[0]?.slice(-4, -2)).toEqual(['Inner Tube 1', 'K1499N in Inner Tube 2, Inner Tube 3, Inner Tube 4']);
  expect(table.rows[1]?.slice(-4, -2)).toEqual(['', '']);
  const csv = runsToCsv([row('batch', { batch: true, batchMounts })]);
  expect(csv).toContain('Inner Tube 1,"K1499N in Inner Tube 2, Inner Tube 3, Inner Tube 4"');
});
