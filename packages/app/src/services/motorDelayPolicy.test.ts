
import { describe, expect, it } from 'vitest';
import { namedDelayChoices, flownMotorLabel, isAvailable, legacyMotorLabel, motorLabel, MOTOR_DB, type MotorDbEntry } from './motorDb.js';
import { adjustableDelayRange, delayConstraint, delayPolicy, documentedDmsModel, isCustomAdjustableDelay, isSoldDelay, legacyRktDefaultDelay, policyDelayOptions, recommendedMotorDelay } from './motorDelayPolicy.js';
import { loadoutMotorNames } from './motorLabels.js';
import { defaultDelay } from './thrustcurve.js';
import { AEROTECH_DELAY_POLICY, AEROTECH_RMS_SHIPPED_DELAYS, VERIFIED_FIXED_DELAY_SUFFIXES } from '../../scripts/aerotech-delay-policy.mjs';

it('Dec21:S10c-g7 gives every shipped AeroTech hobby-case reload a reviewed fixed delay policy', () => {
  const hobbyCases = /^RMS(?:[- ](?:18\/20|24\/40|24\/60|29\/40-120)$|[- ]R\/C(?:[- ]|$))/i;
  const highPowerStyle = /^HP-|-\d+(?:\.\d+)?A$/i;
  const rows = MOTOR_DB.filter(m => m.manufacturerAbbrev === 'AeroTech' && m.type === 'reload'
    && hobbyCases.test(m.caseInfo?.trim() ?? '') && !highPowerStyle.test(m.designation));
  expect(rows.length).toBeGreaterThan(0);
  const missing = rows.filter(m => !Object.hasOwn(AEROTECH_DELAY_POLICY, m.designation) || delayPolicy(m).kind !== 'fixed')
    .map(m => `${m.designation} (${m.caseInfo})`);
  expect(missing, 'Add the manufacturer-verified entries in packages/app/scripts/aerotech-delay-policy.mjs, then run '
    + '`node ../../node_modules/vitest/vitest.mjs run src/services/motorDelayPolicy.test.ts --project app` from packages/app.').toEqual([]);
});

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
    expect(flownMotorLabel(lms, 7, [lms, rms])).toBe('G77-7R/L');
    expect(flownMotorLabel(row('G77R/L'), 6, [])).toBe('G77R');
    expect(delayPolicy(row('I65W', 'AeroTech', { delayAdjustable: false, delays: 'P' }))).toMatchObject({
      kind: 'fixed', soldDelays: [], plugged: true,
    });
  });

  it.each([
    [row('HP-H182R', 'AeroTech', { delayAdjustable: true }), 14, 'H182R'],
    [row('G80T', 'AeroTech', { delayAdjustable: true }), 7, 'G80T'],
    [row('G72DM-14A', 'AeroTech', { delayAdjustable: true }), 8, 'G72DM'],
    [row('F115SN-12A', 'AeroTech', { delayAdjustable: true }), 10, 'F115SN'],
    [row('C6', 'Estes', { delayAdjustable: false, delays: '0,3,5,7' }), 5, 'C6-5'],
    [row('HP-G75M'), 4, 'HP-G75-4M'],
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
    expect(namedDelayChoices(f52, []).map(choice => choice.delay)).toEqual([5, 8, 12]);
    expect(motorLabel(f52, 11, {}, [])).toBe('F52C (Custom simulation, 11 s)');
  });

  it('uses the verified plugged spelling for the 218 mm I65W row', () => {
    const modern = row('HP-I65W', 'AeroTech', { length: 218, diameter: 54, delays: 'P', delayAdjustable: false });
    const legacy = row('I65W', 'AeroTech', { length: 235, diameter: 54, delays: 'P', delayAdjustable: false });
    expect(motorLabel(modern, Infinity, {}, [modern, legacy])).toBe('I65W-PS');
    expect(motorLabel(legacy, Infinity, {}, [modern, legacy])).toBe('I65W-P');
    expect(flownMotorLabel(modern, 7, [modern])).toBe('I65W');
    expect(motorLabel(modern, 7, {}, [modern])).toBe('I65W (Custom simulation, 7 s)');
    expect(namedDelayChoices(modern, [modern])).toEqual([{ delay: Infinity, label: 'I65W-PS' }]);
  });

  it('treats a false RMS flag as adjustable with the longest listed delay', () => {
    const rms = row('F24W-7A', 'AeroTech', { type: 'reload', delayAdjustable: false, delays: '4,10,7,P' });
    expect(delayPolicy(rms).kind).toBe('adjustable');
    expect(delayConstraint(rms)).toEqual({ kind: 'adjustable', shippedDelay: 10, minimumDelay: 4 });
    expect(motorLabel(rms, 8, {}, [rms])).toBe('F24W');
    expect(recommendedMotorDelay(3, delayConstraint(rms))).toBe(4);
  });

  it('keeps unknown and spelling-unverified loaded labels outside known custom settings', () => {
    const rows = [
      row('D5-P', 'Quest', { delayAdjustable: false, delays: 'P' }),
      row('D5', 'Quest', { delayAdjustable: false, delays: '4,6' }),
      row('SCR-C6', 'SCR', { delayAdjustable: false, delays: '3,5' }),
      row('E35T', 'AeroTech', { delayAdjustable: false }),
      row('HP-I140W', 'Loki', { type: 'reload', delayAdjustable: false }),
      row('G100-PVC', 'Contrail', { type: 'hybrid', delayAdjustable: false }),
      row('F25W', 'EX', { delayAdjustable: true }),
    ];
    expect(rows.map(m => delayPolicy(m).kind)).toEqual(['fixed', 'fixed', 'fixed', 'unknown', 'unknown', 'unknown', 'unknown']);
    expect(delayPolicy(row('G100-PVC', 'Contrail', { type: 'hybrid', delayAdjustable: true })).kind).toBe('adjustable');
    for (const motor of rows) {
      for (const delay of [NaN, 0, 5, 6.5, Infinity]) {
        for (const autoDelay of [false, true]) {
          const policy = delayPolicy(motor);
          const label = motorLabel(motor, delay, { autoDelay }, rows);
          if (autoDelay && policy.plugged && policy.soldDelays.length === 0 && policy.kind === 'fixed') {
            expect(label).toBe('D5-P');
          } else if (!autoDelay && policy.kind === 'fixed' && !Number.isNaN(delay) && !isSoldDelay(policy, delay)) {
            expect(label).toContain(`(Custom simulation, ${delay === Infinity ? 'plugged' : `${delay} s`})`);
          } else expect(label).toBe(legacyMotorLabel(motor, delay, { autoDelay }, rows));
        }
      }
    }
    expect(namedDelayChoices(rows[2]!, rows)).toEqual([
      { delay: 3, label: 'SCR-C6-3' }, { delay: 5, label: 'SCR-C6-5' },
    ]);
  });
});

