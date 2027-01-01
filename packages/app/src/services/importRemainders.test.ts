// @vitest-environment node
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { OrkRocket, type ComponentNode } from '@online-openrocket/engine';
import { beforeAll, expect, it } from 'vitest';
import { referenceRoots } from '../../../../scripts/reference-docs.mjs';
import { exportOrk, importOrk } from './orkFile.js';
import { exportRkt, importRkt, resolveRktStaging } from './rocksimFile.js';
import { importCdx1, loadRasaeroMotorNames } from './rasaeroFile.js';
import { resolveDbRow } from './motorMatch.js';
import { configurationImportNotes } from './importApply.js';
import { planHeadlessImport } from './simulateFile.js';
import { applyOpenMotorChoices } from './openMotorChoices.js';
import { fieldLimit } from '../tree/schema.js';
import { setXmlParser } from './xmlParse.js';
import { jsXmlParser } from './xmlParseJs.js';
import { decodeXml } from './xmlUtil.js';
import { unpackDesignXml } from './orkLargeFile.js';
import type { MotorDbEntry } from './motorDb.js';
import type { MountMotor } from '../model/design.js';

beforeAll(() => setXmlParser(jsXmlParser));

function importNoteKinds(opened: { noteTiers?: { kind: string }[]; configs?: { stageMassNoteKinds?: string[] }[] }) {
  return new Set([
    ...(opened.noteTiers ?? []).map(note => note.kind),
    ...(opened.configs ?? []).flatMap(config => config.stageMassNoteKinds ?? []),
  ]);
}

const ork = (parts: string, creator = 'OpenRocket 22.02', extra = '') =>
  `<openrocket version="1.8" creator="${creator}"><rocket><name>Example</name><subcomponents><stage><subcomponents>
    ${parts}</subcomponents></stage></subcomponents></rocket>${extra}</openrocket>`;
const rkt = (upper: string, lower = '', engines = '') =>
  `<RockSimDocument><DesignInformation><RocketDesign><Name>Example</Name><StageCount>${lower ? 2 : 1}</StageCount>
    <Stage3Parts>${upper}</Stage3Parts>${lower ? `<Stage2Parts>${lower}</Stage2Parts>` : ''}
    </RocketDesign></DesignInformation><SimulationResultsList>${engines}</SimulationResultsList></RockSimDocument>`;
const tube = (serial: number, extra = '') => `<BodyTube><Name>Tube ${serial}</Name><SerialNo>${serial}</SerialNo>
  <Len>150</Len><OD>40</OD><ID>38</ID><IsMotorMount>1</IsMotorMount>${extra}</BodyTube>`;
const engine = (serial: number, delay = 4, extra = '') => `<EngineSet><EngineCode>Fictional${serial}</EngineCode>
  <EngineMfg>Example</EngineMfg><MountSerialNo>${serial}</MountSerialNo><EjectionDelay>${delay}</EjectionDelay>${extra}</EngineSet>`;
const cdx = (parts: string, sims = '') => `<RASAeroDocument><RocketDesign>${parts}<CP>0</CP></RocketDesign>
  <SimulationList>${sims}</SimulationList></RASAeroDocument>`;
const cdxTube = (tag = 'BodyTube', more = '') =>
  `<${tag}><PartType>${tag}</PartType><Length>20</Length><Diameter>3</Diameter>${more}</${tag}>`;
const all = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap(n => [n, ...all(n.children ?? [])]);
const motor = (designation: string, ejectionDelay = 4): MountMotor => ({
  label: designation, meta: { label: designation }, ignition: { event: 'automatic', delay: 0 },
  spec: { designation, diameter: 0.029, length: 0.1, cgX: 0.05, times: [0, 1, 2],
    thrusts: [0, 40, 0], masses: [0.08, 0.06, 0.06], ejectionDelay },
});

