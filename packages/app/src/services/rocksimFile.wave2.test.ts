// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import type { ComponentNode } from '@online-openrocket/engine';
import guide from '../../user-guide.md?raw';
import { CHANGELOG } from '../changelog.js';
import { INITIAL_UNITS } from '../prefs/units.js';
import { finAnglesAmong } from '../tree/mountAngle.js';
import * as treeModel from '../tree/treeModel.js';
import { exportRkt, importRkt } from './rocksimFile.js';
import type { Preset } from './presets.js';
import { MAX_NESTING } from './xmlUtil.js';

const file = (parts: string, extra = '', stages = '<StageCount>1</StageCount>') =>
  `<RockSimDocument><DesignInformation><RocketDesign><Name>Audit</Name>${stages}`
  + `<Stage3Parts>${parts}</Stage3Parts>${extra}</RocketDesign></DesignInformation></RockSimDocument>`;
const host = (parts: string, fields = '') => `<BodyTube><Len>400</Len><OD>100</OD><ID>98</ID>${fields}<AttachedParts>${parts}</AttachedParts></BodyTube>`;
const tube = (name: string, angle: number, fields = '', od = 20) => `<BodyTube><Name>${name}</Name><Len>100</Len><OD>${od}</OD><ID>0</ID><IsInsideTube>1</IsInsideTube><RadialLoc>20</RadialLoc><RadialAngle>${angle}</RadialAngle>${fields}</BodyTube>`;
const motor = (serial: string, code = 'A8', delay = '<EjectionDelay>3</EjectionDelay>') => `<EngineSet><MountSerialNo>${serial}</MountSerialNo><EngineCode>${code}</EngineCode><EngineMfg>Estes</EngineMfg>${delay}</EngineSet>`;
const sim = (sets: string, extra = '') => `<SimulationResults><Stage3Engines>${sets}</Stage3Engines>${extra}</SimulationResults>`;
const event = (serial: string, type = 5) => `<SimulationEvent><PartSerialNo>${serial}</PartSerialNo><Type>${type}</Type><DeployAltitude>150</DeployAltitude></SimulationEvent>`;
const withEvents = (events: string) => `<SimulationEventList>${events}</SimulationEventList>`;
const flat = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap(node => [node, ...flat(node.children ?? [])]);
const partsOf = (r: ReturnType<typeof importRkt>, type: string) => flat(r.tree.components).filter(n => n.type === type);

it('S1b-4 keeps cluster candidates with different catalogue densities separate', () => {
  const presets: Preset[] = ['One', 'Two'].map((partNo, i) => ({ kind: 'BodyTube', manufacturer: 'Test', partNo,
    description: partNo, length: 0.1, outsideDiameter: 0.02, insideDiameter: 0,
    material: { name: 'Paper', density: 700 + 100 * i, type: 'BULK' } }));
  const linked = (partNo: string) => `<Material>Paper</Material><PartMfg>Test</PartMfg><PartNo>${partNo}</PartNo>`;
  const r = importRkt(file(host(tube('First', 0, linked('One')) + tube('Second', Math.PI, linked('Two')))), { presets });
  expect(partsOf(r, 'innertube').map(n => n.density)).toEqual([700, 800]);
});

it.each([
  { partNo: 'Alias', copies: 2, densities: [700] },
  { partNo: 'Two', copies: 1, densities: [700, 800] },
])('S1b-4 loads $copies loose motor copies when the second tube links to $partNo', ({ partNo, copies, densities }) => {
  const common = { kind: 'BodyTube', manufacturer: 'Test', length: 0.1, outsideDiameter: 0.02, insideDiameter: 0 };
  const presets: Preset[] = [
    { ...common, partNo: 'One', altPartNos: ['Alias'], description: 'One', material: { name: 'Paper', density: 700, type: 'BULK' } },
    { ...common, partNo: 'Two', description: 'Two', material: { name: 'Paper', density: 800, type: 'BULK' } },
  ];
  const linkedMount = (serial: number, pn: string) => `<SerialNo>${serial}</SerialNo><IsMotorMount>1</IsMotorMount><Material>Paper</Material><PartMfg>Test</PartMfg><PartNo>${pn}</PartNo>`;
  const r = importRkt(file(host(tube('First', 0, linkedMount(1, 'One')) + tube('Second', Math.PI, linkedMount(2, partNo))),
    `<Stage3Engines>${motor('1')}</Stage3Engines>`), { presets });
  expect(Object.keys(r.motors).reduce((count, id) => count + treeModel.mountMotorCount(r.tree, id), 0)).toBe(copies);
  expect(partsOf(r, 'innertube').map(n => n.density)).toEqual(densities);
});

it.each(['mount definition', 'removed pod', 'motor reference', 'recovery definition', 'recovery reference',
  'distinct records', 'repeated records', 'character count'] as const)('S1b-6 bounds routing serials for %s', kind => {
  const lengthy = 'x'.repeat(257);
  const mount = (serial: string) => `<SerialNo>${serial}</SerialNo><IsMotorMount>1</IsMotorMount>`;
  const inputs = {
    'mount definition': () => file(host('', mount(lengthy)), sim(motor('7'))),
    'removed pod': () => file(host(`<ExternalPod><Removed>1</Removed>${host('', mount(lengthy))}</ExternalPod>`, mount('7')), sim(motor('7'))),
    'motor reference': () => file(host('', mount('7')), sim(motor(lengthy))),
    'recovery definition': () => file(host(`<Parachute><SerialNo>${lengthy}</SerialNo></Parachute>`), withEvents(event('7'))),
    'recovery reference': () => file(host('<Parachute><SerialNo>7</SerialNo></Parachute>'), withEvents(event(lengthy))),
    'distinct records': () => file(host(''), withEvents(Array.from({ length: 8193 }, (_, i) => event(String(i + 1))).join(''))),
    'repeated records': () => file(host(''), withEvents(event('1').repeat(8193))),
    'character count': () => file(host(''), withEvents(event('x'.repeat(256)).repeat(4097))),
  };
  const input = inputs[kind]();
  expect(() => importRkt(input)).toThrow(/serial.*(limit|too long)/i);
});

it('S1b-6 still reads 8,192 short routing fields with a repeated serial', () => {
  const input = file(host(''), withEvents(event('1').repeat(8192)));
  expect(importRkt(input).notes.join(' ')).toContain('8192 active recovery events could not be matched to a recovery device (serial “1”)');
});

it('S1b-1 refuses an oversized parsed design before allocating components', () => {
  const parts = host('<ExternalPod><BodyTube/></ExternalPod>') + '<BodyTube/>'.repeat(1997);
  const ids = vi.spyOn(treeModel, 'freshId');
  try {
    expect(() => importRkt(file(parts).replace('Audit', 'One &amp; Two'))).toThrow(/2,001 parts/);
    expect(ids.mock.calls.length).toBe(0);
  } finally { ids.mockRestore(); }
});

it.each(['plain', 'escaped', 'pod'] as const)('S1b-1 counts synthesized base extensions before allocation (%s)', kind => {
  const nose = '<NoseCone><BaseExtensionLen>12</BaseExtensionLen></NoseCone>';
  const parts = kind === 'pod' ? host(`<ExternalPod><AttachedParts><SubAssembly><AttachedParts>${nose}</AttachedParts></SubAssembly></AttachedParts></ExternalPod>`)
    + '<BodyTube/>'.repeat(1996) : nose + '<BodyTube/>'.repeat(1998);
  const xml = kind === 'escaped' ? file(parts).replace('Audit', 'One &amp; Two') : file(parts);
  const ids = vi.spyOn(treeModel, 'freshId');
  try {
    expect(() => importRkt(xml)).toThrow(/2,001 parts/);
    expect(ids.mock.calls).toHaveLength(0);
  } finally { ids.mockRestore(); }
});

