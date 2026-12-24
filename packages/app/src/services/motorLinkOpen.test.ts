import { describe, expect, it } from 'vitest';
import type { ComponentNode } from '@online-openrocket/engine';
import { getCatalogue, MOTOR_DB_DATE } from './motorDb.js';
import { defaultDelay, delayOptions } from './thrustcurve.js';
import { delayConstraint, delayPolicy, isCustomAdjustableDelay, policyDelayOptions } from './motorDelayPolicy.js';
import { chooseLinkDelay, planMotorLink, motorLinkLoadFailure } from './motorLinkOpen.js';
import { labelMotor, listedCustomDmsMotor } from './motorLabels.testSupport.js';
import { motorLinkParams, type MotorLinkParams } from './motorLink.js';
import { IMPERIAL_UNITS, INITIAL_UNITS, noticeQuantity } from '../prefs/units.js';

import { motorFitWarnings } from './motorFitWarnings.js';
import { testMotor } from './autoDelay.testSupport.js';
import { buildDesign, KERNEL_HANDLES } from './buildDesign.js';
import { defaultTree, motorMounts, updateNode } from '../tree/treeModel.js';

const catalogue = getCatalogue();
const fit = (check: Parameters<typeof planMotorLink>[0]) => {
  const plan = planMotorLink(check);
  expect(plan.notes.filter(n => n.tier === 'caution')).toEqual([]);
  if (plan.kind !== 'fly') throw new Error('Expected a loaded motor');
  const record = testMotor(true, plan.delay);
  return motorFitWarnings(check.tree, [[plan.mountId, { ...record,
    label: plan.motor.designation,
    spec: { ...record.spec, diameter: plan.motor.diameter / 1000, length: plan.motor.length / 1000 },
  }]], check.units);
};
it.each([INITIAL_UNITS, IMPERIAL_UNITS])('distinguishes a motor just above its rounded length limit (%s)', units => {
  const check = input();
  const sample = { ...motor, length: 200 };
  const limit = 0.1999999;
  check.tree = { components: [{ type: 'stage', id: 's', children: [tube('m', 0.029, limit)] }] };
  const plan = planMotorLink({ ...check, catalogue: [sample], units });
  expect(plan.notes).toEqual([]);
  const warnings = fit({ ...check, catalogue: [sample], units });
  expect(warnings.map(w => w.key)).toEqual(['MOTOR_TOO_LONG']);
  const bound = noticeQuantity('motorDimensions', limit, units);
  expect(warnings[0]!.message).toContain(`Motor length just above ${bound}`);
});
it('formats both fit warnings in preferred motor units without conversion noise', () => {
  const check = input();
  check.tree = { components: [{ type: 'stage', id: 's', children: [tube('m', 0.0127, 0.0254)] }] };
  const plan = planMotorLink({ ...check, units: { ...IMPERIAL_UNITS, motorDimensions: 'in' } });
  expect(plan.notes).toEqual([]);
  const warnings = fit({ ...check, units: { ...IMPERIAL_UNITS, motorDimensions: 'in' } });
  expect(warnings.map(w => w.key).sort()).toEqual(['MOTOR_TOO_LONG', 'MOTOR_TOO_WIDE']);
  expect(warnings.map(w => w.message).join(' ')).toContain('0.5 in');
  expect(warnings.map(w => w.message).join(' ')).toContain('1 in');
});
it('uses the motor browser length tolerance at the mount limit', () => {
  const check = input();
  check.tree = { components: [{ type: 'stage', id: 's', children: [tube('m', 0.029, motor.length / 1000 - 5e-10)] }] };
  expect(planMotorLink(check).notes).toEqual([]);
});
// Diameter > 14 mm so the 12.7 mm-bore case never fits within fitsMount's 1 mm allowance, whatever the catalogue order.
const motor = { ...labelMotor('E25'), diameter: 24, type: 'reload', delays: '3,5' };
const tube = (id: string, bore = 0.029, limit = 10): ComponentNode => ({
  type: 'bodytube', id, motorMount: true, outerRadius: bore / 2, thickness: 0,
  length: limit, maxMotorLength: limit, children: [],
});
const tree = { components: [{ type: 'stage', id: 's', name: 'Sustainer', children: [tube('m')] }] as ComponentNode[] };
const input = () => ({ tree, mountIds: ['m'], catalogue: [motor, ...catalogue], catalogueDate: MOTOR_DB_DATE,
  params: { motorId: motor.motorId, delayHint: null, problems: [] } as MotorLinkParams });

