
import { describe, expect, it } from 'vitest';
import { fixedDelayChoices, flownMotorLabel, legacyMotorLabel, motorLabel, MOTOR_DB, type MotorDbEntry } from './motorDb.js';
import { adjustableDelayRange, delayConstraint, delayPolicy, documentedDmsModel, recommendedMotorDelay } from './motorDelayPolicy.js';
import { loadoutMotorNames } from './motorLabels.js';
import { AEROTECH_DELAY_POLICY, VERIFIED_FIXED_DELAY_SUFFIXES } from '../../scripts/aerotech-delay-policy.mjs';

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
    expect(motorLabel(rms, 8, {}, [rms])).toBe('F24W-8');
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
  expect([3, 9.25, 20].map(target => recommendedMotorDelay(target, dms))).toEqual([6, 9, 14]);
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

it.each(['M2050X-P', 'L2775ST-PS'])('preserves legacy behavior for plugged-only AeroTech reload %s', designation => {
  const motor = row(designation, 'AeroTech', { type: 'reload', delays: 'P' });
  expect(delayPolicy(motor).kind).toBe('unknown');
  expect(delayPolicy({ ...motor, delayAdjustable: true }).kind).toBe('unknown');
  expect(motorLabel(motor, Infinity, {}, [motor])).toBe(designation);
  expect(motorLabel(motor, 8, {}, [motor])).toBe(designation.replace(/-P$/, '') + '-8');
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
function preLaneLabel(motor: MotorDbEntry, delay: number, auto: boolean): string {
  const maker = motor.manufacturerAbbrev;
  const clash = maker && maker !== 'EX' && new Set(preLaneGroups.get(preLaneKey(motor))?.values()).size > 1;
  const base = stripLegacyDelay(clash ? motor.designation : preLaneDesignation(motor.designation, maker));
  if (!auto && delay !== Infinity && !Number.isFinite(delay)) return `${base} (unknown delay)`;
  if (!auto && delay === Infinity && base.endsWith('-PS')) return base;
  return auto ? `${base} (auto delay)` : `${base}-${Number.isFinite(delay) ? delay : 'P'}`;
}

it('agrees byte for byte with v0.232 for every shipped motor without verified spelling', () => {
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
        expect(motorLabel(motor, delay, { autoDelay: auto }, MOTOR_DB), motor.designation).toBe(preLaneLabel(motor, delay, auto));
      }
    }
  }
  expect(motorLabel(row('381I224-15A', 'Cesaroni', { delayAdjustable: true }), 12, {}, [])).toBe('I224-12');
});
