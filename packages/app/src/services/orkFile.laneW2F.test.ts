// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { ringInstanceOffsets } from '../tree/assembly.js';
import { KERNEL_DEFAULT_FIN_POINTS } from '../tree/kernelDefaults.js';
import { finAnglesAmong } from '../tree/mountAngle.js';
import { defaultTree, motorMounts } from '../tree/treeModel.js';
import { applyImportPlan, planImport } from './importApply.js';
import { resolveFlightState } from './flightState.js';
import { prepareOrkExport } from './exportAssembly.js';
import { exToMotorSpec, parseEng } from './exMotors.js';
import type { FlightOverrides, MountMotor } from '../model/design.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { exportOrk, importOrk } from './orkFile.js';
import { planSummaryImport, summaryDocument } from './orkFlightData.js';
import { exportRkt, importRkt } from './rocksimFile.js';
import { loadSession } from './session.js';
import { loadRuns } from './simStore.js';
import { shortHash } from './simReport.js';
import { simulateDesign } from './simulateDesign.js';
import { escapeXmlAttr, MAX_FIN_POINTS } from './xmlUtil.js';

const configuration = (id: string) => `<motorconfiguration configid="${id}"/>`;
const part = (xml: string) => `<openrocket version="1.10">${xml}</openrocket>`;
const fixture = (components: string, configs = '', sims = '', fields = '') => part(`<rocket>${configs}${fields}`
  + `<subcomponents><stage><subcomponents>${components}</subcomponents></stage></subcomponents></rocket>`
  + `<simulations>${sims}</simulations>`);
const simulation = (id: string, conditions: string, extra = '', name = id) => `<simulation><name>${name}</name>`
  + `<conditions><configid>${id}</configid>${conditions}</conditions>${extra}</simulation>`;
const parts = (opened: ReturnType<typeof importOrk>) => opened.tree.components[0]!.children!;
const save = (opened: ReturnType<typeof importOrk>, extra: Partial<Parameters<typeof exportOrk>[0]> = {}) => exportOrk({
  ...opened, launch: { ...DEFAULT_CONDITIONS, ...opened.launch }, activeConfigId: opened.chosenConfigId, ...extra,
});
const motor = (id: string) => `<motor configid="${id}"><designation>Test motor</designation><delay>4</delay></motor>`;
const tube = (content: string) => `<bodytube>${content}</bodytube>`;
const mount = (content: string, attrs = '') => tube(`<motormount${attrs}>${content}</motormount>`);
const densePoints = Array.from({ length: MAX_FIN_POINTS }, (_, i) => {
  const x = i / (MAX_FIN_POINTS - 1);
  return [x, x * (1 - x)];
});

it('S1a-4 bounds quadratic validation across dense fin sets', () => {
  const points = densePoints.map(([x, y]) => `<point x="${x}" y="${y}"/>`).join('');
  const fin = (name: string) => `<freeformfinset><name>${name}</name><finpoints>${points}</finpoints></freeformfinset>`;
  const opened = importOrk(fixture(tube(`<subcomponents>${Array.from({ length: 5 }, (_, i) => fin(`Fin ${i + 1}`)).join('')}</subcomponents>`)));
  const sets = parts(opened)[0]!.children!;
  expect(sets.slice(0, 4).map(fin => (fin['points'] as unknown[]).length)).toEqual(Array(4).fill(MAX_FIN_POINTS));
  expect((sets[4]!['points'] as unknown[]).length).toBe(KERNEL_DEFAULT_FIN_POINTS.length);
  expect(opened.notes.join('\n')).toMatch(/Fin 5.*combined fin outline limit.*default outline/i);
});

it('S1a-4 shares the outline budget across freeform sets in a RockSim import', () => {
  const points = densePoints.map(([x, y]) => `${x! * 1000},${y! * 1000}`).join('|');
  const fins = Array.from({ length: 5 }, (_, i) => `<CustomFinSet><Name>Fin ${i + 1}</Name><PointList>${points}</PointList></CustomFinSet>`).join('');
  const opened = importRkt('<RockSimDocument><DesignInformation><RocketDesign><StageCount>1</StageCount><Stage3Parts>'
    + `<BodyTube><Len>1000</Len><AttachedParts>${fins}</AttachedParts></BodyTube>`
    + '</Stage3Parts></RocketDesign></DesignInformation></RockSimDocument>');
  expect(opened.notes.join('\n')).toMatch(/Fin 5.*combined fin outline limit.*default outline/i);
  const sets = opened.tree.components[0]!.children![0]!.children!;
  expect(sets[4]!['points']).toEqual(KERNEL_DEFAULT_FIN_POINTS);
  sets[4]!['points'] = sets[0]!['points'];
  const notes: string[] = [];
  exportRkt({ name: 'Dense RockSim fins', tree: opened.tree, notes });
  expect(notes.join('\n')).toMatch(/combined fin outline limit.*reopen/i);
});

it('S1a-4 spends its intersection budget only on outlines reaching that check and warns on Save', () => {
  const points = densePoints.map(([x, y]) => `<point x="${x}" y="${y}"/>`).join('');
  const invalid = points.replace('<point x="0" y="0"/>', '<point x="1001" y="0"/>');
  const fin = (outline: string) => `<freeformfinset><finpoints>${outline}</finpoints></freeformfinset>`;
  const open = (fins: string) => importOrk(fixture(tube(`<subcomponents>${fins}</subcomponents>`)));
  const opened = open(fin(invalid) + fin(points).repeat(4));
  expect(parts(opened)[0]!.children!.slice(1).map(f => (f['points'] as unknown[]).length)).toEqual(Array(4).fill(MAX_FIN_POINTS));
  const sets = parts(opened)[0]!.children!;
  sets[0]!['points'] = sets[1]!['points'];
  const notes: string[] = [];
  const xml = save(opened, { notes });
  expect(notes.join('\n')).toMatch(/combined fin outline limit.*reopen/i);
  expect(parts(importOrk(xml))[0]!.children![4]!['points']).toEqual(KERNEL_DEFAULT_FIN_POINTS);
}, 30_000);