it.each(['podset', 'parallelstage', 'boosterset'])('F1-3 uses radial placement and axial station for %s', tag => {
  const radius = (method: string, radial: number, position: string, offset: number, creator?: string) => {
    const result = importOrk(ork(`<nosecone><aftradius>0.04</aftradius></nosecone><bodytube><length>0.3</length><radius>0.05</radius>
      <subcomponents><${tag}><radiusoffset method="${method}">${radial}</radiusoffset>
      <axialoffset method="${position}">${offset}</axialoffset><subcomponents><bodytube><name>Pod tube</name>
      <length>0.1</length><radius>auto 0.025</radius></bodytube></subcomponents></${tag}></subcomponents></bodytube>`, creator));
    if (method === 'relative' && radial === 0 && creator === undefined) {
      expect(result.notes.join('\n')).toContain('kept the stored automatic diameters');
    }
    return all(result.tree.components).find(n => n.name === 'Pod tube')!.outerRadius;
  };
  expect(radius('relative', 0, 'top', 0.1)).toBe(0.025);
  expect(radius('surface', 0, 'top', 0.1)).toBe(0.025);
  expect(radius('relative', -0.05, 'top', 0.1)).toBe(0.05);
  expect(radius('free', 0, 'top', 0.1)).toBe(0.05);
  expect(radius('coaxial', 0, 'top', 0)).toBe(0.04);
  expect(radius('coaxial', 0, 'bottom', 0)).toBe(0.05);
  expect(radius('coaxial', 0, 'top', -0.01)).toBe(0.04);
  expect(radius('coaxial', 0, 'absolute', 0.06)).toBe(0.04);
  expect(radius('coaxial', 0, 'absolute', 0.08)).toBe(0.05);
  expect(radius('relative', 0, 'top', 0.1, 'OpenRocket 24.12')).toBe(0.025);
});

it.each(['parachute', 'streamer', 'shockcord', 'masscomponent'])('F1-2 conserves packed volume for %s', tag => {
  const keys = tag === 'masscomponent' ? ['radius', 'length'] as const : ['packedRadius', 'packedLength'] as const;
  const packed = (radius: string, length = '<packedlength>0.08</packedlength>', thickness = '0.01', creator?: string, radiusFirst = false) => {
    const radiusField = `<packedradius>${radius}</packedradius>`;
    const opened = importOrk(ork(`<bodytube><radius>0.05</radius><thickness>${thickness}</thickness>
      <subcomponents><${tag}>${radiusFirst ? radiusField + length : length + radiusField}</${tag}></subcomponents></bodytube>`, creator));
    const part = all(opened.tree.components).find(n => n.type === tag)!;
    return [...keys.map(key => part[key]), opened.notes.join('\n')];
  };
  expect(packed('auto 0.02')[0]).toBeCloseTo(0.04);
  expect(packed('auto 0.02')[1]).toBeCloseTo(0.02);
  expect(packed('auto 0.02')[2]).toContain('packed length');
  expect(packed('auto 0.02', '')[1]).toBeCloseTo((tag === 'masscomponent' ? 0.02 : 0.025) / 4, 9);
  expect(packed('auto 0.04')[1]).toBe(0.08);
  // 0.05 - 0.022 is 0.028 only to the last digits: nothing changed, so nothing is resized or said.
  expect(0.05 - 0.022).not.toBe(0.028);
  expect(packed('auto 0.028', undefined, '0.022').slice(1)).toEqual([0.08, expect.not.stringContaining('packed length')]);
  expect(packed('auto 0.02', undefined, 'filled')[1]).toBe(0.08);
  expect(packed('auto 0.02', undefined, undefined, 'OpenRocket 24.12')[1]).toBe(0.08);
  expect(packed('auto 0.02', undefined, undefined, undefined, true)).toEqual([expect.closeTo(0.04), 0.08,
    expect.not.stringContaining('packed length')]);
  expect(packed('auto 0.02', '<packedlength/>', undefined, undefined, true)[1])
    .toBeCloseTo((tag === 'masscomponent' ? 0.02 : 0.025) / 4, 9);
});

