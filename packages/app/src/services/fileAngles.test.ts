import { expect, it } from 'vitest';
import { degreesFromRadians, radiansFromDegrees } from './fileAngles.js';

it('N3 converts an extreme finite angle both ways without intermediate overflow', () => {
  const degrees = 1e308;
  const radians = radiansFromDegrees(degrees);
  expect(Number.isFinite(radians)).toBe(true);
  expect(degreesFromRadians(radians) / degrees).toBeCloseTo(1, 14);
});
