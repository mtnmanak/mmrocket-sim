// @vitest-environment happy-dom
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { describe, expect, it } from 'vitest';
import { scaleRocket } from '../tree/scaleRocket.js';
import { updateNode } from '../tree/treeModel.js';
import { physicsKeyOf } from './designDerivation.js';
import { checkFormatLoss, type FormatLossInput } from './formatLoss.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { labelMotor } from './motorLabels.testSupport.js';
import { exportOrk, importOrk } from './orkFile.js';
import { exportCdx1, importCdx1 } from './rasaeroFile.js';
import { exportRkt, importRkt } from './rocksimFile.js';

const tube = (id: string, children: ComponentNode[] = [], outerRadius = 0.025): ComponentNode => ({
  type: 'bodytube', id, name: id, length: 0.3, outerRadius, thickness: 0.001, children,
});
const stage = (part: ComponentNode): ComponentNode => ({ type: 'stage', id: `${part.id}-stage`, children: [part] });
const design = (...parts: ComponentNode[]): RocketTree => ({ name: 'Test rocket', components: parts.map(stage) });
const partsIn = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap(n => [n, ...partsIn(n.children ?? [])]);
const partOf = (tree: RocketTree, type: string) => partsIn(tree.components).find(p => p.type === type)!;
const lossInput = (tree: RocketTree, motors: FormatLossInput['motors'] = {}): FormatLossInput => ({
  tree, motors, launch: DEFAULT_CONDITIONS, configs: [], activeConfigId: null, measured: { massKg: null, cgM: null }, flightData: {},
});
function saveInput(tree: RocketTree) {
  let id = 0;
  return { name: tree.name!, tree, newId: () => String(++id) };
}
const upperMotor = { designation: 'TestUpper', manufacturer: 'AeroTech', diameter: 0.024, length: 0.07,
  cdx1SourceEngine: 'TestUpper  (AT)', delay: 1 };
const lowerMotor = { ...upperMotor, designation: 'TestLower', cdx1SourceEngine: 'TestLower  (AT)' };
const catalogue = [labelMotor('TestUpper', 'AT'), labelMotor('TestLower', 'AT')];
const tab = { tabHeight: 0.003, tabLength: 0.036, tabOffset: 0.01, tabOffsetMethod: 'top' };
const elliptical: ComponentNode = { type: 'ellipticalfinset', rootChord: 0.04, height: 0.02, ...tab };
const freeform: ComponentNode = { type: 'freeformfinset', points: [[0, 0], [0.01, 0.02], [0.03, 0.02], [0.04, 0]], ...tab };
const massObjectRkt = (lengthMm: number, locationMode = 0) => `<RockSimDocument><DesignInformation><RocketDesign>
  <Name>Mass test</Name><StageCount>1</StageCount><Stage3Parts>
  <BodyTube><Name>Tube</Name><Len>300</Len><OD>24</OD><ID>22</ID><AttachedParts>
  <MassObject><Name>Sled</Name><TypeCode>0</TypeCode><KnownMass>100</KnownMass>
  <Len>${lengthMm}</Len><Xb>50</Xb><LocationMode>${locationMode}</LocationMode></MassObject>
  </AttachedParts></BodyTube></Stage3Parts><Stage2Parts/><Stage1Parts/>
  </RocketDesign></DesignInformation></RockSimDocument>`;

