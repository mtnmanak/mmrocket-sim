import { catalogueDifferences } from './presets.js';
// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { OrkRocket, resetEngine, type ComponentNode } from '@online-openrocket/engine';
import { engineTree } from '../tree/treeModel.js';
import { kernelRecoveryCd } from '../tree/kernelDefaults.js';
import { exportRkt, importRkt, rktComponentInfo } from './rocksimFile.js';
import { checkFormatLoss } from './formatLoss.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { IMPERIAL_UNITS, INITIAL_UNITS, noticeEqual, noticeQuantity } from '../prefs/units.js';

const xml = (part: string) => `<RockSimDocument><DesignInformation><RocketDesign><Name>Counts</Name>
  <StageCount>1</StageCount><Stage3Parts><NoseCone><Name>Nose</Name><Len>100</Len><BaseDia>50</BaseDia>
  <AttachedParts>${part}</AttachedParts></NoseCone></Stage3Parts></RocketDesign></DesignInformation></RockSimDocument>`;
const all = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap(n => [n, ...all(n.children ?? [])]);
const device = (r: ReturnType<typeof importRkt>) => all(r.tree.components).find(n => n.name === 'Recovery')!;
const mass = (r: ReturnType<typeof importRkt>) => {
  resetEngine();
  return OrkRocket.buildTree(engineTree(r.tree)).componentInfo(device(r).id!).mass;
};
const saveWithComponentInfo = (r: ReturnType<typeof importRkt>) => {
  resetEngine();
  const rocket = OrkRocket.buildTree(engineTree(r.tree));
  return exportRkt({ name: r.name, tree: r.tree, compInfo: rktComponentInfo(r.tree, id => rocket.componentInfo(id)) });
};
const chute = (count: string, known = '') => `<Parachute><Name>Recovery</Name><Dia>300</Dia>
  <ChuteCount>${count}</ChuteCount><SideCount>0</SideCount><SpillHoleDia>30</SpillHoleDia><DragCoefficient>1.1</DragCoefficient>
  <DensityType>1</DensityType><Density>0.0067</Density><ShroudLineCount>6</ShroudLineCount>
  <ShroudLineLen>300</ShroudLineLen><ShroudLineMassPerMM>0.0018</ShroudLineMassPerMM>${known}</Parachute>`;

it.each([
  [chute('2'), 'ChuteCount', /Recovery.*2 canopies.*desktop OpenRocket 24\.12 opens only one/i],
  ['<Streamer><Name>Recovery</Name><Len>500</Len><Width>50</Width><StreamerCount>2</StreamerCount></Streamer>',
    'StreamerCount', /Recovery.*2 streamers.*desktop OpenRocket 24\.12 opens only one/i],
] as const)('S1b-b2 discloses the desktop recovery count loss in preview and export (%s)', (part, field, message) => {
  const { tree } = importRkt(xml(part));
  const notes: string[] = [];
  const saved = exportRkt({ name: 'Counts', tree, notes });
  const preview = checkFormatLoss('rkt', { tree, motors: {}, configs: [], activeConfigId: null,
    launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null }, flightData: {} });
  expect(saved).toContain(`<${field}>2</${field}>`);
  expect(notes).toEqual(expect.arrayContaining([expect.stringMatching(message)]));
  expect(preview.losses).toEqual(expect.arrayContaining([expect.stringMatching(message)]));
});

it('S1b-b2 counts combined devices beyond the five export examples', () => {
  const parts = Array.from({ length: 7 }, (_, i) => chute('2').replace('Recovery', `Recovery ${i + 1}`)).join('');
  const notes: string[] = [];
  exportRkt({ name: 'Counts', tree: importRkt(xml(parts)).tree, notes });
  expect(notes.filter(line => line.includes('Desktop OpenRocket 24.12 opens only one'))).toHaveLength(5);
  expect(notes).toContain('2 more devices with several canopies or streamers have the same problem.');
  expect(notes.join(' ')).not.toContain('Recovery 6');
});

it.each(['cluster', 'pod set'])('S1b-b2 counts a combined chute once when a %s emits six copies', holder => {
  const recovery: ComponentNode = { ...device(importRkt(xml(chute('2')))), id: 'main', name: 'Main' };
  const tube: ComponentNode = { type: 'bodytube', id: 'outer', length: 0.3, outerRadius: 0.05, thickness: 0.002, children: [] };
  tube.children!.push(holder === 'cluster'
    ? { type: 'innertube', id: 'cluster', length: 0.2, outerRadius: 0.01, thickness: 0.001, cluster: '6-ring', children: [recovery] }
    : { type: 'podset', id: 'pods', instanceCount: 6, radiusMethod: 'free', radiusOffset: 0.06,
      children: [{ type: 'bodytube', id: 'pod-tube', length: 0.2, outerRadius: 0.01, thickness: 0.001, children: [recovery] }] });
  const tree = { components: [{ type: 'stage' as const, id: 'stage', children: [tube] }] };
  const notes: string[] = [];
  const saved = exportRkt({ name: 'Counts', tree, notes });
  const preview = checkFormatLoss('rkt', { tree, motors: {}, configs: [], activeConfigId: null,
    launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null }, flightData: {} });
  const message = '“Main” is saved as 2 canopies. Desktop OpenRocket 24.12 opens only one of them, so the rocket comes down faster there. Check recovery there before flying.';
  expect(saved.match(/<ChuteCount>2<\/ChuteCount>/g)).toHaveLength(6);
  for (const lines of [notes, preview.losses]) {
    expect(lines.filter(line => line.includes('“Main”') && /opens only one/.test(line))).toEqual([message]);
    expect(lines.join(' ')).not.toMatch(/more (combined recovery )?devices?/);
  }
});

