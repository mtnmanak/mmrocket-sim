// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { exportRkt, importRkt } from './rocksimFile.js';
import { importedLaunch, planConfigSwitch, planImport } from './importApply.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { exportOrk, importOrk } from './orkFile.js';
import { statedGuideNotes } from './statedGuides.js';
import { testMotor } from './autoDelay.testSupport.js';
import type { ComponentNode } from '@online-openrocket/engine';
import { MAX_RKT_SERIAL_LENGTH } from './rocksimMotorEvidence.js';
import { MAX_STATED_GUIDES } from './statedGuides.js';
import { tierLines } from './importNotes.js';

const flatten = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap(node => [node, ...flatten(node.children ?? [])]);

const design = (parts: string, extra = '') => `<RocketDesign><StageCount>1</StageCount><LaunchGuideLength>1828.8</LaunchGuideLength>${extra}
  <Stage3Parts><BodyTube><Name>Mount</Name><SerialNo>1</SerialNo><Len>400</Len><OD>54</OD><ID>52</ID><IsMotorMount>1</IsMotorMount>
  <AttachedParts>${parts}</AttachedParts></BodyTube></Stage3Parts></RocketDesign>`;
const file = (parts: string, sim = '', other = '') => `<RockSimDocument><DesignInformation>${design(parts)}${other}</DesignInformation>
  <SimulationResultsList><SimulationResults><SimulationName>Original</SimulationName>${sim}</SimulationResults></SimulationResultsList></RockSimDocument>`;
const motor = (extra = '') => `<Stage3Engines><EngineSet><EngineCode>A8</EngineCode><MountSerialNo>1</MountSerialNo>${extra}</EngineSet></Stage3Engines>`;
const chute = '<Parachute><Name>Main</Name><SerialNo>2</SerialNo></Parachute>';
const event = (type: number, extra = '') => `<SimulationEvent><PartSerialNo>2</PartSerialNo><Type>${type}</Type>${extra}</SimulationEvent>`;
const events = (list: string) => `<SimulationEventList>${list}</SimulationEventList>`;
const read = (sim: string, parts = '') => importRkt(file(parts, sim + motor()));
const guide = (value: string) => `<LaunchGuideLen>${value}</LaunchGuideLen>`;
const addSimulation = (xml: string, sim: string) =>
  xml.replace('</SimulationResultsList>', `<SimulationResults>${sim}</SimulationResults></SimulationResultsList>`);

const auditMount = (serial: number, name: string, angle: number, parts = '') =>
  `<BodyTube><Name>${name}</Name><SerialNo>${serial}</SerialNo><Len>100</Len><OD>20</OD><ID>18</ID>
  <IsMotorMount>1</IsMotorMount><IsInsideTube>1</IsInsideTube><RadialLoc>12.7</RadialLoc><RadialAngle>${angle}</RadialAngle>
  <AttachedParts>${parts}</AttachedParts></BodyTube>`;
const auditEngine = (serial: number, code: string, maker: string, delay = 3) =>
  `<EngineSet><MountSerialNo>${serial}</MountSerialNo><EngineCode>${code}</EngineCode><EngineMfg>${maker}</EngineMfg>
  <EjectionDelay>${delay}</EjectionDelay><IgnitionDelay>0</IgnitionDelay></EngineSet>`;
const stageEngines = (sets: string) => `<Stage3Engines>${sets}</Stage3Engines>`;
const auditStrip = (name: string, fields = '') => `<Streamer><Name>${name}</Name><Len>500</Len><Width>50</Width>${fields}</Streamer>`;
const auditLines = (r: ReturnType<typeof importRkt>, kind: string) =>
  r.noteTiers?.filter(line => line.kind === kind).map(line => line.text) ?? [];
const auditPlan = (r: ReturnType<typeof importRkt>, headless = false) =>
  planImport(r, { working: {}, configs: {} }, { launch: DEFAULT_CONDITIONS, text: { mass: String, length: String }, headless });

it('S1b-1 keeps simulations with different motor name and maker pairs separate', () => {
  const r = importRkt(addSimulation(file('', stageEngines(auditEngine(1, 'X|Y', 'Z'))), stageEngines(auditEngine(1, 'X', 'Y|Z'))));
  expect(r.configs.map(c => Object.values(c.motors).map(m => [m.designation, m.manufacturer])))
    .toEqual([[['X|Y', 'Z']], [['X', 'Y|Z']]]);
});

it('S1b-2 keeps differently loaded twin mounts separate', () => {
  const twins = auditMount(2, 'First', 0) + auditMount(3, 'Second', Math.PI);
  const r = read(stageEngines(auditEngine(2, 'X|Y', 'Z') + auditEngine(3, 'X', 'Y|Z')), twins);
  expect(flatten(r.tree.components).filter(n => n.type === 'innertube')).toHaveLength(2);
  expect(Object.values(r.motors).map(m => m.designation)).toEqual(expect.arrayContaining(['X|Y', 'X']));
});

it('S1b-b10 gives separate every-delay receipts for distinct maker and motor pairs', () => {
  const twins = auditMount(2, 'First', 0) + auditMount(3, 'Second', Math.PI);
  const r = read(stageEngines(auditEngine(2, 'Y|Z', 'X', -1) + auditEngine(3, 'Z', 'X|Y', -1)), twins);
  const lines = r.notes.filter(n => n.includes('no list to take one from'));
  expect(lines).toHaveLength(2);
  expect(lines.join(' ')).toContain('Y|Z');
  expect(lines.join(' ')).not.toContain('2 mounts');
});

it.each([0, 1, 2, 4])('S1b-3 identifies children omitted from ring kind %s', usage => {
  const r = read('', `<Ring><Name>Ring A</Name><UsageCode>${usage}</UsageCode><AttachedParts>
    <MassObject><Name>Avionics</Name></MassObject>${chute}</AttachedParts></Ring>`);
  expect(flatten(r.tree.components).filter(n => n.name === 'Avionics' || n.name === 'Main')).toEqual([]);
  expect(auditLines(r, 'I03.ring-attachments')).toEqual([
    'The app left out parts that the file attaches to a ring: “Avionics” and “Main” on “Ring A”. Their mass is not counted, and a parachute or streamer among them will not open. Add them to the body tube if the rocket has them.',
  ]);
});

it('Claude D4 reports a removed pod on a ring only as removed', () => {
  const r = read('', '<Ring><Name>Coupler</Name><UsageCode>2</UsageCode><AttachedParts>'
    + '<ExternalPod><Name>Pod1</Name><Removed>1</Removed></ExternalPod></AttachedParts></Ring>');
  expect(auditLines(r, 'I03.ring-attachments')).toEqual([]);
  expect(auditLines(r, 'I06.rkt-removed-pods')).toEqual([
    'RockSim marks “Pod1” as removed, so the app left it out with everything attached to it. Its mass, drag and motors do not count in the flight.',
  ]);
});

it('S1b-7 uses resolved mount evidence even when a ballast serial is too long for a standalone index', () => {
  const r = read('', `<MassObject><Name>Ballast</Name><SerialNo>${'8'.repeat(MAX_RKT_SERIAL_LENGTH + 1)}</SerialNo></MassObject>`);
  expect(Object.values(r.motors)[0]?.matchContext?.mountBoreMm).toBe(52);
  expect(auditLines(r, 'I15.serial-evidence-limited')).toEqual([]);
});

it('S1b-8 shows the number of omitted guide records when applying an inactive configuration', () => {
  const other = motor().replace('A8', 'B6');
  const xml = file('', guide('2000') + motor()).replace('</SimulationResultsList>',
    `<SimulationResults>${guide('2000') + other}</SimulationResults>`.repeat(MAX_STATED_GUIDES)
      + `<SimulationResults>${guide('1000') + other}</SimulationResults>`.repeat(44) + '</SimulationResultsList>');
  const { snapshot, note } = auditPlan(importRkt(xml));
  expect(note.group.lines.some(line => line.kind === 'I24.guide-record-limit')).toBe(false);
  const savedConfigs = snapshot.savedConfigs!;
  expect(savedConfigs[1]?.statedGuides).toHaveLength(MAX_STATED_GUIDES);
  expect.soft(savedConfigs[1]?.statedGuides).toContainEqual({ simulation: 258, lengthM: 1 });
  const switched = planConfigSwitch({ ...snapshot, savedConfigs, activeConfigId: snapshot.activeConfigId ?? null, unmatchedRefs: {} },
    savedConfigs[1]!, { mass: String, length: String });
  expect(switched.note.group.lines).toContainEqual(expect.objectContaining({ kind: 'I24.guide-record-limit', tier: 'caution',
    text: 'At file import: The app kept guide length information from 256 of 300 simulations in this configuration. Check the original guide lengths and set Rod length before flying.' }));
});

