// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import { addRuns, loadRuns, runsToCsv, runsToTable } from './simStore.js';
import type { BatchMountRecord, SimRun } from './simReport.js';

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

it('S7a-8 preserves Launch count scope and declares missing loadouts across storage and exports', () => {
  const batchMounts = [mounts[0]!, ...Array.from({ length: 64 }, (_, i) => ({ ...mounts[1]!, mountId: `b${i}` }))];
  addRuns([row('launch', { motorCount: 65, batchMounts, motorCountScope: 'complete-flight' }),
    row('batch', { batch: true, motorCount: 1, batchMounts, flightConfig: 'Old partial label' })]);
  const saved = loadRuns();
  expect(saved.map(r => r.batchMounts)).toEqual([undefined, undefined]);
  const table = runsToTable(saved);
  const at = (name: string) => table.headers.indexOf(name);
  expect(table.rows.map(r => r[at('Designation')])).toEqual(Array(2).fill('Complete motor loadout unavailable'));
  expect(table.rows.map(r => r[at('Motor count scope')])).toEqual(['installed in complete flight', 'candidate group']);
  expect(table.rows[0]?.[at('Motors (cluster)')]).toBe(65);
});

it('r3 round-trips the delay disclosure for a Launch over the mount cap', () => {
  const batchMounts = Array.from({ length: 65 }, (_, i): BatchMountRecord => ({
    ...mounts[0]!, mountId: `mount-${i}`, ignition: 'never',
  }));
  addRuns([row('all-unlit', { delayS: 7, motorCountScope: 'complete-flight', launchAllUnlit: true }),
    row('legacy-oversized', { delayS: 7, batchMounts })]);
  const saved = loadRuns();
  expect(saved.map(r => r.batchMounts)).toEqual([undefined, undefined]);
  for (const runs of [[saved[0]!, row('raw-oversized', { delayS: 7, batchMounts })], saved]) {
    const table = runsToTable(runs);
    expect(table.rows.map(r => r[table.headers.indexOf('Delay (s)')])).toEqual(['Did not ignite', 'Delay unavailable']);
  }
});

it('S3b-g2 scopes Launch catalogue fields beside the complete loadout', () => {
  const table = runsToTable([row('mixed', { batchMounts: mounts, motorDiameterMm: 75, motorCase: 'Case A' }),
    row('uniform', { batchMounts: mounts.map(m => ({ ...m, motor: 'M1780NT' })) })]);
  const at = (name: string) => table.headers.indexOf(name);
  expect(table.rows[0]?.[at('Designation')]).toContain('K1499N in MMT 2');
  expect(table.rows[0]?.[at('Diameter (mm)')]).toBe(75);
  expect(table.rows[0]?.[at('Case')]).toBe('Case A');
  expect(table.rows.map(r => r[at('Motor metadata scope')])).toEqual(['Reported motor: M1780NT', '']);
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
  expect(table.headers.slice(0, -6)).toEqual([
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
  expect(table.headers.slice(-6)).toEqual(['Batch candidate mount', 'Batch other mounts', 'Motor count scope', 'Guide-exit value sources', 'Motor metadata scope', 'Deployment velocity source']);
  expect(table.rows.map(r => r.slice(-6, -4))).toEqual([['MMT 1', 'K1499N in MMT 2'], ['', ''], ['', '']]);
  expect(table.rows[0]?.[table.headers.indexOf('Motors (cluster)')]).toBe(2);
  expect(table.rows[0]?.[table.headers.indexOf('Other motors')]).toBe('K1499N');
  expect(table.rows[0]?.[table.headers.indexOf('Flight config')]).toBe('Batch · M1780NT in MMT 1; K1499N in MMT 2');
  expect(table.rows[2]?.[table.headers.indexOf('Flight config')]).toBe('');
  const csv = runsToCsv([row('batch', { batch: true, batchMounts: mounts })]).split('\n');
  expect(csv[0]).toBe(table.headers.join(','));
  expect(csv[1]?.endsWith(',MMT 1,K1499N in MMT 2,installed in complete flight,CG: unavailable; CP: unavailable; Static margin: unavailable,,')).toBe(true);
});

it('Round 2 keeps duplicate mount numbering across both export columns and rejects truthy flags', () => {
  const batchMounts = [mounts[0]!, mounts[1]!, { ...mounts[1]!, mountId: 'c' }, { ...mounts[1]!, mountId: 'd' }]
    .map(m => ({ ...m, mountName: 'Inner Tube' }));
  const table = runsToTable([row('batch', { batch: true, batchMounts }), row('bad-flag', { batch: 'true' as never, batchMounts })]);
  expect(table.rows[0]?.slice(-6, -4)).toEqual(['Inner Tube 1', 'K1499N in Inner Tube 2, Inner Tube 3, Inner Tube 4']);
  expect(table.rows[1]?.slice(-6, -4)).toEqual(['', '']);
  const csv = runsToCsv([row('batch', { batch: true, batchMounts })]);
  expect(csv).toContain('Inner Tube 1,"K1499N in Inner Tube 2, Inner Tube 3, Inner Tube 4"');
});
