// @vitest-environment happy-dom
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { cdx1RecoveryDelayNote, exportCdx1, importCdx1 } from './rasaeroFile.js';
import { exportMotorsMap } from './exportAssembly.js';
import { num } from '../tree/nodeNum.js';
import { DEFAULT_CONDITIONS } from '../components/LaunchPanel.js';
import { applyStageNozzles, protuberanceFrontalArea } from '../tree/treeModel.js';
import { MAX_DIMENSION_M } from '../tree/schema.js';
import { checkFormatLoss } from './formatLoss.js';
import { kernelRecoveryCd, KERNEL_DEFAULT_FIN_POINTS } from '../tree/kernelDefaults.js';

import { exportOrk, importOrk } from './orkFile.js';
import { referenceDir } from '../../../../scripts/reference-docs.mjs';
import { planImport, resolveImportMotors } from './importApply.js';
import { simulateDesign } from './simulateDesign.js';
import { parseXml } from './xmlParse.js';
import { addExMotors, parseEng } from './exMotors.js';
import { includedMotorFigures, retireIncludedMotorFigure } from './statedLaunchWeight.js';

const xml = (more: string) => `<RASAeroDocument><RocketDesign><BodyTube><PartType>BodyTube</PartType>
  <Length>20</Length><Diameter>3</Diameter></BodyTube></RocketDesign>${more}</RASAeroDocument>`;
