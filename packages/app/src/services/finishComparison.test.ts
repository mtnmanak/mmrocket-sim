// @vitest-environment happy-dom
import { OrkRocket, type ComponentNode, type RocketTree } from '@online-openrocket/engine';
import { expect, it, vi } from 'vitest';
import { probeFlight, testMotor, testResolution } from './autoDelay.testSupport.js';
import { engineTree, FLIGHT_NOZZLE_COPY_EXIT, FLIGHT_NOZZLE_THROAT } from '../tree/treeModel.js';
import { importOrk } from './orkFile.js';
import type { LaunchFlight, ReflyInput } from './flightRunner.js';
import { finishComparisonText, flyFinishComparison, nextFinishTree } from './finishComparison.js';

const tree = (...children: ComponentNode[]): RocketTree => ({ components: [{ type: 'stage', children }] });

it.each([
  ['mirror', 'smoother', 'no smoother finish'],
  ['rough', 'rougher', 'no rougher finish'],
] as const)('reports the end of the finish ladder for %s', (finish, direction, text) => {
  const design = tree({ type: 'nosecone', finish });
  expect(nextFinishTree(design, direction)).toBeNull();
  const comparison = { smoother: { apogeeM: 100 }, rougher: { apogeeM: 90 }, [direction]: null };
  expect(finishComparisonText(comparison, 'm')).toContain(text);
});

it('steps custom roughness from its actual value and leaves the flown design intact', () => {
  const nose = { type: 'nosecone', finish: 'rough', surfaceRoughness: 19e-6 } as const;
  const fin = { type: 'freeformfinset', finish: 'mirror', crossSection: 'rounded' } as const;
  const design = tree(nose, { type: 'bodytube', finish: 'normal', children: [fin] });
  const smoother = nextFinishTree(design, 'smoother')?.components[0]?.children;
  const rougher = nextFinishTree(design, 'rougher')?.components[0]?.children;
  expect(smoother?.[0]).toEqual({ type: 'nosecone', finish: 'optimum' });
  expect(rougher?.[0]).toEqual({ type: 'nosecone', finish: 'smooth' });
  expect(smoother?.[1]?.children?.[0]).toEqual(fin);
  expect(rougher?.[1]?.children?.[0]).toEqual({ ...fin, finish: 'finishpolished' });
  expect(design.components[0]?.children?.[0]).toEqual(nose);
});

it('row 203 keeps the nozzle throats of the flown design', () => {
  const nozzle = { [FLIGHT_NOZZLE_THROAT]: 0.004, [FLIGHT_NOZZLE_COPY_EXIT]: 0.01 };
  const design = tree({ type: 'bodytube', finish: 'normal', children: [{ type: 'innertube', motorMount: true, ...nozzle } as ComponentNode] });
  for (const direction of ['smoother', 'rougher'] as const) {
    expect(engineTree(nextFinishTree(design, direction)!).components[0]!.children![0]!.children![0])
      .toMatchObject({ nozzleThroatDiameter: 0.004, nozzleCopyExitDiameter: 0.01 });
  }
});

it('steps an imported decimal roughness equal to the 20 µm preset to its neighbors', () => {
  const { tree: design } = importOrk('<openrocket version="1.10"><rocket><subcomponents><stage><subcomponents>'
    + '<nosecone><length>0.1</length><aftradius>0.02</aftradius><finish mmr-roughness-m="0.00002">smooth</finish></nosecone>'
    + '</subcomponents></stage></subcomponents></rocket></openrocket>');
  expect(design.components[0]?.children?.[0]?.surfaceRoughness).toBe(0.00002);
  const smoother = nextFinishTree(design, 'smoother')?.components[0]?.children?.[0];
  const rougher = nextFinishTree(design, 'rougher')?.components[0]?.children?.[0];
  expect(smoother).toMatchObject({ type: 'nosecone', finish: 'optimum' });
  expect(rougher).toMatchObject({ type: 'nosecone', finish: 'normal' });
  expect(rougher).not.toHaveProperty('surfaceRoughness');
});