it('S1a-5 writes one app flight outside preserved named runs of the same configuration', () => {
  const ext = '<extension extensionid="custom.Model"/>';
  const opened = importOrk(fixture(tube(''), configuration('a'),
    simulation('a', '', '', 'Original plain') + simulation('a', '', ext, 'Original extension')));
  const xml = save(opened, { flightData: { a: { aeroModel: 'classic', runId: 'app-flight', maxAltitude: 123 } } });
  expect(xml.match(/runid="app-flight"/g)).toHaveLength(1);
  expect(xml).toMatch(/status="notsimulated">\s*<name>Original plain<\/name>/);
  expect(xml).toMatch(/status="notsimulated">\s*<name>Original extension<\/name>/);
  expect(xml).toMatch(/status="uptodate"[^>]*>\s*<name>MMRocket Sim flight<\/name>/);
  expect(xml).toContain(ext);
  const resaved = save(importOrk(xml), { flightData: { a: { aeroModel: 'classic', runId: 'app-flight', maxAltitude: 123 } } });
  expect(resaved.match(/<name>MMRocket Sim flight<\/name>/g)).toHaveLength(1);
});

it('S1a-5 retains the old app flight row after desktop Save removes its marker', () => {
  const ext = '<extension extensionid="custom.Model"/>';
  const opened = importOrk(fixture(tube(''), configuration('a'), simulation('a', '', ext, 'Original extension')));
  const firstSave = save(opened, { flightData: { a: { aeroModel: 'classic', runId: 'old-app-flight', maxAltitude: 123 } } });
  expect(firstSave).toContain('mmrappflight="true"');
  // Desktop OpenRocket keeps the name and writes status as the sole simulation attribute.
  const desktopSave = firstSave.replace(' mmrappflight="true"', '');
  const reopened = importOrk(desktopSave);
  const secondSave = save(reopened, { flightData: { a: { aeroModel: 'classic', runId: 'new-app-flight', maxAltitude: 234 } } });
  expect(secondSave.match(/<name>MMRocket Sim flight<\/name>/g)).toHaveLength(2);
  expect(secondSave).toMatch(/<simulation status="notsimulated">\s*<name>MMRocket Sim flight<\/name>/);
  expect(secondSave).toMatch(/<simulation status="uptodate" mmrappflight="true">\s*<name>MMRocket Sim flight<\/name>/);
  expect(secondSave.match(/runid="new-app-flight"/g)).toHaveLength(1);
});

it('S1a-5 keeps named source simulations when the extra app result would exceed the Save limit', () => {
  const sims = Array.from({ length: 1000 }, (_, i) => simulation('a', '',
    i === 0 ? '<extension extensionid="custom.Model"/>' : '', `Source ${i}`)).join('');
  const opened = importOrk(fixture(tube(''), configuration('a'), sims));
  const notes: string[] = [];
  const xml = save(opened, { notes, flightData: { a: { aeroModel: 'classic', maxAltitude: 123 } } });
  expect(xml.match(/<name>Source \d+<\/name>/g)).toHaveLength(1000);
  expect(xml).toContain('extensionid="custom.Model"');
  expect(xml).not.toContain('<name>MMRocket Sim flight</name>');
  expect(notes.join('\n')).toMatch(/app.*result.*omitted.*simulation limit/i);
  expect(() => importOrk(xml)).not.toThrow();
});

it('S1a-6 discloses shared settings on save only for a file with distinct launch settings', () => {
  const first = simulation('a', '<launchaltitude>100</launchaltitude>');
  const second = (alt: number) => simulation('b', `<launchaltitude>${alt}</launchaltitude>`);
  const open = (alt: number) => importOrk(fixture(tube(''), configuration('a') + configuration('b'), first + second(alt)));
  const notes: string[] = [];
  save(open(200), { notes });
  expect(notes.join('\n')).toMatch(/different launch settings.*every simulation/);
  const equalNotes: string[] = [];
  save(open(100), { notes: equalNotes });
  expect(equalNotes.join('\n')).not.toContain('different launch settings');
});

it.each([
  ['<launchrodangle>35</launchrodangle>', '<launchrodangle>45</launchrodangle>', true],
  ['', '<launchrodangle>0</launchrodangle><timestep>0.05</timestep><maxtime>1200</maxtime>', false],
  ['', '<atmosphere model="isa"/><launchaltitude>0</launchaltitude><launchlatitude>28.61</launchlatitude><launchlongitude typed="true">-80.6</launchlongitude>', false],
])('S1a-6 compares unclamped source launch settings and canonical defaults (%s / %s)', (a, b, distinct) => {
  const opened = importOrk(fixture(tube(''), configuration('a') + configuration('b'), simulation('a', a) + simulation('b', b)));
  const notes: string[] = [];
  save(opened, { notes });
  expect(notes.some(note => note.includes('different launch settings'))).toBe(distinct);
});

it('S1a-6 distinguishes identical wind levels with different unresolved altitude references', () => {
  const profile = (ref: string) => `<windmodeltype>multilevel</windmodeltype><wind model="multilevel" altituderef="${ref}">`
    + '<windlevel altitude="500" speed="2" direction="0"/><windlevel altitude="1500" speed="2" direction="0"/></wind>';
  const config = configuration('a') + configuration('b');
  const msl = profile('msl');
  const agl = profile('agl');
  for (const [second, distinct] of [[agl, true], [msl, false]] as const) {
    const opened = importOrk(fixture(tube(''), config, simulation('a', msl) + simulation('b', second)));
    const notes: string[] = [];
    save(opened, { notes });
    expect(notes.some(note => note.includes('different launch settings'))).toBe(distinct);
  }
});

