// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import {
  addRun, addRuns, appendImportedRuns, clearRuns, deleteRun, dismissRunHistoryRecovery, loadRuns, persistFailed, restoreRun, runCapNote, runHistoryRecovery, runsEvictedByLastWrite, runsEvictedForUndoByLastWrite,
  runsToCsv, runsToTable, runsUnsavedByLastWrite, stampRunDesignFingerprint,
} from './simStore.js';
import { INITIAL_UNITS, IMPERIAL_UNITS, noticeQuantity } from '../prefs/units.js';
import { densityAltitudeM } from './atmosphere.js';
import { commentsOf, deploymentVerdict, incompleteFlightWarning, KERNEL_MAX_FLIGHT_TIME_S, launchGuideExplanation, motorSetKeyOf, runStoppedEarly, SAFETY, type DesignMatchKey, type SimRun } from './simReport.js';
import { gradeBatchRun } from './batchCriteria.js';
import { runExportContext } from './runExportContext.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { runStatus } from './runConfiguration.js';
import { MAX_STORED_WARNINGS } from './storedWarnings.js';
import { summaryOf } from './storedRunIdentity.js';
import { escapeXmlAttr } from './xmlUtil.js';
import { testMotor, testResolution } from './autoDelay.testSupport.js';
import { delayMountsOf } from './autoDelaySolver.js';
import { unreadableBackupKey } from './storeBackup.js';
import { tableToXlsx } from './xlsx.js';

it('S7b-b7 only restores and displays the ignored rail buttons flag as a boolean', () => {
  const runs = [mkRun('bad', { launchGuideReason: 'lug' }), mkRun('true', { launchGuideReason: 'lug', launchGuideIgnoredButtons: true }),
    mkRun('false', { launchGuideReason: 'lug', launchGuideIgnoredButtons: false }), mkRun('legacy', { launchGuideReason: 'lug' })];
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{ ...runs[0], launchGuideIgnoredButtons: 'false' }, ...runs.slice(1)]));
  expect(loadRuns().map(run => run.launchGuideIgnoredButtons)).toEqual([undefined, true, false, undefined]);
  expect(launchGuideExplanation('lug', 'false' as unknown as boolean)).toBe('Guidance ends when the last launch lug clears the top.');
});

it('BX26-9 keeps the roll rate heading fixed and records the estimate only on canted rows', () => {
  const uncanted = mkRun('uncanted', { maxRollRateRadS: 0, cantedFins: false });
  const canted = mkRun('canted', { maxRollRateRadS: 2 * Math.PI, cantedFins: true, motorConfig: 'mixed 2+2' });
  const legacy = mkRun('legacy', { maxRollRateRadS: 2 * Math.PI });
  const runs = [canted, uncanted, legacy];
  const options = { partialSweep: 'Stopped' };
  const heading = 'Max roll rate (r/s)';
  const note = 'Roll rate note';
  expect(runsToTable([uncanted, legacy]).headers).not.toContain(note);
  expect(runsToCsv([uncanted, legacy]).split('\n')[0]).not.toContain(note);
  const table = runsToTable(runs, undefined, undefined, null, options);
  expect.soft(table.headers.slice(-3)).toEqual(['Sweep status', note, 'Motor ID scope']);
  expect.soft(table.rows.map(row => row[table.headers.indexOf(heading)])).toEqual([1, 0, 1]);
  expect.soft(table.rows.map(row => row[table.headers.indexOf(note)])).toEqual(['rough estimate for canted fins', '', '']);
  const [header, ...rows] = runsToCsv(runs, undefined, undefined, null, options).split('\n')
    .map(line => line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/));
  expect.soft(header!.slice(-3)).toEqual(['Sweep status', note, 'Motor ID scope']);
  expect.soft(header).toContain(heading);
  expect(rows.slice(0, 3).map(row => row[header!.indexOf(note)])).toEqual(['rough estimate for canted fins', '', '']);
});

it('attaches a late fingerprint by run ID and leaves a deleted run out of history', () => {
  localStorage.clear();
  addRun(mkRun('launch'));
  addRun(mkRun('newer'));
  const fingerprint = 'fp1:' + 'ab'.repeat(32);
  expect(stampRunDesignFingerprint('launch', fingerprint)).toBe(true);
  expect(loadRuns().map(r => [r.id, r.designFingerprint])).toEqual([['newer', undefined], ['launch', fingerprint]]);
  deleteRun('launch');
  expect(stampRunDesignFingerprint('launch', fingerprint)).toBe(false);
  expect(loadRuns().map(r => r.id)).toEqual(['newer']);
});

it('strips a valid reserve only from the stored imported summary', () => {
  const windAngleReserve = {
    exitAngleRad: 0.05, exitMach: 0.1, marginCal: 0.8,
    zeroAngleRad: 0.2, zeroCrosswindMs: 4, zeroStatus: 'crossing',
  } as const;
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
    mkRun('imported', { importedSummary: true, windAngleReserve }),
    mkRun('local', { windAngleReserve }),
  ]));
  const [imported, local] = loadRuns();
  expect(imported?.importedSummary).toBe(true);
  expect(imported).not.toHaveProperty('windAngleReserve');
  expect(local?.windAngleReserve).toEqual(windAngleReserve);
});

it('drops only invalid optional mount metadata from restored runs', () => {
  const delay = testResolution([['a', testMotor()], ['b', testMotor()]], [5, 5]);
  const good = { mountPath: 'mp1:stage[0]/bodytube[0]', group: 1, count: 2, motorId: 'motor' };
  const bad = { mountPath: { invalid: true }, motorId: 44, group: 1.5, count: -1 };
  const badBatch = { mountId: 'a', mountName: 'A', motor: 'C6', role: 'candidate', count: 1, group: 0, mountPath: 44 };
  const goodBatch = { mountId: 'b', mountName: 'B', motor: 'C6', role: 'kept', ...good };
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{
    ...mkRun('nested-metadata'), delayResolution: { ...delay, mounts: [
      { ...delay.mounts[0], ...bad }, { ...delay.mounts[1], ...good },
    ] }, batchMounts: [badBatch, goodBatch],
  }]));
  const [restored] = loadRuns();
  expect(restored!.id).toBe('nested-metadata');
  expect(restored!.delayResolution!.mounts[0]).toEqual(delay.mounts[0]);
  expect(restored!.delayResolution!.mounts[1]).toMatchObject(good);
  expect(restored!.batchMounts![0]).toEqual({ mountId: 'a', mountName: 'A', motor: 'C6', role: 'candidate', count: 1 });
  expect(restored!.batchMounts![1]).toEqual(goodBatch);
});

it('Dec26:S1a-2 drops an oversized stored configuration ID and keeps the run', () => {
  const id = 'x'.repeat(1024);
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
    mkRun('oversized', { flightConfigId: id + 'x' }),
    mkRun('readable', { flightConfigId: id }),
  ]));
  const [oversized, readable] = loadRuns();
  expect(oversized?.id).toBe('oversized');
  expect(oversized).not.toHaveProperty('flightConfigId');
  expect(readable?.flightConfigId).toBe(id);
});

it('Dec21:S1d-10 drops malformed saved paths and fingerprints while retaining motor IDs', () => {
  const delay = testResolution([['a', testMotor()], ['b', testMotor()]], [5, 5]);
  const mountPath = 'mp1:stage[0]/bodytube[0]/innertube[0]';
  const designFingerprint = 'fp1:' + 'ab'.repeat(32);
  const snapshot = mkRun('valid', {
    mountPath, designFingerprint, motorId: 'ex:example',
    delayResolution: { ...delay, mounts: delay.mounts.map(m => ({ ...m, mountPath, count: 1, motorId: 'motor' })) },
    batchMounts: [{ mountId: 'a', mountName: 'A', role: 'candidate', motor: 'C6', count: 1, mountPath }],
  });
  const badPath = 'mp1:stage[0]/bogus[0]/bodytube[0]';
  const raw = { ...snapshot, id: 'corrupt', mountPath: 'nope', designFingerprint: 'garbage',
    delayResolution: { ...delay, mounts: [
      { ...snapshot.delayResolution!.mounts[0]!, mountPath: badPath }, snapshot.delayResolution!.mounts[1]!,
    ] },
    batchMounts: [{ ...snapshot.batchMounts![0]!, mountPath: badPath }] };
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([snapshot, raw]));
  const [valid, corrupt] = loadRuns();
  expect(valid).toMatchObject({ mountPath, designFingerprint, motorId: 'ex:example',
    delayResolution: snapshot.delayResolution, batchMounts: snapshot.batchMounts });
  expect(corrupt).toMatchObject({ id: 'corrupt', motorId: 'ex:example', maxAltitude: snapshot.maxAltitude });
  expect.soft(corrupt).not.toHaveProperty('mountPath');
  expect.soft(corrupt).not.toHaveProperty('designFingerprint');
  expect.soft(corrupt!.delayResolution!.mounts[0]).not.toHaveProperty('mountPath');
  expect(corrupt!.delayResolution!.mounts[1]?.mountPath).toBe(mountPath);
  expect.soft(corrupt!.batchMounts![0]).not.toHaveProperty('mountPath');
  expect(runsToCsv([corrupt!])).not.toMatch(/nope|garbage|bogus/);
  expect.soft(runsToCsv([raw])).not.toMatch(/nope|garbage|bogus/);
  const table = runsToTable([raw]);
  for (const heading of ['Mount path', 'Mount composition', 'Design fingerprint']) {
    expect.soft(table.rows[0]![table.headers.indexOf(heading)], heading).toBe('');
  }
});

it('Dec21:S7f-1 preserves heading names and positions for run-table imports', () => {
  // Import programs look up exact headings, and some require the first fourteen in order.
  const runs = [mkRun('ordinary')];
  for (const headers of [runsToCsv(runs).split('\n')[0]!.split(','), runsToTable(runs).headers]) {
    expect(headers.slice(0, 14)).toEqual([
      'Designation', 'Apogee (ft)', 'Velocity (mph)', 'Manufacturer', 'Diameter (mm)',
      'Type', 'Propellant', 'Case', 'T:W', 'Guide (mph)', 'Accel (Gs)', 'Delay (s)', 'Pad Weight (g)', 'Recovery Weight (g)',
    ]);
    expect(headers.slice(87, 92)).toEqual(['Motor ID', 'Mount path', 'Mount composition', 'Design fingerprint', 'Weather place']);
    expect(headers).not.toContain('Motor ID scope');
  }
});

it('V255-TESTS round-trips branch endings, attained height and the canted-fin flag', () => {
  const branch = { name: 'Booster', apogee: 30, deployments: [], tumbles: false, landingRate: null, safeLandingRate: null };
  const active = mkRun('recorded', { cantedFins: true, branches: [
    { ...branch, flightEnd: 'airborne', highestAltitude: 50 },
    { ...branch, flightEnd: 'ground-separation', highestAltitude: 0 },
  ] });
  const old = mkRun('old');
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([old,
    { ...old, id: 'damaged', cantedFins: 'false', branches: [{ ...branch, flightEnd: 'landed', highestAltitude: '50' }] },
  ]));
  addRun(active);
  const [restored, legacy, damaged] = loadRuns();
  expect(restored).toMatchObject({ cantedFins: true, branches: active.branches });
  expect(legacy).not.toHaveProperty('cantedFins');
  expect(damaged).not.toHaveProperty('cantedFins');
  expect(damaged?.branches).toEqual([branch]);
  expect(damaged?.id).toBe('damaged');
});

it('Dec21:BX-1 drops damaged position keys and does not mark another design Current', () => {
  const positionKeys = { designKey: 'current-position', motorSetKey: 'motor-position', motorDataKey: 'curve-position' };
  const motor = testMotor(false, 5);
  const assigned: [string, ReturnType<typeof testMotor>][] = [['current-mount', motor]];
  const previous: typeof assigned = [['previous-mount', motor]];
  const delayResolution = testResolution(previous, [5]);
  const current = { designKey: 'current-session', motorSetKey: motorSetKeyOf(assigned, 0), motorDataKey: 'curve-session',
    conditionsKey: 'pad', positionKeys, delayMounts: delayMountsOf(assigned), aeroMode: 'classic', effectiveKbf: false,
    autoSupersonic: false, hasNozzle: false } satisfies DesignMatchKey;
  const other = mkRun('other-design', { designKey: 'other-session', motorSetKey: motorSetKeyOf(previous, 0),
    conditionsKey: current.conditionsKey, aeroModel: 'classic', rogersKbf: false, delayResolution,
    positionKeys: { ...positionKeys, designKey: '' } });
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([other]));
  expect.soft(runStatus(other, current).label).toBe('Unknown');
  const [restored] = loadRuns();
  expect.soft(restored).not.toHaveProperty('positionKeys');
  expect(runStatus(restored!, current).label).toBe('Unknown');
});

it('Dec21:S7a-b1 exports the late reported Launch mount in both workbook delay cells', () => {
  const saved = mkRun('late-primary', { delayMountId: 'late', batchMounts: [
    { mountId: 'late', mountName: 'Delayed tube', motor: 'Test A', count: 1, role: 'candidate', ignition: 'after-landing' },
    { mountId: 'live', mountName: 'Launch tube', motor: 'Test B', count: 1, role: 'kept' },
  ], delayResolution: testResolution([['late', testMotor(false, 5)], ['live', testMotor(false, 4)]], [5, 4]) });
  const workbook = runsToTable([saved]);
  expect.soft(workbook.rows[0]?.[workbook.headers.indexOf('Delay (s)')]).toBe('Ignited after landing');
  expect(workbook.rows[0]?.[workbook.headers.indexOf('Delay by mount (s)')])
    .toBe('Delayed tube: ignited after landing; Launch tube: 4');
});

it('keeps the successful history write status when the optional fingerprint exceeds quota', () => {
  localStorage.clear();
  addRun(mkRun('launch'));
  const original = localStorage.getItem('online-openrocket.sim-runs.v1');
  expect(persistFailed()).toBe(false);
  jamWrites();
  try {
    expect(stampRunDesignFingerprint('launch', 'fp1:' + 'ab'.repeat(32))).toBe(false);
    expect(persistFailed()).toBe(false);
    expect(localStorage.getItem('online-openrocket.sim-runs.v1')).toBe(original);
  } finally { vi.unstubAllGlobals(); }
});

it('retains purchase names on new exported rows and the original name on old rows', () => {
  localStorage.clear();
  addRuns([mkRun('legacy', { motor: 'F25W', motorDesignation: 'F25W', delayS: 6 }),
    mkRun('new', { motor: 'F25W', motorDesignation: 'F25W', motorDisplayName: 'F25-6W', delayS: 6 }),
    mkRun('unlisted', { motor: 'F25W', motorDesignation: 'F25W', motorDisplayName: 'F25W', delayS: 7 })]);
  const loaded = loadRuns();
  const table = runsToTable(loaded);
  const designation = table.headers.indexOf('Designation');
  const delay = table.headers.indexOf('Delay (s)');
  expect(table.rows.map(cells => [cells[designation], cells[delay]])).toEqual(loaded.map(r => r.id === 'new'
    ? ['F25-6W', 6] : ['F25W', r.id === 'unlisted' ? 7 : 6]));
  expect(loadRuns().find(r => r.id === 'legacy')).not.toHaveProperty('motorDisplayName');
  const csv = runsToCsv(loaded);
  expect(csv.match(/F25-6W/g)).toHaveLength(1);
  expect(csv.match(/F25W/g)).toHaveLength(2);
});