describe('export compatibility', () => {
  it.each(['body tube', 'stepped fin can', 'pod fin can'])('E5-1 describes the physical lug count on a %s', location => {
    const lug: ComponentNode = { type: 'launchlug', name: 'Test lug', length: 0.05, outerRadius: 0.0022 };
    const host = tube('Host');
    const tree = design(host);
    const can = tube('Can', [lug], 0.027);
    const lugTube = location === 'body tube' ? host : can;
    if (location === 'stepped fin can') {
      can['rasaeroPart'] = 'fincan';
      tree.components[0]!.children!.push(can);
    } else if (location === 'pod fin can') {
      host.children = [{ type: 'podset', instanceCount: 1, radiusMethod: 'coaxial', position: { method: 'bottom', offset: 0 }, children: [can] }];
      can.length = 0.1;
    } else {
      host.children = [lug];
    }
    const report = () => checkFormatLoss('cdx1', lossInput(tree));
    const notes: string[] = [];
    const first = exportCdx1({ ...saveInput(tree), notes });
    const reopened = partOf(importCdx1(first).tree, 'launchlug');
    expect(reopened.instanceCount).toBe(2);
    expect(reopened['length']).toBeCloseTo(0.05, 5);
    expect(report().refused).toBeNull();
    expect(report().losses.join('\n')).toContain('RASAero uses your one launch lug as a pair');
    expect(notes.join('\n')).toContain('RASAero uses your one launch lug as a pair');
    lug['instanceCount'] = 2;
    expect(exportCdx1(saveInput(tree))).toBe(first);
    expect(report().losses.join('\n')).not.toMatch(/one launch lug as a pair|extra lugs are lost/i);
    lug['instanceCount'] = 1;
    lugTube.children!.push({ ...lug });
    expect(report().losses.join('\n')).not.toMatch(/one launch lug as a pair|extra lugs are lost/i);
    lugTube.children!.at(-1)!.length = 0.000001; // Rounds to zero in the file's inches.
    expect(report().losses.join('\n')).toContain('RASAero uses your one launch lug as a pair');
    lugTube.children!.at(-1)!.length = lug.length;
    lugTube.children!.at(-1)!.outerRadius = 0;
    expect(report().losses.join('\n')).toContain('RASAero uses your one launch lug as a pair');
    lugTube.children!.pop();
    lug['instanceCount'] = 3;
    expect(report().losses.join('\n')).toContain('The extra lugs are lost');
    lug['instanceCount'] = 1;
    lug.length = 0;
    expect(report().losses.join('\n')).not.toContain('one launch lug as a pair');
  });

  it('E5-1 leaves omitted booster lugs out of the pair note', () => {
    const tree = design(tube('Upper'), tube('Lower', [{ type: 'launchlug' }]));
    const report = checkFormatLoss('cdx1', lossInput(tree, { Lower: lowerMotor }));
    expect(report.refused).toBeNull();
    expect(report.losses.join('\n')).toContain('booster lugs are omitted');
    expect(report.losses.join('\n')).not.toContain('one launch lug as a pair');
  });

  it.each([false, true])('E5-2 Launch + 0 s has no timing note on the lowest exported engine (motorless booster %s)', booster => {
    const tree = design(tube('Upper'), ...(booster ? [tube('Lower')] : []));
    const motors = { Upper: { ...upperMotor, ignitionEvent: 'launch', ignitionDelay: 0 } };
    const report = () => checkFormatLoss('cdx1', lossInput(tree, motors));
    const reopened = importCdx1(exportCdx1({ ...saveInput(tree), motors }), { catalogue });
    expect(Object.values(reopened.motors)).toContainEqual(expect.objectContaining({
      ignitionEvent: booster ? 'launch' : 'automatic', ignitionDelay: 0,
    }));
    expect(report().losses.join('\n')).not.toContain('ignition trigger/timing');
    motors.Upper.ignitionDelay = 1;
    expect(report().losses.join('\n')).toContain('ignition trigger/timing');
  });

  it.each([
    ['launch', 'lights at launch with no delay', 'launch', 0],
    ['staging', 'lights when the stage below separates', 'burnout', 1],
    ['gap', 'stays unlit because the stage immediately below has no exported engine', 'burnout', 0],
  ] as const)('E5-2 says what a Never motor does on reopening (%s)', (route, timing, event, delay) => {
    const tree = design(tube('Upper'), ...(route === 'gap' ? [tube('Middle')] : []), tube('Lower'));
    const motors = { Upper: { ...upperMotor, ignitionEvent: 'never' }, ...(route !== 'launch' ? { Lower: lowerMotor } : {}) };
    const notes: string[] = [];
    const xml = exportCdx1({ ...saveInput(tree), motors, notes });
    const reopened = importCdx1(xml, { catalogue });
    expect(Object.values(reopened.motors).find(m => m.designation === 'TestUpper')).toMatchObject({ ignitionEvent: event, ignitionDelay: delay });
    const lines = checkFormatLoss('cdx1', lossInput(tree, motors)).losses.join('\n');
    expect(lines).toContain(`The Never setting for motor “TestUpper” is lost. If the reader finds all the motors named in the file, this motor ${timing}`);
    expect(notes.join('\n')).toContain(timing);
    expect(lines).not.toContain('ignition trigger/timing');
    motors.Upper.ignitionEvent = 'launch';
    if (route === 'staging') expect(checkFormatLoss('cdx1', lossInput(tree, motors)).losses.join('\n')).toContain('ignition trigger/timing');
  });

  it('E5-2 states the Never motor lights at launch once when the loaded booster is switched off', () => {
    const tree = design(tube('Upper'), tube('Lower'));
    const input = lossInput(tree, { Upper: { ...upperMotor, ignitionEvent: 'never' }, Lower: lowerMotor });
    input.configs = [{ id: 'off', name: 'Booster off', motors: {}, isDefault: true, stageActiveness: { 'Lower-stage': false } }];
    input.activeConfigId = 'off';
    const lines = checkFormatLoss('cdx1', input).losses;
    expect(lines.filter(note => note.includes('lights at launch'))).toEqual([
      'The Never setting for motor “TestUpper” is lost. If the reader finds all the motors named in the file, this motor lights at launch with no delay.',
    ]);
  });

  it.each(['transition', 'nosecone'] as const)('E1-1 keeps the freeform tab before the outline on a %s', type => {
    // A 55 mm root moves the fin front to x = 5 mm, where a depth check
    // before loading the tab position would use 2.5 mm of parent radius.
    const savedTab = { tabHeight: 0.004, tabLength: 0.01, tabOffset: 0, tabOffsetMethod: 'bottom' };
    const points = [[0, 0], [0.01, 0.02], [0.04, 0.02], [0.055, 0]];
    const parent: ComponentNode = { type, shape: 'conical', foreRadius: 0, aftRadius: 0.03, length: 0.06,
      children: [{ ...freeform, ...savedTab, points, position: { method: 'bottom', offset: 0 } }] };
    const tree = design(parent);
    const xml = exportOrk(saveInput(tree));
    expect(xml).toMatch(/<tabheight>0\.004<\/tabheight>[\s\S]*<tabposition relativeto="bottom">0<\/tabposition>[\s\S]*<finpoints>/);
    expect(partOf(importOrk(xml).tree, 'freeformfinset')).toMatchObject(savedTab);
  });

  it.each([elliptical, freeform])('E1-1 writes $type geometry before the complete overhanging tab', fin => {
    const tree = design(tube('Tube', [fin]));
    const xml = exportOrk(saveInput(tree));
    const geometry = fin.type === 'ellipticalfinset' ? '</rootchord>' : '</finpoints>';
    const tabTags = ['<tabheight>0.003</tabheight>', '<tablength>0.036</tablength>',
      '<tabposition relativeto="front">0.01</tabposition>', '<tabposition relativeto="top">0.01</tabposition>'];
    let previous = xml.indexOf(geometry);
    expect(previous).toBeGreaterThan(-1);
    for (const tag of tabTags) {
      const at = xml.indexOf(tag);
      expect(at).toBeGreaterThan(previous);
      previous = at;
    }
    expect(partOf(importOrk(xml).tree, fin.type)).toMatchObject(tab);
    const fingerprint = exportOrk({ ...saveInput(tree), forFingerprint: true });
    expect(fingerprint.indexOf(tabTags[3]!)).toBeLessThan(fingerprint.indexOf(geometry));
  });

  it.each([
    [0.3, 0.3, true], [0.025, 0.025, true], [0.025, 0.03, false],
    [0.3, 0.3 + 1e-9, true], [0.4, 0.4, false], [0.3, undefined, false], [0.025, undefined, true],
  ] as const)('E2-1 describes desktop OR recovery length for cord %s m and pack %s m', (cordLength, packedLength, warns) => {
    const tree = design(tube('Tube', [{ type: 'shockcord', name: 'Test cord', cordLength, packedLength }]));
    const notes: string[] = [];
    const xml = exportOrk({ ...saveInput(tree), notes, forSavedFile: true });
    expect(xml.indexOf('<packedlength>')).toBeLessThan(xml.indexOf('<cordlength>'));
    expect(partOf(importOrk(xml).tree, 'shockcord')['cordLength']).toBe(cordLength);
    expect(notes.some(note => note.includes('desktop OR opens this shock cord at 400 mm'))).toBe(warns);
    notes.length = 0;
    const fragment = exportOrk({ ...saveInput(tree), notes });
    expect(fragment).toBe(xml);
    exportOrk({ ...saveInput(tree), notes, forSavedFile: true, forFingerprint: true });
    expect(notes).toEqual([]);
  });

  it.each(['trapezoidfinset', 'ellipticalfinset', 'freeformfinset'] as const)('E4-2 warns once about written %s cant in desktop OR', type => {
    const fin: ComponentNode = { type, cant: -0.05 };
    const tree = design(tube('Tube', [fin, { ...fin }]));
    const notes: string[] = [];
    const compatibilityNotes: string[] = [];
    const xml = exportRkt({ ...saveInput(tree), notes, compatibilityNotes });
    expect(partOf(importRkt(xml).tree, type)['cant']).toBeCloseTo(-0.05, 8);
    expect(notes.join('\n')).not.toMatch(/desktop OR.*fin cant/);
    const report = checkFormatLoss('rkt', lossInput(tree));
    expect(report.losses.join('\n')).not.toMatch(/desktop OR.*fin cant/);
    expect(report.compatibilityNotes).toEqual([expect.stringMatching(/desktop OR.*fin cant/)]);
    expect(compatibilityNotes).toEqual(report.compatibilityNotes);
    const flat = design(tube('Tube', [{ type, cant: 0, rotation: 0.05 }, { type: 'tubefinset', cant: 0.05 }]));
    expect(checkFormatLoss('rkt', lossInput(flat)).compatibilityNotes).toBeUndefined();
  });

  it('E4-3 keeps the nominal Cd and spill hole on reopening without adding a compatibility note', () => {
    const chute: ComponentNode = { type: 'parachute', diameter: 0.3, spillHoleDiameter: 0.06, cd: 0.8, rktRecoveryCount: 2 };
    const tree = design(tube('Tube', [chute, { ...chute }]));
    const notes: string[] = [];
    const compatibilityNotes: string[] = [];
    const xml = exportRkt({ ...saveInput(tree), notes, compatibilityNotes });
    expect(partOf(importRkt(xml).tree, 'parachute')).toMatchObject({ cd: 0.8, spillHoleDiameter: expect.closeTo(0.06, 8) });
    expect(notes.join('\n')).not.toMatch(/desktop OR.*spill hole/);
    const report = checkFormatLoss('rkt', lossInput(tree));
    expect(report.losses.join('\n')).not.toMatch(/desktop OR.*spill hole/);
    expect(report.compatibilityNotes).toBeUndefined();
    expect(compatibilityNotes).toEqual([]);
    const unvented = design(tube('Tube', [{ ...chute, spillHoleDiameter: 0 }]));
    expect(checkFormatLoss('rkt', lossInput(unvented)).compatibilityNotes).toBeUndefined();
  });

  it('E4-3 writes the spill hole extension without a desktop OR save warning in .ork files', () => {
    const chute: ComponentNode = { type: 'parachute', diameter: 0.3, spillHoleDiameter: 0.06, cd: 0.8 };
    const tree = design(tube('Tube', [chute, { ...chute }]));
    const notes: string[] = [];
    const xml = exportOrk({ ...saveInput(tree), notes, forSavedFile: true });
    expect(partOf(importOrk(xml).tree, 'parachute')).toMatchObject({ cd: 0.8, spillHoleDiameter: 0.06 });
    expect(notes.join('\n')).not.toMatch(/desktop OR.*spill hole/);
  });

  it('E4-4 writes the edited length and actual CG point for an aft-anchored mass object', () => {
    const { tree } = importRkt(massObjectRkt(20, 2));
    const mass = partOf(tree, 'masscomponent');
    const edited = updateNode(tree, mass.id!, { length: 0.1 });
    const xml = exportRkt(saveInput(edited));
    const block = xml.match(/<MassObject>[\s\S]*?<\/MassObject>/)![0];
    expect(block).toContain('<Len>100</Len>');
    expect(Number(block.match(/<Xb>([^<]+)/)![1])).toBeCloseTo(130, 8);
    expect(Number(block.match(/<KnownCG>([^<]+)/)![1])).toBeCloseTo(130, 8);
    expect(partOf(importRkt(xml).tree, 'masscomponent')['length']).toBeCloseTo(0.1, 8);
  });

  it('E4-4 keeps a clamped Len through parent edits but uses the scaled length after Scale', () => {
    const { tree } = importRkt(massObjectRkt(1524));
    const parentEdited = updateNode(tree, partOf(tree, 'bodytube').id!, { length: 0.45 });
    expect(exportRkt(saveInput(parentEdited)).match(/<MassObject>[\s\S]*?<\/MassObject>/)![0]).toContain('<Len>1524</Len>');
    const scaled = scaleRocket(tree, 2).tree;
    expect(exportRkt(saveInput(scaled)).match(/<MassObject>[\s\S]*?<\/MassObject>/)![0]).toContain('<Len>600</Len>');
  });

  it('v0.298 r3 uses the live mass length after an edit or Scale returns it to the imported value', () => {
    const { tree } = importRkt(massObjectRkt(1524));
    const mass = partOf(tree, 'masscomponent');
    const lengthXml = (t: RocketTree) => exportRkt(saveInput(t)).match(/<MassObject>[\s\S]*?<\/MassObject>/)![0];
    const shortened = updateNode(tree, mass.id!, { length: 0.15 });
    for (const changed of [shortened, scaleRocket(shortened, 2).tree,
      updateNode(shortened, mass.id!, { length: 0.3 }), scaleRocket(tree, 2).tree]) {
      const edited = partOf(changed, 'masscomponent');
      expect(edited).not.toHaveProperty('rocksimLen');
      expect(edited).not.toHaveProperty('rocksimImportedLength');
      expect(lengthXml(changed)).toContain(`<Len>${Number(edited['length']) * 1000}</Len>`);
    }
    expect(lengthXml(tree)).toContain('<Len>1524</Len>');
  });

  it.each([[1524, 300], [-20, 0]])('E4-4 preserves legacy raw Len %s mm for an unchanged effective length of %s mm', (raw, effective) => {
    const { tree } = importRkt(massObjectRkt(raw));
    const mass = partOf(tree, 'masscomponent');
    delete mass['rocksimImportedLength'];
    const lengthXml = (t: RocketTree) => exportRkt(saveInput(t)).match(/<MassObject>[\s\S]*?<\/MassObject>/)![0];
    expect(mass.length).toBeCloseTo(effective / 1000, 8);
    expect(lengthXml(tree)).toContain(`<Len>${raw}</Len>`);
    const parentEdited = updateNode(tree, partOf(tree, 'bodytube').id!, { length: 0.45 });
    expect(lengthXml(parentEdited)).toContain(`<Len>${raw}</Len>`);
    expect(lengthXml(updateNode(tree, mass.id!, { length: 0.1 }))).toContain('<Len>100</Len>');
  });

  it('E4-4 keeps the saved-run physics keys when only the import baseline is added', () => {
    const { tree } = importRkt(massObjectRkt(1524));
    const mass = partOf(tree, 'masscomponent');
    expect(mass['rocksimImportedLength']).toBeCloseTo(0.3, 8);
    const newKeys = [physicsKeyOf(tree.components), physicsKeyOf(tree.components, false)];
    delete mass['rocksimImportedLength'];
    expect(newKeys).toEqual([physicsKeyOf(tree.components), physicsKeyOf(tree.components, false)]);
  });
});
