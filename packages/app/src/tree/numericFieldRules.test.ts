import { describe, expect, it } from 'vitest';
import type { ComponentNode } from '@online-openrocket/engine';
import { filletMaterialPatch, numericFieldRules } from './numericFieldRules.js';
import { FIELDS, fieldLimit, applyFieldLimit } from './schema.js';
import { applyStageNozzles } from './treeModel.js';
import { MAX_DIMENSION_M } from './schema.js';
import { limitPatch, sanitizeTree } from './sanitize.js';

it('bounds nozzle values installed from a saved configuration', () => {
  const tree = applyStageNozzles({ components: [{ type: 'stage', id: 's' }] }, { s: MAX_DIMENSION_M * 2 });
  expect(tree.components[0]!['nozzleExitDiameter']).toBe(MAX_DIMENSION_M);
});

const field = (node: ComponentNode, key: string) => FIELDS[node.type]!.find(f => f.key === key)!;
const rules = (node: ComponentNode, key: string, bodyRadius: number | null = null) =>
  numericFieldRules(node, field(node, key), bodyRadius);

it('bounds rail-button edits in the simulator’s setter order', () => {
  const button: ComponentNode = { type: 'railbutton', totalHeight: 0.008, baseHeight: 0.006,
    flangeHeight: 0.002, outerDiameter: 0.0097, innerDiameter: 0.008 };
  expect(rules(button, 'baseHeight').maxSi).toBeCloseTo(0.006, 12);
  expect(rules(button, 'flangeHeight').maxSi).toBeCloseTo(0.002, 12);
  expect(rules(button, 'innerDiameter').maxSi).toBeCloseTo(0.0097, 12);
  const notes: string[] = [];
  const edit = limitPatch(button, { totalHeight: 0.0045, outerDiameter: 0.004, flangeHeight: 0.006 }, notes);
  expect(edit).toEqual({ totalHeight: 0.0045, outerDiameter: 0.004,
    baseHeight: expect.closeTo(0.0025, 12), flangeHeight: expect.closeTo(0.002, 12), innerDiameter: 0.004 });
  expect(notes).toHaveLength(3);
});

it('repairs conflicting restored rail-button dimensions and preserves absent dimensions', () => {
  const old: ComponentNode = { type: 'railbutton', outerDiameter: 0.004 };
  const notes: string[] = [];
  const tree = sanitizeTree({ components: [
    { type: 'railbutton', totalHeight: 0.006, baseHeight: 0.005, flangeHeight: 0.006,
      outerDiameter: 0.006, innerDiameter: 0.008 }, old,
  ] }, notes);
  expect(tree.components[0]).toMatchObject({
    totalHeight: 0.006, baseHeight: 0.004, flangeHeight: 0.002, innerDiameter: 0.006,
  });
  expect(tree.components[1]).toBe(old);
  expect(notes).toHaveLength(3);
  expect(sanitizeTree(tree)).toBe(tree);
});

it.each(['innertube', 'tubecoupler', 'centeringring', 'engineblock', 'bulkhead',
  'parachute', 'streamer', 'shockcord', 'masscomponent'] as const)('floors a negative %s radial distance on edit and restore', type => {
  const node: ComponentNode = { type, radialPosition: -0.013, radialDirection: 0.4 };
  expect(limitPatch(node, { radialPosition: -0.013 })).toEqual({ radialPosition: 0 });
  expect(sanitizeTree({ components: [node] }).components[0]).toMatchObject({ radialPosition: 0, radialDirection: 0.4 });
});

it.each(['freeformfinset', 'ellipticalfinset', 'trapezoidfinset'] as const)('J6 bounds signed cant for %s at the flown limit', type => {
  const limit = fieldLimit(type, 'cant')!;
  expect(limit).toBeDefined();
  for (const sign of [-1, 1]) {
    expect(applyFieldLimit(limit, sign * Math.PI / 12)).toBeCloseTo(sign * Math.PI / 12, 14);
    expect(applyFieldLimit(limit, sign * Math.PI / 9)).toBeCloseTo(sign * Math.PI / 12, 14);
  }
});