it('S1b-1 allows a cluster at the nesting limit to make room for an extension', () => {
  const wrapCount = MAX_NESTING - 2;
  const inners = '<BodyTube><AttachedParts>'.repeat(wrapCount) + tube('A', 0) + tube('B', Math.PI)
    + '</AttachedParts></BodyTube>'.repeat(wrapCount);
  const nose = '<NoseCone><BaseExtensionLen>12</BaseExtensionLen></NoseCone>';
  const input = file(nose + host(inners) + '<BodyTube/>'.repeat(1995 - wrapCount)).replace('Audit', 'One &amp; Two');
  const r = importRkt(input);
  expect(flat(r.tree.components)).toHaveLength(2000);
  expect(partsOf(r, 'innertube').some(n => n.cluster === 'double')).toBe(true);
});

it.each(['plain', 'escaped'] as const)('S1b-1 counts extensions before allocating with a singleton tube (%s)', kind => {
  const nose = '<NoseCone><BaseExtensionLen>12</BaseExtensionLen></NoseCone>';
  const xml = file(nose + host(tube('A', 0)) + '<BodyTube/>'.repeat(1996));
  const ids = vi.spyOn(treeModel, 'freshId');
  try {
    expect(() => importRkt(kind === 'escaped' ? xml.replace('Audit', 'One &amp; Two') : xml)).toThrow(/2,001 parts/);
    expect(ids.mock.calls).toHaveLength(0);
  } finally { ids.mockRestore(); }
});

it.each(['plain', 'escaped'] as const)('S1b-1 only defers the extension count for siblings (%s)', kind => {
  const nose = '<NoseCone><BaseExtensionLen>12</BaseExtensionLen></NoseCone>';
  const parts = nose + host(tube('A', 0)) + host(tube('B', Math.PI)) + '<BodyTube/>'.repeat(1994);
  const xml = file(parts);
  const ids = vi.spyOn(treeModel, 'freshId');
  try {
    expect(() => importRkt(kind === 'escaped' ? xml.replace('Audit', 'One &amp; Two') : xml)).toThrow(/2,001 parts/);
    expect(ids.mock.calls).toHaveLength(0);
  } finally { ids.mockRestore(); }
});

it.each(['plain', 'escaped'] as const)('S1b-1 allows a chain-listed tube to regroup with a host child (%s)', kind => {
  const nose = '<NoseCone><BaseExtensionLen>12</BaseExtensionLen></NoseCone>';
  const position = '<LocationMode>1</LocationMode><Xb>150</Xb>';
  const xml = file(nose + host(tube('A', 0, position)) + tube('B', Math.PI, position) + '<BodyTube/>'.repeat(1995));
  const r = importRkt(kind === 'escaped' ? xml.replace('Audit', 'One &amp; Two') : xml);
  expect(flat(r.tree.components)).toHaveLength(2000);
  expect(partsOf(r, 'innertube')[0]?.cluster).toBe('double');
});

it.each(['fractional stages', 'repeated stages', 'repeated inside flag', 'removed pod'])('S1b-1 accepts the in-budget design with %s', condition => {
  const excessFins = '<FinSet/>'.repeat(2001);
  const input = condition === 'removed pod' ? file(host(`<ExternalPod><Removed>1</Removed>${excessFins}</ExternalPod>`))
    : condition === 'repeated inside flag' ? file(host('<Ring/>'.repeat(1999), '<IsInsideTube>0</IsInsideTube><IsInsideTube>1</IsInsideTube>'))
      .replaceAll('<Ring/>', '<LaunchLug/>')
      : file(host(''), `<Stage2Parts>${excessFins}</Stage2Parts>`, condition === 'fractional stages'
        ? '<StageCount>2.5</StageCount>' : '<StageCount>2</StageCount><StageCount>1</StageCount>');
  expect(partsOf(importRkt(input), 'bodytube')).toHaveLength(1);
});

it.each(['stored', 'loose'])('S1b-2 skips an empty engine set when placing a stale serial (%s)', kind => {
  const mount = (serial: number) => `<SerialNo>${serial}</SerialNo><IsMotorMount>1</IsMotorMount>`;
  const sets = motor('1') + motor('2', '') + motor('99', 'B4');
  const r = importRkt(file(host(tube('A', 0, mount(1)) + tube('B', Math.PI, mount(2))),
    kind === 'stored' ? sim(sets) : `<Stage3Engines>${sets}</Stage3Engines>`));
  expect(r.configs[0]?.motorLoadoutRefusal).toBeUndefined();
  expect(partsOf(r, 'innertube').map(n => r.motors[n.id!]?.designation)).toEqual(['A8', 'B4']);
});

const sharedNonMountSerialParts = () => {
  const mount = (serial: number) => `<SerialNo>${serial}</SerialNo><IsMotorMount>1</IsMotorMount>`;
  return host(tube('First', 0, mount(1)) + tube('Second', Math.PI, mount(2))
    + tube('Unrelated A', 0, '<SerialNo>99</SerialNo>') + tube('Unrelated B', Math.PI, '<SerialNo>99</SerialNo>'));
};

it('S13a-13-3 places a motor whose serial is shared only by non-mount parts on the first unclaimed mount', () => {
  const imported = importRkt(file(sharedNonMountSerialParts(), sim(motor('1') + motor('99', 'B4'))));
  expect(partsOf(imported, 'innertube').filter(node => node['motorMount']).map(node => [
    node.name, imported.motors[node.id!]?.designation,
  ])).toEqual([['First', 'A8'], ['Second', 'B4']]);
});

it.each([
  ['in the same stage', '', sim(motor('1') + motor('2') + motor('99', 'B4')), 1, 'for mounts that no longer exist'],
  ['across stages', '<Stage2Parts><BodyTube><Len>100</Len><OD>100</OD><ID>98</ID></BodyTube></Stage2Parts>',
    sim(motor('2') + motor('99', 'B4'), `<Stage2Engines>${motor('1')}</Stage2Engines>`), 2, 'more than one motor to the same mount'],
])('S13a-13-3 refuses the loadout when all mounts are claimed %s', (_case, booster, engines, count, reason) => {
  const imported = importRkt(file(sharedNonMountSerialParts(), booster + engines, `<StageCount>${count}</StageCount>`));
  expect(imported.configs).toHaveLength(1);
  expect(imported.configs[0]?.motorLoadoutRefusal).toContain(reason);
  expect(imported.configs[0]?.motorLoadoutRefusal).toContain('No motors from this configuration were loaded.');
  expect(imported.configs[0]?.motors).toEqual({});
  expect(imported.motors).toEqual({});
});

// v0.217's published note stays as posted; v0.230's CORRECTIONS item carries the fix.
it('S13a-13-3 corrects the v0.217 RockSim fallback in the v0.230 release note', () => {
  const note = CHANGELOG.find(entry => entry.version === '0.230')?.items.find(line => line.startsWith('CORRECTIONS.'));
  expect(note).toContain('goes to the stage’s first mount');
  expect(note).toContain('It goes to the first unclaimed mount in that stage, or to the first mount if all are claimed.');
  expect(note).toContain('An assignment listed under another stage can also claim a mount.');
  expect(note).toContain('loads none of the configuration’s motors if it refuses the loadout');
});

it('S13a-13-3 documents the RockSim refusal in the guide', () => {
  const entry = guide.split('\n').find(line => line.startsWith('RockSim motor assignments using a serial'));
  expect(entry).toContain('the first unclaimed mount in that stage');
  expect(entry).toContain('If there is no unclaimed mount for that motor, the app refuses the configuration and loads none of its motors.');
  expect(entry).toContain('An assignment listed under another stage can also claim a mount.');
});

