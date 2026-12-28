// @vitest-environment happy-dom
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { cloneSubtree, duplicateNode, findNode, freshId, makeNode, normalizeTree, pasteSubtree, removeNode,
  splitClusterPairsTree, splitClusterTree, updateNode } from '../tree/treeModel.js';
import { singleLineAltimeter } from '../tree/chargeFields.js';
import { addDeploymentCharge, assignDeploymentCharge, chargePlan, editDeploymentCharge, recoveryDeviceNames,
  isLinkedDeploymentCharge, nameDeploymentCharges, removeDeploymentCharge } from '../tree/deploymentCharges.js';
import { defaultParams } from '../tree/schema.js';
import { absoluteStations } from '../tree/position.js';
import { autosaveToOrk } from './autosaveBackup.js';
import { designPrintHtml } from './designPrintReport.js';
import { describeFile, motorFreeProjection } from './describeFile.js';
import { deriveLaunchInputs, hardwareDeltaKgOf, physicsKeyOf, provenanceKeyOf } from './designDerivation.js';
import { checkFormatLoss } from './formatLoss.js';
import { planImport, resolveImportMotors } from './importApply.js';
import { DEFAULT_CONDITIONS, type LaunchConditions } from './launchConditions.js';
import { exportOrk, importOrk } from './orkFile.js';
import { exportRkt, importRkt } from './rocksimFile.js';
import { exportCdx1, importCdx1 } from './rasaeroFile.js';
import { decodeShareFragment, encodeShareFragment } from './shareLink.js';
import { designStateFromSession } from './sessionRestore.js';
import type { SessionState } from './session.js';
import { runMatchesDesign, runMatchesSessionDesignKey } from './simReport.js';
import { APP_DEFAULT_AERO } from './simulateDesign.js';
import { simulateFile } from './simulateFile.js';
import { statedWeightTextFor } from './unitText.js';
import { INITIAL_UNITS } from '../prefs/units.js';
import { stableJson } from './xmlParseParity.js';

const altimeter = 'Étage "A" & <B>\tmode';
const charge = (id: string, device: string, role: string): ComponentNode => ({
  ...makeNode('masscomponent'), id, name: id, mass: 0.002, massComponentType: 'deploymentcharge',
  chargeFor: device, chargeRole: role, chargeAltimeter: altimeter, comment: 'Part note',
});
const example = (): RocketTree => ({
  name: 'Charge plan',
  components: [{ type: 'stage', id: 'stage-1', children: [
    { ...makeNode('bodytube'), id: 'body', children: [
      charge('main-p', 'main', 'primary'), charge('main-b', 'main', 'backup'),
      { ...makeNode('parachute'), id: 'main', name: 'Main' },
      { ...makeNode('streamer'), id: 'drogue', name: 'Drogue' },
      charge('drogue-p', 'drogue', 'primary'), charge('drogue-b', 'drogue', 'backup'),
    ] },
  ] }],
});
const body = (tree: RocketTree) => tree.components[0]!.children![0]!;
const saveInput = (tree = example()) => ({ name: tree.name!, tree, compInfo: {}, measured: { massKg: null, cgM: null } });
const fixture = (name: string) => new Uint8Array(readFileSync(`src/services/__fixtures__/${name}`));
const dropOrkMarks = (xml: string) => xml.replace(/ mmrsim-charge-(?:role|device|altimeter)="[^"]*"/g, '');

it('RECOVERY-CHARGES-1 canonicalizes linked imports in the parser parity harness', () => {
  const xml = exportOrk(saveInput());
  const first = stableJson(importOrk(xml), false);
  const second = stableJson(importOrk(xml), false);
  expect(second).toBe(first);
});

it('RECOVERY-CHARGES-1 keeps a dangling assignment from matching a new share id', () => {
  const tree = updateNode(example(), 'main-p', { chargeFor: 'n5' });
  const projected = motorFreeProjection({ tree, mountMotors: {}, savedConfigs: [], activeConfigId: null,
    launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null } });
  expect(chargePlan(projected.tree).byDevice.get('n5')?.device.name).toBe('Main');
  expect(chargePlan(projected.tree).byDevice.get('n5')?.primary).toBeUndefined();
  expect(chargePlan(projected.tree).unassigned).toHaveLength(1);
});

