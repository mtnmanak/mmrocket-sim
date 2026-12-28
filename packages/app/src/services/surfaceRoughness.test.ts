// @vitest-environment happy-dom
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OrkRocket, type ComponentNode, type RocketTree } from '@online-openrocket/engine';
import { addNewComponent } from './addComponent.js';
import { exportOrk, importOrk } from './orkFile.js';
import { exportRkt, importRkt } from './rocksimFile.js';
import { cdx1SurfaceFinish, exportCdx1, importCdx1 } from './rasaeroFile.js';
import { physicsRevisionsFor } from './simReport.js';
import { formatWarningText } from './simWarnings.js';
import { defaultTree, duplicateNode, findNode, isPristineDefault, makeNode, updateSubtreeNodes } from '../tree/treeModel.js';
import { sanitizeTree } from '../tree/sanitize.js';
import { customSurfaceRoughnessLimit, hasSurfaceFinish, surfaceRoughnessOf } from '../tree/schema.js';

it('S4a-g3 displays the stored roughness and preset in micrometres when the bore limit is exceeded', () => {
  const lug: ComponentNode = { type: 'launchlug', name: '[Guide] Lug', length: 0.05,
    outerRadius: 0.0035, thickness: 0.001, finish: 'roughunfinished', surfaceRoughness: 400e-6 };
  const host: ComponentNode = { type: 'bodytube', length: 0.5, outerRadius: 0.02, thickness: 0.001, children: [lug] };
  const model = OrkRocket.buildTree({ components: [host] });
  try {
    const raw = model.staticInfo().warningTexts.find(note => note.includes('invalid custom surface roughness'))!;
    expect(raw).toMatch(/invalid custom surface roughness .+ m\. Using the surface finish preset \(.+ m\) instead\./);
    expect(formatWarningText(raw)).toBe('[Guide] Lug: invalid custom surface roughness 400 \u00b5m. Using the surface finish preset (250 \u00b5m) instead. Check the part\'s custom roughness.');
    expect(lug.surfaceRoughness).toBe(400e-6);
  } finally { model.release(); }
});

it.each([[390e-6, undefined], [450e-6, undefined], [390e-6, 0.006], [450e-6, 0.006]] as const)(
  'Dec21:S4a-g2 matches the kernel for a tube fin that inherits its wall (%s m roughness, %s m radius)', (roughness, outerRadius) => {
    const fin: ComponentNode = { type: 'tubefinset', name: 'Inherited wall', length: 0.05,
      finCount: 6, finish: 'rough', surfaceRoughness: roughness, outerRadius };
    const host: ComponentNode = { type: 'bodytube', length: 0.5, outerRadius: 0.006, thickness: 0.002, children: [fin] };
    expect(customSurfaceRoughnessLimit(fin, host)).toBeCloseTo(400e-6, 12);
    const design = OrkRocket.buildTree({ components: [host] });
    try {
      const kernelRejected = design.staticInfo().warningTexts?.some(note => note.includes('invalid custom surface roughness')) ?? false;
      expect(kernelRejected).toBe(roughness === 450e-6);
      expect(surfaceRoughnessOf(fin, host) === undefined).toBe(kernelRejected);
    } finally { design.release(); }
  },
);

const hash = (data: string) => createHash('sha256').update(data).digest('hex');
const load = (path: string) => readFileSync(new URL(path, import.meta.url));
const walk = (nodes: ComponentNode[]): ComponentNode[] =>
  nodes.flatMap(node => [node, ...walk(node.children ?? [])]);

function deterministicOrk(tree: RocketTree, notes?: string[]) {
  let id = 0;
  return exportOrk({ name: tree.name ?? 'Finish sample', tree, notes,
    newId: () => `00000000-0000-4000-8000-${String(++id).padStart(12, '0')}` });
}