it('S1a-5 warns on save when a second simulation states different humidity', () => {
  const atmosphere = (humidity: number) => `<atmosphere model="extendedisa"><baserelativehumidity>${humidity}</baserelativehumidity></atmosphere>`;
  const opened = importOrk(fixture(tube(''), configuration('a') + configuration('b'),
    simulation('a', atmosphere(0.2)) + simulation('b', atmosphere(0.8))));
  const notes: string[] = [];
  save(opened, { notes });
  expect(notes.join('\n')).toContain('different launch settings');
});

it('S1a-5 compares unsupported table attributes before deciding that launch settings agree', () => {
  const table = (cd: number) => `<draglookup><row mach="1" cd="${cd}"/></draglookup>`;
  const opened = importOrk(fixture(tube(''), configuration('a') + configuration('b'),
    simulation('a', table(0.2)) + simulation('b', table(0.8))));
  const notes: string[] = [];
  save(opened, { notes });
  expect(notes.join('\n')).toContain('different launch settings');
});

const averageWind = '<wind model="average"><speed>2</speed></wind>';
const levelWind = '<wind model="multilevel" altituderef="agl"><windlevel altitude="0" speed="12" direction="0"/></wind>';
it.each([
  [levelWind + averageWind, 2],
  [averageWind + levelWind, 12],
  [levelWind + averageWind.replace('average', 'Average'), 12],
  [levelWind + levelWind.replace('multilevel', 'MultiLevel').replace('speed="12"', 'speed="8"'), 12],
  ['<windmodeltype>MultiLevel</windmodeltype>' + levelWind + averageWind, 2],
  ['<windmodeltype>Average</windmodeltype>' + averageWind + levelWind, 12],
])('S1a-b3 uses the last wind selector in %s', (conditions, speed) => {
  const opened = importOrk(fixture(tube(''), configuration('a'), simulation('a', conditions)));
  expect(opened.launch?.windAverage).toBe(speed);
  expect(!!opened.launch?.windLevels).toBe(speed === 12);
});

it('S1a-1 projects wind provenance before saving it again', () => {
  const source = escapeXmlAttr(`{"kind":"ork","large":"${'x'.repeat(20000)}","nested":${'['.repeat(2000)}0${']'.repeat(2000)}}`);
  const opened = importOrk(fixture(tube(''), configuration('a'),
    simulation('a', levelWind.replace('altituderef="agl"', `altituderef="agl" mmrsource="${source}"`))));
  expect(opened.launch?.windProfileSource).toEqual({ kind: 'ork' });
  expect(save(opened)).not.toContain('large');
});

const warningBlock = (json: string) => `<simwarnings version="1">${json}</simwarnings>`;
const warningsIn = (blocks: string) => '<aeromodel>classic</aeromodel><flightdata maxaltitude="123"/>' + blocks;
it.each(['{}', '[{}]'])('S1a-b9 keeps a readable stop warning when the next setter is %s', invalid => {
  const good = warningBlock('[{"key":"SIM_ABORT","message":"Stopped early"}]');
  const opened = importOrk(fixture(tube(''), configuration('a'), simulation('a', '', warningsIn(good + warningBlock(invalid)))));
  expect(opened.storedSimulations?.[0]?.data.simWarnings).toEqual([{ key: 'SIM_ABORT', message: 'Stopped early' }]);
  expect(opened.notes.join('\n')).toContain('The previous readable warnings were kept.');
});

it.each([false, true])('round 2 S1a-g4 names the document budget and accepts an empty list (critical warnings %s)', hasCritical => {
  const ordinary = Array.from({ length: 900 }, () => ({ key: 'Ordinary', message: 'a'.repeat(250) }));
  const critical = [
    { key: 'SIM_ABORT', message: 'Stopped on the pad' },
    { key: 'INCOMPLETE_FLIGHT', message: 'The flight was incomplete' },
    { key: 'CriticalOne', priority: 'HIGH', message: 'First high-priority warning' },
    { key: 'CriticalTwo', priority: 'HIGH', message: 'Second high-priority warning' },
  ];
  const withWarnings = (rows: unknown[]) => simulation('a', '', warningsIn(warningBlock(JSON.stringify(rows))));
  const opened = importOrk(fixture(tube(''), configuration('a'),
    withWarnings(ordinary).repeat(4) + withWarnings([...ordinary, ...(hasCritical ? critical : [])]) + withWarnings([])));
  const summaries = opened.storedSimulations!;
  expect(summaries[4]!.data.simWarnings).toEqual([
    ...(hasCritical ? critical : []), expect.objectContaining({ key: 'StoredWarningsUnavailable' }),
  ]);
  if (!hasCritical) expect(opened.notes.join('\n')).toContain('No warning details were kept.');
  expect(summaries[5]!.data.simWarnings).toEqual([]);
  expect(opened.notes.join('\n')).toContain('total warning limit for this file');
});

it('round 2 S1a-g4 bounds the warnings written across all configurations', () => {
  const ordinary = Array.from({ length: 900 }, () => ({ key: 'Joint', message: 'a'.repeat(250) }));
  const critical = [{ key: 'SIM_ABORT', message: 'Stopped on the pad' }];
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  const opened = importOrk(fixture(mount(ids.map(motor).join('')), ids.map(configuration).join('')));
  const notes: string[] = [];
  const flightData = Object.fromEntries(ids.map((id, i) => [id, { importedSummary: true, maxAltitude: 123,
    aeroModel: 'classic' as const, simWarnings: i < 4 ? ordinary : i === 4 ? [...ordinary, ...critical] : [] }]));
  const xml = save(opened, { flightData, notes });
  expect(notes.join('\n')).toContain('total warning limit for this file');
  const reopened = importOrk(xml);
  expect(reopened.noteTiers?.some(note => note.kind === 'I28.stored-warnings')).toBeFalsy();
  expect(reopened.storedSimulations?.find(sim => sim.configId === 'e')?.data.simWarnings)
    .toEqual([...critical, expect.objectContaining({ key: 'StoredWarningsUnavailable' })]);
  expect(reopened.storedSimulations?.find(sim => sim.configId === 'f')?.data.simWarnings).toEqual([]);
});

