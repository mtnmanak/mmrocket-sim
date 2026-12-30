// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import * as simulateDesign from './simulateDesign.js';
import { flyBuiltDesign } from './simulateDesign.js';
import { prepareSharedFlight } from './sharedFlight.js';
import { build, checkBundleAtTwoSites, controls, design } from './sharedFlight.testSupport.js';
import { updateNode } from '../tree/treeModel.js';
import { nozzleLoadCaution } from './flownNozzles.js';
import { stageMotors } from './nozzleFollow.js';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it.each(['starter', 'gusts', 'Auto', 'imported data'])(
  'writes byte-identical members for two different sites with %s', kind => checkBundleAtTwoSites(kind), 15000);

it('restores the current model and motors, releases the hold and leaves the next Launch unchanged', async () => {
  const state = await design('Auto');
  const input = build(state);
  const { rocket } = input.built;
  try {
    const before = await flyBuiltDesign(input);
    const release = vi.fn();
    const handle = { input, ...controls(), hold: () => release };
    const signal = new AbortController().signal;
    for (const field of ['designKey', 'motorSetKey'] as const) {
      const stale = { ...before.run, [field]: 'stale', positionKeys: undefined };
      await expect(prepareSharedFlight(stale, () => handle, signal)).rejects.toThrow(/design, motors/);
    }
    expect(release).not.toHaveBeenCalled();
    const controller = new AbortController();
    const cancelled = vi.fn();
    let resume!: () => void;
    const paint = new Promise<void>(resolve => { resume = resolve; });
    const takeCancelledHold = vi.fn(() => cancelled);
    const waiting = prepareSharedFlight(before.run, () => ({ ...handle, afterPaint: () => paint, hold: takeCancelledHold }), controller.signal);
    controller.abort();
    resume();
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    expect(takeCancelledHold).not.toHaveBeenCalled();
    const kbf = vi.spyOn(rocket, 'setRogersModifiedBarrowman');
    const motor = vi.spyOn(rocket, 'setMotorById');
    const copy = await prepareSharedFlight({ ...before.run, rogersKbf: false }, () => handle, new AbortController().signal);
    expect(copy.run.rogersKbf).toBe(false);
    expect(kbf).toHaveBeenLastCalledWith(true);
    expect(motor.mock.lastCall?.[1]).toMatchObject({ ejectionDelay: input.derived.assigned[0]![1].spec.ejectionDelay });
    expect(release).toHaveBeenCalledOnce();
    expect(handle.flightHoldsHandle.current).toBe(false);
    const after = await flyBuiltDesign(input);
    expect(after.flight.result.summary).toEqual(before.flight.result.summary);
    expect(after.flight.result.events).toEqual(before.flight.result.events);
  } finally { rocket.release(); }
});

it('uses the recorded Classic model for CP, margin and nozzle caution with no guide exit', async () => {
  const starter = await design('starter');
  const nose = starter.tree.components[0]!.children!.find(node => node.type === 'nosecone')!;
  const state = { ...starter, tree: updateNode(starter.tree, nose.id!, { overrideMass: 1 }) };
  const classic = build(state, { aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false });
  const original = await flyBuiltDesign(classic);
  classic.built.rocket.release();
  expect(original.flight.result.events.some(event => event.type === 'LAUNCHROD')).toBe(false);
  expect(original.run.launchCP).toEqual(expect.any(Number));
  expect(original.run.launchStaticMarginCal).toEqual(expect.any(Number));
  const input = build(state);
  const loadout = stageMotors(input.tree, input.derived.assigned);
  const nozzleCautionFor = vi.fn((aero: typeof input.aero) => nozzleLoadCaution(input.tree, loadout, () => null, aero));
  try {
    expect(nozzleCautionFor(input.aero)).toBeTruthy();
    nozzleCautionFor.mockClear();
    expect(Math.abs((input.built.info.cpWorst ?? input.built.info.cp) - original.run.launchCP!)).toBeGreaterThan(0.001);
    const copy = await prepareSharedFlight(original.run, () => ({
      input, ...controls(), nozzleCautionFor: model => nozzleCautionFor({ ...model, autoSupersonic: false }),
    }), new AbortController().signal);
    expect(copy.result.events.some(event => event.type === 'LAUNCHROD')).toBe(false);
    expect(copy.run).toMatchObject({ aeroModel: 'classic', rogersKbf: false });
    expect(copy.run.launchCP).toBeCloseTo(original.run.launchCP!, 8);
    expect(copy.run.launchStaticMarginCal).toBeCloseTo(original.run.launchStaticMarginCal!, 8);
    expect(nozzleCautionFor).toHaveBeenCalledExactlyOnceWith({ aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false });
    expect(copy.run.comments).not.toMatch(/nozzle data could not be loaded/i);
  } finally { input.built.rocket.release(); }
});

it('judges the margin by the limits of the run, not by those set in Preferences now', async () => {
  const state = await design('starter');
  const plain = build(state);
  const original = await flyBuiltDesign(plain);
  expect(original.run.safetyLimits).toBeUndefined();
  const { built } = plain;
  // As App hands it over after the user has lowered the minimum static margin.
  const input = { ...plain, built: { ...built, info: { ...built.info, safetyLimits: { minStaticMargin: 0.5 }, stabilityFloorCal: 0.5 } } };
  try {
    const seen = vi.spyOn(simulateDesign, 'reportBuiltFlight');
    await prepareSharedFlight(original.run, () => ({ input, ...controls() }), new AbortController().signal);
    const { info } = seen.mock.lastCall![0].built;
    expect(info.safetyLimits).toBeUndefined();
    expect(info.stabilityFloorCal).toBe(built.info.stabilityFloorCal);
  } finally { built.rocket.release(); }
});

it('works where AbortSignal has no throwIfAborted of its own (Chrome 98, Firefox 95)', async () => {
  const state = await design('starter');
  const input = build(state);
  const { run } = await flyBuiltDesign(input);
  const controller = new AbortController();
  Object.defineProperty(controller.signal, 'throwIfAborted', { value: undefined });
  try {
    const copy = await prepareSharedFlight(run, () => ({ input, ...controls() }), controller.signal);
    expect(copy.run.sharedAtLatitudeDeg).toBe(45);
  } finally { input.built.rocket.release(); }
});