it.each(['  ', { toString: null }])('falls back to the existing motor name for unreadable purchase name %j', bad => {
  clearRuns();
  addRun(mkRun('bad-name', { motorDisplayName: bad as string, motorDisplayManufacturer: bad as string }));
  const [restored] = loadRuns();
  expect(restored).not.toHaveProperty('motorDisplayName');
  expect(restored).not.toHaveProperty('motorDisplayManufacturer');
  expect(runsToCsv([restored!])).toContain('C6');
});

it('BL-4 restores only bounded, cleaned display makers for saved EX motors', () => {
  addRuns([
    mkRun('clean', { manufacturer: 'EX', motorDisplayManufacturer: ' \u0000Hyper\u202eTEK (EX) \t' }),
    mkRun('controls', { manufacturer: 'EX', motorDisplayManufacturer: '\u0000' }),
    mkRun('oversize', { manufacturer: 'EX', motorDisplayManufacturer: 'A'.repeat(1025) }),
    mkRun('expanded', { manufacturer: 'EX', motorDisplayManufacturer: '\u200b'.repeat(200) }),
    mkRun('spoof', { manufacturer: 'AeroTech', motorDisplayManufacturer: 'Spoofed' }),
  ]);
  expect(loadRuns().map(run => [run.id, run.motorDisplayManufacturer])).toEqual([
    ['clean', 'Hyper[U+202E]TEK (EX)'], ['controls', undefined], ['oversize', undefined],
    ['expanded', undefined], ['spoof', undefined],
  ]);
});

it('BL-4 validates each saved mount maker against its own motor evidence', () => {
  const catalogue = testMotor(false, 5);
  const experimental = { ...catalogue, meta: { ...catalogue.meta, motorId: 'ex:test' } };
  addRun(mkRun('mount-makers', {
    batchMounts: [
      { mountId: 'a', mountName: 'A', role: 'candidate', count: 1, motor: 'G100', motorDisplayManufacturer: ' HyperTEK (EX) ' },
      { mountId: 'b', mountName: 'B', role: 'kept', count: 1, motor: 'C6', motorDisplayManufacturer: 'Spoofed' },
      { mountId: 'c', mountName: 'C', role: 'kept', count: 1, motor: 'G100', motorDisplayManufacturer: 'A'.repeat(1025) },
    ],
    delayResolution: testResolution([['a', experimental], ['b', catalogue], ['c', experimental]], [5, 5, 5]),
  }));
  expect(loadRuns()[0]!.batchMounts?.map(mount => [mount.motor, mount.motorDisplayManufacturer])).toEqual([
    ['G100', 'HyperTEK (EX)'], ['C6', undefined], ['G100', undefined],
  ]);
});

it('J6 leaves the export date empty for an uncoercible stored timestamp', () => {
  const run = { ...mkRun('bad-date'), when: { toString: 0 } } as unknown as SimRun;
  const table = runsToTable([run]);
  expect(table.rows[0]![table.headers.indexOf('Date')]).toBe('');
  expect(() => runsToCsv([run])).not.toThrow();
});

/**
 * Store tests exercise the persistence round-trip, not simulation output —
 * the store never inspects most SimRun fields, so a cast partial is enough.
 */
const mkRun = (id: string, over: Partial<SimRun> = {}): SimRun =>
  ({
    id,
    when: 1755000000000,
    rocket: 'Alpha III',
    motor: 'C6',
    manufacturer: 'Estes',
    delayS: 5,
    maxAltitude: 300,
    ...over,
  }) as SimRun;

it('drops invalid stored floors and exports the measured margin state ahead of the legacy flag', () => {
  const runs = [
    ...[0, -0.5, 1.2, '0.67', null].map((floor, i) => mkRun(`bad-${i}`, {
      launchStaticMarginCal: 0.85, stabilityFloorCal: floor as number, staticMarginOk: true, staticMarginState: 'short-ok',
      comments: 'First note. | Static margin 0.85 cal — under 1 caliber and meets the 0.67 cal floor. | Last note.',
      commentLevels: ['info', 'caution', 'warning'],
    })),
    mkRun('over', { launchStaticMarginCal: 3.1, staticMarginOk: true }),
    mkRun('ok', { launchStaticMarginCal: 1.5, staticMarginOk: false, stabilityFloorCal: 1 }),
    mkRun('unknown', { launchStaticMarginCal: null, staticMarginOk: true }),
    mkRun('imported', { importedSummary: true, launchStaticMarginCal: 0.85, stabilityFloorCal: 0.67, staticMarginOk: true,
      comments: 'Static margin 0.85 cal — under-stable. | Imported flight summary.', commentLevels: ['warning', 'info'] }),
    mkRun('stopped', { launchStaticMarginCal: 0.85, stabilityFloorCal: 0.67, staticMarginOk: true,
      simWarnings: [{ key: 'INCOMPLETE_FLIGHT', message: 'Flight stopped.' }] }),
  ];
  clearRuns();
  addRuns(runs);
  const saved = loadRuns();
  const take = (id: string) => saved.find(run => run.id === id)!;
  for (let i = 0; i < 5; i++) {
    expect(take(`bad-${i}`)).not.toHaveProperty('stabilityFloorCal');
    expect(take(`bad-${i}`)).toMatchObject({ staticMarginState: 'under', staticMarginOk: false });
    expect(commentsOf(take(`bad-${i}`))).toEqual([
      { text: 'First note.', level: 'info' },
      { text: 'Static margin 0.85 cal — under-stable.', level: 'warning' },
      { text: 'Last note.', level: 'warning' },
    ]);
  }
  expect(take('ok').stabilityFloorCal).toBe(1);
  expect(take('ok').staticMarginOk).toBe(true);
  expect(take('over').staticMarginOk).toBe(false);
  expect(take('unknown').staticMarginOk).toBe(true);
  expect(take('imported')).toMatchObject({ staticMarginOk: null, comments: 'Imported flight summary.', commentLevels: ['info'] });
  expect(take('stopped').stabilityFloorCal).toBe(0.67);
  const inOrder = runs.map(run => take(run.id));
  const table = runsToTable(inOrder);
  const column = table.headers.indexOf('Static margin OK');
  expect(table.rows.map(row => row[column])).toEqual(['NO', 'NO', 'NO', 'NO', 'NO', 'NO', 'yes', 'yes', '', 'caution']);
  expect(runsToTable([runs[8]!]).rows[0]![column]).toBe('');
  expect(table.rows[8]![table.headers.indexOf('Static margin at launch guide exit (cal)')]).toBe('');
  expect(runsToCsv([runs[0]!])).not.toContain('meets the 0.67 cal floor');
});

it.each(['SIM_ABORT', 'INCOMPLETE_FLIGHT'])('A25:6-2 exports measured failures after %s', key => {
  for (const passing of [false, true]) {
    const saved = mkRun('stopped', { safeLiftoffSpeed: passing, safeThrustToWeight: passing,
      safeLandingRate: passing, staticMarginOk: passing, deployments: [],
      velocityAtDeployment: passing ? 5 : 30,
      branches: [{ name: 'Booster', apogee: 100, tumbles: false, deployments: [], landingRate: 10, safeLandingRate: passing }],
      simWarnings: [{ key, message: 'Flight stopped.' }] });
    const table = runsToTable([saved]);
    for (const label of ['Lift-off speed OK', 'Thrust:weight OK', 'Landing rate OK', 'Static margin OK', 'Safe deployment', 'First booster landing OK']) {
      expect(table.rows[0]![table.headers.indexOf(label)], label).toBe(passing ? '' : 'NO');
    }
  }
  const table = runsToTable([mkRun('caution', { deployments: [], velocityAtDeployment: 25,
    simWarnings: [{ key, message: 'Flight stopped.' }] })]);
  expect(table.rows[0]![table.headers.indexOf('Safe deployment')]).toBe('caution');
});

it.each(['INCOMPLETE_FLIGHT', 'SIM_ABORT'].flatMap(key => [undefined, 1, 'true'].map(value => [key, value] as const)))(
  'A25:6-2 leaves unrecorded or malformed stopped export checks empty after %s (%s)', (key, value) => {
    const saved = mkRun('stored', { safeLiftoffSpeed: value, safeThrustToWeight: value,
      simWarnings: [{ key, message: 'Flight stopped.' }] } as unknown as Partial<SimRun>);
    // Both CSV and XLSX consume this table.
    const table = runsToTable([saved]);
    for (const label of ['Lift-off speed OK', 'Thrust:weight OK']) {
      expect(table.rows[0]![table.headers.indexOf(label)]).toBe('');
    }
  });

it('J10 preserves and exports guide-exit fallback provenance without changing numbers', () => {
  const run = mkRun('fallback', { launchCG: 0.26, launchCP: 0.29, launchStaticMarginCal: 1.3,
    launchGuideDesignValues: ['cg', 'cp', 'stability'] });
  addRun(run);
  const [saved] = loadRuns();
  expect(saved?.launchGuideDesignValues).toEqual(['cg', 'cp', 'stability']);
  const table = runsToTable([saved!]);
  const col = table.headers.indexOf('Guide-exit value sources');
  expect(col).toBeGreaterThan(-1);
  expect(table.rows[0]![col]).toContain('CG: design estimate; no guide-exit sample');
  expect(table.rows[0]![col]).toContain('CP: design estimate; no guide-exit sample');
  expect(table.rows[0]![col]).toContain('Static margin: design estimate; no guide-exit sample');
  expect(runsToCsv([saved!])).toContain('Guide-exit value sources');
});

it.each([{}, ['not-a-source'], 'cg'])('J10 drops malformed guide-exit provenance: %j', bad => {
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
    mkRun('bad-source', { launchCG: 0.26, launchGuideDesignValues: bad } as unknown as Partial<SimRun>),
  ]));
  const [saved] = loadRuns();
  expect(saved).not.toHaveProperty('launchGuideDesignValues');
  expect(runsToCsv([saved!])).toContain('CG: source not recorded');
});

it('S7a-6 retains only a valid guide-exit separation flag in history and exports', () => {
  const sample: Partial<SimRun> = { launchCG: 0.26, launchGuideDesignValues: [] };
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
    mkRun('recorded', { ...sample, guideExitSampleAfterSeparation: true }),
    { ...mkRun('invalid', sample), guideExitSampleAfterSeparation: 'true' },
    mkRun('old', sample),
  ]));
  const saved = loadRuns();
  expect(saved.map(run => run.guideExitSampleAfterSeparation)).toEqual([true, undefined, undefined]);
  const { headers, rows } = runsToTable(saved);
  const sources = headers.indexOf('Guide-exit value sources');
  expect(rows.map(row => row[sources])).toEqual([
    expect.stringContaining('CG: first CP sample after stage separation'),
    expect.stringContaining('CG: flight sample'),
    expect.stringContaining('CG: flight sample'),
  ]);
  expect(runsToCsv(saved)).toContain('CG: first CP sample after stage separation');
});

it.each([7, true, {}, { toString: 0 }] as unknown[])('cleans unreadable report children and motor designation: %j', bad => {
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{ ...mkRun('bad'),
    motorDesignation: bad, recommendedDelayS: bad, weathercockRisk: bad, hybridBand: [bad, 1],
  }]));
  const [run] = loadRuns();
  expect(run?.id).toBe('bad');
  expect(run).not.toHaveProperty('motorDesignation');
  expect.soft(run?.recommendedDelayS).toBe(typeof bad === 'number' ? bad : null);
  expect.soft(run?.weathercockRisk).toBeNull();
  expect(run).not.toHaveProperty('hybridBand');
});

it('S7a-b9 drops damaged Hybrid bands and retains a valid band and a missing band', () => {
  const bands = [[1.2, 0.1], [-0.1, 1.2], [0.8, 1.2], undefined];
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify(bands.map((hybridBand, i) => ({
    ...mkRun(String(i)), aeroModel: 'hybrid', hybridBand,
  }))));
  expect(loadRuns().map(r => r.hybridBand)).toEqual([undefined, undefined, [0.8, 1.2], undefined]);
});

it('S1d-g5 preserves unknown deployment basis when a saved tag is unreadable', () => {
  const record = { ...mkRun('base'), importedSummary: true, velocityAtDeployment: 31, lastDeploymentGroundSpeed: 29 };
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
    { ...record, id: 'damaged', storedDeploymentBasis: { unreadable: true } },
    { ...record, id: 'absent' },
    { ...record, id: 'last', storedDeploymentBasis: 'last-ground-speed' },
  ]));
  const runs = loadRuns();
  expect(runs.map(r => r.storedDeploymentBasis)).toEqual(['unknown', undefined, 'last-ground-speed']);
  expect(summaryOf(runs[0]!)).toHaveProperty('storedDeploymentSpeed', 31);
  expect(summaryOf(runs[0]!)).not.toHaveProperty('firstOpeningAirspeed');
  const { headers, rows } = runsToTable(runs);
  expect(rows.map(row => row[headers.indexOf('Deployment velocity source')])).toEqual([
    'Imported summary (basis and device unknown)', 'Imported summary (first-opening airspeed)',
    'Imported summary (ground speed at last deployment)',
  ]);
});
it.each(['windAvg', 'motorCount'])('removes coercible history sibling %s but keeps the row', field => {
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{ ...mkRun('bad'),
    [field]: { toString: 0, valueOf: 0 } }]));
  const [saved] = loadRuns();
  expect(saved?.id).toBe('bad');
  expect(saved?.[field as 'windAvg' | 'motorCount']).toBeNull();
});
it('exports an unreadable motor count as blank while preserving legacy absence', () => {
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([mkRun('bad', { motorCount: true } as never), mkRun('legacy')]));
  const table = runsToTable(loadRuns());
  const column = table.headers.indexOf('Motor count');
  expect(table.rows[0]![column]).toBe('');
  expect(table.rows[1]![column]).toBe(1);
});

it('removes corrupt display scalars and winds without losing a history row', () => {
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{ ...mkRun('bad'),
    rocket: {}, motor: true, motorConfig: 5, manufacturer: 1, maxMach: '2.2',
    maxRollRateRadS: '0x10', rodExitAoa: true, deployments: [{ device: {} }],
    branches: [{ name: {}, stageId: { toString: 0 }, motorLabel: {}, deployments: [{ device: [] }] }],
    windLevels: [{ altitude: { toString: 0, valueOf: 0 }, speed: 2, direction: 0 }],
  }]));
  const [run] = loadRuns();
  expect(run?.id).toBe('bad');
  expect(run).toMatchObject({ rocket: '', motor: '', manufacturer: '', maxMach: null, rodExitAoa: null, maxRollRateRadS: null });
  expect(run).not.toHaveProperty('motorConfig');
  expect(run).not.toHaveProperty('windLevels');
  expect(run?.deployments?.[0]?.device).toBe('');
  expect(run?.branches?.[0]?.name).toBe('');
  expect(run?.branches?.[0]?.stageId).toBeUndefined();
  expect(run?.branches?.[0]?.deployments[0]?.device).toBe('');
  expect(() => runsToCsv(loadRuns())).not.toThrow();
});

