// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import type { ComponentNode } from '@online-openrocket/engine';
import { applyPresetLinks, catalogueDifferences, componentToPreset, csvToPresets, holdsCatalogueMass, instanceCountPatch, presetPatch, presetsToCsv, type Preset } from './presets.js';
import { exportOrk, importOrk } from './orkFile.js';
import { exportRkt, importRkt, rktComponentInfo } from './rocksimFile.js';
import retired from '../data/retiredPresetMasses.json';

const lug: Preset = { kind: 'LaunchLug', manufacturer: 'Test', partNo: 'Lug', description: '', mass: 0.002 };
const linkedLug = (extra: Partial<ComponentNode> = {}): ComponentNode => ({
  type: 'launchlug', instanceCount: 3, presetManufacturer: lug.manufacturer, presetPartNo: lug.partNo, ...extra,
});

it.each(['centeringring', 'bulkhead'] as const)('J5-S3 %s catalogue and version-four My parts carry per-copy mass', type => {
  const row: Preset = { kind: type === 'bulkhead' ? 'BulkHead' : 'CenteringRing', manufacturer: 'Test',
    partNo: 'Repeated', description: '', mass: 0.002 };
  const node: ComponentNode = { type, instanceCount: 3, overrideMass: 0.006,
    presetManufacturer: row.manufacturer, presetPartNo: row.partNo };
  expect(presetPatch(type, row, { node, presets: [row] }).overrideMass).toBeCloseTo(0.006, 12);
  expect(holdsCatalogueMass(node, [row])).toBe(true);
  expect(catalogueDifferences({ ...node, overrideMass: 0.00608 }, row).find(d => d.key === 'overrideMass'))
    .toMatchObject({ want: 0.006, patch: { overrideMass: 0.006 } });
  const saved = csvToPresets(presetsToCsv([{ ...componentToPreset(node), partNo: 'Saved ring' }]))[0]!;
  expect(saved.savedComponentVersion).toBe(4);
  expect(saved.mass).toBeCloseTo(0.002, 12);
  const target = { ...node, instanceCount: 5 };
  expect(presetPatch(type, saved, { node: target, presets: [saved] }).overrideMass).toBeCloseTo(0.01, 12);
  for (const version of [undefined, 2, 3]) {
    const old = { ...saved, savedComponentVersion: version, mass: 0.006 };
    expect(presetPatch(type, old, { node: target, presets: [old] }).overrideMass).toBeCloseTo(0.006, 12);
  }
});

it.each(['centeringring', 'bulkhead'] as const)('J5-S3 %s catalogue scaling shares the bridge bounds and per-copy tolerance', type => {
  const row: Preset = { kind: type === 'bulkhead' ? 'BulkHead' : 'CenteringRing', manufacturer: 'Test',
    partNo: 'Repeated', description: '', mass: 0.002 };
  for (const [instanceCount, copies] of [[undefined, 1], [0, 1], [2.6, 3], [100, 64]]) {
    const node: ComponentNode = { type, instanceCount };
    expect(presetPatch(type, row, { node, presets: [row] }).overrideMass).toBeCloseTo(0.002 * copies!, 12);
    // Single parts retain the existing panel difference threshold; J5-S4's per-copy rule starts at N > 1.
    if (copies! <= 1) continue;
    expect(catalogueDifferences({ ...node, overrideMass: 0.002 * copies! * (1 + 5e-5) }, row)
      .some(d => d.key === 'overrideMass')).toBe(false);
    expect(catalogueDifferences({ ...node, overrideMass: 0.002 * copies! * 1.001 }, row)
      .some(d => d.key === 'overrideMass')).toBe(true);
  }
});

it('J5-S2 picks and recognizes the total catalogue mass of N lugs', () => {
  const node = linkedLug();
  expect(presetPatch('launchlug', lug, { node, presets: [lug] }).overrideMass).toBeCloseTo(0.006, 12);
  expect(holdsCatalogueMass(linkedLug({ overrideMass: 0.006 }), [lug])).toBe(true);
  expect(presetPatch('launchlug', { ...lug, mass: undefined }, {
    node: linkedLug({ overrideMass: 0.006 }), presets: [lug],
  })).toHaveProperty('overrideMass', undefined);
});