it('S1b-2 keeps two loaded copies in a three-tube loose motor group', () => {
  const tubes = [0, 1, 2].map(i => tube(`Tube ${i + 1}`, i * 2 * Math.PI / 3,
    `<SerialNo>${i + 1}</SerialNo><IsMotorMount>1</IsMotorMount>`)).join('');
  const sets = motor('1') + motor('2', '') + motor('99');
  const r = importRkt(file(host(tubes), `<Stage3Engines>${sets}</Stage3Engines>`));
  expect(r.configs[0]?.motorLoadoutRefusal).toBeUndefined();
  expect(partsOf(r, 'innertube').map(n => r.motors[n.id!]?.designation)).toEqual(['A8', 'A8', undefined]);
  expect(Object.keys(r.motors).reduce((count, id) => count + treeModel.mountMotorCount(r.tree, id), 0)).toBe(2);
});

it('S1b-2 preserves partial loose occupancy on mounts inside a cluster candidate', () => {
  const tubes = [0, 1, 2].map(i => tube(`Tube ${i + 1}`, i * 2 * Math.PI / 3,
    `<AttachedParts><BodyTube><OD>12</OD><SerialNo>${i + 1}</SerialNo><IsMotorMount>1</IsMotorMount></BodyTube></AttachedParts>`)).join('');
  const r = importRkt(file(host(tubes), `<Stage3Engines>${motor('1')}${motor('2')}</Stage3Engines>`));
  expect(r.configs[0]?.motorLoadoutRefusal).toBeUndefined();
  expect(Object.keys(r.motors).reduce((count, id) => count + treeModel.mountMotorCount(r.tree, id), 0)).toBe(2);
});

it('S1b-2 refuses loose cluster motors with explicit-zero and omitted ignition fields', () => {
  const tubes = [0, 1, 2].map(i => tube(`Tube ${i + 1}`, i * 2 * Math.PI / 3,
    `<SerialNo>${i + 1}</SerialNo><IsMotorMount>1</IsMotorMount>`)).join('');
  const sets = motor('1', 'A8', '<EjectionDelay>3</EjectionDelay><IgnitionDelay>0</IgnitionDelay>') + motor('2');
  const r = importRkt(file(host(tubes), `<Stage3Engines>${sets}</Stage3Engines>`));
  expect(r.configs[0]?.motorLoadoutRefusal).toMatch(/no motors.*loaded/i);
  expect(Object.keys(r.motors)).toHaveLength(0);
});

it('S1b-2 compares the retained ignition when a later duplicate is unreadable', () => {
  const mount = (serial: number) => `<SerialNo>${serial}</SerialNo><IsMotorMount>1</IsMotorMount>`;
  const set = (serial: string, ignition: number) => motor(serial, 'A8',
    `<EjectionDelay>3</EjectionDelay><IgnitionDelay>${ignition}</IgnitionDelay><IgnitionDelay>bad</IgnitionDelay>`);
  const r = importRkt(file(host(tube('A', 0, mount(1)) + tube('B', Math.PI, mount(2))), sim(set('1', 3) + set('2', 5))));
  expect(partsOf(r, 'innertube').map(n => r.motors[n.id!]?.ignitionDelay)).toEqual([3, 5]);
});

it('S1b-2 preserves the legacy loose motor set for a whole cluster', () => {
  const mount = (serial: number) => `<SerialNo>${serial}</SerialNo><IsMotorMount>1</IsMotorMount>`;
  const r = importRkt(file(host(tube('A', 0, mount(1)) + tube('B', Math.PI, mount(2))),
    `<Stage3Engines>${motor('99')}</Stage3Engines>`));
  const mounts = partsOf(r, 'innertube');
  expect(mounts).toHaveLength(1);
  expect(mounts[0]?.cluster).toBe('double');
  expect(r.motors[mounts[0]!.id!]?.designation).toBe('A8');
});

const fin = (name: string, angle = 0, mode = 0, x = 50, fields = '') => `<FinSet><Name>${name}</Name><FinCount>4</FinCount><RootChord>40</RootChord><TipChord>20</TipChord><SemiSpan>50</SemiSpan><RadialAngle>${angle}</RadialAngle><LocationMode>${mode}</LocationMode><Xb>${x}</Xb>${fields}</FinSet>`;

it('S1b-3 preserves angles from the v0.227 writer and on resave', () => {
  // Unmodified exportRkt output from git show e9a75b6b:packages/app/src/services/rocksimFile.ts.
  const legacy = `<RockSimDocument>
<FileVersion>4</FileVersion>
<DesignInformation>
<RocketDesign>
<Name>Legacy clocking</Name>
<StageCount>1</StageCount>
<Stage3Parts>
<BodyTube>
<KnownMass>0</KnownMass>
<Density>680</Density>
<DensityType>0</DensityType>
<Material>Cardboard</Material>
<Name>Body tube</Name>
<KnownCG>0</KnownCG>
<UseKnownCG>0</UseKnownCG>
<FinishCode>2</FinishCode>
<SerialNo>1</SerialNo>
<LocationMode>0</LocationMode>
<Xb>0</Xb>
<OD>100</OD>
<ID>98</ID>
<Len>400</Len>
<IsMotorMount>0</IsMotorMount>
<IsInsideTube>0</IsInsideTube>
<AttachedParts>
<FinSet>
<KnownMass>0</KnownMass>
<Density>680</Density>
<DensityType>0</DensityType>
<Material>Cardboard</Material>
<Name>First</Name>
<KnownCG>0</KnownCG>
<UseKnownCG>0</UseKnownCG>
<FinishCode>2</FinishCode>
<SerialNo>2</SerialNo>
<LocationMode>0</LocationMode>
<Xb>50</Xb>
<FinCount>4</FinCount>
<ShapeCode>0</ShapeCode>
<Thickness>3</Thickness>
<TipShapeCode>0</TipShapeCode>
<RootChord>40</RootChord>
<TipChord>20</TipChord>
<SweepDistance>20</SweepDistance>
<SemiSpan>50</SemiSpan>
</FinSet>
<FinSet>
<KnownMass>0</KnownMass>
<Density>680</Density>
<DensityType>0</DensityType>
<Material>Cardboard</Material>
<Name>Second</Name>
<KnownCG>0</KnownCG>
<UseKnownCG>0</UseKnownCG>
<FinishCode>2</FinishCode>
<SerialNo>3</SerialNo>
<LocationMode>0</LocationMode>
<Xb>50</Xb>
<FinCount>4</FinCount>
<ShapeCode>0</ShapeCode>
<Thickness>3</Thickness>
<TipShapeCode>0</TipShapeCode>
<RootChord>40</RootChord>
<TipChord>20</TipChord>
<SweepDistance>20</SweepDistance>
<SemiSpan>50</SemiSpan>
<RadialAngle>1.5707963267948966</RadialAngle>
</FinSet>
</AttachedParts>
</BodyTube>
</Stage3Parts>
<Stage2Parts>
</Stage2Parts>
<Stage1Parts>
</Stage1Parts>
<SimulationEventList>
</SimulationEventList>
</RocketDesign>
</DesignInformation>
</RockSimDocument>`;
  const r = importRkt(legacy);
  expect(partsOf(r, 'trapezoidfinset')[1]?.rotation).toBeCloseTo(Math.PI / 2, 10);
  const saved = exportRkt({ name: r.name, tree: r.tree });
  expect(saved).toContain('<!-- MMRocket Sim: keep fin rotations -->');
  for (const opened of [r, importRkt(saved)]) {
    const [first, second] = partsOf(opened, 'trapezoidfinset');
    expect(first?.rotation ?? 0).toBe(0);
    expect(second?.rotation).toBeCloseTo(Math.PI / 2, 10);
    expect(opened.notes.join(' ')).toMatch(/First.*overlaps it.*both sets count in flight/);
  }
});