it.each(['5', true, '', {}, null])('never exports a corrupt delay as plugged: %j', delayS => {
  const table = runsToTable([{ ...mkRun('bad'), delayS } as SimRun]);
  expect(table.rows[0]![table.headers.indexOf('Delay (s)')]).toBe('');
});

it.each([
  [INITIAL_UNITS, 'opens 35 m/s (115 ft/s) descent 7 m/s (23 ft/s) (!)'],
  [IMPERIAL_UNITS, 'opens 115 ft/s (35 m/s) descent 23 ft/s (7 m/s) (!)'],
] as const)('R12 pairs flagged deployment speeds in table and CSV (%j)', (units, expected) => {
  const run = mkRun('deploy', { deployments: [{ device: 'Main', time: 6, altitude: 100,
    velocityAtDeployment: 35, groundSpeedAtDeployment: 35, descentRate: 7, groundSpeed: 7,
    isLanding: true, openingOk: false, descentOk: false, cd: 0.8, cdNominal: 0.8,
    diameter: 0.3, spillHoleDiameter: 0 }] });
  const { headers, rows } = runsToTable([run], units);
  expect(rows[0]![headers.indexOf('Deployments')]).toContain(expected);
  expect(runsToCsv([run], units)).toContain(expected);
});

it.each([{}, { toString: null }, [], null, 42].map(value => [value]))('blanks corrupt saved deployment/branch labels without losing the run or its openings: %j', bad => {
  const deployment = { device: 'Main', time: 1, altitude: 20, velocityAtDeployment: 1, descentRate: 2, isLanding: true };
  // The unlabelled opening is the flagged one: losing it would grade the run safe.
  const hard = { ...deployment, velocityAtDeployment: SAFETY.warnDeploymentVelocity * 2 };
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{ ...mkRun('labels'),
    deployments: [{ ...hard, device: bad }, deployment],
    branches: [{ name: bad, deployments: [deployment] }, { name: 'Booster', motorLabel: bad, deployments: [{ device: bad }, deployment] }],
  }]));
  const runs = loadRuns();
  expect(runs).toHaveLength(1);
  expect(runs[0]!.deployments).toEqual([{ ...hard, device: '' }, deployment]);
  expect(runs[0]!.branches).toEqual([{ name: '', deployments: [deployment] },
    { name: 'Booster', deployments: [{ device: '' }, deployment] }]);
  expect(deploymentVerdict(runs[0]!)).toBe(false);
  expect(() => runsToCsv(runs)).not.toThrow();
  expect(() => runsToTable(runs)).not.toThrow();
});

it.each([[[{}]], [[{ altitude: { toString: null }, speed: 1, direction: 0 }]],
  [[{ altitude: 100, speed: -1, direction: 0 }]]])('discards invalid historical wind levels: %j', windLevels => {
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{ ...mkRun('bad'), windLevels }]));
  expect(loadRuns()[0]).not.toHaveProperty('windLevels');
});

it.each([null, 42, [], {}].map(entry => [entry]))('discards the whole wind profile containing %j and its source', entry => {
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{ ...mkRun('bad'),
    windLevels: [{ altitude: 0, speed: 5, direction: 0 }, entry], windProfileSource: { kind: 'ork' } }]));
  const [run] = loadRuns();
  expect(run?.id).toBe('bad');
  expect(run).not.toHaveProperty('windLevels');
  expect(run).not.toHaveProperty('windProfileSource');
});

it.each([undefined, [], [{}]].map(levels => [levels]))('removes an orphan wind source when levels are %j', windLevels => {
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{ ...mkRun('orphan'),
    windLevels, windProfileSource: { kind: 'open-meteo', place: 'Field', validUnix: 1, surfaceFromDeg: 0, method: 'search' } }]));
  expect(loadRuns()[0]).not.toHaveProperty('windProfileSource');
});

it.each([null, {}, { kind: 'open-meteo', method: 'search', place: { toString: null }, validUnix: null, surfaceFromDeg: null }])(
  'discards invalid wind source %j while preserving valid levels', windProfileSource => {
    const windLevels = [{ altitude: 0, speed: 5, direction: 0 }];
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{ ...mkRun('source'), windLevels, windProfileSource }]));
    const [run] = loadRuns();
    expect(run?.windLevels).toEqual(windLevels);
    expect(run).not.toHaveProperty('windProfileSource');
  });

it('retains a valid stored wind profile and its source', () => {
  const windLevels = [{ altitude: 0, speed: 5, direction: 0 }];
  const windProfileSource = { kind: 'open-meteo', place: 'Field', validUnix: 1, surfaceFromDeg: 0, method: 'search' };
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{ ...mkRun('source'), windLevels, windProfileSource }]));
  const run = loadRuns()[0]!;
  expect(run).toMatchObject({ windLevels, windProfileSource });
  const include = { includeWeatherPlace: true };
  const context = runExportContext(DEFAULT_CONDITIONS);
  const blankPlace = runExportContext({ ...DEFAULT_CONDITIONS, windLevels, windProfileSource: { ...windProfileSource, place: '', kind: 'open-meteo', method: 'search' } });
  for (const candidate of [run, { ...run, exportContext: context }, { ...run, exportContext: blankPlace }]) {
    const [header, shared] = runsToCsv([candidate], undefined, undefined, null, include).split('\n');
    const hidden = runsToCsv([candidate]).split('\n')[1]!;
    const weatherColumn = header!.split(',').indexOf('Weather place');
    const csvFields = /,(?=(?:[^"]*"[^"]*")*[^"]*$)/;
    expect(shared!.split(csvFields)[weatherColumn]).toBe('Field');
    expect(hidden.split(csvFields)[weatherColumn]).toBe('');
    expect(hidden).not.toContain('Field');
  }
});

it('leaves Time to apogee empty for a flight that stopped on its way up', () => {
  const cell = (run: SimRun) => {
    const { headers, rows } = runsToTable([run]);
    return rows[0]![headers.indexOf('Time to apogee (s)')];
  };
  const whole = { ...mkRun('whole'), timeToApogee: 7.5, totalFlightTime: 60, mainFlightEvents: { apogee: true, landing: true } };
  expect(cell(whole)).toBe(7.5);
  // Stopped after apogee: the time stands. Stopped before it: the stored time is that of the last sample.
  expect(cell({ ...whole, mainFlightEvents: { apogee: true, landing: false } })).toBe(7.5);
  expect(cell({ ...whole, mainFlightEvents: { apogee: false, landing: false } })).toBe('');
});

it.each([[{ apogee: true, landing: false }, true], [{}, false], ['bad', false], [{ apogee: 1, landing: true }, false], [null, false]] as [unknown, boolean][])(
  'keeps the main flight’s events only when both can be read (%j)', (events, kept) => {
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{ ...mkRun('events'), mainFlightEvents: events }]));
    const restored = loadRuns()[0]!;
    if (kept) expect(restored.mainFlightEvents).toEqual(events);
    else expect(restored).not.toHaveProperty('mainFlightEvents');
  });

it('keeps recorded flight comparisons and drops malformed fields at the history boundary', () => {
  const curve = { mount: 'Mount', motor: 'C6', impulseNs: 10, catalogueImpulseNs: 10, catalogueRatio: 1, source: 'Bundle' };
  const noCatalogue = { ...curve, impulseNs: 0, catalogueImpulseNs: null, catalogueRatio: null, missingPublishedExit: true };
  const malformed = [null, ...[
    { impulseNs: -5 }, { catalogueImpulseNs: -1 }, { catalogueImpulseNs: 0 }, { catalogueRatio: -1 }, { catalogueRatio: 0 },
    { catalogueImpulseNs: null }, { catalogueRatio: null }, { missingPublishedExit: false }, { missingPublishedExit: 'yes' },
  ].map(fields => ({ ...curve, ...fields }))];
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
    { ...mkRun('comparison'), barometricApogeeM: 0, flownCurves: [...malformed, curve, noCatalogue], unweighed: 'pad' },
    { ...mkRun('bad'), barometricApogeeM: '42', flownCurves: {}, unweighed: true },
  ]));
  const [good, bad] = loadRuns();
  expect(good).toMatchObject({ barometricApogeeM: 0, flownCurves: [curve, noCatalogue], unweighed: 'pad' });
  for (const field of ['barometricApogeeM', 'flownCurves', 'unweighed']) expect(bad).not.toHaveProperty(field);
  const table = runsToTable(loadRuns());
  expect(table.rows.every(row => row.length === table.headers.length)).toBe(true);
  expect(table.headers.at(-9)).toBe('A barometric altimeter would read (m)');
  expect(table.rows.map(row => row[table.headers.indexOf('A barometric altimeter would read (m)')])).toEqual([0, '']);
});

it('writes the recorded launch and combination metadata in CSV and XLSX, leaving old cells blank', () => {
  const mountPath = 'mp1:stage[0]/bodytube[0]/innertube';
  const groupDelays: SimRun['groupDelays'] = [
    { group: 1, mounts: [{ mountPath: `${mountPath}[0]`, delayS: 0 }, { mountPath: `${mountPath}[1]`, delayS: 4.5 }] },
    { group: 2, mounts: [{ mountPath: `${mountPath}[0]`, delayS: 'plugged' },
      { mountPath: `${mountPath}[2]`, delayS: null, ignited: false }] },
  ];
  const launch = { ...DEFAULT_CONDITIONS, launchRodLengthM: 1.75, windAverage: 4, windStdDev: 0.5 };
  const appVersion = '0.123';
  const single = mkRun('launch', { appVersion, exportContext: runExportContext(launch) });
  const rawGroups = groupDelays.map(group => ({ ...group, extraGroup: true,
    mounts: group.mounts.map(mount => ({ ...mount, extraMount: true })) }));
  const combo = mkRun('combo', { appVersion, batch: true, motorConfig: 'mixed 2+2', groupDelays: rawGroups,
    exportContext: runExportContext({ ...launch,
      windLevels: [{ altitude: 125, speed: 8, direction: -Math.PI / 2, standardDeviation: 1.25 },
        { altitude: -25, speed: 4, direction: 0 }],
  }) });
  const archived = mkRun('old', { exportContext: runExportContext(launch) });
  const malformed = mkRun('bad-context', { exportContext: { ...runExportContext(launch),
    launch: { ...launch, launchRodLengthM: '1' as unknown as number },
  } });
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([single, combo, archived, mkRun('legacy'), malformed]));
  const rows = loadRuns();
  expect(rows[1]?.groupDelays).toEqual(groupDelays);
  expect(rows[4]).not.toHaveProperty('exportContext');
  const table = runsToTable(rows, IMPERIAL_UNITS);
  const singleWind = 'wind 4.00 m/s, gust σ 0.50 m/s';
  const profile = 'layers: -25.0 m: 4.00 m/s @ 0.0 deg, gust σ 0.00 m/s; 125.0 m: 8.00 m/s @ -90.0 deg, gust σ 1.25 m/s';
  expect(table.headers.slice(-9, -5)).toEqual(['Launch guide length (m)', 'Wind profile', 'App version', 'Group delays (s)']);
  expect(table.rows.map(row => row.slice(-9, -5))).toEqual([
    [1.75, singleWind, appVersion, ''], [1.75, profile, appVersion, JSON.stringify(groupDelays)],
    [1.75, singleWind, '', ''], ['', '', '', ''], ['', '', '', ''],
  ]);
  const [header, singleCsv, comboCsv, oldCsv, legacyCsv] = runsToCsv(rows, IMPERIAL_UNITS).split('\n');
  expect(header!.split(',')).toEqual(table.headers);
  expect(singleCsv?.endsWith(`,1.75,"${singleWind}",${appVersion},,,,,,`)).toBe(true);
  expect(comboCsv?.endsWith(`,1.75,"${profile}",${appVersion},"${JSON.stringify(groupDelays).replaceAll('"', '""')}",,,,,"Diameter, Motor ID and Mount path: first of 2 motor groups"`)).toBe(true);
  const rawTable = runsToTable([combo]);
  const sheet = strFromU8(unzipSync(tableToXlsx(rawTable.headers, rawTable.rows))['xl/worksheets/sheet1.xml']!);
  const workbook = new DOMParser().parseFromString(sheet, 'application/xml');
  const windRef = Array.from(workbook.querySelectorAll('row[r="1"] c')).find(cell => cell.textContent === 'Wind profile')!
    .getAttribute('r')!.replace(/1$/, '2');
  const xlsxWind = workbook.querySelector(`c[r="${windRef}"]`)?.textContent;
  const rawCsv = runsToCsv([combo]);
  const csvWind = rawCsv.match(/,1\.75,"((?:[^"]|"")*)",0\.123,"\[/)?.[1]?.replaceAll('""', '"');
  expect(xlsxWind).toBe(profile);
  expect(csvWind).toBe(xlsxWind);
  expect(rawTable.rows[0]?.at(-6)).toBe(JSON.stringify(groupDelays));
  expect(rawCsv).not.toMatch(/extraGroup|extraMount/);
  expect(combo.exportContext?.launch.windLevels?.[0]?.altitude).toBe(125);
  expect(oldCsv?.endsWith(`,1.75,"${singleWind}",,,,,,,`)).toBe(true);
  expect(legacyCsv?.endsWith(','.repeat(9))).toBe(true);
});

it('removes malformed version and group fields without discarding the saved runs', () => {
  const mountPath = 'mp1:stage[0]/bodytube[0]/innertube[0]';
  const first = { group: 1, mounts: [{ mountPath, delayS: 0 }] };
  const second = { group: 2, mounts: [{ mountPath, delayS: 5 }] };
  const badGroups = [null, [], [first], [first, null], [first, { ...second, group: 1 }], [first, { ...second, mounts: [] }],
    [first, second, { ...second, group: 3 }, { ...second, group: 4 }],
    [first, { ...second, mounts: Array.from({ length: 65 }, (_, i) => ({ mountPath: `${mountPath}/innertube[${i}]`, delayS: 5 })) }],
    [first, { ...second, mounts: [second.mounts[0], { mountPath, delayS: 6 }] }],
    ...[{ mountPath: '' }, { mountPath: 4 }, { mountPath: mountPath.replace('mp1:', 'mp2:') }, { mountPath: 'mp1:stage[0]' },
      { mountPath: 'mp1:stage[0]/bogus[0]/bodytube[0]' },
      { delayS: -1 }, { delayS: '5' }, { delayS: null }, { delayS: null, ignited: true }, { ignited: false }, { ignited: 'yes' }].map(fields =>
      [first, { ...second, mounts: [{ ...second.mounts[0], ...fields }] }]), [first, { ...second, mounts: [null] }]];
  const batches = badGroups.map((groupDelays, i) => ({ ...mkRun(`bad-${i}`, { batch: true, motorConfig: 'mixed 2+2' }), groupDelays,
    appVersion: [null, 123, '', 'bad'][i % 4] }));
  const singles = [{ ...mkRun('not-batch', { motorConfig: 'mixed 2+2' }), groupDelays: [first, second] },
    { ...mkRun('batch-single', { batch: true, motorConfig: 'single' }), groupDelays: [first, second] }];
  const invalid = [...batches, ...singles] as SimRun[];
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify(invalid));
  const table = runsToTable(invalid);
  const metadataColumns = ['App version', 'Group delays (s)'].map(label => table.headers.indexOf(label));
  expect(table.rows.map(row => metadataColumns.map(column => row[column]))).toEqual(invalid.map(() => ['', '']));
  const restored = loadRuns();
  expect(restored).toHaveLength(invalid.length);
  for (const run of restored) {
    expect(run).not.toHaveProperty('appVersion');
    expect(run).not.toHaveProperty('groupDelays');
  }
});