const all = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap(n => [n, ...all(n.children ?? [])]);
describe('RASAero audit regressions', () => {
  it.each([
    ['<SustainerNozzle>0</SustainerNozzle>', '', 'the Design tab'],
    ['', '<SustainerNozzleDiameter>0</SustainerNozzleDiameter>', 'simulation 1'],
    ['<SustainerNozzle>0</SustainerNozzle>', '<SustainerNozzleDiameter>0</SustainerNozzleDiameter>', 'the Design tab'],
  ])('S1c-g4 identifies where the winning OFF value came from', (design, sim, source) => {
    const r = importCdx1(xml(`<SimulationList><Simulation><SustainerEngine>Unlisted  (KIP)</SustainerEngine>${sim}
      </Simulation></SimulationList>`).replace('</RocketDesign>', design + '</RocketDesign>'));
    expect(r.tree.components[0]!['nozzleExitDiameter']).toBe(0);
    const note = r.notes.find(n => n.startsWith('Nozzle exit diameter:'));
    expect(note).toContain(`OFF from ${source}`);
    expect(note).not.toContain('trims base drag');
  });

  it('S13a-3-5 describes changed and paired-apogee triggers without promising earlier deployment', () => {
    const opened = importCdx1(xml(`<Recovery>
      <Event1>True</Event1><EventType1>Apogee</EventType1><Size1>36</Size1><CD1>0.8</CD1>
      <Event2>True</Event2><EventType2>Altitude</EventType2><Altitude2>300</Altitude2><Size2>42</Size2><CD2>0.8</CD2>
      </Recovery>`));
    const [first, second] = all(opened.tree.components).filter(n => n.type === 'parachute');
    delete first!['deployEvent'];
    first!['deployDelay'] = 2;
    second!['deployEvent'] = 'apogee';
    second!['deployDelay'] = 3;
    const notes = cdx1RecoveryDelayNote(opened.tree);
    expect(notes).toMatch(/Drogue.*2 s.*ejection to apogee/);
    expect(notes).toMatch(/Main.*3 s.*may not open before landing/);
    expect(notes).not.toMatch(/earlier/);
  });

  it.each([
    ['', 0, 'OFF from simulation 2'],
    ['<Simulation><SustainerNozzleDiameter>1.25</SustainerNozzleDiameter></Simulation>', 1.25 / 39.37, '1.25 in) from simulation 3'],
  ])('S1c-g4 r2 reads a later motorless simulation while prioritizing a positive nozzle', (later, diameter, source) => {
    const r = importCdx1(xml(`<SimulationList><Simulation/>
      <Simulation><SustainerNozzleDiameter>0</SustainerNozzleDiameter></Simulation>${later}</SimulationList>`));
    expect(r.configs).toEqual([]);
    expect(r.tree.components[0]!['nozzleExitDiameter']).toBeCloseTo(diameter, 8);
    expect(r.notes.find(n => n.startsWith('Nozzle exit diameter:'))).toContain(source);
  });

  it.each([0, 1.5])('S1c-g4 r3 ignores the absent booster and names the simulation with a %s in sustainer nozzle', inches => {
    const r = importCdx1(xml(`<SimulationList>
      <Simulation><Booster1NozzleDiameter>1.25</Booster1NozzleDiameter></Simulation>
      <Simulation><SustainerNozzleDiameter>${inches}</SustainerNozzleDiameter></Simulation>
      </SimulationList>`));
    expect(r.configs).toEqual([]);
    expect(r.tree.components[0]!['nozzleExitDiameter']).toBeCloseTo(inches / 39.37, 8);
    expect(r.notes.find(n => n.startsWith('Nozzle exit diameter:')))
      .toContain(`${inches === 0 ? 'OFF' : '1.5 in)'} from simulation 2`);
  });

  it('S13a-3-5 r3 discloses a nonzero sub-millisecond parachute delay', () => {
    const opened = importCdx1(xml(`<Recovery><Event1>True</Event1><EventType1>Apogee</EventType1>
      <Size1>36</Size1><CD1>0.8</CD1></Recovery>`));
    all(opened.tree.components).find(n => n.type === 'parachute')!['deployDelay'] = 0.0001;
    expect(cdx1RecoveryDelayNote(opened.tree)).toMatch(/\(0\.0001 s\) loses its delay/);
  });

  it('S13a-3-5 r2 explains the unset, delayed second chute across readers in the full preview', () => {
    const opened = importCdx1(xml(`<Recovery>
      <Event1>True</Event1><EventType1>Apogee</EventType1><Size1>36</Size1><CD1>0.8</CD1>
      <Event2>True</Event2><EventType2>Altitude</EventType2><Altitude2>300</Altitude2><Size2>42</Size2><CD2>0.8</CD2>
      </Recovery>`));
    const [, second] = all(opened.tree.components).filter(n => n.type === 'parachute');
    delete second!['deployEvent'];
    second!['deployDelay'] = 3;
    const preview = checkFormatLoss('cdx1', { tree: opened.tree, motors: {}, launch: DEFAULT_CONDITIONS,
      configs: [], activeConfigId: null, flightData: {}, measured: { massKg: null, cgM: null } });
    expect(preview.refused).toBeNull();
    const losses = preview.losses.join('\n');
    expect(losses).toMatch(/Main.*ejection deployment becomes apogee.*when reopened in the app/);
    expect(losses).toMatch(/Main.*3 s.*slot 2.*altitude trigger.*may not open before landing/);
    expect(losses).not.toMatch(/ejection deployment becomes apogee with no delay in the \.CDX1/);
  });

  it.each([
    [true, false], [false, false], [true, true],
  ])('S13a-14-2 / Dec21:S3a-b1 agrees on omission with weight stated %s and mass typed %s', (stated, typed) => {
    const r = importCdx1(xml(`<SimulationList><Simulation>
      <SustainerEngine>Unlisted  (KIP)</SustainerEngine><SustainerLaunchWt>10</SustainerLaunchWt>
      ${typed ? '<SustainerCG>6</SustainerCG>' : ''}
      </Simulation></SimulationList>`));
    const motors = exportMotorsMap({ assigned: [], unmatchedRefs: r.motors, tree: r.tree,
      activeConfigId: r.chosenConfigId, exLibrary: () => [] });
    expect(Object.values(motors)).toEqual([expect.objectContaining({ cdx1Omission: 'unmatched' })]);
    if (typed) {
      const stage = r.tree.components[0]!;
      Object.assign(stage, retireIncludedMotorFigure(stage, 'mass'), { overrideMass: num(stage, 'overrideMass', 0) * 1.2 });
      expect(includedMotorFigures(stage)).toMatchObject({ includesMotor: true, cgM: expect.any(Number) });
    }
    const cdx1Figures = stated ? { launchMassKg: num(r.tree.components[0]!, 'overrideMass', 0) } : undefined;
    const notes: string[] = [];
    const saved = exportCdx1({ ...r, motors, ...cdx1Figures, launch: DEFAULT_CONDITIONS, notes });
    const preview = checkFormatLoss('cdx1', { tree: r.tree, motors, cdx1Figures, launch: DEFAULT_CONDITIONS,
      configs: [], activeConfigId: null, flightData: {}, measured: { massKg: null, cgM: null } });
    expect(preview.refused).toBeNull();
    expect(saved).toContain(`<SustainerLaunchWt>${stated ? typed ? '12' : '10' : '0'}</SustainerLaunchWt>`);
    expect(saved).not.toContain('Unlisted');
    const loss = typed ? /Unlisted.*The launch weight excludes this motor\./
      : stated ? /Unlisted.*launch weight still includes.*stage override/ : /Unlisted.*launch weight is unstated/;
    expect(notes.find(n => loss.test(n))).toBeDefined();
    expect(preview.losses.find(n => n.includes('Unlisted'))).toEqual(notes.find(n => loss.test(n)));
  });

  it.each(['BoatTail', 'Transition'])('refuses an invalid synthesized fin outline on %s', tag => {
    const r = importCdx1(xml('').replace('</RocketDesign>', `<${tag}><Length>3</Length><Diameter>3</Diameter>
      <RearDiameter>2</RearDiameter><Fin><Chord>-2</Chord><Span>1.2</Span><SweepDistance>0</SweepDistance>
      <TipChord>1.2</TipChord></Fin></${tag}></RocketDesign>`));
    const fin = all(r.tree.components).find(n => n.type === 'freeformfinset')!;
    expect(fin?.['points']).toEqual(KERNEL_DEFAULT_FIN_POINTS);
    expect(r.notes.join('\n')).toMatch(/outline was not used/);
  });
  it.each([[0.00004, 0], [0.0001, 0.8]])('F5 save discloses Cd %s rounded to zero with vent %s', (cd, hole) => {
    const first = importCdx1(xml(`<Recovery><Event1>True</Event1><EventType1>Apogee</EventType1>
      <Size1>36</Size1><CD1>0.8</CD1></Recovery>`));
    const chute = all(first.tree.components).find(n => n.type === 'parachute')!;
    chute['cd'] = cd;
    chute['diameter'] = 1;
    chute['spillHoleDiameter'] = hole;
    const notes: string[] = [];
    const saved = exportCdx1({ name: first.name, tree: first.tree, launch: DEFAULT_CONDITIONS, notes });
    expect(saved).toContain('<CD1>0</CD1>');
    expect(notes.join('\n')).toMatch(/Drogue.*Cd.*0.*automatic.*0\.8.*drag/i);
    expect(checkFormatLoss('cdx1', { tree: first.tree, motors: {}, launch: DEFAULT_CONDITIONS,
      configs: [], activeConfigId: null, flightData: {}, measured: { massKg: null, cgM: null } }).losses.join('\n'))
      .toMatch(/Drogue.*Cd.*0.*automatic.*0\.8.*drag/i);
    expect(kernelRecoveryCd(all(importCdx1(saved).tree.components).find(n => n.type === 'parachute')!)).toBe(0.8);
  });

  it('F5 nozzle names a Design-tab fallback once across two simulations', () => {
    const r = importCdx1(xml(`<SimulationList>
      <Simulation><SustainerEngine>J350W  (AT)</SustainerEngine><SustainerNozzleDiameter>0</SustainerNozzleDiameter></Simulation>
      <Simulation><SustainerEngine>J350W  (AT)</SustainerEngine><SustainerNozzleDiameter>0</SustainerNozzleDiameter></Simulation>
      </SimulationList>`).replace('</RocketDesign>', '<SustainerNozzle>100000</SustainerNozzle></RocketDesign>'));
    const cautions = r.notes.filter(n => n.includes('nozzle exit diameter'));
    expect(cautions).toHaveLength(1);
    expect(cautions[0]).toMatch(/SustainerNozzle.*Design tab.*100000.*in/);
    expect(cautions[0]).not.toMatch(/simulation/);
    expect(r.configs).toHaveLength(2);
    for (const cfg of r.configs) expect(Object.values(cfg.nozzles!)).toEqual([MAX_DIMENSION_M]);
  });

  it.each([['39370.1', /39370\.10 in/], ['39370.000001', /39370\.000001 in/]])(
    'F5 nozzle distinguishes source %s from the cap near the boundary', (value, shown) => {
      const r = importCdx1(xml(`<SimulationList><Simulation><SustainerEngine>J350W  (AT)</SustainerEngine>
        <SustainerNozzleDiameter>${value}</SustainerNozzleDiameter></Simulation></SimulationList>`));
      const caution = r.notes.find(n => n.includes('nozzle exit diameter'))!;
      expect(caution).toMatch(/simulation 1/);
      expect(caution).toMatch(shown);
      expect(caution).toContain('39370.00 in');
      expect(caution).not.toContain('1000.00 m exceeds');
    });

  it('S1c-3 treats RASAero zero recovery Cd as unset and cautions about automatic drag', () => {
    const first = importCdx1(xml(`<Recovery><Event1>True</Event1><EventType1>Apogee</EventType1>
      <Size1>36</Size1><CD1>0</CD1></Recovery>`));
    const chute = all(first.tree.components).find(n => n.type === 'parachute')!;
    expect(chute['cd']).toBeUndefined();
    expect(kernelRecoveryCd(chute)).toBe(0.8);
    expect(first.noteTiers).toContainEqual(expect.objectContaining({ tier: 'caution',
      text: expect.stringMatching(/Drogue.*drag coefficient of 0.*unset.*automatic Cd of 0\.8.*enter.*Cd/i) }));
  });

  it('S1c-3 discloses that an explicit app zero Cd reopens as automatic', () => {
    const first = importCdx1(xml(`<Recovery><Event1>True</Event1><EventType1>Apogee</EventType1>
      <Size1>36</Size1><CD1>0.8</CD1></Recovery>`));
    const chute = all(first.tree.components).find(n => n.type === 'parachute')!;
    chute['cd'] = 0;
    const notes: string[] = [];
    const saved = exportCdx1({ name: first.name, tree: first.tree, launch: DEFAULT_CONDITIONS, notes });
    const loss = /Drogue.*explicit.*0.*automatic.*0\.8.*drag/i;
    expect(notes.join('\n')).toMatch(loss);
    expect(checkFormatLoss('cdx1', { tree: first.tree, motors: {}, launch: DEFAULT_CONDITIONS,
      configs: [], activeConfigId: null, flightData: {}, measured: { massKg: null, cgM: null } }).losses.join('\n')).toMatch(loss);
    expect(saved).toContain('<CD1>0</CD1>');
    const reopened = all(importCdx1(saved).tree.components).find(n => n.type === 'parachute')!;
    expect(reopened['cd']).toBeUndefined();
    expect(kernelRecoveryCd(reopened)).toBe(0.8);
  });

  it('S1c-3 keeps the LEM-M2B Main automatic with its original canopy and deployment', () => {
    const file = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'LEM-M2B Scratch.CDX1'), 'utf8');
    const result = importCdx1(file);
    const main = all(result.tree.components).find(n => n.name === 'Main')!;
    expect(main['cd']).toBeUndefined();
    expect(kernelRecoveryCd(main)).toBe(0.8);
    expect(main['diameter']).toBeCloseTo(24 / 39.37, 12);
    expect(main['deployEvent']).toBe('altitude');
    expect(main['deployAltitude']).toBeCloseTo(400 / 3.28084, 12);
    expect(result.notes.join('\n')).toMatch(/Main.*drag coefficient of 0.*unset/);
  });

  it('S1c-b2 bounds nozzle diameters before switching to an inactive configuration', () => {
    const r = importCdx1(xml(`<SimulationList>
      <Simulation><SustainerEngine>J350W  (AT)</SustainerEngine><SustainerNozzleDiameter>1</SustainerNozzleDiameter></Simulation>
      <Simulation><SustainerEngine>J350W  (AT)</SustainerEngine><SustainerNozzleDiameter>100000</SustainerNozzleDiameter></Simulation>
      </SimulationList>`));
    const second = r.configs[1]!;
    const switched = applyStageNozzles(r.tree, second.nozzles!);
    expect(switched.components[0]!['nozzleExitDiameter']).toBe(MAX_DIMENSION_M);
    expect(r.notes.join('\n')).toMatch(/SustainerNozzleDiameter.*1000|1000.*SustainerNozzleDiameter/);
    const caution = r.notes.find(n => n.includes('nozzle exit diameter'))!;
    expect(caution).toMatch(/simulation 2.*100000\.00 in.*39370\.00 in/);
    expect(caution).not.toMatch(/rasaero-sim-|2540\.00508/);
  });

  it('D2 describes a design-only oversized nozzle in plain words and rounded units', () => {
    const r = importCdx1(xml('').replace('</RocketDesign>', '<SustainerNozzle>100000</SustainerNozzle></RocketDesign>'));
    const caution = r.notes.find(n => n.includes('nozzle exit diameter'))!;
    expect(caution).toMatch(/Design tab.*100000\.00 in.*39370\.00 in/);
    expect(caution).not.toMatch(/in design:|2540\.00508/);
  });
});


