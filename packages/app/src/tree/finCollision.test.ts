import { afterEach, expect, it, vi } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { finCollisionFor } from './finCollision.js';
import * as solidContext from './solidContext.js';
import * as finRoot from './finRoot.js';
import { autoAlignFinSets } from './finAlign.js';
import { findNode } from './treeModel.js';
import { KERNEL_DEFAULT_FIN_POINTS } from './kernelDefaults.js';

afterEach(() => vi.restoreAllMocks());

it.each([[0.0002, true], [0.0005, false]] as const)('Dec21:S4a-4 checks canted stock across a %s m axial gap', (gap, contact) => {
  const plate: ComponentNode = { type: 'trapezoidfinset', id: 'plate', thickness: 0.006, cant: 0.25,
    rootChord: 0.02, tipChord: 0.02, height: 0.03, sweep: 0, finCount: 3,
    position: { method: 'top', offset: 0 } };
  const tube: ComponentNode = { type: 'tubefinset', id: 'tube', length: 0.04, outerRadius: 0.02, thickness: 0.001,
    finCount: 3, position: { method: 'top', offset: 0.02 + gap } };
  const parent: ComponentNode = { type: 'bodytube', length: 0.3, outerRadius: 0.03, children: [plate, tube] };
  const tree = { components: [parent] };
  expect(finCollisionFor(tree, parent)(plate, tube, { comparisons: 0, limit: 10000 })).toBe(contact);
  expect(autoAlignFinSets(tree).changes).toHaveLength(contact ? 1 : 0);
});

it('Dec21:W3-r25 leaves a canted fin alone when the nearest stock clears the tube', () => {
  const tube: ComponentNode = { type: 'tubefinset', id: 'tube', length: 0.04, outerRadius: 0.02, thickness: 0.001,
    finCount: 1, position: { method: 'top', offset: 0.085 } };
  const plate: ComponentNode = { type: 'freeformfinset', id: 'plate', thickness: 0.003, cant: 0.25, finCount: 1,
    points: [[0, 0], [0.075, 0.05], [0.145, 0.035], [0.14, 0.027], [0.08, 0.042], [0.07, 0]],
    position: { method: 'top', offset: 0 } };
  const parent: ComponentNode = { type: 'bodytube', length: 0.3, outerRadius: 0.03, children: [tube, plate] };
  const tree = { components: [parent] };
  expect.soft(finCollisionFor(tree, parent)(tube, plate, { comparisons: 0, limit: 10000 })).toBe(false);
  expect(autoAlignFinSets(tree).tree).toBe(tree);
});

it('Dec21:W3-r25 detects contact inside canted stock even when its projected perimeter clears', () => {
  const plate: ComponentNode = { type: 'trapezoidfinset', id: 'plate', thickness: 0.003, cant: 0.25, finCount: 1,
    rootChord: 0.2, tipChord: 0.2, height: 0.06, sweep: 0, position: { method: 'top', offset: 0 } };
  const tube: ComponentNode = { type: 'tubefinset', id: 'tube', length: 0.01, outerRadius: 0.02, thickness: 0.001,
    finCount: 1, position: { method: 'top', offset: 0.12 } };
  const parent: ComponentNode = { type: 'bodytube', length: 0.3, outerRadius: 0.03, children: [plate, tube] };
  expect(finCollisionFor({ components: [parent] }, parent)(plate, tube, { comparisons: 0, limit: 10000 })).toBe(true);
});

it.each([false, true])('S4b-b1 detects a plate crossing the tube wall only when it reaches the wall (%s)', crosses => {
  const tube: ComponentNode = { type: 'tubefinset', length: 0.04, outerRadius: 0.02, thickness: 0.001,
    position: { method: 'top', offset: 0.12 } };
  const plate: ComponentNode = { type: 'freeformfinset', thickness: 0.003,
    points: [[0, 0], [0.10, 0.02], ...(crosses ? [[0.20, 0.068]] : []), [0.20, 0.02], [0.07, 0]],
    position: { method: 'top', offset: 0 } };
  const parent: ComponentNode = { type: 'bodytube', length: 0.3, outerRadius: 0.05, children: [tube, plate] };
  expect(finCollisionFor({ components: [parent] }, parent)(tube, plate, { comparisons: 0, limit: 10_000 })).toBe(crosses);
});