it.each([[3, Math.PI / 3], [4, Math.PI / 6]] as const)('S1b-3 warns for a shared blade direction on %s and 6 fins', (count, offset) => {
  const first = fin('First').replace('<FinCount>4</FinCount>', `<FinCount>${count}</FinCount>`);
  const second = fin('Second', offset).replace('<FinCount>4</FinCount>', '<FinCount>6</FinCount>');
  const r = importRkt(file(host(first + second)));
  expect(partsOf(r, 'trapezoidfinset')[1]?.rotation).toBeCloseTo(offset, 10);
  expect(r.notes.join(' ')).toMatch(/Second.*at least one fin at the same angle as .*First.*both sets count in flight/);
});

it('S1b-3 gives the same-start repair priority over a shared blade at a different start', () => {
  const three = fin('Three').replace('<FinCount>4</FinCount>', '<FinCount>3</FinCount>');
  const six = fin('Six').replace('<FinCount>4</FinCount>', '<FinCount>6</FinCount>');
  const r = importRkt(file(host(fin('Offset', Math.PI / 6) + three + six)));
  expect(r.notes.join(' ')).toMatch(/Six.*same angle as .*Three.*to interleave/);
  const sameStart = importRkt(file(host(three + six)));
  expect(partsOf(sameStart, 'trapezoidfinset')[1]?.rotation).toBeCloseTo(Math.PI / 6, 10);
});

it.each(['LaunchLug', 'ExternalPod', 'BodyTube'] as const)('W2-c guards RockSim RadialAngle on %s', tag => {
  const part = (angle: number) => `<${tag}><Name>Clocked part</Name><OD>12</OD><ID>10</ID><Len>50</Len>
    <IsInsideTube>1</IsInsideTube><RadialLoc>5</RadialLoc><RadialAngle>${angle}</RadialAngle></${tag}>`;
  const type = { LaunchLug: 'launchlug', ExternalPod: 'podset', BodyTube: 'innertube' }[tag];
  const opened = importRkt(file(host(part(1e308))));
  expect(opened.notes.join(' ')).toContain('RadialAngle');
  const node = partsOf(opened, type)[0]!;
  expect(node.angleOffset ?? node.radialDirection ?? 0).toBe(0);
  const valid = partsOf(importRkt(file(host(part(0.4)))), type)[0]!;
  expect(valid.angleOffset ?? valid.radialDirection).toBeCloseTo(0.4, 10);
});

it('S1b-3 identifies the span fallback when fin outlines cannot be compared', () => {
  const parts = `<NoseCone><Len>100</Len><BaseDia>100</BaseDia><AttachedParts>${fin('First') + fin('Second')}</AttachedParts></NoseCone>`;
  const r = importRkt(file(parts).replace('<RocketDesign>', '<RocketDesign><!-- MMRocket Sim: keep fin rotations -->'));
  expect(r.notes.join(' ')).toContain('the fin outlines could not be compared');
  expect(r.notes.join(' ')).not.toContain('overlaps it in the fin-clearance check');
});

it.each([[false, 0, 70], [true, 0, 70], [false, 0.02, 70], [false, 0.1, 90]] as const)(
  'S4b-b1 RockSim interleaves only for wall contact (%s, %s radians cant, %s mm root)', (crosses, cant, rootEnd) => {
    const tube = '<TubeFinSet><Name>Tube</Name><TubeCount>1</TubeCount><OD>40</OD><ID>38</ID><Len>40</Len>'
      + '<LocationMode>0</LocationMode><Xb>120</Xb></TubeFinSet>';
    const plate = '<CustomFinSet><Name>Plate</Name><FinCount>1</FinCount><Thickness>3</Thickness>'
      + `<CantAngle>${cant}</CantAngle>`
      + `<PointList>0,0|100,20|${crosses ? '200,68|' : ''}200,20|${rootEnd},0</PointList>`
      + '<LocationMode>0</LocationMode><Xb>0</Xb></CustomFinSet>';
    const xml = file(host(tube + plate));
    const opened = importRkt(xml);
    expect(partsOf(opened, 'freeformfinset')[0]?.rotation ?? 0).toBeCloseTo(crosses ? Math.PI : 0, 10);
    expect(opened.notes.join(' ').includes('to interleave')).toBe(crosses);
    const marked = importRkt(xml.replace('<RockSimDocument>', '<RockSimDocument><!-- MMRocket Sim: keep fin rotations -->'));
    expect(partsOf(marked, 'freeformfinset')[0]?.rotation ?? 0).toBe(0);
    expect(marked.notes.join(' ').includes('overlaps it in the fin-clearance check')).toBe(crosses);
  });

it('N10 identifies axial span as the basis for rotating an unmarked fin set', () => {
  const first = fin('First').replaceAll('FinSet', 'CustomFinSet');
  const r = importRkt(file(host(first + fin('Second'))));
  expect(partsOf(r, 'trapezoidfinset')[0]?.rotation).toBeCloseTo(Math.PI / 4);
  expect(r.notes.join(' ')).toMatch(/Second.*rotated.*based on overlapping axial spans alone/);
});

it('Dec21:S1b-g4 ignores the fin marker inside the unopened design', () => {
  const xml = file(host(fin('First') + fin('Second')))
    .replace('</DesignInformation>', '<RocketDesign><!-- MMRocket Sim: keep fin rotations --></RocketDesign></DesignInformation>');
  expect(importRkt(xml).notes.join(' ')).toContain('to interleave');
});

it('W1-m ignores the pod marker inside the unopened design', () => {
  const pods = file(host(`<ExternalPod><RadialAngle>1</RadialAngle>${host(fin('Pod fin'))}</ExternalPod>`));
  const marker = '<!-- MMRocket Sim: absolute pod angles -->';
  const scoped = pods.replace('</DesignInformation>', `<RocketDesign>${marker}</RocketDesign></DesignInformation>`);
  const marked = pods.replace('<RocketDesign>', `<RocketDesign>${marker}`);
  expect(importRkt(scoped, { rktPodAngleFrame: 'local' }).notes.join(' ')).toContain('kept angles relative to the pod');
  expect(importRkt(marked, { rktPodAngleFrame: 'local' }).notes.join(' ')).not.toContain('kept angles relative to the pod');
});

it.each([true, false])('N10 reports mixed fin overlap checks with the span match first: %s', spanFirst => {
  const span = fin('Span', spanFirst ? 0 : Math.PI / 8).replaceAll('FinSet', 'CustomFinSet');
  const outline = fin('Outline', spanFirst ? Math.PI / 8 : 0);
  const r = importRkt(file(host((spanFirst ? span + outline : outline + span) + fin('Last'))));
  expect(partsOf(r, 'trapezoidfinset').find(n => n.name === 'Last')?.rotation).toBeCloseTo(5 * Math.PI / 16);
  expect(r.notes.join(' ')).toMatch(/Last.*rotated.*using fin outline overlap for some sets and axial span overlap for others/);
});

it.each([
  [fin('Clocked', Math.PI / 4, 0, 50, '<RadialAngle>1e308</RadialAngle>'), 'trapezoidfinset'],
  ['<TubeFinSet><Name>Clocked</Name><TubeCount>4</TubeCount><RadialAngle>0.7853981633974483</RadialAngle><RadialAngle>1e308</RadialAngle></TubeFinSet>', 'tubefinset'],
] as const)('N1 keeps the RockSim clock setter from collapsing fin instances (%#)', (xml, type) => {
  const r = importRkt(file(host(xml)));
  const fins = partsOf(r, type);
  expect.soft(fins[0]?.rotation).toBeCloseTo(Math.PI / 4);
  expect.soft(new Set(finAnglesAmong(fins)).size).toBe(4);
  expect(r.noteTiers).toContainEqual(expect.objectContaining({
    tier: 'caution', text: expect.stringContaining('<RadialAngle> “1e308”'),
  }));
});

