import { describe, expect, it } from 'vitest';
import type { FlightResult } from '@online-openrocket/engine';
import { matchingRecoveryEvents } from './recoveryFlight.js';
import { completedRecoveryEvents } from './recoveryMass.js';
import type { DesignMatchKey, SimRun } from './simReport.js';
import { testMotor, testResolution } from './autoDelay.testSupport.js';
import { delayMountsOf } from './autoDelaySolver.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
const key: DesignMatchKey = { designKey: 'design', motorSetKey: 'motors', motorDataKey: 'curves',
  delayMounts: delayMountsOf([['m', testMotor()]]),
  conditionsKey: 'conditions', aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false };
const run = (over: Partial<SimRun> = {}): SimRun => ({ ...key, id: 'r', when: 1, aeroModel: 'classic', rogersKbf: false,
  delayResolution: testResolution([['m', testMotor()]], [5]),
  recoveryEvents: [{ type: 'STAGE_SEPARATION', time: 3, sourceId: 'booster' }], ...over } as SimRun);
describe('K1 matching recovery evidence', () => {
  it('ignores unorderable timestamps when choosing the latest matching flight', () => {
    const malformed = { ...run({ recoveryEvents: [] }), when: { toString: 0, valueOf: 0 } } as unknown as SimRun;
    const dated = run({ when: 2 });
    expect(matchingRecoveryEvents([malformed, dated], key, () => undefined)).toEqual(dated.recoveryEvents);
  });

  it.each([['0.178', false], ['0.179', false], ['0.180', true]] as const)('uses dated v6 recovery evidence from app %s', (appVersion, accepted) => {
    const current = { ...key, effectiveKbf: true, physicsRevisions: ['transonic-ogive-aero-v6a'] };
    const stored = run({ rogersKbf: true, physicsRevision: 'recovery-radial-mass-v6',
      exportContext: { appVersion, launch: DEFAULT_CONDITIONS, weather: null } });
    expect(matchingRecoveryEvents([stored], current, () => undefined)).toEqual(accepted ? stored.recoveryEvents : undefined);
  });
  it('refuses pre-transonic-change events even when atmosphere changes are exempt', () => {
    const current = { ...key, effectiveKbf: true, physicsRevisions: ['transonic-ogive-aero-v6a'] };
    const stored = run({ rogersKbf: true, physicsRevision: 'pods-only-base-drag-v5' });
    expect(matchingRecoveryEvents([stored], current, () => undefined)).toBeUndefined();
    const ambiguous = { ...stored, physicsRevision: 'recovery-radial-mass-v6' };
    expect(matchingRecoveryEvents([ambiguous], current, () => undefined)).toBeUndefined();
    const flown = { ...stored, physicsRevision: 'geopotential-isa-v7' };
    expect(matchingRecoveryEvents([flown], current, () => undefined)).toEqual(flown.recoveryEvents);
  });
  it.each([undefined, 'recovery-radial-mass-v6'])('retains atmosphere-only recovery evidence stamped %s', physicsRevision => {
    const current = { ...key, effectiveKbf: true, physicsRevisions: [] };
    const stored = run({ rogersKbf: true, physicsRevision,
      recoveryEvents: [{ type: 'STAGE_SEPARATION', time: 3, sourceId: 'booster' },
        { type: 'BURNOUT', time: 2, motorMountId: 'm' }] });
    expect(matchingRecoveryEvents([stored], current, () => undefined)).toEqual(stored.recoveryEvents);
    expect(matchingRecoveryEvents([stored], { ...current, physicsRevisions: ['recovery-radial-mass-v6'] },
      () => undefined)).toEqual(physicsRevision ? stored.recoveryEvents : undefined);
    expect(matchingRecoveryEvents([stored], { ...current, effectiveKbf: false }, () => undefined)).toBeUndefined();
    expect(matchingRecoveryEvents([stored], { ...current, conditionsKey: 'changed' }, () => undefined)).toBeUndefined();
  });
  it('S13a-9-4 keeps recorded separation and burnout from a two-mount v0.217 flight', () => {
    const installed: [string, ReturnType<typeof testMotor>][] = [['m', testMotor()], ['booster-mount', testMotor()]];
    const current = { ...key, delayMounts: delayMountsOf(installed), physicsRevisions: ['motor-recovery-order-v7a'] };
    const stored = run({ physicsRevision: 'geopotential-isa-v7',
      exportContext: { appVersion: '0.217', launch: DEFAULT_CONDITIONS, weather: null },
      delayResolution: testResolution(installed, [5, 5]),
      recoveryEvents: [{ type: 'BURNOUT', time: 2, motorMountId: 'booster-mount' },
        { type: 'STAGE_SEPARATION', time: 2, sourceId: 'booster' }, { type: 'BURNOUT', time: 4, motorMountId: 'm' }],
    });
    expect(matchingRecoveryEvents([stored], current, () => undefined)).toEqual(stored.recoveryEvents);
  });
  it('uses the newest matching configuration and refuses stale evidence', () => {
    const current = run();
    const stale = run({ id: 'stale', when: 3, designKey: 'other-config' });
    expect(matchingRecoveryEvents([stale, current], key, () => undefined)).toEqual(current.recoveryEvents);
    for (const over of [{ designKey: 'edited' }, { motorSetKey: 'other' }, { conditionsKey: 'wind' },
      { motorDataKey: 'curve' }, { aeroModel: 'supersonic' as const }, { importedSummary: true }]) {
      expect(matchingRecoveryEvents([run(over)], key, () => undefined)).toBeUndefined();
    }
    expect(matchingRecoveryEvents([current, run({ when: 2, recoveryEvents: [] })], key, () => undefined)).toEqual([]);
    expect(matchingRecoveryEvents([current, run({ when: 2, recoveryEvents: undefined })], key, () => undefined)).toBeUndefined();
  });
  it('requires all branches to finish and stable event identities', () => {
    const events = [{ type: 'BURNOUT', time: 2, motorMountId: 'm' }, { type: 'GROUND_HIT', time: 10 }];
    const flight = { events, branches: [{ name: 'booster', events: [
      { type: 'STAGE_SEPARATION', time: 3, sourceId: 's' }, { type: 'GROUND_HIT', time: 12 }],
    }] } as FlightResult;
    expect(completedRecoveryEvents(flight)).toHaveLength(2);
    expect(matchingRecoveryEvents([run()], key, () => flight)).toEqual(completedRecoveryEvents(flight));
    flight.branches![0]!.events.pop();
    expect(completedRecoveryEvents(flight)).toBeUndefined();
    expect(matchingRecoveryEvents([run()], key, () => flight)).toBeUndefined();
    expect(completedRecoveryEvents({ events: [...events, { type: 'SIM_ABORT', time: 5 }] } as FlightResult)).toBeUndefined();
    expect(completedRecoveryEvents({ events: [{ type: 'BURNOUT', time: 2 }, events[1]!] } as FlightResult)).toBeUndefined();
    // R2: still refused when the unidentified burnout came after the landing.
    expect(completedRecoveryEvents({ events: [events[1]!, { type: 'BURNOUT', time: 20 }] } as FlightResult)).toBeUndefined();
    expect(matchingRecoveryEvents([run({ recoveryEvents: [null] as never })], key, () => undefined)).toBeUndefined();
  });
});
