// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { noticeQuantity } from '../prefs/units.js';
import { isaPressurePa } from './atmosphere.js';
import { checkFormatLoss } from './formatLoss.js';
import { planImport } from './importApply.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { exportCdx1, importCdx1 } from './rasaeroFile.js';
import type { TcMotor } from './thrustcurve.js';

const fixture = () => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'Complex.Two-Stage.CDX1'), 'utf8');
const tube = (extra = '') => `<BodyTube><Length>20</Length><Diameter>3</Diameter>${extra}</BodyTube>`;
const booster = (extra = '') => `<Booster><Length>20</Length><Diameter>3</Diameter>${extra}</Booster>`;
const design = (parts: string, extra = '') => `<RASAeroDocument><RocketDesign>${parts}</RocketDesign>${extra}</RASAeroDocument>`;
const firstStage = (opened: ReturnType<typeof importCdx1>) => opened.tree.components[0]!;
const lossesFor = (opened: ReturnType<typeof importCdx1>) => checkFormatLoss('cdx1', {
  tree: opened.tree, motors: {}, launch: DEFAULT_CONDITIONS, configs: [], activeConfigId: null, flightData: {},
  measured: { massKg: null, cgM: null },
});
const motorRow = (manufacturerAbbrev: string, designation: string, delays: string): TcMotor & { type: string } => ({
  motorId: 'test-motor', manufacturerAbbrev, designation, commonName: designation, delays, type: 'reload',
  impulseClass: designation[0]!, diameter: 38, length: 250, avgThrustN: 170, totImpulseNs: 500,
  burnTimeS: 3, totalWeightG: 300, propWeightG: 150, availability: 'available',
});

it.each([
  ['Cesaroni', 'CTI', 'I170G', 'P', Infinity],
  ['Cesaroni', 'CTI', 'I170G', ' plugged , 100 ', Infinity],
  ['Cesaroni', 'CTI', 'I170G', 'S,M,L,P', 0],
  ['Cesaroni', 'CTI', 'I170G', '', 0],
  ['AeroTech', 'AT', 'E6', 'P', 0],
  ['AeroTech', 'AT', 'G11ST', '4', Infinity],
] as const)('Dec21:BX-12 bare %s (%s) %s with delays %j opens at %s', (manufacturerAbbrev, maker, designation, delays, delay) => {
  const row = motorRow(manufacturerAbbrev, designation, delays);
  const opened = importCdx1(fixture().replace('I170G  (AT)', `${designation}  (${maker})`), { catalogue: [row] });
  expect(Object.values(opened.configs[0]!.motors)).toContainEqual(expect.objectContaining({ designation, delay }));
});

it('Dec21:BX-26 names reverse-slot recovery by trigger and saves legacy names by trigger too', () => {
  const slot = (i: number, event: string, size: number, cd: number) => `<Event${i}>True</Event${i}><EventType${i}>${event}</EventType${i}>`
    + `<DeviceType${i}>Parachute</DeviceType${i}><Altitude${i}>740</Altitude${i}><Size${i}>${size}</Size${i}><CD${i}>${cd}</CD${i}>`;
  const opened = importCdx1(design(tube(), `<Recovery>${slot(1, 'Altitude', 24, 0.75)}${slot(2, 'Apogee', 18, 0)}</Recovery>`));
  const chutes = firstStage(opened).children![0]!.children!;
  expect(chutes.map(c => [c.name, c['deployEvent']])).toEqual([['Main', 'altitude'], ['Drogue', 'apogee']]);
  expect(opened.notes).toContainEqual(expect.stringContaining('gives Drogue a drag coefficient of 0'));
  const save = () => exportCdx1({ tree: opened.tree, name: 'Recovery' });
  const bytes = save();
  expect(bytes).toMatch(/<EventType1>Apogee<\/EventType1>[\s\S]*<EventType2>Altitude<\/EventType2>/);
  [chutes[0]!.name, chutes[1]!.name] = ['Drogue', 'Main'];
  expect(save()).toBe(bytes);
});