it('round 2 S1a-g4 leaves room for actual warning lists only', () => {
  const ordinary = Array.from({ length: 900 }, () => ({ key: 'Joint', message: 'a'.repeat(250) }));
  const ids = Array.from({ length: 160 }, (_, i) => `c${i}`);
  const opened = importOrk(fixture(mount(ids.map(motor).join('')), ids.map(configuration).join(''),
    ids.map((id, i) => simulation(id, '', warningsIn(i < 4 ? warningBlock(JSON.stringify(ordinary)) : ''))).join('')));
  expect(opened.storedSimulations?.slice(0, 4).map(sim => sim.data.simWarnings?.length)).toEqual([900, 900, 900, 900]);
  const notes: string[] = [];
  const flightData = Object.fromEntries(ids.slice(0, 4).map(id => [id, { importedSummary: true,
    maxAltitude: 123, aeroModel: 'classic' as const, simWarnings: ordinary }]));
  const reopened = importOrk(save(opened, { flightData, notes }));
  expect(notes.join('\n')).not.toContain('total warning limit for this file');
  expect(reopened.storedSimulations?.map(sim => sim.data.simWarnings?.length)).toEqual([900, 900, 900, 900]);
});

it('S1a-g4 bounds oversized warning messages and the total of individually readable warning blocks', () => {
  const huge = warningBlock(JSON.stringify([{ key: 'SIM_ABORT', message: 'x'.repeat(50000) }]));
  const small = warningBlock(JSON.stringify([{ key: 'SIM_ABORT', message: 'y'.repeat(12000) }]));
  const sims = simulation('a', '', warningsIn(huge)) + Array.from({ length: 100 }, () => simulation('a', '', warningsIn(small))).join('');
  const opened = importOrk(fixture(tube(''), configuration('a'), sims));
  const warnings = opened.storedSimulations!.map(sim => sim.data.simWarnings!);
  expect(warnings[0]!.map(w => w.key)).toEqual(['SIM_ABORT', 'StoredWarningsUnavailable']);
  expect(warnings.at(-1)!.map(w => w.key)).toEqual(['SIM_ABORT', 'StoredWarningsUnavailable']);
  expect(JSON.stringify(warnings).length).toBeLessThan(1100000);
});

it('S1a-b12 names degrees when keeping the previous cant', () => {
  const opened = importOrk(fixture(tube('<subcomponents><trapezoidfinset><cant>2</cant><cant>bad</cant></trapezoidfinset></subcomponents>')));
  expect(opened.notes.join('\n')).toMatch(/keeping the previous value \(2°\)/);
});

it.each([false, true])('S1a-8 replays conflicting average wind setters (modern last = %s)', modernLast => {
  const modern = '<wind model="average"><speed>4</speed><direction>1.5707963267948966</direction><standarddeviation>0.5</standarddeviation></wind>';
  const legacy = '<windaverage>-8</windaverage>';
  const conditions = (modernLast ? legacy + modern : modern + legacy)
    + '<launchintowind>false</launchintowind><launchroddirection>90</launchroddirection>';
  const { launch } = importOrk(fixture(tube(''), configuration('a'), simulation('a', conditions)));
  expect(launch?.windAverage).toBe(modernLast ? 4 : 8);
  expect(launch?.windStdDev).toBe(modernLast ? 0.5 : 1);
  expect(Math.abs(launch!.launchRodAimDeg!)).toBe(modernLast ? 0 : 180);
});

it.each([
  ['<windturbulence>0.1</windturbulence><windaverage>10</windaverage>', 10, 0],
  ['<windaverage>10</windaverage><windturbulence>0.1</windturbulence>', 10, 1],
  ['<wind model="average"><standarddeviation>0.5</standarddeviation><speed>4</speed></wind>', 4, 4],
  ['<wind model="average"><speed>4</speed><standarddeviation>0.5</standarddeviation></wind>', 4, 0.5],
  ['<windturbulence>0.1</windturbulence>', undefined, undefined],
  ['<windaverage>0</windaverage><windturbulence>0.1</windturbulence>', 0, 0],
] as const)('S1a-8 reads ordered wind fields %s', (conditions, speed, deviation) => {
  const { launch } = importOrk(fixture(tube(''), '', simulation('a', conditions)));
  expect(launch?.windAverage).toBe(speed);
  expect(launch?.windStdDev).toBe(deviation);
});

it('S1a-8 reports negative deviation before a subsequent speed change', () => {
  const wind = '<wind model="average"><standarddeviation>-0.5</standarddeviation><speed>4</speed></wind>';
  const opened = importOrk(fixture(tube(''), '', simulation('a', wind)));
  expect(opened.launch?.windStdDev).toBe(0);
  expect(opened.notes.join('\n')).toContain('wind gust standard deviation');
});