it.each([
  ['.ork', exportOrk, importOrk],
  ['.rkt', exportRkt, importRkt],
] as const)('RECOVERY-CHARGES-1 keeps primary and backup charges for both recovery devices in %s', (_extension, save, open) => {
  let id = 0;
  const input = { ...saveInput(), newId: () => String(++id) };
  const xml = save(input);
  const { tree } = open(xml);
  const parts = body(tree).children!;
  const devices = parts.filter(n => n.type === 'parachute' || n.type === 'streamer');
  expect(devices.map(n => n.name)).toEqual(['Main', 'Drogue']);
  for (const device of devices) {
    for (const role of ['primary', 'backup']) {
      expect(parts.find(n => n.name === `${device.name}, ${role} charge`)).toMatchObject({
        type: 'masscomponent', massComponentType: 'deploymentcharge', mass: 0.002,
        chargeFor: device.id, chargeRole: role, chargeAltimeter: altimeter,
        comment: 'Part note',
      });
    }
  }
  if (_extension === '.ork') {
    expect(xml.match(/<masscomponent>\s*<name mmrsim-charge-role="[^"]+" mmrsim-charge-device="[^"]+" mmrsim-charge-altimeter="[^"]+">/g))
      .toHaveLength(4);
    expect(xml.match(/mmrsim-charge-/g)).toHaveLength(12);
  } else {
    const marked = (xml.match(/<MassObject>[\s\S]*?<\/MassObject>/g) ?? []).filter(part =>
      (part.match(/<mmrsim-charge-(type|role|device|altimeter|note)>[^<]*<\/mmrsim-charge-\1>/g) ?? []).length === 5);
    expect(marked).toHaveLength(4);
    expect(xml.match(/mmrsim-charge-/g)).toHaveLength(40);
  }
});

it('RECOVERY-CHARGES-1 keeps annotation out of the live flight key but keeps mass', () => {
  const key = (tree: RocketTree) => physicsKeyOf(tree.components);
  const tree = example(), edited = example();
  Object.assign(findNode(edited, 'drogue-b')!, { chargeFor: 'main', chargeRole: 'primary' });
  Object.assign(body(edited).children![0]!, { chargeFor: 'drogue', chargeRole: 'backup', chargeAltimeter: 'Spare' });
  expect(chargePlan(edited).byDevice.get('drogue')?.backup?.id).toBe('main-p');
  expect(key(edited)).toBe(key(tree));
  body(edited).children![0]!['mass'] = 0.003;
  expect(key(edited)).not.toBe(key(tree));
});

it('RECOVERY-CHARGES-1 remaps a copied device while keeping a link outside the copied subtree', () => {
  const tree = example();
  const together = cloneSubtree(body(tree));
  const main = together.children!.find(n => n.type === 'parachute')!;
  expect(main.id).not.toBe('main');
  expect(together.children![0]!['chargeFor']).toBe(main.id);
  expect(cloneSubtree(body(tree).children![0]!)['chargeFor']).toBe('main');
});

it('RECOVERY-CHARGES-1 normalizes restored charge fields and leaves dangling links for reassignment', () => {
  const tree = example();
  Object.assign(findNode(tree, 'main-p')!, { chargeRole: 'extra', chargeFor: 14, chargeAltimeter: false });
  Object.assign(findNode(tree, 'main-b')!, { chargeFor: 'missing', chargeAltimeter: 'é'.repeat(90) });
  const session = JSON.parse(JSON.stringify({ tree, launch: DEFAULT_CONDITIONS, savedAt: 1 })) as SessionState;
  const { state: { tree: restored } } = designStateFromSession(session, { legacyMaxMotorLengthM: null });
  expect(findNode(restored, 'main-p')).not.toHaveProperty('chargeRole');
  expect(findNode(restored, 'main-p')).not.toHaveProperty('chargeFor');
  expect(findNode(restored, 'main-p')).not.toHaveProperty('chargeAltimeter');
  expect(findNode(restored, 'main-b')).toMatchObject({ chargeFor: 'missing', chargeAltimeter: 'é'.repeat(80) });
  expect(findNode(restored, 'drogue-p')?.name).toBe('Drogue, primary charge');
});

it('RECOVERY-CHARGES-1 compares unmarked file bytes with the v0.275 fixture exports', async () => {
  let id = 0;
  const ork = importOrk(fixture('auto-radius-15.03.ork'));
  const rkt = importRkt(fixture('rocksimTestRocket1.rkt'));
  const cdx = importCdx1(fixture('LEM-M2B Scratch.CDX1'));
  const orkXml = exportOrk({ ...ork, launch: ork.launch as LaunchConditions | undefined, newId: () => String(++id) });
  const rktXml = exportRkt({ name: rkt.name, tree: rkt.tree, compInfo: {} });
  const cdxXml = exportCdx1({ name: cdx.name, tree: cdx.tree });
  const fragment = await encodeShareFragment(orkXml);
  expect(await decodeShareFragment(fragment)).toBe(orkXml);
  const digests = [orkXml, rktXml, cdxXml, fragment].map(value => createHash('sha256').update(value).digest('hex'));
  expect(digests).toEqual([
    '28ef7517aae4f89ef893470f84ffbd05287e784cc8e5382905abdbf0fdcafa6c',
    'e61dc2ad4809e9cf8c464d14965f31d0c49387d7db617e7a4e51726191dd48ec',
    'b6f8c3503b3e3522252290b59e127f570b5a524090b847e6f180def148889abc',
    'be218c9110af79d623ea9f7ceaf1c1919b43ff607a7e7f39959b19ce597c1915',
  ]);
});

it('RECOVERY-CHARGES-1 keeps the type and note of an unassigned charge over two RockSim saves', () => {
  const tree = example();
  const legacy = { ...makeNode('masscomponent'), id: 'legacy', name: 'Legacy charge',
    mass: 0.003, massComponentType: 'deploymentcharge', comment: 'Desktop note' };
  body(tree).children = [legacy];
  const input = { ...saveInput(tree), motors: {}, launch: DEFAULT_CONDITIONS, configs: [], activeConfigId: null, flightData: {} };
  const xml = exportRkt(input);
  const chargeOf = (rkt: string) => {
    const again = importRkt(rkt).tree;
    return { again, part: chargePlan(again).unassigned[0] };
  };
  const once = chargeOf(xml);
  const twice = chargeOf(exportRkt({ ...input, tree: once.again }));
  for (const { part } of [once, twice]) {
    expect(part).toMatchObject({ name: 'Legacy charge', massComponentType: 'deploymentcharge', comment: 'Desktop note' });
  }
  expect(checkFormatLoss('rkt', input).losses.join('\n')).not.toMatch(/Part comments are not saved.*Legacy charge|size and type.*Legacy charge/);
  body(tree).children = [{ ...legacy, massComponentType: undefined }];
  expect(exportRkt(input)).not.toContain('mmrsim-charge');
});

it('RECOVERY-CHARGES-1 tells parachutes of one name apart on Recovery, Fly and in the report', () => {
  const chute = (id: string) => ({ type: 'parachute', id, name: 'Main', diameter: 0.5 });
  const tube = (id: string, ...children: object[]) => ({ type: 'bodytube', id, length: 0.5, outerRadius: 0.03, thickness: 0.001, children });
  const one = { components: [{ type: 'stage', id: 's', children: [tube('t', chute('a'), chute('b'))] }] } as unknown as RocketTree;
  expect([...recoveryDeviceNames(one).values()]).toEqual(['Main (device 1)', 'Main (device 2)']);
  const two = { components: [{ type: 'stage', id: 's', name: 'Sustainer', children: [tube('t', chute('a'))] },
    { type: 'stage', id: 'q', name: 'Booster', children: [tube('u', chute('b'))] }] } as unknown as RocketTree;
  expect([...recoveryDeviceNames(two).values()]).toEqual(['Main (in Sustainer)', 'Main (in Booster)']);
  const charged = addDeploymentCharge(two, 'b', 'primary', 'new');
  expect(designPrintHtml({ tree: charged, info: null, units: INITIAL_UNITS, radiusMode: 'diameter', withMotors: true,
    appVersion: 'fixture', changedSince: null, run: null })).toContain('<td>Main (in Booster)</td>');
});

it('RECOVERY-CHARGES-1 chooses by tree order and gives round 2 immutable editing helpers', () => {
  const tree = example();
  const first = findNode(tree, 'main-p')!;
  const extra = charge('extra', 'main', 'primary');
  const wrongTarget = charge('wrong-type', 'body', 'backup');
  const missing = charge('missing', 'removed-device', 'primary');
  const broken = charge('broken', 'main', 'tertiary');
  const otherType = { ...charge('other-type', 'main', 'backup'), massComponentType: 'altimeter' };
  body(tree).children!.push(extra, wrongTarget, missing, broken, otherType);
  expect(chargePlan(tree).byDevice.get('main')?.primary).toBe(first);
  expect(chargePlan(tree).unassigned).toEqual([extra, wrongTarget, missing, broken]);
  expect(isLinkedDeploymentCharge(chargePlan(tree), first)).toBe(true);
  expect(isLinkedDeploymentCharge(chargePlan(tree), extra)).toBe(false);

  const renamed = nameDeploymentCharges(updateNode(tree, 'main', { name: '' }));
  expect(findNode(renamed, 'main-p')?.name).toBe('Parachute, primary charge');
  expect(findNode(renamed, 'main-b')?.name).toBe('Parachute, backup charge');
  expect(findNode(renamed, 'extra')?.name).toBe('extra');
  expect(nameDeploymentCharges(renamed)).toBe(renamed);
  expect(addDeploymentCharge(renamed, 'main', 'primary', 'new')).toBe(renamed);
  expect(assignDeploymentCharge(renamed, 'extra', 'main', 'backup')).toBe(renamed);
  expect(removeDeploymentCharge(renamed, 'other-type')).toBe(renamed);

  const removed = removeDeploymentCharge(renamed, 'main-b');
  const assigned = assignDeploymentCharge(removed, 'extra', 'main', 'backup');
  expect(findNode(assigned, 'extra')).toMatchObject({ chargeFor: 'main', chargeRole: 'backup', name: 'Parachute, backup charge' });
  expect(body(assigned).children!.map(n => n.id)).toEqual(body(removed).children!.map(n => n.id));
  const added = addDeploymentCharge(removed, 'main', 'backup', 'new');
  const children = body(added).children!;
  const deviceIndex = children.findIndex(n => n.id === 'main');
  expect(children[deviceIndex + 1]).toMatchObject({
    ...defaultParams('masscomponent'), id: 'new', mass: 0, position: children[deviceIndex]!.position,
    chargeFor: 'main', chargeRole: 'backup', name: 'Parachute, backup charge',
  });
  const edited = editDeploymentCharge(added, 'new', { grams: 3.5, altimeter: 'First\nsecond\tmode', note: 'Use the spare' });
  expect(findNode(edited, 'new')).toMatchObject({ mass: 0.0035, chargeAltimeter: 'First second\tmode', comment: 'Use the spare' });
  expect(findNode(added, 'new')).toMatchObject({ mass: 0 });
});

it('RECOVERY-CHARGES-1 distinguishes duplicate, copy and cut even when a cut was undone', () => {
  const tree = nameDeploymentCharges(example());
  const { tree: doubled, newId } = duplicateNode(tree, 'main-p');
  expect(chargePlan(doubled).unassigned).toEqual([findNode(doubled, newId!)]);
  const { tree: pairCopy, newId: copiedBody } = duplicateNode(tree, 'body');
  const newDevice = findNode(pairCopy, copiedBody!)!.children!.find(n => n.type === 'parachute')!;
  expect(chargePlan(pairCopy).byDevice.get(newDevice.id!)?.primary?.['chargeFor']).toBe(newDevice.id);
  const chargeNode = findNode(tree, 'main-p')!;
  const copied = pasteSubtree(tree, 'body', chargeNode);
  expect(chargePlan(copied.tree).unassigned).toEqual([findNode(copied.tree, copied.newId)]);
  for (const copy of [removeNode(doubled, 'main-p'), removeNode(copied.tree, 'main-p')]) {
    expect(chargePlan(copy).byDevice.get('main')?.primary).toBeUndefined();
    expect(chargePlan(copy).unassigned).toEqual([expect.objectContaining({ mass: 0.002, chargeAltimeter: altimeter, comment: 'Part note' })]);
    expect(chargePlan(copy).unassigned[0]).not.toHaveProperty('chargeFor');
    expect(chargePlan(copy).unassigned[0]).not.toHaveProperty('chargeRole');
  }
  const moved = pasteSubtree(removeNode(tree, 'main-p'), 'body', chargeNode, true);
  expect(chargePlan(moved.tree).byDevice.get('main')?.primary?.id).toBe(moved.newId);
  const device = findNode(tree, 'main')!;
  const cut = removeNode(tree, 'main');
  expect(chargePlan(cut).unassigned.map(n => n.id)).toEqual(['main-p', 'main-b']);
  const movedDevice = pasteSubtree(cut, 'body', device, true);
  expect(movedDevice.newId).not.toBe('main');
  expect(findNode(movedDevice.tree, 'main')).toBeNull();
  expect(chargePlan(movedDevice.tree).byDevice.get(movedDevice.newId)?.primary?.id).toBe('main-p');
  expect(pasteSubtree(tree, 'body', device, true).newId).not.toBe('main');
});

it('RECOVERY-CHARGES-1 reserves a dangling charge target when restoring editor ids', () => {
  const tree = example();
  const next = `c${Number(freshId().slice(1)) + 1}`;
  Object.assign(findNode(tree, 'main-p')!, { chargeFor: next });
  normalizeTree(tree);
  expect(makeNode('parachute').id).not.toBe(next);
});

it('RECOVERY-CHARGES-1 adds an aft-anchored charge at the device’s fore station', () => {
  const tree = updateNode(removeNode(example(), 'main-p'), 'main', { packedLength: 0.04, position: { method: 'bottom', offset: -0.025 } });
  const added = addDeploymentCharge(tree, 'main', 'primary', 'added');
  const stations = absoluteStations(added);
  expect(stations.get('added')?.start).toBeCloseTo(stations.get('main')!.start, 10);
});

it.each([['two groups', splitClusterTree], ['three pairs', splitClusterPairsTree]] as const)(
  'RECOVERY-CHARGES-1 remaps recovery when splitting a cluster into %s', (_kind, split) => {
  const tree = example();
  const parts = body(tree).children!;
  body(tree).children = [{ ...makeNode('innertube'), id: 'cluster', cluster: '6-ring', children: parts }];
  const result = split(tree, 'cluster')!;
  for (const id of result.mountIds) {
    const device = findNode(result.tree, id)!.children!.find(n => n.type === 'parachute')!;
    expect(chargePlan(result.tree).byDevice.get(device.id!)?.primary?.['chargeFor']).toBe(device.id);
    expect(device.id).not.toBe('main');
  }
  },
);

it.each([['two groups', splitClusterTree], ['three pairs', splitClusterPairsTree]] as const)(
  'RECOVERY-CHARGES-1 only the first of %s keeps an external charge assignment', (_kind, split) => {
    const tree = example();
    const main = findNode(tree, 'main')!, primary = findNode(tree, 'main-p')!;
    body(tree).children = [main, { ...makeNode('innertube'), id: 'cluster', cluster: '6-ring', children: [primary] }];
    const result = split(tree, 'cluster')!;
    const [first, ...others] = result.mountIds.map(id => findNode(result.tree, id)!.children![0]!);
    expect(chargePlan(result.tree).byDevice.get('main')?.primary).toBe(first);
    for (const part of others) {
      expect.soft(part).not.toHaveProperty('chargeFor');
      expect.soft(part).not.toHaveProperty('chargeRole');
      expect(part).toMatchObject({ mass: 0.002, chargeAltimeter: altimeter, comment: 'Part note' });
    }
    expect.soft(chargePlan(removeNode(result.tree, first!.id!)).byDevice.get('main')?.primary).toBeUndefined();
  },
);

it('RECOVERY-CHARGES-1 never cuts an altimeter name inside a surrogate pair', () => {
  expect(singleLineAltimeter('a'.repeat(79) + '🚀')).toBe('a'.repeat(79));
});

it.each([['.ork', exportOrk, importOrk], ['.rkt', exportRkt, importRkt]] as const)(
  'RECOVERY-CHARGES-1 saves standalone altimeter text in %s without an assignment warning', (_format, save, open) => {
    const tree = removeNode(example(), 'main');
    const opened = open(save(saveInput(tree)));
    expect(chargePlan(opened.tree).unassigned).toEqual([
      expect.objectContaining({ chargeAltimeter: altimeter, comment: 'Part note' }),
      expect.objectContaining({ chargeAltimeter: altimeter, comment: 'Part note' }),
    ]);
    expect(opened.noteTiers?.some(n => n.kind === 'I05.charge-links')).toBe(false);
  },
);

const orkParts = (parts: string) => `<openrocket version="1.10"><rocket><name>Charges</name><subcomponents>
  <stage><subcomponents><bodytube><subcomponents>${parts}</subcomponents></bodytube></subcomponents></stage>
  </subcomponents></rocket></openrocket>`;

const orkCharge = (name: string, fileId: string, role = 'primary', firingDevice = '', type = 'deploymentcharge') =>
  `<masscomponent><name mmrsim-charge-role="${role}" mmrsim-charge-device="${fileId}" mmrsim-charge-altimeter="${firingDevice}">${name}</name>
    <masscomponenttype>${type}</masscomponenttype><mass>0.002</mass></masscomponent>`;

it('RECOVERY-CHARGES-1 leaves hostile .ork assignments unassigned with one bounded information note', () => {
  const excess = Array.from({ length: 1000 }, (_, i) => orkCharge(`Extra ${i}`, 'good')).join('');
  const { tree, notes, noteTiers } = importOrk(orkParts([
    orkCharge('Winner', 'good', 'primary', 'A'.repeat(81)),
    orkCharge('Repeat', 'good'), orkCharge('Bad&#x202e; role', 'good', 'invalid'),
    orkCharge('Ambiguous', 'duplicate'), orkCharge('Wrong target', 'wrong'),
    orkCharge('Too long', 'x'.repeat(65)), orkCharge('Missing', 'missing'),
    orkCharge('Other type', 'good', 'backup', '', 'altimeter'),
    `<parachute><id>duplicate</id><name>Ambiguous device</name></parachute>
      <streamer><id>good</id><name>Drogue</name></streamer>
      <shockcord><id>duplicate</id></shockcord><shockcord><id>wrong</id></shockcord>`, excess,
  ].join('')));
  const plan = chargePlan(tree);
  expect(plan.links.size).toBe(1);
  expect([...plan.links.keys()][0]).toMatchObject({ name: 'Drogue, primary charge' });
  expect([...plan.links.keys()][0]).not.toHaveProperty('chargeAltimeter');
  expect(plan.unassigned).toHaveLength(1006);
  const chargeNotes = notes.filter(n => n.includes('Recovery on Motors & Configuration'));
  expect(chargeNotes).toHaveLength(1);
  expect(chargeNotes[0]).toMatch(/Repeat.*Bad\[U\+202E\] role.*Ambiguous.*Wrong target.*Too long.*1001 more/);
  expect(chargeNotes[0]).not.toContain('Other type');
  expect(noteTiers).toContainEqual(expect.objectContaining({ kind: 'I05.charge-links', tier: 'information' }));
});

it('RECOVERY-CHARGES-1 resolves .ork marks after lifting an OpenRocket 26.11 mass holder', () => {
  const xml = orkParts(orkCharge('Earlier charge', 'late') + `<masscomponent><name>Holder</name><subcomponents>
    <parachute><name>Lifted</name><id>late</id></parachute>${orkCharge('Inside charge', 'late', 'backup')}
    </subcomponents></masscomponent>`);
  const tree = normalizeTree(importOrk(xml).tree);
  expect(body(tree).children!.map(n => n.name)).toEqual(['Lifted, primary charge', 'Holder', 'Lifted', 'Lifted, backup charge']);
  expect(chargePlan(tree).links.size).toBe(2);
});

it('RECOVERY-CHARGES-1 keeps the lift caution at the import repair step', async () => {
  const holder = '<masscomponent><name>Holder</name><subcomponents><bulkhead><name>Ring</name><outerradius>auto</outerradius></bulkhead></subcomponents></masscomponent>';
  const unmarked = orkParts('<parachute><id>main</id></parachute>' + holder);
  const marked = orkParts(orkCharge('Charge', 'main') + '<parachute><id>main</id></parachute>' + holder);
  for (const xml of [unmarked, marked]) {
    const imported = importOrk(xml);
    const resolved = await resolveImportMotors(imported);
    const plan = planImport(imported, resolved, { launch: DEFAULT_CONDITIONS, text: statedWeightTextFor(INITIAL_UNITS) });
    expect(plan.note.severity).toBe('warn');
    expect(plan.note.group.lines.filter(n => n.kind === 'I05.mass-component-parts')).toEqual([
      expect.objectContaining({ tier: 'caution', text: expect.stringContaining('Check the diameter and weight of “Ring”') }),
    ]);
  }
});

it('RECOVERY-CHARGES-1 ignores component ids and serials in unrelated metadata', () => {
  const ork = orkParts(orkCharge('Charge', 'main') + '<parachute><id>main</id></parachute>'
    + '<metadata><subcomponents><parachute><id>main</id></parachute></subcomponents></metadata>');
  expect(chargePlan(importOrk(ork).tree).links.size).toBe(1);
  const rkt = exportRkt(saveInput());
  const serial = /<mmrsim-charge-device>(\d+)<\/mmrsim-charge-device>/.exec(rkt)![1]!;
  const withMetadata = rkt.replace('<RocketDesign>', `<RocketDesign><Metadata><SerialNo>${serial}</SerialNo></Metadata>`);
  expect(chargePlan(importRkt(withMetadata).tree).links.size).toBe(4);
});

it('RECOVERY-CHARGES-1 keeps two symmetric RockSim tubes with different charge assignments', () => {
  const tree = example();
  const parts = body(tree).children!;
  body(tree).children = [...parts.slice(2), ...[0, Math.PI].map((radialDirection, index) => ({
    ...makeNode('innertube'), cluster: 'single', radialPosition: 0.015, radialDirection, children: [parts[index]!],
  }))];
  const opened = importRkt(exportRkt(saveInput(tree)));
  expect(body(opened.tree).children!.filter(n => n.type === 'innertube')).toHaveLength(2);
  expect(chargePlan(opened.tree).links.size).toBe(4);
});

it('RECOVERY-CHARGES-1 keeps a RockSim cord when the file puts charge marks on it', () => {
  const xml = exportRkt(saveInput()).replace('<TypeCode>0</TypeCode>', '<TypeCode>1</TypeCode>');
  const opened = importRkt(xml);
  const cord = body(opened.tree).children!.find(n => n.type === 'shockcord');
  expect(cord).toBeDefined();
  expect(cord).not.toHaveProperty('chargeAltimeter');
  expect(cord).not.toHaveProperty('massComponentType');
  expect(chargePlan(opened.tree).links.size).toBe(3);
  expect(opened.noteTiers?.some(n => n.kind === 'I05.charge-links')).toBe(false);
});

it('RECOVERY-CHARGES-1 ignores .rkt marks on other types and refuses a serial repeated by any component', () => {
  const xml = exportRkt(saveInput());
  const serial = /<mmrsim-charge-device>(\d+)<\/mmrsim-charge-device>/.exec(xml)![1]!;
  const invalid = xml.replace('<SerialNo>1</SerialNo>', `<SerialNo>${serial}</SerialNo>`)
    .replace('<Streamer>', '<Streamer><mmrsim-charge-role>primary</mmrsim-charge-role>');
  const { tree, notes } = importRkt(invalid);
  expect(chargePlan(tree).links.size).toBe(2);
  expect(chargePlan(tree).unassigned.map(n => n.name)).toEqual(['Main, primary charge', 'Main, backup charge']);
  expect(notes.filter(n => n.includes('Recovery on Motors & Configuration'))).toHaveLength(1);
  const stripped = importRkt(xml.replace(/<mmrsim-charge-[\w-]+>[^<]*<\/mmrsim-charge-[\w-]+>\n/g, ''));
  expect(body(stripped.tree).children!.filter(n => n.type === 'masscomponent')).toHaveLength(4);
  expect(chargePlan(stripped.tree).unassigned).toEqual([]);
});

it.each(['pod copies', 'cluster copies', 'an omitted device'] as const)(
  'RECOVERY-CHARGES-1 .rkt reports links lost through %s',
  where => {
    const tree = example();
    const main = findNode(tree, 'main')!, backup = findNode(tree, 'main-b')!;
    delete backup['chargeAltimeter'];
    delete backup['comment'];
    body(tree).children = body(tree).children!.filter(n => n !== main && n !== backup);
    if (where === 'pod copies') {
      body(tree).children!.push({ ...makeNode('podset'), instanceCount: 2, children: [
        { ...makeNode('bodytube'), children: [main, backup] },
      ] });
    } else {
      body(tree).children!.push({ ...makeNode('innertube'), cluster: where === 'cluster copies' ? 'double' : 'single',
        children: where === 'cluster copies' ? [backup] : [{ ...makeNode('masscomponent'), children: [main] }] });
      if (where === 'cluster copies') body(tree).children!.push(main);
      else body(tree).children!.push(backup);
    }
    const input = { ...saveInput(tree), motors: {}, launch: DEFAULT_CONDITIONS, configs: [], activeConfigId: null, flightData: {} };
    const xml = exportRkt(input);
    const opened = importRkt(xml);
    const lost = checkFormatLoss('rkt', input);
    expect(lost.refused).toBeNull();
    const sentence = lost.losses.find(n => n.includes('loses the recovery assignments'))!;
    expect(sentence).toContain('Main, backup charge');
    expect(sentence.includes('Main, primary charge')).toBe(where !== 'cluster copies');
    expect(sentence).not.toContain('Drogue');
    expect(chargePlan(opened.tree).links.size).toBe(where === 'cluster copies' ? 3 : 2);
    const backupCopies = chargePlan(opened.tree).unassigned.filter(n => n.name === 'Main, backup charge');
    expect.soft(backupCopies).toHaveLength(where === 'pod copies' ? 2 : 1);
    for (const part of backupCopies) {
      expect(part).toMatchObject({ massComponentType: 'deploymentcharge', mass: 0.002 });
      expect(part).not.toHaveProperty('comment');
      expect(part).not.toHaveProperty('chargeRole');
    }
    const onlyType = (xml.match(/<MassObject>[\s\S]*?<\/MassObject>/g) ?? [])
      .filter(part => part.includes('<Name>Main, backup charge</Name>'));
    expect.soft(onlyType.map(part => part.match(/<mmrsim-charge-[^/].*/g))).toEqual(
      Array.from({ length: where === 'an omitted device' ? 1 : 2 }, () => ['<mmrsim-charge-type>deploymentcharge</mmrsim-charge-type>']));
    expect(opened.noteTiers?.some(n => n.kind === 'I05.charge-links')).toBe(false);
    expect(lost.losses).toEqual(expect.arrayContaining([expect.stringMatching(/^Deployment-charge radius is not kept/)]));
    expect(lost.losses.some(note => note.startsWith('Mass-object size and type') && /main-|drogue-/.test(note))).toBe(false);
  },
);

it('RECOVERY-CHARGES-1 discloses the conditional weight loss in .CDX1 files', () => {
  const tree = updateNode(example(), 'main-p', { overrideMass: 0.004 });
  const input = { ...saveInput(tree), motors: {}, launch: DEFAULT_CONDITIONS, configs: [], activeConfigId: null, flightData: {} };
  const loss = checkFormatLoss('cdx1', input);
  expect(loss.refused).toBeNull();
  expect(loss.losses).toContainEqual(expect.stringMatching(/^Inner parts .*mass objects.*no stage weights/));
  expect(loss.losses).toContainEqual(expect.stringMatching(/^Individual mass and CG overrides .*figures the file writes/));
  expect(exportCdx1(input)).toContain('<SustainerLaunchWt>0</SustainerLaunchWt>');
  const figures = { launchMassKg: 0.3, launchCgM: 0.2 };
  expect(checkFormatLoss('cdx1', { ...input, cdx1Figures: figures }).losses)
    .toContainEqual(expect.stringMatching(/^Inner parts .*mass objects.*cumulative stage weights/));
  expect(exportCdx1({ ...input, ...figures })).not.toContain('<SustainerLaunchWt>0</SustainerLaunchWt>');
});

it('RECOVERY-CHARGES-1 shares assignments and keeps saved-flight identity and results when only marks change', async () => {
  const fromFile = await simulateFile(fixture('TubeFins2.rkt'), 'TubeFins2.rkt');
  const { plan } = fromFile;
  const deviceId = chargePlan(plan.snapshot.tree).byDevice.keys().next().value!;
  const device = findNode(plan.snapshot.tree, deviceId)!;
  const { tree: withSpare, newId: spareId } = duplicateNode(plan.snapshot.tree, deviceId);
  const tree = editDeploymentCharge(addDeploymentCharge(withSpare, deviceId, 'primary', 'flight-charge'),
    'flight-charge', { grams: 2, altimeter, note: 'Archive note' });
  const { xml } = autosaveToOrk({ ...plan.snapshot, tree, unmatchedRefs: plan.unmatchedRefs, configLayers: 1,
    emptyConfigVersion: 1, cdx1StagingVersion: 1, savedAt: 1 } as unknown as SessionState);
  const shared = await decodeShareFragment(await encodeShareFragment(xml));
  expect([...chargePlan(importOrk(shared).tree).links.keys()]).toEqual([
    expect.objectContaining({ chargeAltimeter: altimeter, chargeRole: 'primary', comment: 'Archive note' }),
  ]);
  const stripped = dropOrkMarks(xml);
  const unmarkedParts = chargePlan(importOrk(stripped).tree);
  expect(unmarkedParts.unassigned).toEqual([expect.objectContaining({ massComponentType: 'deploymentcharge' })]);
  expect(unmarkedParts.unassigned[0]).not.toHaveProperty('chargeAltimeter');
  const bytes = (source: string) => new TextEncoder().encode(source);
  const reassigned = nameDeploymentCharges(updateNode(tree, 'flight-charge', {
    chargeFor: spareId, chargeRole: 'backup', chargeAltimeter: 'Replacement',
  }));
  expect(chargePlan(reassigned).byDevice.get(spareId!)?.backup?.id).toBe('flight-charge');
  expect(physicsKeyOf(reassigned.components)).toBe(physicsKeyOf(tree.components));
  const { xml: annotationEdited } = autosaveToOrk({ ...plan.snapshot, tree: reassigned, unmatchedRefs: plan.unmatchedRefs,
    configLayers: 1, emptyConfigVersion: 1, cdx1StagingVersion: 1, savedAt: 1 } as unknown as SessionState);
  expect([...chargePlan(importOrk(annotationEdited).tree).links.values()][0]?.device.name).toBe(`${device.name} (copy)`);
  const before = await simulateFile(bytes(xml), 'saved.ork');
  const live = chargePlan(before.state.tree);
  const liveCharge = [...live.links.keys()][0]!;
  const liveTarget = [...live.byDevice.values()].find(({ device: part }) => part.name === `${device.name} (copy)`)!.device;
  const liveState = { ...before.state, tree: updateNode(before.state.tree, liveCharge.id!,
    { chargeFor: liveTarget.id, chargeRole: 'backup', chargeAltimeter: 'Replacement' }) };
  const aero = { ...APP_DEFAULT_AERO, autoSupersonic: before.autoSupersonic };
  const { assigned, physicsKey } = deriveLaunchInputs(liveState, aero);
  const liveKey = provenanceKeyOf({ tree: liveState.tree, launch: liveState.launch, assigned, physicsKey,
    hardwareDeltaKg: hardwareDeltaKgOf(before.build), aero });
  expect(runMatchesSessionDesignKey(before.run, liveKey)).toBe(true);
  expect(runMatchesDesign(before.run, liveKey)).toBe(true);
  const after = await simulateFile(bytes(annotationEdited), 'saved.ork');
  expect(runMatchesDesign(before.run, { ...after.provenance, autoSupersonic: after.autoSupersonic })).toBe(true);
  expect(after.run.maxAltitude).toBe(before.run.maxAltitude);
  expect(after.run.maxVelocity).toBe(before.run.maxVelocity);
  const heavier = await simulateFile(bytes(annotationEdited.replace('<mass>0.002</mass>', '<mass>0.003</mass>')), 'saved.ork');
  expect(runMatchesDesign(before.run, { ...heavier.provenance, autoSupersonic: heavier.autoSupersonic })).toBe(false);
  const marked = await describeFile(bytes(xml), 'saved.ork');
  const fromApi = importOrk(await decodeShareFragment(marked.fragment));
  expect([...chargePlan(fromApi.tree).links.keys()]).toEqual([
    expect.objectContaining({ chargeAltimeter: altimeter, chargeRole: 'primary', comment: 'Archive note' }),
  ]);
  const unmarked = await describeFile(bytes(stripped), 'saved.ork');
  expect(marked.designFingerprint).toMatch(/^fp1:/);
  expect(marked.designFingerprint).toBe(unmarked.designFingerprint);
  expect(marked.analysis.dryMassKg).toBe(unmarked.analysis.dryMassKg);
  expect(Object.keys(marked)).toEqual(Object.keys(unmarked));
  const strippedFlight = await simulateFile(bytes(stripped), 'saved.ork');
  expect(strippedFlight.run.maxAltitude).toBe(before.run.maxAltitude);
  expect(strippedFlight.run.maxVelocity).toBe(before.run.maxVelocity);
  expect(strippedFlight.run.totalFlightTime).toBe(before.run.totalFlightTime);
  const broken = xml.replace(/mmrsim-charge-device="[^"]+"/, 'mmrsim-charge-device="missing"');
  const described = await describeFile(bytes(broken), 'saved.ork');
  const flown = await simulateFile(bytes(broken), 'saved.ork');
  for (const notice of [described.notes.import, flown.importNote]) {
    expect(notice.text).toContain('Assign each charge to a recovery device in the design.');
    expect(notice.text).not.toContain('Motors & Configuration');
  }
}, 60_000);
