// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { flyBuiltDesign } from './simulateDesign.js';
import { prepareSharedFlight } from './sharedFlight.js';
import { build, checkBundleAtTwoSites, controls, design } from './sharedFlight.testSupport.js';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it.each(['starter', 'gusts', 'Auto'])(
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
      await expect(prepareSharedFlight(stale, handle, signal)).rejects.toThrow(/design, motors/);
    }
    expect(release).not.toHaveBeenCalled();
    const controller = new AbortController();
    const cancelled = vi.fn();
    let resume!: () => void;
    const paint = new Promise<void>(resolve => { resume = resolve; });
    const waiting = prepareSharedFlight(before.run, { ...handle, afterPaint: () => paint, hold: () => cancelled }, controller.signal);
    controller.abort();
    expect(cancelled).toHaveBeenCalledOnce();
    resume();
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancelled).toHaveBeenCalledOnce();
    const kbf = vi.spyOn(rocket, 'setRogersModifiedBarrowman');
    const motor = vi.spyOn(rocket, 'setMotorById');
    const copy = await prepareSharedFlight({ ...before.run, rogersKbf: false }, handle, new AbortController().signal);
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