it('S1b-b2 counts one further distinct device after five names', () => {
  const parts = Array.from({ length: 6 }, (_, i) => chute('2').replace('Recovery', `Recovery ${i + 1}`)).join('');
  const notes: string[] = [];
  exportRkt({ name: 'Counts', tree: importRkt(xml(parts)).tree, notes });
  expect(notes).toContain('1 more device with several canopies or streamers has the same problem.');
});

it('S1b-b2 keeps two separate combined devices with the same name in the preview', () => {
  const { tree } = importRkt(xml(chute('2').repeat(2)));
  const notes: string[] = [];
  exportRkt({ name: 'Counts', tree, notes });
  const preview = checkFormatLoss('rkt', { tree, motors: {}, configs: [], activeConfigId: null,
    launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null }, flightData: {} });
  for (const lines of [notes, preview.losses]) {
    expect(lines.filter(line => line.includes('“Recovery”') && line.includes('is saved as 2 canopies'))).toHaveLength(2);
  }
});

it.each([
  { sides: undefined, areaM2: Math.PI * 0.15 ** 2 },
  { sides: 0, areaM2: Math.PI * 0.15 ** 2 },
  { sides: 4, areaM2: 0.3 ** 2 / 2 },
  { sides: 6, areaM2: 6 * Math.sqrt(3) / 4 * 0.15 ** 2 },
  { sides: 8, areaM2: 2 * Math.sqrt(2) * 0.15 ** 2 },
])('RKT-POLY-1 preserves canopy area on import and round trip (sides: $sides)', ({ sides, areaM2 }) => {
  for (const count of [1, 2]) {
    const part = chute(String(count)).replace('<SideCount>0</SideCount>', sides === undefined ? '' : `<SideCount>${sides}</SideCount>`);
    const r = importRkt(xml(part), { units: IMPERIAL_UNITS });
    const diameter = Math.sqrt(4 * areaM2 / Math.PI);
    const totalDiameter = diameter * Math.sqrt(count);
    const totalHole = 0.03 * Math.sqrt(count);
    expect.soft(device(r)['diameter']).toBeCloseTo(totalDiameter, 12);
    expect(device(r)['spillHoleDiameter']).toBeCloseTo(totalHole, 12);
    expect(device(r)['packedLength']).toBeCloseTo(0.3 * 0.025, 12);
    expect(device(r)['packedRadius']).toBeCloseTo(0.3 * 0.025, 12);
    expect(device(r)['overrideMass']).toBeUndefined();
    // The kernel weighs the nominal canopy. The vent reduces drag separately.
    const expectedMass = count * (areaM2 * 0.067 + 6 * 0.3 * 0.0018);
    expect.soft(mass(r)).toBeCloseTo(expectedMass, 10);
    const notes = r.noteTiers!.filter(n => n.kind === 'I03.polygon-canopy');
    if (sides) {
      expect(notes).toHaveLength(1);
      expect.soft(notes[0]).toMatchObject({ tier: 'information' });
      expect.soft(notes[0]!.text).toContain(`“Recovery”: the file gives this canopy ${sides} sides across ${noticeQuantity('length', 0.3, IMPERIAL_UNITS)}`);
      expect.soft(notes[0]!.text).toContain(`round canopy of ${noticeQuantity('length', diameter, IMPERIAL_UNITS)} with the same area`);
    } else {
      expect(notes).toHaveLength(0);
    }
    const saved = saveWithComponentInfo(r);
    expect.soft(saved).toContain('<SideCount>0</SideCount>');
    const reopened = importRkt(saved);
    expect.soft(device(reopened)['diameter']).toBeCloseTo(totalDiameter, 12);
    expect(device(reopened)['spillHoleDiameter']).toBeCloseTo(totalHole, 12);
    expect(device(reopened)['rktRecoveryCount']).toBe(count > 1 ? count : undefined);
    expect(reopened.noteTiers!.some(n => n.kind === 'I03.polygon-canopy')).toBe(false);
  }
});

it.each(['', '<Dia>0</Dia>', '<Dia>wide</Dia>'])('RKT-POLY-1 says nothing about sides across an unknown diameter (%s)', dia => {
  const r = importRkt(xml(chute('1').replace('<SideCount>0</SideCount>', '<SideCount>6</SideCount>').replace(/<Dia>[^<]*<\/Dia>/, dia)));
  expect(r.noteTiers!.some(n => n.kind === 'I03.polygon-canopy')).toBe(false);
  expect(r.notes.join(' ')).not.toContain('NaN');
});