it.each([
  { filled: true, cant: 0, meets: true },
  { filled: false, cant: 0.02, meets: false },
  { filled: false, cant: 0.1, meets: false, rootEnd: 0.09 },
  { filled: false, cant: 0.2, meets: true },
])('S4b-b1 checks filled=$filled and cant=$cant against the tube bore', ({ filled, cant, meets, rootEnd = 0.07 }) => {
  const tube: ComponentNode = { type: 'tubefinset', length: 0.04, outerRadius: 0.02,
    position: { method: 'top', offset: 0.12 } };
  const plate: ComponentNode = { type: 'freeformfinset', thickness: 0.003, cant,
    points: [[0, 0], [0.10, 0.02], [0.20, 0.02], [rootEnd, 0]], position: { method: 'top', offset: 0 } };
  const parent: ComponentNode = { type: 'bodytube', length: 0.3, outerRadius: 0.05, thickness: 0.001,
    filled, children: [tube, plate] };
  expect(finCollisionFor({ components: [parent] }, parent)(tube, plate, { comparisons: 0, limit: 10_000 })).toBe(meets);
});

it.each([-0.04, NaN, Infinity, -Infinity])('S4b-b1 uses the sanitised plate thickness for %s m', thickness => {
  // A plate inside the bore that a thick enough plate would push into the
  // wall, so the thickness decides the answer (W3F r3: the earlier fixture
  // sat on the wall and collided at any thickness).
  const tube: ComponentNode = { type: 'tubefinset', length: 0.04, outerRadius: 0.02, thickness: 0.001,
    position: { method: 'top', offset: 0.12 } };
  const plateWith = (t: number): ComponentNode => ({ type: 'freeformfinset', thickness: t,
    points: [[0, 0], [0.10, 0.02], [0.20, 0.02], [0.07, 0]], position: { method: 'top', offset: 0 } });
  const meets = (plate: ComponentNode) => {
    const parent: ComponentNode = { type: 'bodytube', length: 0.3, outerRadius: 0.05, children: [tube, plate] };
    return finCollisionFor({ components: [parent] }, parent)(tube, plate, { comparisons: 0, limit: 10_000 });
  };
  expect(meets(plateWith(0.03))).toBe(true);
  expect(meets(plateWith(thickness))).toBe(false);
});

it('S4b-b1 does not count canted stock wholly beside the tube as wall contact', () => {
  // The plate's stock across the tube's stations is at least ~27 mm from the
  // tube's plane in the tangential direction alone, beyond its 20 mm outer
  // radius (Codex W3F r3): no contact, so nothing is turned.
  const tube: ComponentNode = { type: 'tubefinset', length: 0.04, outerRadius: 0.02, thickness: 0.001,
    position: { method: 'top', offset: 0.15 } };
  const plate: ComponentNode = { type: 'freeformfinset', thickness: 0.003, cant: 0.25,
    points: [[0, 0], [0.10, 0.02], [0.20, 0.02], [0.07, 0]], position: { method: 'top', offset: 0 } };
  const parent: ComponentNode = { type: 'bodytube', length: 0.3, outerRadius: 0.05, thickness: 0.001,
    children: [tube, plate] };
  expect(finCollisionFor({ components: [parent] }, parent)(tube, plate, { comparisons: 0, limit: 10_000 })).toBe(false);
});

it('S4b-g2 reuses a deterministic fallback after seating charges outline validation', () => {
  const invalid: ComponentNode = { type: 'freeformfinset',
    points: [[0, 0], ...Array.from({ length: 999 }, (_, i) => [(i + 1) / 10_000, 0.02]), [0.1, 0]] };
  const plate: ComponentNode = { type: 'trapezoidfinset' };
  const parent: ComponentNode = { type: 'bodytube', outerRadius: 0.05, length: 0.3, children: [invalid, plate] };
  const original = finRoot.finOnMount;
  const seat = vi.spyOn(finRoot, 'finOnMount').mockImplementation((points, start, mount) => {
    const result = original(points, start, mount);
    return points.length > 1000 ? { ...result, lobes: [[[0, 0], [0.05, 0], [0.1, 0]]] } : result;
  });
  const meet = finCollisionFor({ components: [parent] }, parent);
  const budget = { comparisons: 0, limit: 2_000_000 };
  expect(meet(invalid, plate, budget)).toBeUndefined();
  expect(meet(invalid, plate, budget)).toBeUndefined();
  expect(seat).toHaveBeenCalledTimes(2);
  expect(budget.comparisons).toBeLessThan(budget.limit);
});