it('S1b-9 ignores empty Pro fields and trailing separators in inactive conditions', () => {
  const r = read(events(event(4, '<TestType>28,</TestType><TestCondition/><TestValue>0,unreadable</TestValue>')), chute);
  expect(auditLines(r, 'I11.pro-conditions')).toEqual([]);
});

it('S1b-b9 reports Pro conditions on a duplicate without changing the first recovery trigger', () => {
  const r = read(events(event(4) + event(4, '<ProEvent>1</ProEvent>')), chute);
  const device = flatten(r.tree.components).find(n => n.name === 'Main')!;
  expect((r.configs[0]?.deployments?.[device.id!] ?? device).deployEvent).toBe('apogee');
  expect(auditLines(r, 'I11.pro-conditions')).toEqual([expect.stringContaining('Main')]);
});

it('BX26-17 counts and names the devices using the same unsupported trigger code', () => {
  const named = (serial: number) => `<Parachute><Name>Canopy ${serial}</Name><SerialNo>${serial}</SerialNo></Parachute>`;
  const serials = [2, 3, 4, 5];
  const r = read(events(serials.map(serial => event(28).replace('>2<', `>${serial}<`)).join('')), serials.map(named).join(''));
  expect(auditLines(r, 'I11.unknown-trigger')).toEqual([
    '4 recovery devices (\u201cCanopy 2\u201d, \u201cCanopy 3\u201d, \u201cCanopy 4\u201d, \u201cCanopy 5\u201d) use a RockSim deployment code this app does not recognise (28). '
      + 'The app skips those triggers. Check the deployment settings before flying.',
  ]);
});

it.each([
  ['same serials in reverse order', [2, 3], [3, 2], ['Drogue']],
  ['simulation covers design', [2, 3], [3, 4, 2], ['Backup']],
  ['design covers simulation', [2, 3, 4], [3, 4], ['Main']],
  ['each adds a device', [2, 3], [3, 4], ['Main', 'Backup']],
] as const)('BX26-17 keeps unsupported trigger notes that add devices (%s)', (_case, designSerials, simSerials, shown) => {
  const parts = chute + '<Parachute><Name>Drogue</Name><SerialNo>3</SerialNo></Parachute>'
    + '<Parachute><Name>Backup</Name><SerialNo>4</SerialNo></Parachute>';
  const unknown = (serial: number) => event(28).replace('>2<', `>${serial}<`);
  const xml = file(parts, motor() + events(simSerials.map(unknown).join('')))
    .replace('</RocketDesign>', events(designSerials.map(unknown).join('')) + '</RocketDesign>');
  const imported = importRkt(xml);
  for (const headless of [false, true]) {
    const lines = auditPlan(imported, headless).note.group.lines.filter(line => line.kind === 'I11.unknown-trigger');
    expect(lines).toHaveLength(shown.length);
    for (const [index, name] of shown.entries()) expect(lines[index]?.text).toContain(name);
  }
});

it('BX26-18 drops both repeated cautions when the same devices carry Pro conditions and an unknown code', () => {
  const parts = chute + '<Parachute><Name>Drogue</Name><SerialNo>3</SerialNo></Parachute>';
  const both = (serial: number) => event(28, '<ProEvent>1</ProEvent>').replace('>2<', `>${serial}<`);
  const xml = file(parts, motor() + events([3, 2].map(both).join('')))
    .replace('</RocketDesign>', events([2, 3].map(both).join('')) + '</RocketDesign>');
  for (const headless of [false, true]) {
    const lines = auditPlan(importRkt(xml), headless).note.group.lines;
    expect(lines.filter(line => line.kind === 'I11.pro-conditions')).toHaveLength(1);
    expect(lines.filter(line => line.kind === 'I11.unknown-trigger')).toHaveLength(1);
  }
});

it('BX26-17 keeps both cautions when the design and the simulation use different unknown codes on one device', () => {
  const xml = file(chute, motor() + events(event(99))).replace('</RocketDesign>', events(event(28)) + '</RocketDesign>');
  const lines = auditPlan(importRkt(xml)).note.group.lines.filter(line => line.kind === 'I11.unknown-trigger');
  expect(lines.map(line => /\((\d+)\)/.exec(line.text)?.[1])).toEqual(['28', '99']);
});

it.each([
  ['the same device', [2], 1],
  ['another device', [3], 2],
] as const)('BX26-18 a simulation that shares the configuration repeats the cautions only for %s it adds', (_case, second, count) => {
  const parts = chute + '<Parachute><Name>Drogue</Name><SerialNo>3</SerialNo></Parachute>';
  const both = (serial: number) => event(28, '<ProEvent>1</ProEvent>').replace('>2<', `>${serial}<`);
  const one = file(parts, motor() + events(both(2)));
  const block = one.match(/<SimulationResults>[\s\S]*?<\/SimulationResults>/)![0];
  const xml = one.replace(block, block + block.replace(both(2), second.map(both).join('')));
  const r = importRkt(xml);
  expect(r.configs).toHaveLength(1);
  const lines = auditPlan(r).note.group.lines;
  expect(lines.filter(line => line.kind === 'I11.pro-conditions')).toHaveLength(count);
  expect(lines.filter(line => line.kind === 'I11.unknown-trigger')).toHaveLength(count);
});

it.each([
  ['simulation includes design', [2, 3], [3, 4, 2], 1, '\u201cDrogue\u201d, \u201cBackup\u201d'],
  ['design includes simulation', [2, 3, 4], [3, 4], 1, '\u201cMain\u201d, \u201cDrogue\u201d, \u201cBackup\u201d'],
  ['neither includes the other', [2, 3], [3, 4], 2, '\u201cDrogue\u201d, \u201cBackup\u201d'],
] as const)('BX26-18 keeps the Pro notes that add devices (%s)', (_case, designSerials, simSerials, count, names) => {
  const parts = chute + '<Parachute><Name>Drogue</Name><SerialNo>3</SerialNo></Parachute>'
    + '<Parachute><Name>Backup</Name><SerialNo>4</SerialNo></Parachute>';
  const pro = (serial: number) => event(28, '<ProEvent>1</ProEvent>').replace('>2<', `>${serial}<`);
  const xml = file(parts, motor() + events(simSerials.map(pro).join('')))
    .replace('</RocketDesign>', events(designSerials.map(pro).join('')) + '</RocketDesign>');
  const r = importRkt(xml);
  const opened = tierLines(r.notes, r.noteTiers).filter(line => line.kind === 'I11.pro-conditions');
  expect(opened).toHaveLength(count);
  expect(opened.at(-1)?.text).toContain(names);
  expect(auditPlan(r).note.group.lines.filter(line => line.kind === 'I11.pro-conditions')).toEqual(opened);
  expect(auditPlan(r, true).note.group.lines.filter(line => line.kind === 'I11.pro-conditions')).toEqual(opened);
});

it.each([true, false])('BX26-19 names the launch site fields read with a guide (altitude present: %s)', altitude => {
  const r = { ...read(guide('2000') + '<LaunchLatitude>40</LaunchLatitude><LaunchLongitude>-110</LaunchLongitude>'
    + (altitude ? '<LaunchAltitude>1200</LaunchAltitude>' : '')), sourceFormat: 'rkt' as const };
  const browser = auditPlan(r).note.group.lines.find(line => line.text.includes('The app set Rod length'));
  const api = auditPlan(r, true).note.group.lines.find(line => line.text.includes('The app set Rod length'));
  const fieldsRead = altitude
    ? 'The app reads no other launch condition from a .rkt than the guide length and the launch site\'s latitude, longitude and site altitude.'
    : 'The app reads no other launch condition from a .rkt than the guide length and the launch site\'s latitude and longitude.';
  expect(browser?.text).toContain(fieldsRead);
  expect(api?.text).toContain(fieldsRead);
});

