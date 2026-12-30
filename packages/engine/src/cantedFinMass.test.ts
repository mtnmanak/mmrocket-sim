import { expect, it } from 'vitest';
import { OrkRocket, type RocketTree } from './orkEngine.js';

function measure(root: number, degrees: number) {
  const tree: RocketTree = { name: 'Cant test', components: [{
    type: 'stage', children: [{
      type: 'bodytube', length: root + 0.1, outerRadius: 0.025, thickness: 0.001,
      children: [{
        type: 'freeformfinset', id: 'fins', points: [[0, 0], [0.02, 0.04], [root - 0.02, 0.04], [root, 0]],
        cant: degrees * Math.PI / 180, thickness: 0.003, crossSection: 'airfoil',
      }],
    }],
  }] };
  const rocket = OrkRocket.buildTree(tree);
  try {
    return { fin: rocket.componentInfo('fins'), design: rocket.staticInfo() };
  } finally {
    rocket.release();
  }
}

it.each([[0.2, 15], [0.6, 5]])('needs rebuilt kernel: %s m fin root at %s degrees has finite mass and CG', (root, degrees) => {
  const { fin, design } = measure(root, degrees);
  expect(fin.mass).toBeGreaterThan(0);
  expect(design.massEmpty).toBeGreaterThan(fin.mass);
  expect([fin.mass, fin.cgX, design.mass, design.massEmpty, design.cg, design.cgEmpty].every(Number.isFinite)).toBe(true);
  // The freeform plate and the root correction are symmetric about mid-chord.
  expect(fin.cgX).toBeCloseTo(root / 2, 9);
});

it('keeps the 200 mm airfoil fin and its 50 mm tube unchanged at 14.4 degrees', () => {
  const { fin, design } = measure(0.2, 14.4);
  // Shipped pre-fix measurements rounded to 1e-9 kg/m. Allow 1e-8 kg/m
  // for rounding and runtime differences.
  expect(fin.mass).toBeCloseTo(0.040614622, 8);
  expect(fin.cgX).toBeCloseTo(0.1, 8);
  expect(design.mass).toBeCloseTo(0.072017982, 8);
  expect(design.massEmpty).toBeCloseTo(0.072017982, 8);
  expect(design.cg).toBeCloseTo(0.178197556, 8);
  expect(design.cgEmpty).toBeCloseTo(0.178197556, 8);
});