it.each([
  { label: 'transition', parent: { type: 'transition' as const, foreRadius: 0.02, aftRadius: 0.05 }, a: {} },
  { label: 'nose cone without a fin id', parent: { type: 'nosecone' as const }, a: { id: undefined } },
  { label: 'pod', parent: { type: 'podset' as const }, a: {} },
  { label: 'unknown radius', parent: { outerRadius: NaN }, a: {} },
  { label: 'absolute position', parent: {}, a: { position: { method: 'absolute' as const, offset: 0 } } },
  { label: 'missing freeform points', parent: {}, a: { type: 'freeformfinset' as const } },
  { label: 'default freeform points', parent: {}, a: { type: 'freeformfinset' as const,
    points: KERNEL_DEFAULT_FIN_POINTS.map(([x, y]) => [x, y]) } },
  { label: 'invalid dimension', parent: {}, a: { height: NaN } },
  { label: 'crossed freeform', parent: {}, a: { type: 'freeformfinset' as const,
    points: [[0, 0], [0.08, 0.04], [0.02, 0.04], [0.1, 0]] } },
  { label: 'cancelling lobes', parent: {}, a: { type: 'freeformfinset' as const,
    points: [[0, 0], [0.025, 0.04], [0.05, 0], [0.12, -0.10], [0.07, 0]] } },
  { label: 'gap between lobes', parent: {}, a: { type: 'freeformfinset' as const,
    points: [[0, 0], [0.02, 0.04], [0.04, 0], [0.16, 0], [0.18, 0.04], [0.20, 0]] } },
])('returns unknown for $label and keeps span-based alignment', ({ label, parent: fields, a: fieldsA }) => {
  const a: ComponentNode = { type: 'trapezoidfinset', id: 'a', rootChord: 0.1, height: 0.04,
    finCount: 3, position: { method: 'top', offset: 0 }, ...fieldsA };
  const b: ComponentNode = { type: 'trapezoidfinset', id: 'b', rootChord: 0.1, height: 0.04,
    finCount: 3, position: { method: 'top', offset: 0 } };
  const parent: ComponentNode = { type: 'bodytube', id: 'body', length: 0.3, outerRadius: 0.05,
    children: [a, b], ...fields };
  const tree: RocketTree = { components: [parent] };
  const budget = { comparisons: 0, limit: 10000 };
  expect(finCollisionFor(tree, parent)(a, b, budget)).toBeUndefined();
  expect(budget.comparisons).toBeLessThanOrEqual(budget.limit);
  // Unsupported parent types/invalid dimensions can be excluded by isFinSet;
  // the valid multi-lobe, missing-points and absolute cases must still align.
  if (['cancelling lobes', 'gap between lobes', 'missing freeform points', 'absolute position'].includes(label)) {
    expect(findNode(autoAlignFinSets(tree).tree, 'b')!['rotation']).toBeCloseTo(Math.PI / 3, 10);
  }
});

it.each([
  { type: 'trapezoidfinset' as const, rootChord: 0 },
  { type: 'trapezoidfinset' as const, rootChord: 5e-8 },
  { type: 'freeformfinset' as const, points: [[0, 0], [0.02, 0.05], [0.07, 0.05], [0, 0]] },
].flatMap(fields => [true, false].map(meets => ({ fields, meets }))))('keeps both root endpoints when seating a nearly closed outline %j', ({ fields, meets }) => {
  const a: ComponentNode = { id: 'a', finCount: 3, rotation: 0, tipChord: 0.05, sweep: 0.02,
    height: 0.05, thickness: 0.003, crossSection: 'rounded',
    position: { method: 'top', offset: 0 }, ...fields };
  const b: ComponentNode = { type: 'freeformfinset', id: 'b', finCount: 3, rotation: 0,
    // The low triangle meets only the spurious edge made by lowering A's
    // trailing tip onto the body. The actual tip passes well above it.
    points: meets ? [[0, 0], [-0.04, 0.045], [0.01, 0]] : [[0, 0], [0.005, 0.01], [0.01, 0]],
    thickness: 0.003, crossSection: 'airfoil',
    position: { method: 'top', offset: meets ? 0.1 : 0.05 } };
  const parent: ComponentNode = { type: 'bodytube', id: 'body', length: 0.3, outerRadius: 0.05,
    children: [a, b] };
  const tree: RocketTree = { components: [parent] };
  expect(finCollisionFor(tree, parent)(a, b, { comparisons: 0, limit: 1000 })).toBe(meets);
  const aligned = autoAlignFinSets(tree);
  if (meets) expect(findNode(aligned.tree, 'b')!['rotation']).toBeCloseTo(Math.PI / 3, 10);
  else {
    expect(aligned.changes).toEqual([]);
    expect(aligned.tree).toBe(tree);
  }
});

