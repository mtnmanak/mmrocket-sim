// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { ComponentInfo, ComponentNode, RocketTree } from '@online-openrocket/engine';
import { strFromU8, unzipSync } from 'fflate';
import { componentCsv, componentTable } from './componentTable.js';
import { INITIAL_UNITS, IMPERIAL_UNITS } from '../prefs/units.js';
import { importRkt } from './rocksimFile.js';
import { tableToXlsx } from './xlsx.js';
import { resolveFlightState } from './flightState.js';

const tree: RocketTree = {
  name: 'Test Rocket',
  components: [{
    type: 'stage', id: 's', name: 'Sustainer',
    children: [
      {
        type: 'nosecone', id: 'n', name: 'Nose', length: 0.07, aftRadius: 0.012,
        thickness: 0.002, shape: 'haack', shapeParameter: 1 / 3, materialName: 'Fiberglass',
      } as ComponentNode,
      {
        type: 'bodytube', id: 'b', name: 'Airframe', length: 0.3, outerRadius: 0.012,
        children: [
          { type: 'parachute', id: 'p', name: 'Main, 30"', diameter: 0.76 } as ComponentNode,
        ],
      } as ComponentNode,
    ],
  } as ComponentNode],
};

const infoFor = (id: string): ComponentInfo | null => (id === 'n' ? {
  length: 0.07, mass: 0.05, sectionMass: 0.05, cgX: 0.045, positionX: 0,
} as ComponentInfo : null);

const prefs = { units: INITIAL_UNITS, radiusMode: 'diameter' as const };

