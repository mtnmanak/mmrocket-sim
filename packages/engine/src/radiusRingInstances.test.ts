import { expect, it } from 'vitest';
import { OrkRocket, type ComponentNode, type ComponentType } from './orkEngine.js';

function info(type: ComponentType, instanceCount?: number, overrideMass?: number) {
  const part: ComponentNode = { type, id: 'part', length: 0.005, outerRadius: 0.02, innerRadius: 0.01,
    density: 500, instanceCount, instanceSeparation: 0.1, overrideMass };
  return OrkRocket.buildTree({ components: [{ type: 'stage', children: [
    { type: 'bodytube', length: 0.5, outerRadius: 0.025, thickness: 0.001, children: [part] },
  ] }] }).componentInfo('part');
}

it.each(['centeringring', 'bulkhead'] as const)('J5-S3 whole-rocket %s mass and CG count copies once', type => {
  const build = (instanceCount: number, overrideMass?: number) => {
    const rocket = OrkRocket.buildTree({ components: [{ type: 'stage', children: [
      { type: 'bodytube', length: 0.5, outerRadius: 0.025, thickness: 0.001, density: 500, children: [
        { type, id: 'part', length: 0.005, outerRadius: 0.02, innerRadius: 0.01, density: 500,
          instanceCount, instanceSeparation: 0.1, overrideMass, position: { method: 'top', offset: 0 } },
      ] },
    ] }] });
    return { part: rocket.componentInfo('part'), whole: rocket.staticInfo() };
  };
  for (const override of [undefined, 0.06]) {
    const single = build(1, override), triple = build(3, override);
    const expectedMass = override === undefined ? single.whole.massEmpty + 2 * single.part.mass : single.whole.massEmpty;
    const expectedMoment = single.whole.massEmpty * single.whole.cgEmpty - single.part.mass * single.part.cgX
      + (override ?? 3 * single.part.mass) * (single.part.cgX + 0.1);
    expect(triple.whole.massEmpty).toBeCloseTo(expectedMass, 12); // kg, complete structure
    expect(triple.whole.cgEmpty).toBeCloseTo(expectedMoment / expectedMass, 12); // m from rocket front
  }
});

it.each(['centeringring', 'bulkhead'] as const)('J5-S3 %s flies three masses at the desktop midpoint', type => {
  const single = info(type, 1), triple = info(type, 3);
  expect(triple.mass).toBeCloseTo(single.mass * 3, 12); // kg, geometry/material arithmetic rounding only
  expect(triple.cgX).toBeCloseTo(0.005 / 2 + 0.1 * (3 - 1) / 2, 12); // m from part front
  expect(info(type, 3, 0.06).mass).toBeCloseTo(0.06, 12); // kg total override, applied once
  expect(info(type)).toEqual(single); // same geometry and every computed field at N=1
});
