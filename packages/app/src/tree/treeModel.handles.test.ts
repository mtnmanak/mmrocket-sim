import { afterEach, expect, it, vi } from 'vitest';
import { OrkRocket } from '@online-openrocket/engine';
import { bodyDragReference, defaultTree, engineTree, resetBodyDragCache } from './treeModel.js';

afterEach(() => { vi.restoreAllMocks(); resetBodyDragCache(); });

it.each([false, true])('S4a-2 releases the body-drag probe after a failed sweep=%s', failedSweep => {
  resetBodyDragCache();
  const tree = defaultTree();
  const live = OrkRocket.buildTree(engineTree(tree));
  const liveInfo = live.staticInfo();
  const builds = vi.spyOn(OrkRocket, 'buildTree');
  if (failedSweep) vi.spyOn(OrkRocket.prototype, 'dragSweep').mockImplementationOnce(() => {
    throw new Error('Cannot probe drag');
  });
  try {
    expect(bodyDragReference(tree).measured).toBe(!failedSweep);
    expect(builds).toHaveBeenCalledTimes(1);
    expect(() => builds.mock.results[0]!.value.staticInfo()).toThrow(/stale engine handle/);
    expect(live.staticInfo()).toEqual(liveInfo);
    // A failed probe must clear the recursion guard and allow a fresh measurement.
    if (failedSweep) expect(bodyDragReference(tree).measured).toBe(true);
    for (const build of builds.mock.results) {
      expect(() => build.value.staticInfo()).toThrow(/stale engine handle/);
    }
  } finally {
    live.release();
  }
});
