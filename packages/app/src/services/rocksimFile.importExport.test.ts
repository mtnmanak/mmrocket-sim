// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OrkRocket, resetEngine, type ComponentNode, type RocketTree } from '@online-openrocket/engine';
import { engineTree } from '../tree/treeModel.js';
import { kernelNum } from '../tree/kernelDefaults.js';
import { exportRkt, importRkt, rktComponentInfo } from './rocksimFile.js';
import { parseXml } from './xmlParse.js';
import { absoluteStations } from '../tree/position.js';
import { tierLines } from './importNotes.js';

const xml = (parts: string) => `<RockSimDocument><DesignInformation><RocketDesign><StageCount>1</StageCount>
  <Stage3Parts>${parts}</Stage3Parts></RocketDesign></DesignInformation></RockSimDocument>`;
const tube = (parts: string, extra = '<ID>48</ID>') => `<BodyTube><Name>Host</Name><OD>50</OD><Len>300</Len>${extra}
  <AttachedParts>${parts}</AttachedParts></BodyTube>`;
const all = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap(n => [n, ...all(n.children ?? [])]);
const named = (r: ReturnType<typeof importRkt>, name: string) => all(r.tree.components).find(n => n.name === name)!;
const save = (r: ReturnType<typeof importRkt>, notes?: string[]) => {
  resetEngine();
  const rocket = OrkRocket.buildTree(engineTree(r.tree));
  return exportRkt({ name: r.name, tree: r.tree, notes, compInfo: rktComponentInfo(r.tree, id => rocket.componentInfo(id)) });
};
const fins = (name: string, count = 2, angle = 0, tag = 'FinSet') => `<${tag}><Name>${name}</Name>
  <FinCount>${count}</FinCount><TubeCount>${count}</TubeCount><RootChord>60</RootChord><TipChord>30</TipChord>
  <SemiSpan>30</SemiSpan><Len>60</Len><OD>10</OD><ID>9</ID><Thickness>3</Thickness>
  <PointList>0,0|30,30|60,0|</PointList><RadialAngle>${angle}</RadialAngle></${tag}>`;