it.each(['Parachute', 'Streamer'])('S1b-10 explains an overflowing density conversion for a %s', tag => {
  const r = read('', `<${tag}><Name>Recovery</Name><Dia>300</Dia><Len>500</Len><Width>50</Width>
    <DensityType>1</DensityType><Density>1e308</Density></${tag}>`);
  expect(auditLines(r, 'I04.recovery-density')).toEqual([expect.stringMatching(/Recovery.*1e\+308.*too large.*Ripstop nylon/)]);
});

it('S1b-b3 reads direct attachment wrappers in order and keeps nested metadata out', () => {
  const r = importRkt(file('<LaunchLug><Name>First lug</Name></LaunchLug></AttachedParts>'
    + '<Metadata><AttachedParts><MassObject><Name>Metadata</Name></MassObject></AttachedParts></Metadata>'
    + '<AttachedParts><MassObject><Name>Second ballast</Name><KnownMass>200</KnownMass></MassObject>'));
  expect(r.tree.components[0]?.children?.[0]?.children?.map(n => n.name)).toEqual(['First lug', 'Second ballast']);
});

it('S1b-b3 reads the second wrapper of a sub-assembly and names the assembly in the receipt', () => {
  const r = read('', '<SubAssembly><Name>Engine Mount</Name><AttachedParts><LaunchLug><Name>First lug</Name></LaunchLug>'
    + '</AttachedParts><AttachedParts><MassObject><Name>Second ballast</Name></MassObject></AttachedParts></SubAssembly>');
  expect(r.tree.components[0]?.children?.[0]?.children?.map(n => n.name)).toEqual(['First lug', 'Second ballast']);
  expect(auditLines(r, 'I03.flattened-subassemblies')).toEqual([
    'The parts of sub-assembly “Engine Mount” were added directly to the part that holds it.',
  ]);
});

const twoFallbackMounts = (first: string, second = '', differentOverhang = false) => {
  const mounts = auditMount(2, 'Outboard', 0) + auditMount(3, 'Center', Math.PI)
    .replace('<SerialNo>', `${differentOverhang ? '<EngineOverhang>5</EngineOverhang>' : ''}<SerialNo>`);
  const xml = file(mounts, stageEngines(first)).replace('<IsMotorMount>1</IsMotorMount>', '<IsMotorMount>0</IsMotorMount>');
  return second ? addSimulation(xml, stageEngines(second)) : xml;
};

it('S1b-b4 names a fallback mount when several mounts were available', () => {
  const r = importRkt(twoFallbackMounts(auditEngine(99, 'Test motor', 'Fixture')));
  const mount = flatten(r.tree.components).find(n => n.id === Object.values(r.motors)[0]?.mountId);
  expect(mount?.name).toBe('Outboard');
  expect(auditLines(r, 'I12.mount-chosen')).toEqual([
    'Motor “Test motor”: the file does not say which motor mount it belongs in (number “99” is not a motor mount in this file). The app put it in “Outboard”, but other mounts were free. Check that this is the right mount before flying.',
  ]);
});

it('S1b-b4 does not warn when a named motor leaves only one free mount', () => {
  const r = importRkt(twoFallbackMounts(auditEngine(2, 'E12', 'Fixture') + auditEngine(-1, 'C6', 'Fixture')));
  expect(Object.values(r.motors)).toHaveLength(2);
  expect(auditLines(r, 'I12.mount-chosen')).toEqual([]);
});

it.each([false, true])('S1b-b4 does not warn when identical unmatched motors fill both mounts (different tubes: %s)', different => {
  const r = importRkt(twoFallbackMounts(auditEngine(-1, 'C6', 'Fixture').repeat(2), '', different));
  expect(Object.values(r.motors)).toHaveLength(different ? 2 : 1);
  expect(auditLines(r, 'I12.mount-chosen')).toEqual([]);
});

it('S1b-b4 does not warn when a loose motor fills the only reconstructed cluster', () => {
  const xml = twoFallbackMounts('').replace('<SimulationResultsList>', stageEngines(auditEngine(-1, 'C6', 'Fixture'))
    + '<SimulationResultsList>');
  const r = importRkt(xml);
  expect(flatten(r.tree.components).find(node => node.name === 'Outboard')?.cluster).toBe('double');
  expect(Object.values(r.motors)).toHaveLength(1);
  expect(auditLines(r, 'I12.mount-chosen')).toEqual([]);
});

it('S1b-b4 warns for both distinct unmatched motors even when their simulation folds', () => {
  const named = auditEngine(2, 'E12', 'Fixture') + auditEngine(3, 'C6', 'Fixture');
  const unmatched = auditEngine(-1, 'E12', 'Fixture') + auditEngine(-1, 'C6', 'Fixture');
  const r = importRkt(twoFallbackMounts(named, unmatched));
  expect(r.configs).toHaveLength(1);
  expect(auditLines(r, 'I12.mount-chosen')).toEqual([
    expect.stringMatching(/E12.*Outboard/), expect.stringMatching(/C6.*Center/),
  ]);
  expect(auditPlan(r).note.group.lines.filter(line => line.kind === 'I12.mount-chosen')).toHaveLength(2);
});

it('S1b-b6 names the motor prevented from igniting by an empty intermediate stage', () => {
  const xml = file('', motor() + `<Stage1Engines>${auditEngine(3, 'Booster', 'Fixture')}</Stage1Engines>`)
    .replace('<StageCount>1</StageCount>', '<StageCount>3</StageCount>')
    .replace('</RocketDesign>', '<Stage2Parts><BodyTube><Len>100</Len><OD>54</OD><ID>52</ID></BodyTube></Stage2Parts>'
      + '<Stage1Parts><BodyTube><SerialNo>3</SerialNo><Len>100</Len><OD>54</OD><ID>52</ID><IsMotorMount>1</IsMotorMount></BodyTube></Stage1Parts></RocketDesign>');
  const r = importRkt(xml);
  expect(auditLines(r, 'I11.staging-unresolved')).toEqual([
    '“A8”: this configuration has no motor in the stage below, so this motor will not ignite. Check the staging on Motors & Configuration before flying.',
  ]);
  expect(auditPlan(r, true).note.text).toContain('“A8”: this configuration has no motor in the stage below, so this motor will not ignite. Check the staging before flying.');

  const duplicate = xml.replace('<AttachedParts>', `<AttachedParts>${auditMount(2, 'Second', 0)}`)
    .replace('</Stage3Engines>', `${auditEngine(2, 'A8', 'Fixture')}</Stage3Engines>`)
    .replace(auditEngine(3, 'Booster', 'Fixture'), auditEngine(3, 'Booster', 'Fixture', -1));
  const pending = importRkt(duplicate);
  const matched = Object.fromEntries(Object.keys(pending.motors).map(id => [id, testMotor(false, 5)]));
  const working = Object.fromEntries(Object.entries(matched).map(([id, motor]) => [id, { motor, note: '' }]));
  const plan = planImport(pending, { working, configs: { [pending.chosenConfigId!]: matched } },
    { launch: DEFAULT_CONDITIONS, text: { mass: String, length: String } });
  expect(plan.note.group.lines.filter(line => line.kind === 'I11.staging-unresolved')).toEqual([
    expect.objectContaining({ text: expect.stringContaining('this motor will not ignite') }),
  ]);
});

it('S1b-b7 discloses the effective bulk density when the file states a negative bulk density', () => {
  const r = importRkt(file('').replace('<Name>Mount</Name>', '<Name>Airframe</Name><DensityType>0</DensityType><Density>-680</Density>'));
  expect(auditLines(r, 'I21.negative-bulk-density')).toEqual([expect.stringMatching(/Airframe.*-680 kg\/m³.*uses.*680 kg\/m³/)]);
});

it('S1b-b7 names a catalogue replacement for the negative density of a merged twin', () => {
  const preset = '<PartMfg>Fixture</PartMfg><PartNo>Twin</PartNo>';
  const twin = (serial: number, name: string, angle: number, material: string) => auditMount(serial, name, angle)
    .replace('<SerialNo>', `${preset}${material}<SerialNo>`);
  const r = importRkt(file(twin(2, 'Kept tube', 0, '')
    + twin(3, 'Dropped tube', Math.PI, '<DensityType>0</DensityType><Density>-680</Density>'), motor()), {
    presets: [{ kind: 'BodyTube', manufacturer: 'Fixture', partNo: 'Twin', description: 'Fixture',
      material: { name: 'Fixture stock', type: 'BULK', density: 950 } }],
  });
  expect(flatten(r.tree.components).filter(n => n.type === 'innertube').map(n => n.name)).toEqual(['Kept tube']);
  expect(auditLines(r, 'I21.negative-bulk-density')).toEqual([expect.stringMatching(/Kept tube.*-680 kg\/m³.*uses.*950 kg\/m³/)]);
});