it('keeps a valid three-point freeform whose last point nearly closes on its first', () => {
  // Codex r3 (FA1): the mesh helper drops the closing point and returns null
  // for this outline; the collision check must still see the planform.
  const a: ComponentNode = { type: 'freeformfinset', id: 'a', finCount: 3, rotation: 0, thickness: 0.003,
    crossSection: 'rounded', points: [[0, 0], [0.1, 0.05], [5e-8, 0]], position: { method: 'top', offset: 0 } };
  const b: ComponentNode = { type: 'trapezoidfinset', id: 'b', finCount: 3, rotation: 0, thickness: 0.003,
    crossSection: 'airfoil', rootChord: 0.04, tipChord: 0.02, sweep: 0, height: 0.05,
    position: { method: 'top', offset: 0.04 } };
  const parent: ComponentNode = { type: 'bodytube', id: 'body', length: 0.3, outerRadius: 0.05, children: [a, b] };
  const tree: RocketTree = { components: [parent] };
  expect(finCollisionFor(tree, parent)(a, b, { comparisons: 0, limit: 1000 })).toBe(true);
  expect(findNode(autoAlignFinSets(tree).tree, 'b')!['rotation']).toBeCloseTo(Math.PI / 3, 10);
});

it('uses the body tube surface directly and reuses each outline across sibling comparisons', () => {
  const context = vi.spyOn(solidContext, 'solidContextFor');
  const seat = vi.spyOn(finRoot, 'finOnMount');
  const fins: ComponentNode[] = ['a', 'b', 'c'].map(id => ({
    type: 'trapezoidfinset', id, rootChord: 0.1, tipChord: 0.05, height: 0.05, sweep: 0.02,
  }));
  const parent: ComponentNode = { type: 'bodytube', id: 'body', length: 1, outerRadius: 0.05, children: fins };
  const tree: RocketTree = { components: [parent] };
  const meet = finCollisionFor(tree, parent);
  const budget = { comparisons: 0, limit: 1000 };
  expect(meet(fins[0]!, fins[1]!, budget)).toBe(true);
  expect(meet(fins[0]!, fins[2]!, budget)).toBe(true);
  expect(meet(fins[1]!, fins[2]!, budget)).toBe(true);
  expect(context).not.toHaveBeenCalled();
  expect(seat).toHaveBeenCalledTimes(3);
});

it('reserves quadratic edge work before entering the intersection loop', () => {
  const fins: ComponentNode[] = ['a', 'b'].map(id => ({ type: 'tubefinset', id, length: 0.1, outerRadius: 0.01 }));
  const parent: ComponentNode = { type: 'bodytube', length: 1, outerRadius: 0.05, children: fins };
  const meet = finCollisionFor({ components: [parent] }, parent);
  // Four edges each: one pair visit + 16 edge pairs + 16 linear-walk steps.
  expect(meet(fins[0]!, fins[1]!, { comparisons: 0, limit: 32 })).toBeUndefined();
  expect(meet(fins[0]!, fins[1]!, { comparisons: 0, limit: 33 })).toBe(true);
});

it('checks a triangular trapezoid (zero tip chord) by its outline instead of falling back', () => {
  // agy r4 (FA1): finPlanformPoints repeats the tip of a zero-tip-chord fin;
  // that must not send a separated pair back to the old span rule.
  const a: ComponentNode = { type: 'trapezoidfinset', id: 'a', finCount: 3, rotation: 0,
    rootChord: 0.15, tipChord: 0, sweep: 0.22, height: 0.10, position: { method: 'top', offset: 0 } };
  const b: ComponentNode = { type: 'trapezoidfinset', id: 'b', finCount: 3, rotation: 0,
    rootChord: 0.10, tipChord: 0.05, sweep: 0.02, height: 0.02, position: { method: 'top', offset: 0.18 } };
  const parent: ComponentNode = { type: 'bodytube', id: 'body', length: 0.6, outerRadius: 0.05, children: [a, b] };
  const tree: RocketTree = { components: [parent] };
  expect(finCollisionFor(tree, parent)(a, b, { comparisons: 0, limit: 100_000 })).toBe(false);
  expect(autoAlignFinSets(tree).changes).toEqual([]);
});
