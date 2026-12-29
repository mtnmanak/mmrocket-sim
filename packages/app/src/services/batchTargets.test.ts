import { expect, it, vi } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { batchMatchingMounts, batchTargetsDefault, batchMountDisclosure } from './batchMountDisclosure.js';
import { batchRingChoice, batchRingSplits } from './batchRing.js';
import { testMotor } from './autoDelay.testSupport.js';
import type { BatchMountOption } from './batchSweep.js';

const option = (id: string): BatchMountOption => ({ id, label: id, diameterMm: 75, motorCount: 1, maxMotorLengthM: null });
function ring(angles = [0, 90, 180, 270], rotation = 0): RocketTree {
  return { components: [{ type: 'stage', id: 'stage', children: [{ type: 'bodytube', id: 'body', children:
    angles.map((angle, i) => ({ type: 'innertube', id: `m${i}`, name: 'MMT', motorMount: true,
      outerRadius: 0.0385, thickness: 0.001, radialPosition: 0.06,
      radialDirection: angle * Math.PI / 180 + rotation })) }] }] };
}
const options = (tree: RocketTree) => tree.components[0]!.children![0]!.children!.map(m => option(m.id!));

it('Dec21:S3d-2 keeps opposite pairs when the first mount changes', () => {
  const tree = ring([0, 90.8, 181.6, -89.2]);
  const tubes = tree.components[0]!.children![0]!.children!;
  expect(batchRingSplits(tree, options(tree)).halves?.mountGroups).toEqual([['m0', 'm2'], ['m1', 'm3']]);
  tubes.push(tubes.shift()!);
  expect(batchRingSplits(tree, options(tree)).halves?.mountGroups).toEqual([['m1', 'm3'], ['m2', 'm0']]);
});

function* treeOrders<T>(items: readonly T[]): Generator<T[]> {
  if (!items.length) yield [];
  for (const [i, item] of items.entries()) {
    for (const tail of treeOrders(items.filter((_, j) => j !== i))) yield [item, ...tail];
  }
}

it.each([
  { angles: [0, 89.1, 180.9, 270], eligible: true },
  { angles: [0, 90.8, 181.6, 270.8], eligible: true },
  { angles: [0, 90.99, 180, 270], eligible: true },
  { angles: [0, 91.01, 180, 270], eligible: false },
  { angles: [0, 0.5, 180, 270], eligible: false },
  { angles: [0, 61, 122, 183, 242, 301], eligible: false },
])('Dec21:S3d-2 offers ring $angles in every tree order when eligible=$eligible', ({ angles, eligible }) => {
  const tree = ring(angles);
  const body = tree.components[0]!.children![0]!;
  for (const order of treeOrders(body.children!)) {
    body.children = order;
    expect(batchRingSplits(tree, options(tree)).halves !== null).toBe(eligible);
  }
});

it('Dec21:S3d-2 refuses a ring with a tube on the axis in every tree order', () => {
  const tree = ring([0, 90, 180, 270]);
  const body = tree.components[0]!.children![0]!;
  // Within the half millimetre the radii may differ by, but the centre has no angle.
  body.children!.forEach((tube, i) => { tube.radialPosition = i ? 0.0004 : 0; });
  for (const order of treeOrders(body.children!)) {
    body.children = order;
    expect(batchRingSplits(tree, options(tree)).halves).toBeNull();
  }
});

it.each([{ angles: [0, 90.8, 181.6, -89.2] }, { angles: [0, 89.1, 180.9, 270] }])('Dec21:S3d-b5 offers a ring-only subset for $angles', ({ angles }) => {
  const tree = ring([...angles, 0]);
  const tubes = tree.components[0]!.children![0]!.children!;
  tubes[4]!.radialPosition = 0;
  const subset = () => batchRingChoice(tree, options(tree), 'm1').ring?.map(m => m.id).sort();
  expect(subset()).toEqual(['m0', 'm1', 'm2', 'm3']);
  tubes.push(tubes.shift()!);
  expect(subset()).toEqual(['m0', 'm1', 'm2', 'm3']);
});