it('S1b-b8 keeps stated Cd provenance from a merged-away streamer', () => {
  const r = read('', auditMount(2, 'First', 0, auditStrip('Kept strip'))
    + auditMount(3, 'Second', Math.PI, auditStrip('Dropped strip', '<DragCoefficient>0.75</DragCoefficient>')));
  expect(flatten(r.tree.components).filter(n => n.type === 'streamer').map(n => n.name)).toEqual(['Kept strip']);
  expect(auditLines(r, 'I04.auto-recovery-cd')).toEqual([expect.stringContaining('Kept strip')]);
});

it('S1b-g10 keeps and deduplicates the rejected density of merged-away streamers', () => {
  const bad = '<DensityType>1</DensityType><Density>-0.0067</Density>';
  const r = read('', auditMount(2, 'First', 0, auditStrip('Kept strip'))
    + auditMount(3, 'Second', 2 * Math.PI / 3, auditStrip('Dropped strip', bad))
    + auditMount(4, 'Third', 4 * Math.PI / 3, auditStrip('Other strip', bad)));
  expect(flatten(r.tree.components).filter(n => n.type === 'streamer').map(n => n.name)).toEqual(['Kept strip']);
  expect(auditLines(r, 'I04.recovery-density')).toEqual([expect.stringMatching(/Kept strip.*-0\.0067.*Ripstop nylon/)]);
});

it('S1b-g3 bounds the summary of flattened sub-assemblies', () => {
  const r = read('', Array.from({ length: 7 }, (_, i) => `<SubAssembly><Name>Kit ${i + 1}</Name></SubAssembly>`).join(''));
  const lines = r.notes.filter(line => /sub-assembl/i.test(line));
  expect(lines).toEqual([expect.stringMatching(/Kit 1.*Kit 5.*2 more/)]);
  expect(lines[0]).not.toContain('Kit 6');
});

it('S1b-g4 bounds removed-pod and incompatible-part samples', () => {
  const r = read('', Array.from({ length: 7 }, (_, i) => `<ExternalPod><Name>Pod ${i + 1}</Name><Removed>1</Removed></ExternalPod>`
    + `<NoseCone><Name>Cone ${i + 1}</Name></NoseCone>`).join(''));
  expect(auditLines(r, 'I06.rkt-removed-pods')).toEqual([expect.stringMatching(/Pod 1.*Pod 5.*2 more.*as removed/)]);
  expect(auditLines(r, 'I03.left-out')).toEqual([expect.stringMatching(/Cone 1.*Cone 5.*2 more/)]);
  expect(r.notes.join(' ')).not.toMatch(/Pod 6|Cone 6/);
});

it.each([
  ['', ', but no usable guide length.'],
  [guide('0'), ', but no usable guide length.'],
  [guide('2000'), '. Its guide length was not applied to these motors.'],
])('S1b-g5 describes Simulation 1’s guide for a loose loadout (%s)', (field, sentence) => {
  const xml = file('', '<LaunchLatitude>40</LaunchLatitude><LaunchLongitude>-110</LaunchLongitude>' + field)
    .replace('<SimulationResultsList>', motor() + '<SimulationResultsList>');
  const r = importRkt(xml);
  expect(r.launch).toMatchObject({ latitudeDeg: 40, longitudeDeg: -110 });
  expect(r.launch?.launchRodLengthM).toBeUndefined();
  expect(auditLines(r, 'I24.rkt-launch')).toEqual([
    expect.stringContaining(`Simulation 1 supplied the launch site${sentence}`),
  ]);
});

it('Claude D5 bounds removed-pod motor assignments across loose and stored records', () => {
  const pod = `<ExternalPod><Name>Gone pod</Name><Removed>1</Removed><AttachedParts>${auditMount(9, 'Gone mount', 0)}</AttachedParts></ExternalPod>`;
  const sets = Array.from({ length: 7 }, (_, i) => auditEngine(9, `Removed motor ${i + 1}`, 'Fixture')).join('');
  const r = importRkt(file(pod, motor() + stageEngines(sets)).replace('<SimulationResultsList>', sets + '<SimulationResultsList>'));
  const receipt = r.notes.filter(line => /assigned to mount serial|more motors on removed pods/.test(line));
  expect(receipt).toHaveLength(6);
  expect(receipt.join(' ')).toMatch(/Removed motor 1.*Removed motor 5.*2 more motors on removed pods were left out/);
  expect(receipt.join(' ')).not.toMatch(/Removed motor [67]/);
  expect(Object.values(r.motors).map(ref => ref.designation)).toEqual(['A8']);
});

it('Claude D5 bounds unmatched recovery events in the design and folded simulations', () => {
  const unmatched = events(Array.from({ length: 7 }, (_, i) => event(4).replace('>2<', `>${21 + i}<`)).join(''));
  const xml = addSimulation(file(chute, motor()).replace('</RocketDesign>', unmatched + '</RocketDesign>'), motor() + unmatched);
  const r = importRkt(xml);
  expect(r.configs).toHaveLength(1);
  expect(auditLines(r, 'I11.unmatched-recovery')).toEqual([
    expect.stringMatching(/The rocket design:.*“21”.*“25”.*and 2 more/),
    expect.stringMatching(/Simulation 2:.*“21”.*“25”.*and 2 more/),
  ]);
  expect(auditLines(r, 'I11.unmatched-recovery').join(' ')).not.toMatch(/“2[67]”/);
});

it('Claude D8 bounds both bulk density cautions and pairs the displayed values with the named parts', () => {
  const parts = Array.from({ length: 8 }, (_, i) => `<Ring><Name>Ring ${i + 1}</Name><UsageCode>0</UsageCode>
    <DensityType>0</DensityType><Density>${i % 2 === 0 ? 0 : -700 - i}</Density></Ring>`).join('');
  const r = read('', parts);
  const zero = auditLines(r, 'I21.zero-bulk-density').join(' ');
  const negative = auditLines(r, 'I21.negative-bulk-density').join(' ');
  expect(zero).toMatch(/Ring 1.*680 kg\/m³.*Ring 5.*680 kg\/m³/);
  expect(negative).toMatch(/Ring 2.*-701 kg\/m³.*Ring 4.*-703 kg\/m³/);
  expect(zero + negative).not.toMatch(/Ring [678]/);
  expect(r.notes.join(' ')).toMatch(/1 more part with zero bulk density/);
  expect(r.notes.join(' ')).toMatch(/2 more parts with negative bulk density/);
});

it.each([
  ['I11.pro-conditions', /“Strip, 1”.*“Strip, 5” and 2 more/],
  ['I04.auto-recovery-cd', /Strip, 1.*Strip, 5.*and 2 more/],
  ['I04.recovery-density', /Strip, 1.*Strip, 5.*and 2 more/],
] as const)('Claude D7 keeps the overflow count for %s', (kind, remainder) => {
  const parts = Array.from({ length: 7 }, (_, i) => auditStrip(`Strip, ${i + 1}`,
    `<SerialNo>${i + 2}</SerialNo><DragCoefficient>0.75</DragCoefficient><DensityType>1</DensityType><Density>1e308</Density>`)).join('');
  const pro = events(Array.from({ length: 7 }, (_, i) => event(4, '<ProEvent>1</ProEvent>').replace('>2<', `>${i + 2}<`)).join(''));
  const r = read(pro, parts);
  const lines = auditLines(r, kind);
  expect(lines).toEqual([expect.stringMatching(remainder)]);
  expect(lines[0]).not.toContain('Strip, 6');
});

it('S1b-g9 rewords recovery Cd and fin-rotation instructions in headless output', () => {
  const fin = '<FinSet><FinCount>3</FinCount><RootChord>60</RootChord><TipChord>30</TipChord><SemiSpan>30</SemiSpan><Thickness>3</Thickness></FinSet>';
  const r = read('', auditStrip('Strip', '<DragCoefficient>0.75</DragCoefficient>') + fin + fin);
  const browser = auditPlan(r).note.text;
  expect(browser).toMatch(/part’s Drag coefficient/);
  expect(browser).toMatch(/Rotation field/);
  const headless = auditPlan(r, true).note.text;
  expect(headless).not.toMatch(/part’s Drag coefficient|Rotation field/);
  expect(headless).toContain('set the recovery drag coefficient to 0.75');
  expect(headless).toContain('adjust the fin rotation in the design');
});