it.each([
  ['Dec21:S1c-1 zero weight', [['5', '15'], ['0', '35']], [[true, true], [false, false]], [/computed CG.*<Booster1CG>.*<Booster1LaunchWt>/]],
  ['Dec21:S1c-1 missing weight', [['5', '15'], [null, '35']], [[true, true], [false, false]], [/computed CG.*<Booster1CG>.*<Booster1LaunchWt>/]],
  ['Dec21:S1c-b2 invalid upper weight', [['-1', '15'], ['2', '35']], [[false, true], [false, false]], [/Sustainer keeps its computed mass.*<SustainerLaunchWt>.*positive/, /Booster keeps its computed mass and CG.*<Booster1LaunchWt>.*<Booster1CG>.*<SustainerLaunchWt>.*positive/]],
  ['Dec21:S1c-b2 missing upper weight, only weight stated on booster', [[null, '15'], ['9', '0']], [[false, true], [false, false]], [/Booster keeps its computed mass.*<Booster1LaunchWt>.*<SustainerLaunchWt>/]],
  ['Dec21:S1c-b2 equal cumulative weights', [['5', '15'], ['5', '25']], [[true, true], [false, false]],
    [/Booster keeps its computed mass and CG.*<Booster1LaunchWt>.*<SustainerLaunchWt>.*<Booster1CG>.*needs both launch weights/]],
  ['Dec21:S1c-b2 decreasing cumulative weights', [['5', '15'], ['4', '25']], [[true, true], [false, false]],
    [/Booster keeps its computed mass and CG.*<Booster1LaunchWt>.*LESS than.*<SustainerLaunchWt>.*<Booster1CG>.*needs both launch weights/]],
  ['Dec21:S1c-b2 sustainer with negative dry mass after subtracting its motor', [['0.5', '15']], [[false, false]],
    [/Sustainer keeps its computed mass and CG.*<SustainerLaunchWt>.*which is not a mass.*<SustainerCG>.*needs a positive dry mass/], true],
  ['Dec21:S1c-b2 sustainer with a motor and no weight', [[null, '15']], [[false, false]],
    [/Sustainer keeps its computed CG.*<SustainerCG>.*needs a positive dry mass.*<SustainerLaunchWt>.*missing/], true],
  ['Dec21:S1c-b6 missing upper CG', [['5', null], ['9', '25']], [[true, false], [true, false]], [/computed CG.*<Booster1CG>.*<SustainerCG>/]],
  ['Dec21:S1c-b6 zero upper CG', [['5', '0'], ['9', '25']], [[true, false], [true, false]], [/computed CG.*<Booster1CG>.*<SustainerCG>/]],
  ['Dec21:S1c-b7 sustainer CG outside the stage', [['5', '200']], [[true, false]], [/keeps its own figure.*<SustainerCG>.*outside the stage/]],
  ['Dec21:S1c-b7 booster CG outside the stage', [['5', '15'], ['9', '200']], [[true, true], [true, false]], [/keeps its own figure.*<Booster1CG>.*outside the stage/]],
  ['Dec21:S1c-b7 negative sustainer CG', [['5', '-2']], [[true, false]], [/<SustainerCG> is -.*\(-2 in\).*positive/]],
  ['Dec21:S1c-b7 negative booster CG', [['5', '15'], ['9', '-2']], [[true, true], [true, false]], [/<Booster1CG> is -.*\(-2 in\).*positive/]],
  ['Dec21:S1c-b6 three stages missing sustainer CG', [['5', null], ['9', '25'], ['13', '33']], [[true, false], [true, false], [true, true]],
    [/<Booster1CG>.*of the whole stack down to this stage.*<SustainerCG>/]],
  ['Dec21:S1c-1 three stages missing first booster weight', [['5', '15'], [null, '25'], ['13', '33']], [[true, true], [false, false], [false, false]],
    [/Booster keeps its computed CG.*<Booster1CG>.*<Booster1LaunchWt>/, /Booster 2 keeps its computed mass and CG.*<Booster2LaunchWt>.*<Booster2CG>.*of the whole stack down to this stage.*<Booster1LaunchWt>/]],
  ['usable figures', [['5', '15'], ['9', '25'], ['13', '33']], [[true, true], [true, true], [true, true]], []],
  ['unset figures', [['5', '15'], ['0', '0']], [[true, true], [false, false]], []],
  ['blank and absent figures', [['', null], [null, ''], ['', '']], [[false, false], [false, false], [false, false]], []],
] as const)('%s checks cumulative mass and CG independently', (_case, figures, flags, refusals, powered?: boolean) => {
  const cell = (tag: string, value: string | null) => value === null ? '' : `<${tag}>${value}</${tag}>`;
  const cells = figures.map(([weight, cg], i) => {
    const prefix = i === 0 ? 'Sustainer' : `Booster${i}`;
    return (i === 0 ? '' : cell(`IncludeBooster${i}`, 'True')) + cell(`${prefix}LaunchWt`, weight) + cell(`${prefix}CG`, cg);
  }).join('');
  const engine = powered ? cell('SustainerEngine', 'I170X  (CTI)') : '';
  const sim = `<SimulationList><Simulation>${cells}${engine}</Simulation></SimulationList>`;
  const opened = importCdx1(design(tube() + booster().repeat(figures.length - 1), sim),
    powered ? { catalogue: [motorRow('Cesaroni', 'I170X', 'P')] } : undefined);
  expect(opened.tree.components.map(stage => [stage['overrideSubcomponentsMass'] === true, stage['overrideSubcomponentsCG'] === true])).toEqual(flags);
  const note = opened.notes.find(n => n.startsWith('NOT applied')) ?? '';
  expect(note.match(/(?:Sustainer|Booster(?: 2)?) keeps its computed/g) ?? []).toHaveLength(refusals.length);
  for (const refusal of refusals) expect(note).toMatch(refusal);
  if (!refusals.length) expect(note).toBe('');
});