it('legacy finish controls keep the v0.240 imported trees and save bytes', () => {
  // UUIDs in ORK output are fixed by deterministicOrk. In-memory node IDs
  // are allocated by a process-wide counter and are normalized for this check.
  const captures = [
    ...['freeform.ork', 'two-stage.ork'].map(file => {
      const { tree } = importOrk(load(`../data/examples/${file}`));
      return { file, tree, xml: deterministicOrk(tree) };
    }),
    ...['rocksimTestRocket1.rkt', 'FinsOnTransitions.rkt'].map(file => {
      const { name, tree } = importRkt(load(`./__fixtures__/${file}`));
      return { file, tree, xml: exportRkt({ name, tree }) };
    }),
    ...['ARCAS-Long - 2.CDX1', 'Wildman_Mach 2 this one.CDX1'].map(file => {
      const { name, tree } = importCdx1(load(`./__fixtures__/${file}`)), xml = exportCdx1({ name, tree });
      // CDX1-STAGE-1: since v0.272 the design carries RASAero's own <CP>, where <CD> stood. All other bytes are as recorded.
      expect(xml.match(/<CP>0<\/CP>\n<ModifiedBarrowman>/g)).toHaveLength(1);
      return { file, tree, xml: xml.replace('<CP>0</CP>\n<Mod', '<CD>0</CD>\n<Mod') };
    }),
  ];
  expect(captures.map(({ file, tree, xml }) => [
    file,
    hash(JSON.stringify(tree, (_, value: unknown) =>
      typeof value === 'string' && /^c\d+$/.test(value) ? '(node id)' : value)),
    hash(xml),
  ])).toMatchInlineSnapshot(`
    [
      [
        "freeform.ork",
        "f2e02cf41e9b105fa76aefbe664dc62a814314542ce46e803fd8201ac1f1a937",
        "5cf611810e2b16adbb4b8b60c9e7dc5eb37cb726653a2dd2abf46cbb6c1f80b4",
      ],
      [
        "two-stage.ork",
        "dba22b6927f28d912e2ef71ffd489ec3f5427ac490671ea5dc95b0d43329e256",
        "11b247ab4b306b1b2bb4d4c8710d0492120faab4d3749b95df506ba29dab7ca7",
      ],
      [
        "rocksimTestRocket1.rkt",
        "79993b4a9a351e0e04c825d6eaa990464917f92ea728105c741d2ac4d643aa4d",
        "e61dc2ad4809e9cf8c464d14965f31d0c49387d7db617e7a4e51726191dd48ec",
      ],
      [
        "FinsOnTransitions.rkt",
        "513e18eeb2e4e081335ea0b1d1dc67a93278ace44f4b361478d5b1371a53cfde",
        "fef2c562e95121e30d225594453c485242b4a41af9d60677af8a2a013906d136",
      ],
      [
        "ARCAS-Long - 2.CDX1",
        "a26783abd1e60db8b19213cbee7b80d24b710faedc1f413d4a9567fe4ad90052",
        "f365bac88fb4455fa9bda39ffced36d83865e1ccabe8f9cd3510974e16fd5ff2",
      ],
      [
        "Wildman_Mach 2 this one.CDX1",
        "eb46d38a0b2eb5578d0c00c1e2e7e781b2dfd11c7de77776574464974ef4ede7",
        "d5f6036c5590e51e6deafeebb457c817f095ee03f1616893a8813d4e5a84a0ba",
      ],
    ]
  `);
});

const exterior = [
  'nosecone', 'transition', 'bodytube', 'trapezoidfinset',
  'ellipticalfinset', 'freeformfinset', 'tubefinset', 'launchlug',
] as const;