it.each(['launchRodLengthM', 'windAverage', 'windStdDev'] as const)('drops negative recorded %s at reload and export', key => {
  const invalid = mkRun('invalid', { exportContext: runExportContext({ ...DEFAULT_CONDITIONS, [key]: -1 }) });
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([invalid]));
  const restored = loadRuns();
  expect(restored).toHaveLength(1);
  expect(restored[0]).not.toHaveProperty('exportContext');
  expect(runsToTable([invalid, ...restored]).rows.map(row => row.slice(-8, -4))).toEqual([['', '', '', ''], ['', '', '', '']]);
});

it.each([2, null, undefined])('Dec21:S7f-8 restores the launch record of a run with time step %s', timeStepS => {
  const exportContext = { ...runExportContext({ ...DEFAULT_CONDITIONS, timeStepS }), appVersion: '0.227' };
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([mkRun('historical', { exportContext })]));
  expect(loadRuns()[0]?.exportContext).toEqual(exportContext);
});

it.each([undefined, 5])('Dec21:S1d-1 and Dec21:S1d-b2 export a restored stop with message %s', message => {
  const run = mkRun('stopped', { launchCG: 0.3, safeLiftoffSpeed: true });
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
    { ...run, simWarnings: [{ key: 'SIM_ABORT', message }] },
  ]));
  const restored = loadRuns();
  expect(runStoppedEarly(restored[0]!)).toBe(true);
  const csv = runsToCsv(restored);
  const table = runsToTable(restored);
  expect(csv).toContain('CG: source not recorded');
  expect(table.rows[0]?.[table.headers.indexOf('Lift-off speed OK')]).toBe('');
  if (message !== undefined) expect(csv).toContain('StoredWarningsUnavailable');
});

it.each(['', '0x10', true, null])('S1d-4 blanks nonnumeric lead and detail values: %j', value => {
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{ ...mkRun('bad'),
    maxVelocity: value, rodExitVelocity: value, maxAcceleration: value,
    thrustToWeightAtRod: value, launchMass: value, burnoutMass: value,
    maxRollRateRadS: value, rodExitAoa: value, loads: { maxQAlpha: { aoa: value, value } } }]));
  const runs = loadRuns();
  const table = runsToTable(runs);
  for (const header of ['Velocity (mph)', 'Guide (mph)', 'Accel (Gs)', 'T:W', 'Pad Weight (g)',
    'Recovery Weight (g)', 'Max velocity (m/s)', 'Max acceleration (m/s2)', 'Max roll rate (r/s)',
    'Angle of attack at launch guide exit (deg)', 'Angle of attack at max q·α (deg)',
    'Max q·α (Pa·rad)', 'Max q·α (Pa·deg)']) {
    expect(table.headers).toContain(header);
    expect(table.rows[0]![table.headers.indexOf(header)], header).toBe('');
  }
  expect(runsToCsv(runs).split('\n')[1]).not.toContain('35.8');
});

it('S7a-2 keeps corrupt provenance and comments from killing history and exports', () => {
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
    { ...mkRun('bad'), motorSetKey: 123, designKey: {}, conditionsKey: true, comments: {}, commentLevels: ['warning'] },
    { ...mkRun('good'), motorSetKey: 'm', designKey: 'd', conditionsKey: 'c', comments: 'kept', commentLevels: ['info'] },
  ]));
  const runs = loadRuns();
  expect(runs.map(r => r.id)).toEqual(['bad', 'good']);
  const current = { designKey: 'd', motorSetKey: 'm', conditionsKey: 'c' } as DesignMatchKey;
  expect.soft(() => runStatus(runs[0]!, current)).not.toThrow();
  expect.soft(() => commentsOf(runs[0]!)).not.toThrow();
  expect.soft(() => runsToCsv(runs, undefined, undefined, current)).not.toThrow();
  for (const key of ['motorSetKey', 'designKey', 'conditionsKey', 'commentLevels']) expect(runs[0]).not.toHaveProperty(key);
  expect(runs[0]?.comments).toBe('');
  expect(commentsOf(runs[0]!)).toEqual([]);
  expect(commentsOf(runs[1]!)).toEqual([{ text: 'kept', level: 'info' }]);
  expect(() => runsToCsv(runs, undefined, undefined, current)).not.toThrow();
});

it.each([NaN, Infinity, -Infinity])('S7a-g4 drops nonfinite time steps at the JSON boundary: %s', value => {
  localStorage.setItem('online-openrocket.sim-runs.v1', '[]');
  const parse = vi.spyOn(JSON, 'parse').mockReturnValueOnce([{ ...mkRun('step'), timeStepS: value }]);
  try { expect(loadRuns()[0]).not.toHaveProperty('timeStepS'); }
  finally { parse.mockRestore(); }
});

it.each([0, -1, '0.01', true, null, {}, 0.01])('S7a-g4 only restores positive finite time steps: %j', value => {
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{ ...mkRun('step'), timeStepS: value }]));
  const [run] = loadRuns();
  expect(run).toBeDefined();
  if (value === 0.01) expect(run?.timeStepS).toBe(0.01);
  else expect(run).not.toHaveProperty('timeStepS');
});

it.each([[60, ''], [75, ' (caution)'], [95, ' (!)']] as const)('S3b-1 exports drogue descent at %s ft/s in its tier', (fps, suffix) => {
  const d = { device: 'Drogue', time: 1, velocityAtDeployment: 5, descentRate: fps * 0.3048,
    isLanding: false, descentOk: fps <= 70 } as NonNullable<SimRun['deployments']>[number];
  const { headers, rows } = runsToTable([mkRun('drogue', { deployments: [d] })]);
  const cell = rows[0]![headers.indexOf('Deployments')];
  expect(cell).toBe(`Drogue@1.0s opens 5 m/s (16 ft/s) descent ${noticeQuantity('velocity', fps * 0.3048, INITIAL_UNITS)}${suffix}`);
});


it.each([['airspeed', ''], ['vertical', ' (vertical speed fallback)'], ['ground', ' (ground speed fallback)']] as const)(
  'Dec21:S7a-b3 names a fallback opening speed in the export, and only that: %s', (openingSpeedBasis, suffix) => {
    const d = { device: 'Main', time: 1, velocityAtDeployment: 5, openingSpeedBasis, descentRate: 6,
      isLanding: true, descentOk: true } as NonNullable<SimRun['deployments']>[number];
    const { headers, rows } = runsToTable([mkRun('basis', { deployments: [d] })]);
    expect(rows[0]![headers.indexOf('Deployments')]).toMatch(new RegExp(`^Main@1\\.0s opens 5 m/s \\(16 ft/s\\)${suffix.replace(/[()]/g, '\\$&')} descent `));
  });

it('bounds saved and restored warnings, preserving abort and HIGH evidence', () => {
  localStorage.clear();
  const warnings = Array.from({ length: MAX_STORED_WARNINGS + 1 }, () => ({ key: 'Joint', message: 'Gap' }));
  const critical = [{ key: 'SIM_ABORT', message: '' }, { key: 'Danger', message: 'Unsafe', priority: 'HIGH' as const }];
  addRun(mkRun('many', { simWarnings: [...warnings, ...critical] }));
  const raw = JSON.parse(localStorage.getItem('online-openrocket.sim-runs.v1')!);
  expect(raw[0].simWarnings).toEqual([...critical, expect.objectContaining({ key: 'StoredWarningsUnavailable' })]);
  expect(loadRuns()[0]!.simWarnings).toEqual([...critical, expect.objectContaining({ key: 'StoredWarningsUnavailable' })]);
  expect(runStoppedEarly(loadRuns()[0]!)).toBe(true);
});

it('N032 summary CSV/table use altitude units for heights and distance units for landing drift', () => {
  const run = mkRun('split', { maxAltitude: 304.8, altitudeAtDeployment: 152.4,
    landingDistanceM: 2000, densityAltitudeM: 609.6 });
  const before = structuredClone(run);
  const units = { ...IMPERIAL_UNITS, altitude: 'ft', distance: 'km' };
  const table = runsToTable([run], units);
  const cell = (name: string) => table.rows[0]![table.headers.indexOf(name)];
  expect(cell('Max altitude (ft)')).toBe(1000);
  expect(cell('Altitude at deployment (ft)')).toBe(500);
  expect(cell('Density altitude (ft)')).toBe(2000);
  expect(cell('Landing distance (km)')).toBe(2);
  expect(runsToCsv([run], units)).toContain('Max altitude (ft)');
  const metric = runsToTable([run], { ...units, altitude: 'm' });
  expect(metric.rows[0]![metric.headers.indexOf('Apogee (m)')]).toBe(305);
  expect(run).toEqual(before);
});

it('Dec21:S1d-12 leaves CSV and workbook altitude cells blank when feet conversion overflows', () => {
  const run = mkRun('oversized', { maxAltitude: 1e308, barometricApogeeM: 1e308 });
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([run]));
  const runs = loadRuns();
  const units = { ...IMPERIAL_UNITS, altitude: 'ft' };
  const table = runsToTable(runs, units);
  const csv = runsToCsv(runs, units).split('\n');
  for (const header of ['Apogee (ft)', 'Max altitude (ft)', 'A barometric altimeter would read (ft)']) {
    expect(table.rows[0]![table.headers.indexOf(header)]).toBe('');
    expect(csv[1]!.split(',')[csv[0]!.split(',').indexOf(header)]).toBe('');
  }
});

it.each([
  ['km', [0.3048, 0.3058, 0.0001]],
  ['mi', [0.189394, 0.190015, 0.0000621371]],
] as const)('N032 lead apogee exports preserve sub-unit heights in %s', (altitude, expected) => {
  const runs = [mkRun('first', { maxAltitude: 304.8 }), mkRun('second', { maxAltitude: 305.8 }),
    mkRun('small', { maxAltitude: 0.1 }), mkRun('zero', { maxAltitude: 0 }),
    { ...mkRun('unknown'), maxAltitude: null } as unknown as SimRun, mkRun('invalid', { maxAltitude: Infinity })];
  const before = structuredClone(runs);
  const units = { ...IMPERIAL_UNITS, altitude, distance: 'ft' };
  const table = runsToTable(runs, units);
  const column = table.headers.indexOf(`Apogee (${altitude})`);
  expect(column).toBeGreaterThanOrEqual(0);
  expect(table.rows.map(row => row[column])).toEqual([...expected, 0, '', '']);
  const csv = runsToCsv(runs, units).split('\n');
  expect(csv[0]!.split(',')[column]).toBe(`Apogee (${altitude})`);
  expect(csv.slice(1).map(row => row.split(',')[column])).toEqual([...expected.map(String), '0', '', '']);
  expect(runs).toEqual(before);
});

it('persists last-burnout optimal delay including zero and negative values without backfilling old Auto runs', () => {
  localStorage.clear();
  addRuns([mkRun('last', { lastBurnoutOptimalDelayS: 5, optimumDelayS: 8 }),
    mkRun('zero', { lastBurnoutOptimalDelayS: 0 }), mkRun('late', { lastBurnoutOptimalDelayS: -1 }),
    mkRun('unknown', { lastBurnoutOptimalDelayS: null }), mkRun('legacy', { optimumDelayS: 8 })]);
  expect(loadRuns().map(r => r.lastBurnoutOptimalDelayS)).toEqual([5, 0, -1, null, undefined]);
});

it.each(['5', {}, [], true, Infinity, NaN])('invalid stored last-burnout optimal delay %j becomes unknown', delay => {
  const rows = [{ ...mkRun('bad', { optimumDelayS: 8 }), lastBurnoutOptimalDelayS: delay }, mkRun('legacy')];
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify(rows));
  // JSON cannot encode nonfinite numbers; exercise that corruption at the parser boundary.
  if (typeof delay === 'number') vi.spyOn(JSON, 'parse').mockReturnValueOnce(rows);
  const loaded = loadRuns();
  expect(loaded).toHaveLength(2);
  expect(loaded[0]).not.toHaveProperty('lastBurnoutOptimalDelayS');
  expect(loaded[1]).not.toHaveProperty('lastBurnoutOptimalDelayS');
  expect(loaded[0]?.optimumDelayS).toBe(8);
});

it('persists the last deployment ground speed without backfilling legacy runs', () => {
  localStorage.clear();
  addRuns([mkRun('zero', { lastDeploymentGroundSpeed: 0 }), mkRun('main', { lastDeploymentGroundSpeed: 20.1 }),
    mkRun('unknown', { lastDeploymentGroundSpeed: null }), mkRun('legacy', { velocityAtDeployment: 2 })]);
  expect(loadRuns().map(r => r.lastDeploymentGroundSpeed)).toEqual([0, 20.1, null, undefined]);
});

it.each([-1, '2', {}, Infinity])('invalid stored last deployment ground speed %j becomes unknown', speed => {
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
    { ...mkRun('bad'), lastDeploymentGroundSpeed: speed }, mkRun('legacy'),
  ]));
  // JSON cannot carry Infinity; exercise that corrupt in-memory value through the parser boundary.
  if (speed === Infinity) vi.spyOn(JSON, 'parse').mockReturnValueOnce([{ ...mkRun('bad'), lastDeploymentGroundSpeed: speed }, mkRun('legacy')]);
  const loaded = loadRuns();
  expect(loaded).toHaveLength(2);
  expect(loaded[0]).not.toHaveProperty('lastDeploymentGroundSpeed');
  expect(loaded[1]).not.toHaveProperty('lastDeploymentGroundSpeed');
});

it('appends the pad gust setting to CSV/XLSX in wind units, leaving legacy cells blank', () => {
  const list = [mkRun('calm', { windSigma: 0 }), mkRun('gusty', { windSigma: 1 }), mkRun('old', { conditionsKey: '{"windStdDev":9}' })];
  const table = runsToTable(list, IMPERIAL_UNITS);
  const suffix = ['Wind gust setting at pad (mph)', 'Batch candidate mount', 'Batch other mounts', 'Motor count scope', 'Guide-exit value sources', 'Deployment velocity source', 'Reported motor', 'First booster branch', 'All booster landings OK', 'Motor ID', 'Mount path', 'Mount composition', 'Design fingerprint', 'Weather place', 'A barometric altimeter would read (ft)', 'Launch guide length (m)', 'Wind profile', 'App version', 'Group delays (s)'];
  expect(table.headers.slice(78, -4)).toEqual(suffix);
  expect(table.rows.map(row => row.slice(78, 81))).toEqual([[0, '', ''], [2.2, '', ''], ['', '', '']]);
  const csv = runsToCsv(list, IMPERIAL_UNITS).split('\n');
  const source = 'CG: unavailable; CP: unavailable; Static margin: unavailable';
  expect(csv[0]?.split(',').slice(78, -4)).toEqual(suffix);
  expect(csv[2]?.split(',').slice(78, -4)).toEqual(['2.2', '', '', 'scope unknown', source, ...Array(14).fill('')]);
  expect(csv[3]?.split(',').slice(78, -4)).toEqual(['', '', '', 'scope unknown', source, ...Array(14).fill('')]);
});