it.each([['0', '0', false], ['0.375', '0', true], ['0.375', '', true], ['0', '1', true], ['-1', '0', true], ['0.375', '1', false]])(
  'Dec21:S1c-4 lug diameter %s and length %s', (diameter, length, caution) => {
    const opened = importCdx1(design(tube(`<LaunchLugDiameter>${diameter}</LaunchLugDiameter><LaunchLugLength>${length}</LaunchLugLength>`)));
    expect(opened.notes.some(n => n.includes('Launch lugs and their drag are omitted'))).toBe(caution);
    expect(firstStage(opened).children![0]!.children?.some(c => c.type === 'launchlug') ?? false).toBe(diameter === '0.375' && length === '1');
  },
);

it('Dec21:S1c-4 save preview discloses an omitted zero-length lug', () => {
  const opened = importCdx1(design(tube('<LaunchLugDiameter>0.375</LaunchLugDiameter><LaunchLugLength>1</LaunchLugLength>')));
  const lug = firstStage(opened).children![0]!.children![0]!;
  lug['length'] = 0;
  const notes: string[] = [];
  const xml = exportCdx1({ tree: opened.tree, name: opened.name, notes });
  const loss = lossesFor(opened);
  expect(notes).toContainEqual(expect.stringContaining('The lugs and their drag are omitted on reopening'));
  expect(loss.losses).toEqual(expect.arrayContaining(notes));
  expect(importCdx1(xml).notes).toContainEqual(expect.stringContaining('Launch lugs and their drag are omitted'));
});

it('Dec21:S1c-5 discloses a conflicting Mach altitude and keeps exact repeats quiet', () => {
  const repeated = '<Item>0.9, 1000</Item><Item>0.9, 1000</Item>';
  const open = (extra: string) => importCdx1(design(tube(), `<MachAlt>${repeated}${extra}</MachAlt>`));
  const opened = open('<Item>0.9, 2000</Item><Item>0.9, 2000</Item>');
  expect(opened.machAlt).toEqual([[0.9, expect.closeTo(304.8, 2)]]);
  expect(opened.notes).toContainEqual(expect.stringMatching(/Mach-Alt table: conflicting altitudes at 1 Mach value\(s\).*Mach 0\.9.*304\.8 m/));
  expect(open('').notes.some(n => n.includes('conflicting'))).toBe(false);
});