it('creates every finish-bearing part with explicit Smooth paint and keeps source finish on copies', () => {
  for (const type of [...exterior, 'fairing', 'railbutton'] as const) expect(makeNode(type).finish, type).toBe('smooth');
  expect(makeNode('innertube').finish).toBeUndefined();
  const starter = defaultTree();
  expect(walk(starter.components).filter(n => hasSurfaceFinish(n.type)).map(n => n.finish))
    .toEqual(['smooth', 'smooth', 'smooth']);
  for (const part of walk(starter.components)) delete part['finish'];
  expect(isPristineDefault(starter)).toBe(true);

  const tube: ComponentNode = { type: 'bodytube', id: 'tube', finish: 'rough', surfaceRoughness: 310e-6,
    children: [{ type: 'bodytube', id: 'nested' }] };
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', children: [tube] }] };
  const added = addNewComponent(tree, 's', 'bodytube', null);
  expect(added.node.finish).toBe('smooth');
  expect(added.node.surfaceRoughness).toBeUndefined();
  const copied = duplicateNode(tree, 'tube');
  expect(findNode(copied.tree, copied.newId!)!).toMatchObject({ finish: 'rough', surfaceRoughness: 310e-6 });
  const implicit = duplicateNode(tree, 'nested');
  expect(findNode(implicit.tree, implicit.newId!)!).not.toHaveProperty('finish');
});

function finishTree(finish?: string, surfaceRoughness?: number): RocketTree {
  return { name: 'Finish sample', components: [{ type: 'stage', children: [
    { type: 'nosecone', length: 0.065, aftRadius: 0.025, thickness: 0.002, shape: 'ogive' },
    { type: 'bodytube', length: 0.4, outerRadius: 0.025, thickness: 0.001, finish, surfaceRoughness },
  ] }] };
}

function reopenedTube(tree: RocketTree): ComponentNode {
  return walk(tree.components).find(n => n.type === 'bodytube')!;
}

