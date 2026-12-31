// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { OrkRocket, resetEngine, type ComponentNode, type RocketTree } from '@online-openrocket/engine';
import { cdx1MotorName, cdx1SurfaceFinish, exportCdx1, importCdx1, importCdx1Flown, loadRasaeroMotorNames, rasaeroManufacturerAbbrev } from './rasaeroFile.js';
import { cdx1StageFigures } from './cdx1StageFigures.js';
import { engineTree } from '../tree/treeModel.js';
import { MOTOR_DB, hasMassData } from './motorDb.js';
import { bundledOnlyFetchSpec } from './thrustcurve.js';
import { checkFormatLoss } from './formatLoss.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { exportMotorsMap } from './exportAssembly.js';
import { reconcileIncludedMotor, OVERRIDE_INCLUDES_MOTOR } from './statedLaunchWeight.js';
import { testMotor } from './autoDelay.testSupport.js';
import { exportOrk } from './orkFile.js';

// CDX1-NAMES-1: this motor is loaded only in the export-eligibility fixture.
vi.mock(import('../data/rasaeroMotorNames.json'), async importOriginal => {
  const { default: data } = await importOriginal();
  return { default: { ...data, motors: [...data.motors, ['AT', 'Audit motor', 29, 100]] } };
});
beforeAll(loadRasaeroMotorNames);

const exactEngine = (motor: (typeof MOTOR_DB)[number]) => cdx1MotorName({ designation: motor.designation,
  manufacturer: motor.manufacturerAbbrev, diameter: motor.diameter / 1000, length: motor.length / 1000 }).kind === 'exact';

const all = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap(n => [n, ...all(n.children ?? [])]);
const tree = (): RocketTree => ({ components: [{ type: 'stage', id: 's', children: [
  { type: 'nosecone', id: 'n', name: 'Nose', length: 0.2, aftRadius: 0.03, shape: 'conical' },
  { type: 'bodytube', id: 't', name: 'Tube', length: 0.8, outerRadius: 0.03, children: [
    { type: 'trapezoidfinset', id: 'f', name: 'Polished fins', finCount: 3, rootChord: 0.15,
      tipChord: 0.07, height: 0.08, sweep: 0.05, finish: 'finishpolished' },
  ] },
] }] });