it('treats a non-finite tube-fin radius as automatic when editing count', () => {
  expect(rules({ type: 'tubefinset', outerRadius: Infinity }, 'finCount', 0.02).maxCount).toBe(8);
});

describe('numeric model rules extracted from the panel (S3a-8)', () => {
  it('caps touching tube radii and counts, retaining the automatic SI radius', () => {
    const node: ComponentNode = { type: 'tubefinset', finCount: 6 };
    expect(rules(node, 'outerRadius', 0.02).maxSi).toBeCloseTo(0.02, 12);
    expect(rules(node, 'outerRadius', 0.02).autoRadiusSi).toBeCloseTo(0.02, 12);
    expect(rules({ ...node, outerRadius: 0.02 }, 'finCount', 0.02).maxCount).toBe(6);
    expect(rules({ ...node, outerRadius: 0.001 }, 'finCount', 0.02).maxCount).toBe(8);
    expect(rules({ ...node, finCount: 2 }, 'outerRadius', 0.02).maxSi).toBeUndefined();
    expect(rules({ ...node, outerRadius: 0.01 }, 'outerRadius', 0.02).autoRadiusSi).toBeUndefined();
    expect(rules(node, 'outerRadius').maxSi).toBeUndefined();
  });

  it('returns shape-specific ceilings and blank defaults without changing a stated parameter', () => {
    expect(rules({ type: 'nosecone', shape: 'haack' }, 'shapeParameter')).toMatchObject({ maxSi: 1 / 3, shapeDefault: 0 });
    expect(rules({ type: 'nosecone' }, 'shapeParameter')).toMatchObject({ maxSi: 1, shapeDefault: 1 });
    expect(rules({ type: 'transition' }, 'shapeParameter')).toMatchObject({ maxSi: 1, shapeDefault: 0 });
    expect(rules({ type: 'nosecone', shape: 'power', shapeParameter: 0.2 }, 'shapeParameter').shapeDefault).toBeUndefined();
  });

  it('uses the flown canopy ceiling, including absent, zero and non-finite diameters', () => {
    for (const diameter of [undefined, NaN, Infinity]) {
      expect(rules({ type: 'parachute', diameter }, 'spillHoleDiameter').maxSi).toBeCloseTo(0.285, 12);
    }
    expect(rules({ type: 'parachute', diameter: 2 }, 'spillHoleDiameter').maxSi).toBe(1.9);
    for (const diameter of [0, -1]) expect(rules({ type: 'parachute', diameter }, 'spillHoleDiameter').maxSi).toBeUndefined();
  });

  it.each(['trapezoidfinset', 'ellipticalfinset', 'freeformfinset'] as const)(
    'keeps first-enable and zero-radius material semantics for %s, rounded and airfoil', type => {
      for (const crossSection of ['rounded', 'airfoil']) {
        const node: ComponentNode = { type, crossSection, points: [[0, 0], [0.2, 0.1], [0.1, 0]] };
        const before = structuredClone(node);
        expect(filletMaterialPatch(node, 0.001, { filletRadius: 0.001 })).toEqual({
          filletRadius: 0.001, filletDensity: 1200, filletMaterialName: 'Epoxy + silica (fillet paste)',
        });
        expect(filletMaterialPatch({ ...node, filletRadius: 0.001 }, 0, { filletRadius: 0 })).toEqual({
          filletRadius: 0, filletDensity: 680, filletMaterialName: 'Cardboard',
        });
        expect(filletMaterialPatch(node, 0, { filletRadius: 0 })).toEqual({ filletRadius: 0 });
        expect(node).toEqual(before);
      }
    });

  it.each(['filletDensity', 'filletMaterialName', 'filletMaterialGroup'])(
    'preserves a stored or edit-supplied %s, including explicitly cleared partner keys', key => {
      const node: ComponentNode = { type: 'freeformfinset' };
      const patch = { filletRadius: 0.002 };
      expect(filletMaterialPatch({ ...node, [key]: 'kept' }, 0.002, patch)).toBe(patch);
      const partner = { ...patch, [key]: undefined };
      expect(filletMaterialPatch(node, 0.002, partner)).toBe(partner);
    });
});
