// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { exportRkt, importRkt } from './rocksimFile.js';
import { importedLaunch, planConfigSwitch, planImport } from './importApply.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { exportOrk, importOrk } from './orkFile.js';
import { statedGuideNotes } from './statedGuides.js';
import { testMotor } from './autoDelay.testSupport.js';
import type { ComponentNode } from '@online-openrocket/engine';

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
  expect(reopened.note.text).toMatch(/Simulation 1 states a guide length of 2 m.*but Rod length is 1.5 m/);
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

it('Dec21:BX-22 keeps the stated guides of a configuration that an .ork lists twice', () => {
  const r = importRkt(addSimulation(file('', guide('2000') + motor()), guide('1500') + motor()));
  const saved = exportOrk({ name: 'Saved', tree: r.tree, configs: r.configs, activeConfigId: r.chosenConfigId, launch: DEFAULT_CONDITIONS });
  const block = /<motorconfiguration configid="[^"]+"[^>]*>[\s\S]*?<\/motorconfiguration>/.exec(saved)![0];
  expect(block).toContain('mmrsim-stated-guides');
  const twice = saved.replace(block, block.replace(/ mmrsim-stated-guides="[^"]*"/, '') + block);
  expect(importOrk(twice).configs[0]!.statedGuides).toEqual([{ simulation: 1, lengthM: 2 }, { simulation: 2, lengthM: 1.5 }]);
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