describe('finish file compatibility', () => {
  it('keeps missing finish as Regular paint and round-trips explicit Smooth paint', () => {
    const bare = deterministicOrk(finishTree());
    expect(bare).toContain('<finish>normal</finish>');
    expect(reopenedTube(importOrk(bare).tree)).not.toHaveProperty('finish');
    const smooth = finishTree('smooth');
    const ork = deterministicOrk(smooth);
    const rkt = exportRkt({ name: 'Finish sample', tree: smooth });
    const cdx1 = exportCdx1({ name: 'Finish sample', tree: smooth });
    expect(ork).toContain('<finish>smooth</finish>');
    expect(reopenedTube(importOrk(ork).tree).finish).toBe('smooth');
    expect(rkt).toContain('<FinishCode>1</FinishCode>');
    expect(reopenedTube(importRkt(rkt).tree).finish).toBe('smooth');
    expect(cdx1).toContain('<Surface>Camouflage Paint</Surface>');
  });

  it.each([0, 19.3e-6])('keeps %s m in ORK and describes the desktop fallback', roughness => {
    const notes: string[] = [];
    const xml = deterministicOrk(finishTree('rough', roughness), notes);
    const preset = roughness === 0 ? 'mirror' : 'smooth';
    expect(xml).toContain(`<finish mmr-roughness-m="${roughness}">${preset}</finish>`);
    expect(reopenedTube(importOrk(xml).tree)).toMatchObject({ finish: preset, surfaceRoughness: roughness });
    expect(notes).toContainEqual(expect.stringMatching(/OpenRocket desktop reads the nearest/));
  });

  it.each([['-1', '-1000000 µm'], ['1e305', '1e+305 m'], ['0.000501', '501 µm'], ['bad', 'bad']])(
    'ignores invalid ORK roughness %s and names the flown preset', (raw, shown) => {
      const input = deterministicOrk(finishTree('smooth', 21e-6)).replace('mmr-roughness-m="0.000021"', `mmr-roughness-m="${raw}"`);
      const out = importOrk(input);
      expect(reopenedTube(out.tree)).not.toHaveProperty('surfaceRoughness');
      expect(reopenedTube(out.tree).finish).toBe('smooth');
      expect(out.notes.find(note => note.includes('invalid custom surface roughness'))).toContain(shown);
      expect(out.notes.find(note => note.includes('invalid custom surface roughness'))).toContain('Smooth paint (20 µm)');
    });

  it('uses the same winning ORK finish setter for both values', () => {
    const old = '<finish mmr-roughness-m="0.00001">smooth</finish>';
    const plain = '<finish>rough</finish>';
    const bogus = '<finish mmr-roughness-m="0.00002">unrecognized</finish>';
    const original = deterministicOrk(finishTree('smooth'));
    const read = (setters: string) => reopenedTube(importOrk(original.replace('<finish>smooth</finish>', setters)).tree);
    expect(read(old + plain)).toMatchObject({ finish: 'rough' });
    expect(read(old + plain)).not.toHaveProperty('surfaceRoughness');
    expect(read(plain + old + bogus)).toMatchObject({ finish: 'smooth', surfaceRoughness: 10e-6 });
  });

  it('round-trips custom roughness on every supported ORK exterior, including a launch lug', () => {
    const tree = finishTree('smooth');
    const [nose, body] = tree.components[0]!.children!;
    const roughness = 19.3e-6;
    nose!.surfaceRoughness = roughness;
    body!.surfaceRoughness = roughness;
    for (const type of exterior) {
      if (type === 'nosecone' || type === 'bodytube') continue;
      const part = makeNode(type);
      part.surfaceRoughness = roughness;
      if (type === 'transition') tree.components[0]!.children!.push(part);
      else (body!.children ??= []).push(part);
    }
    const reopened = walk(importOrk(deterministicOrk(tree)).tree.components);
    for (const type of exterior) expect(reopened.find(n => n.type === type)?.surfaceRoughness, type).toBe(roughness);
  });

  it('uses the filed preset when ORK roughness exceeds 5% of the launch lug bore', () => {
    const tree = finishTree();
    reopenedTube(tree).children = [{ type: 'launchlug', name: '5 mm lug', outerRadius: 0.003, thickness: 0.0005, surfaceRoughness: 249e-6 }];
    const xml = deterministicOrk(tree).replace(/mmr-roughness-m="[^"]+"/, 'mmr-roughness-m="0.000251"');
    const reopened = importOrk(xml);
    const lug = walk(reopened.tree.components).find(n => n.type === 'launchlug')!;
    expect(lug).not.toHaveProperty('surfaceRoughness');
    expect(reopened.notes).toContainEqual(expect.stringMatching(/5 mm lug.*251 µm.*Rough unfinished \(250 µm\)/));
  });

  it('keeps fairing appearance without importing or exporting custom roughness', () => {
    const tree = finishTree();
    reopenedTube(tree).children = [{ type: 'fairing', name: 'Camera shroud', length: 0.05, height: 0.02,
      thickness: 0.01, finish: 'smooth', surfaceRoughness: 19e-6 }];
    const notes: string[] = [];
    const xml = deterministicOrk(tree, notes);
    expect(xml).not.toContain('mmr-roughness-m');
    expect(notes.join(' ')).not.toContain('custom surface roughness');
    const reopened = importOrk(xml.replace('<finish>smooth</finish>', '<finish mmr-roughness-m="0.000019">smooth</finish>'));
    const fairing = walk(reopened.tree.components).find(n => n.type === 'fairing')!;
    expect(fairing.finish).toBe('smooth');
    expect(fairing).not.toHaveProperty('surfaceRoughness');
    expect(reopened.notes).toContainEqual(expect.stringMatching(/Camera shroud.*0\.000019.*Smooth paint/));
  });

  it('chooses the closest available RockSim and RASAero presets and reports both conversions', () => {
    const tree = finishTree('rough', 6.4e-6);
    const rkt: string[] = [];
    const cdx1: string[] = [];
    expect(exportRkt({ tree, name: 'Finish sample', notes: rkt })).toContain('<FinishCode>0</FinishCode>');
    expect(exportCdx1({ tree, name: 'Finish sample', notes: cdx1 })).toContain('<Surface>Smooth Paint</Surface>');
    expect(rkt).toContainEqual(expect.stringMatching(/nearest RockSim surface finish preset/));
    expect(cdx1).toContainEqual(expect.stringMatching(/single RASAero surface preset/));
  });

  it.each([
    ['Smooth Paint', 6.35e-6], ['Camouflage Paint', 10.16e-6], ['Rough Camouflage Paint', 30.48e-6],
  ] as const)('retains the nominal equivalent sand roughness for %s', (surface, roughness) => {
    const xml = exportCdx1({ name: 'Finish sample', tree: finishTree() })
      .replace(/<Surface>[^<]+/, `<Surface>${surface}`);
    const { name, tree } = importCdx1(xml);
    const parts = walk(tree.components).filter(n => hasSurfaceFinish(n.type));
    expect(parts).toHaveLength(2);
    for (const part of parts) expect(part.surfaceRoughness).toBe(roughness);
    expect(exportCdx1({ name, tree })).toContain(`<Surface>${surface}</Surface>`);
  });
});