it('S1a-11 only indexes ignition entries for accepted configurations', () => {
  const rows = Array.from({ length: 512 }, (_, i) => [`removed-${i}`, 'launch', 1]);
  rows.push(['removed-invalid', 'nonexistent', 0], ['a', 'burnout', 2]);
  const set = vi.spyOn(Map.prototype, 'set');
  let opened: ReturnType<typeof importOrk>;
  let staleEntries: number;
  try {
    opened = importOrk(fixture(mount(motor('a'), ` mmrignitions="${escapeXmlAttr(JSON.stringify(rows))}"`), configuration('a')));
    staleEntries = set.mock.calls.filter(([key]) => typeof key === 'string' && key.startsWith('removed-')).length;
  } finally { set.mockRestore(); }
  expect(opened.configs[0]!.ignitions?.[parts(opened)[0]!.id!]).toEqual({ event: 'burnout', delay: 2 });
  expect(staleEntries).toBe(0);
  expect(opened.notes.join('\n')).toContain('invalid mmrignitions');
});

it.each([
  ['mass', '0.7', '0.2', false, false],
  ['CG', '0.5', '0.3', false, false],
  ['mass application flag', '0.5', '0.2', true, false],
  ['CG application flag', '0.5', '0.2', false, true],
])('S1a-b1 marks a flight outdated for a stage override difference in %s', (_field, mass, cg, subMass, subCg) => {
  const overrides = (weight: string, position: string, applyMass: boolean, applyCg: boolean) =>
    `<overridemass>${weight}</overridemass><massoverridden>true</massoverridden>`
    + `<overridecg>${position}</overridecg><cgoverridden>true</cgoverridden>`
    + `<overridesubcomponentsmass>${applyMass}</overridesubcomponentsmass><overridesubcomponentscg>${applyCg}</overridesubcomponentscg>`;
  const opened = importOrk(part('<rocket><motorconfiguration configid="a"/><motorconfiguration configid="b"/>'
    + `<subcomponents><stage>${overrides('0.5', '0.2', false, false)}`
    + `<stagemassconfiguration configid="b">${overrides(mass, cg, subMass, subCg)}</stagemassconfiguration>`
    + '<subcomponents><bodytube/></subcomponents></stage></subcomponents></rocket>'));
  const data = { maxAltitude: 123, aeroModel: 'classic' as const };
  const reread = importOrk(save(opened, { flightData: { a: data, b: data } }));
  expect(reread.storedSimulations?.map(sim => [sim.configId, sim.status])).toEqual([['a', 'uptodate'], ['b', 'outdated']]);
  expect(reread.storedSimulations?.[1]?.data.maxAltitude).toBe(123);
});

it('S1a-b3 captures bare ignition at each motor, then applies scoped overrides', () => {
  const opened = importOrk(fixture(mount('<ignitionevent>launch</ignitionevent><ignitiondelay>1</ignitiondelay>'
    + motor('a') + '<ignitionevent>never</ignitionevent><ignitiondelay>3</ignitiondelay>'
    + motor('b') + '<ignitionconfiguration configid="a"><ignitiondelay>2</ignitiondelay></ignitionconfiguration>'),
  configuration('a') + configuration('b')));
  const id = parts(opened)[0]!.id!;
  expect(opened.configs.map(c => [c.motors[id]!.ignitionEvent, c.motors[id]!.ignitionDelay])).toEqual([['launch', 2], ['never', 3]]);
  expect(opened.motors[id]).toMatchObject({ ignitionEvent: 'launch', ignitionDelay: 2 });
});

it('S1a-b3 replays split legacy ignition fields over the captured unkeyed motor tuple', () => {
  const opened = importOrk(fixture(mount('<ignitionevent>launch</ignitionevent><ignitiondelay>1</ignitiondelay>'
    + motor('').replace(' configid=""', '') + '<ignitionevent>never</ignitionevent><ignitiondelay>3</ignitiondelay>'
    + '<ignitionconfiguration><ignitionevent>burnout</ignitionevent></ignitionconfiguration>'
    + '<ignitionconfiguration><ignitiondelay>2</ignitiondelay></ignitionconfiguration>')));
  const id = parts(opened)[0]!.id!;
  expect(opened.motors[id]).toMatchObject({ ignitionEvent: 'burnout', ignitionDelay: 2 });
  expect(opened.tree.ignitionDefaults?.[id]).toEqual({ event: 'never', delay: 3 });
});

it('S1a-b3 opens, flies and saves the captured ignition of an unkeyed motor', async () => {
  const tree = defaultTree();
  const originalId = motorMounts(tree)[0]!.id!;
  const xml = exportOrk({ name: 'Unkeyed ignition', tree, motors: { [originalId]: {
    designation: 'Test motor', diameter: 0.018, length: 0.07, delay: 4, ignitionEvent: 'launch', ignitionDelay: 1,
  } } }).replace(/<motorconfiguration\b[\s\S]*?<\/motorconfiguration>/g, '')
    .replace(/<motor configid="[^"]*">/, '<motor>')
    .replace('</motor>', '</motor><ignitionevent>never</ignitionevent><ignitiondelay>3</ignitiondelay>');
  const opened = importOrk(xml);
  const id = motorMounts(opened.tree)[0]!.id!;
  const ex = parseEng('Test 18 70 4 0.01 0.025 Home\n0 0\n0.1 10\n1 0\n')[0]!;
  const loaded: MountMotor = { label: 'Test motor', meta: { label: 'Test motor' }, spec: exToMotorSpec(ex, 4),
    ignition: { event: 'launch', delay: 1 } };
  const plan = planImport(opened, { working: { [id]: { motor: loaded, note: '' } }, configs: {} }, {
    launch: DEFAULT_CONDITIONS, text: { mass: String, length: String },
  });
  let detached: FlightOverrides = {};
  const ignore = () => {};
  applyImportPlan(plan, {
    history: { reset: ignore }, setMountMotors: ignore, setUnmatchedRefs: ignore, setSavedConfigs: ignore,
    setDetachedOverrides: value => { detached = value; }, setActiveConfigId: ignore, setLaunch: ignore,
    setMeasured: ignore, setMachAlt: ignore, setNote: ignore, setShroudPrompt: ignore, markSaved: ignore,
  });
  const s = plan.snapshot;
  expect(resolveFlightState(s.tree, s.savedConfigs, s.activeConfigId, detached, s.mountMotors)
    .mountMotors[id]!.ignition).toEqual({ event: 'launch', delay: 1 });
  expect((await simulateDesign({ ...s, detachedOverrides: detached })).result.summary.maxAltitude).toBeGreaterThan(0);
  const { design } = prepareOrkExport({ snapshot: s, assigned: Object.entries(s.mountMotors), unmatchedRefs: {},
    exLibrary: () => [], flown: {}, flightData: {} });
  const reopened = importOrk(exportOrk(design));
  const newId = motorMounts(reopened.tree)[0]!.id!;
  expect(reopened.tree.ignitionDefaults?.[newId]).toEqual({ event: 'never', delay: 3 });
  expect(reopened.motors[newId]).toMatchObject({ ignitionEvent: 'launch', ignitionDelay: 1 });
}, 30_000);