it('J5-S2 saves a per-lug mass with a new version and retains version-two totals', () => {
  const node = linkedLug({ overrideMass: 0.006 });
  const saved = { ...componentToPreset(node), partNo: 'Saved lug' };
  const row = csvToPresets(presetsToCsv([saved]))[0]!;
  expect(row.savedComponentVersion).toBe(3);
  expect(row.mass).toBeCloseTo(0.002, 12);
  const target = linkedLug({ instanceCount: 5 });
  expect(presetPatch('launchlug', row, { node: target, presets: [row] }).overrideMass).toBeCloseTo(0.01, 12);
  for (const version of [undefined, 2]) {
    const old = { ...row, mass: 0.006, savedComponentVersion: version };
    expect(presetPatch('launchlug', old, { node: target, presets: [old] }).overrideMass).toBeCloseTo(0.006, 12);
  }
});

it('J5-S2 count edits scale recognized catalogue mass in both directions', () => {
  const node = linkedLug({ overrideMass: 0.006 });
  expect(instanceCountPatch(node, 5, [lug])).toMatchObject({ instanceCount: 5, overrideMass: 0.01 });
  expect(instanceCountPatch(node, 1, [lug])).toMatchObject({ instanceCount: 1, overrideMass: 0.002 });
  expect(instanceCountPatch(linkedLug({ instanceCount: 1, overrideMass: 0.002 }), 3, [lug]).overrideMass).toBeCloseTo(0.006, 12);
  for (const version of [undefined, 2]) {
    const row = { ...lug, savedComponent: true, savedComponentVersion: version };
    expect(instanceCountPatch(linkedLug({ instanceCount: 1, overrideMass: 0.002 }), 3, [row])).toEqual({ instanceCount: 3 });
  }
  const row = { ...lug, savedComponent: true, savedComponentVersion: 3 };
  expect(instanceCountPatch(node, 1, [row]).overrideMass).toBeCloseTo(0.002, 12);
});

it('J5-S2 keeps typed, assembly and unavailable-catalogue masses when counts change', () => {
  for (const extra of [{ overrideMass: 0.007 }, { overrideMass: 0.006, overrideSubcomponentsMass: true },
    { overrideMass: NaN }, { overrideMass: undefined }]) {
    expect(instanceCountPatch(linkedLug(extra), 5, [lug])).toEqual({ instanceCount: 5 });
  }
  expect(() => instanceCountPatch(linkedLug({ overrideMass: 0.006 }), 5, null)).not.toThrow();
  expect(instanceCountPatch(linkedLug({ overrideMass: 0.006 }), 5, null)).toEqual({ instanceCount: 5 });
  expect(instanceCountPatch(linkedLug({ overrideMass: 0.006 }), 3, [lug])).toEqual({ instanceCount: 3 });
});

it('J5-S2 count scaling shares the bridge bounds and catalogue tolerance', () => {
  for (const [count, copies] of [[undefined, 1], [NaN, 1], [0, 1], [2.6, 3], [100, 64]]) {
    const node = linkedLug({ instanceCount: count });
    expect(presetPatch('launchlug', lug, { node, presets: [lug] }).overrideMass).toBeCloseTo(lug.mass! * copies!, 12);
  }
  const node = linkedLug({ overrideMass: 0.006 * (1 + 5e-5) });
  expect(holdsCatalogueMass(node, [lug])).toBe(true);
  expect(instanceCountPatch(node, 5, [lug]).overrideMass).toBeCloseTo(0.01 * (1 + 5e-5), 12);
  expect(instanceCountPatch(linkedLug({ overrideMass: 0.006 * 1.001 }), 5, [lug])).toEqual({ instanceCount: 5 });
});