it('offers the checked fixed settings and chooses against the raw target with ties going longer', () => {
  const f25 = row('F25W', 'AeroTech', { delayAdjustable: false });
  expect(namedDelayChoices(f25, [])).toEqual([
    { delay: 4, label: 'F25-4W' }, { delay: 6, label: 'F25-6W' }, { delay: 9, label: 'F25-9W' },
  ]);
  const constraint = delayConstraint(f25);
  expect([4.99, 5, 5.2, 7.49, 7.5].map(target => recommendedMotorDelay(target, constraint))).toEqual([4, 6, 6, 6, 9]);
});

it('applies only the limits established for an adjustable motor', () => {
  const dms = delayConstraint(row('HP-H182R', 'AeroTech', { delayAdjustable: true, delays: '6,8,10,12,14' }));
  expect(adjustableDelayRange(dms)).toBe('Allowed delay: 6 to 14 s');
  expect([3, 9.25, 20].map(target => recommendedMotorDelay(target, dms))).toEqual([6, 9, 14]);
  const reload = delayConstraint(row('Unknown reload-14A', 'Fixture', { delayAdjustable: true, type: 'reload' }));
  expect(adjustableDelayRange(reload)).toBe('Shipped delay: 14 s');
  expect(recommendedMotorDelay(3, reload)).toBe(3);
  expect(recommendedMotorDelay(20, reload)).toBe(14);
  const unchecked = delayConstraint(row('F99T', 'AeroTech', { delayAdjustable: true }));
  expect(adjustableDelayRange(unchecked)).toBe('Shipped delay: 9 s');
  expect(recommendedMotorDelay(3, unchecked)).toBe(3);
  const unknown = row('F99T', 'AeroTech', { delayAdjustable: false });
  expect(namedDelayChoices(unknown, [])).toEqual([]);
  expect(delayConstraint(unknown)).toBeUndefined();
  expect(recommendedMotorDelay(7.49, delayConstraint(unknown))).toBe(7);
});