it('S1b-b1 compares mixed fin placements at their physical station', () => {
  const r = importRkt(file('<NoseCone><Len>300</Len><BaseDia>100</BaseDia></NoseCone>'
    + host(fin('Absolute', 0, 1, 350) + fin('Relative'))));
  expect(partsOf(r, 'trapezoidfinset')[1]?.rotation).toBeCloseTo(Math.PI / 4, 10);
  expect(r.notes.join(' ')).toContain('to interleave');
});

it('S1b-b1 confirms outline overlap after localizing a marked absolute fin', () => {
  const r = importRkt(file('<NoseCone><Len>300</Len><BaseDia>100</BaseDia></NoseCone>'
    + host(fin('Absolute', 0, 1, 350) + fin('Relative')))
    .replace('<RocketDesign>', '<RocketDesign><!-- MMRocket Sim: keep fin rotations -->'));
  expect(r.notes.join(' ')).toContain('overlaps it in the fin-clearance check');
});

it('S1b-b1 ignores a freeform fin buried at its actual station on a flare', () => {
  const freeform = (name: string, points: string, mode: number, station: number) =>
    `<CustomFinSet><Name>${name}</Name><FinCount>4</FinCount><PointList>${points}</PointList><Thickness>3</Thickness>`
    + `<LocationMode>${mode}</LocationMode><Xb>${station}</Xb></CustomFinSet>`;
  const r = importRkt(file('<NoseCone><Len>300</Len><BaseDia>40</BaseDia></NoseCone>'
    + '<Transition><Len>200</Len><FrontDia>40</FrontDia><RearDia>100</RearDia><ShapeCode>0</ShapeCode><AttachedParts>'
    + freeform('Buried', '100,0|95,5|75,5|0,0', 1, 350)
    + freeform('Exposed', '100,0|95,50|75,50|0,0', 0, 50) + '</AttachedParts></Transition>'));
  expect(partsOf(r, 'freeformfinset')).toHaveLength(2);
  expect(partsOf(r, 'freeformfinset')[1]?.rotation ?? 0).toBe(0);
  expect(r.notes.join(' ')).not.toContain('to interleave');
});

it('S1b-7 identifies the plugged result of a fractional negative delay', () => {
  const r = importRkt(file(host('', '<SerialNo>7</SerialNo><IsMotorMount>1</IsMotorMount>'),
    sim(motor('7', 'A8', '<EjectionDelay>-0.8</EjectionDelay>'))));
  expect(Object.values(r.motors)[0]?.delay).toBe(Infinity);
  expect(r.notes.join(' ')).toMatch(/plugged.*−0\.8/);
});

it('S1b-7 reports a folded simulation’s distinct plugged field on its receipt', () => {
  const plugged = (value: string) => sim(motor('7', 'A8', `<EjectionDelay>${value}</EjectionDelay>`));
  const r = importRkt(file(host('', '<SerialNo>7</SerialNo><IsMotorMount>1</IsMotorMount>'),
    plugged('-2') + plugged('-0.8') + plugged('-2')));
  expect(r.configs).toHaveLength(1);
  expect(Object.values(r.motors)[0]?.delay).toBe(Infinity);
  const receipt = r.configNotes?.[r.configs[0]!.id] ?? [];
  expect(receipt).toEqual(expect.arrayContaining([expect.stringMatching(/Simulation 2.*A8.*EjectionDelay −0\.8.*plugged/)]));
  expect(receipt.some(line => /Simulation 3.*EjectionDelay/.test(line))).toBe(false);
});

it('S1b-8 discloses a dropped shock cord CG while keeping its mass override', () => {
  const r = importRkt(file(host('<MassObject><Name>Cord</Name><TypeCode>1</TypeCode><UseKnownCG>1</UseKnownCG><KnownCG>20</KnownCG><KnownMass>25</KnownMass></MassObject>')));
  expect(partsOf(r, 'shockcord')[0]?.overrideMass).toBeCloseTo(0.025, 10);
  expect(partsOf(r, 'shockcord')[0]?.overrideCGX).toBeUndefined();
  expect(r.notes.join(' ')).toMatch(/Cord.*CG override.*packed length/);
});

it.each([true, false])('S1b-9 refuses an ignition timer that overflows (dry run %s)', dryRun => {
  const tree = { components: ['upper', 'lower'].map(id => ({ type: 'stage', children: [{ type: 'bodytube', id, motorMount: true }] } as ComponentNode)) };
  const lower = { designation: 'A8', manufacturer: 'Estes', diameter: 0.018, length: 0.07, delay: 1 };
  const upper = { ...lower, ignitionEvent: 'burnout' as const, ignitionDelay: 1e303 };
  expect(() => exportRkt({ name: 'Staged', tree, motors: { upper, lower }, dryRun })).toThrow(/ignition delay/i);
});

it.each(['Parachute', 'Streamer'])('S1b-b5 discloses default fabric for a bulk-typed %s with no usable thickness', tag => {
  for (const thickness of ['', '<Thickness>0</Thickness>']) {
    const r = importRkt(file(host(`<${tag}><Name>Fabric</Name><Density>1200</Density><DensityType>0</DensityType>${thickness}</${tag}>`)));
    expect(r.notes.join(' ')).toMatch(/Fabric.*thickness.*default.*mass.*descent/i);
    const [device] = partsOf(r, tag.toLowerCase());
    expect(device).toBeDefined();
    expect(device!.surfaceDensity).toBeUndefined();
  }
});

it.each([0, 20])('S1b-b6 names only the applicable Airfoil override fields (CalcCG %s)', cg => {
  const r = importRkt(file(host(fin('Airfoil', 0, 0, 50, `<TipShapeCode>2</TipShapeCode><CalcMass>50</CalcMass><CalcCG>${cg}</CalcCG>`))));
  const receipt = r.notes.find(note => /airfoil fin set took the mass/i.test(note))!;
  expect(receipt).toContain('Mass (all fins combined)');
  expect(receipt).toContain('Overrides (blank = calculated)');
  if (cg) expect(receipt).toContain('CG from component top');
  else {
    expect(partsOf(r, 'trapezoidfinset')[0]?.overrideCGX).toBeUndefined();
    expect(receipt).toMatch(/balance point.*calculated/i);
    expect(receipt).not.toContain('CG from component top');
  }
});

it('S1b-b7 identifies the representative and differing folded site elevations', () => {
  const site = (alt: number) => `<LaunchLatitude>40</LaunchLatitude><LaunchLongitude>-100</LaunchLongitude><LaunchAltitude>${alt}</LaunchAltitude>`;
  const r = importRkt(file(host('', '<SerialNo>7</SerialNo><IsMotorMount>1</IsMotorMount>'),
    sim(motor('7'), site(100)) + sim(motor('7'), site(200))), { units: { ...INITIAL_UNITS, altitude: 'm' } });
  expect(r.configs).toHaveLength(1);
  expect(r.launch?.launchAltitudeM).toBe(100);
  expect(r.notes.join(' ')).toMatch(/Simulation 2.*200 m.*Simulation 1.*100 m/);
});