it('excludes fairings from the finish ladder', () => {
  const fairing = { type: 'fairing', finish: 'normal' } as const;
  const design = tree({ type: 'bodytube', finish: 'normal', children: [fairing] });
  for (const direction of ['smoother', 'rougher'] as const) {
    expect(nextFinishTree(design, direction)?.components[0]?.children?.[0]?.children?.[0]).toEqual(fairing);
    expect(nextFinishTree(tree(fairing), direction)).toBeNull();
  }
});

const design = tree({ type: 'bodytube', finish: 'normal', length: 0.4, outerRadius: 0.025, thickness: 0.001,
  children: [{ type: 'innertube', id: 'mount', length: 0.1, outerRadius: 0.016, thickness: 0.001, motorMount: true }] });
const assigned: [string, ReturnType<typeof testMotor>][] = [['mount', testMotor(false, 5)]];
const replay: Pick<ReflyInput, 'assigned' | 'hardware' | 'refusedMountIds' | 'primaryMountId' | 'simOptions' | 'fly'> = {
  assigned, hardware: undefined, refusedMountIds: [], primaryMountId: 'mount', simOptions: {},
  fly: { kbf: false, hybrid: false, supersonic: false },
};
const flight: LaunchFlight = { result: { ...probeFlight([]), events: [{ type: 'APOGEE', time: 1 }] },
  delayResolution: testResolution(assigned, [5]), usedSupersonic: false, execMs: 0, flownDelayS: 5 };

it.each(['missing apogee', 'abort after apogee'] as const)('skips both flights after %s', async reason => {
  const events = reason === 'missing apogee' ? [] : [...flight.result.events, { type: 'SIM_ABORT' as const, time: 2 }];
  const build = vi.spyOn(OrkRocket, 'buildTree');
  try {
    await expect(flyFinishComparison(design, { ...flight, result: { ...flight.result, events } }, replay)).resolves.toBeUndefined();
    expect(build).not.toHaveBeenCalled();
  } finally {
    build.mockRestore();
  }
});

it.each(['abort', 'supersession', 'legacy abort', 'legacy completion'] as const)('Dec21:S7a-5 handles %s during the yield', async reason => {
  const controller = new AbortController();
  if (reason.startsWith('legacy')) Object.defineProperty(controller.signal, 'throwIfAborted', { value: undefined });
  let current = true;
  const yieldToUi = vi.fn(async () => {
    if (reason.endsWith('abort')) controller.abort();
    if (reason === 'supersession') current = false;
  });
  const build = vi.spyOn(OrkRocket, 'buildTree').mockImplementation(() => { throw new Error('Flight unavailable'); });
  try {
    const comparison = flyFinishComparison(design, flight, replay, { signal: controller.signal, isCurrent: () => current, yieldToUi });
    if (reason.endsWith('abort')) await expect(comparison).rejects.toMatchObject({ name: 'AbortError' });
    else if (reason === 'legacy completion') await expect(comparison).resolves.toEqual({
      smoother: { apogeeM: null }, rougher: { apogeeM: null },
    });
    else await expect(comparison).resolves.toBeUndefined();
    expect(yieldToUi).toHaveBeenCalledOnce();
    expect(build).toHaveBeenCalledTimes(reason === 'legacy completion' ? 2 : 1);
  } finally {
    build.mockRestore();
  }
});

it.each(['missing apogee', 'abort after apogee'] as const)('marks a comparison flight unavailable after %s', async reason => {
  const result = { ...flight.result, summary: { ...flight.result.summary, maxAltitude: 100 },
    events: reason === 'missing apogee' ? [] : [...flight.result.events, { type: 'SIM_ABORT' as const, time: 2 }] };
  const simulate = vi.spyOn(OrkRocket.prototype, 'simulate').mockReturnValue(result);
  try {
    await expect(flyFinishComparison(design, flight, replay)).resolves.toEqual({
      smoother: { apogeeM: null }, rougher: { apogeeM: null },
    });
    expect(simulate).toHaveBeenCalledTimes(2);
  } finally {
    simulate.mockRestore();
  }
});