it.each([
  ['H100W_DMS', 38, '6,8,10', 'H100W', 10],
  ['H169WS-13', 29, '5,7,9,11,13', 'H169WS', 13],
  ['J1265T', 54, '6,8,10,12,14', 'J1265ST', 14],
  ['K455NW-17', 54, '7,9,11,13,15,17', 'K455NW', 17],
  ['H218T', 38, '6,8,10,12,14', 'H219T', 14],
  ['H219T', 38, '6,8,10,12,14', 'H219T', 14],
  ['F115SN-12A', 29, '4,6,8,10,12', 'F115SN', 12],
  ['I175WS', 38, '5,7,9,11,13', 'I175WS', 13],
] as const)('resolves the documented DMS alias %s', (designation, diameter, delays, model, shippedDelay) => {
  const motor = row(designation, 'AeroTech', { diameter, delays, delayAdjustable: true });
  expect(delayConstraint(motor)).toEqual({ kind: 'adjustable', shippedDelay, minimumDelay: 6 });
  expect(flownMotorLabel(motor, 6, [motor])).toBe(model);
});

it.each(['F115SN-12A', 'H169WS-13', 'I175WS'])('Dec21:S1e-b3 only offers allowed ordinary delays for %s', designation => {
  const motor = row(designation, 'AeroTech', { delayAdjustable: true, delays: '5,7,13' });
  const constraint = delayConstraint(motor);
  expect(isCustomAdjustableDelay(constraint, 5)).toBe(true);
  expect(policyDelayOptions(motor)).not.toContain(5);
  expect(policyDelayOptions(motor)).toContain(7);
});

it('checks the fixed policy for catalogue rows that match the verified table', () => {
  const rows = MOTOR_DB.filter(m => m.manufacturerAbbrev === 'AeroTech' && Object.hasOwn(AEROTECH_DELAY_POLICY, m.designation));
  expect(rows.length).toBeGreaterThanOrEqual(20);
  for (const motor of rows) {
    const checked = AEROTECH_DELAY_POLICY[motor.designation]!;
    if (motor.delayAdjustable === true && motor.type !== 'reload' && checked.soldDelays.length) {
      expect(delayPolicy(motor).kind, motor.designation).toBe('adjustable');
      continue;
    }
    const { kind, soldDelays, plugged, pluggedName, source } = checked;
    expect(delayPolicy(motor), motor.designation).toMatchObject({ kind, soldDelays, plugged, source, ...(pluggedName ? { pluggedName } : {}) });
    expect(defaultDelay(motor), motor.designation).toBe(checked.soldDelays.at(-1) ?? Infinity);
  }
});

it.each([
  ['D13W', 'reload', [4, 7, 10], false],
  ['F62FJ', 'reload', [10], false],
  ['G71R', 'reload', [4, 7, 10], false],
  ['F30FJ', 'SU', [4, 6, 8], false],
  ['F44W', 'SU', [4, 8], false],
  ['F67W', 'SU', [4, 6, 9], false],
  ['G74W', 'SU', [4, 6, 9], false],
  ['E6', 'SU', [4, 6, 8], true],
  ['G101T', 'reload', [5, 8, 12], false],
  ['J350W-OLD', 'reload', [6, 10, 14], false],
  ['N3120X-PS', 'SU', [], true],
  ['J550ST-14', 'reload', [14], true],
] as const)('checks %s against an independent maker setting list', (designation, type, soldDelays, plugged) => {
  const motor = row(designation, 'AeroTech', { type, delays: '5,11,15', delayAdjustable: false });
  expect(delayPolicy(motor)).toMatchObject({ kind: 'fixed', soldDelays, plugged });
  expect(policyDelayOptions(motor)).toEqual([...soldDelays, ...(plugged ? [Infinity] : [])]);
  expect(defaultDelay(motor)).toBe(soldDelays.at(-1) ?? Infinity);
  expect(legacyRktDefaultDelay(motor)).toBe(15);
});