it('F1-3 checks the host tube’s enclosing pod even when the nested pod is coaxial', () => {
  const open = (placement: 'free' | 'coaxial') => importOrk(ork(`<bodytube><length>0.5</length><radius>0.05</radius>
    <subcomponents><podset><radiusoffset method="${placement}">0.06</radiusoffset>
    <subcomponents><bodytube><length>0.3</length><radius>0.04</radius>
    <subcomponents><podset><radiusoffset method="coaxial">0</radiusoffset>
    <subcomponents><bodytube><name>Inner pod tube</name><length>0.1</length><radius>auto 0.025</radius>
    </bodytube></subcomponents></podset></subcomponents></bodytube></subcomponents></podset></subcomponents></bodytube>`));
  const offAxis = open('free');
  const onAxis = open('coaxial');
  expect(all(offAxis.tree.components).find(n => n.name === 'Inner pod tube')?.outerRadius).toBe(0.025);
  expect(all(onAxis.tree.components).find(n => n.name === 'Inner pod tube')?.outerRadius).toBe(0.04);
});

it('counts a planted file under its stable import note kind', () => {
  const opened = importOrk(ork(`<bodytube><radius>0.05</radius><length>0.3</length>
    <subcomponents><podset><radiusoffset method="relative">0</radiusoffset>
    <subcomponents><bodytube><radius>auto 0.025</radius></bodytube></subcomponents></podset></subcomponents></bodytube>`));
  expect(importNoteKinds(opened).has('I21.legacy-assembly-radius')).toBe(true);
});

it('F1-2 reports when a growing packed length hits the field limit', () => {
  const limit = fieldLimit('parachute', 'packedLength')!.hmax!;
  const opened = importOrk(ork(`<bodytube><radius>0.02</radius><thickness>0.01</thickness>
    <subcomponents><parachute><name>Long packing</name><packedlength>${limit / 2}</packedlength>
    <packedradius>auto 0.025</packedradius></parachute></subcomponents></bodytube>`));
  expect(all(opened.tree.components).find(n => n.name === 'Long packing')?.packedLength).toBe(limit);
  expect(opened.notes).toContainEqual(expect.stringMatching(/Long packing.*length limit/));
});

it('F3-3 discloses a lower detachable motor without changing the saved ignition', () => {
  const pod = (serial: number) => `<ExternalPod><Name>Detachable pod</Name><Detachable>1</Detachable>
    <AttachedParts>${tube(serial)}</AttachedParts></ExternalPod>`;
  const open = (upper: string, lower: string, refs: string) =>
    importRkt(rkt(upper, lower, `<SimulationResults>${refs}</SimulationResults>`));
  const imported = open(tube(1), tube(2, `<AttachedParts>${pod(3)}</AttachedParts>`), engine(1) + engine(3));
  const cfg = imported.configs[0]!;
  const [upper, booster] = Object.values(cfg.motors);
  expect(upper?.ignitionEvent).toBe('ejectioncharge');
  expect(imported.noteTiers!.some(n => n.kind === 'I11.rocksim-ignition-source')).toBe(true);
  const matched = Object.fromEntries(Object.entries(cfg.motors).map(([id, ref]) => [id, motor(ref.designation)]));
  const staged = resolveRktStaging(imported.rktStaging!, imported.tree, cfg, matched, undefined, new Set());
  expect(staged?.notes.join('\n')).toContain('cannot trigger this motor');
  expect(staged?.ignitions[upper!.mountId!]?.event).toBe('ejectioncharge');
  expect(booster?.ignitionEvent ?? 'automatic').toBe('automatic');
  const axial = open(tube(1), tube(2), engine(1) + engine(2));
  expect(axial.noteTiers!.some(n => n.kind === 'I11.rocksim-ignition-source')).toBe(false);
  const lowerWithPod = tube(2, `<AttachedParts>${pod(3)}</AttachedParts>`);
  const withTrueSource = open(tube(1), lowerWithPod, engine(1) + engine(2) + engine(3));
  expect(withTrueSource.noteTiers!.some(n => n.kind === 'I11.rocksim-ignition-source')).toBe(false);
  const afterMatch = withTrueSource.configs[0]!;
  const left = Object.fromEntries(Object.values(afterMatch.motors).filter(ref => ref.designation !== 'Fictional2')
    .map(ref => [ref.mountId!, motor(ref.designation)]));
  expect(resolveRktStaging(withTrueSource.rktStaging!, withTrueSource.tree, afterMatch, left)?.notes.join('\n'))
    .toContain('cannot trigger this motor');
});