describe('M3 RASAero regressions', () => {
  it('keeps intact automatic transition radii when measuring three stage prefixes', async () => {
    const t: RocketTree = { components: [0.03, 0.06, 0.02].map((radius, i) => ({
      type: 'stage', id: `s${i}`, children: [
        { type: 'bodytube', id: `t${i}`, length: 0.2, outerRadius: radius, thickness: 0.001, motorMount: true },
        ...(i < 2 ? [{ type: 'transition' as const, id: `x${i}`, length: 0.1,
          foreRadius: radius, thickness: 0.001, shape: 'conical' }] : []),
      ],
    })) };
    const before = structuredClone(t);
    const motor = MOTOR_DB.find(m => hasMassData(m) && m.diameter <= 29 && m.length < 180
      && exactEngine(m))!;
    const spec = await bundledOnlyFetchSpec(motor, Infinity);
    const specs = Object.fromEntries([0, 1, 2].map(i => [`t${i}`, spec]));
    const rocket = OrkRocket.buildTree(engineTree(t));
    const expectedMasses = t.components.map(s => rocket.componentInfo(s.id!).sectionMass);
    for (const id of Object.keys(specs)) rocket.setMotorById(id, spec);
    const figures = cdx1StageFigures(t, specs, rocket.staticInfo());
    for (let i = 0; i < 3; i++) {
      expect(figures[i]!.mass - (figures[i - 1]?.mass ?? 0)).toBeCloseTo(expectedMasses[i]! + spec.masses[0]!, 10);
    }
    expect(t).toEqual(before);
    const xml = exportCdx1({ name: 'Auto radii', tree: t, launchStages: figures,
      motors: Object.fromEntries(Object.keys(specs).map(id => [id,
        { designation: motor.designation, manufacturer: motor.manufacturerAbbrev }])) });
    const back = await importCdx1Flown(xml, { catalogue: MOTOR_DB, flownSpec: bundledOnlyFetchSpec });
    for (let i = 0; i < 3; i++) expect(Math.abs((back.tree.components[i]!.overrideMass as number)
      - expectedMasses[i]!)).toBeLessThan(0.0001);
    const restored = OrkRocket.buildTree(engineTree(back.tree));
    for (const id of Object.keys(back.motors)) restored.setMotorById(id, spec);
    expect(Math.abs(restored.staticInfo().mass - rocket.staticInfo().mass)).toBeLessThan(0.0001);
    expect(Math.abs(restored.staticInfo().cg - rocket.staticInfo().cg)).toBeLessThan(0.0001);
  });

  it('applies the file surface to every constructed exterior part', () => {
    const body = '<BodyTube><Length>30</Length><Diameter>3</Diameter><LaunchLugDiameter>0.3</LaunchLugDiameter><LaunchLugLength>1</LaunchLugLength></BodyTube>';
    const r = importCdx1(`<RASAeroDocument><RocketDesign><Surface>Polished</Surface>${body}
      <FinCan><Length>5</Length><Diameter>3.2</Diameter><InsideDiameter>3</InsideDiameter><ShoulderLength>1</ShoulderLength></FinCan>
      <Booster><Length>20</Length><Diameter>3</Diameter><InsideDiameter>2.8</InsideDiameter><ShoulderLength>1</ShoulderLength>
      <BoattailLength>2</BoattailLength><BoattailRearDiameter>2</BoattailRearDiameter></Booster>
      </RocketDesign></RASAeroDocument>`);
    const exterior = all(r.tree.components).filter(n => ['bodytube', 'transition', 'launchlug'].includes(n.type));
    expect(exterior.length).toBeGreaterThan(5);
    for (const n of exterior) expect(n.finish, n.name).toBe('finishpolished');
    expect(cdx1SurfaceFinish(r.tree).surface).toBe('Polished');
  });

  it('chooses finish by summed exterior wetted area, so a small rough lug cannot win', () => {
    const t = tree();
    for (const n of all(t.components)) if (n.type !== 'stage') n.finish = 'mirror';
    t.components[0]!.children![1]!.children!.push({ type: 'launchlug', name: 'Rough lug',
      length: 0.01, outerRadius: 0.002, finish: 'rough' });
    expect(cdx1SurfaceFinish(t).surface).toBe('Smooth (Zero Roughness)');
    expect(cdx1SurfaceFinish(t).note).toContain('Rough lug');
  });

  it('round trips RASAero Smooth Paint at its exact 6.35 µm roughness', () => {
    const imported = importCdx1('<RASAeroDocument><RocketDesign><Surface>Smooth Paint</Surface><BodyTube><Length>20</Length><Diameter>3</Diameter></BodyTube></RocketDesign></RASAeroDocument>');
    expect(all(imported.tree.components).find(n => n.type === 'bodytube')).toMatchObject({
      finish: 'optimum', surfaceRoughness: 6.35e-6,
    });
    const xml = exportCdx1({ name: 'Paint', tree: imported.tree });
    expect(xml).toContain('<Surface>Smooth Paint</Surface>');
    const back = importCdx1(xml);
    expect.soft(all(back.tree.components).find(n => n.type === 'bodytube')).toMatchObject({
      finish: 'optimum', surfaceRoughness: 6.35e-6,
    });
    expect.soft(cdx1SurfaceFinish(imported.tree).note).toBeNull();
    expect.soft(cdx1SurfaceFinish(back.tree).note).toBeNull();
  });

  it.each(['NoThrust', 'real engine'])('ignores excluded booster figures with %s, even without a chosen configuration', shape => {
    const motor = MOTOR_DB.find(m => hasMassData(m) && rasaeroManufacturerAbbrev(m.manufacturerAbbrev) !== null)!;
    const realEngine = `${motor.designation}  (${rasaeroManufacturerAbbrev(motor.manufacturerAbbrev)!})`;
    const engine = shape === 'NoThrust' ? shape : realEngine;
    const xml = (sustainer: string) => `<RASAeroDocument><RocketDesign>
      <BodyTube><Length>30</Length><Diameter>3</Diameter></BodyTube>
      <Booster><Length>20</Length><Diameter>3</Diameter></Booster></RocketDesign><SimulationList><Simulation>
      ${sustainer}<SustainerLaunchWt>4</SustainerLaunchWt><SustainerCG>15</SustainerCG>
      <Booster1Engine>${engine}</Booster1Engine><IncludeBooster1>False</IncludeBooster1>
      <Booster1LaunchWt>6</Booster1LaunchWt><Booster1CG>25</Booster1CG></Simulation></SimulationList></RASAeroDocument>`;
    for (const sustainer of ['', `<SustainerEngine>${realEngine}</SustainerEngine>`]) {
      const r = importCdx1(xml(sustainer));
      expect(r.chosenConfigId === null).toBe(sustainer === '');
      expect(r.tree.components[1]!.overrideMass).toBeUndefined();
      expect(r.tree.components[1]!.overrideCGX).toBeUndefined();
      for (const c of r.configs) expect(c.stageMassOverrides?.[r.tree.components[1]!.id!]?.overrideMass).toBeUndefined();
    }
  });
  it.each([2, 3].flatMap(count => ['all', 'sustainer', 'none'].map(power => [count, power] as const)))(
    'measures and restores %i stage stacks with %s motors, including overrides', async (count, power) => {
    const motor = MOTOR_DB.find(m => hasMassData(m) && m.diameter <= 54 && m.length < 300
      && m.totalWeightG < 500 && exactEngine(m))!;
    const spec = await bundledOnlyFetchSpec(motor, Infinity);
    const t = tree();
    t.components[0]!.overrideMass = 1;
    t.components[0]!.overrideSubcomponentsMass = true;
    t.components[0]!.overrideCGX = 0.6;
    t.components[0]!.overrideSubcomponentsCG = true;
    t.components[0]!.children![1]!.motorMount = true;
    for (let i = 1; i < count; i++) t.components.push({ type: 'stage', id: `s${i}`,
      overrideMass: 0.5, overrideSubcomponentsMass: true, overrideCGX: 0.2, overrideSubcomponentsCG: true,
      children: [{ type: 'bodytube', id: `t${i}`, length: 0.4, outerRadius: 0.03, motorMount: true }] });
    const ids = ['t', ...Array.from({ length: count - 1 }, (_, i) => `t${i + 1}`)];
    const activeIds = power === 'all' ? ids : power === 'sustainer' ? ids.slice(0, 1) : [];
    const specs = Object.fromEntries(activeIds.map(id => [id, spec]));
    const rocket = OrkRocket.buildTree(engineTree(t));
    for (const id of activeIds) rocket.setMotorById(id, spec);
    const info = rocket.staticInfo();
    const figures = cdx1StageFigures(t, specs, info);
    expect(figures).toHaveLength(count);
    expect(figures[0]!.mass).toBeCloseTo(1 + (power === 'none' ? 0 : spec.masses[0]!), 10);
    const saved = exportCdx1({ name: 'Loaded stacks', tree: t, launchMassKg: info.mass, launchCgM: info.cg,
      launchStages: figures, motors: Object.fromEntries(activeIds.map(id => [id,
        { designation: motor.designation, manufacturer: motor.manufacturerAbbrev }])) });
    const r = await importCdx1Flown(saved, { catalogue: MOTOR_DB, flownSpec: bundledOnlyFetchSpec });
    const back = OrkRocket.buildTree(engineTree(r.tree));
    for (const id of Object.keys(r.motors)) back.setMotorById(id, spec);
    // .CDX1 rounds pounds/inches to four decimals: 0.1 g and 0.1 mm cover that quantization.
    if (power === 'all') {
      expect(Math.abs(back.staticInfo().mass - info.mass)).toBeLessThan(0.0001);
      expect(Math.abs(back.staticInfo().cg - info.cg)).toBeLessThan(0.0001);
    }
    for (let i = 0; i < count; i++) {
      if (i > 0 && power !== 'all') {
        // Desktop ignores excluded booster cells, including motorless app saves.
        expect(r.tree.components[i]!.overrideMass).toBeUndefined();
        expect(r.tree.components[i]!.overrideCGX).toBeUndefined();
        continue;
      }
      expect(Math.abs((r.tree.components[i]!.overrideMass as number) - (i === 0 ? 1 : 0.5))).toBeLessThan(0.0001);
      expect(Math.abs((r.tree.components[i]!.overrideCGX as number) - (i === 0 ? 0.6 : 0.2))).toBeLessThan(0.0001);
    }
    // Reading export figures must not reset or mutate the Design page's existing handle.
    expect(rocket.staticInfo().mass).toBe(info.mass);
  });

  it('writes and restores real cumulative weights and nose-referenced CGs for all stages', () => {
    const t = tree();
    t.components.push({ type: 'stage', id: 'b', children: [
      { type: 'bodytube', length: 0.4, outerRadius: 0.03 },
    ] });
    const figures = { launchStages: [{ mass: 1, cg: 0.6 }, { mass: 1.5, cg: 0.8 }] };
    const saved = exportCdx1({ name: 'Two stages', tree: t, launchMassKg: 1.5, launchCgM: 0.8, ...figures });
    expect(saved).toContain('<SustainerLaunchWt>2.2046</SustainerLaunchWt>');
    const r = importCdx1(saved.replace('<IncludeBooster1>False</IncludeBooster1>', '<IncludeBooster1>True</IncludeBooster1>'));
    expect(r.tree.components[0]!.overrideMass).toBeCloseTo(1, 4);
    expect(r.tree.components[1]!.overrideMass).toBeCloseTo(0.5, 4);
    expect(r.tree.components[0]!.overrideCGX).toBeCloseTo(0.6, 4);
    expect(r.tree.components[1]!.overrideCGX).toBeCloseTo(0.2, 4);
    const notes: string[] = [];
    exportCdx1({ name: 'Excluded', tree: t, notes });
    expect(notes.join('\n')).toMatch(/weight and CG cells are ignored.*computed construction/);
  });

  it('includes implicit normal exterior finish and names the choice and differing parts', () => {
    const t = tree();
    const saved = exportCdx1({ name: 'Mixed finish', tree: t });
    expect(saved).toContain('<Surface>Rough Camouflage Paint</Surface>');
    const report = checkFormatLoss('cdx1', { tree: t, motors: {}, launch: DEFAULT_CONDITIONS,
      configs: [], activeConfigId: null, measured: { massKg: null, cgM: null }, flightData: {} });
    expect(report.losses.join('\n')).toMatch(/Surface finish.*Rough Camouflage Paint.*Polished fins/);
    expect(report.losses.filter(n => n.includes('Surface finish'))).toHaveLength(1);
    expect(all(importCdx1(saved).tree.components).find(n => n.type === 'trapezoidfinset')!.finish ?? 'normal').toBe('normal');
  });

  it('ignores inner and omitted finishes and consistently reports nearest-choice changes', () => {
    const t = tree();
    t.components[0]!.children![1]!.children!.push({ type: 'masscomponent', finish: 'rough' });
    t.components[0]!.children![0]!.finish = 'polished';
    t.components[0]!.children![1]!.finish = 'polished';
    t.components[0]!.children![1]!.children![0]!.finish = 'polished';
    const notes: string[] = [];
    expect(exportCdx1({ name: 'Inner finish', tree: t, notes })).toContain('<Surface>Polished</Surface>');
    expect(notes.join('\n')).toMatch(/Surface finish.*Polished/);
  });

  it.each(['BodyTube', 'Booster', 'FinCan'])('builds desktop lugs on %s', tag => {
    const r = importCdx1(`<RASAeroDocument><RocketDesign><${tag}><PartType>${tag}</PartType>
      <Length>20</Length><Diameter>3</Diameter><LaunchLugDiameter>0.375</LaunchLugDiameter>
      <LaunchLugLength>1</LaunchLugLength></${tag}></RocketDesign></RASAeroDocument>`);
    const lug = all(r.tree.components).find(n => n.type === 'launchlug')!;
    expect(lug.instanceCount).toBe(2);
    expect(lug.thickness).toBeCloseTo(0.001, 10);
    expect(lug.length).toBeCloseTo(1 / 39.37, 10);
    expect(lug.position).toEqual({ method: 'top', offset: 0.0254 });
    expect(lug.instanceSeparation).toBeCloseTo(20 / 39.37 - 0.0508 - 1 / 39.37, 10);
    expect(lug.angleOffset).toBeCloseTo(-Math.acos((0.6616 * 1.5 - 0.1875) / (1.5 + 0.1875)), 10);
  });

  it('keeps the excluded-booster caution with every affected configuration', () => {
    const sim = (include: boolean) => `<Simulation><SustainerEngine>J350W  (AT)</SustainerEngine>
      <Booster1Engine>K550W  (AT)</Booster1Engine><IncludeBooster1>${include}</IncludeBooster1></Simulation>`;
    const r = importCdx1(`<RASAeroDocument><RocketDesign>
      <BodyTube><PartType>BodyTube</PartType><Length>40</Length><Diameter>3</Diameter></BodyTube>
      <Booster><PartType>Booster</PartType><Length>20</Length><Diameter>3</Diameter></Booster>
      </RocketDesign><SimulationList>${sim(false)}${sim(true)}${sim(false)}</SimulationList></RASAeroDocument>`);
    expect(r.notes.join('\n')).not.toContain('would not leave the pad');
    // Dec21:S7c-1: preserve the same stage flag that an .ork config would use.
    const boosterId = r.tree.components[1]!.id!;
    for (const i of [0, 2]) {
      expect(r.configs[i]!.stageActiveness).toEqual({ [boosterId]: false });
      expect(r.configs[i]!.stageMassNotes!.join('\n')).toMatch(/Booster.*unpowered.*drag and mass/);
      expect(r.configs[i]!.stageMassNotes!.join('\n')).toMatch(/copy of the design.*delete that stage/);
      expect(r.configNotes![r.configs[i]!.id]).toEqual(expect.arrayContaining([
        // The open says a missing weight in its own words ("review masses"), so that note waits for a switch (D30 F6-1).
        ...r.configs[i]!.stageMassNotes!.filter((_, n) => r.configs[i]!.stageMassNoteKinds![n] !== 'I17.computed-stage'),
        expect.stringContaining(`Simulation ${i + 1} was opened`),
        expect.stringContaining('review masses before trusting the numbers'),
      ]));
      const caution = r.configs[i]!.stageMassNotes!.find(n => n.includes('excluded'))!;
      expect(r.noteTiers?.find(n => n.text === caution)?.kind).toBe('I12.booster-excluded');
    }
    expect(r.configs[1]!.stageMassNotes!.join('\n')).not.toContain('flies along unpowered');
    expect(r.configs[1]!.stageActiveness).toBeUndefined();
    expect(r.configNotes![r.configs[1]!.id]!.join('\n')).not.toContain('flies along unpowered');
  });

  it('shows the caution for an excluded middle booster even when the bottom stage is powered', () => {
    const body = (tag: string) => `<${tag}><PartType>${tag}</PartType><Length>20</Length><Diameter>3</Diameter></${tag}>`;
    const r = importCdx1(`<RASAeroDocument><RocketDesign>${body('BodyTube')}${body('Booster')}${body('Booster')}
      </RocketDesign><SimulationList><Simulation><SustainerEngine>J350W  (AT)</SustainerEngine>
      <IncludeBooster1>False</IncludeBooster1><IncludeBooster2>True</IncludeBooster2>
      <Booster2Engine>K550W  (AT)</Booster2Engine></Simulation></SimulationList></RASAeroDocument>`);
    expect(r.notes.join('\n')).toContain('Booster is excluded in RASAero simulation 1');
    expect(r.configs[0]!.stageMassNotes!.filter(n => n.includes('excluded'))).toHaveLength(1);
  });
});