it.each([
  ['D13W', 7, 'D13-7W'], ['F52T', 8, 'F52-8T'], ['G33', 5, 'G33-5J'], ['G33', 7, 'G33-7J'],
  ['J550ST-14', 14, 'J550ST-14'], ['G77R/L', 7, 'G77-7R/L'],
  ['E6', 6, 'E6-6'], ['G101T', 8, 'G101T-8'], ['J350W-OLD', 10, 'J350W-OLD-10'],
] as const)('uses the maker spelling for %s at %i s', (designation, delay, name) => {
  const motor = row(designation);
  expect(motorLabel(motor, delay, {}, [motor])).toBe(name);
  expect(motor.designation).toBe(designation);
});

it('uses the N3120X-PS Tripoli plugged-only record', () => {
  const n3120 = row('N3120X-PS', 'AeroTech', { delays: 'P' });
  expect(delayPolicy(n3120)).toMatchObject({ kind: 'fixed', soldDelays: [], plugged: true,
    pluggedName: 'N3120X-PS', source: 'Cert Docs/TRA/75mm High Power Single Use/N3120W-PS DMS.pdf' });
});

it('uses the AeroTech product listing for the factory-plugged K270W-PS', () => {
  const k270 = row('K270W', 'AeroTech', { type: 'reload', delays: 'P', caseInfo: 'RMS-54/2560' });
  expect(delayPolicy(k270)).toEqual({ kind: 'fixed', soldDelays: [], plugged: true, pluggedName: 'K270W-PS',
    source: 'https://aerotech-rocketry.com/products/product_b6137b6f-6064-eda8-1d83-7b79461ccd0a' });
  expect(policyDelayOptions(k270)).toEqual([Infinity]);
  expect(motorLabel(k270, Infinity, {}, [k270])).toBe('K270W-PS');
  expect(AEROTECH_RMS_SHIPPED_DELAYS.has(k270.designation)).toBe(false);
});

it('keeps the plugged AeroTech G11 purchase name after a catalogue rename', () => {
  const motor = MOTOR_DB.find(m => m.manufacturerAbbrev === 'AeroTech' && m.commonName === 'G11');
  expect(motor).toBeDefined();
  expect(delayPolicy(motor!)).toMatchObject({ kind: 'fixed', soldDelays: [], plugged: true });
  expect(flownMotorLabel(motor!, Infinity, MOTOR_DB)).toBe('G11-P');
});

it.each(['A3', 'B4', 'D16'])('uses the Q-Jet %s purchase spelling after a catalogue rename', (commonName) => {
  const motor = MOTOR_DB.find(m => m.manufacturerAbbrev === 'Quest' && m.commonName === commonName
    && isAvailable(m));
  expect(motor).toBeDefined();
  const delay = policyDelayOptions(motor!)[0];
  expect(delay).toBeDefined();
  expect(flownMotorLabel(motor!, delay!, MOTOR_DB)).toBe(`${commonName}-${delay}FJ`);
});

it.each(['D22', 'E26'])('uses the certified %s delays under Quest and the older AeroTech listing', (commonName) => {
  const motor = MOTOR_DB.find(m => m.manufacturerAbbrev === 'Quest' && m.commonName === commonName);
  expect(motor).toBeDefined();
  expect(policyDelayOptions(motor!)).toEqual([4, 7, 10]);
  expect(flownMotorLabel(motor!, 7, MOTOR_DB)).toBe(commonName + '-7W');
  expect(policyDelayOptions({ ...motor!, manufacturerAbbrev: 'AeroTech' })).toEqual([4, 7, 10]);
  const { designation, manufacturerAbbrev, type, delays } = motor!;
  for (const partial of [{ designation, manufacturerAbbrev, type }, { designation, manufacturerAbbrev, delays },
    { designation, manufacturerAbbrev }]) {
    expect(delayPolicy(partial)).toMatchObject({ kind: 'fixed', soldDelays: [4, 7, 10], plugged: false });
    expect(policyDelayOptions(partial)).toEqual([4, 7, 10]);
    expect(flownMotorLabel(partial, 7, [])).toBe(commonName + '-7W');
  }
  expect(delayPolicy(motor!)).not.toHaveProperty('checked');
  expect(delayPolicy({ ...motor!, delayAdjustable: true }).kind).toBe('adjustable');
  expect(delayPolicy({ designation, manufacturerAbbrev, type: 'reload' }).kind).toBe('unknown');
});