it.each([null, -1, '2', {}, Infinity])('invalid stored gust sigma %j becomes unknown', windSigma => {
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([mkRun('bad', { windSigma: windSigma as number })]));
  expect(loadRuns()[0]).not.toHaveProperty('windSigma');
  const table = runsToTable(loadRuns());
  expect(table.rows[0]?.[table.headers.indexOf('Wind gust setting at pad (m/s)')]).toBe('');
});

it('persists recorded sigma and keeps old runs unknown', () => {
  localStorage.clear();
  const saved = addRuns([mkRun('calm', { windSigma: 0 }), mkRun('gusty', { windSigma: 1.25 }), mkRun('old')]);
  expect(saved.map(r => r.windSigma)).toEqual([0, 1.25, undefined]);
  expect(loadRuns().map(r => r.windSigma)).toEqual([0, 1.25, undefined]);
});

it('W2-WARN round-trips frozen limits and drops corrupt advice without losing the run', () => {
  const limits = { maxAirspeedMs: 100, armingAltitudeM: 200, armingCautionBandM: 10 };
  addRun(mkRun('advice', { advisoryLimits: limits, maxAirspeedMs: 101 }));
  expect(loadRuns()[0]?.advisoryLimits).toEqual(limits);
  // A recorded limit above today's preference cap (FLIGHT_ADVISORY_MAX) is what that flight was judged against: keep it.
  const recorded = { maxAirspeedMs: 30_000, maxMach: 150 };
  addRun(mkRun('recorded-above-cap', { advisoryLimits: recorded, maxAirspeedMs: 101 }));
  expect(loadRuns().find(r => r.id === 'recorded-above-cap')?.advisoryLimits).toEqual(recorded);
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
    { ...mkRun('bad'), advisoryLimits: [], maxAirspeedMs: 'fast', deployments: [{ device: 'Main', role: 'bogus', isLanding: true }] },
  ]));
  const loaded = loadRuns()[0]!;
  expect(loaded.id).toBe('bad');
  expect(loaded.advisoryLimits).toBeUndefined();
  expect(loaded.maxAirspeedMs).toBeUndefined();
  expect(loaded.deployments?.[0]?.role).toBe('unknown');
});

it('retains gust sigma and frozen flight advice together while normalizing corrupt fields independently', () => {
  const advisoryLimits = { maxAirspeedMs: 100, armingAltitudeM: 200, armingCautionBandM: 10 };
  addRun(mkRun('both', { windSigma: 1.25, advisoryLimits, maxAirspeedMs: 101 }));
  expect(loadRuns()[0]).toMatchObject({ windSigma: 1.25, advisoryLimits, maxAirspeedMs: 101 });
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
    { ...mkRun('bad-sigma'), windSigma: 'gusty', advisoryLimits, maxAirspeedMs: 101 },
    { ...mkRun('bad-advice'), windSigma: 0, advisoryLimits: [], maxAirspeedMs: 'fast',
      deployments: [{ device: 'Main', role: 'bogus', isLanding: true }] },
    mkRun('legacy'),
  ]));
  const loaded = loadRuns();
  expect(loaded.map(r => r.id)).toEqual(['bad-sigma', 'bad-advice', 'legacy']);
  expect(loaded[0]).not.toHaveProperty('windSigma');
  expect(loaded[0]).toMatchObject({ advisoryLimits, maxAirspeedMs: 101 });
  expect(loaded[1]).toMatchObject({ windSigma: 0, deployments: [{ role: 'unknown', isLanding: true }] });
  expect(loaded[1]).not.toHaveProperty('advisoryLimits');
  expect(loaded[1]).not.toHaveProperty('maxAirspeedMs');
  expect(loaded[2]).not.toHaveProperty('windSigma');
  expect(loaded[2]).not.toHaveProperty('advisoryLimits');
  const table = runsToTable(loaded);
  expect(table.rows.map(row => row[table.headers.indexOf('Wind gust setting at pad (m/s)')])).toEqual(['', 0, '']);
});

it.each(['Hybrid', 'none'])('RES-1b exports no configuration attribution for stored imported simulation %s', flightConfig => {
  for (const flightConfigId of [undefined, 'unmatched']) {
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
      mkRun('old-import', { importedSummary: true, flightConfig, flightConfigId }),
    ]));
    const table = runsToTable(loadRuns());
    expect(table.rows[0]![table.headers.indexOf('Flight config')]).toBe('');
  }
});

// Review of b9-int, finding 9: the export says Batch as the table does.
it('exports a Batch row’s configuration with its Batch marker, as the run table shows it', () => {
  const table = runsToTable([
    mkRun('batch', { flightConfig: 'Club', flightConfigId: 'c', batch: true }),
    mkRun('flown', { flightConfig: 'Club', flightConfigId: 'c' }),
    mkRun('bare', { flightConfig: 'none', batch: true }),
  ]);
  const at = table.headers.indexOf('Flight config');
  expect(table.rows.map(row => row[at])).toEqual(['Batch · Club', 'Club', 'Batch · no configuration']);
});

it('RES-1 persists frozen tuples and exports Overrides and Status with viewer units', () => {
  const flightOverrides: NonNullable<SimRun['flightOverrides']> = [{ family: 'recovery', kind: 'parachute', partName: 'Main',
    flies: { deployEvent: 'altitude', deployAltitude: 91.44, deployDelay: 0 },
    own: { deployEvent: 'apogee', deployAltitude: 0, deployDelay: 0 } }];
  const r = mkRun('res1', { flightConfig: 'Club', flightOverrides, designKey: 'old' });
  addRun(r);
  expect(loadRuns()[0]!.flightOverrides).toEqual(flightOverrides);
  const current = { designKey: 'new' } as import('./simReport.js').DesignMatchKey;
  const table = runsToTable([r, mkRun('legacy')], IMPERIAL_UNITS, undefined, current);
  expect(table.rows[0]![table.headers.indexOf('Flight config')]).toBe('Club');
  expect(table.rows[0]![table.headers.indexOf('Overrides')]).toContain('300 ft');
  expect(table.rows[0]![table.headers.indexOf('Status')]).toBe('Changed');
  expect(table.rows[1]![table.headers.indexOf('Overrides')]).toBe('not recorded');
  expect(runsToCsv([r], IMPERIAL_UNITS, undefined, current)).toContain('300 ft');
  expect(runsToCsv([r], IMPERIAL_UNITS, undefined, current)).toContain('Changed');
});

it.each([{}, [null], [{ family: 'recovery', kind: 'parachute', partName: 'Main', flies: {}, own: {} }]])(
  'RES-1 treats corrupt frozen evidence as not recorded: %j', flightOverrides => {
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([mkRun('old'), { ...mkRun('bad'), flightOverrides }]));
    const runs = loadRuns();
    expect(runs).toHaveLength(2);
    expect(runs[1]!.flightOverrides).toBeUndefined();
    expect(runsToCsv(runs)).toContain('not recorded');
  },
);

/**
 * Replace localStorage with one whose writes are refused, the way a full
 * origin refuses them — reads still hit the real store so loadRuns() keeps
 * returning the stored truth. Optionally jam removeItem too (blocked site
 * data, not quota: quota never refuses a removeItem).
 */
function jamWrites(opts: { removeToo?: boolean } = {}): void {
  const real = localStorage;
  const boom = () => { throw new DOMException('quota', 'QuotaExceededError'); };
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => real.getItem(k),
    setItem: boom,
    removeItem: opts.removeToo ? boom : (k: string) => real.removeItem(k),
  });
}

afterEach(() => {
  // Unstub FIRST so the reset below reaches the real store.
  vi.unstubAllGlobals();
  localStorage.clear();
  clearRuns(); // module-level failure flag survives between tests — reset it
});

describe('storage hardening: run array entries', () => {
  it.each([null, undefined, '5', {}, NaN, Infinity])('exports unavailable deployment time (%j)', (time) => {
    const deployment = { device: 'Main', time, velocityAtDeployment: 35, descentRate: 5, isLanding: true };
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
      { ...mkRun('kept'), deployments: [deployment, { ...deployment, device: 'Drogue', time: 6 }] },
    ]));
    const loaded = loadRuns();
    expect(runsToCsv(loaded)).toContain('Main@? opens');
    expect(runsToCsv(loaded)).toContain('Drogue@6.0s opens');
    expect(deploymentVerdict(loaded[0]!)).toBe(false);
  });

  it.each([null, undefined, '5', {}, NaN, Infinity])('exports unavailable deployment speeds (%j)', (speed) => {
    const deployment = { device: 'Main', time: 6, velocityAtDeployment: speed, descentRate: speed, isLanding: true };
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
      { ...mkRun('kept'), deployments: [deployment, { ...deployment, device: 'Drogue', velocityAtDeployment: 35, descentRate: 5 }] },
    ]));
    const csv = runsToCsv(loadRuns());
    expect(csv).toContain('Main@6.0s opens ? descent ?');
    expect(csv).toContain('Drogue@6.0s opens 35 m/s (115 ft/s) descent 5 m/s (16 ft/s)');
  });

  it('keeps valid entries and rows while dropping non-object entries, including nested deployments', () => {
    const deployment = { device: 'Main', time: 6, velocityAtDeployment: 35, descentRate: 5, isLanding: true };
    const branch = { name: 'Booster', deployments: [null, false, [], deployment] };
    const warning = { key: 'SIM_ABORT', description: 'Stopped' };
    const wind = { altitude: 0, speed: 2, direction: 0 };
    const corrupt = { ...mkRun('kept'), deployments: [null, 1, [], deployment],
      branches: [null, 'branch', [], branch, { name: 'Old', deployments: {} }],
      boosterMotors: [null, 'C6', {}], simWarnings: [null, warning], windLevels: [null, wind] };
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([corrupt, mkRun('other')]));
    const loaded = loadRuns();
    expect(loaded.map((r) => r.id)).toEqual(['kept', 'other']);
    const r = loaded[0]!;
    expect(r.deployments).toEqual([deployment]);
    expect(r.branches).toEqual([{ ...branch, deployments: [deployment] }, { name: 'Old', deployments: [] }]);
    expect(r.boosterMotors).toEqual(['C6']);
    expect(r.simWarnings).toEqual([warning, expect.objectContaining({ key: 'StoredWarningsUnavailable' })]);
    // A profile is a single measurement: removing a bad level changes its meaning.
    expect(r).not.toHaveProperty('windLevels');
    expect(deploymentVerdict(r)).toBe(false);
    expect(() => runsToTable(loaded)).not.toThrow();
    expect(runsToCsv(loaded)).toContain('Main@6.0s');
  });

  it('degrades null-only deployment arrays without losing the flight', () => {
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
      { ...mkRun('kept'), deployments: [null], branches: [null] },
    ]));
    const [r] = loadRuns();
    expect(r?.id).toBe('kept');
    expect(deploymentVerdict(r!)).toBeNull();
    expect(() => runsToTable([r!])).not.toThrow();
  });
});

describe('persist under quota — the table must not lie', () => {
  it('round-trips normally and reports no failure', () => {
    const out = addRun(mkRun('a'));
    expect(out.map((r) => r.id)).toEqual(['a']);
    expect(loadRuns().map((r) => r.id)).toEqual(['a']);
    expect(persistFailed()).toBe(false);
  });

  it('addRun on a refused write returns the STORED truth, not the wishful list', () => {
    addRun(mkRun('kept'));
    jamWrites();
    const out = addRun(mkRun('lost'));
    // Before the fix this returned ['lost', 'kept'] — a row that vanished on
    // reload. The store must answer with what localStorage actually holds.
    expect(out.map((r) => r.id)).toEqual(['kept']);
    expect(persistFailed()).toBe(true);
    vi.unstubAllGlobals();
    expect(loadRuns().map((r) => r.id)).toEqual(['kept']);
  });

  it('addRuns (batch) takes the same honest path', () => {
    addRun(mkRun('kept'));
    jamWrites();
    const out = addRuns([mkRun('b1'), mkRun('b2')]);
    expect(out.map((r) => r.id)).toEqual(['kept']);
    expect(persistFailed()).toBe(true);
  });

  it('a write that sticks clears the failure flag', () => {
    jamWrites();
    addRun(mkRun('lost'));
    expect(persistFailed()).toBe(true);
    vi.unstubAllGlobals();
    const out = addRun(mkRun('a'));
    expect(out.map((r) => r.id)).toEqual(['a']);
    expect(persistFailed()).toBe(false);
  });

  it('deleteRun on a refused write keeps the run visible (it IS still stored)', () => {
    addRuns([mkRun('a'), mkRun('b')]);
    jamWrites();
    const out = deleteRun('a');
    // The delete did not stick; showing it gone would un-delete on reload.
    expect(out.map((r) => r.id).sort()).toEqual(['a', 'b']);
    expect(persistFailed()).toBe(true);
  });

  it('clearRuns succeeds even at quota — removeItem frees space, never needs it', () => {
    addRun(mkRun('a'));
    jamWrites(); // setItem refused, removeItem still real
    const out = clearRuns();
    expect(out).toEqual([]);
    expect(persistFailed()).toBe(false);
    vi.unstubAllGlobals();
    expect(loadRuns()).toEqual([]);
  });

  it('clearRuns with storage blocked outright reports the stored truth', () => {
    addRun(mkRun('a'));
    jamWrites({ removeToo: true });
    const out = clearRuns();
    expect(out.map((r) => r.id)).toEqual(['a']);
    expect(persistFailed()).toBe(true);
  });
});

describe('the 500-run cap says what it removed (audit 2026-09-22)', () => {
  const many = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => mkRun(`${prefix}${i}`));

  it('300 hand-flown runs plus a 226-motor sweep: 26 hand-flown runs go, and the count says so', () => {
    for (const r of many('hand', 300).reverse()) addRun(r); // newest first, one Launch at a time
    expect(runsEvictedByLastWrite()).toBe(0);
    const out = addRuns(many('sweep', 226));
    expect(out).toHaveLength(500);
    expect(out.filter((r) => r.id.startsWith('hand'))).toHaveLength(274);
    expect(runsEvictedByLastWrite()).toBe(26);
  });

  it('one Launch at the cap removes one, and the next write under it removes none', () => {
    addRuns(many('old', 500));
    addRun(mkRun('fresh'));
    expect(runsEvictedByLastWrite()).toBe(1);
    deleteRun('fresh');
    expect(runsEvictedByLastWrite()).toBe(0);
  });

  it('a refused write removed nothing — the store still holds every run', () => {
    addRuns(many('old', 500));
    jamWrites();
    addRun(mkRun('lost'));
    expect(runsEvictedByLastWrite()).toBe(0);
    expect(runsUnsavedByLastWrite()).toBe(0);
  });

  it('a batch of 600 over 100 saved runs: 100 saved runs go, and 100 of its own were never saved', () => {
    // The cut at 500 falls inside the batch itself, so what it removed is two
    // different things. One lumped count said "the oldest 200" (from review).
    addRuns(many('saved', 100));
    const out = addRuns(many('batch', 600));
    expect(out.map((r) => r.id)).toEqual(many('batch', 500).map((r) => r.id));
    expect(runsEvictedByLastWrite()).toBe(100);
    expect(runsUnsavedByLastWrite()).toBe(100);
  });

  it('a batch that fits leaves nothing unsaved, and the next write resets both counts', () => {
    addRuns(many('saved', 400));
    addRuns(many('batch', 150));
    expect(runsEvictedByLastWrite()).toBe(50);
    expect(runsUnsavedByLastWrite()).toBe(0);
    addRuns(many('huge', 501));
    expect([runsEvictedByLastWrite(), runsUnsavedByLastWrite()]).toEqual([500, 1]);
    deleteRun('huge0');
    expect([runsEvictedByLastWrite(), runsUnsavedByLastWrite()]).toEqual([0, 0]);
  });
});