it('v0.298 r3 gives one staging caution for a plugged detachable source while keeping burnout ignition', () => {
  const pod = `<ExternalPod><Name>Detachable pod</Name><Detachable>1</Detachable>
    <AttachedParts>${tube(3)}</AttachedParts></ExternalPod>`;
  const sameMotor = engine(4).replace('Fictional4', 'Fictional1');
  const opened = importRkt(rkt(tube(1) + tube(4), tube(2, `<AttachedParts>${pod}</AttachedParts>`),
    `<SimulationResults>${engine(1)}${sameMotor}${engine(3, -2)}</SimulationResults>`));
  const cfg = opened.configs[0]!;
  const motors = Object.fromEntries(Object.entries(cfg.motors)
    .map(([id, ref]) => [id, motor(ref.designation, ref.delay)]));
  const staging = (lines: string[]) => lines.filter(line => /waits for burnout|after that stage's burnout/.test(line));
  expect(staging(opened.notes)).toEqual([expect.stringMatching(/RockSim counts.*waits for burnout.*no other loaded motor can/)]);
  const upper = Object.entries(cfg.motors).filter(([, ref]) => ref.designation === 'Fictional1');
  expect(upper.map(([, ref]) => ref.ignitionEvent)).toEqual(['burnout', 'burnout']);
  const confirmed = resolveRktStaging(opened.rktStaging!, opened.tree, cfg, motors, motors, new Set())!;
  expect(staging(confirmed.notes)).toEqual(staging(opened.notes));
  expect(upper.map(([id]) => confirmed.ignitions[id]?.event)).toEqual(['burnout', 'burnout']);
});

it('F3-2 cautions for solid bored parts with no active known mass', () => {
  const solid = '<ConstructionType>0</ConstructionType><CoreDia>10</CoreDia>';
  const transition = (name: string, extra: string) => `<Transition><Name>${name}</Name><FrontDia>40</FrontDia><RearDia>20</RearDia>${extra}</Transition>`;
  const opened = importRkt(rkt(`<NoseCone><Name>Bored nose</Name>${solid}</NoseCone>${tube(1)}
    ${transition('Bored tail', solid)}${transition('Weighed tail', solid + '<UseKnownMass>1</UseKnownMass><KnownMass>9</KnownMass>')}
    ${transition('Hollow tail', '<ConstructionType>1</ConstructionType><CoreDia>10</CoreDia>')}`));
  const notes = opened.noteTiers!.filter(n => n.kind === 'I17.rocksim-solid-core');
  expect(notes.map(n => n.text)).toEqual([expect.stringContaining('Bored nose'), expect.stringContaining('Bored tail')]);
});

it('F3-4 cautions about the simulation overhang and retains the tube value, including stated zero', () => {
  const opened = importRkt(rkt(tube(1, '<EngineOverhang>12.7</EngineOverhang>') + tube(2, '<EngineOverhang>0.50038</EngineOverhang>'), '', `<SimulationResults>
    ${engine(1, 4, '<EngineOverhang>0</EngineOverhang>')}</SimulationResults><SimulationResults>
    ${engine(1, 4, '<EngineOverhang>12.7</EngineOverhang>')}</SimulationResults><SimulationResults>
    ${engine(2, 4, '<EngineOverhang>0.50000</EngineOverhang>')}</SimulationResults><SimulationResults>
    ${engine(2, 4, '<EngineOverhang>10.6</EngineOverhang>')}</SimulationResults><SimulationResults>
    ${engine(2, 4, '<EngineOverhang>9.5</EngineOverhang>')}</SimulationResults>`));
  expect(all(opened.tree.components).find(n => n.type === 'bodytube')!.motorOverhang).toBeCloseTo(0.0127);
  expect(opened.configs).toHaveLength(2);
  expect(opened.noteTiers!.filter(n => n.kind === 'I12.rocksim-overhang')).toEqual([
    expect.objectContaining({ tier: 'caution', text: expect.stringContaining('Simulation 1') }),
    expect.objectContaining({ tier: 'caution', text: expect.stringContaining('Simulation 4') }),
  ]);
});

it('F3-4 only compares overhangs with the mount named by the simulation', () => {
  const mount = (serial: number, angle: number, overhang: number) => tube(serial, `<IsInsideTube>1</IsInsideTube>
    <RadialLoc>10</RadialLoc><RadialAngle>${angle}</RadialAngle><EngineOverhang>${overhang}</EngineOverhang>`);
  const opened = importRkt(rkt(tube(1, `<AttachedParts>${mount(2, 0, 0)}${mount(3, Math.PI, 5)}</AttachedParts>`), '',
    `<SimulationResults>${engine(2, 4, '<EngineOverhang>0</EngineOverhang>')}
      ${engine(2, 5, '<EngineOverhang>0</EngineOverhang>')}</SimulationResults>`));
  const loaded = new Set(Object.keys(opened.configs[0]!.motors));
  const mounts = all(opened.tree.components).filter(n => loaded.has(n.id!));
  expect(mounts.map(n => n.name)).toEqual(['Tube 2', 'Tube 3']);
  expect(opened.noteTiers?.filter(n => n.kind === 'I12.rocksim-overhang')).toEqual([]);
});

it('v0.298 r3 groups six mount names by overhang pair across folded simulations', () => {
  const mounts = [1, 2, 3, 4, 5, 6];
  const simulation = (value: (id: number) => number) => `<SimulationResults>${mounts
    .map(id => engine(id, 4, `<EngineOverhang>${value(id)}</EngineOverhang>`)).join('')}</SimulationResults>`;
  const opened = importRkt(rkt(mounts.map(id => tube(id, '<EngineOverhang>20</EngineOverhang>')).join(''), '',
    simulation(() => 30) + simulation(() => 30) + simulation(id => id === 6 ? 40 : 30)));
  expect(opened.configs).toHaveLength(1);
  const cautions = opened.noteTiers!.filter(note => note.kind === 'I12.rocksim-overhang').map(note => note.text);
  expect(cautions).toEqual([
    expect.stringMatching(/Simulation 1 gives “Tube 1”, “Tube 2” and 4 more/),
    expect.stringMatching(/Simulation 3 gives “Tube 6”/),
  ]);
});

it.each(['0.5', '0.50000', '0.50038'])('v0.298 r3 ignores RockSim’s default overhang %s', value => {
  const opened = importRkt(rkt(tube(1, '<EngineOverhang>30</EngineOverhang>'), '', `<SimulationResults>
    ${engine(1, 4, `<EngineOverhang>${value}</EngineOverhang>`)}</SimulationResults>`));
  expect(opened.noteTiers!.filter(note => note.kind === 'I12.rocksim-overhang')).toEqual([]);
});

it.each([[20, 30, true], [30, 40, true], [20, 29.9999, false]])(
  'v0.298 r3 checks the 10 mm overhang threshold for %s and %s mm', (tubeMm, statedMm, cautioned) => {
    const opened = importRkt(rkt(tube(1, `<EngineOverhang>${tubeMm}</EngineOverhang>`), '',
      `<SimulationResults>${engine(1, 4, `<EngineOverhang>${statedMm}</EngineOverhang>`)}</SimulationResults>`));
    expect(importNoteKinds(opened).has('I12.rocksim-overhang')).toBe(cautioned);
  });

const catalogue = ['F41X', 'F42X', 'F43X'].map((designation): MotorDbEntry => ({
  designation, commonName: designation, motorId: designation, manufacturerAbbrev: 'AT',
  diameter: 29, length: 100, totalWeightG: 80, delays: '4', availability: 'regular', type: 'SU',
  impulseClass: 'F', avgThrustN: 40, totImpulseNs: 40, burnTimeS: 2, propWeightG: 20,
}));
const stageSim = (middle = 'NoThrust', lower = 'F43X  (AT)') => `<Simulation>
  <SustainerEngine>F41X  (AT)</SustainerEngine><IncludeBooster1>True</IncludeBooster1>
  <Booster1Engine>${middle}</Booster1Engine><IncludeBooster2>True</IncludeBooster2>
  <Booster2Engine>${lower}</Booster2Engine></Simulation>`;

it('F4-1 carries the missing intermediate burnout into the Apply notes', async () => {
  const body = cdxTube() + cdxTube('Booster') + cdxTube('Booster');
  const opened = importCdx1(cdx(body, stageSim() + stageSim('F42X  (AT)') + stageSim('NoThrust', 'NoThrust')), { catalogue });
  const [gap, complete, launch] = opened.configs;
  expect(gap!.stageMassNoteKinds).toContain('I11.staging-unresolved');
  expect(gap!.stageMassNotes!.join('\n')).toContain('this motor will not ignite');
  expect(opened.notes.filter(n => n.includes('this motor will not ignite'))).toHaveLength(1);
  expect(configurationImportNotes({ ...gap!, motors: {} })).toContainEqual(expect.objectContaining({
    kind: 'I11.staging-unresolved', tier: 'caution', text: expect.stringContaining('this motor will not ignite'),
  }));
  expect(complete!.stageMassNoteKinds).not.toContain('I11.staging-unresolved');
  expect(launch!.stageMassNoteKinds).not.toContain('I11.staging-unresolved');
  const unloaded = importCdx1(cdx(body, stageSim('F42X  (AT)')), {
    catalogue, flownMotor: row => row.designation === 'F42X' ? null : undefined,
  });
  expect(unloaded.configs[0]!.stageMassNoteKinds).toContain('I11.staging-unresolved');
  const restored = await planHeadlessImport(unloaded, {
    match: async ref => ({ motor: motor(ref.designation, ref.delay), note: '' }),
  });
  expect(restored.note.text).not.toContain('this motor will not ignite');
  expect(restored.snapshot.savedConfigs[0]?.stageMassNoteKinds).not.toContain('I11.staging-unresolved');
  const failed = await planHeadlessImport(importCdx1(cdx(body, stageSim('F42X  (AT)')), { catalogue }), {
    match: async ref => ({ motor: ref.designation === 'F42X' ? undefined : motor(ref.designation, ref.delay), note: '' }),
  });
  expect(failed.note.text).toContain('this motor will not ignite');
  expect(failed.snapshot.savedConfigs[0]?.stageMassNoteKinds).toContain('I11.staging-unresolved');
});

it('F4-1 refreshes the active receipt and saved CDX1 cautions after explicit motor choices', async () => {
  const body = cdxTube() + cdxTube('Booster') + cdxTube('Booster');
  const imported = importCdx1(cdx(body, stageSim('F42X  (AT)') + stageSim('F42X  (AT)')), { catalogue });
  const source = { ...imported, sourceFormat: 'cdx1' as const };
  const complete = await planHeadlessImport(source, {
    match: async ref => ({ motor: motor(ref.designation, ref.delay), note: '' }),
  });
  const state = { ...complete.snapshot, unmatchedRefs: complete.snapshot.unmatchedRefs ?? {} };
  expect(state.savedConfigs).toHaveLength(2);
  const middleMount = Object.entries(imported.configs[0]!.motors).find(([, ref]) => ref.designation === 'F42X')![0];
  const ref = imported.configs[0]!.motors[middleMount]!;
  const identities = [{
    key: 'middle', ref, candidates: [catalogue[1]!], carriedBy: [],
    locations: state.savedConfigs.map(config => ({ configId: config.id, mountId: middleMount, ref })),
  }];
  for (const config of state.savedConfigs) {
    config.stageMassNotes = ['Another imported caution'];
    config.stageMassNoteKinds = ['I17.override-not-applied'];
  }
  const choose = (before: typeof state, pick: Parameters<typeof applyOpenMotorChoices>[3]) =>
    applyOpenMotorChoices(before, state.activeConfigId, identities, pick,
      async () => motor(ref.designation, ref.delay).spec, undefined, source);
  const gone = await choose(state, { middle: { kind: 'empty' } });
  const lines = gone.stagingNotes?.lines;
  expect(lines).toEqual([expect.objectContaining({ kind: 'I11.staging-unresolved', tier: 'caution' })]);
  for (const config of gone.savedConfigs) {
    expect(config.stageMassNotes).toEqual(['Another imported caution', lines![0]!.text]);
    expect(config.stageMassNoteKinds).toEqual(['I17.override-not-applied', 'I11.staging-unresolved']);
  }
  const filled = await choose({ ...state, ...gone }, { middle: { kind: 'catalogue', motor: catalogue[1]! } });
  expect(filled.stagingNotes).toEqual({ previousNotes: [lines![0]!.text], lines: [] });
  for (const config of filled.savedConfigs) {
    expect(config.stageMassNotes).toEqual(['Another imported caution']);
    expect(config.stageMassNoteKinds).toEqual(['I17.override-not-applied']);
  }
});

it.each(['', '<Location/>', '<Location>unreadable</Location>'])('F4-2 puts fins with no usable Location %s flush and preserves a stated 0', location => {
  const fin = (location: string) => `<Fin><Chord>3</Chord><Span>2</Span><Count>3</Count>${location}</Fin>`;
  const opened = importCdx1(cdx(cdxTube('BodyTube', fin(location)) + cdxTube('BodyTube', fin('<Location>0</Location>'))));
  const first = all(opened.tree.components).filter(n => n.type === 'trapezoidfinset');
  expect(first[0]!.position).toEqual({ method: 'bottom', offset: 0 });
  expect(first[1]!.position?.offset).toBeCloseTo(0.0762);
  expect(opened.noteTiers!.filter(n => n.kind === 'I21.cdx1-fin-location')).toHaveLength(1);
  expect(opened.noteTiers!.filter(n => n.kind === 'I04.unreadable-numbers' && n.text.includes('<Location>'))).toEqual([]);
});

it('F2-1 reports an aim difference only for a tilted into-wind rod and turning AGL winds', () => {
  const open = (angle = 5, into = true, ref = 'agl', altitude = 50, upperDirection = Math.PI / 2) =>
    importOrk(ork('<bodytube><radius>0.02</radius></bodytube>', 'OpenRocket 24.12', `<simulations><simulation status="NOT_SIMULATED">
      <name>Wind example</name><conditions><launchaltitude>${altitude}</launchaltitude><launchrodangle>${angle}</launchrodangle>
      <launchintowind>${into}</launchintowind><wind model="multilevel" altituderef="${ref}">
      <windlevel altitude="0" speed="4" direction="0"/><windlevel altitude="100" speed="4" direction="${upperDirection}"/>
      </wind><windmodeltype>MultiLevel</windmodeltype></conditions></simulation></simulations>`));
  const notes = (r: ReturnType<typeof open>) => r.notes.filter(n => n.includes('desktop OR uses the wind'));
  expect(open().launch?.launchRodAimDeg).toBe(0);
  expect(notes(open())).toHaveLength(1);
  for (const control of [open(0), open(5, false), open(5, true, 'msl'), open(5, true, 'agl', 0), open(5, true, 'agl', 50, 0)]) {
    expect(notes(control)).toHaveLength(0);
  }
});

const referenceRoot = referenceRoots().find(root => existsSync(join(root, 'User files')));
const designs = referenceRoot ? readdirSync(referenceRoot, { recursive: true, encoding: 'utf8' })
  .filter(f => /\.(ork|rkt|cdx1)$/i.test(f)) : [];
const measureCorpus = process.env.IMPORT_REMAINDERS_CENSUS === '1';
const namedReferences = [
  { name: 'BSG Viper 4in_old.ork', read: importOrk, kind: 'I21.legacy-assembly-radius' },
  { name: 'LOC IV Test.ork', read: importOrk, kind: 'I21.legacy-packed-length' },
  { name: 'k-50.rkt', read: importRkt, kind: 'I11.rocksim-ignition-source' },
  { name: 'mcr_JayHawk.rkt', read: importRkt, kind: 'I17.rocksim-solid-core' },
  { name: '2,4-D.rkt', read: importRkt, kind: 'I12.rocksim-overhang' },
];
for (const sample of namedReferences) {
  const file = designs.find(file => basename(file).toLowerCase() === sample.name.toLowerCase());
  it.skipIf(!file || measureCorpus)(`recognizes the audit case in ${sample.name}`, () => {
    const opened = sample.read(readFileSync(join(referenceRoot!, file!)));
    expect(importNoteKinds(opened).has(sample.kind)).toBe(true);
  });
}

// Optional before/after audit. Generated component IDs are kept out of the comparison.
it.skipIf(!referenceRoot || !measureCorpus)('measures the import notes and legacy parts', async () => {
  const root = referenceRoot!;
  await loadRasaeroMotorNames();
  const counts: Record<string, number> = {};
  const hits: Record<string, string[]> = {};
  const legacy: Record<string, unknown> = {};
  const errors: Record<string, number> = {};
  for (const file of designs) {
    const ext = file.split('.').at(-1)!.toLowerCase();
    counts[ext] = (counts[ext] ?? 0) + 1;
    try {
      const bytes = readFileSync(join(root, file));
      const r = ext === 'ork' ? importOrk(bytes) : ext === 'rkt' ? importRkt(bytes) : importCdx1(bytes);
      const keys = importNoteKinds(r);
      if (ext === 'cdx1' && (r.configs ?? []).some(c => Object.values(c.motors)
        .some(ref => /RockSim used K700BB|A bare (Cesaroni G69|AMW K700)/.test(resolveDbRow(ref).how?.reason ?? '')))) keys.add('F7-2 ambiguity sentence');
      for (const key of ['I11.rocksim-ignition-source', 'I17.rocksim-solid-core', 'I12.rocksim-overhang',
        'I11.staging-unresolved', 'I21.cdx1-fin-location', 'I21.legacy-packed-length', 'I21.legacy-assembly-radius', 'I25.agl-rod-aim', 'F7-2 ambiguity sentence']) {
        if (keys.has(key) && (key !== 'I11.staging-unresolved' || ext === 'cdx1')) (hits[key] ??= []).push(file);
      }
      if (ext !== 'ork') continue;
      const xml = decodeXml(unpackDesignXml(bytes, '.ork', '.ork').bytes).xml;
      const creator = xml.match(/<openrocket\b[^>]*\bcreator=["']([^"']*)["']/i)?.[1] ?? '';
      const version = creator.match(/^OpenRocket\s+(\d+)\.(\d+)/i);
      if (!version || Number(version[1]) * 100 + Number(version[2]) > 2202) continue;
      let kernel: OrkRocket | undefined;
      try { kernel = OrkRocket.buildTree(r.tree); } catch { /* Keep the importer figures even if a kernel build fails. */ }
      legacy[file] = { creator, parts: all(r.tree.components).map(n => [
        n.name, n.outerRadius, n.foreRadius, n.aftRadius, n.packedRadius ?? n.radius, n.packedLength ?? n.length,
        kernel?.componentInfo(n.id!)?.mass,
      ]) };
      kernel?.release();
    } catch (error) {
      const key = `${ext}: ${String(error).slice(0, 120)}`;
      errors[key] = (errors[key] ?? 0) + 1;
    }
  }
  console.log('IMPORT_CENSUS ' + JSON.stringify({ counts, hits, errors, legacy }));
}, 120_000);

it('serializes two ordinary imports for a before/after byte comparison', () => {
  const a = importOrk(ork('<bodytube><radius>0.02</radius><length>0.15</length></bodytube>', 'OpenRocket 24.12'));
  const b = importRkt(rkt(tube(1)));
  const ordinary = [exportOrk({ name: a.name, tree: a.tree, newId: () => 'sample-config' }),
    exportRkt({ name: b.name, tree: b.tree })];
  if (process.env.IMPORT_REMAINDERS_CENSUS === '1') console.log('IMPORT_ORDINARY ' + JSON.stringify(ordinary));
  expect(ordinary.map(s => createHash('sha256').update(s).digest('hex'))).toEqual([
    '890836749bf05066701bbc0c421dea5101a82b871a385a897dfcce16cc2f558c',
    '41be01b8bc9139f6c11451949d03e6c11ca33a38f560219b0bfcb6facba836d4',
  ]);
});