it.each([0, 30])('RKT-POLY-1 keeps known mass and area through a catalogue link (hole: %i mm)', hole => {
  const part = chute('2', '<KnownMass>20</KnownMass><UseKnownMass>1</UseKnownMass><PartMfg>Test</PartMfg><PartNo>Canopy</PartNo>')
    .replace('<SideCount>0</SideCount>', '<SideCount>4</SideCount>')
    .replace('<SpillHoleDia>30</SpillHoleDia>', `<SpillHoleDia>${hole}</SpillHoleDia>`)
    .replace('<DragCoefficient>1.1</DragCoefficient>', '<DragCoefficient>0.75</DragCoefficient>');
  const r = importRkt(xml(part), { presets: [{
    kind: 'Parachute', manufacturer: 'Test', partNo: 'Canopy', description: '', diameter: 0.5,
    spillHoleDiameter: 0.06, dragCoefficient: 1.4, mass: 0.04,
  }] });
  expect(device(r)).toMatchObject({ presetPartNo: 'Canopy', overrideMass: 0.02 });
  expect(device(r)['cd']).toBe(hole ? undefined : 1.4);
  expect(device(r)['diameter']).toBeCloseTo(0.6 / Math.sqrt(Math.PI), 12);
  expect(device(r)['spillHoleDiameter']).toBeCloseTo((hole ? hole / 1000 : 0.06) * Math.sqrt(2), 12);
});

it('RKT-POLY-1 counts the canopy as the catalogue part it names, measured across the corners', () => {
  const part = (dia: number) => chute('1', '<PartMfg>Test</PartMfg><PartNo>Canopy</PartNo>')
    .replace('<SideCount>0</SideCount>', '<SideCount>6</SideCount>').replace(/<Dia>[^<]*<\/Dia>/, `<Dia>${dia}</Dia>`)
    .replace('<SpillHoleDia>30</SpillHoleDia>', '<SpillHoleDia>0</SpillHoleDia>');
  const row = (sides?: number) => ({ kind: 'Parachute', manufacturer: 'Test', partNo: 'Canopy', description: '', diameter: 0.3, ...(sides ? { sides } : {}) });
  const differs = (dia: number, sides?: number) => {
    const r = importRkt(xml(part(dia)), { presets: [row(sides)] });
    expect(device(r)['presetPartNo']).toBe('Canopy');
    return { note: r.notes.some(n => /disagrees? with (its|their) catalogue row/.test(n) && n.includes('diameter')),
      mark: catalogueDifferences(device(r), row(sides)).some(d => d.key === 'diameter') };
  };
  expect(differs(300, 6)).toEqual({ note: false, mark: false });
  // Another size, another number of sides, or a round row: a difference, as before.
  expect(differs(360, 6)).toEqual({ note: true, mark: true });
  expect(differs(300, 4)).toEqual({ note: true, mark: true });
  expect(differs(300)).toEqual({ note: true, mark: true });
});

it('RKT-POLY-1 distinguishes different canopy areas when comparing cluster children', () => {
  const tubes = [4, 6].map((sides, i) => `<BodyTube><Name>Tube ${i}</Name><IsInsideTube>1</IsInsideTube>
    <Len>100</Len><OD>24</OD><ID>22</ID><RadialLoc>12</RadialLoc><RadialAngle>${i * Math.PI}</RadialAngle>
    <AttachedParts>${chute('1').replace('<SideCount>0</SideCount>', `<SideCount>${sides}</SideCount>`)}</AttachedParts></BodyTube>`).join('');
  const r = importRkt(xml(tubes));
  expect(all(r.tree.components).filter(n => n.type === 'parachute')).toHaveLength(2);
});

