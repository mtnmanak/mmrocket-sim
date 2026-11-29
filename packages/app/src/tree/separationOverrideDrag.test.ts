// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { OrkRocket, type ComponentNode, type MotorSpec, type RocketTree } from '@online-openrocket/engine';
import { engineTree, findNode, referenceArea, referenceRadius } from './treeModel.js';
import { num, numOpt } from './nodeNum.js';
import { exportOrk, importOrk } from '../services/orkFile.js';

const MOTOR: MotorSpec = {
  designation: 'Separation test', diameter: 0.024, length: 0.1,
  times: [0, 0.05, 1, 1.2], thrusts: [0, 30, 30, 0],
  masses: [0.1, 0.099, 0.075, 0.07], cgX: 0.05, ejectionDelay: 1000,
};

function design(kind: 'plate' | 'streamlined' | 'streamlinedbase' | 'fairing', staged = true): RocketTree {
  const body = (booster: boolean): ComponentNode => ({
    type: 'bodytube', id: booster ? 'booster-tube' : 'tube',
    length: booster ? 0.2 : 0.4, outerRadius: booster ? 0.05 : 0.025,
    thickness: 0.0005, density: 950,
    children: [
      // Zero drag fins keep this fixture's Cdf/Cdp/Cdb BODY-only. The carrier
      // ratio can then be checked from the flight's own recorded body buckets.
      { type: 'trapezoidfinset', finCount: 3, rootChord: 0.1, tipChord: 0.05,
        sweep: 0.03, height: 0.06, thickness: 0.002, crossSection: 'rounded', overrideCD: 0,
        position: { method: 'bottom', offset: 0 } },
      ...(booster || !staged ? [{ type: 'innertube', id: 'mount', motorMount: true,
        length: 0.1, outerRadius: 0.013, thickness: 0.0005,
        position: { method: 'bottom', offset: 0 } }] : []),
      ...(!booster ? [{
        type: kind === 'fairing' ? 'fairing' : 'protuberance', id: 'bump',
        name: 'Camera', width: 0.02, height: 0.01, length: 0.08, mass: 0,
        count: 1, dragClass: kind, fairingShape: 'streamlined', plateAngle: Math.PI / 2,
        position: { method: 'middle', offset: 0 },
      }] : []),
    ],
  } as unknown as ComponentNode);
  return { name: 'App separation', components: [
    { type: 'stage', id: 's', name: 'Sustainer', children: [
      { type: 'nosecone', length: 0.15, aftRadius: 0.025, thickness: 0.001, overrideMass: 0.1 }, body(false),
    ] },
    ...(staged ? [{ type: 'stage', id: 'b', name: 'Booster', separationEvent: 'burnout', children: [body(true)] }] : []),
  ] } as unknown as RocketTree;
}