describe('runCapNote — the one wording of what the cap did', () => {
  it('says nothing when it did nothing', () => {
    expect(runCapNote(0, 0)).toBe('');
  });

  it('names the saved runs it removed', () => {
    expect(runCapNote(1, 0)).toBe('Saved simulations keeps up to 500 runs, so the oldest 1 was removed to make room.');
    expect(runCapNote(26, 0)).toBe('Saved simulations keeps up to 500 runs, so the oldest 26 were removed to make room.');
  });

  it('names the new runs that never fit, apart from the saved ones', () => {
    expect(runCapNote(100, 100)).toBe('Saved simulations keeps up to 500 runs, so the oldest 100 were removed'
      + ' to make room, and 100 new runs did not fit and were not saved.');
    expect(runCapNote(0, 1)).toBe('Saved simulations keeps up to 500 runs, so 1 new run did not fit and was not saved.');
  });
});

describe('restoreRun — the ✕\'s Undo (audit 2026-09-22)', () => {
  const ids = () => loadRuns().map((r) => r.id);

  it('puts a run back above the one that sat below it — flights added since stay on top', () => {
    addRuns([mkRun('a'), mkRun('b'), mkRun('c')]);
    const b = loadRuns()[1]!;
    deleteRun('b');
    addRun(mkRun('new'));
    expect(restoreRun(b, 'c').map((r) => r.id)).toEqual(['new', 'a', 'b', 'c']);
    expect(ids()).toEqual(['new', 'a', 'b', 'c']);
  });

  it('the bottom row goes back to the bottom', () => {
    addRuns([mkRun('a'), mkRun('b')]);
    const b = loadRuns()[1]!;
    deleteRun('b');
    expect(restoreRun(b, null).map((r) => r.id)).toEqual(['a', 'b']);
  });

  it.each([null, 'missing-neighbour'])('Undo protects a nonconflicting bottom row at capacity (%s)', (beforeId) => {
    addRuns(Array.from({ length: 500 }, (_, i) => mkRun(`row-${i}`, { when: 500 - i })));
    const bottom = loadRuns()[499]!;
    deleteRun(bottom.id);
    appendImportedRuns([mkRun('replacement', { importedSummary: true, when: 0 })]);
    const restored = restoreRun(bottom, beforeId);
    expect(restored).toHaveLength(500);
    expect(restored[499]).toEqual(bottom);
    expect(restored.map((r) => r.id)).toEqual(Array.from({ length: 500 }, (_, i) => `row-${i}`));
    expect(loadRuns()).toEqual(restored);
    expect(runsEvictedByLastWrite()).toBe(0);
    expect(runsEvictedForUndoByLastWrite()).toBe(1);
    expect(runCapNote(0, 0, runsEvictedForUndoByLastWrite()))
      .toContain('Undo kept the restored run and any conflicting report and removed the oldest 1 other run in history');
  });

  it('with its neighbour gone too, it goes back by its own time', () => {
    addRuns([mkRun('a', { when: 3 }), mkRun('b', { when: 2 }), mkRun('c', { when: 1 }), mkRun('z', { when: 0 })]);
    const b = loadRuns()[1]!;
    deleteRun('b');
    deleteRun('c');
    addRun(mkRun('d', { when: 4 }));
    expect(restoreRun(b, 'c').map((r) => r.id)).toEqual(['d', 'a', 'b', 'z']);
    expect(ids()).toEqual(['d', 'a', 'b', 'z']);
  });

  it('never doubles a run that is already there', () => {
    addRuns([mkRun('a'), mkRun('b')]);
    const a = loadRuns()[0]!;
    expect(restoreRun(a, 'b').map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('a refused collision restore keeps the imported report and reports no eviction', () => {
    const deleted = mkRun('X', { maxAltitude: 123 });
    const imported = mkRun('X', { maxAltitude: 456, importedSummary: true, importedRunId: 'X' });
    addRuns(Array.from({ length: 499 }, (_, i) => mkRun(`other-${i}`)));
    appendImportedRuns([imported]);
    const before = loadRuns();
    jamWrites();
    expect(restoreRun(deleted, null)).toEqual(before);
    expect(persistFailed()).toBe(true);
    expect(runsEvictedForUndoByLastWrite()).toBe(0);
  });

  it('a no-space import clears stale cap counts without writing or evicting history', () => {
    addRuns(Array.from({ length: 501 }, (_, i) => mkRun(`old-${i}`)));
    expect(runsUnsavedByLastWrite()).toBe(1);
    const bytes = localStorage.getItem('online-openrocket.sim-runs.v1');
    expect(appendImportedRuns([mkRun('imported')])).toHaveLength(500);
    expect(localStorage.getItem('online-openrocket.sim-runs.v1')).toBe(bytes);
    expect([runsEvictedByLastWrite(), runsUnsavedByLastWrite(), runsEvictedForUndoByLastWrite()]).toEqual([0, 0, 0]);
  });
});

const KEY = 'online-openrocket.sim-runs.v1';

describe('stored motor fingerprints and recovery evidence', () => {
  it.each([null, [], 5, { a: 1 }].map((motorDataKeys) => ({ motorDataKeys })))(
    'drops malformed motorDataKeys ($motorDataKeys) without losing the run or whole-set key', ({ motorDataKeys }) => {
      localStorage.setItem(KEY, JSON.stringify([
        { ...mkRun('kept'), motorDataKey: 'whole-set', motorDataKeys }, mkRun('other'),
      ]));
      const loaded = loadRuns();
      expect(loaded.map((r) => r.id)).toEqual(['kept', 'other']);
      expect(loaded[0]).not.toHaveProperty('motorDataKeys');
      expect(loaded[0]!.motorDataKey).toBe('whole-set');
    });

  it.each([{}, { a: 'motor-a', b: 'motor-b' }])('keeps a valid motorDataKeys map (%j)', (motorDataKeys) => {
    localStorage.setItem(KEY, JSON.stringify([{ ...mkRun('kept'), motorDataKeys }]));
    expect(loadRuns()[0]!.motorDataKeys).toEqual(motorDataKeys);
  });

  // A string would pass `includes` by substring: 'pod' in 'pod-mmt'.
  it.each([null, 'pod-mmt', 5, { a: 'pod' }, ['pod', 3]].map((refusedMountIds) => ({ refusedMountIds })))(
    'drops a malformed refusedMountIds ($refusedMountIds) without losing the run', ({ refusedMountIds }) => {
      localStorage.setItem(KEY, JSON.stringify([{ ...mkRun('kept'), refusedMountIds }, mkRun('other')]));
      const loaded = loadRuns();
      expect(loaded.map((r) => r.id)).toEqual(['kept', 'other']);
      expect(loaded[0]).not.toHaveProperty('refusedMountIds');
    });

  it('keeps a valid refusedMountIds list', () => {
    localStorage.setItem(KEY, JSON.stringify([{ ...mkRun('kept'), refusedMountIds: ['pod-mmt'] }]));
    expect(loadRuns()[0]!.refusedMountIds).toEqual(['pod-mmt']);
  });

  it('Dec21:BX-1 keeps refused mount paths only when each belongs to a refused mount', () => {
    const path = 'mp1:stage[0]/bodytube[0]/innertube[0]';
    const read = (refusedMountIds: unknown, refusedMountPaths: unknown) => {
      localStorage.setItem(KEY, JSON.stringify([{ ...mkRun('kept'), refusedMountIds, refusedMountPaths }]));
      return loadRuns()[0]!.refusedMountPaths;
    };
    expect(read(['pod-mmt'], [path])).toEqual([path]);
    for (const [ids, paths] of [[['pod-mmt'], ['nope']], [['pod-mmt'], [path, path]], [['pod-mmt'], path], [undefined, [path]]]) {
      expect(read(ids, paths)).toBeUndefined();
    }
  });

  const separation = { type: 'STAGE_SEPARATION', time: 3, sourceId: 'booster' };
  it.each([null, {}, 5, [null], [[]], [{ a: 1 }],
    [{ ...separation, time: '3' }], [{ ...separation, sourceId: 1 }],
    [{ ...separation, type: 'SIMULATION_END' }], [{ type: 'BURNOUT', time: 2 }],
    [separation, null],
  ].map((recoveryEvents) => ({ recoveryEvents })))(
    'drops malformed recoveryEvents ($recoveryEvents) without retaining partial evidence', ({ recoveryEvents }) => {
      localStorage.setItem(KEY, JSON.stringify([{ ...mkRun('kept'), recoveryEvents }, mkRun('other')]));
      const loaded = loadRuns();
      expect(loaded.map((r) => r.id)).toEqual(['kept', 'other']);
      expect(loaded[0]).not.toHaveProperty('recoveryEvents');
    });

  it.each([[], [separation, { type: 'BURNOUT', time: 2, motorMountId: 'mount' },
    { type: 'BURNOUT', time: 1, sourceId: 'legacy-mount' }],
  ].map((recoveryEvents) => ({ recoveryEvents })))('keeps valid recoveryEvents ($recoveryEvents)', ({ recoveryEvents }) => {
    localStorage.setItem(KEY, JSON.stringify([{ ...mkRun('kept'), recoveryEvents }]));
    expect(loadRuns()[0]!.recoveryEvents).toEqual(recoveryEvents);
  });
});

describe('a corrupt history costs ONE row, not the store (net-storage-6)', () => {
  it.each(['{"wrong":"shape"}', '[] truncated', ''])('S1d-3 backs up unreadable history before adding a new run (%j)', raw => {
    const backup = unreadableBackupKey(KEY);
    localStorage.setItem(KEY, raw);
    expect(loadRuns()).toEqual([]);
    expect(runHistoryRecovery()).toBe('unreadable');
    expect(addRun(mkRun('new')).map(r => r.id)).toEqual(['new']);
    expect(localStorage.getItem(backup)).toBe(raw);
    expect(loadRuns().map(r => r.id)).toEqual(['new']);
    expect(runHistoryRecovery()).toBe('backed-up');
  });

  it('S1d-3 leaves the unreadable primary store intact if its backup cannot be saved', () => {
    const raw = '[{"id":"older"},';
    localStorage.setItem(KEY, raw);
    const backup = unreadableBackupKey(KEY);
    for (const key of [backup, `${backup}.2`, `${backup}.3`]) localStorage.setItem(key, 'earlier damaged history');
    expect(addRun(mkRun('new'))).toEqual([]);
    expect(persistFailed()).toBe(true);
    expect(runHistoryRecovery()).toBe('unreadable');
    expect(localStorage.getItem(KEY)).toBe(raw);
  });

  it('S1d-3 remembers dismissal in this session when storage refuses the acknowledgement', () => {
    const backup = unreadableBackupKey(KEY);
    const ack = `${backup}.acknowledged`;
    localStorage.setItem(backup, '[old damaged history');
    expect(loadRuns()).toEqual([]);
    expect(runHistoryRecovery()).toBe('backed-up');
    const realSetItem = localStorage.setItem.bind(localStorage);
    const write = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === ack) throw new DOMException('full', 'QuotaExceededError');
      realSetItem(key, value);
    });
    try {
      dismissRunHistoryRecovery();
      expect(localStorage.getItem(ack)).toBeNull();
      expect(addRun(mkRun('new')).map(run => run.id)).toEqual(['new']);
      expect(runHistoryRecovery()).toBeUndefined();
      expect(loadRuns().map(run => run.id)).toEqual(['new']);
      expect(runHistoryRecovery()).toBeUndefined();
      localStorage.setItem(KEY, '[different damaged history');
      expect(addRun(mkRun('later')).map(run => run.id)).toEqual(['later']);
      expect(localStorage.getItem(`${backup}.2`)).toBe('[different damaged history');
      expect(runHistoryRecovery()).toBe('backed-up');
    } finally {
      write.mockRestore();
    }
  });

  it('keeps every usable run and drops only the elements that are not runs', () => {
    localStorage.setItem(KEY, JSON.stringify([
      mkRun('good'),
      null,
      {},                      // no id — cannot be shown, selected or deleted
      'not a run',
      [1, 2],
      { id: 42, when: 1 },     // an id, but not a string one
      mkRun('alsoGood'),
    ]));
    expect(loadRuns().map((r) => r.id)).toEqual(['good', 'alsoGood']);
  });

  it('THE DATA LOSS: the next saved flight no longer overwrites the whole history', () => {
    // Before the fix the unguarded revive loop threw a TypeError on the null,
    // the catch returned [], and addRun's `[run, ...loadRuns()]` persisted just
    // the fresh run over everything — silently, with persistFailed() false.
    localStorage.setItem(KEY, JSON.stringify([mkRun('a'), null, mkRun('b')]));
    expect(addRun(mkRun('fresh')).map((r) => r.id)).toEqual(['fresh', 'a', 'b']);
    expect(loadRuns().map((r) => r.id)).toEqual(['fresh', 'a', 'b']);
    expect(persistFailed()).toBe(false);
  });

  it('a row with unusable FIELD values is kept — dropping it would be the same over-reaction', () => {
    const bent = { ...mkRun('bent'), when: 'yesterday', maxAltitude: 'high' };
    localStorage.setItem(KEY, JSON.stringify([bent, mkRun('ok')]));
    expect(loadRuns().map((r) => r.id)).toEqual(['bent', 'ok']);
  });

  it('normalises an array-typed field whose shape is wrong', () => {
    // `?? []` does not catch a value of the wrong SHAPE: a string survives it
    // and throws on .map/.find/.join instead, inside a click handler.
    localStorage.setItem(KEY, JSON.stringify([{
      ...mkRun('x'), deployments: 'nope', boosterMotors: 7, simWarnings: {}, branches: 'no',
    }]));
    const r = loadRuns()[0]!;
    expect(r.deployments).toBeUndefined();
    expect(r.boosterMotors).toBeUndefined();
    expect(r.simWarnings).toEqual([expect.objectContaining({ key: 'StoredWarningsUnavailable' })]);
    expect(r.branches).toBeUndefined();
    expect(() => runsToCsv(loadRuns())).not.toThrow();
  });

  it('still revives plugged delays on the rows it keeps', () => {
    localStorage.setItem(KEY, JSON.stringify([null, { ...mkRun('p'), delayS: 'Infinity' }]));
    expect(loadRuns()[0]!.delayS).toBe(Infinity);
  });

  it('a payload that is not an array at all is still nothing', () => {
    localStorage.setItem(KEY, JSON.stringify({ id: 'a' }));
    expect(loadRuns()).toEqual([]);
    localStorage.setItem(KEY, 'not json');
    expect(loadRuns()).toEqual([]);
  });
});