it.each([['bodytube', 1e305], ['bodytube', -1e-6], ['launchlug', 251e-6], ['fairing', 12e-6]] as const)(
  'repairs rejected %s roughness %s m during session or share restore', (type, value) => {
    const tree = finishTree('smooth', 500e-6);
    reopenedTube(tree).children = [{ type, name: 'Restored part', outerRadius: 0.003, thickness: 0.0005,
      finish: 'smooth', surfaceRoughness: value }];
    const notes: string[] = [];
    const repaired = reopenedTube(sanitizeTree(tree, notes));
    expect(repaired.surfaceRoughness).toBe(500e-6);
    expect(repaired.children![0]).not.toHaveProperty('surfaceRoughness');
    expect(reopenedTube(tree).children![0]!.surfaceRoughness).toBe(value);
    expect(notes).toContainEqual(expect.stringMatching(/Restored part.*invalid custom surface roughness .+.*Smooth paint \(20 µm\)/));
  });

it('combines Regular paint and custom Rough Camouflage Paint area across body tubes', () => {
  const makeTube = (length: number, finish: string, surfaceRoughness?: number): ComponentNode =>
    ({ type: 'bodytube', outerRadius: 0.025, thickness: 0.001, length, finish, surfaceRoughness });
  const tree = { components: [{ type: 'stage', children: [
    makeTube(0.4, 'normal'), makeTube(0.4, 'smooth', 30.48e-6), makeTube(0.6, 'smooth'),
  ] }] } satisfies RocketTree;
  expect(cdx1SurfaceFinish(tree).surface).toBe('Rough Camouflage Paint');
});

it('combines nose and fin areas that both map to Camouflage Paint', () => {
  const radius = 0.025;
  const tree = { components: [{ type: 'stage', children: [
    // Cone lateral area 0.04 m², tube 0.06 m², both sides of all three fins 0.04 m².
    { type: 'nosecone', shape: 'conical', aftRadius: radius, length: Math.sqrt((0.04 / (Math.PI * radius)) ** 2 - radius ** 2),
      finish: 'smooth' },
    { type: 'bodytube', outerRadius: radius, length: 0.06 / (2 * Math.PI * radius), finish: 'normal', children: [
      { type: 'trapezoidfinset', finCount: 3, rootChord: 0.12, tipChord: 0.08, height: 0.04 / 0.6, surfaceRoughness: 10.16e-6 },
    ] },
  ] }] } satisfies RocketTree;
  expect(cdx1SurfaceFinish(tree).surface).toBe('Camouflage Paint');
});