it('Dec21:BX-22 compares folded and opened guides with the current shared length after save and reopen', () => {
  const other = motor().replace('A8', 'B6');
  const xml = addSimulation(addSimulation(addSimulation(file('', guide('2000') + motor()),
    guide('2000') + other), guide('1500') + other), other);
  const r = importRkt(xml);
  const text = { mass: String, length: String };
  const plan = planImport(r, { working: {}, configs: {} }, { launch: DEFAULT_CONDITIONS, text });
  expect(plan.note.text).toContain('1 other simulation states a different guide length');
  const launch = { ...plan.snapshot.launch, launchRodLengthM: 1.5 };
  const saved = exportOrk({ name: 'Saved', tree: r.tree, configs: r.configs, activeConfigId: r.chosenConfigId, launch });
  const reopened = planImport(importOrk(saved), { working: {}, configs: {} }, { launch: DEFAULT_CONDITIONS, text });
  const { snapshot } = reopened;
  expect(snapshot.launch.launchRodLengthM).toBe(1.5);
  expect(reopened.note.text).toMatch(/Simulation 1 states a guide length of 2 m.*in the original file, but Rod length is 1.5 m/);
  const savedConfigs = snapshot.savedConfigs!;
  const next = planConfigSwitch({ ...snapshot, savedConfigs, activeConfigId: snapshot.activeConfigId ?? null, unmatchedRefs: {} },
    savedConfigs[1]!, text);
  expect(next.note.group.lines.filter(line => line.kind.startsWith('I24.configuration-'))).toEqual([
    expect.objectContaining({ tier: 'information', text: expect.stringMatching(/Simulation 2.*2 m.*Rod length is 1.5 m/) }),
    expect.objectContaining({ tier: 'information', text: expect.stringMatching(/Simulation 4 states no usable guide length.*1.5 m/) }),
  ]);
});

it('Dec21:BX-22 gives one line per stated guide length, whichever way it differs from Rod length', () => {
  const lines = (statedGuides: { simulation: number; lengthM: number | null }[], rodM: number) =>
    statedGuideNotes({ statedGuides }, rodM).map(line => [line.tier, line.text.split(' guide length')[0]]);
  const all = [1.5, 1.99, 2, 2.01, 1.5, null, 1.5, null].map((lengthM, i) => ({ simulation: i + 1, lengthM }));
  expect(lines([...all, all[0]!], 2)).toEqual([
    ['caution', 'Simulations 1, 5 and 7 state a'], ['caution', 'Simulation 2 states a'],
    ['information', 'Simulation 4 states a'], ['information', 'Simulations 6 and 8 state no usable'],
  ]);
  expect(lines(Array.from({ length: 39 }, (_, i) => ({ simulation: i + 2, lengthM: 0.9144 })), 4.572))
    .toEqual([['caution', 'Simulations 2, 3, 4, 5, 6 and 34 others state a']]);
  expect(statedGuideNotes(undefined, 2)).toEqual([]);
});