it('S1b-b7 distinguishes nearby latitudes in a folded-site caution', () => {
  const site = (lat: number) => `<LaunchLatitude>${lat}</LaunchLatitude><LaunchLongitude>-100</LaunchLongitude><LaunchAltitude>100</LaunchAltitude>`;
  const r = importRkt(file(host('', '<SerialNo>7</SerialNo><IsMotorMount>1</IsMotorMount>'),
    sim(motor('7'), site(40.0000001)) + sim(motor('7'), site(40.0000002))));
  expect(r.configs).toHaveLength(1);
  expect(r.launch?.latitudeDeg).toBe(40.0000001);
  expect(r.notes.join(' ')).toMatch(/Simulation 2.*latitude 40\.0000002°.*Simulation 1.*latitude 40\.0000001°/);
});

it('Dec21:S5a-24 distinguishes nearby longitudes in a folded-site caution', () => {
  const site = (lon: number) => `<LaunchLatitude>40</LaunchLatitude><LaunchLongitude>${lon}</LaunchLongitude><LaunchAltitude>100</LaunchAltitude>`;
  const r = importRkt(file(host('', '<SerialNo>7</SerialNo><IsMotorMount>1</IsMotorMount>'),
    sim(motor('7'), site(-100.0000001)) + sim(motor('7'), site(-100.0000002))));
  expect(r.configs).toHaveLength(1);
  expect(r.launch?.longitudeDeg).toBe(-100.0000001);
  expect(r.notes.join(' ')).toMatch(/Simulation 2.*longitude -100\.0000002°.*Simulation 1.*longitude -100\.0000001°/);
});

it('S1b-b7 treats signed zero altitudes as equal when simulations fold', () => {
  const site = (alt: string) => `<LaunchLatitude>40</LaunchLatitude><LaunchLongitude>-100</LaunchLongitude><LaunchAltitude>${alt}</LaunchAltitude>`;
  const r = importRkt(file(host('', '<SerialNo>7</SerialNo><IsMotorMount>1</IsMotorMount>'),
    sim(motor('7'), site('0')) + sim(motor('7'), site('-0'))));
  expect(r.configs).toHaveLength(1);
  expect(r.launch?.launchAltitudeM).toBe(0);
  expect(r.noteTiers?.some(note => note.kind === 'I24.folded-site')).toBe(false);
});

it.each([
  [100, 100.00000000000001, 'higher'],
  [100.00000000000001, 100, 'lower'],
] as const)('N12 describes folded altitude %s versus %s relative to the retained value', (kept, incoming, direction) => {
  const site = (alt: number) => `<LaunchLatitude>40</LaunchLatitude><LaunchLongitude>-100</LaunchLongitude><LaunchAltitude>${alt}</LaunchAltitude>`;
  const r = importRkt(file(host('', '<SerialNo>7</SerialNo><IsMotorMount>1</IsMotorMount>'),
    sim(motor('7'), site(kept)) + sim(motor('7'), site(incoming))), { units: { ...INITIAL_UNITS, altitude: 'm' } });
  expect(r.configs).toHaveLength(1);
  expect(r.launch?.launchAltitudeM).toBe(kept);
  // Dec21:S5a-23: the folded site needs the Caution tier.
  expect(r.noteTiers).toContainEqual(expect.objectContaining({ kind: 'I24.folded-site', tier: 'caution',
    text: `Simulation 2 stated a slightly ${direction} site altitude. The shared configuration kept Simulation 1’s site altitude 100 m (328.1 ft). Check the launch site before flying.`,
  }));
});

it('Dec21:S5a-23 keeps an unreadable folded site field at Caution', () => {
  const site = (lon: string) => `<LaunchLatitude>40</LaunchLatitude><LaunchLongitude>${lon}</LaunchLongitude><LaunchAltitude>100</LaunchAltitude>`;
  const r = importRkt(file(host('', '<SerialNo>7</SerialNo><IsMotorMount>1</IsMotorMount>'),
    sim(motor('7'), site('-100')) + sim(motor('7'), site('unknown'))));
  expect(r.configs).toHaveLength(1);
  expect(r.noteTiers).toContainEqual(expect.objectContaining({ kind: 'I24.folded-site', tier: 'caution',
    text: expect.stringContaining('Simulation 2 has an unreadable longitude'),
  }));
});

it.each([[15000, 10000], [-50, 0]])('N12 compares the folded site with %s m clamped to %s m', (stated, retained) => {
  const site = (alt: number) => `<LaunchLatitude>40</LaunchLatitude><LaunchLongitude>-100</LaunchLongitude><LaunchAltitude>${alt}</LaunchAltitude>`;
  const r = importRkt(file(host('', '<SerialNo>7</SerialNo><IsMotorMount>1</IsMotorMount>'),
    sim(motor('7'), site(stated)) + sim(motor('7'), site(retained))), { units: { ...INITIAL_UNITS, altitude: 'm' } });
  expect(r.configs).toHaveLength(1);
  expect(r.launch?.launchAltitudeM).toBe(retained);
  expect(r.noteTiers).toContainEqual(expect.objectContaining({ kind: 'I25.clamped', tier: 'caution' }));
  expect(r.noteTiers).not.toContainEqual(expect.objectContaining({ kind: 'I24.folded-site' }));
  expect(r.notes).not.toContainEqual(expect.stringContaining('The shared configuration kept'));
});

it.each([[15000, 10000], [-50, 0]])('W2-q does not report two sites stating %s m as different', (stated, retained) => {
  const site = `<LaunchLatitude>40</LaunchLatitude><LaunchLongitude>-100</LaunchLongitude><LaunchAltitude>${stated}</LaunchAltitude>`;
  const r = importRkt(file(host('', '<SerialNo>7</SerialNo><IsMotorMount>1</IsMotorMount>'),
    sim(motor('7'), site) + sim(motor('7'), site)));
  expect(r.configs).toHaveLength(1);
  expect(r.launch?.launchAltitudeM).toBe(retained);
  expect(r.noteTiers).toContainEqual(expect.objectContaining({ kind: 'I25.clamped', tier: 'caution' }));
  expect(r.noteTiers).not.toContainEqual(expect.objectContaining({ kind: 'I24.folded-site' }));
});

it('S1b-b8 keeps an app-written filled tube solid after resizing', () => {
  const tree = { components: [{ type: 'stage', children: [{ type: 'bodytube', filled: true, outerRadius: 0.012 }] } as ComponentNode] };
  const [body] = partsOf(importRkt(exportRkt({ name: 'Solid', tree })), 'bodytube');
  expect(body?.filled).toBe(true);
  body!.outerRadius = 0.015;
  expect(exportRkt({ name: 'Resized', tree: { components: [body!] } })).toContain('<ID>0</ID>');
});

it('S1b-b8 keeps a filled base extension separate when folding would drop the flag', () => {
  const tree = { components: [{ type: 'stage', children: [
    { type: 'nosecone', id: 'nose', aftRadius: 0.012, filled: true },
    { type: 'bodytube', length: 0.04, outerRadius: 0.012, thickness: 0.012, filled: true, rktBaseExtension: true },
  ] } as ComponentNode] };
  expect(partsOf(importRkt(exportRkt({ name: 'Extension', tree })), 'bodytube')[0]?.filled).toBe(true);
});

it('S1b-b8 restores the stated wall when a reopened solid body tube is made hollow', () => {
  const body: ComponentNode = { type: 'bodytube', filled: true, outerRadius: 0.012, thickness: 0.001 };
  const xml = exportRkt({ name: 'Solid', tree: { components: [body] } });
  expect(xml).toContain('<ID>0</ID>');
  const [reopened] = partsOf(importRkt(xml), 'bodytube');
  expect(reopened?.filled).toBe(true);
  expect(reopened?.thickness).toBeCloseTo(0.001, 10);
  reopened!.filled = false;
  expect(exportRkt({ name: 'Hollow', tree: { components: [reopened!] } })).toContain('<ID>22</ID>');
});