it('follows the certification letters for three out-of-production AeroTech motors (Eric, 21 Dec 2026)', () => {
  // Tripoli: G101T-SML (G85-5/8/12) and J350W-SML (J394-6/10/14). NAR: the single-use E6 with 4, 6 and 8 s and P.
  // An older or newer list, or an adjustable flag on a reload, does not change what the letters certified.
  for (const [designation, sold, plugged, optimum, flown] of [
    ['G101T', [5, 8, 12], false, 9.9, 8], ['J350W-OLD', [6, 10, 14], false, 8.5, 10], ['E6', [4, 6, 8], true, 5.2, 6],
  ] as const) {
    const listed = MOTOR_DB.find(m => m.manufacturerAbbrev === 'AeroTech' && m.designation === designation);
    expect(listed, designation).toBeDefined();
    for (const motor of [listed!, { ...listed!, delays: '4,6,8,10,12,14' },
      ...(listed!.type === 'reload' ? [{ ...listed!, delayAdjustable: true }] : [])]) {
      expect(delayPolicy(motor), designation).toMatchObject({ kind: 'fixed', soldDelays: sold, plugged });
      expect(policyDelayOptions(motor)).toEqual([...sold, ...(plugged ? [Infinity] : [])]);
      expect(defaultDelay(motor)).toBe(sold.at(-1));
      expect(recommendedMotorDelay(optimum, delayConstraint(motor))).toBe(flown);
    }
    expect(motorLabel(listed!, 9)).toBe(`${designation} (Custom simulation, 9 s)`);
  }
  // The reload AeroTech sells today stays adjustable, and the R/C reload stays plugged.
  const row350 = MOTOR_DB.find(m => m.manufacturerAbbrev === 'AeroTech' && m.designation === 'J350W')!;
  expect(delayConstraint(row350)).toEqual({ kind: 'adjustable', minimumDelay: 4, shippedDelay: 14 });
  const glider = MOTOR_DB.find(m => m.manufacturerAbbrev === 'AeroTech' && m.designation === 'E6-RCT')!;
  expect(policyDelayOptions(glider)).toEqual([Infinity]);
});

it('uses the RMS fallback for an out-of-production reload with a negative adjustment flag', () => {
  const rms = row('G199T', 'AeroTech', {
    type: 'reload', caseInfo: 'RMS-29/100', availability: 'OOP', delays: '5,8,12', delayAdjustable: false,
  });
  expect(delayPolicy(rms)).toMatchObject({ kind: 'adjustable', source: 'AeroTech RMS' });
  expect(delayConstraint(rms)).toEqual({ kind: 'adjustable', minimumDelay: 4, shippedDelay: 12 });
});

it.each(['I115W', 'I117FJ', 'I170G', 'I215R', 'I229T'])('ships the RMS-54/426 reload %s with 14 s (Eric, 11 Dec 2026)', designation => {
  // "all the AT 54/426 motors shipped with a 14 second delay, except the I599 which is plugged"
  const motor = row(designation, 'AeroTech', { type: 'reload', delays: '4,6,8,10', caseInfo: 'RMS-54/426' });
  expect(AEROTECH_RMS_SHIPPED_DELAYS.get(designation)).toBe(14);
  expect(delayConstraint(motor)).toEqual({ kind: 'adjustable', shippedDelay: 14, minimumDelay: 4 });
  expect(policyDelayOptions(motor)).toEqual([4, 6, 8, 10, 14]);
  expect(defaultDelay(motor)).toBe(14);
});

it('keeps the RMS-54/426 I599N plugged-only (Eric, 11 Dec 2026)', () => {
  const i599 = row('I599N', 'AeroTech', { type: 'reload', delays: 'P', caseInfo: 'RMS-54/426' });
  expect(AEROTECH_RMS_SHIPPED_DELAYS.has('I599N')).toBe(false);
  expect(delayPolicy(i599)).toMatchObject({ kind: 'fixed', soldDelays: [], plugged: true, pluggedName: 'I599N-P' });
  expect(policyDelayOptions(i599)).toEqual([Infinity]);
});