describe('row 132 recovery CalcMass plausibility', () => {
  const part = (type: 'parachute' | 'streamer', count: number, fields = '') => type === 'parachute'
    ? chute(String(count), fields).replace('<DensityType>1', '<DensityType>0')
      .replace('<Density>0.0067</Density>', '<Density>67</Density><Thickness>1</Thickness>')
    : `<Streamer><Name>Recovery</Name><Len>500</Len><Width>50</Width><StreamerCount>${count}</StreamerCount>
      <DensityType>0</DensityType><Density>67</Density><Thickness>1</Thickness>${fields}</Streamer>`;
  const cautions = (r: ReturnType<typeof importRkt>) => r.noteTiers?.filter(n => n.kind === 'I18.recovery-mass-pinned') ?? [];

  it.each(['parachute', 'streamer'] as const)('warns for a %s below one tenth, while retaining the flown mass', type => {
    const estimate = mass(importRkt(xml(part(type, 2))));
    const boundary = 0.1 * estimate;
    const tie = boundary - 0.5e-12;
    expect(tie).toBeLessThan(boundary);
    expect(noticeEqual(tie, boundary)).toBe(true);
    const cases = [
      [estimate / 20, 1], [boundary - 2e-12, 1], [tie, 0], [boundary, 0],
      [boundary + 2e-12, 0], [estimate / 2, 0], [estimate, 0], [estimate * 2, 0],
    ] as const;
    for (const [pinned, warningCount] of cases) {
      const r = importRkt(xml(part(type, 2, `<CalcMass>${pinned * 1000}</CalcMass>`)));
      expect(cautions(r), `pin ${pinned}, boundary ${boundary}`).toHaveLength(warningCount);
      if (pinned === boundary - 2e-12) expect(cautions(r)[0]!.text).toContain('is just below');
      expect(device(r)['overrideMass']).toBeCloseTo(pinned, 12);
      // Absolute tolerance 1e-12 kg accommodates kernel last-bit differences.
      expect(mass(r)).toBeCloseTo(pinned, 12);
    }
  }, 60_000);

  it.each([INITIAL_UNITS, IMPERIAL_UNITS])('names every affected device in one Caution using the selected mass unit (%j)', units => {
    const estimate = mass(importRkt(xml(part('parachute', 2))));
    const pinned = estimate / 20;
    const first = part('parachute', 2, `<CalcMass>${pinned * 1000}</CalcMass>`).replace('Recovery', 'First&#10;canopies');
    const second = first.replace('First&#10;canopies', 'Second canopies');
    const r = importRkt(xml(first + second), { units });
    const notes = cautions(r);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.tier).toBe('caution');
    const text = notes[0]!.text;
    expect(text).toContain('Firstcanopies'); // noteField removes the file's newline.
    expect(text).toContain('Second canopies');
    expect(text).not.toContain('\n');
    expect(text).toContain(noticeQuantity('mass', pinned, units, { against: 0.1 * estimate }));
    expect(text).toContain(noticeQuantity('mass', estimate, units));
    expect(text).toContain("mass pinned from RockSim's CalcMass for 2 canopies");
    expect(text).toContain('clear Mass under Overrides');
    expect(text).not.toContain('**');
  }, 60_000);

  it.each(['parachute', 'streamer'] as const)('does not warn for count-1 or measured %s masses', type => {
    const control = importRkt(xml(part(type, 2, '<CalcMass>0.001</CalcMass>')));
    expect(cautions(control)).toHaveLength(1);
    const single = importRkt(xml(part(type, 1, '<CalcMass>0.001</CalcMass>')));
    expect(device(single)['overrideMass']).toBeUndefined();
    expect(cautions(single)).toHaveLength(0);
    const measured = importRkt(xml(part(type, 2, '<CalcMass>0.001</CalcMass><KnownMass>0.001</KnownMass><UseKnownMass>1</UseKnownMass>')));
    expect(device(measured)['overrideMass']).toBeCloseTo(0.000001, 12);
    expect(cautions(measured)).toHaveLength(0);
  }, 60_000);

  it('compares the corrected surface-density total with all canopies, rather than the source CalcMass alone', () => {
    const r = importRkt(xml(chute('2', '<CalcMass>0.001</CalcMass>')));
    expect(device(r)['overrideMass']).toBeGreaterThan(0.001);
    expect(cautions(r)).toHaveLength(0);
    // A line-heavy surface-density device can still have a too-light total.
    const surface = (fields = '') => chute('2', fields).replace('<Density>0.0067</Density>', '<Density>0.000001</Density>');
    const estimate = mass(importRkt(xml(surface())));
    const addedFabric = Math.PI * (0.15 ** 2 - 0.015 ** 2) * 0.00001;
    const pinned = estimate / 20;
    const calc = pinned - addedFabric;
    expect(calc).toBeGreaterThan(0);
    const light = importRkt(xml(surface(`<CalcMass>${calc * 1000}</CalcMass>`)));
    expect(device(light)['overrideMass']).toBeCloseTo(pinned, 12);
    expect(mass(light)).toBeCloseTo(pinned, 12);
    expect(cautions(light)).toHaveLength(1);
    const text = cautions(light)[0]!.text;
    expect(text).toContain(`mass pinned from RockSim's CalcMass for 2 canopies is ${noticeQuantity('mass', pinned, INITIAL_UNITS, { against: 0.1 * estimate })}`);
    expect(text).not.toContain('RockSim recorded');
  }, 60_000);

  const located = (atMm: number, fields: string) => `<RockSimDocument><DesignInformation><RocketDesign><Name>Placement</Name>
    <StageCount>1</StageCount><Stage3Parts><BodyTube><Name>Body</Name><Len>1000</Len><OD>50</OD><ID>48</ID>
    <DensityType>0</DensityType><Density>680</Density><AttachedParts>
    ${part('parachute', 2, `<Xb>${atMm}</Xb><LocationMode>0</LocationMode>${fields}`)}
    </AttachedParts></BodyTube></Stage3Parts></RocketDesign></DesignInformation></RockSimDocument>`;

  it.each([25, 900])('states both CG cases for a device at %i mm, because the motor is not known at import', atMm => {
    // Closure review r2: the direction against an unloaded CG can be the
    // reverse of the loaded one, so the Caution names no single direction.
    const estimate = mass(importRkt(located(atMm, '')));
    const r = importRkt(located(atMm, `<CalcMass>${estimate / 20 * 1000}</CalcMass>`));
    expect(cautions(r)).toHaveLength(1);
    const text = cautions(r)[0]!.text;
    expect(text).toContain('for a device ahead of the CG with the motor loaded, the CG sits too far aft and the shown stability margin is smaller than the rocket really has');
    expect(text).toContain('for a device behind it, the CG sits too far forward and the margin shown is larger than the rocket really has');
    expect(text).not.toContain('CG sits further');
    expect(text).not.toContain('may be wrong');
  }, 60_000);

  it('keeps an existing engine handle usable while calculating the diagnostic mass', () => {
    const r = importRkt(xml(part('parachute', 2)));
    resetEngine();
    const rocket = OrkRocket.buildTree(engineTree(r.tree));
    const before = rocket.componentInfo(device(r).id!).mass;
    const imported = importRkt(xml(part('parachute', 2, `<CalcMass>${before / 20 * 1000}</CalcMass>`)));
    expect(cautions(imported)).toHaveLength(1);
    expect(rocket.componentInfo(device(r).id!).mass).toBeCloseTo(before, 12);
  }, 60_000);
});