it('S1b-g1 writes a zero bore for each tube whose wall exceeds its radius', () => {
  const tree = { components: [{ type: 'stage', children: [{ type: 'bodytube', outerRadius: 0.012, thickness: 0.015, children: [
    { type: 'innertube', outerRadius: 0.006, thickness: 0.007 }, { type: 'launchlug', outerRadius: 0.002, thickness: 0.003 },
  ] }] } as ComponentNode] };
  const xml = exportRkt({ name: 'Thick', tree });
  expect(xml.match(/<ID>0<\/ID>/g)).toHaveLength(3);
  const r = importRkt(xml);
  for (const type of ['bodytube', 'innertube', 'launchlug']) {
    const [part] = partsOf(r, type);
    expect(part?.thickness).toBeCloseTo(part!.outerRadius as number, 10);
  }
});

it.each(['unresolved transition', 'id-less ring'])('S1b-g1 writes zero ring diameters with fallback sizing (%s)', kind => {
  const children = kind === 'unresolved transition' ? [
    { type: 'transition', foreRadius: 0.012 },
    { type: 'transition', aftRadius: 0.012, thickness: 0.015, children: [{ type: 'centeringring', id: 'ring' }] },
  ] : [{ type: 'bodytube', outerRadius: 0.012, thickness: 0.015, children: [{ type: 'centeringring' }] }];
  const tree = { components: [{ type: 'stage', children } as ComponentNode] };
  const xml = exportRkt({ name: 'Thick', tree });
  const ring = xml.match(/<Ring>[\s\S]*?<\/Ring>/)?.[0];
  expect(ring).toContain('<OD>0</OD>');
  expect(ring).toContain('<ID>0</ID>');
});

it.each([0, 1])('S1b-g2 keeps a valid ring ID before an unreadable duplicate (usage %s)', usage => {
  const r = importRkt(file(host(`<Ring><UsageCode>${usage}</UsageCode><OD>100</OD><ID>30</ID><ID>bad</ID></Ring>`)));
  expect(partsOf(r, 'centeringring')[0]?.innerRadius).toBeCloseTo(0.015, 10);
  expect(r.notes.join(' ')).toMatch(/ID.*bad.*keeps a readable value/i);
});

it.each([0, -20])('S1b-g3 keeps displaced tubes separate when OD is %s', od => {
  const r = importRkt(file(host(tube('A', 0, '', od) + tube('B', Math.PI, '', od))));
  const parts = partsOf(r, 'innertube');
  expect(parts).toHaveLength(2);
  expect(parts.map(n => n.radialPosition)).toEqual([0.02, 0.02]);
  expect(r.notes.join(' ')).not.toContain('clusterScale');
});

it.each([1e-145, 1e-310])('S1b-g3 refuses an out-of-range cluster scale for OD %s mm', od => {
  const r = importRkt(file(host(tube('A', 0, '', od) + tube('B', Math.PI, '', od))));
  const parts = partsOf(r, 'innertube');
  expect(parts).toHaveLength(2);
  expect(parts.map(n => n.radialPosition)).toEqual([0.02, 0.02]);
  expect(r.notes.join(' ')).not.toContain('clusterScale');
});

it.each([[0.08, 0], [0, 0.08]])('S1b-g3 refuses a cluster fit for mixed ODs (%s, %s)', (first, second) => {
  const r = importRkt(file(host(tube('A', 0, '', first) + tube('B', Math.PI, '', second))));
  const parts = partsOf(r, 'innertube');
  expect(parts).toHaveLength(2);
  expect(parts.map(n => n.radialPosition)).toEqual([0.02, 0.02]);
});

it.each(['podset', 'parallelstage'])('S1b-g5 wraps a nested %s when the outer frame shifts for a lug', type => {
  const angle = -2 * Math.PI / 3;
  const tree = { components: [{ type: 'stage', children: [{ type: 'bodytube', children: [
    { type: 'podset', name: 'Outer', angleOffset: angle, children: [{ type: 'bodytube', children: [
      { type: 'launchlug', angleOffset: angle }, { type, name: 'Inner', angleOffset: Math.PI / 2, children: [{ type: 'bodytube' }] },
    ] }] },
  ] }] } as ComponentNode] };
  const xml = exportRkt({ name: 'Nested', tree });
  expect(Number(xml.match(/<RadialAngle>([^<]+)<\/RadialAngle>/)?.[1])).toBeCloseTo(4 * Math.PI / 3, 10);
  const r = importRkt(xml);
  expect(partsOf(r, type).find(n => n.name === 'Inner')?.angleOffset).toBeCloseTo(Math.PI / 2, 10);
  expect(partsOf(r, 'podset').find(n => n.name === 'Outer')?.angleOffset).toBeCloseTo(angle, 10);
});

it('S1b-g7 retains a valid stated delay followed by an unreadable duplicate', () => {
  const r = importRkt(file(host('', '<SerialNo>7</SerialNo><IsMotorMount>1</IsMotorMount>'),
    sim(motor('7', 'A8', '<EjectionDelay>5</EjectionDelay><EjectionDelay>bad</EjectionDelay>'))));
  expect(Object.values(r.motors)[0]).toMatchObject({ delay: 5, statedDelay: 5 });
  expect(r.notes.join(' ')).toMatch(/EjectionDelay.*bad.*keeps a readable value/i);
});

it.each([false, true])('S1b-g7 keeps compatible explicit delay evidence when folding (explicit first: %s)', first => {
  const implicit = sim(motor('7', 'A8', ''));
  const explicit = sim(motor('7', 'A8', '<EjectionDelay>0</EjectionDelay><EjectionDelay>bad</EjectionDelay>'));
  const r = importRkt(file(host('', '<SerialNo>7</SerialNo><IsMotorMount>1</IsMotorMount>'),
    first ? explicit + implicit : implicit + explicit));
  expect(r.configs).toHaveLength(1);
  expect(Object.values(r.motors)[0]).toMatchObject({ delay: 0, statedDelay: 0 });
});

it('S1b-g7 compares the effective delays when deciding whether two mounts can merge', () => {
  const mount = (serial: number) => `<SerialNo>${serial}</SerialNo><IsMotorMount>1</IsMotorMount>`;
  const delay = (seconds: number) => `<EjectionDelay>${seconds}</EjectionDelay><EjectionDelay>bad</EjectionDelay>`;
  const r = importRkt(file(host(tube('A', 0, mount(1)) + tube('B', Math.PI, mount(2))),
    sim(motor('1', 'A8', delay(3)) + motor('2', 'A8', delay(5)))));
  expect(partsOf(r, 'innertube').map(n => r.motors[n.id!]?.delay)).toEqual([3, 5]);
});

it.each([['Infinity', 'bad'], ['bad', 'Infinity']] as const)(
  'N13 keeps the legacy plugged delay with duplicate fields %s then %s', (first, second) => {
    const fields = `<EjectionDelay>${first}</EjectionDelay><EjectionDelay>${second}</EjectionDelay>`;
    const r = importRkt(file(host('', '<SerialNo>7</SerialNo><IsMotorMount>1</IsMotorMount>'), sim(motor('7', 'A8', fields))));
    expect.soft(Object.values(r.motors)[0]?.delay).toBe(Infinity);
    expect(r.notes.join(' ')).toContain('“bad”');
  },
);

it.each([
  [['Infinity units'], Infinity],
  [['bad', 'Infinity units'], Infinity],
  [['Infinity units', 'bad'], Infinity],
  [['Infinity', '5'], 5],
] as const)('N13 replays legacy infinity prefixes and later readable delays (%#)', (values, expected) => {
  const fields = values.map(value => `<EjectionDelay>${value}</EjectionDelay>`).join('');
  const r = importRkt(file(host('', '<SerialNo>7</SerialNo><IsMotorMount>1</IsMotorMount>'), sim(motor('7', 'A8', fields))));
  expect.soft(Object.values(r.motors)[0]?.delay).toBe(expected);
  expect(r.notes.filter(note => note.includes('“bad”'))).toHaveLength(values.some(value => value === 'bad') ? 1 : 0);
  expect(r.notes.join(' ')).not.toContain('“Infinity units”');
});

