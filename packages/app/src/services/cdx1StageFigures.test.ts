import { afterEach, expect, it, vi } from 'vitest';
import { OrkRocket, type MotorSpec, type RocketTree } from '@online-openrocket/engine';
import { engineTree } from '../tree/treeModel.js';
import { cdx1StageFigures } from './cdx1StageFigures.js';

afterEach(() => { vi.restoreAllMocks(); });

it.each(['finished', 'read-error', 'motor-error'] as const)(
  'S4a-2 releases temporary stage figures when %s and preserves the caller handle', outcome => {
    const tree: RocketTree = { components: [0, 1, 2].map(i => ({
      type: 'stage', id: `stage${i}`, children: [
        { type: 'bodytube', id: `body${i}`, length: 0.3, outerRadius: 0.025,
          thickness: 0.001, motorMount: true },
      ],
    })) };
    const live = OrkRocket.buildTree(engineTree(tree));
    const full = live.staticInfo();
    const builds = vi.spyOn(OrkRocket, 'buildTree');
    if (outcome === 'read-error') vi.spyOn(OrkRocket.prototype, 'staticInfo').mockImplementationOnce(() => {
      throw new Error('Cannot measure stage');
    });
    if (outcome === 'motor-error') vi.spyOn(OrkRocket.prototype, 'setMotorById').mockImplementationOnce(() => {
      throw new Error('Cannot install motor');
    });
    const spec: MotorSpec = { designation: 'Test', diameter: 0.018, length: 0.06,
      times: [0, 0.1, 1], thrusts: [0, 10, 0], masses: [0.02, 0.019, 0.01], cgX: 0.03, ejectionDelay: Infinity };
    try {
      if (outcome === 'finished') {
        const figures = cdx1StageFigures(tree, { body0: spec }, full);
        expect(figures).toHaveLength(3);
        expect(figures[2]).toBe(full);
        expect(figures[0]!.mass).toBeGreaterThan(0);
        expect(figures[1]!.mass).toBeGreaterThan(figures[0]!.mass);
        expect(builds).toHaveBeenCalledTimes(2);
      } else {
        expect(() => cdx1StageFigures(tree, { body0: spec }, full)).toThrow(/Cannot/);
        expect(builds).toHaveBeenCalledTimes(1);
      }
      for (const build of builds.mock.results) {
        expect(() => build.value.staticInfo()).toThrow(/stale engine handle/);
      }
      expect(live.staticInfo()).toEqual(full);
    } finally {
      live.release();
    }
  });