it('124 shares stage/bore matching and defaults by motor identity alone', () => {
  const tree = ring();
  const mounts = options(tree);
  expect(batchMatchingMounts(tree, mounts, mounts[0]!)).toHaveLength(4);
  expect(batchTargetsDefault(mounts, {}, {}, {})).toBe(true);
  const spec = testMotor(false, 5).spec;
  const specs = Object.fromEntries(mounts.map(m => [m.id, spec]));
  const ids = Object.fromEntries(mounts.map(m => [m.id, 'same']));
  expect(batchTargetsDefault(mounts, specs, {}, ids)).toBe(true);
  expect(batchTargetsDefault(mounts, specs, {}, { ...ids, m1: 'different' })).toBe(false);
  expect(batchTargetsDefault(mounts, { ...specs, m1: { ...spec, ejectionDelay: Infinity } }, {}, ids)).toBe(true);
  expect(batchTargetsDefault(mounts, specs, { m1: testMotor(true, 8) }, ids)).toBe(true);
  const ex = Object.fromEntries(mounts.map(m => [m.id, { ...testMotor(false, 5), meta: { label: 'EX', exMotorId: 'ex:same' } }]));
  expect(batchTargetsDefault(mounts, specs, ex, {})).toBe(true);
  expect(batchTargetsDefault(mounts, specs, { ...ex, m1: { ...ex.m1!, meta: { label: 'EX', exMotorId: 'ex:other' } } }, {})).toBe(false);
  expect(batchTargetsDefault(mounts, { m0: spec }, {}, ids)).toBe(false);
  tree.components[0]!.children![0]!.children![1]!['outerRadius'] = 0.04;
  const other = tree.components[0]!.children![0]!.children!.pop()!;
  tree.components.push({ type: 'stage', id: 'other', children: [other] });
  expect(batchMatchingMounts(tree, mounts, mounts[0]!).map(m => m.id)).toEqual(['m0', 'm2']);
});

it('124 discloses every candidate target with numbered names and cautions only for kept matches', () => {
  const tree = ring(); const mounts = options(tree);
  const all = batchMountDisclosure(tree, mounts, mounts[0]!, {}, {}, {}, {}, mounts.map(m => m.id));
  expect(all.text).toBe('Candidates fly in MMT 1, MMT 2, MMT 3 and MMT 4.');
  expect(all.matching).toBe(false);
  expect(all.mixedUnavailable).toBeNull();
  const one = batchMountDisclosure(tree, mounts, mounts[0]!, {}, {}, {}, {});
  expect(one.text).toContain('Each row is that mix');
  expect(one.matching).toBe(true);
});

it.each([0, 0.37, -2.8])('125 pairs opposite tubes regardless of common rotation %s', rotation => {
  const tree = ring(undefined, rotation); const mounts = options(tree);
  const splits = batchRingSplits(tree, mounts);
  expect(splits.halves?.mountGroups).toEqual([['m0', 'm2'], ['m1', 'm3']]);
  expect(splits.halves?.tree).toBe(tree);
  expect(splits.pairs).toBeNull();
});

it('125 six-ring halves alternate and three pairs are diametrically opposite', () => {
  const tree = ring([0, 60, 120, 180, 240, 300]);
  const splits = batchRingSplits(tree, options(tree));
  expect(splits.halves?.mountGroups).toEqual([['m0', 'm2', 'm4'], ['m1', 'm3', 'm5']]);
  expect(splits.pairs?.mountGroups).toEqual([['m0', 'm3'], ['m1', 'm4'], ['m2', 'm5']]);
  for (const pair of splits.pairs!.mountGroups!) {
    const nodes = pair.map(id => tree.components[0]!.children![0]!.children!.find(m => m.id === id)!);
    expect(Math.abs(Number(nodes[0]!['radialDirection']) - Number(nodes[1]!['radialDirection']))).toBeCloseTo(Math.PI);
  }
});

it('S3c-14 pairs separate mounts inside their common coupler', () => {
  const tree = ring();
  const mounts = options(tree);
  const body = tree.components[0]!.children![0]!;
  body.children = [{ type: 'tubecoupler', id: 'coupler', length: 0.2, outerRadius: 0.105,
    children: body.children }];
  expect(batchRingSplits(tree, mounts).halves?.mountGroups).toEqual([['m0', 'm2'], ['m1', 'm3']]);
  expect(batchMountDisclosure(tree, mounts, mounts[0]!, {}, {}, {}, {}, mounts.map(m => m.id)).mixedUnavailable)
    .toBeNull();
});