describe('one corrupt timestamp must not kill BOTH exports (net-storage-4)', () => {
  it('keeps an object-timestamp history row exportable after JSON restore', () => {
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
      { ...mkRun('object-date'), when: { toString: 0, valueOf: 0 } }, mkRun('good-date'),
    ]));
    const restored = loadRuns();
    expect(restored.map(r => r.id)).toEqual(['object-date', 'good-date']);
    expect(() => runsToCsv(restored)).not.toThrow();
    expect(() => runsToTable(restored)).not.toThrow();
  });
  const dateCell = (r: SimRun): string | number => {
    const { headers, rows } = runsToTable([r]);
    return rows[0]![headers.indexOf('Date')]!;
  };

  it('a good run still exports its ISO date', () => {
    expect(dateCell(mkRun('a'))).toBe(new Date(1755000000000).toISOString());
  });

  // toISOString() throws RangeError on an Invalid Date, and neither export
  // handler has a try/catch — so one bad row made both buttons silent no-ops
  // for the whole table until the user pressed "Clear all".
  const bad: [string, unknown][] = [
    ['absent', undefined],
    ['a string', 'yesterday'],
    ['finite but past the Date range', 1e16], // Number.isFinite alone lets this through
    ['NaN', NaN],
    ['null', null],
    ['an object', {}],
    ['an object with non-callable coercion methods', { toString: 0, valueOf: 0 }],
  ];
  for (const [label, when] of bad) {
    it(`degrades to an empty cell, and still exports, when \`when\` is ${label}`, () => {
      const r = { ...mkRun('bad'), when } as unknown as SimRun;
      expect(dateCell(r)).toBe('');
      expect(() => runsToCsv([r])).not.toThrow();
      expect(() => runsToTable([r])).not.toThrow();
      localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{ ...r, when }]));
      const loaded = loadRuns();
      expect(loaded).toHaveLength(1);
      expect(() => runsToCsv(loaded)).not.toThrow();
      expect(() => runsToTable(loaded)).not.toThrow();
    });
  }

  it('one bad row does not cost the good rows their export', () => {
    const rows = [mkRun('a'), { ...mkRun('b'), when: 'nope' } as unknown as SimRun, mkRun('c')];
    const csv = runsToCsv(rows);
    expect(csv.split('\n')).toHaveLength(4); // header + three rows
    expect(csv).toContain(new Date(1755000000000).toISOString());
  });
});

/**
 * THE LEAD COLUMNS SAY "MISSING" THE WAY THE DETAIL COLUMNS DO (audit
 * 2026-09-22). `null * k` is 0, so a refused-motor flight — maxAcceleration
 * null — exported "Accel 0" beside a blank m/s² column. Apogee and velocity
 * used the same unguarded product.
 */
describe('the flight-day lead columns', () => {
  it.each([false, true])('exports both length limits when thrustEnded is %s', (thrustEnded) => {
    const r = mkRun('limited', { railProfile: {
      segments: [[0, 10, 0, 2]], railM: 4, offsetM: 0.5, allowance: true, guideKind: 'buttons', thrustEnded,
    } });
    for (const units of [undefined, IMPERIAL_UNITS]) {
      const table = runsToTable([r], units);
      const csv = runsToCsv([r], units).split('\n');
      for (const measure of ['Travel', 'Rail']) {
        const at = table.headers.findIndex((header) => header.startsWith(`${measure} for `));
        const limit = measure === 'Travel' ? (units ? '137.795 in (3500 mm)' : '3.5 m (137.795 in)') : (units ? '157.48 in (4000 mm)' : '4 m (157.48 in)');
        const expected = thrustEnded ? 'Cannot reach: thrust ended' : `Not reached within ${limit}`;
        expect(at).toBeGreaterThan(-1);
        expect(table.rows[0]![at]).toBe(expected);
        expect(csv[1]!.split(',')[at]).toBe(expected);
      }
    }
  });

  it.each(['single-button', 'buttons', 'lug'] as const)(
    'exports undetermined travel and rail cells for %s with no guided travel', (guideKind) => {
      const r = mkRun('zero-guide', { railProfile: {
        segments: [], railM: 2.4384, offsetM: null, allowance: true, guideKind, thrustEnded: false,
      } });
      for (const units of [undefined, IMPERIAL_UNITS]) {
        const table = runsToTable([r], units);
        const csv = runsToCsv([r], units).split('\n');
        for (const measure of ['Travel', 'Rail']) {
          const at = table.headers.findIndex((header) => header.startsWith(`${measure} for `));
          expect(at).toBeGreaterThan(-1);
          expect(table.rows[0]![at]).toBe('Cannot be determined: no guided travel');
          expect(csv[1]!.split(',')[at]).toBe('Cannot be determined: no guided travel');
        }
      }
    });

  it('exports distinct travel and rail lengths in SI and chosen units, with unavailable runs blank', () => {
    const r = mkRun('rail', { railProfile: {
      segments: [[0, 20, 0, 2]], railM: 4, offsetM: 0.5, allowance: true, guideKind: 'buttons', thrustEnded: false,
    } });
    for (const units of [undefined, IMPERIAL_UNITS]) {
      const table = runsToTable([r, mkRun('old'), { ...r, importedSummary: true }], units);
      const speed = units ? '49.2 ft/s' : '15.0 m/s';
      const len = units ? 'in' : 'm';
      const travelAt = table.headers.indexOf(`Travel for ${speed} (${len})`);
      const railAt = table.headers.indexOf(`Rail for ${speed} (${len})`);
      expect(travelAt).toBeGreaterThan(-1);
      expect(railAt).toBeGreaterThan(-1);
      expect(table.rows[0]![travelAt]).toBe(units ? 59.055 : 1.5);
      expect(table.rows[0]![railAt]).toBe(units ? 78.74 : 2);
      for (const row of table.rows.slice(1)) {
        expect(row[travelAt]).toBe('');
        expect(row[railAt]).toBe('');
      }
    }
  });

  it('keeps the default rail and travel headers when an exported rod-exit limit is unavailable', () => {
    const standard = mkRun('default-limit', { railProfile: {
      segments: [[0, 20, 0, 2]], railM: 4, offsetM: 0.5, allowance: true, guideKind: 'buttons', thrustEnded: false,
    } });
    const runs = [standard, { ...standard, id: 'invalid-limit', safetyLimits: { minRodExitVelocity: 0 } }];
    const table = runsToTable(runs);
    const [csvHeaders, defaultRow, invalidRow] = runsToCsv(runs).split('\n').map(line => line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/));
    for (const [header, distance] of [['Rail for 15.0 m/s (m)', 2], ['Travel for 15.0 m/s (m)', 1.5]] as const) {
      const at = table.headers.indexOf(header);
      expect(at).toBeGreaterThan(-1);
      expect(table.rows.map(row => row[at])).toEqual([distance, 'Checks unavailable']);
      const csvAt = csvHeaders!.indexOf(header);
      expect(csvAt).toBeGreaterThan(-1);
      expect(defaultRow![csvAt]).toBe(String(distance));
      expect(invalidRow![csvAt]).toBe('Checks unavailable');
    }
  });

  const cell = (r: SimRun, header: string): string | number => {
    const { headers, rows } = runsToTable([r]);
    return rows[0]![headers.indexOf(header)]!;
  };

  it('are blank, not 0, when the run has no figure', () => {
    const r = { ...mkRun('refused'), maxAltitude: null, maxVelocity: null, maxAcceleration: null } as unknown as SimRun;
    expect(cell(r, 'Accel (Gs)')).toBe('');
    expect(cell(r, 'Apogee (ft)')).toBe('');
    expect(cell(r, 'Velocity (mph)')).toBe('');
    // ...exactly as the detail column already was.
    expect(cell(r, 'Max acceleration (m/s2)')).toBe('');
  });

  it('still convert a real figure, and a real zero', () => {
    const r = mkRun('ok', { maxAltitude: 300, maxVelocity: 100, maxAcceleration: 9.80665 * 12 });
    expect(cell(r, 'Apogee (ft)')).toBe(984);
    expect(cell(r, 'Velocity (mph)')).toBe(223.7);
    expect(cell(r, 'Accel (Gs)')).toBe(12);
    expect(cell(mkRun('flat', { maxAcceleration: 0 }), 'Accel (Gs)')).toBe(0);
  });
});

/**
 * A STORED RECOVERY WEIGHT FROM THE WRONG INSTANT (audit 2026-09-22 review).
 * Runs saved before `burnoutMassSettled` hold the mass at the FIRST burnout —
 * on a flight with more than one motor mount, possibly the whole stack
 * (154.3 g stored for a sustainer landing at 81.3 g). The series is not
 * stored, so it cannot be re-read: it is blanked, and only where it can
 * differ.
 */
describe('a stored run’s recovery weight', () => {
  const stored = (runs: object[]): SimRun[] => {
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify(runs));
    return loadRuns();
  };
  const weight = (r: SimRun, header = 'Recovery Weight (g)') => {
    const { headers, rows } = runsToTable([r]);
    return rows[0]![headers.indexOf(header)];
  };

  it('is blanked on an unstamped run that flew a second mount or a booster branch', () => {
    const [staged, multiMount] = stored([
      mkRun('staged', { burnoutMass: 0.1543, boosterMotors: ['C6'], branches: [{} as never] }),
      mkRun('outboard', { burnoutMass: 0.1543, boosterMotors: ['C6'] }),
    ]);
    expect(staged!.burnoutMass).toBeNull();
    expect(multiMount!.burnoutMass).toBeNull();
    expect(weight(staged!)).toBe('');
    expect(weight(staged!, 'Recovery weight (kg)')).toBe('');
  });

  it('is kept on an unstamped single-mount run — the first burnout is the last', () => {
    const [single] = stored([mkRun('single', { burnoutMass: 0.04 })]);
    expect(single!.burnoutMass).toBe(0.04);
    expect(weight(single!)).toBe(40);
  });

  it('is kept on a stamped run, staged or not', () => {
    const [staged] = stored([
      mkRun('new', { burnoutMass: 0.0813, burnoutMassSettled: true, boosterMotors: ['C6'] }),
    ]);
    expect(staged!.burnoutMass).toBe(0.0813);
    expect(weight(staged!, 'Recovery weight (kg)')).toBe(0.0813);
  });

  it('blanks a stamped recovery weight from a stored incomplete flight in both downloads', () => {
    const [incomplete] = stored([mkRun('truncated', { burnoutMass: 0.1, burnoutMassSettled: true, groundHitVelocity: NaN,
      landingRate: null, simWarnings: [{ key: 'INCOMPLETE_FLIGHT', priority: 'HIGH', message: 'Time limit' }] })]);
    expect(incomplete!.burnoutMassSettled).toBe(false);
    expect(weight(incomplete!)).toBe('');
    expect(weight(incomplete!, 'Recovery weight (kg)')).toBe('');
  });

  it('W4N r3 blanks the stamped main recovery weight after an explicit abort with numeric landing data', () => {
    const [run] = stored([mkRun('main-abort', { burnoutMass: 0.1, burnoutMassSettled: true, groundHitVelocity: 8,
      landingRate: 5, simWarnings: [{ key: 'SIM_ABORT', priority: 'HIGH',
        message: 'The flight stopped at T+8.00 s before it finished, so the numbers below are incomplete.' }] })]);
    expect(run!.burnoutMass).toBeNull();
    expect(run!.burnoutMassSettled).toBe(false);
    expect(weight(run!)).toBe('');
    expect(weight(run!, 'Recovery weight (kg)')).toBe('');
  });

  it.each([
    ['SIM_ABORT', "The Booster stage's flight stopped at T+8.00 s before it finished, so that branch’s numbers below are incomplete."],
    ['INCOMPLETE_FLIGHT', "The Booster stage's flight ended at T+8.00 s before ground contact was recorded."],
  ])('blanks the booster with a stored %s warning even when its legacy landing rate is numeric', (key, message) => {
    const branch = { name: 'Booster', apogee: 80, tumbles: false, deployments: [], landingRate: 5,
      safeLandingRate: true, recoveryMass: 0.100 };
    const [run] = stored([mkRun('stopped-booster', { burnoutMass: 0.2, burnoutMassSettled: true,
      groundHitVelocity: 8, landingRate: 5, branches: [branch, { ...branch, name: 'Landed sibling' }],
      simWarnings: [{ key, priority: 'HIGH', message }] })]);
    expect(run?.branches?.map(b => b.recoveryMass)).toEqual([null, 0.100]);
    expect(run?.burnoutMass).toBe(0.2);
  });

  it('clears a weight with absent booster landing data when a saved flight stopped', () => {
    const branch = { name: 'Booster', apogee: 80, tumbles: false, deployments: [], landingRate: null,
      safeLandingRate: null, recoveryMass: 0.100 };
    const [run] = stored([mkRun('missing-booster-landing', { branches: [branch],
      simWarnings: [{ key: 'INCOMPLETE_FLIGHT', priority: 'HIGH', message: 'Time limit' }] })]);
    expect(run?.branches?.[0]?.recoveryMass).toBeNull();
  });

  it('W4N r3 blanks both legacy weights when an abort warning names two same-named boosters', () => {
    const branch = { name: 'Booster', apogee: 80, tumbles: false, deployments: [], landingRate: 5,
      safeLandingRate: true, recoveryMass: 0.100 };
    const [run] = stored([mkRun('ambiguous-abort', { branches: [branch, { ...branch, recoveryMass: 0.150 },
      { ...branch, name: 'Landed sibling' }],
      simWarnings: [{ key: 'SIM_ABORT', priority: 'HIGH', message: "The Booster stage's flight stopped before it finished." }] })]);
    expect(run?.branches?.map(b => b.recoveryMass)).toEqual([null, null, 0.100]);
  });

  it('W4N post-cap blanks both legacy weights when an incomplete-flight warning names two same-named boosters', () => {
    const branch = { name: 'Booster', apogee: 80, tumbles: false, deployments: [], landingRate: 5,
      safeLandingRate: true, recoveryMass: 0.100 };
    const [run] = stored([mkRun('ambiguous-ended', { branches: [branch, { ...branch, recoveryMass: 0.150 },
      { ...branch, name: 'Landed sibling' }],
      simWarnings: [{ key: 'INCOMPLETE_FLIGHT', priority: 'HIGH',
        message: "The Booster stage's flight ended at T+1200.00 s before ground contact was recorded." }] })]);
    expect(run?.branches?.map(b => b.recoveryMass)).toEqual([null, null, 0.100]);
  });

  it('W4N post-cap blanks the stamped main weight after a main incomplete-flight warning with numeric landing data', () => {
    const [run] = stored([mkRun('main-ended', { burnoutMass: 0.1, burnoutMassSettled: true, groundHitVelocity: NaN,
      landingRate: 5, simWarnings: [{ key: 'INCOMPLETE_FLIGHT', priority: 'HIGH',
        message: 'The flight ended at T+1200.00 s before ground contact was recorded.' }] })]);
    expect(run!.burnoutMass).toBeNull();
    expect(run!.burnoutMassSettled).toBe(false);
    expect(weight(run!)).toBe('');
  });

  it('heads its detail column "Recovery weight", not "Burnout mass" beside "Time to burnout"', () => {
    const { headers } = runsToTable([mkRun('a')]);
    expect(headers).toContain('Recovery weight (kg)');
    expect(headers.some((h) => /burnout mass/i.test(h))).toBe(false);
  });
});