describe('RockSim import and save fidelity', () => {
  it('round 4 sanitizes both names in the unmarked fin de-collision Caution', () => {
    const r = importRkt(xml(tube(fins('First&#10;set') + fins('Second&#x202e;set'))));
    const note = r.noteTiers?.find(n => n.kind === 'I21.fin-rotated')?.text;
    expect(note).toContain('“Firstset”');
    // Lane N2's note rules: the bidi control is shown as a visible marker, never applied.
    expect(note).toContain('“Second[U+202E]set”');
    expect(note).not.toMatch(/[\n‮]/u);
    expect(note).toContain('rotated 90°');
  });

  it.each(['', '<Thickness>0</Thickness>', '<Thickness>2</Thickness>'])('round 4 discloses bulk-typed cord density without changing its flown value: %s', thickness => {
    const r = importRkt(xml(tube('<MassObject><Name>Cord&#10;name</Name><TypeCode>1</TypeCode>'
      + `<DensityType>0</DensityType><Density>0.02</Density>${thickness}<Len>1000</Len></MassObject>`)));
    if (thickness === '<Thickness>2</Thickness>') expect(named(r, 'Cord\nname')['lineDensity']).toBeCloseTo(0.02 * 0.002, 12);
    else expect(named(r, 'Cord\nname')['lineDensity']).toBeUndefined();
    expect(r.noteTiers?.find(n => n.kind === 'I04.cord-density')?.text).toMatch(/Cordname.*thickness.*desktop OpenRocket.*without thickness.*mass.*before flying/s);
    const lineCord = importRkt(xml(tube('<MassObject><TypeCode>1</TypeCode><DensityType>2</DensityType><Density>0.02</Density></MassObject>')));
    expect(lineCord.noteTiers?.some(n => n.kind === 'I04.cord-density')).toBe(false);
  });
  it.each([1, 2, 3, -1, 1.5])('C-F3-1 discloses non-bulk density type %i on every structural kind', type => {
    const tags = ['NoseCone', 'Transition', 'BodyTube', 'Ring', 'LaunchLug', 'FinSet', 'CustomFinSet', 'TubeFinSet'];
    for (const tag of tags) {
      const part = `<${tag}><Name>Part&#10;name</Name><DensityType>${type}</DensityType><Density>0.3</Density>
        <Material>G10</Material><PointList>0,0|60,0|30,30|</PointList></${tag}>`;
      const r = importRkt(xml(['NoseCone', 'Transition', 'BodyTube'].includes(tag) ? part : tube(part)));
      const note = r.noteTiers?.find(n => n.kind === 'I03.nonbulk-material');
      expect(note?.tier).toBe('caution');
      expect(note?.text).toMatch(/Partname.*density.*Cardboard.*mass.*CG/);
      expect(named(r, 'Part\nname').density).toBeUndefined();
    }
    const airfoil = importRkt(xml(tube(fins('Ruled').replace('</FinSet>', `<TipShapeCode>2</TipShapeCode>
      <CalcMass>0.00352811</CalcMass><DensityType>${type}</DensityType><Density>0.313745</Density></FinSet>`))));
    expect(named(airfoil, 'Ruled')['overrideMass']).toBeCloseTo(0.00352811 / 1000, 12);
  });

  it.each([false, true])('C-F3-2 retains the default wall for a tube without usable ID (inner: %s)', inner => {
    for (const extra of ['', '<ID>bad</ID>']) {
      const r = importRkt(xml(inner ? tube(tube('', extra)) : tube('', extra)));
      const node = all(r.tree.components).find(n => n.type === (inner ? 'innertube' : 'bodytube'))!;
      expect(node['thickness'] ?? kernelNum(node, 'thickness')).toBeCloseTo(kernelNum({ type: node.type }, 'thickness'), 12);
      const reopened = all(importRkt(save(r)).tree.components).find(n => n.type === node.type)!;
      expect(reopened['thickness']).toBeCloseTo(kernelNum({ type: node.type }, 'thickness'), 12);
      const solid = importRkt(xml(inner ? tube(tube('', '<ID>0</ID>')) : tube('', '<ID>0</ID>')));
      expect(all(solid.tree.components).find(n => n.type === node.type)!['thickness']).toBeCloseTo(0.025, 12);
    }
  });

  it('C-F3-1 describes the catalogue bulk-density fallback when the part is linked', () => {
    const r = importRkt(xml(tube('', '<ID>48</ID><DensityType>1</DensityType><Density>0.3</Density>'
      + '<PartMfg>Example</PartMfg><PartNo>Tube</PartNo>')), { presets: [{
      kind: 'BodyTube', manufacturer: 'Example', partNo: 'Tube', description: 'Tube',
      material: { type: 'BULK', name: 'Bulk material', density: 1234 },
    }] });
    expect(named(r, 'Host').density).toBe(1234);
    expect(r.noteTiers?.find(n => n.kind === 'I03.nonbulk-material')?.text).toMatch(/catalogue bulk density.*otherwise.*Cardboard/);
  });

  it.each([0, 1])('C-F3-4 retains desktop and previous app relative pod angles (detachable %i)', detachable => {
    const children = fins('Fins', 1, 0.6) + fins('Tube fins', 1, 0.9, 'TubeFinSet')
      + '<LaunchLug><Name>Lug</Name><RadialAngle>1.1</RadialAngle></LaunchLug>'
      + '<BodyTube><Name>Offset tube</Name><IsInsideTube>1</IsInsideTube><RadialLoc>10</RadialLoc><RadialAngle>0.8</RadialAngle></BodyTube>'
      + '<ExternalPod><Name>Nested</Name><RadialAngle>1.2</RadialAngle><AttachedParts>'
      + tube(fins('Nested fin', 1, 1.4)) + '</AttachedParts></ExternalPod>';
    const r = importRkt(xml(tube(`<ExternalPod><Name>Pod</Name><Detachable>${detachable}</Detachable>
      <RadialAngle>0.4</RadialAngle><RadialLoc>50</RadialLoc><AttachedParts>${tube(children)}</AttachedParts></ExternalPod>`)));
    for (const [name, field, value] of [['Fins', 'rotation', 0.6], ['Tube fins', 'rotation', 0.9],
      ['Lug', 'angleOffset', 1.1], ['Offset tube', 'radialDirection', 0.8], ['Nested', 'angleOffset', 1.2],
      ['Nested fin', 'rotation', 1.4]] as const) expect(named(r, name)[field]).toBeCloseTo(value, 12);
    const saved = save(r);
    const doc = parseXml(saved, 'saved');
    for (const [name, angle] of [['Fins', 0.6], ['Tube fins', 0.9], ['Lug', 1.1], ['Offset tube', 0.8],
      ['Nested', 1.2], ['Nested fin', 1.4]] as const) {
      const el = Array.from(doc.querySelectorAll('Name')).find(n => n.textContent === name)!.parentElement!;
      expect(Number(el.querySelector(':scope > RadialAngle')?.textContent)).toBeCloseTo(angle, 12);
    }
    const again = importRkt(saved);
    expect(named(again, 'Fins')['rotation']).toBeCloseTo(0.6, 12);
    expect(named(again, 'Nested fin')['rotation']).toBeCloseTo(1.4, 12);
  });

  it('E-E3-1 warns only when measured-box mass is actually written', () => {
    const r = importRkt(xml(tube('')));
    for (const cgM of [null, 0.2]) {
      const notes: string[] = [];
      const input = { name: r.name, tree: r.tree, measured: { massKg: 0.07, cgM }, notes };
      const saved = exportRkt(input);
      expect(saved).toContain('<Stage3Mass>70</Stage3Mass>');
      expect(saved).toContain('<UseKnownMass>1</UseKnownMass>');
      expect(notes.join('\n')).toMatch(/Measured mass & CG.*RockSim and desktop OpenRocket fly.*parts.*app.*parts/);
      expect(notes.join('\n').includes('balance point')).toBe(cgM !== null);
      const preview: string[] = [];
      exportRkt({ ...input, notes: preview, dryRun: true });
      expect(preview).toEqual(notes);
    }
    const notes: string[] = [];
    exportRkt({ name: r.name, tree: r.tree, measured: { massKg: null, cgM: 0.2 }, notes });
    expect(notes.join('\n')).not.toContain('Measured mass & CG figures');
  });

  it('round 2 saves standard elements and preserves a CG-only cone with a zero-mass base extension', () => {
    const r = importRkt(readFileSync(join(process.cwd(), 'src/services/__fixtures__/rocksimTestRocket1.rkt'), 'utf8'));
    const cone = all(r.tree.components).find(n => n.type === 'nosecone')!;
    delete cone['overrideMass'];
    expect(cone['overrideCGX']).toBeGreaterThan(0);
    const extension = all(r.tree.components).find(n => n['rktBaseExtension'] === true)!;
    expect(extension['overrideMass']).toBe(0);
    const info = (tree: typeof r.tree) => OrkRocket.buildTree(engineTree(tree)).staticInfo();
    const before = info(r.tree);
    const saved = save(r);
    const after = info(importRkt(saved).tree);
    expect(after.massEmpty).toBeCloseTo(before.massEmpty, 10);
    expect(after.cgEmpty).toBeCloseTo(before.cgEmpty, 10);
    expect(saved).not.toMatch(/<MMRocketSim/);
  });

  it.each(['FinSet', 'CustomFinSet', 'TubeFinSet'])('E-E3-2 preserves intentionally overlapping %s rotations on save', tag => {
    // A foreign file still interleaves; the user then deliberately restores zero.
    const r = importRkt(xml(tube(fins('First') + fins('Second', 1, 0, tag))));
    expect(named(r, 'Second')['rotation']).toBeCloseTo(Math.PI / 2, 12);
    named(r, 'Second')['rotation'] = 0;
    const reopened = importRkt(save(r));
    expect(named(reopened, 'Second')['rotation'] ?? 0).toBe(0);
    expect(reopened.noteTiers?.find(n => n.kind === 'I21.fin-rotated')?.text).toMatch(/same angle.*kept.*double/s);
  });

  it.each(['Parachute', 'Streamer', 'LaunchLug', 'FinSet', 'BodyTube', 'ExternalPod'])(
    'L-M4-1 warns that mass-only overrides pin CG on %s', tag => {
    const part = `<${tag}><Name>Mass only</Name><KnownMass>25</KnownMass><UseKnownMass>1</UseKnownMass>
      <Dia>300</Dia><Len>100</Len><OD>20</OD><ID>18</ID><ChuteCount>2</ChuteCount><StreamerCount>2</StreamerCount>
      ${tag === 'ExternalPod' ? `<RadialAngle>0.5</RadialAngle><AttachedParts>${tube('')}</AttachedParts>` : ''}</${tag}>`;
    const r = importRkt(xml(tube(part)));
    const notes: string[] = [];
    const saved = save(r, notes);
    expect(saved).not.toMatch(/<MMRocketSim/);
    expect(notes.join('\n')).toMatch(/mass-only override also pins.*computed CG.*clear the CG override/s);
    const preview: string[] = [];
    exportRkt({ name: r.name, tree: r.tree, notes: preview, dryRun: true });
    expect(preview).toEqual(notes);
    const reopened = importRkt(saved);
    expect(named(reopened, 'Mass only')['overrideMass']).toBeCloseTo(0.025, 12);
    expect(named(reopened, 'Mass only')['overrideCGX']).toBeGreaterThan(0);
    named(reopened, 'Mass only')['overrideCGX'] = 0.01;
    expect(named(importRkt(save(reopened)), 'Mass only')['overrideCGX']).toBeCloseTo(0.01, 12);
  });

  it('L-M4-1 keeps the ruled N-canopy mass and discloses the CG pin', () => {
    const r = importRkt(xml(tube('<Parachute><Name>Canopies</Name><Dia>300</Dia><SideCount>0</SideCount>'
      + '<ChuteCount>2</ChuteCount><DensityType>1</DensityType><Density>0.0067</Density><CalcMass>25.7</CalcMass></Parachute>')));
    const saved = save(r);
    const reopened = importRkt(saved);
    const canopy = named(reopened, 'Canopies');
    const totalKg = 0.0257 + Math.PI * 0.15 ** 2 * 0.067;
    expect(canopy['overrideMass']).toBeCloseTo(totalKg, 12);
    expect(canopy['overrideCGX']).toBeGreaterThan(0);
    const info = () => OrkRocket.buildTree(engineTree(reopened.tree)).componentInfo(canopy.id!);
    const before = info();
    canopy['packedLength'] = (canopy['packedLength'] as number) + 0.02;
    const after = info();
    expect(after.mass).toBeCloseTo(totalKg, 12);
    expect(after.cgX).toBeCloseTo(before.cgX, 12);
    delete canopy['overrideCGX'];
    expect(info().cgX - before.cgX).toBeCloseTo(0.01, 12);
    const doc = parseXml(saved, 'saved');
    const part = doc.querySelector('Parachute')!;
    expect(part.querySelector(':scope > UseKnownCG')?.textContent).toBe('1');
    expect(Number(part.querySelector(':scope > KnownCG')?.textContent)).toBeGreaterThan(0);
  });

  it.each(['Parachute', 'Streamer', 'LaunchLug', 'FinSet', 'BodyTube'])(
    'L-M4-1 sibling: discloses CG-only %s mass pin', tag => {
    const part = `<${tag}><Name>CG only</Name><KnownMass>25</KnownMass><KnownCG>10</KnownCG>
      <UseKnownMass>0</UseKnownMass><UseKnownCG>1</UseKnownCG><Dia>300</Dia><Len>100</Len><OD>20</OD><ID>18</ID></${tag}>`;
    const r = importRkt(xml(tube(part)));
    const notes: string[] = [];
    const saved = save(r, notes);
    expect(saved).not.toContain('<UseKnownMass>0</UseKnownMass>');
    expect(notes.join('\n')).toMatch(/CG-only override also pins.*computed mass.*clear the mass override/s);
    const reopened = importRkt(saved);
    expect(named(reopened, 'CG only')['overrideMass']).toBeGreaterThan(0);
    expect(named(reopened, 'CG only')['overrideCGX']).toBeCloseTo(0.01, 12);
  });

  it('round 3 excludes zero mass and shock cords from the mass-only CG warning', () => {
    const r = importRkt(xml(tube('<MassObject><Name>Cord</Name><TypeCode>1</TypeCode><Len>200</Len>'
      + '<KnownMass>25</KnownMass><UseKnownMass>1</UseKnownMass></MassObject>')));
    named(r, 'Host')['overrideMass'] = 0;
    const notes: string[] = [];
    const reopened = importRkt(save(r, notes));
    expect(notes.join('\n')).not.toContain('mass-only override also pins');
    expect(named(reopened, 'Host')['overrideMass']).toBe(0);
    expect(named(reopened, 'Cord')['overrideCGX']).toBeUndefined();
  });

  it('round 3 warns only for a positive computed counterpart when component information is supplied', () => {
    const r = importRkt(xml(tube('')));
    const host = named(r, 'Host');
    for (const massOnly of [false, true]) {
      delete host['overrideMass'];
      delete host['overrideCGX'];
      host[massOnly ? 'overrideMass' : 'overrideCGX'] = 0.02;
      for (const value of [0, 0.01]) {
        const notes: string[] = [];
        exportRkt({ name: r.name, tree: r.tree, notes,
          compInfo: { [host.id!]: { mass: value, cgX: value } } });
        expect(notes.some(n => n.includes('override also pins'))).toBe(value > 0);
      }
    }
  });

  it('round 3 checks newly added overlapping fins in a file retaining the comment', () => {
    const r = importRkt(xml(tube(fins('First') + fins('Second'))));
    named(r, 'Second')['rotation'] = 0;
    const saved = save(r).replace('</AttachedParts>', fins('Later&#10;fin', 1) + '</AttachedParts>');
    const again = importRkt(saved);
    expect(named(again, 'Later\nfin')['rotation'] ?? 0).toBe(0);
    expect(again.noteTiers?.filter(n => n.kind === 'I21.fin-rotated')).toHaveLength(2);
    expect(again.noteTiers?.find(n => n.text.includes('Laterfin'))?.text).toContain('saved angles are kept');
    const separate = importRkt(saved.replace('<Name>Later&#10;fin</Name>', '<Name>Later&#10;fin</Name><Xb>250</Xb>'));
    expect(separate.noteTiers?.filter(n => n.kind === 'I21.fin-rotated')).toHaveLength(1);
  });

  it.each(['TubeFins2.rkt', 'rocksimTestRocket2.rkt'])('round 3 leaves point mass known-mass flags unchanged in %s', file => {
    const r = importRkt(readFileSync(join(process.cwd(), 'src/services/__fixtures__', file), 'utf8'));
    const notes: string[] = [];
    const saved = save(r, notes);
    const doc = parseXml(saved, 'saved');
    for (const part of Array.from(doc.querySelectorAll('MassObject'))) {
      if (part.querySelector(':scope > TypeCode')?.textContent !== '0') continue;
      expect(part.querySelector(':scope > UseKnownMass')).toBeNull();
    }
    expect(notes.join('\n')).not.toMatch(/Engine hook.*CG-only|Clay.*CG-only|Electronics.*CG-only/);
  });

  it.each(['Parachute', 'Streamer', 'MassObject'])('round 3 discloses unknown recovery density on %s', tag => {
    const r = importRkt(xml(tube(`<${tag}><Name>Odd&#10;fabric</Name><TypeCode>1</TypeCode>
      <DensityType>3</DensityType><Density>0.02</Density><Thickness>1</Thickness></${tag}>`)));
    expect(r.noteTiers?.find(n => n.kind === 'I04.enum')?.text).toMatch(/Oddfabric.*density type.*surface.*desktop.*bulk/s);
  });

  it('C-F3-2 siblings keep missing and unreadable bores at the same default', () => {
    for (const tag of ['TubeFinSet', 'LaunchLug', 'Ring']) {
      const part = `<${tag}><Name>Bore</Name><OD>10</OD><UsageCode>4</UsageCode></${tag}>`;
      const missing = named(importRkt(xml(tube(part))), 'Bore');
      const bad = named(importRkt(xml(tube(part.replace(`</${tag}>`, `<ID>bad</ID></${tag}>`)))), 'Bore');
      expect(bad['thickness']).toEqual(missing['thickness']);
    }
  });

  it.each([0, 1])('L-M4-2 uses true N-streamer CalcMass (density type %i)', type => {
    const part = `<Streamer><Name>Strip</Name><Len>500</Len><Width>50</Width><StreamerCount>3</StreamerCount>
      <DensityType>${type}</DensityType><Density>0.0067</Density><Thickness>1</Thickness><CalcMass>12.3</CalcMass></Streamer>`;
    const r = importRkt(xml(tube(part)));
    const expected = 0.0123 + (type === 1 ? 2 * 0.5 * 0.05 * 0.067 : 0);
    expect(named(r, 'Strip')['overrideMass']).toBeCloseTo(expected, 12);
    expect(named(importRkt(save(r)), 'Strip')['overrideMass']).toBeCloseTo(expected, 12);
  });

  it.each(['', '<DensityType>2</DensityType><Density>0.01</Density>', '<DensityType>1</DensityType>',
    '<DensityType>1.5</DensityType><Density>1</Density>', '<DensityType>1</DensityType><Density>-1</Density>'])(
    'L-M4-2 leaves unusable streamer density unpinned: %s', material => {
    const part = `<Streamer><Name>Strip</Name><Len>500</Len><Width>50</Width><StreamerCount>3</StreamerCount>
      ${material}<CalcMass>12.3</CalcMass></Streamer>`;
    expect(named(importRkt(xml(tube(part))), 'Strip')['overrideMass']).toBeUndefined();
  });
});