it.each(['spacing', 'radius', 'parent', 'cluster', 'copies', 'bore'] as const)('125 rejects %s and explains a failed ring', defect => {
  const tree = ring(); const mounts = options(tree);
  const nodes = tree.components[0]!.children![0]!.children!;
  if (defect === 'spacing') nodes[1]!['radialDirection'] = 80 * Math.PI / 180;
  if (defect === 'radius') nodes[1]!['radialPosition'] = 0.062;
  if (defect === 'cluster') nodes[1]!['cluster'] = 'double';
  if (defect === 'copies') mounts[1]!.motorCount = 2;
  if (defect === 'bore') nodes[1]!['outerRadius'] = 0.04;
  if (defect === 'parent') tree.components[0]!.children!.push({ type: 'bodytube', id: 'body2', children: [nodes.pop()!] } as ComponentNode);
  expect(batchRingSplits(tree, mounts).halves).toBeNull();
  expect(batchMountDisclosure(tree, mounts, mounts[0]!, {}, {}, {}, {}, mounts.map(m => m.id)).mixedUnavailable)
    .toContain('four or six single inner tubes evenly spaced on one ring');
});

it('S7f-b7 includes a ring with a 0.5 mm full bore and radius range', () => {
  const tree = ring();
  const tubes = tree.components[0]!.children![0]!.children!;
  [0.019875, 0.01975, 0.019875, 0.020].forEach((radius, i) => { tubes[i]!.outerRadius = radius; });
  const mounts = options(tree);
  expect.soft(batchRingSplits(tree, mounts).halves?.groupSize).toBe(2);
  expect.soft(batchRingSplits(tree, [mounts[1]!, mounts[0]!, ...mounts.slice(2)]).halves?.groupSize).toBe(2);
  tubes.forEach(tube => { tube.outerRadius = 0.020; });
  tubes[2]!.radialPosition = 0.0605;
  expect(batchRingSplits(tree, mounts).halves?.groupSize).toBe(2);
});

it.each([[0.0005, true], [0.00051, false]] as const)('S7f-b7 checks the centre offset at %s m', (radialPosition, onAxis) => {
  const tree = ring();
  const tubes = tree.components[0]!.children![0]!.children!;
  tubes.push({ ...tubes[0]!, id: 'centre', radialPosition, radialDirection: Math.PI / 180 });
  expect(batchRingChoice(tree, options(tree), 'm0').ring).toHaveLength(4);
  expect(batchRingChoice(tree, options(tree), 'centre').suggested !== null).toBe(onAxis);
});

it.each([4, 6])('S3a-4 offers the %s-ring whatever single tubes lie beside it', n => {
  const angles = Array.from({ length: n }, (_, i) => i * 360 / n);
  for (const extra of [[0.03, 0.0385], [0.03, 0.03875], [0.0605, 0.0385], [0.1, 0.0385]] as const) {
    const tree = ring(angles), wanted = options(tree).map(m => m.id);
    const tubes = tree.components[0]!.children![0]!.children!;
    tubes.push({ ...tubes[0]!, id: 'extra', radialPosition: extra[0], radialDirection: 0.3, outerRadius: extra[1] });
    const mounts = options(tree);
    expect(batchMatchingMounts(tree, mounts, mounts[0]!)).toHaveLength(n + 1);
    expect(batchRingChoice(tree, mounts, 'm0').ring?.map(m => m.id)).toEqual(wanted);
  }
});

it('S3a-4 stays quick with many tubes and never tries combinations', () => {
  const tree = ring(Array.from({ length: 60 }, (_, i) => (i % 6) * 60));
  const tubes = tree.components[0]!.children![0]!.children!;
  tubes.forEach((tube, i) => { tube.radialPosition = 0.05 + (i % 6 % 3 - 1) * 0.0003; });
  const layouts = vi.spyOn(Math, 'atan2');
  // m1 sees ten tubes in each place of its ring: 100,000 rings if they were tried one by one.
  expect(batchRingChoice(tree, options(tree), 'm1').several).toBe('tube');
  // One look at the drawing gives every position.
  expect(layouts.mock.calls.length).toBeLessThan(500);
  layouts.mockRestore();
});