describe('componentTable', () => {
  it.each(['stage', 'parallelstage', 'podset'] as const)('S7c-b3 leaves the placeholder CG blank for a %s', type => {
    const assembly: ComponentNode = { type, id: 'a', name: 'Assembly', overrideMass: 0.2 };
    const design = { components: type === 'stage' ? [assembly] : [{ type: 'stage', children: [assembly] } as ComponentNode] };
    const read = () => ({ ...infoFor('n')!, cgX: 0 });
    const table = componentTable(design, prefs, read);
    const cg = table.headers.indexOf('CG (mm from component front)');
    expect(table.rows.find(row => row[0] === 'Assembly')?.[cg]).toBe('');
    assembly['overrideCGX'] = 0;
    expect(componentTable(design, prefs, read).rows.find(row => row[0] === 'Assembly')?.[cg]).toBe(0);
  });
  it('Dec21:S7c-b2 identifies additive stage overrides in the existing stage row in CSV and XLSX', () => {
    const stage = { ...tree.components[0]!, overrideMass: 0.2 };
    const table = componentTable({ ...tree, components: [stage] }, prefs, id =>
      id === stage.id ? { ...infoFor('n')!, mass: 0.2, sectionMass: 0.25 } : infoFor(id));
    const sut = table.rows.filter(row => row[0] === 'Sustainer');
    expect(sut).toHaveLength(1);
    expect(sut[0]![table.headers.indexOf('Mass (g)')]).toBe(200);
    expect(sut[0]![table.headers.indexOf('Mass scope')]).toBe('Stage override adds to its contents');
    expect(componentCsv(table)).toContain('Stage override adds to its contents');
    const workbook = unzipSync(tableToXlsx(table.headers, table.rows, 'Components'));
    expect(strFromU8(workbook['xl/worksheets/sheet1.xml']!)).toContain('Stage override adds to its contents');
  });
  it.each([
    [false, 'Stage override adds to its contents'],
    [true, 'Override includes everything inside'],
  ])('Dec21:S7c-b2 gives a strap-on override its own scope (replacement %s)', (overrideSubcomponentsMass, scope) => {
    const booster: ComponentNode = { type: 'parallelstage', id: 'b1', name: 'Strap-on',
      overrideMass: 0.2, overrideSubcomponentsMass };
    const table = componentTable({ components: [{ type: 'stage', id: 's', children: [booster] }] }, prefs);
    const row = table.rows.find(row => row[0] === 'Strap-on');
    expect(row?.[table.headers.indexOf('Mass scope')]).toBe(scope);
    const covered = componentTable({ components: [{ type: 'stage', id: 's', name: 'Weighed stage',
      overrideMass: 0.5, overrideSubcomponentsMass: true, children: [booster] }] }, prefs);
    const coveredRow = covered.rows.find(row => row[0] === 'Strap-on');
    expect(coveredRow?.[covered.headers.indexOf('Mass scope')]).toBe(`Already counted in Weighed stage. ${scope}`);
  });
  it('Dec21:S7c-b1 exports the projected flight settings and identifies the differing own settings', () => {
    const input: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'parachute', id: 'p', name: 'Main', deployEvent: 'altitude', deployAltitude: 91.44 },
      { type: 'parallelstage', id: 'b', name: 'Booster', separationEvent: 'altitudedescending', separationAltitude: 100 },
      { type: 'streamer', id: 's', name: 'Streamer', deployEvent: 'apogee' },
      { type: 'streamer', id: 'off', name: 'Disabled', deployEvent: 'never', deployDelay: 1 },
    ] }, { type: 'stage', id: 'lower', name: 'Lower stage', overrideMass: 0.1, overrideSubcomponentsMass: true,
      separationEvent: 'ejection', separationDelay: 3, separationAltitude: 150 }] };
    const flight = resolveFlightState(input, [], null, {
      deployments: { p: { deployEvent: 'ejection', deployDelay: 0.5, deployAltitude: 91.44 } },
      separations: {
        b: { separationEvent: 'ejection', separationDelay: 1, separationAltitude: 100 },
        lower: { separationEvent: 'burnout', separationDelay: 1, separationAltitude: 150 },
      },
    }, {});
    const table = componentTable(input, prefs, undefined, { tree: flight.tree, name: 'Flight B' });
    const cell = (name: string, col: string) => table.rows.find(r => r[0] === name)![table.headers.indexOf(col)];
    expect(cell('Main', 'Flight configuration')).toBe('Flight B');
    expect(cell('Main', 'Deploy at')).toMatch(/ejection/i);
    expect(cell('Main', 'Deploy altitude (AGL) (m)')).toBe('');
    expect(cell('Main', 'Part’s own flight setting')).toContain('91.44 m');
    expect(cell('Booster', 'Separate at')).toMatch(/ejection/i);
    expect(cell('Booster', 'Part’s own flight setting')).toContain('100 m');
    expect(cell('Lower stage', 'Flight configuration')).toBe('Flight B');
    expect(cell('Lower stage', 'Separate at (lower stages)')).toContain('motor burnout');
    expect(cell('Lower stage', 'Separation delay (s)')).toBe(1);
    expect(cell('Lower stage', 'Separation altitude (AGL) (m)')).toBe('');
    expect(cell('Lower stage', 'Part’s own flight setting')).toBe("This stage's ejection charge (stored altitude 150 m), delay 3 s");
    expect(cell('Streamer', 'Part’s own flight setting')).toBe('');
    expect(cell('Disabled', 'Deploy delay (s)')).toBe('');
    const sheet = strFromU8(unzipSync(tableToXlsx(table.headers, table.rows))['xl/worksheets/sheet1.xml']!);
    for (const exported of [componentCsv(table), sheet]) {
      expect(exported).toContain('Flight B');
      expect(exported).toContain('91.44 m');
      expect(exported).toContain('motor burnout');
      expect(exported).toContain('stored altitude 150 m), delay 3 s');
    }
  });

  it('Dec21:S7c-b1 gives every stage below the top one a row with its separation, and the top stage no separation', () => {
    const top = { type: 'stage', id: 'top', name: 'Top stage', separationEvent: 'ejection', separationDelay: 2, children: [
      { type: 'streamer', id: 's', name: 'Streamer', deployEvent: 'apogee' }] } as ComponentNode;
    const lower = { type: 'stage', id: 'lower', name: 'Lower stage', separationEvent: 'burnout', separationDelay: 1, children: [
      { type: 'bodytube', id: 't', name: 'Tube' }] } as ComponentNode;
    const of = (...components: ComponentNode[]) => componentTable({ components }, prefs, undefined, { tree: { components }, name: 'Flight B' });
    const plain = of(top, lower);
    expect(plain.rows.map(r => r[0])).toEqual(['Streamer', 'Lower stage', 'Tube']);
    const weighed = of({ ...top, overrideMass: 0.1 } as ComponentNode, lower);
    expect(weighed.rows.map(r => r[0])).toEqual(['Top stage', 'Streamer', 'Lower stage', 'Tube']);
    for (const table of [plain, weighed]) {
      const cell = (name: string, col: string) => table.rows.find(r => r[0] === name)![table.headers.indexOf(col)];
      expect(cell('Lower stage', 'Separate at (lower stages)')).toContain('motor burnout');
      expect(cell('Lower stage', 'Separation delay (s)')).toBe(1);
      expect(cell('Lower stage', 'Flight configuration')).toBe('Flight B');
    }
    const settings = ['Separate at (lower stages)', 'Separation delay (s)', 'Separation altitude (AGL) (m)', 'Flight configuration', 'Part’s own flight setting'];
    expect(settings.map(col => weighed.rows[0]![weighed.headers.indexOf(col)])).toEqual(['', '', '', '', '']);
    // A rocket of one stage has nothing to separate, weighed or not.
    const single = of({ ...top, overrideMass: 0.1 } as ComponentNode);
    expect(single.rows[0]![0]).toBe('Top stage');
    expect(single.headers.filter(h => h.startsWith('Separat'))).toEqual([]);
  });

  it('Dec21:S7c-3 identifies the subtree mass and its already-counted parts', () => {
    const input: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'bodytube', id: 'b', name: 'Assembly', overrideMass: 0.1, overrideSubcomponentsMass: true,
        children: [{ type: 'masscomponent', id: 'm', name: 'Ballast' }] },
    ] }] };
    const table = componentTable(input, prefs, id => ({ mass: id === 'b' ? 0.1 : 0.05 } as ComponentInfo));
    const mass = table.headers.indexOf('Mass (g)');
    const scope = table.headers.indexOf('Mass scope');
    const covered = table.headers.indexOf('Mass already counted (g)');
    expect(table.rows.map(row => [row[mass], row[scope], row[covered]])).toEqual([
      [100, 'Override includes everything inside', ''], ['', 'Already counted in Assembly', 50],
    ]);
    expect(componentCsv(table)).toContain('Already counted in Assembly');
  });
  it('prints flown custom roughness in the existing finish column in CSV and XLSX', () => {
    const input: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'bodytube', name: 'Airframe', finish: 'optimum', surfaceRoughness: 6.35e-6 },
      { type: 'bodytube', name: 'Smooth tube', finish: 'smooth', surfaceRoughness: 0 },
      { type: 'bodytube', name: 'Preset tube', finish: 'smooth' },
    ] }] };
    const table = componentTable(input, prefs);
    const column = table.headers.indexOf('Surface finish');
    expect(table.rows.map(row => row[column])).toEqual(['Custom (6.35 µm)', 'Custom (0 µm)', 'Smooth paint (20 µm)']);
    const csv = componentCsv(table);
    const sheet = strFromU8(unzipSync(tableToXlsx(table.headers, table.rows))['xl/worksheets/sheet1.xml']!);
    for (const exported of [csv, sheet]) {
      expect(exported).toContain('Custom (6.35 µm)');
      expect(exported).toContain('Custom (0 µm)');
    }
  });

  it('exports corrected Paraline captions in the line and cord cells of CSV and XLSX', () => {
    const lineMaterialName = 'Paraline Small IIIA (6.4 mm, 1.4 in)';
    const caption = 'Paraline small IIIA (6.4 mm, 1/4 in)';
    const input: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'parachute', name: 'Canopy', lineMaterialName },
      { type: 'shockcord', name: 'Cord', lineMaterialName },
    ] }] };
    const table = componentTable(input, prefs);
    expect(table.rows[0]![table.headers.indexOf('Line material')]).toBe(caption);
    expect(table.rows[1]![table.headers.indexOf('Material')]).toBe(caption);
    expect(table.rows[1]![table.headers.indexOf('Line material')]).toBe(caption);
    const csv = componentCsv(table);
    const sheet = strFromU8(unzipSync(tableToXlsx(table.headers, table.rows))['xl/worksheets/sheet1.xml']!);
    for (const exported of [csv, sheet]) {
      expect(exported.split(caption)).toHaveLength(4);
      expect(exported).not.toContain('1.4 in');
    }
    expect(input.components[0]!.children!.map(part => part['lineMaterialName'])).toEqual([lineMaterialName, lineMaterialName]);
  });

  it('S7c-g2 r3 uses the normalized count for both line instance cells', () => {
    const lug: ComponentNode = { type: 'launchlug', id: 'n', name: 'Singleton', instanceCount: 0 };
    const table = componentTable({ components: [{ type: 'stage', children: [lug] }] }, prefs, infoFor);
    const part = table.rows.find(r => r[0] === 'Singleton')!;
    expect(part[table.headers.indexOf('Copies flown')]).toBe(1);
    expect(part[table.headers.indexOf('Instances in line')]).toBe(1);
  });

  it.each(['centeringring', 'bulkhead', 'launchlug', 'railbutton'] as const)('counts a line-instanced %s and multiplies its aggregate mass by the parents alone', type => {
    const ring: ComponentNode = { type, id: 'n', name: 'Repeated', instanceCount: 3, instanceSeparation: 0.02 };
    const pod: ComponentNode = { type: 'podset', instanceCount: 2, children: [ring] };
    const table = componentTable({ components: [{ type: 'stage', children: [pod] }] }, prefs, infoFor);
    const part = table.rows.find(r => r[0] === 'Repeated')!;
    expect(part[table.headers.indexOf('Copies flown')]).toBe(6);
    expect(part[table.headers.indexOf('Mass (g)')]).toBe(100);
    if (type !== 'railbutton') expect(part[table.headers.indexOf('Instances in line')]).toBe(3);
    expect(part[table.headers.indexOf(type === 'railbutton' ? 'Distance between buttons (mm)' : 'Instance spacing (mm)')]).toBe(20);
  });

  it('S7c-g2 r2 preserves explicitly stored spacing for a single rail button', () => {
    const part: ComponentNode = { type: 'railbutton', name: 'Single', instanceCount: 1, instanceSeparation: 0.02 };
    const table = componentTable({ components: [{ type: 'stage', children: [part] }] }, prefs);
    expect(table.rows.find(r => r[0] === 'Single')![table.headers.indexOf('Distance between buttons (mm)')]).toBe(20);
  });

  it.each(['parachute', 'streamer'] as const)('B153 r2 labels mixed-case deployment for %s', type => {
    const input: RocketTree = { components: [{ type: 'stage', children: [
      { type, name: 'Main', deployEvent: 'Altitude' },
    ] }] };
    const table = componentTable(input, prefs);
    expect(table.rows[0]![table.headers.indexOf('Deploy at')]).toBe('Altitude (descending)');
  });
  it('J4 r2 S7b-g4 gives parts of blank stages and strap-ons readable stage cells', () => {
    const input: RocketTree = { components: [{ type: 'stage', id: 's', name: '   ', children: [
      { type: 'bodytube', id: 'core', name: 'Core' },
      { type: 'parallelstage', id: 'p', name: '', children: [{ type: 'bodytube', id: 'side', name: 'Side' }] },
    ] }] };
    const table = componentTable(input, prefs);
    const column = table.headers.indexOf('Stage');
    expect(table.rows.find(row => row[0] === 'Core')![column]).toBe('Stage');
    expect(table.rows.find(row => row[0] === 'Side')![column]).toBe('Strap-on');
    expect(table.rows.find(row => row[1] === 'Booster (parallel stage)')![0]).toBe('Booster (parallel stage)');
    expect(table.rows.find(row => row[0] === 'Side')![table.headers.indexOf('Parent')]).toBe('Booster (parallel stage)');
  });
  it.each(['trapezoidfinset', 'ellipticalfinset', 'freeformfinset'] as const)('exports the fillet material for %s', type => {
    const table = componentTable({ components: [{ type: 'stage', children: [
      { type, materialName: 'Balsa', filletRadius: 0.003, filletMaterialName: 'Epoxy', filletDensity: 1100 },
    ] }] }, prefs);
    expect(table.headers).toContain('Fillet material');
    expect(table.rows[0]![table.headers.indexOf('Fillet material')]).toBe('Epoxy');
    expect(table.rows[0]![table.headers.indexOf('Fillet material density (kg/m³)')]).toBe(1100);
  });
  it.each([
    [INITIAL_UNITS, 680], [{ ...INITIAL_UNITS, density: 'g/cm³' }, 0.68], [IMPERIAL_UNITS, 0.393065],
  ])('S7c-2 exports bulk density once in the selected units %s', (units, expected) => {
    const input: RocketTree = { components: [{ type: 'stage', children: [
      ...(['bodytube', 'launchlug', 'railbutton'] as const).map(type => ({ type, name: type, density: 680 })),
      { type: 'masscomponent', name: 'Weight', density: 680 },
      { type: 'parachute', name: 'Chute', density: 680, surfaceDensity: 0.067 },
    ] }] };
    const table = componentTable(input, { ...prefs, units });
    expect(table.headers.filter(h => /density/i.test(h) && !/Surface|Line/.test(h))).toEqual([`Material density (${units.density})`]);
    const col = table.headers.indexOf(`Material density (${units.density})`);
    for (const row of table.rows.slice(0, 3)) expect(row[col]).toBeCloseTo(expected, 6);
    for (const row of table.rows.slice(3)) expect(row[col]).toBe('');
    for (const type of ['launchlug', 'railbutton'] as const) {
      const only = componentTable({ components: [{ type: 'stage', children: [{ type, density: 680 }] }] }, { ...prefs, units });
      expect(only.rows[0]![only.headers.indexOf(`Material density (${units.density})`)]).toBeCloseTo(expected, 6);
    }
  });

  it('S7c-2 exports recovery material names and densities with explicit SI units', () => {
    const input: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'parachute', name: 'Canopy', surfaceMaterialName: 'Ripstop', surfaceDensity: 0.067,
        lineMaterialName: 'Kevlar', lineDensity: 0.0012 },
      { type: 'streamer', name: 'Streamer', surfaceMaterialName: 'Mylar', surfaceDensity: 0.04 },
      { type: 'shockcord', name: 'Cord', lineMaterialName: 'Elastic', lineDensity: 0.0018 },
    ] }] };
    const table = componentTable(input, prefs);
    const cell = (name: string, col: string) => table.rows.find(r => r[0] === name)![table.headers.indexOf(col)];
    expect(cell('Canopy', 'Material')).toBe('Ripstop');
    expect(cell('Canopy', 'Surface material')).toBe('Ripstop');
    expect(cell('Canopy', 'Surface density (kg/m²)')).toBeCloseTo(0.067, 12);
    expect(cell('Canopy', 'Line material')).toBe('Kevlar');
    expect(cell('Canopy', 'Line density (kg/m)')).toBeCloseTo(0.0012, 12);
    expect(cell('Streamer', 'Material')).toBe('Mylar');
    expect(cell('Streamer', 'Line material')).toBe('');
    expect(cell('Cord', 'Material')).toBe('Elastic');
    expect(cell('Cord', 'Line density (kg/m)')).toBeCloseTo(0.0018, 12);
    const csv = componentCsv(table);
    for (const text of ['Ripstop', 'Kevlar', 'Mylar', 'Elastic', 'Surface density (kg/m²)', 'Line density (kg/m)']) expect(csv).toContain(text);
  });

  it('N032 labels component deployment and separation heights with Altitude', () => {
    const input: RocketTree = { name: 'Heights', components: [{ type: 'parallelstage', name: 'Booster',
      separationEvent: 'altitudedescending', separationAltitude: 304.8,
      children: [{ type: 'parachute', name: 'Main', deployEvent: 'altitude', deployAltitude: 152.4 }] }] };
    const before = structuredClone(input);
    const table = componentTable(input, { ...prefs, units: { ...INITIAL_UNITS, altitude: 'ft', distance: 'km' } });
    const separation = table.headers.indexOf('Separation altitude (AGL) (ft)');
    const deployment = table.headers.indexOf('Deploy altitude (AGL) (ft)');
    expect(separation).toBeGreaterThan(-1);
    expect(deployment).toBeGreaterThan(-1);
    expect(table.rows[0]![separation]).toBe(1000);
    expect(table.rows[1]![deployment]).toBe(500);
    expect(input).toEqual(before);
  });
  it('B5b S7bg-5 exports per-type defaults and migrated shroud ends without filling unrelated cells', () => {
    const imported = importRkt(`<RockSimDocument><DesignInformation><RocketDesign><StageCount>1</StageCount>
      <Stage3Parts><BodyTube><Name>Imported</Name><Len>100</Len><OD>24</OD><ID>22</ID>
      <FinishCode>2</FinishCode></BodyTube></Stage3Parts></RocketDesign></DesignInformation></RockSimDocument>`).tree;
    imported.components[0]!.children!.push(
      { type: 'fairing', name: 'Old shroud' } as ComponentNode,
      { type: 'fairing', name: 'Legacy shroud', fairingShape: 'box', conformal: false } as ComponentNode,
      { type: 'nosecone', name: 'Nose', shape: 'ogive' } as ComponentNode,
    );
    const table = componentTable(imported, prefs);
    const cell = (name: string, label: string) => table.rows.find((r) => r[0] === name)![table.headers.indexOf(label)];
    expect(cell('Imported', 'Surface finish')).toBe('Regular paint (60 µm)');
    expect(cell('Old shroud', 'Conformal to body tube?')).toBe('yes');
    expect(cell('Legacy shroud', 'Conformal to body tube?')).toBe('no');
    expect(cell('Imported', 'Conformal to body tube?')).toBe('');
    expect(cell('Nose', 'Conformal to body tube?')).toBe('');
    expect(cell('Old shroud', 'Fore end (toward the nose)')).toBe('Domed / half-round');
    expect(cell('Legacy shroud', 'Aft end (toward the tail)')).toBe('Flat / blunt');
    expect(cell('Imported', 'Fore end (toward the nose)')).toBe('');
  });

  const t = componentTable(tree, prefs, infoFor);

  it('one row per component (stages excluded), tree order', () => {
    expect(t.rows.map((r) => r[0])).toEqual(['Nose', 'Airframe', 'Main, 30"']);
    expect(t.rows.map((r) => r[3])).toEqual(['Sustainer', 'Sustainer', 'Airframe']);
  });

  it('headers carry the user units and honor the diameter preference', () => {
    expect(t.headers).toContain(`Mass (${INITIAL_UNITS.mass})`);
    // radius fields flip to diameter labels under the diameter preference
    expect(t.headers.some((h) => /diameter/i.test(h))).toBe(true);
    expect(t.headers.some((h) => /Base outer radius/.test(h))).toBe(false);
  });

  it('select fields export their label, params convert to display units', () => {
    const nose = t.rows[0]!;
    const shapeCol = t.headers.indexOf('Shape');
    expect(nose[shapeCol]).toBe('Haack');
    const matCol = t.headers.indexOf('Material');
    expect(nose[matCol]).toBe('Fiberglass');
    // aftRadius 0.012 m as diameter in the length unit (INITIAL_UNITS.length)
    const diaCol = t.headers.findIndex((h) => /Base outer diameter/i.test(h));
    expect(diaCol).toBeGreaterThan(-1);
    expect(typeof nose[diaCol]).toBe('number');
  });

  it('computed engine info lands in the fixed columns when available', () => {
    const nose = t.rows[0]!;
    const massCol = t.headers.indexOf(`Mass (${INITIAL_UNITS.mass})`);
    expect(typeof nose[massCol]).toBe('number');
    // no info for the parachute → blank, not a crash
    const chute = t.rows[2]!;
    expect(chute[massCol]).toBe('');
  });

  it('csv is one line per row with quoted commas', () => {
    const csv = componentCsv(t);
    const lines = csv.trim().split('\n');
    expect(lines.length).toBe(4);
    expect(lines[3]).toContain('"Main, 30""');
  });
});