it.each([[-2, 0, 3], [0, 0, 3.2], [2, 0, 3.2], [6, 0, 3], [6, 4, 3.1]])('Dec21:S1c-b3 fin-can bottom offset %s in and shoulder %s in use the exterior at the joint', (offset, shoulder, diameter) => {
  const opened = importCdx1(design(tube() + `<FinCan><Length>4</Length><Diameter>3.2</Diameter><ShoulderLength>${shoulder}</ShoulderLength><InsideDiameter>3</InsideDiameter><Location>20</Location><Offset>${offset - 4}</Offset></FinCan>`
    + `<Transition><Length>4</Length><Diameter>${diameter}</Diameter><RearDiameter>2</RearDiameter></Transition>`));
  const joint = (r: typeof opened) => firstStage(r).children!.at(-1)!['foreRadius'];
  expect(joint(opened)).toBeCloseTo(diameter / 39.37 / 2, 8);
  const notes: string[] = [];
  const saved = exportCdx1({ tree: opened.tree, name: 'Fin can joint', notes });
  expect(notes.some(n => n.includes('fore radius'))).toBe(false);
  expect(lossesFor(opened).losses.some(n => n.includes('fore radius'))).toBe(false);
  expect(joint(importCdx1(saved))).toBeCloseTo(diameter / 39.37 / 2, 8);
});

it('Dec21:S1c-b3 preview finds a real mismatch at the exposed host joint', () => {
  const opened = importCdx1(design(tube() + '<FinCan><Length>4</Length><Diameter>3.2</Diameter><Location>20</Location><Offset>-6</Offset></FinCan>'
    + '<Transition><Length>4</Length><RearDiameter>2</RearDiameter></Transition>'));
  firstStage(opened).children!.at(-1)!['foreRadius'] = 1.6 / 39.37;
  const result = lossesFor(opened);
  expect(result.losses).toContainEqual(expect.stringMatching(/fore radius .*changes the taper/));
});

it.each([['<BoattailLength>0</BoattailLength>', '3', true], ['', '3', true], ['', '0', false]])(
  'Dec21:S1c-b10 boat-tail length %s and rear diameter %s', (length, rear, cautioned) => {
    const opened = importCdx1(design(tube() + booster(`${length}<BoattailRearDiameter>${rear}</BoattailRearDiameter>`)));
    expect(opened.notes.some(n => /boat tail is omitted.*BoattailLength/.test(n))).toBe(cautioned);
    expect(opened.tree.components[1]!.children!.some(c => c.type === 'transition')).toBe(false);
  },
);

it('Dec21:S1c-b10 a negative booster boat-tail length cannot move the next station', () => {
  const first = '<Booster><Length>10</Length><Diameter>3</Diameter><BoattailLength>-2</BoattailLength><BoattailRearDiameter>3</BoattailRearDiameter></Booster>';
  const opened = importCdx1(design(tube() + first + booster('<Location>30</Location>')));
  expect(opened.notes).toContainEqual(expect.stringMatching(/boat tail is omitted.*BoattailLength/));
  expect(opened.notes.some(n => n.includes('the file says it starts at'))).toBe(false);
});

it('Dec21:S1c-b10 a negative booster shoulder length cannot move the next station', () => {
  const first = '<Booster><Length>10</Length><Diameter>3</Diameter><ShoulderLength>-2</ShoulderLength></Booster>';
  const opened = importCdx1(design(tube() + first + booster('<Location>30</Location>')));
  expect(opened.tree.components[1]!.children!.some(c => c.type === 'transition')).toBe(false);
  expect(opened.notes.some(n => n.includes('the file says it starts at'))).toBe(false);
});