it.each([false, true])('S3a-4 offers the peer ring with an unrelated matching mount and centre=%s', withCentre => {
  const tree = ring([0, 60, 120, 180, 240, 300]);
  const mounts = options(tree);
  const stage = tree.components[0]!;
  const tubes = stage.children![0]!.children!;
  if (withCentre) tubes.push({ ...tubes[0]!, id: 'centre', name: 'Centre', radialPosition: 0 });
  stage.children!.push({ type: 'bodytube', id: 'other', children: [{ ...tubes[0]!, id: 'stray' }] });
  const all = [...options(tree), option('stray')];
  expect.soft(batchMatchingMounts(tree, all, all[0]!)).toEqual(all);
  expect.soft(batchRingChoice(tree, all, all[0]!.id).ring).toEqual(mounts);
  if (withCentre) {
    const centre = all.find(m => m.id === 'centre')!;
    expect.soft(batchRingChoice(tree, all, centre.id).ring).toBeNull();
    expect(batchMountDisclosure(tree, all, centre, {}, {}, {}, {}).mixedUnavailable).toContain('Choose MMT 1 in the mount picker');
  }
});

it('S3a-4 offers the selected ring among two peer rings and reports a shared tube as ambiguous', () => {
  const tree = ring();
  const tubes = tree.components[0]!.children![0]!.children!;
  const selectedRing = options(tree);
  const second = tubes.map((tube, i) => ({ ...tube, id: `outer${i}`, radialPosition: 0.08 }));
  tubes.push(...second);
  expect(batchRingChoice(tree, options(tree), 'm0').ring).toEqual(selectedRing);
  // Put a second tube in the same angular slot and radius so two rings include m0.
  tubes[4] = { ...tubes[1]!, id: 'alternate' };
  const mounts = options(tree);
  expect(batchRingChoice(tree, mounts, 'm0')).toEqual({ ring: null, suggested: null, several: 'tube' });
  expect(batchMountDisclosure(tree, mounts, mounts[0]!, {}, {}, {}, {}).mixedUnavailable)
    .toContain('This tube fits more than one ring of four or six tubes');
});

it.each([[0.00049, true], [0.00051, false]] as const)('125 enforces the half-millimetre radius and bore limits (%s m)', (difference, eligible) => {
  const tree = ring(); const mounts = options(tree);
  const tube = tree.components[0]!.children![0]!.children![1]!;
  tube['radialPosition'] = 0.06 + difference;
  expect(batchRingSplits(tree, mounts).halves !== null).toBe(eligible);
  tube['radialPosition'] = 0.06;
  tube['outerRadius'] = 0.0385 + difference / 2;
  expect(batchRingSplits(tree, mounts).halves !== null).toBe(eligible);
});

it.each([[0.99, true], [1.01, false]] as const)('125 enforces the one-degree spacing limit (%s degrees)', (difference, eligible) => {
  const tree = ring([0, 90 + difference, 180, 270]);
  expect(batchRingSplits(tree, options(tree)).halves !== null).toBe(eligible);
});

it('S3a-4 gives a centre tube advice that works, and leaves the advice for a cluster alone', () => {
  const tree = ring();
  const tubes = tree.components[0]!.children![0]!.children!;
  const outer = tubes.map((tube, i) => ({ ...tube, id: `outer${i}`, radialPosition: 0.09 }));
  const centre = { ...tubes[0]!, id: 'centre', name: 'Centre', radialPosition: 0 };
  const said = (id: string, targets?: string[]) => {
    const mounts = options(tree);
    return batchMountDisclosure(tree, mounts, mounts.find(m => m.id === id)!, {}, {}, {}, {}, targets).mixedUnavailable;
  };
  tubes.push(centre);
  expect(said('centre')).toContain('Choose MMT 1 in the mount picker, then tick Use only 4 ring mounts');
  tubes.push(...outer);
  expect(said('centre')).toBe('More than one ring of tubes fits. For mixed batches, choose a tube of the ring you want in the mount picker.');
  expect(batchRingChoice(tree, options(tree), 'outer2').ring?.map(m => m.id)).toEqual(outer.map(m => m.id));
  // A tube on the axis of another body tube gets the same advice as one inside the ring.
  const apart = ring();
  apart.components[0]!.children!.push({ type: 'bodytube', id: 'other', children: [centre] });
  const mounts = [...options(apart), option('centre')];
  expect(batchRingChoice(apart, mounts, 'centre').suggested).toHaveLength(4);
});