it('names the single-use E6 apart from the plugged E6-RCT reload', () => {
  const e6 = row('E6', 'AeroTech', { type: 'SU', delays: '4,6,8,P', availability: 'OOP', delayAdjustable: false });
  const rct = row('E6-RCT', 'AeroTech', { type: 'reload', delays: 'P', delayAdjustable: false });
  expect(namedDelayChoices(e6, [e6, rct]).map(choice => choice.label)).toEqual(['E6-4', 'E6-6', 'E6-8', 'E6-P']);
  expect(namedDelayChoices(rct, [e6, rct]).map(choice => choice.label)).toEqual(['E6-RCT']);
});

it('uses the RMS matrix shipped delay for choices, defaults and Auto targets', () => {
  const motor = row('H128W', 'AeroTech', { type: 'reload', delays: '2,4,6,8,10,16' });
  const constraint = delayConstraint(motor);
  expect(constraint).toEqual({ kind: 'adjustable', shippedDelay: 14, minimumDelay: 4 });
  expect(adjustableDelayRange(constraint)).toBe('Allowed delay: 4 to 14 s');
  expect(policyDelayOptions(motor)).toEqual([4, 6, 8, 10, 14]);
  expect(defaultDelay(motor)).toBe(14);
  expect(legacyRktDefaultDelay(motor)).toBe(16);
  expect([2.9, 12, 18].map(d => recommendedMotorDelay(d, constraint))).toEqual([4, 12, 14]);
  expect(defaultDelay({ ...motor, delayAdjustable: true })).toBe(16);
  const sameCase = row('F37W', 'AeroTech', { type: 'reload', caseInfo: 'RMS-29/60' });
  expect(defaultDelay(sameCase)).toBe(14);
  expect(delayPolicy({ ...sameCase, designation: 'F99T', caseInfo: 'RMS-29/40-120' }).kind).toBe('unknown');
});

it('names the fixed Enerjet G80 purchases and the DMS G80T settings on one catalogue row', () => {
  const g80 = row('G80T', 'AeroTech', { delays: '6,7,8,9,10,11,12,13,14', delayAdjustable: false });
  expect(delayPolicy(g80)).toMatchObject({ kind: 'adjustable', soldDelays: [7, 10, 13] });
  expect(delayConstraint(g80)).toMatchObject({ kind: 'adjustable', minimumDelay: 6, shippedDelay: 14 });
  expect(namedDelayChoices(g80, [g80])).toEqual([
    { delay: 6, label: 'G80T-14A set to 6 s' }, { delay: 7, label: 'G80-7T' },
    { delay: 8, label: 'G80T-14A set to 8 s' }, { delay: 9, label: 'G80T-14A set to 9 s' },
    { delay: 10, label: 'G80-10T' }, { delay: 11, label: 'G80T-14A set to 11 s' },
    { delay: 12, label: 'G80T-14A set to 12 s' }, { delay: 13, label: 'G80-13T' }, { delay: 14, label: 'G80T-14A' },
  ]);
  expect(defaultDelay(g80)).toBe(14);
  for (const delay of [5, 9.5, 15]) {
    expect(motorLabel(g80, delay, {}, [g80])).toBe(`G80T-14A — Custom (simulation), ${delay} s`);
  }
  for (const other of [{ ...g80, manufacturerAbbrev: 'PML' }, { ...g80, type: 'reload' },
    { ...g80, designation: 'G80T-14A' }, { ...g80, delays: '7,10,13' }]) {
    expect(motorLabel(other, 9, {}, [other])).not.toBe('G80T-14A set to 9 s');
  }
});

it('uses the documented J615ST-20A settings with a positive catalogue flag', () => {
  const motor = row('J615ST-20A', 'AeroTech', { type: 'reload', delayAdjustable: true, delays: '4,8,12,16,20' });
  expect(policyDelayOptions(motor)).toEqual([12, 14, 16, 18, 20]);
  const constraint = delayConstraint(motor);
  expect(constraint).toMatchObject({ kind: 'adjustable', shippedDelay: 20, minimumDelay: 12 });
  expect(adjustableDelayRange(constraint)).toBe('Allowed delays: 12, 14, 16, 18, 20 s');
  expect([3, 13, 15, 23].map(delay => recommendedMotorDelay(delay, constraint))).toEqual([12, 14, 16, 20]);
  expect(motorLabel(motor, 13, {}, [motor])).toContain('Custom (simulation), 13 s');
  expect(motorLabel(motor, 14, {}, [motor])).not.toContain('Custom');
});