describe('FMT RASAero regression fixtures', () => {
const all = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap(n => [n, ...all(n.children ?? [])]);
const hardware = '<RailGuideDiameter>0.5</RailGuideDiameter><RailGuideHeight>0.25</RailGuideHeight><LaunchShoeArea>0.2</LaunchShoeArea>';
const fmtXml = (extra = '', fields = hardware) => `<RASAeroDocument><RocketDesign><NoseCone><Length>6</Length><Diameter>3</Diameter>
  <Shape>Conical</Shape></NoseCone><BodyTube><Length>30</Length><Diameter>3</Diameter>${fields}</BodyTube></RocketDesign>${extra}</RASAeroDocument>`;

describe('FMT RASAero fidelity', () => {
  const losses = (tree: RocketTree) => checkFormatLoss('cdx1', { tree, motors: {}, launch: DEFAULT_CONDITIONS,
    configs: [], activeConfigId: null, flightData: {}, measured: { massKg: null, cgM: null } }).losses.join(' ');

  it.each(['railguide', 'launchshoe'])('S1c-b2 r3 keeps recreated %s names and reports actual export conditions', kind => {
    const result = importCdx1(fmtXml());
    const part = all(result.tree.components).find(n => n['rasaeroHardware'] === kind)!;
    expect(losses(result.tree)).not.toMatch(/names are replaced[^.]*RASAero (rail guides|launch shoes)/);
    expect(losses(result.tree)).toMatch(/90.*default.*Cd.*positive.*format/s);
    part.name = 'My hardware';
    expect(losses(result.tree)).toMatch(/names are replaced[^.]*My hardware/);
  });

  it.each(['railguide', 'launchshoe'])('S1c-b2 r3 rejects zero and rounded-zero %s fields and selects a later valid pair', kind => {
    for (const height of [0, 0.000001, -0.001]) {
      const result = importCdx1(fmtXml());
      const part = all(result.tree.components).find(n => n['rasaeroHardware'] === kind)!;
      part['height'] = height;
      const notes: string[] = [];
      const saved = exportCdx1({ name: result.name, tree: result.tree, launch: DEFAULT_CONDITIONS, notes });
      const doc = parseXml(saved, 'RASAero');
      expect(doc.querySelector(kind === 'railguide' ? 'RailGuideDiameter' : 'LaunchShoeArea')?.textContent).toBe('0');
      expect(notes.join(' ')).toMatch(/fields are not kept/);
      expect(importCdx1(saved).notes.join(' ')).not.toContain('do not both state positive dimensions');
      const parent = all(result.tree.components).find(n => n.children?.includes(part))!;
      parent.children!.push({ ...part, id: 'valid-pair', height: 0.01 });
      const next = parseXml(exportCdx1({ name: result.name, tree: result.tree, launch: DEFAULT_CONDITIONS }), 'RASAero');
      expect(Number(next.querySelector(kind === 'railguide' ? 'RailGuideHeight' : 'LaunchShoeArea')?.textContent)).toBeGreaterThan(0);
    }
  });

  it.each(['Booster', 'FinCan'])('S1c-b2 r3 shares hardware precision and name selection on %s', tag => {
    const source = fmtXml('', '').replace('</RocketDesign>', `<${tag}><Length>10</Length><Diameter>3.2</Diameter>
      <Location>36</Location><Offset>-10</Offset>${hardware}</${tag}></RocketDesign>`);
    const result = importCdx1(source);
    expect(losses(result.tree)).not.toMatch(/names are replaced[^.]*RASAero (rail guides|launch shoes)/);
    const guide = all(result.tree.components).find(n => n['rasaeroHardware'] === 'railguide')!;
    const shoe = all(result.tree.components).find(n => n['rasaeroHardware'] === 'launchshoe')!;
    guide['width'] = 0.000001;
    shoe['width'] = 0;
    const notes: string[] = [];
    const saved = parseXml(exportCdx1({ name: result.name, tree: result.tree, launch: DEFAULT_CONDITIONS, notes }), 'RASAero');
    expect(saved.querySelector(`${tag} > RailGuideDiameter`)?.textContent).toBe('0');
    expect(saved.querySelector(`${tag} > LaunchShoeArea`)?.textContent).toBe('0');
    expect(notes.filter(n => n.includes('fields are not kept'))).toHaveLength(2);
    expect(losses(result.tree)).toMatch(/names are replaced[^.]*RASAero rail guides/);
  });

  it.each(['plateAngle', 'cdFrontal', 'dragClass', 'count'])('S1c-b2 r3 describes edited %s fallback as grouped protuberance area', field => {
    const result = importCdx1(fmtXml());
    const part = all(result.tree.components).find(n => n['rasaeroHardware'] === 'railguide')!;
    part[field] = field === 'dragClass' ? 'streamlinedbase' : field === 'count' ? 3 : field === 'plateAngle' ? Math.PI / 4 : 0.8;
    const notes: string[] = [];
    const saved = exportCdx1({ name: result.name, tree: result.tree, launch: DEFAULT_CONDITIONS, notes });
    expect(notes.join(' ')).toContain('grouped protuberance frontal area on a regular sustainer body tube');
    if (field === 'dragClass') expect(Number(parseXml(saved, 'RASAero').querySelector('StreamlinedWithBaseDrag')?.textContent)).toBeGreaterThan(0);
  });

  it('HF14 r3 uses the last duplicate event for both tools\' pairing', () => {
    const slots = [1, 2].map(slot => `<Event${slot}>True</Event${slot}>
      ${slot === 1 ? '<EventType1>Altitude</EventType1>' : ''}<EventType${slot}>Apogee</EventType${slot}>
      <DeviceType${slot}>Parachute</DeviceType${slot}><Altitude${slot}>0</Altitude${slot}>
      <Size${slot}>36</Size${slot}><CD${slot}>0.8</CD${slot}>`).join('');
    const result = importCdx1(fmtXml(`<Recovery>${slots}</Recovery>`, ''));
    const notes = result.noteTiers?.filter(n => n.kind === 'I04.recovery-event');
    expect(notes).toHaveLength(1);
    expect(notes?.find(n => n.text.includes('slot 2'))?.text).toMatch(/Altitude2.*0.*may not open before landing/);
    expect(all(result.tree.components).find(n => n.name === 'Main')?.['deployEvent']).toBe('apogee');
  });

  it.each([1, 2])('HF14 r3 names the program omitting recovery slot %s', slot => {
    const slots = [1, 2].map(index => `<Event${index}>True</Event${index}><EventType${index}>${index === slot ? ' None ' : 'Altitude'}</EventType${index}>
      <DeviceType${index}>Parachute</DeviceType${index}><Altitude${index}>500</Altitude${index}>
      <Size${index}>36</Size${index}><CD${index}>0.8</CD${index}>`).join('');
    const result = importCdx1(fmtXml(`<Recovery>${slots}</Recovery>`, ''));
    const notes = result.noteTiers?.filter(n => n.kind === 'I04.recovery-event' && n.text.includes(`slot ${slot}`));
    expect(notes).toHaveLength(1);
    expect(notes?.[0]?.text).toMatch(/Desktop OpenRocket.*would keep this device.*app omits this recovery device/s);
  });

  it('S1c-b2 imports two guides and two shoes with stated frontal areas and exports their original fields after an ork save', () => {
    const result = importCdx1(fmtXml());
    const bumps = all(result.tree.components).filter(n => (n.type as string) === 'protuberance');
    expect(bumps).toHaveLength(2);
    const guide = bumps.find(n => n['rasaeroHardware'] === 'railguide')!;
    const shoe = bumps.find(n => n['rasaeroHardware'] === 'launchshoe')!;
    expect(guide).toMatchObject({ dragClass: 'plate', count: 2 });
    expect(guide['width']).toBeCloseTo(0.5 / 39.37, 12);
    expect(guide['height']).toBeCloseTo(0.25 / 39.37, 12);
    expect(protuberanceFrontalArea(guide)).toBeCloseTo(2 * 0.5 * 0.25 / 39.37 ** 2, 12);
    expect(protuberanceFrontalArea(shoe)).toBeCloseTo(2 * 0.2 / 39.37 ** 2, 12);
    expect(result.notes.join(' ')).toMatch(/rail guides.*launch shoes.*drag/s);
    const conversions = result.noteTiers?.filter(n => n.text.includes('created two'));
    expect(conversions).toHaveLength(2);
    expect(conversions?.every(n => n.kind === 'I04.enum' && n.tier === 'caution')).toBe(true);
    const tree = importOrk(exportOrk({ name: result.name, tree: result.tree })).tree;
    const saved = exportCdx1({ name: result.name, tree, launch: DEFAULT_CONDITIONS });
    expect(saved.replaceAll('\n', '')).toContain(hardware);
    const reopened = all(importCdx1(saved).tree.components).filter(n => (n.type as string) === 'protuberance');
    expect(reopened).toHaveLength(2);
    expect(reopened.map(protuberanceFrontalArea)).toEqual(bumps.map(protuberanceFrontalArea));
  });

  it.each(['<DeviceType1> Parachute </DeviceType1>', '<DeviceType1></DeviceType1>', '<DeviceType1>Parachute</DeviceType1><Event1> true </Event1>'])('HF14 cautions when normalized recovery flies a device desktop omits: %s', fields => {
    const result = importCdx1(fmtXml(`<Recovery><Event1>True</Event1><EventType1>Altitude</EventType1>
      <Altitude1>500</Altitude1><Size1>36</Size1><CD1>0.8</CD1>${fields}
      <Event2>False</Event2><EventType2>None</EventType2><DeviceType2>None</DeviceType2></Recovery>`, ''));
    expect(all(result.tree.components).some(n => n.type === 'parachute')).toBe(true);
    expect(result.noteTiers?.some(n => n.kind === 'I04.recovery-event' && n.tier === 'caution' && /slot 1.*desktop OpenRocket.*untrimmed.*omit.*recovery/i.test(n.text))).toBe(true);
  });

  it.each(['Booster', 'FinCan'])('S1c-b2 sweeps %s hardware and names an edited class lost on save', tag => {
    const source = fmtXml().replace('</RocketDesign>', `<${tag}><Length>10</Length><Diameter>3.2</Diameter>
      <Location>36</Location><Offset>-10</Offset>${hardware}</${tag}></RocketDesign>`);
    const first = importCdx1(source);
    const notes: string[] = [];
    const saved = exportCdx1({ name: first.name, tree: first.tree, launch: DEFAULT_CONDITIONS, notes });
    const second = importCdx1(saved);
    if (tag === 'FinCan') {
      const can = second.tree.components[0]!.children!.at(-1)!;
      expect(can['rasaeroPart']).toBe('fincan');
      expect(can.children!.some(n => n['rasaeroPart'] === 'fincanliner')).toBe(true);
    }
    expect(all(second.tree.components).filter(n => n['rasaeroHardware'])).toHaveLength(4);
    const extraGuide = all(first.tree.components).filter(n => n['rasaeroHardware'] === 'railguide')[1]!;
    extraGuide['dragClass'] = 'streamlined';
    exportCdx1({ name: first.name, tree: first.tree, launch: DEFAULT_CONDITIONS, notes });
    expect(notes.join(' ')).toMatch(/rail guides.*fields are not kept.*drag.*Save .ork/s);
  });

  it.each([['0', '0'], ['0.5', '0'], ['0', '0.5'], ['-1', '0.5']])('S1c-b2 requires two positive guide dimensions: %s / %s', (diameter, height) => {
    const result = importCdx1(fmtXml('', `<RailGuideDiameter>${diameter}</RailGuideDiameter><RailGuideHeight>${height}</RailGuideHeight>`));
    expect(all(result.tree.components).some(n => n['rasaeroHardware'])).toBe(false);
    expect(result.notes.some(n => /RailGuideDiameter.*drag are omitted/.test(n))).toBe(diameter !== '0' || height !== '0');
  });

  it.each([' Altitude ', ' None '])('HF14 sibling cautions on a padded event type: %s', event => {
    const result = importCdx1(fmtXml(`<Recovery><Event1>True</Event1><EventType1>${event}</EventType1>
      <DeviceType1>Parachute</DeviceType1><Altitude1>500</Altitude1><Size1>36</Size1><CD1>0.8</CD1>
      <Event2>False</Event2></Recovery>`, ''));
    expect(result.noteTiers?.some(n => n.tier === 'caution' && /untrimmed.*deployment.*landing speed/.test(n.text))).toBe(true);
  });

  it.each(['', ' Parachute', 'Parachute ', 'Streamer'])('HF14 r2 keeps one paired-apogee warning for first device %j', device => {
    const slots = [1, 2].map(slot => `<Event${slot}>true</Event${slot}><EventType${slot}>Apogee</EventType${slot}>
      <DeviceType${slot}>${slot === 1 ? device : 'Parachute'}</DeviceType${slot}>
      <Altitude${slot}>0</Altitude${slot}><Size${slot}>36</Size${slot}><CD${slot}>0.8</CD${slot}>`).join('');
    const result = importCdx1(fmtXml(`<Recovery>${slots}</Recovery>`, ''));
    const notes = result.noteTiers?.filter(n => n.kind === 'I04.recovery-event');
    expect(notes).toHaveLength(1);
    expect(notes?.[0]?.tier).toBe('caution');
    expect(notes?.[0]?.text).toContain('Desktop OR omits slot 1');
    expect(notes?.[0]?.text).toContain('Do not assume both devices will be present');
    expect(notes?.[0]?.text).toContain('at 0 ft it may not open before landing');
  });

  it.each(['numbers', 'unknown event', 'paired numbers'])('HF14 r2 combines overlapping recovery warnings per slot: %s', scenario => {
    const paired = scenario === 'paired numbers';
    const first = `<Event1>true</Event1><EventType1>${scenario === 'unknown event' ? ' Unexpected ' : paired ? 'Apogee' : 'Altitude'}</EventType1>
      <DeviceType1> Parachute </DeviceType1><Altitude1>0</Altitude1><Size1>36</Size1><CD1>${scenario === 'unknown event' ? '0.8' : 'bad'}</CD1>`;
    const second = paired ? '<Event2>true</Event2><EventType2>Apogee</EventType2><DeviceType2>Parachute</DeviceType2><Altitude2>0</Altitude2><Size2>36</Size2><CD2>0.8</CD2>' : '<Event2>false</Event2>';
    const result = importCdx1(fmtXml(`<Recovery>${first}${second}</Recovery>`, ''));
    const notes = result.noteTiers?.filter(n => n.kind === 'I04.recovery-event');
    expect(notes).toHaveLength(paired ? 2 : 1);
    const text = notes?.map(n => n.text).join(' ') ?? '';
    expect(text).toContain('untrimmed recovery values');
    expect(text).toContain('landing speed can differ');
    if (scenario === 'unknown event') {
      expect(text).toContain('unknown event');
      expect(text).toContain('using apogee');
    } else {
      expect(text).toContain('CD1');
      expect(text).toContain('desktop OpenRocket 24.12 cannot import this file');
    }
    expect(all(result.tree.components).filter(n => n.type === 'parachute').map(n => n['deployEvent']))
      .toEqual(paired ? ['apogee', 'apogee'] : [scenario === 'unknown event' ? 'apogee' : 'altitude']);
  });

  it.each([1, 2])('HF14 r2 takes the last paired-slot %s device without a false size-mismatch receipt', slot => {
    const slots = [1, 2].map(index => `<Event${index}>true</Event${index}><EventType${index}>Apogee</EventType${index}>
      <DeviceType${index}>Parachute</DeviceType${index}><Altitude${index}>0</Altitude${index}>
      <Size${index}>36</Size${index}><CD${index}>0.8</CD${index}>`).join('');
    const result = importCdx1(fmtXml(`<Recovery>${slots}<DeviceType${slot}>None</DeviceType${slot}></Recovery>`, ''));
    const notes = result.noteTiers?.filter(n => n.kind === 'I04.recovery-event');
    expect(notes).toHaveLength(1);
    expect(notes?.map(n => n.text).join(' ')).not.toContain('the app uses trimmed fields');
    expect(notes?.map(n => n.text).join(' ')).toContain('at 0 ft it may not open before landing');
    expect(all(result.tree.components).filter(n => n.type === 'parachute').map(n => n['diameter']))
      .toEqual(slot === 1 ? [0, 36 / 39.37] : [36 / 39.37, 0]);
  });
});

});