describe('RockSim recovery counts', () => {
  it.each([2, 3])('C-F3-3 imports %i canopies at equal area and computes all fabric and lines', count => {
    const single = importRkt(xml(chute('1')));
    const r = importRkt(xml(chute(String(count))));
    expect(device(r)['diameter']).toBeCloseTo(0.3 * Math.sqrt(count), 12);
    expect(device(r)['spillHoleDiameter']).toBeCloseTo(0.03 * Math.sqrt(count), 12);
    expect(device(r)['cd']).toBe(1.1);
    expect(device(r)['packedRadius']).toBe(device(single)['packedRadius']);
    expect(device(r)['packedLength']).toBe(device(single)['packedLength']);
    expect(device(r)['overrideMass']).toBeUndefined();
    expect(mass(r)).toBeCloseTo(count * mass(single), 12);
    const edited = structuredClone(r);
    device(edited)['diameter'] = 0.6 * Math.sqrt(count);
    expect(mass(edited) - mass(r)).toBeCloseTo(3 * count * Math.PI * 0.15 ** 2 * (device(single)['surfaceDensity'] as number), 12);
    expect(r.notes.join('\n')).toMatch(new RegExp(`${count} × 300 mm`));
    expect(r.notes.join('\n')).toMatch(/equivalent.*mm/);
    const saved = exportRkt({ name: r.name, tree: r.tree });
    expect(saved).toContain(`<ChuteCount>${count}</ChuteCount>`);
    const reopened = importRkt(saved);
    for (const field of ['diameter', 'spillHoleDiameter', 'packedRadius', 'packedLength', 'cd']) {
      expect(device(reopened)[field]).toBeCloseTo(device(r)[field] as number, 12);
    }
    expect(mass(reopened)).toBeCloseTo(mass(r), 12);
    const preview = checkFormatLoss('rkt', { tree: r.tree, motors: {}, configs: [], activeConfigId: null,
      launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null }, flightData: {} });
    expect(preview.losses.join('\n')).not.toMatch(/Packed recovery dimensions/);
  });

  it.each([0, 24])('retains a stated total known mass %i g without multiplying it by the count', known => {
    const r = importRkt(xml(chute('2', `<CalcMass>25.7</CalcMass><KnownMass>${known}</KnownMass><UseKnownMass>1</UseKnownMass>`)));
    expect(device(r)['diameter']).toBeCloseTo(0.3 * Math.sqrt(2), 12);
    expect(device(r)['overrideMass']).toBeCloseTo(known / 1000, 12);
    expect(mass(r)).toBeCloseTo(known / 1000, 12);
    expect(r.notes.join('\n')).not.toContain("mass override set to RockSim's stated");
  });

  it.each([undefined, IMPERIAL_UNITS])('adds the missing surface-density fabric to CalcMass for multiple canopies (%j)', units => {
    const r = importRkt(xml(chute('2', '<CalcMass>25.7</CalcMass><KnownMass>99</KnownMass><UseKnownCG>0</UseKnownCG>')), { units });
    const total = 0.0257 + Math.PI * (0.15 ** 2 - 0.015 ** 2) * 0.067;
    expect(device(r)['overrideMass']).toBeCloseTo(total, 12);
    expect(mass(r)).toBeCloseTo(total, 12);
    const note = r.notes.find(n => n.includes('equivalent'))!;
    expect(note).toContain('mass override set to');
    expect(note).toContain(units ? '0.907 oz (25.7 g)' : '25.7 g (0.907 oz)');
    expect(note).toContain('for all 2 canopies');
    expect(note).toContain('counts the canopy fabric once');
    const edited = structuredClone(r);
    device(edited)['diameter'] = 0.6 * Math.sqrt(2);
    expect(mass(edited)).toBeCloseTo(mass(r), 12);
    delete device(edited)['overrideMass'];
    expect(mass(edited)).toBeGreaterThan(mass(r));
    const reopened = importRkt(saveWithComponentInfo(r));
    expect(device(reopened)['overrideMass']).toBeCloseTo(total, 12);
    expect(mass(reopened)).toBeCloseTo(mass(r), 12);
  });

  it.each([
    { name: 'Altaira', count: 3, dia: 710.764, hole: 0, type: 1, density: 0.006685, calc: 25.7308, total: 69.60145796576116 },
    { name: 'Defender', count: 2, dia: 304.8, hole: 0, type: 0, density: 924.265, calc: 3.48429, total: 3.48429 },
    { name: 'LifeProof without known mass', count: 2, dia: 609.6, hole: 101.6, type: 1, density: 0.006685, calc: 26.6016, total: 42.19515524211853 },
  ])('uses the file geometry and density for $name', ({ count, dia, hole, type, density, calc, total }) => {
    const r = importRkt(xml(`<Parachute><Name>Recovery</Name><Dia>${dia}</Dia><SpillHoleDia>${hole}</SpillHoleDia>
      <SideCount>6</SideCount><ChuteCount>${count}</ChuteCount><DensityType>${type}</DensityType>
      <Density>${density}</Density><CalcMass>${calc}</CalcMass></Parachute>`));
    // Source decimal precision, not a pinned kernel floating-point result.
    expect((device(r)['overrideMass'] as number) * 1000).toBeCloseTo(total, 8);
    expect(mass(r) * 1000).toBeCloseTo(total, 8);
  });

  it.each(['<DensityType>2</DensityType>', '<DensityType>NaN</DensityType>', '<DensityType>1.5</DensityType>',
    '<Density>NaN</Density>', '<Density>-1</Density>', '<Density>1e999</Density>', 'missing density', 'missing type'])(
    'keeps the N-material fallback unpinned for %s', invalid => {
    let part = chute('2', '<CalcMass>25.7</CalcMass>');
    if (invalid === 'missing density') part = part.replace('<Density>0.0067</Density>', '');
    else if (invalid === 'missing type') part = part.replace('<DensityType>1</DensityType>', '');
    else part = part.replace(invalid.startsWith('<DensityType>') ? /<DensityType>.*?<\/DensityType>/ : /<Density>.*?<\/Density>/, invalid);
    const r = importRkt(xml(part));
    expect(device(r)['overrideMass']).toBeUndefined();
    const single = importRkt(xml(part.replace('<ChuteCount>2', '<ChuteCount>1')));
    expect(mass(r)).toBeCloseTo(2 * mass(single), 12);
  });

  it.each([['parachute', false], ['parachute', true], ['streamer', false], ['streamer', true]] as const)(
    'keeps an unpinned %s unpinned when saved with app component info (known CG: %s)', (type, knownCG) => {
    const r = importRkt(xml(type === 'parachute' ? chute('2') : '<Streamer><Name>Recovery</Name><Len>500</Len><Width>50</Width><StreamerCount>2</StreamerCount></Streamer>'));
    if (knownCG) device(r)['overrideCGX'] = 0.02;
    const saved = saveWithComponentInfo(r);
    const reopened = importRkt(saved);
    expect(device(reopened)['overrideMass']).toBeUndefined();
    expect(device(reopened)['overrideCGX']).toBe(knownCG ? 0.02 : undefined);
    expect(mass(reopened)).toBeCloseTo(mass(r), 12);
    expect(reopened.notes.join('\n')).not.toContain("RockSim's");
    device(reopened)[type === 'parachute' ? 'diameter' : 'stripWidth'] = 0.8;
    expect(mass(reopened)).toBeGreaterThan(mass(r));
  });

  it.each(['<SideCount>2</SideCount>', '<SideCount>6.5</SideCount>', '<SideCount>NaN</SideCount>',
    '<Dia>0</Dia>', '<SpillHoleDia>-30</SpillHoleDia>', '<SpillHoleDia>400</SpillHoleDia>'])(
    'does not invent a stated mass from unusable surface geometry: %s', invalid => {
    const tag = invalid.slice(1, invalid.indexOf('>'));
    const part = chute('2', '<CalcMass>25.7</CalcMass>').replace(new RegExp(`<${tag}>.*?</${tag}>`), invalid);
    expect(device(importRkt(xml(part)))['overrideMass']).toBeUndefined();
  });

  it.each(['', '<CalcMass>0</CalcMass>', '<CalcMass>-1</CalcMass>', '<CalcMass>NaN</CalcMass>',
    '<CalcMass>Infinity</CalcMass>', '<CalcMass>1e999</CalcMass>'])('falls back to all fabric and lines with no usable total: %s', calc => {
    const single = importRkt(xml(chute('1')));
    const r = importRkt(xml(chute('2', calc)));
    expect(device(r)['overrideMass']).toBeUndefined();
    expect(mass(r)).toBeCloseTo(2 * mass(single), 12);
    expect(r.notes.join('\n')).not.toContain("mass override set to RockSim's stated");
  });

  it('leaves count-1 computed mass editable even when CalcMass is present', () => {
    const single = importRkt(xml(chute('1')));
    const r = importRkt(xml(chute('1', '<CalcMass>25.7</CalcMass>')));
    expect(device(r)['overrideMass']).toBeUndefined();
    expect(mass(r)).toBeCloseTo(mass(single), 12);
    device(r)['diameter'] = 0.6;
    expect(mass(r)).toBeGreaterThan(mass(single));
    expect(r.notes.join('\n')).not.toContain('equivalent');
  });

  it('uses a stated total for multiple streamers and preserves it on reopen', () => {
    const r = importRkt(xml('<Streamer><Name>Recovery</Name><Len>500</Len><Width>50</Width>'
      + '<StreamerCount>2</StreamerCount><DensityType>0</DensityType><Density>67</Density><Thickness>1</Thickness><CalcMass>12.3</CalcMass></Streamer>'));
    expect(device(r)['stripWidth']).toBeCloseTo(0.1, 12);
    expect(device(r)['overrideMass']).toBeCloseTo(0.0123, 12);
    expect(mass(r)).toBeCloseTo(0.0123, 12);
    expect(r.notes.join('\n')).toContain("mass override set to RockSim's stated 12.3 g (0.434 oz) for all 2 streamers");
    expect(mass(importRkt(saveWithComponentInfo(r)))).toBeCloseTo(mass(r), 12);
  });

  it.each([[10, 20], [20, 10], [10, 10]])('compares total recovery masses before merging cluster tubes %j', (...totals) => {
    const tubes = totals.map((total, i) => `<BodyTube><Name>Tube ${i}</Name><IsInsideTube>1</IsInsideTube>
      <Len>100</Len><OD>24</OD><ID>22</ID><RadialLoc>12</RadialLoc><RadialAngle>${i * Math.PI}</RadialAngle>
      <AttachedParts>${chute('2', `<CalcMass>${total}</CalcMass>`)}</AttachedParts></BodyTube>`).join('');
    const r = importRkt(xml(tubes));
    const survivors = all(r.tree.components).filter(n => n.type === 'parachute');
    expect(survivors).toHaveLength(totals[0] === totals[1] ? 1 : 2);
    survivors.forEach((n, i) => expect(n['overrideMass']).toBeCloseTo(totals[i]! / 1000 + Math.PI * (0.15 ** 2 - 0.015 ** 2) * 0.067, 12));
    expect(r.notes.filter(n => n.includes('mass override set to'))).toHaveLength(survivors.length);
    const reopened = importRkt(saveWithComponentInfo(r));
    expect(all(reopened.tree.components).filter(n => n.type === 'parachute').map(n => n['overrideMass']))
      .toEqual(survivors.map(n => n['overrideMass']));
  });

  it('computes all default-material fabric and lines without adding an override', () => {
    const part = (count: number) => `<Parachute><Name>Recovery</Name><Dia>300</Dia><ChuteCount>${count}</ChuteCount></Parachute>`;
    const single = importRkt(xml(part(1)));
    const r = importRkt(xml(part(2)));
    expect(device(r)['diameter']).toBeCloseTo(0.3 * Math.sqrt(2), 12);
    expect(device(r)['overrideMass']).toBeUndefined();
    expect(mass(r)).toBeCloseTo(2 * mass(single), 12);
  });

  it.each(['0', '-2', '2.5', '9007199254740992'])('names an invalid recovery count %s and keeps one canopy', count => {
    const r = importRkt(xml(chute(count)));
    expect(device(r)['diameter']).toBe(0.3);
    expect(r.noteTiers).toContainEqual(expect.objectContaining({ tier: 'caution', text: expect.stringContaining(`ChuteCount ${count}`) }));
  });

  it('handles the sibling StreamerCount at equal total area with all material mass and unchanged Cd', () => {
    const part = (count: number) => `<Streamer><Name>Recovery</Name><Len>500</Len><Width>50</Width>
      <StreamerCount>${count}</StreamerCount><DensityType>1</DensityType><Density>0.0067</Density></Streamer>`;
    const single = importRkt(xml(part(1)));
    const r = importRkt(xml(part(3)));
    expect(device(r)['stripWidth']).toBeCloseTo(0.15, 12);
    expect(device(r)['stripLength']).toBe(0.5);
    expect(kernelRecoveryCd(device(r))).toBeCloseTo(kernelRecoveryCd(device(single)), 12);
    expect(device(r)['overrideMass']).toBeUndefined();
    expect(mass(r)).toBeCloseTo(3 * mass(single), 12);
    expect(r.notes.join('\n')).toMatch(/3 streamers.*equivalent/);
    const reopened = importRkt(exportRkt({ name: r.name, tree: r.tree }));
    expect(device(reopened)['stripWidth']).toBeCloseTo(0.15, 12);
    expect(mass(reopened)).toBeCloseTo(mass(r), 12);
    expect(kernelRecoveryCd(device(reopened))).toBeCloseTo(kernelRecoveryCd(device(r)), 12);
  });

  it('keeps count conversion from bypassing shroud-line count repairs', () => {
    const source = chute('2').replace('<ShroudLineCount>6', '<ShroudLineCount>1000000');
    const single = importRkt(xml(source.replace('<ChuteCount>2', '<ChuteCount>1')));
    expect(mass(importRkt(xml(source)))).toBeCloseTo(2 * mass(single), 12);
  });

  it.each([[1, 2], [2, 1], [2, 2]])('keeps cluster recovery counts in source order %j', (...counts) => {
    const tubes = counts.map((count, i) => `<BodyTube><Name>Tube ${i}</Name><IsInsideTube>1</IsInsideTube>
      <Len>100</Len><OD>24</OD><ID>22</ID><RadialLoc>12</RadialLoc><RadialAngle>${i * Math.PI}</RadialAngle>
      <AttachedParts>${chute(String(count))}</AttachedParts></BodyTube>`).join('');
    const r = importRkt(xml(tubes));
    const survivors = all(r.tree.components).filter(n => n.type === 'parachute');
    expect(survivors).toHaveLength(counts[0] === counts[1] ? 1 : 2);
    survivors.forEach((n, i) => expect(n['diameter']).toBeCloseTo(0.3 * Math.sqrt(counts[i]!), 12));
    const saved = exportRkt({ name: r.name, tree: r.tree });
    const reopened = importRkt(saved);
    const again = all(reopened.tree.components).filter(n => n.type === 'parachute');
    expect(again.map(n => n['diameter'])).toEqual(survivors.map(n => n['diameter']));
    expect([...saved.matchAll(/<ChuteCount>(\d+)<\/ChuteCount>/g)].map(m => Number(m[1]))).toEqual(counts);
    expect(r.notes.filter(n => n.includes('equivalent'))).toHaveLength(survivors.filter(n => n['rktRecoveryCount']).length);
  });

  it.each([[1, 2], [2, 1]])('keeps asymmetric streamer clusters in source order %j', (...counts) => {
    const tubes = counts.map((count, i) => `<BodyTube><IsInsideTube>1</IsInsideTube><Len>100</Len><OD>24</OD><ID>22</ID>
      <RadialLoc>12</RadialLoc><RadialAngle>${i * Math.PI}</RadialAngle><AttachedParts>
      <Streamer><Len>500</Len><Width>50</Width><StreamerCount>${count}</StreamerCount></Streamer>
      </AttachedParts></BodyTube>`).join('');
    const r = importRkt(xml(tubes));
    const widths = (result: ReturnType<typeof importRkt>) => all(result.tree.components)
      .filter(n => n.type === 'streamer').map(n => n['stripWidth']);
    expect(widths(r)).toEqual(counts.map(count => 0.05 * count));
    expect(widths(importRkt(exportRkt({ name: r.name, tree: r.tree })))).toEqual(widths(r));
  });

  it('rounds recovery notes in the selected units without floating point residue', () => {
    const source = xml(chute('2') + `<Streamer><Name>Strip</Name><Len>914.4</Len><Width>50.00000000000001</Width>
      <StreamerCount>3</StreamerCount></Streamer>`);
    for (const units of [undefined, IMPERIAL_UNITS]) {
      const r = importRkt(source, { units });
      const notes = r.notes.filter(n => n.includes('equivalent'));
      expect(notes).toHaveLength(2);
      notes.forEach(note => {
        expect(note).not.toMatch(/000000000000/);
        expect(note).toContain(units ? 'in (' : 'mm (');
      });
      expect(notes[1]).toContain(units ? '5.906 in (150 mm)' : '150 mm (5.906 in)');
    }
  });

  it('starts the equivalent-device note at count 2 and preserves the count-1 writer shape', () => {
    const single = importRkt(xml(chute('1') + '<Streamer><Len>500</Len><Width>50</Width><StreamerCount>1</StreamerCount></Streamer>'));
    expect(single.notes.join('\n')).not.toContain('equivalent');
    const saved = exportRkt({ name: single.name, tree: single.tree });
    expect(saved).toContain('<ChuteCount>1</ChuteCount>');
    expect(saved).not.toContain('<StreamerCount>');
    expect(importRkt(xml(chute('2'))).notes.join('\n')).toContain('2 × 300 mm (11.811 in)');
  });

  it('refuses a sibling EngineCount loadout it cannot place instead of silently flying one engine', () => {
    const source = xml('').replaceAll('NoseCone', 'BodyTube').replaceAll('BaseDia', 'OD')
      .replace('<Len>100</Len>', '<Len>100</Len><ID>48</ID><SerialNo>7</SerialNo><IsMotorMount>1</IsMotorMount>')
      .replace('</Stage3Parts>', `</Stage3Parts><SimulationResultsList><SimulationResults><Stage3Engines><EngineSet>
        <EngineCode>C6</EngineCode><EngineMfg>Estes</EngineMfg><EngineCount>2</EngineCount><MountSerialNo>7</MountSerialNo>
        </EngineSet></Stage3Engines></SimulationResults></SimulationResultsList>`);
    const r = importRkt(source);
    expect(r.configs[0]!.motorLoadoutRefusal).toMatch(/EngineCount.*2/);
    expect(r.configs[0]!.motors).toEqual({});
    expect(r.noteTiers).toContainEqual(expect.objectContaining({ tier: 'caution', text: expect.stringMatching(/EngineCount.*2/) }));
  });
});