// The v0.232 loaded formatter, kept independent of today's display and
// collision helpers so a change in those helpers cannot change the oracle.
const stripLegacyDelay = (name: string) => name.replace(/-(?:\d{1,2}[A-Z]?|P)$/, '');
function preLaneDesignation(name: string, maker: string) {
  const unprefixed = name.replace(/^HP-/i, '');
  return maker === 'Cesaroni' ? unprefixed.replace(/^\d+(?=[A-O]\d)/, '') : unprefixed;
}
const preLaneKey = (motor: MotorDbEntry) => `${motor.manufacturerAbbrev}\0${stripLegacyDelay(preLaneDesignation(motor.designation, motor.manufacturerAbbrev))}`;
const preLaneGroups = new Map<string, Map<string, string>>();
for (const motor of MOTOR_DB) {
  const key = preLaneKey(motor);
  const group = preLaneGroups.get(key) ?? new Map<string, string>();
  group.set(motor.motorId, stripLegacyDelay(motor.designation));
  preLaneGroups.set(key, group);
}
function preLaneBase(motor: MotorDbEntry): string {
  const maker = motor.manufacturerAbbrev;
  const clash = maker && maker !== 'EX' && new Set(preLaneGroups.get(preLaneKey(motor))?.values()).size > 1;
  return stripLegacyDelay(clash ? motor.designation : preLaneDesignation(motor.designation, maker));
}
function preLaneLabel(motor: MotorDbEntry, delay: number, auto: boolean): string {
  const base = preLaneBase(motor);
  if (!auto && delay !== Infinity && !Number.isFinite(delay)) return `${base} (unknown delay)`;
  if (!auto && delay === Infinity && base.endsWith('-PS')) return base;
  return auto ? `${base} (auto delay)` : `${base}-${Number.isFinite(delay) ? delay : 'P'}`;
}

it('keeps legacy spelling for shipped motors without verified names and qualifies custom settings', () => {
  const unverified = MOTOR_DB.filter(motor => {
    const kind = delayPolicy(motor).kind;
    if (kind === 'adjustable') return !documentedDmsModel(motor);
    if (kind !== 'fixed') return true;
    return motor.manufacturerAbbrev === 'AeroTech'
      ? !Object.hasOwn(AEROTECH_DELAY_POLICY, motor.designation)
      : !Object.hasOwn(VERIFIED_FIXED_DELAY_SUFFIXES[motor.manufacturerAbbrev] ?? {},
        preLaneDesignation(motor.designation, motor.manufacturerAbbrev));
  });
  expect(unverified.some(motor => delayPolicy(motor).kind === 'adjustable')).toBe(true);
  for (const motor of unverified) {
    for (const delay of [0, 4, 6.5, 12, Infinity, NaN]) {
      for (const auto of [false, true]) {
        const label = motorLabel(motor, delay, { autoDelay: auto }, MOTOR_DB);
        const policy = delayPolicy(motor);
        if (auto && policy.kind === 'fixed' && policy.plugged && policy.soldDelays.length === 0) {
          expect(label, motor.designation).toBe(preLaneLabel(motor, Infinity, false));
        } else if (!auto && policy.kind === 'fixed' && !Number.isNaN(delay) && !isSoldDelay(policy, delay)) {
          expect(label, motor.designation).toContain(`(Custom simulation, ${delay === Infinity ? 'plugged' : `${delay} s`})`);
        } else if (!auto && policy.kind === 'adjustable' && delay === Infinity && !policy.plugged) {
          expect(label, motor.designation).toBe(`${preLaneBase(motor)} (Custom simulation, plugged)`);
        } else if (!auto && isCustomAdjustableDelay(delayConstraint(motor), delay)) {
          expect(label, motor.designation).toContain(`Custom (simulation), ${delay} s`);
        } else if (!auto && policy.kind === 'adjustable' && !Number.isNaN(delay)) {
          expect(label, motor.designation).toBe(preLaneBase(motor));
        } else expect(label, motor.designation).toBe(preLaneLabel(motor, delay, auto));
      }
    }
  }
  expect(motorLabel(row('381I224-15A', 'Cesaroni', { delayAdjustable: true }), 12, {}, [])).toBe('I224');
});