describe('FMT optional corpus measurement', () => {
// Explicit measurement, kept out of the normal suite: serial app-path flights,
// no pinned upstream motors or dates and no local paths in the test.
afterEach(() => vi.unstubAllGlobals());
it.skipIf(process.env['FMT_MEASURE'] !== '1')('measures nonzero tester CDX1 hardware through app import and Launch', async () => {
  const root = referenceDir('User files');
  expect(root).not.toBeNull();
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline measurement'); }));
  const files: string[] = [];
  const motorFiles: string[] = [];
  const scan = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) scan(path);
      else if (/\.cdx1$/i.test(path)) files.push(path);
      else if (/\.eng$/i.test(path)) motorFiles.push(path);
    }
  };
  scan(root!);
  const withoutHardware = (tree: RocketTree): RocketTree => {
    const keep = (nodes: ComponentNode[]): ComponentNode[] => nodes.filter(n => !n['rasaeroHardware'])
      .map(n => ({ ...n, ...(n.children ? { children: keep(n.children) } : {}) }));
    return { ...tree, components: keep(tree.components) };
  };
  const rows: unknown[] = [];
  for (const file of files) {
    const source = readFileSync(file);
    const doc = parseXml(source.toString('utf8'), 'RASAero');
    if (!Array.from(doc.querySelectorAll('RailGuideDiameter, RailGuideHeight, LaunchShoeArea'))
      .some(el => Number(el.textContent) !== 0)) continue;
    localStorage.clear();
    const imported = importCdx1(source);
    const context = { launch: DEFAULT_CONDITIONS, text: { mass: (n: number) => `${n} kg`, length: (n: number) => `${n} m` } };
    let plan = planImport(imported, await resolveImportMotors(imported), context);
    const exFiles: string[] = [];
    if (process.env['FMT_MEASURE_EX'] === '1') {
      if (!Object.keys(plan.unmatchedRefs).length) continue;
      const unresolved = Object.values(plan.unmatchedRefs).map(ref => ref.designation);
      for (const motorFile of motorFiles) {
        const motors = parseEng(readFileSync(motorFile, 'utf8')).filter(m => unresolved.includes(m.designation));
        if (motors.length) { addExMotors(motors); exFiles.push(relative(root!, motorFile)); }
      }
      plan = planImport(imported, await resolveImportMotors(imported), context);
    }
    const state = { ...plan.snapshot, unmatchedRefs: plan.unmatchedRefs };
    try {
      const before = await simulateDesign({ ...state, tree: withoutHardware(state.tree) });
      const after = await simulateDesign(state);
      rows.push({ file: relative(root!, file), exFiles, motorCount: Object.keys(state.mountMotors).length,
        before: before.result.summary, after: after.result.summary });
    } catch (error) {
      rows.push({ file: relative(root!, file), unflown: String(error), unmatchedRefs: plan.unmatchedRefs });
    }
  }
  console.log('FMT_CORPUS', JSON.stringify({ cdx1Files: files.length, affectedFiles: rows.length, rows }));
}, 300_000);

});