it('S1a-b4 uses the retained site for MSL wind, surface values, and manual rod aim', () => {
  const wind = '<wind model="multilevel" altituderef="msl">'
    + '<windlevel altitude="1000" speed="2" direction="0" standarddeviation="0"/>'
    + '<windlevel altitude="1500" speed="5" direction="1.5707963267948966" standarddeviation="1"/>'
    + '</wind><launchintowind>false</launchintowind><launchroddirection>90</launchroddirection>';
  const xml = fixture(tube(''), configuration('a'), simulation('a', wind));
  const { launch } = planImport(importOrk(xml), { working: {}, configs: {} }, {
    launch: { ...DEFAULT_CONDITIONS, launchAltitudeM: 1500 }, text: { mass: String, length: String },
  }).snapshot;
  expect(launch?.windLevels?.map(level => level.altitude)).toEqual([-500, 0]);
  expect(launch).toMatchObject({ windAverage: 5, windStdDev: 1, launchRodAimDeg: 0 });
});

it('S1a-b5 infers configurations only from mounts the reader opens', () => {
  const phantom = `<unsupported><subcomponents>${mount(motor('phantom'))}</subcomponents></unsupported>`;
  const stray = `<nosecone><motormount>${motor('stray')}</motormount></nosecone>`;
  const opened = importOrk(fixture(phantom + stray + mount(motor('real'))));
  expect(opened.configs.map(c => c.id)).toEqual(['real']);
  expect(opened.chosenConfigId).toBe('real');
  expect(Object.keys(opened.motors)).toHaveLength(1);
});

it('S1a-b5 reports zero imported motors when declared configurations have only discarded motors', () => {
  const phantom = `<unsupported><subcomponents>${mount(motor('a'))}</subcomponents></unsupported>`;
  const opened = importOrk(fixture(phantom + tube(''), configuration('a') + configuration('b')));
  expect(opened.notes.join('\n')).toContain('carried no motors to import');
});

it.each(['freeformfinset', 'trapezoidfinset', 'ellipticalfinset', 'tubefinset'])('S1a-b6 replays count aliases on %s', type => {
  const open = (tags: string) => parts(importOrk(fixture(`<${type}>${tags}</${type}>`)))[0]!['finCount'];
  expect.soft(open('<instancecount>4</instancecount>')).toBe(4);
  expect.soft(open('<fincount>2</fincount><instancecount>4</instancecount><fincount>bad</fincount>')).toBe(4);
  expect(open('<instancecount>4</instancecount><fincount>2</fincount>')).toBe(2);
});

it.each(['1e308', '-1e308'])('S1a-b9 rejects an extreme rotation (%s) and keeps the fin placements distinct', extreme => {
  const opened = importOrk(fixture(tube(`<subcomponents><freeformfinset><rotation>45</rotation><rotation>${extreme}</rotation></freeformfinset></subcomponents>`)));
  const fins = parts(opened)[0]!.children!;
  expect.soft(fins[0]!['rotation']).toBeCloseTo(Math.PI / 4);
  expect.soft(new Set(finAnglesAmong(fins)).size).toBe(3);
  expect.soft(opened.notes.join('\n')).toContain('invalid <rotation> value');
  const degrees = Number(save(opened).match(/<rotation>(.*?)<\/rotation>/)?.[1]);
  expect(degrees).toBeCloseTo(45);
});

it.each(['podset', 'parallelstage'])('S1a-b9 keeps %s instances distinct after an extreme clock angle setter', tag => {
  const opened = importOrk(fixture(`<${tag}><instancecount>3</instancecount><angleoffset>45</angleoffset>`
    + `<angleoffset>1e308</angleoffset></${tag}>`));
  const angle = Number(parts(opened)[0]!['angleOffset']);
  expect.soft(angle).toBeCloseTo(Math.PI / 4);
  expect.soft(new Set(ringInstanceOffsets(3, 0.1, angle).map(offset => offset.angle)).size).toBe(3);
  expect(opened.notes.join('\n')).toContain('invalid <angleoffset> value');
});

it('N1 retains distinct tube-hole marks when a later angle is extreme', () => {
  const opened = importOrk(fixture(tube('<mmrsim-tube-holes>'
    + '<hole><name>First mark</name><angle>30</angle></hole>'
    + '<hole><name>Second mark</name><angle>90</angle><angle>1e308</angle></hole>'
    + '</mmrsim-tube-holes>')));
  const holes = parts(opened)[0]!.children!;
  expect(holes.map(hole => hole.name)).toEqual(['First mark', 'Second mark']);
  expect(holes[0]?.angleOffset).toBeCloseTo(Math.PI / 6);
  expect.soft(holes[1]?.angleOffset).toBeCloseTo(Math.PI / 2);
  expect(opened.noteTiers).toContainEqual(expect.objectContaining({
    tier: 'caution', text: expect.stringContaining('invalid <angle> value'),
  }));
});