it('a saved .ork with stated guides on configurations without a name reopens without a word about their names', () => {
  const r = importRkt(addSimulation(file('', guide('2000') + motor()), guide('1500') + motor().replace('A8', 'B6')));
  const configs = r.configs.map(c => ({ ...c, name: null }));
  const saved = exportOrk({ name: 'Saved', tree: r.tree, configs, activeConfigId: r.chosenConfigId, launch: DEFAULT_CONDITIONS });
  const back = importOrk(saved);
  expect(back.configs.map(c => [c.name, c.statedGuides?.[0]?.lengthM])).toEqual([[null, 2], [null, 1.5]]);
  expect(back.notes.join('\n')).not.toMatch(/invalid <name>|motorconfiguration/);
  // An empty name that carries nothing is still a damaged one.
  expect(importOrk(saved.replace(/ mmrsim-stated-guides="[^"]*"/, '')).notes.join('\n')).toContain('invalid <name>');
});

it('says that the settings stay beside the loss of the previous winds aloft', () => {
  const plan = planImport(importRkt(file('', '<LaunchGuideLen>unknown</LaunchGuideLen>' + motor())), { working: {}, configs: {} },
    { launch: { ...DEFAULT_CONDITIONS, launchRodLengthM: 6, windLevels: [{ altitude: 0, speed: 5, direction: 0 }, { altitude: 1000, speed: 9, direction: 0 }] },
      text: { mass: String, length: String } });
  expect(plan.note.text).toMatch(/Launch conditions keep the settings you had .*winds aloft were removed/);
});

it('gives an API caller the launch lines without the places where the app shows them', () => {
  const site = (altitude: string) => `<LaunchLatitude>40</LaunchLatitude><LaunchLongitude>-110</LaunchLongitude><LaunchAltitude>${altitude}</LaunchAltitude>`;
  const r = importRkt(addSimulation(file('', site('abc') + guide('2000') + motor()), guide('1500') + motor()));
  const lines = (headless: boolean) => planImport(r, { working: {}, configs: {} },
    { launch: DEFAULT_CONDITIONS, text: { mass: String, length: String }, headless }).note;
  expect(lines(false).text).toContain('Motors & Configuration');
  for (const text of [lines(true).text, ...lines(true).group.lines.map(line => line.text)]) expect(text).not.toMatch(/Motors & Configuration|your /);
  expect(lines(true).text).toMatch(/The app set Rod length to that value\./);
});

it('Dec21:BX-22 names a folded simulation’s unusable guide length', () => {
  const { notes } = importRkt(addSimulation(file('', guide('2000') + motor()), guide('0') + motor()));
  expect(notes.join('\n')).toMatch(/Simulation 2 .*states an unusable guide length \(“0”\)/);
});

it('S7b-g3 names both guide lengths in the selected Rocket dimensions unit', () => {
  const [line] = statedGuideNotes({ statedGuides: [{ simulation: 2, lengthM: 1.8288 }] }, 0.9144, 'in');
  expect(line?.text).toContain('a guide length of 72 in (1.8288 m), but Rod length is 36 in (0.9144 m)');
});

it.each([false, true])('Dec21:BX-22 keeps the stated guides of a configuration that an .ork lists twice (attribute first: %s)', first => {
  const r = importRkt(addSimulation(file('', guide('2000') + motor()), guide('1500') + motor()));
  const saved = exportOrk({ name: 'Saved', tree: r.tree, configs: r.configs, activeConfigId: r.chosenConfigId, launch: DEFAULT_CONDITIONS });
  const block = /<motorconfiguration configid="[^"]+"[^>]*>[\s\S]*?<\/motorconfiguration>/.exec(saved)![0];
  expect(block).toContain('mmrsim-stated-guides');
  const plain = block.replace(/ mmrsim-stated-guides="[^"]*"/, '');
  const twice = saved.replace(block, first ? block + plain : plain + block);
  expect(importOrk(twice).configs[0]!.statedGuides).toEqual([
    { simulation: 1, lengthM: 2, originalFile: true },
    { simulation: 2, lengthM: 1.5, originalFile: true },
  ]);
});

it('Dec21:BX-22 leaves launch-site lines with the opened simulation, whose site flies in every configuration', () => {
  const site = (lat: number, altitude: number) => `<LaunchLatitude>${lat}</LaunchLatitude><LaunchLongitude>-110</LaunchLongitude><LaunchAltitude>${altitude}</LaunchAltitude>`;
  const other = motor().replace('A8', 'B6');
  const r = importRkt(addSimulation(addSimulation(file('', site(40, 100) + motor()), site(35, 1200) + other), site(36, 1300) + other));
  const text = { mass: String, length: String };
  const { snapshot } = planImport(r, { working: {}, configs: {} }, { launch: DEFAULT_CONDITIONS, text });
  const next = planConfigSwitch({ ...snapshot, savedConfigs: snapshot.savedConfigs!, activeConfigId: snapshot.activeConfigId ?? null, unmatchedRefs: {} },
    snapshot.savedConfigs![1]!, text);
  expect(snapshot.launch).toMatchObject({ latitudeDeg: 40, launchAltitudeM: 100 });
  expect(next.note.text).not.toMatch(/latitude|site altitude/);
});

it.each([['no simulation', `<RockSimDocument><DesignInformation>${design('')}</DesignInformation></RockSimDocument>`],
  ['the app’s own export', exportRkt({ name: 'Own', tree: { components: [{ type: 'stage', id: 's', children: [{ type: 'bodytube', id: 'b', length: 0.3, outerRadius: 0.02 }] }] } })]])(
  'says that the settings of the previous design stay when a file supplies none (%s)', (_case, xml) => {
    const plan = planImport(importRkt(xml), { working: {}, configs: {} },
      { launch: { ...DEFAULT_CONDITIONS, launchRodLengthM: 6, windAverage: 9 }, text: { mass: String, length: String } });
    expect(plan.snapshot.launch).toMatchObject({ launchRodLengthM: 6, windAverage: 9 });
    expect(plan.note.group.lines).toContainEqual(expect.objectContaining({ tier: 'caution', text: expect.stringContaining('keep the settings you had') }));
  });

it.each([['100000', 100], ['100010', undefined]])('Dec21:BX-22 accepts guide mm %s through the 100 m limit', (input, accepted) => {
  expect(read(guide(input)).launch?.launchRodLengthM).toBe(accepted);
});

it('Dec21:BX-22 explains why a design-only guide does not fly in a headless import', () => {
  const r = importRkt(`<RockSimDocument><DesignInformation>${design('')}</DesignInformation></RockSimDocument>`);
  const plan = planImport(r, { working: {}, configs: {} },
    { launch: DEFAULT_CONDITIONS, text: { mass: String, length: String }, headless: true });
  expect(plan.note.text).toContain('The app uses a simulation’s guide length only, and this file has no simulation');
  expect(plan.note.text).toContain('The app flies its default Rod length of 1 m');
  expect(plan.note.text).not.toContain('your Rod length');
});

it('Dec21:BX-22 names unreadable folded coordinates and guides before comparing usable values', () => {
  const site = '<LaunchLatitude>40</LaunchLatitude><LaunchLongitude>-110</LaunchLongitude>';
  const xml = addSimulation(file('', site + guide('2000') + motor()), site
    + '<LaunchLatitude>bad lat</LaunchLatitude><LaunchLongitude>bad lon</LaunchLongitude>'
    + guide('2000') + guide('bad guide') + motor());
  const { notes } = importRkt(xml);
  expect(notes.join('\n')).toMatch(/Simulation 2 has an unreadable latitude \(“bad lat”\)/);
  expect(notes.join('\n')).toMatch(/Simulation 2 has an unreadable longitude \(“bad lon”\)/);
  expect(notes.join('\n')).toMatch(/Simulation 2 has an unreadable guide length \(“bad guide”\)/);
});

it('Dec21:BX-22 names a folded guide when the opened simulation states none', () => {
  const r = importRkt(addSimulation(file('', motor()), guide('2000') + motor()));
  const plan = planImport(r, { working: {}, configs: {} }, { launch: DEFAULT_CONDITIONS, text: { mass: String, length: String } });
  expect(plan.note.text).toContain('Simulation 1 states no usable guide length');
  expect(plan.note.text).toMatch(/Simulation 2 states a guide length of 2 m.*but Rod length is 1 m/);
});

it.each([[5, '<DeployAltitude>-30</DeployAltitude>', '-30 m', 'I11.altitude-trigger'],
  [2, '<DeplyTime>-2</DeplyTime>', '-2 s', 'I11.deploy-delay']] as const)(
  'Dec21:S1b-2 carries only the inactive configuration’s recovery cautions for type %s', (type, field, value, kind) => {
  const other = motor().replace('A8', 'B6');
  const recovery = events(event(type, field) + event(28)
    + event(4).replace('<PartSerialNo>2', '<PartSerialNo>99'));
  const r = importRkt(addSimulation(file(chute, motor()), recovery + other));
  const text = { mass: String, length: String };
  const { snapshot, note } = planImport(r, { working: {}, configs: {} }, { launch: DEFAULT_CONDITIONS, text });
  expect(note.text).not.toContain(value);
  const savedConfigs = snapshot.savedConfigs!;
  const next = planConfigSwitch({ ...snapshot, savedConfigs, activeConfigId: snapshot.activeConfigId ?? null, unmatchedRefs: {} },
    savedConfigs[1]!, text);
  const recoveryLines = next.note.group.lines.filter(line => line.kind.startsWith('I11.'));
  expect(recoveryLines.map(line => line.kind)).toEqual(expect.arrayContaining([kind, 'I11.conflicting-recovery', 'I11.unmatched-recovery']));
  expect(recoveryLines).toHaveLength(3);
  expect(recoveryLines.find(line => line.kind === kind)?.text).toContain(value);
  expect(recoveryLines.every(line => line.tier === 'caution')).toBe(true);
  expect(next.note.text).not.toContain('Simulation 2 recovery:');
});

it.each([[2, '<DeplyTime>-2</DeplyTime>', event(1)], [5, '', event(4)]] as const)(
  'Dec21:S1b-2 describes the invalid first trigger %s and gives the effective deployment once', (type, field, later) => {
    const { notes } = read(events(event(type, field) + later), chute);
    expect(notes.join(' ')).toMatch(/the file (states a deployment delay of -2 s|asks for an altitude but names none)/);
    expect(notes.join(' ')).not.toMatch(/skips the later events \(at (apogee|the ejection charge)\)/);
  });

it('Dec21:S1b-2 names the unknown recovery code without claiming the later altitude was discarded', () => {
  const { notes } = read(events(event(28) + event(5, '<DeployAltitude>150</DeployAltitude>')), chute);
  expect(notes.join(' ')).toMatch(/recognise \(28\).*150 m/);
  expect(notes.join(' ')).not.toContain('keeps the default trigger');
});

it('Dec21:S1b-b2 tiers a vented chute by the flown drag coefficient', () => {
  const r = read('', chute.replace('</Parachute>', '<Dia>400</Dia><SpillHoleDia>240</SpillHoleDia>'
    + '<DragCoefficient>0.75</DragCoefficient></Parachute>'));
  expect(r.noteTiers).toContainEqual(expect.objectContaining({ kind: 'I04.auto-recovery-cd', tier: 'caution',
    text: expect.stringMatching(/flies at 0\.8 \(0\.51 with its spill hole\)/) }));
});

it.each([[0.5999, 'caution'], [0.6, 'information'], [0.6001, 'information'],
  [0.8999, 'information'], [0.9, 'information'], [0.9001, 'caution']] as const)(
  'Dec21:S1b-b2 tiers a catalogue Cd of %s at the 20 percent boundary', (cd, tier) => {
    const r = importRkt(file('<Parachute><Name>Catalogue</Name><PartMfg>Fixture</PartMfg><PartNo>Chute</PartNo>'
      + '<DragCoefficient>0.75</DragCoefficient></Parachute>'), {
      presets: [{ kind: 'Parachute', manufacturer: 'Fixture', partNo: 'Chute', description: 'Fixture', dragCoefficient: cd }],
    });
    expect(r.noteTiers?.find(note => note.kind === 'I04.auto-recovery-cd')?.tier).toBe(tier);
  });

it.each(['1828.8', '1.8288'])('Dec21:BX-22 imports guide length %s even without a usable site', value => {
  const r = read(`<LaunchGuideLen>${value}</LaunchGuideLen><LaunchLongitude>0</LaunchLongitude>`);
  expect(r.launch?.launchRodLengthM).toBeCloseTo(1.8288, 8);
  expect(r.configLaunch?.[r.chosenConfigId!]?.launch?.launchRodLengthM).toBeCloseTo(1.8288, 8);
  expect(r.notes.join(' ')).toMatch(/guide length .*Rod length/i);
});

it.each(['', guide('0'), guide('50'), guide('9999999')])(
  'Dec21:BX-22 discloses when the guide is retained (%s)', guide => {
    const r = read(guide);
    expect(r.launch?.launchRodLengthM).toBeUndefined();
    const headless = (launch: typeof DEFAULT_CONDITIONS) => planImport(r, { working: {}, configs: {} },
      { launch, text: { mass: String, length: String }, headless: true }).note.text;
    expect(headless(DEFAULT_CONDITIONS)).toContain('The app flies its default Rod length of 1 m');
    expect(headless({ ...DEFAULT_CONDITIONS, launchRodLengthM: 2 })).toContain('The app flies with a Rod length of 2 m');
    expect(r.noteTiers?.find(note => note.kind === 'I24.rkt-launch')?.text).not.toContain('The app flies');
  });

it.each([
  ['12192', guide('12.192'), 12.192],
  ['914.4', guide('2438.4') + guide('2.4384'), 2.4384],
  ['914.4', guide('2.4384') + guide('2438.4'), 2.4384],
  ['2438400', guide('2.4384') + guide('2438.4'), 2.4384],
] as const)('Dec21:BX-22 corroborates metres against the design %s or a second copy', (designLength, fields, metres) => {
  const r = importRkt(file('', fields + motor()).replace('1828.8</LaunchGuideLength>', `${designLength}</LaunchGuideLength>`));
  expect(r.launch?.launchRodLengthM).toBeCloseTo(metres, 8);
});

it('Dec21:BX-22 quotes the unusable numeric guide even after an unreadable duplicate', () => {
  expect(read(guide('0') + guide('unknown')).notes.join(' ')).toContain('unusable guide length (“0”)');
});

it('Dec21:BX-22 discloses the guide discarded by a fold', () => {
  const r = importRkt(addSimulation(file('', guide('2000') + motor()), guide('6000') + motor()));
  expect(r.configs).toHaveLength(1);
  expect(r.launch?.launchRodLengthM).toBe(2);
  const { note } = planImport(r, { working: {}, configs: {} }, { launch: DEFAULT_CONDITIONS, text: { mass: String, length: String } });
  expect(note.group.lines).toContainEqual(expect.objectContaining({ kind: 'I24.configuration-longer-guide',
    tier: 'information', text: expect.stringMatching(/Simulation 2.*6 m.*but Rod length is 2 m/) }));
  expect(r.notes.join(' ')).toContain('1 other simulation states a different guide length');
  expect(r.notes.join(' ')).toContain('reads no other launch condition from a .rkt');
});

it('Dec21:BX-22 does not borrow a guide for a loose motor set', () => {
  const xml = file('', guide('2000')).replace('<SimulationResultsList>', motor() + '<SimulationResultsList>');
  const r = importRkt(xml);
  expect(r.configs[0]?.id).toBe('rocksim-design');
  expect(r.launch?.launchRodLengthM).toBeUndefined();
  expect(r.notes.join(' ')).toContain('have no guide length of their own');
});

it('Dec21:BX-22 a motor-bearing file written by the app has no guide caution', () => {
  const r = read(guide('2000'));
  const saved = exportRkt({ name: r.tree.name ?? 'Saved', tree: r.tree, motors: r.motors });
  expect(saved).toContain('<SimulationResults>');
  expect(importRkt(saved).noteTiers?.some(note => note.kind === 'I24.guide-length')).toBe(false);
  expect(importRkt(saved).notes.join(' ')).not.toContain('the guide length from a .rkt');
});

it.each([['914.4', 'caution'], ['6000', 'information'], ['2000', undefined]])(
  'Dec21:BX-22 keeps the opened guide and gives the other configuration its own tier (%s)',
  (length, tier) => {
    const xml = addSimulation(file('', guide('2000') + motor()), guide(length) + motor().replace('A8', 'B6'));
    const imported = { ...importRkt(xml), name: 'Guides', sourceFormat: 'rkt' as const };
    const { snapshot, note } = planImport(imported, { working: {}, configs: {} }, {
      launch: DEFAULT_CONDITIONS, text: { mass: String, length: String },
    });
    expect(snapshot.launch.launchRodLengthM).toBe(2);
    expect(note.text.includes('1 other simulation states a different guide length')).toBe(!!tier);
    const state = { ...snapshot, unmatchedRefs: {}, savedConfigs: snapshot.savedConfigs ?? [], activeConfigId: snapshot.activeConfigId ?? null };
    const next = planConfigSwitch(state, state.savedConfigs[1]!, { mass: String, length: String });
    const guideLine = next.note.group.lines.find(line => line.kind.startsWith('I24.configuration-'));
    expect(guideLine?.tier).toBe(tier);
    if (tier) expect(guideLine?.text).toMatch(/Simulation 2 states a guide length.*Rod length is one setting/);
  });

it('Dec21:BX-22 uses the replacement simulation’s guide when the first motor cannot load', () => {
  const imported = importRkt(addSimulation(file('', guide('2000') + motor()), guide('6000') + motor().replace('A8', 'B6')));
  const other = imported.configs[1]!;
  const mount = Object.keys(other.motors)[0]!;
  const { snapshot, note } = planImport(imported, { working: {}, configs: { [other.id]: { [mount]: testMotor(false, 5) } } },
    { launch: DEFAULT_CONDITIONS, text: { mass: String, length: String }, headless: true });
  expect(snapshot.activeConfigId).toBe(other.id);
  expect(snapshot.launch.launchRodLengthM).toBe(6);
  expect(note.text).toMatch(/Simulation 2 states a guide length of 6 m.*1 other simulation/s);
  expect(note.text).toContain('reads no other launch condition from a .rkt');
  expect(snapshot.savedConfigs?.[0]?.statedGuides).toEqual([{ simulation: 1, lengthM: 2 }]);
  expect(snapshot.savedConfigs?.[1]?.statedGuides).toEqual([{ simulation: 2, lengthM: 6 }]);
  expect(snapshot.savedConfigs?.[1]?.stageMassNotes).toBeUndefined();
});

it.each([
  ['1189,94', undefined],
  ['1200</LaunchAltitude><LaunchAltitude>unknown', 1200],
  ['unknown</LaunchAltitude><LaunchAltitude>1200', 1200],
])(
  'Dec21:S1b-4 and Dec21:S1b-b5 report unreadable altitude %s', (value, altitude) => {
    const r = read(`<LaunchLatitude>40</LaunchLatitude><LaunchLongitude>-110</LaunchLongitude><LaunchAltitude>${value}</LaunchAltitude>`);
    expect(r.launch?.launchAltitudeM).toBe(altitude);
    expect(r.notes.join(' ')).toContain(altitude === undefined ? '1189,94' : 'unknown');
    expect(r.notes.join(' ')).toMatch(altitude === undefined ? /keeps the Site altitude that Launch conditions already have/ : /last readable site altitude/);
    expect(importedLaunch({ ...DEFAULT_CONDITIONS, launchAltitudeM: 410 }, r.launch).launchAltitudeM).toBe(altitude ?? 410);
  });

it.each(['', '<LaunchAltitude>1200</LaunchAltitude>'])('Dec21:S1b-4 and Dec21:S1b-b5 retain a folded altitude diagnostic', elevation => {
  const site = '<LaunchLatitude>40</LaunchLatitude><LaunchLongitude>-110</LaunchLongitude>';
  const r = importRkt(addSimulation(file('', site + elevation + motor()), site + elevation + '<LaunchAltitude>unknown</LaunchAltitude>' + motor()));
  expect(r.configs).toHaveLength(1);
  expect(r.notes.join(' ')).toMatch(/Simulation 2 has an unreadable site altitude \(“unknown”\).*shared configuration/);
});

it('Dec21:S1b-4 handles blank site tags as unstated', () => {
  const r = read('<LaunchLatitude> </LaunchLatitude><LaunchLongitude/><LaunchAltitude/>');
  expect(r.launchSiteRefused).toBeUndefined();
  expect(r.noteTiers?.some(note => note.kind === 'I24.site-retained')).toBe(false);
});

it('Dec21:S1b-2 names the conflicting recovery trigger once', () => {
  const later = event(5, '<DeployAltitude>100</DeployAltitude>');
  const r = read(events(event(4) + event(4) + later + later), chute);
  const conflict = r.notes.filter(line => line.includes('conflicting recovery'));
  expect(conflict).toHaveLength(1);
  expect(conflict[0]).toMatch(/Simulation 1.*Main.*apogee.*100 m/);
  const device = flatten(r.tree.components).find(n => n.name === 'Main')!;
  expect((r.configs[0]?.deployments?.[device.id!] ?? device).deployEvent).toBe('apogee');
});

it('Dec21:S1b-2 reports a folded simulation’s discarded events once with source evidence', () => {
  const first = events(event(4));
  const later = event(2, '<DeplyTime>-2</DeplyTime>') + event(5, '<DeployAltitude>-30</DeployAltitude>') + event(28);
  const r = importRkt(addSimulation(file(chute, first + motor()), events(event(4) + later) + motor()));
  expect(r.configs).toHaveLength(1);
  const note = r.noteTiers?.find(line => line.kind === 'I11.conflicting-recovery');
  expect(note?.text).toMatch(/Simulation 2: “Main”.*apogee.*-2 s.*-30 m.*event type 28/);
  expect(r.notes).toContain(note?.text);
});

it.each([
  [2, '<DeplyTime>-2</DeplyTime>', /Main.*-2 s.*ejection charge/],
  [5, '<DeployAltitude>-30</DeployAltitude>', /Main.*-30 m.*apogee/],
] as const)('Dec21:S1b-5 and Dec21:S1b-b8 quote invalid recovery values for type %s', (type, field, message) => {
  const r = read(events(event(type, field)), chute);
  expect(r.noteTiers?.some(note => note.tier === 'caution' && message.test(note.text))).toBe(true);
  const device = flatten(r.tree.components).find(n => n.name === 'Main')!;
  const effective = r.configs[0]?.deployments?.[device.id!] ?? device;
  expect(effective).toMatchObject({ deployEvent: type === 2 ? 'ejection' : 'apogee', deployDelay: 0 });
});

it('Dec21:S1b-b6 names the negative launch timer and the pad ignition used', () => {
  const r = importRkt(file('', motor('<IgnitionDelay>-1.5</IgnitionDelay>')));
  expect(Object.values(r.motors)[0]?.ignitionEvent).toBeUndefined();
  expect(r.notes.join(' ')).toMatch(/Mount.*-1\.5 s.*Automatic.*0 s/);
});

it('Dec21:S1b-b6 keeps the pad-timer caution with an inactive imported configuration', () => {
  const xml = addSimulation(file('', motor()), motor('<IgnitionDelay>-1.5</IgnitionDelay>').replace('A8', 'B6'));
  const imported = { ...importRkt(xml), name: 'Timers', sourceFormat: 'rkt' as const };
  const text = { mass: String, length: String };
  const { snapshot, note } = planImport(imported, { working: {}, configs: {} }, { launch: DEFAULT_CONDITIONS, text });
  expect(note.text).not.toContain('states an ignition delay');
  const savedConfigs = snapshot.savedConfigs!;
  const next = planConfigSwitch({ ...snapshot, savedConfigs, activeConfigId: snapshot.activeConfigId ?? null, unmatchedRefs: {} },
    savedConfigs[1]!, text);
  expect(next.note.group.lines).toContainEqual(expect.objectContaining({ kind: 'I11.pad-ignition-delay', tier: 'caution',
    text: expect.stringMatching(/Mount.*-1\.5 s.*Automatic.*0 s/) }));
});

it('Dec21:S1b-b2 discloses the automatic Cd used for a streamer', () => {
  const r = read('', '<Streamer><Name>Strip</Name><Len>500</Len><Width>50</Width><DragCoefficient>0.75</DragCoefficient></Streamer>');
  expect(r.noteTiers).toContainEqual(expect.objectContaining({ tier: 'caution',
    text: expect.stringMatching(/0\.75.*Strip.*0\.0[89].*automatic value.*Drag coefficient/) }));
});

it('Dec21:S1b-b2 groups automatic and catalogue chutes by consequence', () => {
  const r = importRkt(file(chute.replace('</Parachute>', '<DragCoefficient>0.75</DragCoefficient></Parachute>')
    + '<Parachute><Name>Catalogue</Name><PartMfg>Fixture</PartMfg><PartNo>Chute</PartNo><DragCoefficient>0.75</DragCoefficient></Parachute>'), {
    presets: [{ kind: 'Parachute', manufacturer: 'Fixture', partNo: 'Chute', description: 'Fixture', dragCoefficient: 2.2 }],
  });
  const notes = r.noteTiers?.filter(line => line.kind === 'I04.auto-recovery-cd');
  expect(notes).toEqual(expect.arrayContaining([
    expect.objectContaining({ tier: 'information', text: expect.stringMatching(/Main.*0\.8.*automatic value/) }),
    expect.objectContaining({ tier: 'caution', text: expect.stringMatching(/Catalogue.*2\.2.*catalogue value/) }),
  ]));
  expect(notes).toHaveLength(2);
});

it('Dec21:S1b-b7 names the streamer fabric used after rejecting a negative density', () => {
  const r = read('', '<Streamer><Name>Strip</Name><Len>500</Len><Width>50</Width><DensityType>1</DensityType><Density>-0.0067</Density></Streamer>');
  expect(r.notes.join(' ')).toMatch(/Strip.*-0\.0067.*default recovery material “Ripstop nylon”.*0\.067 kg\/m²/);
});

it.each([1, 2])('Dec21:S1b-b7 gives the line density per canopy with %s canopies', count => {
  const r = read('', chute.replace('</Parachute>', `<ChuteCount>${count}</ChuteCount><ShroudLineCount>6</ShroudLineCount>`
    + '<ShroudLineMassPerMM>-0.001</ShroudLineMassPerMM></Parachute>'));
  const note = r.noteTiers?.find(line => line.kind === 'I04.recovery-density');
  expect(note?.text).toMatch(/Main.*shroud-line mass -0\.001.*default recovery material.*0\.0018 kg\/m/);
  expect(note?.text.includes('per canopy')).toBe(count === 2);
});

it('Dec21:S1b-b7 reports a shock cord’s replacement line density', () => {
  const r = read('', '<MassObject><TypeCode>1</TypeCode><Name>Cord</Name><Len>500</Len><DensityType>2</DensityType><Density>-0.0067</Density></MassObject>');
  expect(r.notes.join(' ')).toMatch(/Cord.*Density -0\.0067.*default recovery material.*kg\/m/);
});

it('Dec21:S1b-b7 omits the recovery device on a tube merged into its twin', () => {
  const tube = (label: string, angle: number) => `<BodyTube><OD>4.7625</OD><ID>1.5875</ID><Len>25.4</Len>
    <IsInsideTube>1</IsInsideTube><RadialLoc>12.7</RadialLoc><RadialAngle>${angle}</RadialAngle>
    <AttachedParts><Streamer><Name>${label}</Name><Len>500</Len><Width>50</Width><DensityType>1</DensityType>
    <Density>-0.0067</Density></Streamer></AttachedParts></BodyTube>`;
  const r = read('', tube('First strip', 0) + tube('Second strip', Math.PI));
  const strips = flatten(r.tree.components).filter(node => node.type === 'streamer');
  expect(strips).toHaveLength(1);
  const note = r.noteTiers?.find(line => line.kind === 'I04.recovery-density');
  expect(note?.text).toContain(strips[0]!.name);
  expect(note?.text).not.toContain(strips[0]!.name === 'First strip' ? 'Second strip' : 'First strip');
});

it('Dec21:S7c-6 identifies the original refusal name as file evidence after a rename', () => {
  const r = importRkt(file('', motor('<EngineCount>2</EngineCount>')));
  const refusal = r.configs[0]!.motorLoadoutRefusal!;
  expect(r.configs[0]!.name).toBe('Simulation 1 (“Original”)');
  const cfg = { id: r.chosenConfigId!, name: 'Club', isDefault: false, motors: {}, motorLoadoutRefusal: refusal };
  const plan = planConfigSwitch({ savedConfigs: [cfg], activeConfigId: null, mountMotors: {}, unmatchedRefs: {}, tree: r.tree },
    cfg, { mass: String, length: String });
  expect(plan.note.text).toMatch(/Flight configuration “Club” applied\..*Simulation 1.*“Original”.*name in the file/);
  const legacyRefusal = refusal.replace(', name in the file', '');
  const xml = exportOrk({ name: 'Saved', tree: r.tree, configs: [{ ...r.configs[0]!, name: 'Club', motorLoadoutRefusal: legacyRefusal }] });
  const loaded = importOrk(xml);
  const reopened = planImport({ ...loaded, name: 'Saved', sourceFormat: 'ork' }, { working: {}, configs: {} },
    { launch: DEFAULT_CONDITIONS, text: { mass: String, length: String } });
  expect(reopened.note.text).toMatch(/Flight configuration “Club”\..*Simulation 1.*“Original”.*name in the file/);
});