it('Dec21:S1c-b10 the saved station of the next booster ignores a negative tail length', () => {
  const opened = importCdx1(design(tube() + booster('<BoattailLength>2</BoattailLength><BoattailRearDiameter>2</BoattailRearDiameter>') + booster()));
  opened.tree.components[1]!.children!.at(-1)!['length'] = -2 * 0.0254;
  const stations = [...exportCdx1({ tree: opened.tree, name: 'Stations' }).matchAll(/<Booster>[\s\S]*?<Location>([^<]+)<\/Location>/g)].map(m => Number(m[1]));
  expect(stations).toHaveLength(2);
  expect(stations[0]).toBeCloseTo(20, 6);
  expect(stations[1]).toBeCloseTo(40, 6);
});

it('Dec21:S1c-b7 a balance point outside the stage names only what was backed out', () => {
  const said = (figures: string, parts: string) => importCdx1(design(parts, `<SimulationList><Simulation>${figures}</Simulation></SimulationList>`))
    .notes.find(n => n.startsWith('NOT applied')) ?? '';
  const single = said('<SustainerLaunchWt>5</SustainerLaunchWt><SustainerCG>200</SustainerCG>', tube());
  expect(single).toContain('stage, which is outside the stage.');
  expect(single).not.toContain('backed out');
  const second = said('<SustainerLaunchWt>5</SustainerLaunchWt><SustainerCG>15</SustainerCG><IncludeBooster1>True</IncludeBooster1>'
    + '<Booster1LaunchWt>9</Booster1LaunchWt><Booster1CG>200</Booster1CG>', tube() + booster());
  expect(second).toContain('stage once the stack above is backed out, which is outside the stage.');
});

it('Dec21:S1c-b10 save preview discloses an omitted zero-length booster boat tail', () => {
  const opened = importCdx1(design(tube() + booster('<BoattailLength>2</BoattailLength><BoattailRearDiameter>2</BoattailRearDiameter>')));
  opened.tree.components[1]!.children!.at(-1)!['length'] = 0;
  expect(lossesFor(opened).losses).toContainEqual(expect.stringContaining('the saved booster boat tail needs positive length and rear diameter'));
});

it.each(['SustainerEngine', 'Booster1Engine'])('Dec21:S1c-b11 stored prediction skips the NoThrust %s', tag => {
  const xml = fixture().replace(new RegExp(`<${tag}>[^<]+</${tag}>`, 'g'), `<${tag}>Dart (NoThrust)</${tag}>`);
  const prediction = importCdx1(xml).notes.find(n => n.startsWith('RASAero’s stored prediction'));
  expect(prediction).toMatch(/ with .*apogee /);
  expect(prediction).not.toContain('NoThrust');
});

it.each(['', '<Altitude>bad</Altitude>'])('Dec21:S1c-g1 reduces pressure at the site retained by planImport (%s)', altitude => {
  const opened = importCdx1(design(tube(), `<LaunchSite>${altitude}<Pressure>29.92</Pressure></LaunchSite>`));
  const launch = { ...DEFAULT_CONDITIONS, launchAltitudeM: 1219.2 };
  const plan = planImport(opened, { working: {}, configs: {} }, { launch, text: { mass: String, length: String } });
  expect(plan.snapshot.launch.launchAltitudeM).toBe(launch.launchAltitudeM);
  expect(plan.snapshot.launch.pressureHPa).toBeCloseTo(29.92 * 33.8639 * isaPressurePa(launch.launchAltitudeM) / isaPressurePa(0), 2);
  expect(plan.snapshot.launch.cdx1PressureConversion?.launchAltitudeM).toBe(launch.launchAltitudeM);
  const pressureLines = plan.note.text.split('\n').filter(line => line.includes('RASAero stores sea-level pressure'));
  expect(pressureLines).toHaveLength(1);
  const pad = noticeQuantity('pressure', plan.snapshot.launch.pressureHPa! * 100);
  expect(pressureLines[0]).toContain('keeps the site altitude');
  expect(pressureLines[0]).toContain(`flies ${pad} at the pad`);
});