describe('engineTree carries the design area into a staged flight', () => {
  it('uses the shroud scalar when the separated body has no reference drag', () => {
    const tree = design('fairing');
    for (const n of tree.components[0]!.children!) {
      if (n.type === 'nosecone' || n.type === 'bodytube') n['overrideCD'] = 0;
    }
    const lowered = engineTree(tree);
    const carrier = findNode(lowered, 'bump')!;
    expect(carrier['overrideCDBodyNormalized']).toBe(true);
    expect(num(carrier, 'overrideCDBodyRatio', 0)).toBeGreaterThan(0);
    const intendedArea = num(carrier, 'overrideCD', 0) * referenceArea(tree);
    expect(intendedArea).toBeGreaterThan(0);
    const rocket = OrkRocket.buildTree(lowered);
    rocket.setMotorById('mount', MOTOR);
    const result = rocket.simulate({ series: 'full', randomSeed: 7, windAverage: 0, windStdDeviation: 0 });
    expect(result.events.some(e => e.type === 'SIM_ABORT')).toBe(false);
    const separation = result.events.find(e => e.type === 'STAGE_SEPARATION')!.time;
    const branch = result.branches!.find(b => b.name === 'Sustainer')!;
    const end = Math.min(...branch.events.filter(e => e.type === 'APOGEE' || e.type === 'TUMBLE').map(e => e.time));
    let rows = 0;
    branch.series.time.forEach((t, i) => {
      if (t <= separation + 1e-6 || t >= end) return;
      const s = branch.series;
      const body = s['Cdf']![i]! + s['Cdp']![i]! + s['Cdb']![i]!;
      expect(body).toBe(0);
      const area = (s['Cd']![i]! - body) * s['Ar']![i]!;
      // Relative 1e-10 covers only bucket subtraction/runtime arithmetic.
      expect(area / intendedArea - 1).toBeCloseTo(0, 10);
      rows++;
    });
    expect(rows).toBeGreaterThan(5);
  }, 60_000);

  it('uses a radius and preserves the exact area arithmetic, including the fallback', () => {
    const tiny = { name: 'tiny', components: [{ type: 'stage', children: [
      { type: 'bodytube', outerRadius: 0.0001 },
    ] }] } as unknown as RocketTree;
    for (const tree of [design('plate'), design('fairing', false), tiny, { name: 'empty', components: [] }]) {
      expect(Math.PI * referenceRadius(tree) ** 2).toBe(referenceArea(tree));
    }
    expect(referenceRadius(tiny)).toBe(0.005);
    const tree = design('plate');
    expect(referenceRadius(tree)).toBe(0.05);
    expect(findNode(engineTree(tree), 'bump')!['overrideCDReferenceRadius']).toBe(0.05);
  });

  it.each(['plate', 'streamlined', 'streamlinedbase', 'fairing'] as const)('preserves the generated %s area after separation', (kind) => {
    const tree = design(kind);
    const lowered = engineTree(tree);
    const carrier = findNode(lowered, 'bump')!;
    expect(carrier['overrideCDReferenceRadius']).toBe(0.05);
    const ratio = numOpt(carrier, 'overrideCDBodyRatio');
    if (kind !== 'plate') expect(ratio).toBeDefined();
    const bodyReference = (components: ComponentNode[]) => {
      const bare = structuredClone({ ...tree, components });
      const clean = (nodes: ComponentNode[]): ComponentNode[] => nodes.filter(n => n.type !== 'fairing')
        .map(n => ({ ...n, ...(n.children ? { children: clean(n.children) } : {}) }));
      const s = OrkRocket.buildTree(engineTree({ ...bare, components: clean(bare.components) }))
        .dragSweep({ machMin: 0.3, machMax: 0.3, machStep: 1, aoaDeg: 0, machAlt: [[0.3, 0]] });
      return s.powerOff.total[0]!;
    };
    const normalization = kind === 'fairing'
      ? bodyReference(tree.components) / bodyReference([tree.components[0]!]) : 1;
    const rocket = OrkRocket.buildTree(lowered);
    rocket.setMotorById('mount', MOTOR);
    const result = rocket.simulate({ series: 'full', randomSeed: 7, windAverage: 0, windStdDeviation: 0 });
    expect(result.events.some(e => e.type === 'SIM_ABORT')).toBe(false);
    expect(result.events.some(e => e.type === 'STAGE_SEPARATION')).toBe(true);
    expect(result.branches).toHaveLength(2);
    const separation = result.events.find(e => e.type === 'STAGE_SEPARATION')!.time;
    const branch = result.branches!.find(b => b.name === 'Sustainer')!;
    const apogee = branch.events.find(e => e.type === 'APOGEE')!.time;
    // Only RK4/Barrowman rows have the body and generated override drag buckets.
    const end = Math.min(apogee, branch.events.find(e => e.type === 'TUMBLE')?.time ?? Infinity);
    const s = branch.series;
    let before = 0, after = 0;
    s.time.forEach((t, i) => {
      if (t >= end || Math.abs(t - separation) < 1e-6 || !Number.isFinite(s['Cd']![i])) return;
      expect(s['Ar']![i]! / (Math.PI * (t < separation ? 0.05 : 0.025) ** 2) - 1).toBeCloseTo(0, 12);
      const body = s['Cdf']![i]! + s['Cdp']![i]! + s['Cdb']![i]!;
      const override = s['Cd']![i]! - body;
      const refBody = body - (carrier['overrideCDBodyIncludesBase'] === false ? s['Cdb']![i]! : 0);
      const expected = (ratio === undefined ? num(carrier, 'overrideCD', 0) : ratio * refBody) * referenceArea(tree)
        * (t > separation ? normalization : 1);
      expect(override * s['Ar']![i]! / expected - 1, `${kind} t=${t}`).toBeCloseTo(0, 10);
      if (t < separation) before++; else after++;
    });
    expect(before).toBeGreaterThan(5);
    expect(after).toBeGreaterThan(5);
  }, 60_000);

  it.each(['plate', 'streamlinedbase', 'fairing'] as const)('leaves every single-stage %s flight column bit-identical', (kind) => {
    const lowered = engineTree(design(kind, false));
    const without = structuredClone(lowered);
    delete findNode(without, 'bump')!['overrideCDReferenceRadius'];
    delete findNode(without, 'bump')!['overrideCDBodyNormalized'];
    const fly = (tree: RocketTree) => {
      const rocket = OrkRocket.buildTree(tree);
      rocket.setMotorById('mount', MOTOR);
      return rocket.simulate({ series: 'full', randomSeed: 7, windAverage: 0, windStdDeviation: 0 }).series;
    };
    expect(fly(lowered)).toEqual(fly(without));
  }, 60_000);

  it('keeps an imported .ork-style user override in live-area units after separation', () => {
    const source = design('plate');
    const bump = findNode(source, 'bump')!;
    bump.type = 'railbutton';
    bump['overrideCD'] = 0.7;
    bump['launchGuide'] = false;
    findNode(source, 'mount')!.name = 'Regression mount';
    const imported = importOrk(exportOrk({ name: 'User override', tree: source })).tree;
    const lowered = engineTree(imported);
    const nodes = (parts: ComponentNode[]): ComponentNode[] => parts.flatMap(n => [n, ...nodes(n.children ?? [])]);
    const carrier = nodes(lowered.components).find(n => n.name === 'Camera')!;
    expect(carrier).not.toHaveProperty('overrideCDReferenceRadius');
    expect(carrier).not.toHaveProperty('overrideCDBodyNormalized');
    expect(carrier).not.toHaveProperty('overrideCDBodyRatio');
    const rocket = OrkRocket.buildTree(lowered);
    rocket.setMotorById(nodes(lowered.components).find(n => n.name === 'Regression mount')!.id!, MOTOR);
    const result = rocket.simulate({ series: 'full', randomSeed: 7, windAverage: 0, windStdDeviation: 0 });
    const separation = result.events.find(e => e.type === 'STAGE_SEPARATION')!.time;
    const branch = result.branches!.find(b => b.name === 'Sustainer')!;
    const end = Math.min(...branch.events.filter(e => e.type === 'APOGEE' || e.type === 'TUMBLE').map(e => e.time));
    let rows = 0;
    branch.series.time.forEach((t, i) => {
      if (t <= separation + 1e-6 || t >= end) return;
      const s = branch.series;
      const override = s['Cd']![i]! - s['Cdf']![i]! - s['Cdp']![i]! - s['Cdb']![i]!;
      expect(override / 0.7 - 1).toBeCloseTo(0, 10);
      rows++;
    });
    expect(rows).toBeGreaterThan(5);
  }, 60_000);
});