it('J5-S2 flies the catalogue total once and keeps it through an ork round trip', async () => {
  const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
  const { engineTree } = await import('../tree/treeModel.js');
  resetEngine();
  const prior = linkedLug({ id: 'lugs', instanceSeparation: 0.1, length: 0.03, outerRadius: 0.003, thickness: 0.0005 });
  const node = { ...prior, ...presetPatch('launchlug', lug, { node: prior, presets: [lug] }) };
  const tree = { components: [{ type: 'stage' as const, children: [{ type: 'bodytube' as const,
    length: 0.5, outerRadius: 0.03, thickness: 0.001, children: [node] }] }] };
  const mass = OrkRocket.buildTree(engineTree(tree)).componentInfo('lugs').mass;
  expect(mass).toBeCloseTo(0.006, 10); // kg; an override, with 0.1 microgram absolute tolerance
  const saved = importOrk(exportOrk({ tree, name: 'Lugs' }));
  const back = saved.tree.components[0]!.children![0]!.children![0]!;
  expect(back).toMatchObject({ instanceCount: 3, instanceSeparation: 0.1, overrideMass: 0.006 });
  expect(OrkRocket.buildTree(engineTree(saved.tree)).componentInfo(back.id!).mass).toBeCloseTo(mass, 10);
});

it('J5-S2 lug differences show and apply total mass and keep the imported total', () => {
  const node = linkedLug({ overrideMass: 0.007 });
  expect(catalogueDifferences(node, lug).find(d => d.key === 'overrideMass')).toMatchObject({
    have: 0.007, want: 0.006, patch: { overrideMass: 0.006 },
  });
  const notes: string[] = [];
  applyPresetLinks([{ node, manufacturer: lug.manufacturer, partNo: lug.partNo }], [lug], notes);
  expect(notes.join(' ')).toContain('a value that disagrees');
  expect(node.overrideMass).toBe(0.007);
});

it('J5-S4 compares clustered mass per tube and applies the new total', () => {
  const row: Preset = { kind: 'BodyTube', manufacturer: 'Test', partNo: 'Tube', description: '', mass: 0.01 };
  const node: ComponentNode = { type: 'innertube', cluster: '4-ring', overrideMass: 0.04008 };
  const diff = catalogueDifferences(node, row).find(d => d.key === 'overrideMass');
  expect(diff).toMatchObject({ have: 0.04008, want: 0.04, patch: { overrideMass: 0.04 } });
  expect(catalogueDifferences({ ...node, ...diff!.patch }, row).some(d => d.key === 'overrideMass')).toBe(false);
  expect(catalogueDifferences({ ...node, overrideMass: 0.04 * (1 + 5e-5) }, row).some(d => d.key === 'overrideMass')).toBe(false);
  expect(catalogueDifferences({ ...node, overrideMass: undefined }, row).some(d => d.key === 'overrideMass')).toBe(false);
  const notes: string[] = [];
  applyPresetLinks([{ node, manufacturer: row.manufacturer, partNo: row.partNo }], [row], notes);
  expect(notes.join(' ')).toContain('a value that disagrees');
  expect(node.overrideMass).toBe(0.04008);
  expect(catalogueDifferences({ ...node, overrideSubcomponentsMass: true }, row).some(d => d.key === 'overrideMass')).toBe(false);
  const ownNotes: string[] = [];
  applyPresetLinks([{ node, manufacturer: row.manufacturer, partNo: row.partNo }], [row], ownNotes, { ownFile: true });
  expect(ownNotes).toEqual([]);
});

it('J5-S4 identifies a retired per-tube catalogue mass on a cluster', () => {
  const [key, masses] = Object.entries(retired).find(([k]) => k.startsWith('BodyTube|'))!;
  const [, manufacturer, partNo] = key.split('|');
  const row: Preset = { kind: 'BodyTube', manufacturer: manufacturer!, partNo: partNo!, description: '' };
  const node: ComponentNode = { type: 'innertube', cluster: '4-ring', overrideMass: masses[0]! * 4 };
  expect(catalogueDifferences(node, row).find(d => d.key === 'overrideMass')).toMatchObject({
    have: masses[0]! * 4, want: 'computed mass', patch: { overrideMass: undefined },
  });
  expect(catalogueDifferences({ ...node, overrideSubcomponentsMass: true }, row).some(d => d.key === 'overrideMass')).toBe(false);
  const notes: string[] = [];
  applyPresetLinks([{ node, manufacturer: manufacturer!, partNo: partNo! }], [row], notes);
  expect(notes.join(' ')).toContain('a value that disagrees');
  expect(node.overrideMass).toBe(masses[0]! * 4);
});