it.each([
  [0, 'Smooth (Zero Roughness)'], [5e-6, 'Sheet Metal'],
  [150e-6, 'Galvanized Metal'], [250e-6, 'Cast Iron (Very Rough)'],
] as const)('reports a CDX1 conversion but no roughness change at %s m', (roughness, surface) => {
  const tree = finishTree('smooth', roughness);
  tree.components[0]!.children![0]!.surfaceRoughness = roughness;
  const notes: string[] = [];
  expect(cdx1SurfaceFinish(tree)).toEqual({ surface, note: null, hasCustom: true });
  expect(exportCdx1({ tree, name: 'Finish sample', notes })).toContain(`<Surface>${surface}</Surface>`);
  expect(notes).toContainEqual(expect.stringMatching(/single RASAero surface preset/));
  expect(notes.join(' ')).not.toContain('changing skin friction');
});

it('marks only trees with a usable custom roughness as affected by the physics revision', () => {
  const id = 'custom-surface-roughness-v12';
  expect(physicsRevisionsFor(finishTree())).not.toContain(id);
  expect(physicsRevisionsFor(finishTree('smooth', -1))).not.toContain(id);
  expect(physicsRevisionsFor(finishTree('smooth', 0))).toContain(id);
});

it('bulk applies the preset to a fairing and warns when an eligible lug cannot use the same custom roughness', () => {
  const tree = finishTree('roughunfinished', 300e-6);
  reopenedTube(tree).children = [
    { type: 'launchlug', name: 'Narrow lug', outerRadius: 0.003, thickness: 0.0005 },
    { type: 'fairing', finish: 'smooth' },
  ];
  const notes: string[] = [];
  const out = updateSubtreeNodes(tree, null, { finish: 'roughunfinished', surfaceRoughness: 300e-6 }, notes);
  expect(reopenedTube(out).surfaceRoughness).toBe(300e-6);
  for (const part of reopenedTube(out).children!) {
    expect(part.finish).toBe('roughunfinished');
    expect(part).not.toHaveProperty('surfaceRoughness');
  }
  expect(notes).toEqual([expect.stringMatching(/Narrow lug.*300 µm.*Rough unfinished \(250 µm\)/)]);
});

it('applying a subtree preset clears custom roughness only inside the selected scope', () => {
  const tree = finishTree('smooth', 21e-6);
  tree.components[0]!.id = 'first';
  const second = finishTree('smooth', 22e-6);
  tree.components.push(second.components[0]!);
  const result = updateSubtreeNodes(tree, 'first', { finish: 'mirror', surfaceRoughness: undefined });
  expect(reopenedTube(result).finish).toBe('mirror');
  expect(reopenedTube(result)).not.toHaveProperty('surfaceRoughness');
  expect(result.components[1]).toBe(tree.components[1]);
});
it.each([0.002, undefined])('Dec21:S13b-g4 uses the host bore to check stored runs for custom roughness (wall: %s)', thickness => {
  const fin: ComponentNode = { type: 'tubefinset', finCount: 6, thickness, surfaceRoughness: 400e-6 };
  const tree = (outerRadius: number): RocketTree => ({
    components: [{ type: 'stage', children: [{ type: 'bodytube', outerRadius, thickness: 0.002, children: [fin] }] }],
  });
  const revision = 'custom-surface-roughness-v12';
  expect(physicsRevisionsFor(tree(0.008))).toContain(revision);
  expect(physicsRevisionsFor(tree(0.005))).not.toContain(revision);
});

it('Dec21:S13b-g4 inherits the full wall of a filled tube and keeps the in-range roughness in .ork', () => {
  const fin: ComponentNode = { type: 'tubefinset', finCount: 6, surfaceRoughness: 400e-6 };
  const tree = (filled: boolean): RocketTree => ({
    components: [{ type: 'stage', children: [{ type: 'bodytube', outerRadius: 0.005, thickness: 0.002,
      filled, children: [fin] }] }],
  });
  const revision = 'custom-surface-roughness-v12';
  expect(physicsRevisionsFor(tree(true))).toContain(revision);
  expect(deterministicOrk(tree(true))).toContain('mmr-roughness-m="0.0004"');
  expect(physicsRevisionsFor(tree(false))).not.toContain(revision);
  expect(deterministicOrk(tree(false))).not.toContain('mmr-roughness-m=');
});