/**
 * DENSITY ALTITUDE (weather build, step 1): the air each run flew, stored at
 * launch. The column trails even "Flight config", so every column a
 * spreadsheet import already keys on keeps its position.
 */
describe('the density-altitude column', () => {
  it('keeps its position before the new winds-aloft column, in the user’s distance unit', () => {
    // The 4,000 ft / 95 °F worked example, as buildSimRun stores it.
    const da = densityAltitudeM({ launchAltitudeM: 1219.2, temperatureC: 35, pressureHPa: null });
    const { headers, rows } = runsToTable([mkRun('a', { densityAltitudeM: da })], IMPERIAL_UNITS);
    const at = headers.indexOf('Density altitude (ft)');
    // 2,170.810 m is 7,122.08 ft (the build spec said 7,122.07; re-measured).
    expect(rows[0]![at]).toBe(7122.08);
    expect(headers[at - 1]).toBe('Flight config');
    expect(headers[at + 1]).toBe('Winds aloft (levels)');
  });

  it('is an empty cell for a run flown before the field, and for a stored value that is not a number', () => {
    const { headers, rows } = runsToTable([
      mkRun('old'),
      mkRun('bad', { densityAltitudeM: 'x' as unknown as number }),
    ], IMPERIAL_UNITS);
    const at = headers.indexOf('Density altitude (ft)');
    expect(rows[0]![at]).toBe('');
    expect(rows[1]![at]).toBe('');
  });
});


describe('K16 Safe deployment export', () => {
  it.each([[65, 'yes'], [70, 'yes'], [75, 'caution'], [85, 'caution'], [90, 'caution'], [95, 'NO']] as const)(
    'exports %s ft/s as %s in the existing column, including saved booleans and boosters', (fps, expected) => {
      for (const booster of [false, true]) {
        const d = { device: 'Chute', time: 7, velocityAtDeployment: fps * 3048 / 10000,
          descentRate: 4, descentOk: true, openingOk: false } as NonNullable<SimRun['deployments']>[number];
        const r = mkRun('tier', { safeDeployment: false, velocityAtDeployment: 4,
          windLevels: [{ altitude: 10, speed: 4, direction: 0 }, { altitude: 80, speed: 12, direction: 0.2 }],
          deployments: booster ? [] : [d], branches: booster ? [{ name: 'Booster', deployments: [d],
            apogee: 100, tumbles: false, landingRate: 4, safeLandingRate: true }] : [] });
        addRun(r);
        const saved = loadRuns()[0]!;
        const { headers, rows } = runsToTable([saved]);
        const at = headers.indexOf('Safe deployment');
        expect(headers[at - 1]).toBe('Thrust:weight OK');
        expect(headers[at + 1]).toBe('Static margin OK');
        expect(rows[0]![at]).toBe(expected);
        const configAt = headers.indexOf('Flight config'), windAt = configAt + 2;
        expect(headers.slice(configAt, windAt + 3)).toEqual(['Flight config', 'Density altitude (m)', 'Winds aloft (levels)', 'Rail for 15.0 m/s (m)', 'Max dynamic pressure (Pa)']);
        expect(rows[0]![windAt]).toBe(2);
        const csv = runsToCsv([saved]).trim().split(/\r?\n/);
        expect(csv[1]!.split(',')[at]).toBe(expected);
        expect(csv[0]!.split(',')[windAt]).toBe('Winds aloft (levels)');
        expect(csv[1]!.split(',')[windAt]).toBe('2');
        if (!booster && expected === 'caution') expect(rows[0]!.join(' ')).toContain('(caution)');
      }
    });
  it('leaves unknown deployment speed blank', () => {
    const { headers, rows } = runsToTable([mkRun('unknown', { velocityAtDeployment: null, deployments: [] })]);
    expect(rows[0]![headers.indexOf('Safe deployment')]).toBe('');
  });
});

it('persists wind levels and provenance, keeping the wind column before the appended rail column', () => {
  const windLevels = [{ altitude: 10.123456789, speed: 4, direction: 0 }, { altitude: 200, speed: 8, direction: 0.2, standardDeviation: 0.4 }];
  const windProfileSource = { kind: 'ork' as const };
  addRun(mkRun('profile', { windLevels, windProfileSource }));
  const loaded = loadRuns()[0]!;
  expect(loaded.windLevels).toEqual(windLevels);
  expect(loaded.windProfileSource).toEqual(windProfileSource);
  const { headers, rows } = runsToTable([loaded, mkRun('single')]);
  const at = headers.indexOf('Winds aloft (levels)');
  expect(headers[at - 1]).toBe('Density altitude (m)');
  expect(headers[at + 1]).toBe('Rail for 15.0 m/s (m)');
  expect(headers[at + 2]).toBe('Max dynamic pressure (Pa)');
  expect(rows.map((r) => r[at])).toEqual([2, '']);
});

// Stored-state sweep: the .ork writer puts a run's source id in an attribute
// (orkFile runid=), so a non-string one made every Save .ork throw.
it.each([7, {}, true].map(v => [v]))('drops an unreadable stored importedRunId %j, keeping the run', importedRunId => {
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{ ...mkRun('bad'), importedRunId },
    { ...mkRun('good'), importedRunId: 'source-run' }]));
  const [bad, good] = loadRuns();
  expect(() => escapeXmlAttr(summaryOf(bad!).runId!)).not.toThrow();
  expect(bad!.id).toBe('bad');
  expect(bad).not.toHaveProperty('importedRunId');
  expect(good!.importedRunId).toBe('source-run');
  localStorage.clear();
});

/**
 * STORED-STATE SIBLINGS (cloud session 20): a stored run's model fields and a
 * flight the kernel's time limit cut off, read back the way a fresh run reads.
 */
describe('stored runs: aero model fields', () => {
  const csvAero = (runs: SimRun[]) => {
    const table = runsToTable(runs);
    return runs.map((_, i) => table.rows[i]![table.headers.indexOf('Aero model')]);
  };
  it.each([{}, 'quantum', 7, null, { toString: 0 }].map(v => [v]))('drops an unreadable aeroModel %j: model not recorded', aeroModel => {
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([mkRun('bad', { aeroModel } as never)]));
    const runs = loadRuns();
    expect(runs[0]).not.toHaveProperty('aeroModel');
    expect(csvAero(runs)).toEqual(['']);
  });
  it.each(['false', 1, {}, null].map(v => [v]))('drops a non-boolean rogersKbf %j rather than print +kbf', rogersKbf => {
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
      mkRun('super', { aeroModel: 'supersonic', rogersKbf } as never), mkRun('classic', { aeroModel: 'classic', rogersKbf } as never)]));
    const runs = loadRuns();
    for (const r of runs) expect(r).not.toHaveProperty('rogersKbf');
    expect(csvAero(runs)).toEqual(['supersonic', 'classic (Kbf not recorded)']);
  });
  it('keeps every recorded model exactly', () => {
    const stored = [mkRun('a', { aeroModel: 'classic', rogersKbf: true }), mkRun('b', { aeroModel: 'supersonic', rogersKbf: false }),
      mkRun('c', { aeroModel: 'auto-supersonic' }), mkRun('d', { aeroModel: 'hybrid', rogersKbf: true }), mkRun('e')]
      .map(r => ({ ...r, comments: '' }));
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify(stored));
    expect(JSON.stringify(loadRuns())).toBe(JSON.stringify(stored));
  });
});

describe('stored runs: a flight the time limit cut off (audit S6-1)', () => {
  const NO_CRITERIA = { minRodExit: null, minThrustToWeight: null, minApogee: null, maxApogee: null,
    autoDelay: true, includeOOP: false, manufacturers: [], classes: [], impulse: [] };
  /** Stored before v0.193 marked an airborne ending: still descending at the kernel's limit, graded as landed. */
  const airborne = (over: Partial<SimRun> = {}) => mkRun('airborne', {
    comments: '',
    totalFlightTime: 1200, landingRate: 4.2, safeLandingRate: true, groundHitVelocity: null as never,
    landingDistanceM: 900, landingBearingDeg: 90, simWarnings: [],
    deployments: [{ device: 'Drogue', time: 10, altitude: 900, velocityAtDeployment: 5, descentRate: 20, groundSpeed: 21, isLanding: false },
      { device: 'Main', time: 300, altitude: 150, velocityAtDeployment: 20, descentRate: 4.2, groundSpeed: 6, isLanding: true }] as never,
    ...over,
  });
  it.each([
    ['at the limit', {}], ['a step past it', { totalFlightTime: 1200.03 }],
    ['with no warning list', { simWarnings: undefined }],
  ] as [string, Partial<SimRun>][])('reads a run stopped %s as incomplete, as a fresh one reads', (_name, over) => {
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([airborne(over)]));
    const [r] = loadRuns();
    expect(runStoppedEarly(r!)).toBe(true);
    expect(KERNEL_MAX_FLIGHT_TIME_S).toBe(1200);
    expect(r!.simWarnings![0]).toEqual(incompleteFlightWarning(undefined, r!.totalFlightTime, false));
    expect(r!.simWarnings![0]!.message).toMatch(/^The flight ended at T\+1200\.\d\d s before ground contact was recorded\. Maximum flight time \(1200 s, Launch conditions\) stops the simulation even if the rocket is still in the air\. The flight is incomplete\. Landing rate and landing drift are unavailable\. The recovery weight is also unavailable\.$/);
    expect([r!.landingRate, r!.safeLandingRate, r!.landingDistanceM, r!.landingBearingDeg]).toEqual([null, null, null, null]);
    expect(r!.deployments!.map(d => [d.descentRate, d.groundSpeed])).toEqual([[20, 21], [null, null]]);
    expect(gradeBatchRun(r!, NO_CRITERIA)).toContain('flight stopped early');
    const table = runsToTable([r!]);
    for (const h of ['Landing rate OK', 'Landing bearing (deg from N)']) expect(table.rows[0]![table.headers.indexOf(h)]).toBe('');
    expect(table.rows[0]![table.headers.findIndex(h => h.startsWith('Landing rate ('))]).toBe('');
    expect(table.rows[0]![table.headers.findIndex(h => h.startsWith('Landing distance ('))]).toBe('');
  });
  it.each(['0.192', '0.193', '0.270'])('a run of v%s at the limit without a landing reads as stopped early', appVersion => {
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([airborne({ appVersion })]));
    expect(runStoppedEarly(loadRuns()[0]!)).toBe(true);
  });
  it('Dec21:A1028:13 repairs a run that names no app version', () => {
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([airborne({ totalFlightTime: 1199.9 })]));
    expect(runStoppedEarly(loadRuns()[0]!)).toBe(true);
  });
  it.each([[1199.9, 1200], [29.5, 30]])('Dec21:A1028:13 repairs a last sample at %s s for a %s s limit', (time, limit) => {
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
      airborne({ totalFlightTime: time, maxFlightTimeS: limit, appVersion: '0.192' }),
    ]));
    const [run] = loadRuns();
    expect(runStoppedEarly(run!)).toBe(true);
    expect(run!.simWarnings).toEqual([incompleteFlightWarning(undefined, time, false, limit)]);
    expect([run!.landingRate, run!.safeLandingRate, run!.landingDistanceM, run!.landingBearingDeg]).toEqual([null, null, null, null]);
    expect(gradeBatchRun(run!, NO_CRITERIA)).toContain('flight stopped early');
  });
  it.each([
    ['landed', mkRun('landed', { comments: '', totalFlightTime: 95.5, landingRate: 4.2, safeLandingRate: true, simWarnings: [] })],
    ['landed at the time limit', airborne({ groundHitVelocity: 6 })],
    ['landed one sample before the limit', airborne({ totalFlightTime: 1199.9, groundHitVelocity: 0 })],
    ['landing event one sample before the limit, impact speed unavailable', airborne({ totalFlightTime: 1199.9, mainFlightEvents: { apogee: true, landing: true } })],
    ['v0.193 run that ended just before the limit', airborne({ totalFlightTime: 1199.9, appVersion: '0.193' })],
    ['run with a newer export context that ended just before the limit', airborne({ totalFlightTime: 1199.9, exportContext: runExportContext(DEFAULT_CONDITIONS) })],
    ['ended more than a step before the limit', airborne({ totalFlightTime: 1199.49 })],
    ['ended at 1100 s', airborne({ totalFlightTime: 1100 })],
    ['landed before later queued events', airborne({ groundHitVelocity: 0, totalFlightTime: 1300 })],
    ['already stopped early', airborne({ simWarnings: [{ key: 'SIM_ABORT', priority: 'HIGH', message: 'Stopped.' }] })],
    ['already incomplete', airborne({ simWarnings: [{ key: 'INCOMPLETE_FLIGHT', priority: 'HIGH', message: 'Ended.' }] })],
    ['imported from a file', airborne({ importedSummary: true, staticMarginOk: null })],
    ['with no flight time', airborne({ totalFlightTime: undefined as never })],
  ] as [string, SimRun][])('leaves a %s run byte-identical through the store and the CSV', (_name, run) => {
    const raw = JSON.stringify([run]);
    localStorage.setItem('online-openrocket.sim-runs.v1', raw);
    const loaded = loadRuns();
    expect(JSON.stringify(loaded)).toBe(raw);
    expect(runsToCsv(loaded)).toBe(runsToCsv(JSON.parse(raw) as SimRun[]));
  });
});

it.each([
  { name: 'aligned', types: ['ground-wind', 'opening-speed'], expected: ['ground-wind', 'opening-speed'] },
  { name: 'short', types: ['ground-wind'], expected: undefined },
  { name: 'long', types: ['ground-wind', 'opening-speed', null], expected: undefined },
  { name: 'not an array', types: 'ground-wind', expected: undefined },
  { name: 'unknown ID', types: ['future', 'opening-speed'], expected: [null, 'opening-speed'] },
])('normalizes run comment types on load, merge and save ($name)', ({ types, expected }) => {
  const run = mkRun('types', { comments: 'Wind | Opening', commentLevels: ['caution', 'warning'],
    commentTypes: types as SimRun['commentTypes'] });
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([run]));
  expect(loadRuns()[0]?.commentTypes).toEqual(expected);
  const [merged] = appendImportedRuns([], [{ ...run, commentTypes: ['delay-offset', 'delay-offset'],
    simWarnings: [{ key: 'HighSpeedDeployment', message: 'Opened fast' }] }]);
  expect(merged?.simWarnings?.map(warning => warning.key)).toContain('HighSpeedDeployment');
  expect(merged?.commentTypes).toEqual(expected);
  clearRuns();
  expect(addRuns([run])[0]?.commentTypes).toEqual(expected);
  expect(JSON.parse(localStorage.getItem('online-openrocket.sim-runs.v1')!)[0].commentTypes).toEqual(expected);
});