it('r5 motor links warn on estimated room without an explicit limit', () => {
  const mount: ComponentNode = { ...tube('m', 0.029), length: 0.07 };
  delete mount['maxMotorLength'];
  const plan = planMotorLink({ ...input(), tree: { components: [{ type: 'stage', id: 's', children: [mount] }] },
    catalogue: [{ ...motor, length: 124 }] });
  expect(plan.notes).toEqual([]);
  const warnings = fit({ ...input(), tree: { components: [{ type: 'stage', id: 's', children: [mount] }] },
    catalogue: [{ ...motor, length: 124 }] });
  expect(warnings.filter(w => w.key === 'MOTOR_TOO_LONG')).toHaveLength(1);
  expect(warnings[0]!.message).toContain('estimated room');
});

describe('motor link plan', () => {
  it.each([['3,5', 7, '7 s', '5 s'], ['', 'plugged', 'plugged', 'Auto (optimal)']] as const)(
    'S1c-4 names the unavailable request and the replacement for delays %j', (delays, delayHint, request, setting) => {
      const options = { ...motor, delays };
      const check = input();
      const plan = planMotorLink({ ...check, catalogue: [options], params: { ...check.params, delayHint } });
      expect(plan).toMatchObject({ kind: 'fly', notes: [{ tier: 'caution', text: expect.stringContaining(request) }] });
      expect(plan.notes[0]!.text).toContain(setting);
    });
  it('S1c-4 explains why a plugged replacement cannot fire an ejection charge', () => {
    const check = input();
    const plan = planMotorLink({ ...check, catalogue: [{ ...motor, delays: 'P' }],
      params: { ...check.params, delayHint: 5 } });
    expect(plan).toMatchObject({ kind: 'fly', delay: Infinity, autoDelay: false });
    expect(plan.notes[0]!.text).toMatch(/requested 5 s.*motor is plugged.*fires no ejection charge/);
  });
  it.each(['', '   '])('r3 supplies a label for a blank launch-stage name %j', name => {
    const check = input();
    check.tree = { components: [{ ...tree.components[0]!, name, children: [tube('m'), tube('empty')] }] };
    check.mountIds = ['m', 'empty'];
    expect(planMotorLink(check).notes[0]!.text).toContain('only the launch-stage motor');
  });
  it('r2 skips the width Caution for an importer-assumed bore', () => {
    const check = input();
    check.tree = { components: [{ type: 'stage', id: 's', children: [{ ...tube('m', 0.0127), boreAssumed: true }] }] };
    expect(planMotorLink(check)).toMatchObject({ kind: 'fly', notes: [] });
    check.tree.components[0]!.children![0]!['filled'] = true;
    expect(fit(check).filter(w => w.key === 'MOTOR_TOO_WIDE')).toHaveLength(1);
    delete check.tree.components[0]!.children![0]!['filled'];
    delete check.tree.components[0]!.children![0]!['boreAssumed'];
    expect(fit(check).filter(w => w.key === 'MOTOR_TOO_WIDE')).toHaveLength(1);
  });
  it('carries Auto for a shipped motor with no prescribed delays', () => {
    const m = catalogue.find(m => delayOptions(m).length === 0)!;
    expect(planMotorLink({ ...input(), params: { motorId: m.motorId, delayHint: null, problems: [] } }))
      .toMatchObject({ kind: 'fly', delay: 0, autoDelay: true });
  });
  it('names Auto in mismatch and load-failure notes', () => {
    const m = catalogue.find(m => delayOptions(m).length === 0 && m.diameter > 29)!;
    const plan = planMotorLink({ ...input(), params: { motorId: m.motorId, delayHint: null, problems: [] } });
    expect(plan.notes).toEqual([]);
    expect(motorLinkLoadFailure(m, 0, true)).toContain('(auto delay)');
  });
  it('O9 explains that an explicit zero delay was replaced by Auto', () => {
    const automatic = { ...motor, delays: '' };
    const plan = planMotorLink({ ...input(), catalogue: [automatic],
      params: { motorId: automatic.motorId, delayHint: 0, problems: [] } });
    expect(plan).toMatchObject({ kind: 'fly', delay: 0, autoDelay: true });
    expect(plan.notes).toEqual([{ tier: 'caution', text: expect.stringMatching(/requested 0 s.*uses Auto \(optimal\)/) }]);
  });
  it('explains the newly verified E15W default for a link without a hint', () => {
    const e15 = { ...motor, designation: 'E15W', manufacturerAbbrev: 'AeroTech', delays: '4,6,7,8,10' };
    const check = input();
    const plan = planMotorLink({ ...check, catalogue: [e15], params: { ...check.params, delayHint: null } });
    expect(plan).toMatchObject({ kind: 'fly', delay: 7, autoDelay: false });
    expect(plan.notes).toMatchObject([{ text: expect.stringMatching(/no ejection delay.*uses 7 s.*10 s default.*sold-delay list/) }]);
  });

  it('carries a non-default offered hint and a mixed plugged choice', () => {
    const hint = delayOptions(motor).find(d => d !== defaultDelay(motor))!;
    expect(planMotorLink({ ...input(), params: { motorId: motor.motorId, delayHint: hint, problems: [] } }))
      .toMatchObject({ delay: hint, autoDelay: false, notes: [] });
    const mixed = catalogue.find(m => delayOptions(m).includes(Infinity) && delayOptions(m).some(Number.isFinite))!;
    expect(chooseLinkDelay(mixed, 'plugged')).toBe(Infinity);
  });
  it('Dec21:S1e-g1 flies an in-range unlisted link delay and warns about an out-of-range one', () => {
    const sample = catalogue.flatMap(entry => {
      const constraint = delayConstraint(entry);
      if (constraint?.kind !== 'adjustable' || constraint.settings) return [];
      const options = [...policyDelayOptions(entry), ...delayOptions(entry)];
      const first = Math.max(1, Math.ceil(constraint.minimumDelay ?? 0));
      const over = Math.floor(constraint.shippedDelay) + 1;
      const delay = Array.from({ length: over - first }, (_, i) => first + i)
        .find(d => !options.includes(d) && !isCustomAdjustableDelay(constraint, d));
      return delay !== undefined && !options.includes(over) ? [{ entry, delay, over }] : [];
    })[0]!;
    const plan = (delayHint: number) => planMotorLink({ ...input(), catalogue: [sample.entry],
      params: { motorId: sample.entry.motorId, delayHint, problems: [] } });
    const fallback = defaultDelay(sample.entry)!;
    expect(plan(sample.over)).toMatchObject({ kind: 'fly', delay: fallback, autoDelay: false, notes: [
      { tier: 'caution', text: expect.stringContaining(`requested ${sample.over} s`) },
    ] });
    expect(plan(sample.delay)).toMatchObject({ kind: 'fly', delay: sample.delay, autoDelay: false, notes: [] });
  });
  it('Dec21:S1e-g1 keeps the fallback and its Caution for 0 s and for plugged on a motor that can only be drilled', () => {
    const open = catalogue.find(m => { const c = delayConstraint(m);
      return c?.kind === 'adjustable' && c.minimumDelay === undefined && !c.settings
        && !delayOptions(m).includes(0) && !delayOptions(m).includes(1) && !delayOptions(m).includes(Infinity); })!;
    const plan = (delayHint: MotorLinkParams['delayHint']) => planMotorLink({ ...input(), catalogue: [open],
      params: { motorId: open.motorId, delayHint, problems: [] } });
    const fallback = { kind: 'fly', delay: defaultDelay(open)!, autoDelay: false, notes: [{ tier: 'caution' }] };
    expect(plan(0)).toMatchObject(fallback);
    expect(plan('plugged')).toMatchObject(fallback);
    expect(plan(1)).toMatchObject({ kind: 'fly', delay: 1, autoDelay: false, notes: [] });
  });
  it('Dec21:S1e-g1 keeps the fallback and its Caution below the shortest delay a motor can be drilled to', () => {
    const short = catalogue.find(m => { const c = delayConstraint(m); return c?.kind === 'adjustable' && (c.minimumDelay ?? 0) > 1
      && !delayOptions(m).includes(c.minimumDelay! - 1) && !policyDelayOptions(m).includes(c.minimumDelay! - 1); })!;
    const constraint = delayConstraint(short);
    const below = constraint?.kind === 'adjustable' ? constraint.minimumDelay! - 1 : NaN;
    expect(planMotorLink({ ...input(), catalogue: [short], params: { motorId: short.motorId, delayHint: below, problems: [] } }))
      .toMatchObject({ kind: 'fly', delay: defaultDelay(short)!, notes: [{ tier: 'caution', text: expect.stringContaining(`requested ${below} s`) }] });
  });
  it('Dec21:S1e-g1 keeps the fallback and its Caution between two settings of a motor with set steps', () => {
    const { stepped, settings, between } = catalogue.flatMap(m => {
      const c = delayConstraint(m);
      const steps = c?.kind === 'adjustable' ? c.settings ?? [] : [];
      const gap = steps.map(s => s + 1).find(s => s < steps.at(-1)! && !steps.includes(s) && !delayOptions(m).includes(s));
      return gap === undefined ? [] : [{ stepped: m, settings: steps, between: gap }];
    })[0]!;
    const plan = (delayHint: number) => planMotorLink({ ...input(), catalogue: [stepped],
      params: { motorId: stepped.motorId, delayHint, problems: [] } });
    expect(plan(between)).toMatchObject({ kind: 'fly', delay: defaultDelay(stepped)!, autoDelay: false,
      notes: [{ tier: 'caution', text: expect.stringContaining(`requested ${between} s`) }] });
    expect(plan(settings[1]!)).toMatchObject({ kind: 'fly', delay: settings[1], notes: [] });
  });
  it('Dec21:S1e-g1 flies a drillable hint on a motor whose record lists no delay', () => {
    const shipped = catalogue.find(m => m.manufacturerAbbrev === 'AeroTech' && m.type === 'SU' && delayPolicy(m).kind === 'adjustable'
      && delayConstraint({ ...m, delays: '', delayAdjustable: true, designation: 'HP-Z1W-14A' })?.kind === 'adjustable')!;
    const bare = { ...shipped, motorId: 'f'.repeat(24), designation: 'HP-Z1W-14A', delays: '', delayAdjustable: true };
    expect(policyDelayOptions(bare)).toEqual([]);
    const plan = (delayHint: number | null) => planMotorLink({ ...input(), catalogue: [bare],
      params: { motorId: bare.motorId, delayHint, problems: [] } });
    expect(plan(9)).toMatchObject({ kind: 'fly', delay: 9, autoDelay: false, notes: [] });
    expect(plan(null)).toMatchObject({ kind: 'fly', autoDelay: true });
  });
  it('reports invalid motor parameters once without inventing an unknown ID', () => {
    expect(planMotorLink({ ...input(), params: { motorId: null, delayHint: null, problems: ['was ignored'] } }))
      .toEqual({ kind: 'no-flight', notes: [{ tier: 'information', text: 'was ignored' }] });
  });
  it('counts only the other empty mounts in the current loadout', () => {
    const check = input();
    check.tree = { components: [{ ...tree.components[0]!, children: [tube('m'), tube('loaded'), tube('empty')] }] };
    check.mountIds = ['m', 'loaded', 'empty'];
    expect(planMotorLink({ ...check, loadedMountIds: ['loaded'] })).toMatchObject({ notes: [
      { text: expect.stringContaining('1 other motor mount(s) are empty') },
    ] });
  });
  it('uses an offered hint and otherwise the browser default, including unsupported P', () => {
    expect(motor).toBeDefined();
    expect(chooseLinkDelay(motor, delayOptions(motor)[0]!)).toBe(delayOptions(motor)[0]);
    expect(chooseLinkDelay(motor, 999.99)).toBe(defaultDelay(motor) ?? 0);
    const withoutP = catalogue.find(m => delayOptions(m).length && !delayOptions(m).includes(Infinity))!;
    expect(chooseLinkDelay(withoutP, 'plugged')).toBe(defaultDelay(withoutP));
    const withP = catalogue.find(m => delayOptions(m).includes(Infinity))!;
    expect(chooseLinkDelay(withP, 'plugged')).toBe(Infinity);
    const noDelays = catalogue.find(m => delayOptions(m).length === 0)!;
    expect(chooseLinkDelay(noDelays, 'plugged')).toBe(0);
  });
  it('flies a fitting motor without warnings', () => {
    expect(planMotorLink(input())).toMatchObject({ kind: 'fly', mountId: 'm', motor, notes: [] });
  });
  it('uses the bore rather than the outside diameter for fit', () => {
    const m29 = catalogue.find(m => m.diameter === 29)!;
    const check = input();
    check.params.motorId = m29.motorId;
    check.tree = { components: [{ type: 'stage', id: 's', children: [
      { ...tube('m'), thickness: 0.002 },
    ] }] };
    expect(planMotorLink(check)).toMatchObject({ kind: 'fly', notes: [] });
    expect(fit(check).filter(w => w.key === 'MOTOR_TOO_WIDE')).toHaveLength(1);
  });
  it('loads too-wide and too-long motors with consequence warnings', () => {
    const wide = catalogue.find(m => m.diameter > 29)!;
    const wideInput = input(); wideInput.params.motorId = wide.motorId;
    expect(planMotorLink(wideInput)).toMatchObject({ kind: 'fly', notes: [] });
    expect(fit(wideInput).filter(w => w.key === 'MOTOR_TOO_WIDE')).toHaveLength(1);
    const longInput = input();
    longInput.tree = { components: [{ type: 'stage', id: 's', children: [tube('m', 0.029, motor.length / 2000)] }] };
    expect(planMotorLink(longInput)).toMatchObject({ kind: 'fly', notes: [] });
    expect(fit(longInput).filter(w => w.key === 'MOTOR_TOO_LONG')).toHaveLength(1);
  });
  it('opens without flight for unknown IDs and absent mounts', () => {
    const unknown = input(); unknown.params.motorId = '000000000000000000000000';
    expect(planMotorLink(unknown)).toMatchObject({ kind: 'no-flight', notes: [
      { tier: 'information', text: expect.stringContaining(MOTOR_DB_DATE) },
    ] });
    expect(planMotorLink({ ...input(), mountIds: [] })).toMatchObject({ kind: 'no-flight', notes: [
      { text: 'This design has no motor mount, so the motor in the link could not be loaded.' },
    ] });
  });
  it('S13a-10-4 reports both the missing mount and the unknown motor', () => {
    const unknown = '000000000000000000000000';
    const check = input();
    const catalogueDate = `${MOTOR_DB_DATE}+overlay`;
    const plan = planMotorLink({ ...check, tree: { components: [] }, mountIds: [], catalogue: [], catalogueDate,
      params: { ...check.params, motorId: unknown } });
    expect(plan.kind).toBe('no-flight');
    expect(plan.notes.map(note => note.text)).toEqual([
      expect.stringContaining('no motor mount'),
      expect.stringContaining(`motor ID “${unknown}”`),
    ]);
    expect(plan.notes[1]!.text).toContain(catalogueDate);
    expect(plan.notes[1]!.text).not.toContain('pick one');
    expect(planMotorLink({ ...check, catalogue: [], params: { ...check.params, motorId: unknown } }).notes[0]!.text)
      .toContain('pick one on Motors & Configuration');
  });
  it('uses the booster and notes the other mount; preserves suffix problems safely', () => {
    const staged = input();
    staged.tree = { components: [...tree.components, { type: 'stage', id: 'b', name: 'Booster', children: [tube('bm')] }] };
    staged.mountIds = ['m', 'bm'];
    expect(planMotorLink(staged)).toMatchObject({ kind: 'fly', mountId: 'bm', notes: [
      { text: expect.stringContaining('1 other motor mount(s) are empty') },
    ] });
    const problem = input(); problem.params.problems = ['Ignored motor value.'];
    expect(planMotorLink(problem)).toMatchObject({ notes: [{ text: 'Ignored motor value.' }] });
  });
});