describe('FMT RockSim regression fixtures', () => {
const all = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap(n => [n, ...all(n.children ?? [])]);
const rkt = (parts: string) => `<RockSimDocument><DesignInformation><RocketDesign><StageCount>1</StageCount>
  <Stage3Parts><BodyTube><Name>Host</Name><Len>900</Len><OD>100</OD><ID>98</ID>
  <AttachedParts>${parts}</AttachedParts></BodyTube></Stage3Parts></RocketDesign></DesignInformation></RockSimDocument>`;

describe('FMT RockSim fidelity', () => {
  const r4Mount = (serial: number) => `<BodyTube><Name>Mount ${serial}</Name><SerialNo>${serial}</SerialNo>
    <Len>150</Len><OD>56</OD><ID>54</ID><IsMotorMount>1</IsMotorMount></BodyTube>`;
  const r4Engine = (serial: number, code = 'FMT-core') => `<EngineSet><EngineCode>${code}</EngineCode>
    <EngineMfg>Home</EngineMfg><MountSerialNo>${serial}</MountSerialNo><EngineCount>1</EngineCount>
    <IgnitionDelay>0</IgnitionDelay><EjectionDelay>5</EjectionDelay></EngineSet>`;
  const r4Source = (records: string) => rkt(r4Mount(1) + `<ExternalPod><Name>Gone&#10;pod</Name><Removed>1</Removed>
    <AttachedParts>${r4Mount(2)}${r4Mount(3)}</AttachedParts></ExternalPod>`)
    .replace('<RockSimDocument>', '<RockSimDocument><FileVersion>4</FileVersion>')
    .replace('<StageCount>1</StageCount>', '<StageCount>1</StageCount><UseKnownMass>1</UseKnownMass><Stage3Mass>100</Stage3Mass>')
    .replace('</RockSimDocument>', `${records}</RockSimDocument>`);

  it.each(['direct', 'stage'])('S1b-b2 r4 retains whole-flight evidence counts after pod omission: %s', location => {
    const sets = r4Engine(1) + r4Engine(2, 'FMT-pod');
    const result = importRkt(r4Source(`<SimulationResults><Mass0>400</Mass0><TimeToBurnout>4.2</TimeToBurnout>
      ${location === 'stage' ? `<Stage3Engines>${sets}</Stage3Engines>` : sets}</SimulationResults>`));
    expect(result.configs).toHaveLength(1);
    const refs = Object.values(result.configs[0]!.motors);
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ designation: 'FMT-core', matchContext: { mountBoreMm: 54 } });
    expect(refs[0]!.matchContext?.physical).toBeUndefined();
    expect(refs[0]!.rktBurnTimeS).toBeUndefined();
    expect(Object.values(result.motors)[0]!.matchContext?.physical).toBeUndefined();
    expect(Object.values(result.motors)[0]!.rktBurnTimeS).toBeUndefined();
  });

  it.each([false, true])('S1b-b2 r4 folds core loadouts using only single-motor stored evidence (reverse %s)', reverse => {
    const beforeRemoval = `<SimulationResults><Mass0>400</Mass0><TimeToBurnout>4.2</TimeToBurnout>
      <Stage3Engines>${r4Engine(1)}${r4Engine(2, 'FMT-pod')}</Stage3Engines></SimulationResults>`;
    const afterRemoval = `<SimulationResults><Mass0>200</Mass0><TimeToBurnout>2.7</TimeToBurnout>
      <Stage3Engines>${r4Engine(1)}</Stage3Engines></SimulationResults>`;
    const result = importRkt(r4Source(reverse ? afterRemoval + beforeRemoval : beforeRemoval + afterRemoval));
    expect(result.configs).toHaveLength(1);
    const refs = Object.values(result.configs[0]!.motors);
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ designation: 'FMT-core', rktBurnTimeS: 2.7,
      matchContext: { physical: { motorMassG: 100, burnTimeS: 2.7 } } });
    expect(refs[0]!.matchContext?.foldedPhysical).toBeUndefined();
  });

  it.each(['', '<EngineCode/>', '<EngineCode>  </EngineCode>'])(
    'S1b-b2 r4 does not report an unlit removed-pod slot: %s', code => {
    const result = importRkt(r4Source(`<SimulationResults>${r4Engine(1)}
      <EngineSet>${code}<MountSerialNo>2</MountSerialNo></EngineSet></SimulationResults>`));
    expect(result.notes.filter(n => n.includes('assigned to mount serial'))).toHaveLength(0);
    expect(Object.values(result.motors).map(ref => ref.designation)).toEqual(['FMT-core']);
    expect(result.notes.join(' ')).toMatch(/Gonepod.*Removed=1.*omitted/);
  });

  it('S1b-b2 r4 reports each real removed assignment once across loose and stored records', () => {
    const removed = r4Engine(2, 'FMT&#10;pod') + r4Engine(3, 'FMT&#10;pod') + r4Engine(2, 'FMT-other');
    const records = removed + `<SimulationResults><Stage3Engines>${r4Engine(1)}${removed}</Stage3Engines></SimulationResults>`.repeat(10);
    const result = importRkt(r4Source(records));
    const notes = result.notes.filter(n => n.includes('assigned to mount serial'));
    expect(notes).toHaveLength(3);
    expect(new Set(notes).size).toBe(3);
    expect(notes).toEqual(expect.arrayContaining([
      expect.stringMatching(/FMTpod.*serial “2”.*Gonepod/),
      expect.stringMatching(/FMTpod.*serial “3”.*Gonepod/),
      expect.stringMatching(/FMT-other.*serial “2”.*Gonepod/),
    ]));
    expect(notes.join('')).not.toMatch(/[\n\r]/);
    expect(result.configs).toHaveLength(1);
    expect(Object.values(result.motors).map(ref => ref.designation)).toEqual(['FMT-core']);
  });

  it.each(['loose', 'simulation', 'core and removed'])('S1b-b2 r3 drops removed-pod motor assignments before fallback: %s', scenario => {
    const mount = (name: string, serial: number) => `<BodyTube><Name>${name}</Name><SerialNo>${serial}</SerialNo>
      <Len>150</Len><OD>30</OD><ID>28</ID><IsMotorMount>1</IsMotorMount></BodyTube>`;
    const engine = (code: string, serial: number) => `<EngineSet><EngineCode>${code}</EngineCode>
      <MountSerialNo>${serial}</MountSerialNo></EngineSet>`;
    const sets = engine('H128W', 2) + (scenario === 'core and removed' ? engine('G80', 1) : '');
    const records = scenario === 'loose' ? sets : `<SimulationResults>${sets}</SimulationResults>`;
    const source = rkt(mount('Core', 1) + `<ExternalPod><Name>Gone&#10;pod</Name><Removed>1</Removed>
      <AttachedParts>${mount('Gone mount', 2)}</AttachedParts></ExternalPod>`)
      .replace('</RockSimDocument>', `${records}</RockSimDocument>`);
    const result = importRkt(source);
    const refs = [...Object.values(result.motors), ...result.configs.flatMap(c => Object.values(c.motors))];
    expect(refs.some(ref => ref.designation === 'H128W')).toBe(false);
    if (scenario === 'core and removed') {
      expect(refs.some(ref => ref.designation === 'G80')).toBe(true);
      expect(result.notes.join(' ')).not.toContain('Launch refused');
    }
    expect(result.notes.join(' ')).toMatch(/H128W.*2.*Gonepod.*omitted/s);
  });

  it.each([1, 2])('S1b-b2 r3 preserves live-mount shared-serial handling with %s surviving mounts', count => {
    const mount = '<BodyTube><SerialNo>2</SerialNo><Len>100</Len><OD>30</OD><ID>28</ID><IsMotorMount>1</IsMotorMount></BodyTube>';
    const source = rkt(mount.repeat(count) + `<ExternalPod><Name>Gone</Name><Removed>1</Removed><AttachedParts>${mount}</AttachedParts></ExternalPod>`)
      .replace('</RockSimDocument>', '<EngineSet><EngineCode>H128W</EngineCode><MountSerialNo>2</MountSerialNo></EngineSet></RockSimDocument>');
    const result = importRkt(source);
    expect(Object.values(result.motors).some(ref => ref.designation === 'H128W')).toBe(count === 1);
    expect(result.notes.join(' ').includes('Launch refused')).toBe(count === 2);
    expect(result.notes.join(' ')).not.toContain('assigned to mount serial');
  });

  it.each(['NoseCone', 'Transition', 'SubAssembly', 'FinSet'])('S1b-b2 r3 checks removed pods before attachment diagnostics: %s', host => {
    const pod = `<ExternalPod><Name>Gone</Name><Removed>1</Removed><AttachedParts>
      ${fins('Gone fins').replace('</FinSet>', '<AttachedParts><MassObject><Name>Gone payload</Name></MassObject></AttachedParts></FinSet>')}
      </AttachedParts></ExternalPod>`;
    const source = host === 'SubAssembly' ? `<SubAssembly>${pod}</SubAssembly>`
      : `<${host}><Name>Host</Name><Len>100</Len><OD>100</OD><RearDia>80</RearDia><AttachedParts>${pod}</AttachedParts></${host}>`;
    const result = importRkt(host === 'NoseCone' || host === 'Transition' ? xml(source) : rkt(source));
    expect(result.notes.join(' ')).toMatch(/Gone.*Removed=1.*omitted/);
    expect(result.noteTiers?.filter(n => n.kind === 'I03.fin-attached' || n.kind === 'I03.left-out')).toHaveLength(0);
  });

  it.each([0, 1])('S1b-b2 omits a removed pod and all its children (detachable %s)', detachable => {
    const pod = (name: string, removed: number) => `<ExternalPod><Name>${name}</Name><Removed>${removed}</Removed>
      <Detachable>${detachable}</Detachable><AttachedParts><BodyTube><Name>${name} motor</Name><Len>100</Len>
      <OD>30</OD><IsMotorMount>1</IsMotorMount></BodyTube></AttachedParts></ExternalPod>`;
    const result = importRkt(rkt(pod('Removed&#10;pod', 1) + pod('Kept', 0)));
    expect(all(result.tree.components).map(n => n.name)).not.toContain('Removed\npod');
    expect(all(result.tree.components).map(n => n.name)).not.toContain('Removed\npod motor');
    expect(all(result.tree.components).map(n => n.name)).toContain('Kept motor');
    expect(result.notes.join('\n')).toMatch(/Removedpod.*attached.*omitted.*mass.*drag.*motors/s);
    expect(tierLines(result.notes, result.noteTiers).find(n => n.text.includes('Removed=1'))?.tier).toBe('information');
  });

  it.each(['top', 'middle', 'bottom', 'absolute'] as const)('S1b-b3 keeps nested coupler children at their absolute fronts and packed sizes: %s', method => {
    const kids: ComponentNode[] = ['parachute', 'streamer', 'shockcord'].map((type, i) => ({
      type: type as ComponentNode['type'], id: `recovery${i}`, name: `Recovery ${i}`,
      diameter: 0.3, stripLength: 0.4, stripWidth: 0.05, cordLength: 0.8,
      packedLength: 0.0075 + i * 0.001, packedRadius: 0.0075,
      position: { method, offset: method === 'absolute' ? 0.35 : 0.02 },
    }));
    const tree: RocketTree = { name: 'Packing', components: [{ type: 'stage', id: 'stage', children: [
      { type: 'bodytube', id: 'host', length: 0.9, outerRadius: 0.05, thickness: 0.001, children: [
        { type: 'tubecoupler', id: 'outer', length: 0.4, outerRadius: 0.048, position: { method: 'top', offset: 0.15 }, children: [
          { type: 'tubecoupler', id: 'inner', length: 0.2, outerRadius: 0.046,
            position: { method: 'middle', offset: 0.01 }, children: kids },
        ] },
      ] },
    ] }] };
    const before = absoluteStations(tree);
    resetEngine();
    const originalRocket = OrkRocket.buildTree(engineTree(tree));
    const originalCGs = kids.map(kid => {
      const info = originalRocket.componentInfo(kid.id!);
      return info.positionX + info.cgX;
    });
    const saved = exportRkt({ name: 'Packing', tree });
    const again = importRkt(saved).tree;
    const after = absoluteStations(again);
    resetEngine();
    const reopenedRocket = OrkRocket.buildTree(engineTree(again));
    for (const original of kids) {
      const reopened = all(again.components).find(n => n.name === original.name)!;
      expect(reopened['packedLength']).toBeCloseTo(original['packedLength'] as number, 12);
      expect(reopened['packedRadius']).toBeCloseTo(original['packedRadius'] as number, 12);
      expect(after.get(reopened.id!)!.start).toBeCloseTo(before.get(original.id!)!.start, 12);
      const info = reopenedRocket.componentInfo(reopened.id!);
      expect(info.positionX + info.cgX).toBeCloseTo(originalCGs[kids.indexOf(original)]!, 9);
    }
    const twice = importRkt(exportRkt({ name: 'Packing', tree: again })).tree;
    for (const original of kids) {
      const reopened = all(twice.components).find(n => n.name === original.name)!;
      expect(reopened['packedLength']).toBeCloseTo(original['packedLength'] as number, 12);
      expect(reopened['packedRadius']).toBeCloseTo(original['packedRadius'] as number, 12);
    }
  }, 30_000);
});

});