/**
 * THE KERNEL'S MASS, ALL OF IT (audit 2026-09-22, row 361). `ComponentInfo`
 * reports one component's mass — one pod's worth for a part inside a pod set —
 * while the flight carries every copy. The table counted a pod set once and
 * filed a strap-on's parts under the core stage; here every mass figure is
 * checked against the kernel's own dry mass for the whole rocket.
 */
describe('componentTable — pods, strap-ons and clusters as the kernel flies them', () => {
  const design = (type: 'podset' | 'parallelstage'): RocketTree => ({
    name: 'Ring',
    components: [{
      type: 'stage', id: 's', name: 'Sustainer',
      children: [
        { type: 'nosecone', id: 'n', name: 'Nose', length: 0.1, aftRadius: 0.025, thickness: 0.002 } as ComponentNode,
        {
          type: 'bodytube', id: 'b', name: 'Airframe', length: 0.5, outerRadius: 0.025, thickness: 0.0005, density: 950,
          children: [
            {
              type: 'innertube', id: 'mm', name: 'Cluster mount', length: 0.08, outerRadius: 0.0095,
              thickness: 0.0005, density: 950, motorMount: true, cluster: '4-ring', clusterScale: 1,
              position: { method: 'bottom', offset: 0 },
              children: [{
                type: 'engineblock', id: 'eb', name: 'Block', length: 0.005, outerRadius: 0.009,
                thickness: 0.002, density: 950, position: { method: 'top', offset: 0 },
              } as ComponentNode],
            } as ComponentNode,
            {
              type, id: 'ring', name: type === 'podset' ? 'Pods' : 'Strap-ons', instanceCount: 3,
              radiusMethod: 'relative', radiusOffset: 0, angleOffset: 0,
              ...(type === 'parallelstage' ? { separationEvent: 'never' } : {}),
              position: { method: 'bottom', offset: 0 },
              children: [
                { type: 'nosecone', id: 'pn', name: 'Pod nose', length: 0.05, aftRadius: 0.012, thickness: 0.002 } as ComponentNode,
                {
                  type: 'bodytube', id: 'pb', name: 'Pod tube', length: 0.2, outerRadius: 0.012, thickness: 0.0005,
                  density: 950,
                  children: [{
                    type: 'masscomponent', id: 'pw', name: 'Pod weight', mass: 0.007, length: 0.02, radius: 0.005,
                    position: { method: 'top', offset: 0.02 },
                  } as ComponentNode],
                } as ComponentNode,
              ],
            } as ComponentNode,
          ],
        } as ComponentNode,
      ],
    } as ComponentNode],
  });

  const onKernel = async (t: RocketTree) => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const { engineTree } = await import('../tree/treeModel.js');
    resetEngine();
    const rocket = OrkRocket.buildTree(engineTree(t));
    const table = componentTable(t, prefs, (id) => {
      try { return rocket.componentInfo(id); } catch { return null; }
    });
    const col = (h: string) => table.headers.indexOf(h);
    const row = (name: string) => table.rows.find((r) => r[0] === name)!;
    return { rocket, table, col, row, info: rocket.staticInfo() };
  };
  const massH = `Mass (${INITIAL_UNITS.mass})`;

  it.each([['podset', true], ['parallelstage', true], ['stage', true], ['stage', false]] as const)(
    'Dec21:S7c-3 reconciles a weighed %s with kernel dry mass (covers parts: %s)', async (type, coversParts) => {
      const t = design(type === 'stage' ? 'podset' : type);
      const stage = t.components[0]!;
      const assembly = type === 'stage' ? stage : stage.children![1]!.children![1]!;
      assembly['overrideMass'] = 0.2;
      assembly['overrideSubcomponentsMass'] = coversParts;
      const { table, col, info } = await onKernel(t);
      const scope = col('Mass scope');
      const counted = table.rows.filter(row => !String(row[scope]).startsWith('Already counted'));
      const mass = table.rows.reduce((sum, row) => sum + Number(row[col(massH)]), 0);
      expect(table.rows.some(row => row[scope] === 'Override includes everything inside')).toBe(coversParts);
      expect(counted.length < table.rows.length).toBe(coversParts);
      expect(mass).toBeCloseTo(info.massEmpty * 1000, 3);
    });
  it('Dec21:S7c-b1 adds no mass with the row of a lower stage that carries none of its own', async () => {
    const t = design('podset');
    t.components.push({ type: 'stage', id: 'low', name: 'Lower stage', children: [
      { type: 'bodytube', id: 'lb', name: 'Lower tube', length: 0.3, outerRadius: 0.025, thickness: 0.0005, density: 950 } as ComponentNode] } as ComponentNode);
    const { table, col, row, info } = await onKernel(t);
    expect(row('Lower stage')[col(massH)]).toBe(0);
    expect(row('Lower stage')[col(`Mass with children (${INITIAL_UNITS.mass})`)]).toBe(row('Lower tube')[col(massH)]);
    expect(table.rows.reduce((sum, r) => sum + Number(r[col(massH)]), 0)).toBeCloseTo(info.massEmpty * 1000, 3);
  });
  const withH = `Mass with children (${INITIAL_UNITS.mass})`;
  const g = (kg: number) => kg * 1000;

  for (const type of ['podset', 'parallelstage'] as const) {
    it(`sums to the kernel's dry mass, every copy counted (${type})`, async () => {
      const { table, col, info } = await onKernel(design(type));
      const total = table.rows.reduce((s, r) => s + (r[col(massH)] as number), 0);
      expect(total).toBeCloseTo(g(info.massEmpty), 3);
    });

    it(`says how many copies fly, and counts them in both mass columns (${type})`, async () => {
      const { rocket, col, row, info } = await onKernel(design(type));
      expect(row('Pod tube')[col('Copies flown')]).toBe(3);
      expect(row('Pod weight')[col('Copies flown')]).toBe(3);
      expect(row('Pod weight')[col(massH)]).toBeCloseTo(3 * 7, 6);
      // The ring's own row: every pod's parts, where the kernel's sectionMass is one pod.
      const onePod = rocket.componentInfo('ring').sectionMass;
      expect(row(type === 'podset' ? 'Pods' : 'Strap-ons')[col(withH)]).toBeCloseTo(g(3 * onePod), 3);
      expect(row(type === 'podset' ? 'Pods' : 'Strap-ons')[col('Copies flown')]).toBe(1);
      // The airframe holding the ring counts every pod too: it is all of the
      // rocket but the nose.
      expect(row('Airframe')[col(withH)]).toBeCloseTo(g(info.massEmpty - rocket.componentInfo('n').mass), 3);
    });
  }

  it('counts what is inside a clustered mount once per tube', async () => {
    const { rocket, col, row } = await onKernel(design('podset'));
    expect(row('Block')[col('Copies flown')]).toBe(4);
    expect(row('Block')[col(massH)]).toBeCloseTo(g(4 * rocket.componentInfo('eb').mass), 3);
    // The mount's own row already carries its four tubes (RingComponent), so it is one copy.
    expect(row('Cluster mount')[col('Copies flown')]).toBe(1);
  });

  it('files a strap-on’s parts under the strap-on, the kernel’s stage for them', async () => {
    const { col, row } = await onKernel(design('parallelstage'));
    expect(row('Pod tube')[col('Stage')]).toBe('Strap-ons');
    expect(row('Strap-ons')[col('Stage')]).toBe('Strap-ons');
    expect(row('Airframe')[col('Stage')]).toBe('Sustainer');
    // A pod set is not a stage: its parts stay with the core.
    const pods = await onKernel(design('podset'));
    expect(pods.row('Pod tube')[pods.col('Stage')]).toBe('Sustainer');
  });
});