it('J23-L7 the real build keeps exactly one strip warning per motor-fit fact', () => {
  const record = testMotor(true, 4);
  const original = defaultTree();
  const mount = motorMounts(original)[0]!.id!;
  const tree = updateNode(original, mount, { maxMotorLength: record.spec.length / 2 });
  const built = buildDesign({ tree, assigned: [[mount, record]], kbf: true, supersonic: false,
    measuredDryMassKg: null, primaryMountId: mount, currentSetKey: '' }, KERNEL_HANDLES);
  expect(built).not.toHaveProperty('error');
  if ('error' in built) throw new Error(built.error);
  expect(built.info.warningTexts.filter(w => w.includes('[Warning.MOTOR_TOO_LONG]'))).toHaveLength(1);
});

it('flies a 7 s F25W link hint as recorded and says it is not a sold delay; an unlisted hint still falls back', () => {
  const motorId = '000000000000000000000025';
  const f25 = { ...labelMotor('F25W', 'AeroTech', motorId), delays: '4,6,7,9', delayAdjustable: false };
  const check = { ...input(), catalogue: [f25] };
  const plan = planMotorLink({ ...check, params: motorLinkParams(`#design&motor=${motorId}&delay=7`) });
  // v0.232 flew a listed 7 s; the link must keep flying it (closure check, both lenses).
  expect(plan).toMatchObject({ kind: 'fly', delay: 7, autoDelay: false, notes: [
    { tier: 'information', text: expect.stringMatching(/7 s is not one this motor is sold with.*Custom simulation/) },
  ] });
  expect(planMotorLink({ ...check, params: motorLinkParams(`#design&motor=${motorId}&delay=5`) })).toMatchObject({ kind: 'fly', delay: 9, notes: [
    { tier: 'caution', text: expect.stringMatching(/requested 5 s.*uses 9 s/) },
  ] });
  expect(planMotorLink({ ...check, params: motorLinkParams(`#design&motor=${motorId}&delay=6`) }))
    .toMatchObject({ kind: 'fly', delay: 6, notes: [] });
});

it('Dec21:S1e-g3 keeps a listed out-of-range link delay and explains the allowed range', () => {
  const row = listedCustomDmsMotor;
  const check = input();
  const plan = planMotorLink({ ...check, catalogue: [row], params: { ...check.params, motorId: row.motorId, delayHint: 5 } });
  expect(plan).toMatchObject({ kind: 'fly', delay: 5, autoDelay: false,
    notes: [{ tier: 'information', text: expect.stringContaining('Allowed delay: 6 to 13 s') }] });
});

it('Dec21:S1e-g4 names a listed plug outside the fixed policy as plugged', () => {
  const row = { ...labelMotor('F25W', 'AeroTech'), delays: '4,6,9,P' };
  const check = input();
  const plan = planMotorLink({ ...check, catalogue: [row], params: { ...check.params, motorId: row.motorId, delayHint: 'plugged' } });
  expect(plan).toMatchObject({ kind: 'fly', delay: Infinity,
    notes: [{ tier: 'information', text: expect.stringContaining('plugged') }] });
  expect(plan.notes[0]!.text).not.toContain('Infinity');
  expect(plan.notes[0]!.text).toMatch(/recovery.*will not deploy/i);
});