it('recognizes unscaled legacy retired cluster masses without reinterpreting saved My parts', () => {
  const [key, masses] = Object.entries(retired).find(([k]) => k.startsWith('BodyTube|'))!;
  const [, manufacturer, partNo] = key.split('|');
  const row: Preset = { kind: 'BodyTube', manufacturer: manufacturer!, partNo: partNo!, description: '' };
  const node: ComponentNode = { type: 'innertube', cluster: '4-ring', overrideMass: masses[0]!,
    presetManufacturer: manufacturer!, presetPartNo: partNo! };
  expect(holdsCatalogueMass(node, [row])).toBe(true);
  expect(catalogueDifferences(node, row).find(d => d.key === 'overrideMass')).toMatchObject({
    have: masses[0], want: 'computed mass', patch: { overrideMass: undefined },
  });
  expect(catalogueDifferences({ ...node, overrideSubcomponentsMass: true }, row)).toEqual([]);
  expect(catalogueDifferences(node, { ...row, savedComponent: true, savedComponentVersion: 2 })).toEqual([]);
  const notes: string[] = [];
  applyPresetLinks([{ node, manufacturer: manufacturer!, partNo: partNo! }], [row], notes);
  expect(notes.join(' ')).toContain('a value that disagrees');
  expect(node.overrideMass).toBe(masses[0]);
});

it.each(['parachute', 'streamer'] as const)('skips single-device catalogue comparisons for combined RockSim %s geometry', type => {
  const row: Preset = { kind: type === 'parachute' ? 'Parachute' : 'Streamer', manufacturer: 'Test', partNo: 'Recovery',
    description: '', mass: 0.01, diameter: 0.31, spillHoleDiameter: 0.03, cd: 1.1,
    length: 0.5, width: 0.06, lineMaterial: { name: 'Line', type: 'LINE', density: 0.0018 } };
  const fields = `<Name>Recovery</Name><PartMfg>Test</PartMfg><PartNo>Recovery</PartNo>
    <KnownMass>20</KnownMass><UseKnownMass>1</UseKnownMass><DragCoefficient>1.1</DragCoefficient>`;
  const part = type === 'parachute'
    ? `<Parachute>${fields}<ChuteCount>2</ChuteCount><Dia>300</Dia><SideCount>0</SideCount>
      <SpillHoleDia>30</SpillHoleDia><ShroudLineMassPerMM>0.0018</ShroudLineMassPerMM></Parachute>`
    : `<Streamer>${fields}<StreamerCount>2</StreamerCount><Len>500</Len><Width>50</Width></Streamer>`;
  const xml = `<RockSimDocument><DesignInformation><RocketDesign><StageCount>1</StageCount><Stage3Parts>
    <BodyTube><Name>Tube</Name><Len>500</Len><OD>60</OD><ID>58</ID><AttachedParts>${part}</AttachedParts></BodyTube>
    </Stage3Parts></RocketDesign></DesignInformation></RockSimDocument>`;
  const loaded = importRkt(xml, { presets: [row] });
  const node = loaded.tree.components[0]!.children![0]!.children![0]!;
  expect(node).toMatchObject({ type, rktRecoveryCount: 2, overrideMass: 0.02, presetPartNo: 'Recovery' });
  expect(loaded.notes.join(' ')).not.toContain('a value that disagrees');
  expect(catalogueDifferences(node, row)).toEqual([]);
  if (type === 'parachute') {
    expect(node.diameter).toBeCloseTo(0.3 * Math.sqrt(2), 12);
    expect(node.spillHoleDiameter).toBeCloseTo(0.03 * Math.sqrt(2), 12);
    expect(node.lineDensity).toBeCloseTo(0.0018 * 2, 12);
  } else expect(node.stripWidth).toBeCloseTo(0.05 * 2, 12);
  // A single recovery device must still expose real differences.
  for (const count of [undefined, 1, NaN, 1.5, 0]) {
    expect(catalogueDifferences({ ...node, rktRecoveryCount: count }, row).length).toBeGreaterThan(0);
  }
});