it('N2 keeps positive motor dimensions through invalid duplicate setters', () => {
  const opened = importOrk(fixture(mount('<motor configid="a"><designation>Test motor</designation>'
    + '<diameter>-1</diameter><diameter>0.029</diameter><diameter>0</diameter><diameter>-2</diameter>'
    + '<length>0.15</length><length>0</length><length>-2</length><delay>4</delay></motor>'), configuration('a')));
  expect.soft(Object.values(opened.motors)[0]).toMatchObject({ diameter: 0.029, length: 0.15 });
  for (const field of ['diameter', 'length']) {
    expect(opened.noteTiers).toContainEqual(expect.objectContaining({
      tier: 'caution', text: expect.stringContaining(`invalid <${field}> value`),
    }));
  }
});

it('S1a-b10 replaces oversized run identities while retaining the result', () => {
  const xml = fixture(tube(''), configuration('a'), simulation('a', '',
    `<aeromodel runid="${'x'.repeat(50_000)}">classic</aeromodel><flightdata maxaltitude="123"/>`));
  const opened = importOrk(xml);
  const data = opened.storedSimulations?.[0]?.data;
  expect(data?.runId?.length).toBeLessThan(300);
  expect(data?.runId).toBe(importOrk(xml).storedSimulations?.[0]?.data.runId);
  expect(data?.maxAltitude).toBe(123);
  expect(opened.notes.join('\n')).toMatch(/run ID.*replaced/i);
});

it('S1a-b10 keeps equal summaries with colliding legacy hashes separate and bounds direct Save IDs', () => {
  const ids = ['181dfb6b', '8e8b52c7'].map(s => s + 'x'.repeat(500));
  expect(shortHash(ids[0]!)).toBe(shortHash(ids[1]!));
  const xml = fixture(tube(''), configuration('a'), ids.map((id, index) => simulation('a', '',
    `<aeromodel runid="${id}">classic</aeromodel><flightdata maxaltitude="123"/>`, `Source ${index}`)
    .replace('<simulation>', '<simulation status="uptodate">')).join(''));
  const opened = importOrk(xml);
  expect(planSummaryImport(opened).runs).toHaveLength(2);
  const written = save(opened, { flightData: { a: { runId: ids[0]!, aeroModel: 'classic', maxAltitude: 123 } } });
  expect(written.match(/runid="([^"]+)"/)?.[1]).toBe(opened.storedSimulations?.[0]?.data.runId);
});

it('S1a-b10 keeps a literal short ID separate from a repaired ID with the same suffix', () => {
  const oversized = 'long-run-'.repeat(100);
  const row = (id: string) => simulation('a', '',
    `<aeromodel runid="${id}">classic</aeromodel><flightdata maxaltitude="123"/>`);
  const open = (rows: string) => importOrk(fixture(tube(''), configuration('a'), rows));
  const repaired = open(row(oversized)).storedSimulations![0]!.data.runId!;
  const literal = repaired.slice(-256);
  const opened = open(row(literal) + row(oversized));
  const ids = opened.storedSimulations!.map(sim => sim.data.runId);
  expect(ids).toEqual([literal, repaired]);
  expect(planSummaryImport(opened).runs).toHaveLength(2);
  const written = save(opened, { flightData: { a: { runId: repaired, aeroModel: 'classic', maxAltitude: 123 } } });
  expect(importOrk(written).storedSimulations?.[0]?.data.runId).toBe(repaired);
});

it('S1a-b10 repairs oversized IDs from legacy autosave and history with the same identity', () => {
  const runId = 'old-run-'.repeat(2000);
  const opened = importOrk(fixture(tube(''), configuration('a'), simulation('a', '',
    '<aeromodel runid="short-id">classic</aeromodel><flightdata maxaltitude="123"/>')));
  const document = summaryDocument(opened)!;
  document.storedSimulations[0]!.data.runId = runId;
  const [original] = planSummaryImport(opened).runs;
  const sessionKey = 'online-openrocket.session.v1';
  const historyKey = 'online-openrocket.sim-runs.v1';
  localStorage.setItem(sessionKey, JSON.stringify({ tree: opened.tree, launch: DEFAULT_CONDITIONS, savedAt: 1, importedDocument: document }));
  localStorage.setItem(historyKey, JSON.stringify([{ ...original, id: runId, importedRunId: runId }]));
  try {
    const session = loadSession();
    const data = session?.importedDocument?.storedSimulations[0]?.data;
    expect(data?.runId?.length).toBeLessThan(300);
    expect(data?.maxAltitude).toBe(123);
    expect(loadRuns()[0]).toMatchObject({ id: data?.runId, importedRunId: data?.runId, maxAltitude: 123 });
    expect(session?.treeRestoreNotes?.join('\n')).toMatch(/run ID.*replaced/i);
  } finally {
    localStorage.removeItem(sessionKey);
    localStorage.removeItem(historyKey);
  }
});

it('S1a-g2 sizes an automatically packed parachute using the coupler’s last valid outer radius', () => {
  const opened = importOrk(fixture(tube('<radius>0.025</radius><length>0.3</length><subcomponents>'
    + '<tubecoupler><length>0.2</length><outerradius>0.02</outerradius><outerradius>-0.01</outerradius><thickness>0.001</thickness>'
    + '<subcomponents><parachute><packedlength>0.05</packedlength><packedradius>auto</packedradius></parachute></subcomponents>'
    + '</tubecoupler></subcomponents>')));
  const coupler = parts(opened)[0]!.children![0]!;
  expect(coupler['outerRadius']).toBe(0.02);
  expect(coupler.children?.[0]?.['packedRadius']).toBeCloseTo(0.019, 10);
  expect(opened.notes.join('\n')).not.toMatch(/no cavity/i);
});