it('S1b-b2 discloses an unmatched active recovery event and keeps padding quiet', () => {
  const r = importRkt(file(host('<Parachute><Name>Main</Name><SerialNo>12</SerialNo></Parachute>', '<SerialNo>7</SerialNo><IsMotorMount>1</IsMotorMount>'),
    sim(motor('7'), withEvents(event('21') + event('22', 0)))));
  expect(r.notes.join(' ')).toMatch(/Simulation 1.*serial.*21.*no recovery device/i);
  expect(r.notes.join(' ')).not.toMatch(/serial.*22/i);
  expect(partsOf(r, 'parachute')[0]?.deployEvent).toBe('ejection');
});

it('S1b-b2 carries one caution record for a motorless simulation’s unmatched event', () => {
  const r = importRkt(file(host('<Parachute><Name>Main</Name><SerialNo>12</SerialNo></Parachute>'),
    sim('', withEvents(event('21')))));
  const lines = r.notes.filter(line => /Simulation 1.*serial.*21.*no recovery device/i.test(line));
  expect(lines).toHaveLength(1);
  expect(r.noteTiers?.filter(note => note.kind === 'I11.unmatched-recovery')).toEqual([
    { kind: 'I11.unmatched-recovery', tier: 'caution', text: lines[0] },
  ]);
});

it('S1b-b2 carries one caution record for a folded simulation’s unmatched event', () => {
  const r = importRkt(file(host('<Parachute><Name>Main</Name><SerialNo>12</SerialNo></Parachute>',
    '<SerialNo>7</SerialNo><IsMotorMount>1</IsMotorMount>'), sim(motor('7')) + sim(motor('7'), withEvents(event('21')))));
  expect(r.configs).toHaveLength(1);
  const lines = r.notes.filter(line => /Simulation 2.*serial.*21.*no recovery device/i.test(line));
  expect(lines).toHaveLength(1);
  expect(r.noteTiers?.filter(note => note.kind === 'I11.unmatched-recovery')).toEqual([
    { kind: 'I11.unmatched-recovery', tier: 'caution', text: lines[0] },
  ]);
});

it('N11 carries one tier record for a design event inherited by distinct configurations', () => {
  const r = importRkt(file(host('<Parachute><Name>Main</Name><SerialNo>12</SerialNo></Parachute>',
    '<SerialNo>7</SerialNo><IsMotorMount>1</IsMotorMount>'),
  withEvents(event('21') + event('12', 28)) + sim(motor('7')) + sim(motor('7', 'B6'), withEvents(event('12')))));
  expect(r.configs).toHaveLength(2);
  const [line] = r.notes.filter(note => /The rocket design:.*serial.*21.*no recovery device/.test(note));
  expect(line).toBeDefined();
  for (const config of r.configs) expect(r.configNotes?.[config.id]).toContain(line);
  expect(r.noteTiers?.filter(note => note.kind === 'I11.unmatched-recovery')).toEqual([
    { kind: 'I11.unmatched-recovery', tier: 'caution', text: line },
  ]);
});

it('N11 carries one altitude-trigger caution across two simulations that inherit it', () => {
  const recovery = '<Parachute><Name>Main</Name><SerialNo>12</SerialNo></Parachute>'
    + '<Parachute><Name>Drogue</Name><SerialNo>13</SerialNo></Parachute>';
  const designEvents = withEvents(event('12').replace('<DeployAltitude>150</DeployAltitude>', '') + event('13', 28));
  const r = importRkt(file(host(recovery, '<SerialNo>7</SerialNo><IsMotorMount>1</IsMotorMount>'),
    designEvents + sim(motor('7')) + sim(motor('7', 'B6'), withEvents(event('13', 4)))));
  expect(r.configs).toHaveLength(2);
  const [line] = r.notes.filter(note => note.includes('Main at apogee (the file asks for an altitude but names none)'));
  expect(line).toBeDefined();
  for (const config of r.configs) expect(r.configNotes?.[config.id]).toContain(line);
  expect(r.noteTiers?.filter(note => note.kind === 'I11.altitude-trigger')).toEqual([
    { kind: 'I11.altitude-trigger', tier: 'caution', text: line },
  ]);
});

const proEvent = (serial: string) => event(serial, 4).replace('</SimulationEvent>', '<ProEvent>1</ProEvent></SimulationEvent>');
const missingAltitudeEvent = event('12').replace('<DeployAltitude>150</DeployAltitude>', '');

it.each([
  ['Main', event('12', 71) + event('13', 71), 'I11.unknown-trigger', '(71)'],
  ['Main', proEvent('12') + proEvent('13'), 'I11.pro-conditions', 'RockSim Pro conditions for “Main”'],
  ['Drogue', missingAltitudeEvent + event('13', 28), 'I11.unknown-trigger', '(28)'],
  ['Drogue', missingAltitudeEvent + proEvent('13'), 'I11.pro-conditions', 'RockSim Pro conditions for “Drogue”'],
])('N11 inherits the design summary with a second %s (%#)', (secondName, events, kind, summary) => {
  const recovery = '<Parachute><Name>Main</Name><SerialNo>12</SerialNo></Parachute>'
    + `<Parachute><Name>${secondName}</Name><SerialNo>13</SerialNo></Parachute>`;
  const r = importRkt(file(host(recovery, '<SerialNo>7</SerialNo><IsMotorMount>1</IsMotorMount>'),
    withEvents(events) + sim(motor('7')) + sim(motor('7', 'B6'), withEvents(event('12', 4)))));
  expect(r.configs).toHaveLength(2);
  const records = r.noteTiers?.filter(note => note.kind === kind);
  expect(records?.[0]).toEqual({ kind, tier: 'caution', text: expect.stringContaining(summary) });
  const distinctDeviceCounts = kind === 'I11.unknown-trigger' && secondName === 'Main';
  expect(records).toHaveLength(distinctDeviceCounts ? 2 : 1);
  expect(r.configNotes?.[r.configs[0]!.id]).toContain(records?.[0]?.text);
  expect(r.configNotes?.[r.configs[1]!.id]).toContain(records?.[distinctDeviceCounts ? 1 : 0]?.text);
  if (distinctDeviceCounts) {
    expect(records?.[0]?.text).toContain('2 recovery devices');
    expect(records?.[1]?.text).toContain('One recovery device');
  }
});

it.each(['missing', 'zero', 'padding'])('S1b-b2 reports unusable serials only on active deployment events (%s)', kind => {
  const serial = kind === 'missing' ? '' : '<PartSerialNo>0</PartSerialNo>';
  const events = withEvents(`<SimulationEvent>${serial}<Type>${kind === 'padding' ? 0 : 5}</Type></SimulationEvent>`);
  const r = importRkt(file(host('<Parachute><Name>Main</Name><SerialNo>12</SerialNo></Parachute>',
    '<SerialNo>7</SerialNo><IsMotorMount>1</IsMotorMount>'), events + sim(motor('7')) + sim(motor('7'), events)));
  expect(r.configs).toHaveLength(1);
  const diagnostics = r.notes.filter(line => /no usable device serial/i.test(line));
  expect(diagnostics).toEqual(kind === 'padding' ? [] : [
    expect.stringMatching(/rocket design.*trigger was ignored/i),
    expect.stringMatching(/Simulation 2.*trigger was ignored/i),
  ]);
  expect(partsOf(r, 'parachute')[0]?.deployEvent).toBe('ejection');
});
