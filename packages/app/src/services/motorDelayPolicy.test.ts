
import { describe, expect, it } from 'vitest';
import { fixedDelayChoices, flownMotorLabel, motorLabel, type MotorDbEntry } from './motorDb.js';
import { adjustableDelayRange, delayConstraint, delayPolicy, recommendedMotorDelay } from './motorDelayPolicy.js';
import { loadoutMotorNames } from './motorLabels.js';

function row(designation: string, manufacturerAbbrev = 'AeroTech', options: Partial<MotorDbEntry> = {}): MotorDbEntry {
  return {
    motorId: designation, designation, manufacturerAbbrev, commonName: designation, impulseClass: 'F',
    length: 100, diameter: 29, avgThrustN: 25, totImpulseNs: 50, burnTimeS: 2, totalWeightG: 80, propWeightG: 35,
    availability: 'regular', type: 'SU', delays: '4,6,7,9', ...options,
  };
}

describe('motor delay policy and purchased names', () => {
  it('uses the reviewed AeroTech fixed delays ahead of the upstream flag and list', () => {
    const f25 = row('F25W', 'AeroTech', { delayAdjustable: true });
    expect(delayPolicy(f25)).toMatchObject({ kind: 'fixed', soldDelays: [4, 6, 9] });
    expect([4, 6, 9].map(delay => flownMotorLabel(f25, delay, []))).toEqual(['F25-4W', 'F25-6W', 'F25-9W']);
    expect(flownMotorLabel(f25, 7, [])).toBe('F25W');
    expect(motorLabel(f25, 7, {}, [])).toBe('F25W (Custom simulation, 7 s)');
    expect(motorLabel(f25, Infinity, {}, [])).toBe('F25W (Custom simulation, plugged)');
    expect(motorLabel(f25, 6, { autoDelay: true }, [])).toBe('F25W (auto delay)');
    expect(flownMotorLabel(row('G77R/L'), 7, [])).toBe('G77-7R');
    expect(flownMotorLabel(row('G77R/L'), 6, [])).toBe('G77R');
    expect(delayPolicy(row('I65W', 'AeroTech', { delayAdjustable: true, delays: 'P' }))).toMatchObject({
      kind: 'fixed', soldDelays: [], plugged: true,
    });
  });

  it.each([
    [row('HP-H182R', 'AeroTech', { delayAdjustable: true }), 14, 'H182R'],
    [row('G80T', 'AeroTech', { delayAdjustable: true }), 7, 'G80T'],
    [row('J550ST-14', 'AeroTech', { type: 'reload', delayAdjustable: true, delays: '14' }), 10, 'J550ST'],
    [row('F24W', 'AeroTech', { type: 'reload', delayAdjustable: true, delays: '4,7' }), 7, 'F24W'],
    [row('G72DM-14A', 'AeroTech', { delayAdjustable: true }), 8, 'G72DM'],
    [row('F115SN-12A', 'AeroTech', { delayAdjustable: true }), 10, 'F115SN'],
    [row('1008J420-15A', 'Cesaroni', { delayAdjustable: true }), 9, 'J420'],
    [row('C6', 'Estes', { delayAdjustable: false, delays: '0,3,5,7' }), 5, 'C6-5'],
    [row('E21-4W', 'AeroTech', { type: 'reload', delayAdjustable: false }), 6, 'E21-6W'],
    [row('C6-5', 'Quest', { delayAdjustable: false, delays: '5' }), 5, 'C6-5'],
    [row('C6-2.5', 'Quest', { delayAdjustable: false, delays: '2.5' }), 2.5, 'C6-2.5'],
    [row('K1050W-SU', 'AeroTech', { delays: 'P' }), Infinity, 'K1050W-P'],
    [row('K250W', 'AeroTech', { delayAdjustable: false, delays: 'P' }), Infinity, 'K250W-P'],
  ] as const)('uses each maker’s purchased spelling for row %j at %s', (motor, delay, label) => {
    expect(flownMotorLabel(motor, delay, [motor])).toBe(label);
  });

  it('keeps same-maker DMS and RMS names distinguishable after tidying', () => {
    const dms = row('HP-H550ST', 'AeroTech', { delayAdjustable: true });
    const rms = row('H550ST', 'AeroTech', { delayAdjustable: true, type: 'reload' });
    const catalogue = [dms, rms];
    expect(loadoutMotorNames(catalogue.map(m => ({ ...m, flownDelay: 8 })), catalogue)).toEqual(['HP-H550ST', 'H550ST']);
  });

  it('does not identify an unreviewed AeroTech single-use delay as a purchase variant', () => {
    const motor = row('F26T', 'AeroTech', { delayAdjustable: false });
    expect(delayPolicy(motor)).toMatchObject({ kind: 'fixed', soldDelays: [] });
    expect(flownMotorLabel(motor, 6, [])).toBe('F26T');
    expect(delayPolicy(row('F99W/L', 'AeroTech', { type: undefined, delayAdjustable: false })).soldDelays).toEqual([]);
  });

  it('keeps unknown, EX and hybrids on the existing display path when the flag is absent', () => {
    const invalid = row('Z9', 'Fixture maker', { delays: '9,4,7,4,smoke,P' });
    expect(delayPolicy(invalid)).toEqual({ kind: 'unknown', soldDelays: [4, 7, 9], plugged: true });
    expect([invalid, row('F25W', 'EX'), row('J99', 'Fixture maker', { type: 'hybrid' })]
      .map(m => flownMotorLabel(m, 6, []))).toEqual([undefined, undefined, undefined]);
    expect(motorLabel(row('F25W', 'EX'), 6, {}, [])).toBe('F25W-6');
  });
});

it('offers the checked fixed settings and chooses against the raw target with ties going longer', () => {
  const f25 = row('F25W', 'AeroTech', { delayAdjustable: false });
  expect(fixedDelayChoices(f25, [])).toEqual([
    { delay: 4, label: 'F25-4W' }, { delay: 6, label: 'F25-6W' }, { delay: 9, label: 'F25-9W' },
  ]);
  const constraint = delayConstraint(f25);
  expect([4.99, 5, 5.2, 7.49, 7.5].map(target => recommendedMotorDelay(target, constraint))).toEqual([4, 6, 6, 6, 9]);
});

it('applies only the limits established for an adjustable motor', () => {
  const dms = delayConstraint(row('HP-H182R', 'AeroTech', { delayAdjustable: true, delays: '6,8,10,12,14' }));
  expect(adjustableDelayRange(dms)).toBe('Allowed delay: 6 to 14 s');
  expect([3, 9.25, 20].map(target => recommendedMotorDelay(target, dms))).toEqual([6, 9.25, 14]);
  const reload = delayConstraint(row('Unknown reload-14A', 'Fixture', { delayAdjustable: true, type: 'reload' }));
  expect(adjustableDelayRange(reload)).toBe('Shipped delay: 14 s');
  expect(recommendedMotorDelay(3, reload)).toBe(3);
  expect(recommendedMotorDelay(20, reload)).toBe(14);
  const unchecked = delayConstraint(row('F99T', 'AeroTech', { delayAdjustable: true }));
  expect(adjustableDelayRange(unchecked)).toBe('Shipped delay: 9 s');
  expect(recommendedMotorDelay(3, unchecked)).toBe(3);
  const unknown = row('F99T', 'AeroTech', { delayAdjustable: false });
  expect(fixedDelayChoices(unknown, [])).toEqual([]);
  expect(delayConstraint(unknown)).toBeUndefined();
  expect(recommendedMotorDelay(7.49, delayConstraint(unknown))).toBe(7);
});