it('S1a-g2 keeps valid numeric setters when a later value is outside the field range', () => {
  const tags = (tag: string, good: number, bad = -1) => `<${tag}>${good}</${tag}><${tag}>${bad}</${tag}>`;
  const xml = fixture(`<centeringring>${tags('outerradius', 0.02)}</centeringring>`
    + `<protuberance>${tags('width', 0.03)}${tags('count', 2, 1001)}${tags('cdfrontal', 1.2)}${tags('plateangle', 0.5)}<plateangle>2</plateangle></protuberance>`
    + `<ellipticalfinset>${tags('filletradius', 0.002)}${tags('airfoillediamond', 0.01)}</ellipticalfinset>`
    + tube(tags('maxmotorlength', 0.15)
      + `<subcomponents><innertube>${tags('maxmotorlength', 0.12)}</innertube>`
      + `<parallelstage>${tags('nozzleexitdiameter', 0.03)}</parallelstage>`
      + `<parachute>${tags('spillholediameter', 0.02)}</parachute></subcomponents>`))
    .replace('<stage>', `<stage>${tags('nozzleexitdiameter', 0.04)}`);
  const opened = importOrk(xml);
  const [ring, protuberance, fin, body] = parts(opened);
  expect.soft(ring).toMatchObject({ outerRadius: 0.02 });
  expect.soft(protuberance).toMatchObject({ width: 0.03, count: 2, cdFrontal: 1.2, plateAngle: 0.5 });
  expect.soft(fin).toMatchObject({ filletRadius: 0.002, airfoilLeDiamond: 0.01 });
  expect.soft(body).toMatchObject({ maxMotorLength: 0.15 });
  expect.soft(body!.children?.map(child => [child.type, child['maxMotorLength'], child['nozzleExitDiameter'], child['spillHoleDiameter']])).toEqual([
    ['innertube', 0.12, undefined, undefined], ['parallelstage', undefined, 0.03, undefined], ['parachute', undefined, undefined, 0.02],
  ]);
  expect.soft(opened.tree.components[0]).toMatchObject({ nozzleExitDiameter: 0.04 });
  for (const tag of ['outerradius', 'width', 'count', 'cdfrontal', 'filletradius', 'airfoillediamond',
    'plateangle', 'maxmotorlength', 'nozzleexitdiameter', 'spillholediameter']) {
    expect(opened.notes.join('\n')).toContain(`invalid <${tag}>`);
  }
});

it.each([0, -1])('S1a-g2 keeps a valid time step before a nonpositive setter (%s)', bad => {
  const xml = fixture(tube(''), '', simulation('a', `<timestep>0.02</timestep><timestep>${bad}</timestep>`))
    .replace('<openrocket ', '<openrocket creator="Online OpenRocket" ');
  const opened = importOrk(xml);
  expect(opened.launch?.timeStepS).toBe(0.02);
  expect(opened.notes.join('\n')).toMatch(/invalid <timestep>.*keeping the previous value.*0\.02 s/);
});

it('S1a-g3 describes the retained value for radius, length, time and angle', () => {
  const opened = importOrk(fixture(tube('<length>0.5</length><length>bad</length>')
    + '<parachute><packedradius>0.03</packedradius><packedradius>bad</packedradius></parachute>', '',
  simulation('a', '<maxtime>60</maxtime><maxtime>bad</maxtime><launchintowind>false</launchintowind>'
    + '<launchroddirection>45</launchroddirection><launchroddirection>bad</launchroddirection>')));
  expect.soft(parts(opened)[1]?.['packedRadius']).toBe(0.03);
  expect.soft(opened.notes.find(note => note.includes('invalid <packedradius>'))).toContain('keeping the previous radius');
  for (const [tag, value] of [['length', '500 mm'], ['maxtime', '60 s'], ['launchroddirection', '45°']]) {
    const note = opened.notes.find(note => note.includes(`invalid <${tag}>`));
    expect.soft(note).toContain('keeping the previous');
    expect.soft(note).toContain(value);
  }
  const firstInvalid = importOrk(fixture(tube('<length>bad</length>'))).notes.find(note => note.includes('invalid <length>'));
  expect(firstInvalid).toContain('using the default');
});

it('S1a-g4 reports the unsupported method and reports a numeric fault only for a bad number', () => {
  const open = (tag: string) => importOrk(fixture(`<parachute>${tag}</parachute>`));
  const opened = open('<axialoffset method="top">0.04</axialoffset><axialoffset method="after">0.1</axialoffset>');
  const unsupported = opened.notes.join('\n');
  expect(unsupported).toContain('invalid or missing axial position method');
  expect(unsupported).not.toContain('invalid <axialoffset> value');
  expect(parts(opened)[0]!.position).toEqual({ method: 'top', offset: 0.04 });
  expect(open('<position type="top">bad</position>').notes.join('\n')).toContain('invalid <position> value');
});

it('S1a-g7 omits empty hole text and nonpositive measurements from its own output', () => {
  const opened = importOrk(fixture(tube('<mmrsim-tube-holes><hole/></mmrsim-tube-holes>')));
  const hole = parts(opened)[0]!.children![0]!;
  hole['comment'] = '';
  hole['color'] = '';
  const xml = save(opened, { measured: { massKg: 0, cgM: -1 } });
  expect(xml).not.toMatch(/<measuredmass>|<measuredcg>|<comment><\/comment>|<color><\/color>/);
  expect(importOrk(xml).notes.join('\n')).not.toMatch(/<measuredmass>|<measuredcg>|<comment>|<color>/);
});