describe('RAS audit regressions', () => {
  const xml = (extra = '', nose = '<Shape>Conical</Shape>', fin = '') => `<RASAeroDocument><RocketDesign>
    <NoseCone><Length>6</Length><Diameter>3</Diameter>${nose}</NoseCone>
    <BodyTube><Length>30</Length><Diameter>3</Diameter>${fin}</BodyTube>
    </RocketDesign>${extra}</RASAeroDocument>`;
  const losses = (tree: RocketTree, motors = {}) => checkFormatLoss('cdx1', { tree, motors,
    launch: DEFAULT_CONDITIONS, configs: [], activeConfigId: null, flightData: {},
    measured: { massKg: null, cgM: null } }).losses.join('\n');
  afterEach(() => resetEngine());
  it.each([
    ['<Length>10</Length><Length>20</Length>', 20, null],
    ['<Length>10</Length><Length>bad-last</Length>', 10, 'bad-last'],
    ['<Length>bad-first</Length><Length>20</Length>', 20, 'bad-first'],
    ['<Length>1<x>2</x>3</Length>', 12, '(element content)'],
    ['<Length>10</Length><Length>1<x>2</x>3</Length><Length>20</Length>', 20, '(element content)'],
  ] as const)('RAS r2 F5-1/F5-2 reads numeric occurrences and reports the refused one: %s', (fields, inches, refused) => {
    const imported = importCdx1(xml().replace('<Length>30</Length>', fields));
    const tube = all(imported.tree.components).find(n => n.type === 'bodytube')!;
    expect(tube['length']).toBeCloseTo(inches / 39.37, 10);
    const note = imported.notes.find(n => n.startsWith('Could not read'));
    if (refused === null) expect(note).toBeUndefined();
    else {
      expect(note).toContain(`<Length> “${refused}”`);
      expect(note).toContain('previous valid value or its default');
      expect(note).not.toContain('123');
    }
  });

  it.each(['3.6', '4.0', '4e0', '2147483648', '-2147483649', '0x4', ''])('RAS r2 F5-3 refuses non-Java-integer Count %j', count => {
    const imported = importCdx1(xml('', undefined, `<Fin><Count>${count}</Count></Fin>`));
    const fin = all(imported.tree.components).find(n => n.type === 'trapezoidfinset')!;
    expect(fin['finCount']).toBe(3);
    expect(imported.notes.find(n => n.startsWith('Could not read'))).toContain('<Count>');
  });

  it.each(['4', '+4', '04'])('RAS r2 F5-3 accepts Java-integer Count %j', count => {
    const imported = importCdx1(xml('', undefined, `<Fin><Count>${count}</Count></Fin>`));
    expect(all(imported.tree.components).find(n => n.type === 'trapezoidfinset')!['finCount']).toBe(4);
    expect(imported.notes.join('\n')).not.toContain('<Count>');
  });

  it('RAS r2 F5-3 retains the last valid integer Count when a later setter is refused', () => {
    const imported = importCdx1(xml('', undefined, '<Fin><Count>5</Count><Count>3.6</Count></Fin>'));
    expect(all(imported.tree.components).find(n => n.type === 'trapezoidfinset')!['finCount']).toBe(5);
    expect(imported.notes.find(n => n.startsWith('Could not read'))).toContain('<Count> “3.6”');
  });

  it('RAS r2 F5-1 names the selected negative nozzle occurrence instead of the first one', () => {
    const imported = importCdx1(xml().replace('</RocketDesign>',
      '<SustainerNozzle>1</SustainerNozzle><SustainerNozzle>-2</SustainerNozzle></RocketDesign>'));
    expect(imported.notes.find(n => n.startsWith('Could not read'))).toContain('<SustainerNozzle> “-2”');
  });

  it.each(['railguide', 'launchshoe'].flatMap(kind => ['', '   '].map(name => ({ kind, name }))))(
    'S4b-1 names omitted $kind with blank name "$name" in save and preview', ({ kind, name }) => {
    const imported = importCdx1(xml().replace('</BodyTube>',
      '<RailGuideDiameter>0.5</RailGuideDiameter><RailGuideHeight>0.25</RailGuideHeight><LaunchShoeArea>0.2</LaunchShoeArea></BodyTube>'));
    const guide = all(imported.tree.components).find(n => n['rasaeroHardware'] === kind)!;
    guide.name = name;
    guide['dragClass'] = 'blunt';
    const notes: string[] = [];
    exportCdx1({ name: imported.name, tree: imported.tree, notes });
    for (const text of [notes.join('\n'), losses(imported.tree)]) {
      expect(text).toMatch(/“RASAero hardware”: its rail-guide/);
    }
  });

  it.each(['', '  '])('S4b-1 names the zero-Cd parachute with a blank name %j', name => {
    const imported = importCdx1(xml(`<Recovery><Event1>True</Event1><EventType1>Apogee</EventType1>
      <Size1>36</Size1><CD1>0.8</CD1></Recovery>`));
    const chute = all(imported.tree.components).find(n => n.type === 'parachute')!;
    chute.name = name;
    chute['cd'] = 0;
    expect(losses(imported.tree)).toMatch(/Parachute.*explicit.*0.*automatic/);
  });

  it('F4-1 does not count an initially unparseable engine twice after a motor pick', () => {
    const row = MOTOR_DB.find(m => hasMassData(m) && m.length > 0 && m.manufacturerAbbrev === 'AeroTech')!;
    const launchKg = 10;
    const imported = importCdx1(xml(`<SimulationList><Simulation>
      <SustainerEngine>${row.designation} (AT)</SustainerEngine>
      <SustainerLaunchWt>${launchKg * 2.20462262}</SustainerLaunchWt><SustainerCG>20</SustainerCG>
      </Simulation></SimulationList>`));
    const stage = imported.tree.components[0]!;
    expect(stage[OVERRIDE_INCLUDES_MOTOR]).toBe(row.designation);
    expect(imported.notes.join('\n')).not.toContain('as stage overrides with the motor backed out');
    expect(imported.notes.join('\n')).toMatch(/motor.*not.*read|unreadable|could not.*read/i);
    const mount = all(stage.children!).find(n => n.type === 'bodytube')!;
    const mm = testMotor(false);
    mm.spec.designation = row.designation;
    const reconciled = reconcileIncludedMotor(imported.tree, mount.id!, {
      designation: row.designation, launchMassKg: mm.spec.masses[0]!,
      lengthM: mm.spec.length, cgXFromFrontM: mm.spec.cgX,
    }, { mass: String, length: String })!;
    expect(reconciled).not.toBeNull();
    const rocket = OrkRocket.buildTree(engineTree(reconciled.tree));
    rocket.setMotorById(mount.id!, mm.spec);
    expect(rocket.staticInfo().mass).toBeCloseTo(launchKg, 8);
    expect(rocket.staticInfo().cg).toBeCloseTo(20 / 39.37, 8);
    expect(reconciled.tree.components[0]![OVERRIDE_INCLUDES_MOTOR]).toBeUndefined();
  });

  it('F4-1 leaves a genuinely motorless stated weight unmarked', () => {
    const imported = importCdx1(xml(`<SimulationList><Simulation><SustainerLaunchWt>6</SustainerLaunchWt>
      <SustainerCG>20</SustainerCG></Simulation></SimulationList>`));
    expect(imported.tree.components[0]![OVERRIDE_INCLUDES_MOTOR]).toBeUndefined();
    expect(imported.notes.join('\n')).not.toContain('with the motor backed out');
  });

  it.each([['Parabolic', 0.5], ['Power Law', 0.75]])('F4-2 respects %s with stale PowerLaw', (shape, expected) => {
    const imported = importCdx1(xml('', `<Shape>${shape}</Shape><PowerLaw>0.75</PowerLaw>`));
    const nose = all(imported.tree.components).find(n => n.type === 'nosecone')!;
    expect(nose['shape']).toBe('power');
    expect(nose['shapeParameter']).toBe(expected);
  });

  it.each(['Rounded', 'Square', 'Subsonic NACA', 'Unknown'])('F4-4 cautions about the unused radius on %s fins', section => {
    const imported = importCdx1(xml('', undefined, `<Fin><Chord>8</Chord><TipChord>4</TipChord>
      <Span>3</Span><Location>8</Location><AirfoilSection>${section}</AirfoilSection><LERadius>0.1</LERadius></Fin>`));
    const fin = all(imported.tree.components).find(n => n.type === 'trapezoidfinset')!;
    expect(fin['finLeRadius']).toBeUndefined();
    expect(imported.noteTiers).toContainEqual(expect.objectContaining({ tier: 'caution',
      text: expect.stringMatching(/Fins.*LERadius.*not.*(?:flown|used).*drag/i) }));
  });

  it.each([['Rounded', '0'], ['Rounded', '-0.1'], ['Double Wedge', '0.1']])(
    'F4-4 does not warn about a retained or nonpositive radius (%s, %s)', (section, radius) => {
      const imported = importCdx1(xml('', undefined, `<Fin><AirfoilSection>${section}</AirfoilSection>
        <LERadius>${radius}</LERadius></Fin>`));
      expect(imported.notes.join('\n')).not.toMatch(/LERadius.*not.*(?:flown|used)/i);
      if (section === 'Double Wedge') expect(all(imported.tree.components).find(n => n.type === 'trapezoidfinset')!['finLeRadius'])
        .toBeCloseTo(0.1 / 39.37, 12);
    });

  it.each(['unmatched', 'refused'])('E4-1 omits a %s engine from every stage slot and explains the loss', kind => {
    const tree = importCdx1(xml()).tree;
    tree.components.push(...[1, 2].map(i => ({ type: 'stage' as const, id: `s${i}`, children: [
      { type: 'bodytube' as const, id: `b${i}`, motorMount: true, length: 0.5, outerRadius: 0.04, thickness: 0.002 },
    ] })));
    const mounts = all(tree.components).filter(n => n.type === 'bodytube');
    for (const mount of mounts) mount['motorMount'] = true;
    const mm = testMotor(false);
    mm.spec.designation = 'Audit motor';
    mm.meta.manufacturer = 'AeroTech';
    const motors = exportMotorsMap({ tree, activeConfigId: null, exLibrary: () => [],
      assigned: kind === 'refused' ? mounts.map(m => [m.id!, mm] as const) : [],
      unmatchedRefs: kind === 'unmatched' ? Object.fromEntries(mounts.map(m => [m.id!, {
        designation: 'Audit motor', manufacturer: 'AeroTech', diameter: 0.029, length: 0.1, delay: 0,
      }])) : {},
      ...(kind === 'refused' ? { refusedMountIds: mounts.map(m => m.id!) } : {}),
    });
    const notes: string[] = [];
    const saved = exportCdx1({ name: 'Audit', tree, motors, notes, launchMassKg: 3, launchCgM: 0.6,
      launchStages: [{ mass: 1, cg: 0.3 }, { mass: 2, cg: 0.5 }, { mass: 3, cg: 0.6 }] });
    expect(saved).not.toMatch(/<(?:Sustainer|Booster[12])Engine>/);
    expect(Number(/<SustainerLaunchWt>([^<]+)/.exec(saved)![1]) / 2.20462262).toBeCloseTo(1, 4);
    for (const text of [notes.join('\n'), losses(tree, motors)]) {
      expect(text).toMatch(/Audit motor.*engine.*not saved.*launch weight/i);
      expect(text).not.toMatch(/Audit motor.*selected ejection delay/);
    }
    expect(exportOrk({ name: 'Audit', tree, motors })).toContain('<designation>Audit motor</designation>');
  });

  it.each(['unmatched', 'refused'] as const)('RAS r3 E4-1 skips Booster2 delay losses for a %s engine', kind => {
    const t = tree();
    t.components.push(...[1, 2].map(i => ({ type: 'stage' as const, id: `s${i}`, children: [
      { type: 'bodytube' as const, id: `b${i}`, motorMount: true, length: 0.5, outerRadius: 0.03 },
    ] })));
    const mm = testMotor(false);
    mm.spec.designation = 'Audit motor';
    mm.meta.manufacturer = 'AeroTech';
    mm.ignition = { event: 'burnout', delay: 2 };
    const motors = exportMotorsMap({ tree: t, activeConfigId: null, exLibrary: () => [],
      assigned: kind === 'refused' ? [['b2', mm]] : [],
      unmatchedRefs: kind === 'unmatched' ? { b2: {
        designation: 'Audit motor', manufacturer: 'AeroTech', diameter: 0.029, length: 0.1, delay: 0,
        ignitionEvent: 'burnout', ignitionDelay: 2,
      } } : {},
      ...(kind === 'refused' ? { refusedMountIds: ['b2'] } : {}),
    });
    expect(exportCdx1({ name: 'Audit', tree: t, motors })).not.toContain('<Booster2Engine>');
    expect(losses(t, motors)).not.toContain('Bottom-stage ignition delay is not kept');
    const retained = exportMotorsMap({ tree: t, activeConfigId: null, exLibrary: () => [],
      assigned: [['b2', mm]], unmatchedRefs: {} });
    expect(exportCdx1({ name: 'Audit', tree: t, motors: retained })).toContain('<Booster2Engine>');
    expect(losses(t, retained)).toContain('Bottom-stage ignition delay is not kept');
  });

  it('E4-1 keeps an assigned engine included in the launch weight', () => {
    const tree = importCdx1(xml()).tree;
    const mount = all(tree.components).find(n => n.type === 'bodytube')!;
    mount['motorMount'] = true;
    const mm = testMotor(false);
    mm.spec.designation = 'Audit motor';
    mm.meta.manufacturer = 'AeroTech';
    const motors = exportMotorsMap({ tree, activeConfigId: null, exLibrary: () => [],
      assigned: [[mount.id!, mm]], unmatchedRefs: {} });
    const notes: string[] = [];
    expect(exportCdx1({ name: 'Audit', tree, motors, notes, launchMassKg: 1, launchCgM: 0.4 }))
      .toContain('<SustainerEngine>Audit motor  (AT)</SustainerEngine>');
    expect(notes.join('\n')).not.toContain('engine is not saved');
  });
});