it.each(['parachute', 'streamer'] as const)('restores catalogue comparisons after replacing combined RockSim %s with a picked part', type => {
  const xml = `<RockSimDocument><DesignInformation><RocketDesign><StageCount>1</StageCount><Stage3Parts>
    <BodyTube><Len>500</Len><OD>60</OD><ID>58</ID><AttachedParts>${type === 'parachute'
    ? '<Parachute><ChuteCount>2</ChuteCount><Dia>300</Dia><SideCount>0</SideCount></Parachute>'
    : '<Streamer><StreamerCount>2</StreamerCount><Len>500</Len><Width>50</Width></Streamer>'}
    </AttachedParts></BodyTube></Stage3Parts></RocketDesign></DesignInformation></RockSimDocument>`;
  const loaded = importRkt(xml);
  const node = loaded.tree.components[0]!.children![0]!.children![0]!;
  expect(node.rktRecoveryCount).toBe(2);
  const catalogue: Preset = { kind: type === 'parachute' ? 'Parachute' : 'Streamer', manufacturer: 'Test',
    partNo: 'Single', description: '', mass: 0.01, diameter: 0.9144, dragCoefficient: 1.5,
    length: 0.5, width: 0.06 };
  const single: ComponentNode = { type, ...presetPatch(type, catalogue) };
  // My parts store the saved geometry, including equivalent geometry if saved
  // from a combined device, but do not store RockSim's recovery-count marker.
  const savedSingle = { ...componentToPreset(single), partNo: 'Saved single' };
  const savedCombined = { ...componentToPreset(node), partNo: 'Saved combined' };
  for (const row of [catalogue, ...csvToPresets(presetsToCsv([savedSingle, savedCombined]))]) {
    expect(row).not.toHaveProperty('rktRecoveryCount');
    const patch = presetPatch(type, row, { node, presets: [row] }, undefined, { saved: true });
    const picked = { ...node, ...patch };
    expect(patch).toHaveProperty('rktRecoveryCount', undefined);
    expect(picked.rktRecoveryCount).toBeUndefined();
    const key = type === 'parachute' ? 'diameter' : 'stripWidth';
    const rowKey = type === 'parachute' ? 'diameter' : 'width';
    expect(picked[key]).toBeCloseTo(row[rowKey] as number, 12);
    expect(catalogueDifferences({ ...picked, [key]: 0.6 }, row).map(d => d.key)).toContain(key);
    if (row === catalogue) {
      expect(picked.overrideMass).toBeCloseTo(0.01, 12);
      expect(catalogueDifferences({ ...picked, cd: undefined }, row).map(d => d.key)).toContain('cd');
    }
  }
});

it('preserves the aggregate lug mass and midpoint CG in a lossy single-part rkt round trip', async () => {
  const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
  const { engineTree } = await import('../tree/treeModel.js');
  resetEngine();
  const node = linkedLug({ id: 'lugs', overrideMass: 0.006, instanceSeparation: 0.1,
    length: 0.03, outerRadius: 0.003, thickness: 0.0005 });
  const tree = { components: [{ type: 'stage' as const, children: [{ type: 'bodytube' as const,
    length: 0.5, outerRadius: 0.03, thickness: 0.001, children: [node] }] }] };
  const rocket = OrkRocket.buildTree(engineTree(tree));
  const info = rocket.componentInfo('lugs');
  const xml = exportRkt({ tree, name: 'Lugs', compInfo: rktComponentInfo(tree, id => rocket.componentInfo(id)) });
  expect(xml.match(/<LaunchLug>/g)).toHaveLength(1);
  const loaded = importRkt(xml);
  const back = loaded.tree.components[0]!.children![0]!.children![0]!;
  expect(back.instanceCount ?? 1).toBe(1);
  expect(back.overrideMass).toBeCloseTo(info.mass, 10); // kg, aggregate override
  expect(back.overrideCGX).toBeCloseTo(info.cgX, 10); // m from component front
  const reopened = OrkRocket.buildTree(engineTree(loaded.tree)).componentInfo(back.id!);
  expect(reopened.mass).toBeCloseTo(info.mass, 10);
  expect(reopened.cgX).toBeCloseTo(info.cgX, 10);
});
