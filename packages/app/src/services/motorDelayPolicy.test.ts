
import { describe, expect, it } from 'vitest';
import { fixedDelayChoices, flownMotorLabel, legacyMotorLabel, motorLabel, type MotorDbEntry } from './motorDb.js';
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
  it('uses the reviewed AeroTech fixed delays for the negative flag and gives the positive flag precedence', () => {
    const f25 = row('F25W', 'AeroTech', { delayAdjustable: false });
    expect(delayPolicy({ ...f25, delayAdjustable: true }).kind).toBe('adjustable');
    expect(delayPolicy(f25)).toMatchObject({ kind: 'fixed', soldDelays: [4, 6, 9] });
    expect([4, 6, 9].map(delay => flownMotorLabel(f25, delay, []))).toEqual(['F25-4W', 'F25-6W', 'F25-9W']);
    expect(flownMotorLabel(f25, 7, [])).toBe('F25W');
    expect(motorLabel(f25, 7, {}, [])).toBe('F25W (Custom simulation, 7 s)');
    expect(motorLabel(f25, Infinity, {}, [])).toBe('F25W (Custom simulation, plugged)');
    expect(motorLabel(f25, 6, { autoDelay: true }, [])).toBe('F25W (auto delay)');
    const lms = row('G77R/L');
    const rms = row('G77R', 'AeroTech', { type: 'reload', delayAdjustable: false });
    expect(flownMotorLabel(lms, 7, [lms, rms])).toBe('G77-7R');
    expect(flownMotorLabel(row('G77R/L'), 6, [])).toBe('G77R');
    expect(delayPolicy(row('I65W', 'AeroTech', { delayAdjustable: false, delays: 'P' }))).toMatchObject({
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
    [row('1526K160-6', 'Cesaroni', { type: 'reload', delayAdjustable: true }), 6, 'K160'],
    [row('1/2A3', 'Estes', { delays: '2,4' }), 2, '1/2A3-2T'],
    [row('A10', 'Estes', { delays: '0,3,P' }), Infinity, 'A10-PT'],
    [row('B4-4', 'Quest', { delays: '4' }), 4, 'B4-4'],
    [row('C12', 'Quest', { delays: '4,6' }), 4, 'C12-4FJ'],
    [row('C18W', 'Quest', { delays: '4,6' }), 4, 'C18-4W'],
    [row('F52C'), 12, 'F52-12C'],
    [row('E15W'), Infinity, 'E15-PW'],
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
    expect(delayPolicy(motor).kind).toBe('unknown');
    expect(flownMotorLabel(motor, 6, [])).toBeUndefined();
    expect(delayPolicy(row('F99W/L', 'AeroTech', { type: undefined, delayAdjustable: false })).kind).toBe('unknown');
  });

  it('keeps unknown, EX and hybrids on the existing display path when the flag is absent', () => {
    const invalid = row('Z9', 'Fixture maker', { type: 'reload', delays: '9,4,7,4,smoke,P' });
    expect(delayPolicy(invalid)).toEqual({ kind: 'unknown', soldDelays: [4, 7, 9], plugged: true });
    expect([invalid, row('F25W', 'EX'), row('J99', 'Fixture maker', { type: 'hybrid' })]
      .map(m => flownMotorLabel(m, 6, []))).toEqual([undefined, undefined, undefined]);
    expect(motorLabel(row('F25W', 'EX'), 6, {}, [])).toBe('F25W-6');
  });

  it('takes the F52C delay list from the TRA document body', () => {
    const f52 = row('F52C', 'AeroTech', { delays: '5,8,11' });
    expect(fixedDelayChoices(f52, []).map(choice => choice.delay)).toEqual([5, 8, 12]);
    expect(motorLabel(f52, 11, {}, [])).toBe('F52C (Custom simulation, 11 s)');
  });

  it('uses the verified plugged spelling for the 218 mm I65W row', () => {
    const modern = row('HP-I65W', 'AeroTech', { length: 218, diameter: 54, delays: 'P', delayAdjustable: false });
    const legacy = row('I65W', 'AeroTech', { length: 235, diameter: 54, delays: 'P', delayAdjustable: false });
    expect(motorLabel(modern, Infinity, {}, [modern, legacy])).toBe('I65W-PS');
    expect(motorLabel(legacy, Infinity, {}, [modern, legacy])).toBe('I65W-P');
    expect(flownMotorLabel(modern, 7, [modern])).toBe('I65W');
    expect(motorLabel(modern, 7, {}, [modern])).toBe('I65W (Custom simulation, 7 s)');
    expect(fixedDelayChoices(modern, [modern])).toEqual([{ delay: Infinity, label: 'I65W-PS' }]);
  });

  it('treats a false RMS flag as adjustable with the longest listed delay', () => {
    const rms = row('F24W-7A', 'AeroTech', { type: 'reload', delayAdjustable: false, delays: '4,10,7,P' });
    expect(delayPolicy(rms).kind).toBe('adjustable');
    expect(delayConstraint(rms)).toEqual({ kind: 'adjustable', shippedDelay: 10 });
    expect(flownMotorLabel(rms, 8, [rms])).toBe('F24W');
    expect(recommendedMotorDelay(3, delayConstraint(rms))).toBe(3);
  });

  it('keeps unknown and spelling-unverified loaded labels exactly as before', () => {
    const rows = [
      row('D5-P', 'Quest', { delayAdjustable: false, delays: 'P' }),
      row('D5', 'Quest', { delayAdjustable: false, delays: '4,6' }),
      row('SCR-C6', 'SCR', { delayAdjustable: false, delays: '3,5' }),
      row('E35T', 'AeroTech', { delayAdjustable: false }),
      row('HP-I140W', 'Loki', { type: 'reload', delayAdjustable: false }),
      row('G100-PVC', 'Contrail', { type: 'hybrid', delayAdjustable: false }),
      row('F25W', 'EX', { delayAdjustable: true }),
    ];
    expect(rows.map(m => delayPolicy(m).kind)).toEqual(['unknown', 'fixed', 'fixed', 'unknown', 'unknown', 'unknown', 'unknown']);
    expect(delayPolicy(row('G100-PVC', 'Contrail', { type: 'hybrid', delayAdjustable: true })).kind).toBe('adjustable');
    for (const motor of rows) {
      for (const delay of [NaN, 0, 5, 6.5, Infinity]) {
        for (const autoDelay of [false, true]) {
          expect(motorLabel(motor, delay, { autoDelay }, rows)).toBe(legacyMotorLabel(motor, delay, { autoDelay }, rows));
        }
      }
    }
    expect(fixedDelayChoices(rows[2]!, rows)).toEqual([
      { delay: 3, label: 'SCR-C6-3' }, { delay: 5, label: 'SCR-C6-5' },
    ]);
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
