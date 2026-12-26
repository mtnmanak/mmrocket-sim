import { expect, it } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { testMotor } from './autoDelay.testSupport.js';
import { labelMotor, listedCustomDmsMotor } from './motorLabels.testSupport.js';
import { mountMotorFromDb } from './motorMatch.js';
import { otherMountMotor, otherMountPlan, otherMountShape, otherMountStageChanges, otherMountStagesHold,
  restoreOtherMounts, restoreOtherMountStages } from './otherMountLoad.js';
import { fitsMount, MOTOR_DB } from './motorDb.js';
import { assignmentExit } from './motorAssignment.js';
import { delayPolicy, delayConstraint, delayOptions } from './motorDelayPolicy.js';
import { defaultDelay } from './thrustcurve.js';

const motor = { ...testMotor(false, 5), meta: { ...testMotor(false, 5).meta, availableDelays: [2, 5, 7] },
  spec: { ...testMotor(false, 5).spec, diameter: 0.075, length: 0.405 } };
const mount = (id: string, bore = 0.075, maxMotorLength?: number): ComponentNode => ({
  id, name: id, type: 'innertube', motorMount: true, outerRadius: bore / 2 + 0.001, thickness: 0.001, maxMotorLength,
});
const tree = (others: ComponentNode[]): RocketTree => ({ components: [{
  id: 'stage', type: 'stage', children: [mount('source'), ...others],
}] });

it('r3 preserves plugged-only Auto on an empty peer and an Auto peer', () => {
  const fresh = { ...motor, spec: { ...motor.spec, ejectionDelay: Infinity },
    meta: { ...motor.meta, availableDelays: [Infinity], autoDelay: true } };
  expect(otherMountMotor(fresh).meta.autoDelay).toBe(true);
  expect(otherMountMotor(fresh, fresh).meta.autoDelay).toBe(true);
});

it('Dec21:S1e-b3 Also load keeps a listed custom delay from the target file', () => {
  const row = listedCustomDmsMotor;
  const fresh = mountMotorFromDb(row, { ...motor.spec, designation: row.designation }, defaultDelay(row)!, motor.ignition);
  expect(fresh.meta.availableDelays).not.toContain(5);
  const sourceRef = { designation: row.designation, manufacturer: row.manufacturerAbbrev, diameter: row.diameter / 1000, length: 0 };
  expect(otherMountMotor(fresh, undefined, { ...sourceRef, delay: 5 }).spec.ejectionDelay).toBe(5);
  expect(otherMountMotor(fresh, undefined, { ...sourceRef, delay: 3 }).spec.ejectionDelay).toBe(defaultDelay(row));
});

it('J1 gives duplicate offer targets and skipped mounts the same numbered design names', () => {
  const design = tree([mount('target'), mount('short', 0.075, 0.1)]);
  design.components[0]!.children!.forEach(n => { n.name = 'Inner Tube'; });
  const result = otherMountPlan(design, { source: motor }, 'source');
  expect(result.targets[0]?.name).toBe('Inner Tube 2');
  expect(result.skipped[0]?.name).toBe('Inner Tube 3');
});

it('126 uses browser diameter fit, source bore class, and the exact mount length boundary', () => {
  const design = tree([mount('exact', 0.075, motor.spec.length), mount('short', 0.075, motor.spec.length - 1e-8),
    mount('narrow', 0.054), mount('other bore', 0.098), mount('zero', 0.075, 0), mount('unlimited')]);
  const plan = otherMountPlan(design, { source: motor }, 'source');
  expect(fitsMount(54, { diameter: 75 })).toBe(false);
  expect(plan.targets.map(t => t.id)).toEqual(['exact', 'unlimited']);
  expect(plan.skipped).toEqual([{ id: 'short', name: 'short', reason: 'short', limit: motor.spec.length - 1e-8 },
    { id: 'narrow', name: 'narrow', reason: 'narrow' }, { id: 'other bore', name: 'other bore', reason: 'bore' },
    { id: 'zero', name: 'zero', reason: 'short', limit: 0 }]);
});

it.each(['KBA', 'Kosdon'])('round 4 keeps the exit of the same %s motor and offers nothing in its place', maker => {
  const row = MOTOR_DB.find(r => r.manufacturerAbbrev === maker && Number.isFinite(defaultDelay(r)))!;
  const delay = defaultDelay(row)!;
  const loaded = mountMotorFromDb(row, { ...motor.spec, designation: row.designation, diameter: row.diameter / 1000, length: row.length / 1000,
    ejectionDelay: delay }, delay, motor.ignition);
  const target = { ...loaded, meta: { ...loaded.meta, orkManufacturer: 'Kosdon by AeroTech', statedNozzleExitM: 0.011 } };
  const design = tree([mount('target', row.diameter / 1000)]);
  design.components[0]!.children![0] = mount('source', row.diameter / 1000);
  expect(otherMountPlan(design, { source: loaded, target }, 'source').targets).toEqual([]);
  const fresh = { ...loaded };
  expect(assignmentExit(undefined, target, fresh, String, true)).toBeUndefined();
  expect(fresh.meta.statedNozzleExitM).toBe(0.011);
});

it('126 compares catalogue/EX identity, flown spec and delay, independently of object key order', () => {
  const design = tree([mount('target')]);
  const target = { ...motor, spec: Object.fromEntries(Object.entries(motor.spec).reverse()) as typeof motor.spec };
  expect(otherMountPlan(design, { source: motor, target }, 'source').targets).toEqual([]);
  for (const other of [
    { ...target, meta: { ...target.meta, motorId: 'another catalogue id' } },
    { ...target, meta: { ...target.meta, exMotorId: 'ex:another' } },
    { ...target, spec: { ...target.spec, masses: target.spec.masses.map(m => m + 0.1) } },
  ]) expect(otherMountPlan(design, { source: motor, target: other }, 'source').targets.map(t => t.id)).toEqual(['target']);
  expect(otherMountPlan(design, { source: motor, target: { ...target, spec: { ...target.spec, ejectionDelay: 7 } } }, 'source').targets).toEqual([]);
});

it('round 2 #6 previews each peer with its own exit and includes an empty peer', () => {
  const design = tree([mount('mounted'), mount('empty')]);
  const source = { ...motor, meta: { ...motor.meta, manufacturer: 'AeroTech', statedNozzleExitM: 0.00734 } };
  const mounted = { ...source, meta: { ...source.meta, statedNozzleExitM: 0.009 } };
  expect(otherMountPlan(design, { source, mounted }, 'source').targets.map(t => t.id)).toEqual(['empty']);
});

it('126 keeps ignition and Auto, without carrying source weighing or changing the flown curve', () => {
  const old = { ...motor, ignition: { event: 'never' as const, delay: 3 }, meta: { ...motor.meta, autoDelay: true } };
  const fresh = otherMountMotor(motor, old);
  expect(fresh.ignition).toBe(old.ignition);
  expect(fresh.spec).toBe(motor.spec);
  expect(fresh.meta.autoDelay).toBe(true);
  expect(otherMountMotor(motor).ignition).toBe(motor.ignition);
  expect(otherMountMotor({ ...motor, padMassKg: 3, padMassWeighedWith: 'neighbour' }, old)).not.toHaveProperty('padMassKg');
});

it.each([true, false])('round 2 preserves target Auto %s when the source uses the opposite policy', auto => {
  const source = { ...motor, meta: { ...motor.meta, autoDelay: !auto } };
  const target = { ...motor, meta: { ...motor.meta, autoDelay: auto } };
  expect(otherMountMotor(source, target).meta.autoDelay).toBe(auto);
  expect(otherMountMotor(source).meta.autoDelay).toBe(!auto);
  expect(otherMountMotor(source, undefined, { designation: 'old', manufacturer: '', diameter: 0.075,
    length: 0.4, delay: 5, ...(auto ? { autoDelay: true } : {}) }).meta.autoDelay).toBe(auto);
});

it.each([[0.0764, 0.0766], [0.0766, 0.0764]])('round 2 accepts nearby peer bores across the catalogue rounding boundary (%s / %s m)', (source, target) => {
  const design = tree([mount('target', target), mount('outside tolerance', 0.079)]);
  design.components[0]!.children![0] = mount('source', source);
  expect(fitsMount(76, { diameter: motor.spec.diameter * 1000 })).toBe(true);
  expect(fitsMount(77, { diameter: motor.spec.diameter * 1000 })).toBe(true);
  expect(otherMountPlan(design, { source: motor }, 'source')).toMatchObject({
    targets: [{ id: 'target' }], skipped: [{ name: 'outside tolerance', reason: 'bore' }],
  });
});

it('126 scopes peers to the nearest stage, including pods but excluding parallel and serial boosters', () => {
  const design = tree([{ type: 'podset', id: 'pod', children: [mount('pod mount')] },
    { type: 'parallelstage', id: 'parallel', children: [mount('booster')] }]);
  design.components.push({ type: 'stage', id: 'serial', children: [mount('serial mount')] });
  expect(otherMountPlan(design, { source: motor }, 'source').targets.map(t => t.id)).toEqual(['pod mount']);
});

it('126 invalidates a changed fit or stage without invalidating automatic nozzle following', () => {
  const design = tree([mount('target')]);
  const initial = otherMountShape(design, 'source');
  design.components[0]!.nozzleExitDiameter = 0.01;
  expect(otherMountShape(design, 'source')).toBe(initial);
  design.components[0]!.children![1]!.maxMotorLength = 0;
  expect(otherMountShape(design, 'source')).not.toBe(initial);
});

it('126 restores only target entries and deletes newly created ones', () => {
  expect(restoreOtherMounts({ first: 1, second: 2, third: 3 }, { first: 99, second: 8 }, ['second', 'third']))
    .toEqual({ first: 1, second: 8 });
});

it('round two also-load keeps a verified glider motor plugged for every peer', () => {
  const row = { ...labelMotor('E6-RCT', 'AeroTech', 'plugged-peer'), delays: 'P' };
  const fresh = mountMotorFromDb(row, { ...motor.spec, designation: row.designation, ejectionDelay: Infinity },
    Infinity, motor.ignition);
  const inherited = otherMountMotor(fresh, testMotor(false, 7));
  expect(inherited.spec.ejectionDelay).toBe(Infinity);
  expect(inherited.label).toBe('E6-RCT');
  expect(otherMountMotor(fresh, undefined, { designation: 'E18W', manufacturer: 'AT', diameter: 0.024,
    length: 0.07, delay: 7 }).spec.ejectionDelay).toBe(Infinity);
  expect(otherMountMotor(fresh, testMotor(true, 7)).spec.ejectionDelay).toBe(Infinity);
});

it('round 3 keeps plugged picks plugged for occupied, imported and empty targets', () => {
  for (const availableDelays of [[5, Infinity], [Infinity]]) {
    const plugged = { ...motor, spec: { ...motor.spec, ejectionDelay: Infinity }, meta: { ...motor.meta, availableDelays } };
    for (const autoDelay of [true, false]) {
      const old = { ...motor, meta: { ...motor.meta, autoDelay } };
      expect(otherMountMotor(plugged, old)).toMatchObject({ spec: { ejectionDelay: Infinity }, meta: { autoDelay: false } });
      expect(otherMountMotor(plugged, undefined, { designation: 'old', manufacturer: '', diameter: 0.075,
        length: 0.4, delay: 5, ...(autoDelay ? { autoDelay: true } : {}) })).toMatchObject({ spec: { ejectionDelay: Infinity }, meta: { autoDelay: false } });
    }
    expect(otherMountMotor(plugged)).toMatchObject({ spec: { ejectionDelay: Infinity }, meta: { autoDelay: false } });
  }
});

it('round 3 retains offered target fixed delays and otherwise uses the single-pick default', () => {
  const old = { ...motor, spec: { ...motor.spec, ejectionDelay: 7 } };
  for (const autoDelay of [true, false]) {
    for (const [availableDelays, delay, auto] of [
      [[5, 7, 10], 7, false], [[5, 10], 10, false], [[], 0, true], [[Infinity], Infinity, false],
    ] as const) {
      const source = { ...motor, spec: { ...motor.spec, ejectionDelay: autoDelay ? 0 : 5 },
        meta: { ...motor.meta, availableDelays: [...availableDelays], autoDelay } };
      expect(otherMountMotor(source, old)).toMatchObject({ spec: { ejectionDelay: delay }, meta: { autoDelay: auto } });
      expect(otherMountMotor(source, undefined, { designation: 'old', manufacturer: '', diameter: 0.075,
        length: 0.4, delay: 7 })).toMatchObject({ spec: { ejectionDelay: delay }, meta: { autoDelay: auto } });
    }
  }
});

it('Dec21:S1e-g1 keeps a target delay the adjustable motor can be drilled to, and no other', () => {
  const row = MOTOR_DB.find(m => { const c = delayConstraint(m); return c?.kind === 'adjustable' && !c.settings && c.shippedDelay >= 9
    && !delayOptions(m).includes(7) && !delayOptions(m).includes(0) && (c.minimumDelay ?? 0) <= 7; })!;
  const constraint = delayConstraint(row), longest = constraint?.kind === 'adjustable' ? constraint.shippedDelay : NaN;
  const pick = mountMotorFromDb(row, { ...motor.spec, ejectionDelay: longest }, longest, motor.ignition);
  const peer = (ejectionDelay: number) => otherMountMotor(pick, { ...motor, spec: { ...motor.spec, ejectionDelay } }).spec.ejectionDelay;
  expect(peer(7)).toBe(7);
  expect(peer(longest + 1)).toBe(defaultDelay(row));
  expect(peer(0)).toBe(defaultDelay(row));
  const unmatched = (from: typeof pick, delay: number, every: boolean) => otherMountMotor(from, undefined, { designation: 'old', manufacturer: '',
    diameter: 0.029, length: 0.3, delay, ...(every ? { rktEveryDelay: true as const } : {}) }).spec.ejectionDelay;
  expect(unmatched(pick, 7, false)).toBe(7);
  // RockSim's "every delay" states none: not the old motor's default, and not plugged when the app does not know that motor.
  const fixed = MOTOR_DB.find(m => { const p = delayPolicy(m); return p.kind === 'fixed' && p.soldDelays.filter(d => Number.isFinite(d)).length > 2
    && !p.soldDelays.includes(7) && delayOptions(m).length > 2; })!;
  const sold = mountMotorFromDb(fixed, { ...motor.spec, ejectionDelay: defaultDelay(fixed)! }, defaultDelay(fixed)!, motor.ignition);
  expect(unmatched(sold, 7, false)).toBe(defaultDelay(fixed));
  for (const [from, own] of [[pick, defaultDelay(row)], [sold, defaultDelay(fixed)]] as const) for (const delay of [7, Infinity]) expect(unmatched(from, delay, true)).toBe(own);
});

it('round 3 ignores provisional delay differences when the target stays Auto', () => {
  const target = { ...motor, spec: { ...motor.spec, ejectionDelay: 14 }, meta: { ...motor.meta, autoDelay: true } };
  expect(otherMountPlan(tree([mount('target')]), { source: motor, target }, 'source').targets).toEqual([]);
});

it.each([
  { availableDelays: [7, 10, 14], pickedDelay: 14 },
  { availableDelays: [], pickedDelay: 0 },
  { availableDelays: [Infinity], pickedDelay: Infinity },
].flatMap(row => ['loaded target', 'stored reference'].map(policy => ({ ...row, policy }))))(
  'round 5 keeps a plugged $policy plugged with delays $availableDelays', ({ availableDelays, pickedDelay, policy }) => {
  const source = { ...motor, spec: { ...motor.spec, ejectionDelay: pickedDelay },
    meta: { ...motor.meta, availableDelays, autoDelay: pickedDelay !== Infinity } };
  const target = { ...motor, spec: { ...motor.spec, ejectionDelay: Infinity },
    meta: { ...motor.meta, autoDelay: false } };
  // Stored references encode Auto off by omitting autoDelay.
  const ref = { designation: 'old', manufacturer: '', diameter: 0.075,
    length: 0.4, delay: Infinity };
  const next = policy === 'loaded target' ? otherMountMotor(source, target) : otherMountMotor(source, undefined, ref);
  expect(next.spec.ejectionDelay).toBe(Infinity);
  expect(next.meta.autoDelay).toBe(false);
  expect(next.label).toMatch(/-P$/);
  expect(next.meta.label).toBe(next.label);
});

it('round 3 uses the browser length slack and rejects a genuinely longer motor', () => {
  const source = { ...motor, spec: { ...motor.spec, length: 0.4 } };
  const plan = otherMountPlan(tree([mount('fits', 0.075, 0.4 - Number.EPSILON), mount('short', 0.075, 0.4 - 2e-9)]), { source }, 'source');
  expect(plan.targets.map(t => t.id)).toEqual(['fits']);
  expect(plan.skipped).toMatchObject([{ name: 'short', reason: 'short', limit: 0.4 - 2e-9 }]);
});

it('S5-b4 preserves rounded peer grouping and invalidates stale offers within a rounded millimetre', () => {
  const design = tree([mount('target', 0.0773), mount('outside', 0.0776)]);
  design.components[0]!.children![0] = mount('source', 0.0764);
  const initial = otherMountShape(design, 'source');
  const loaded = otherMountShape(design, 'source', motor.spec.diameter * 1000);
  expect(otherMountPlan(design, { source: motor }, 'source')).toMatchObject({
    targets: [{ id: 'target' }], skipped: [{ name: 'outside', reason: 'bore' }],
  });
  design.components[0]!.children![1] = mount('target', 0.07749);
  expect(otherMountShape(design, 'source')).not.toBe(initial);
  expect(otherMountShape(design, 'source', motor.spec.diameter * 1000)).toBe(loaded);
  expect(otherMountPlan(design, { source: motor }, 'source').targets).toMatchObject([{ id: 'target' }]);
  design.components[0]!.children![1] = mount('target', 0.0776);
  expect(otherMountShape(design, 'source')).not.toBe(initial);
  expect(otherMountShape(design, 'source', motor.spec.diameter * 1000)).not.toBe(loaded);
  expect(otherMountPlan(design, { source: motor }, 'source').targets).toEqual([]);
});

it('S5-b4 refuses a 16.6 mm peer for an 18 mm motor and accepts the 17 mm boundary', () => {
  const design = tree([mount('too narrow', 0.0166), mount('boundary', 0.017)]);
  design.components[0]!.children![0] = mount('source', 0.018);
  const source = { ...motor, spec: { ...motor.spec, diameter: 0.018 } };
  expect(otherMountPlan(design, { source }, 'source')).toMatchObject({
    targets: [{ id: 'boundary' }], skipped: [{ name: 'too narrow', reason: 'narrow' }],
  });
});

it('S5-b4 offers a 29 mm motor to a peer with a wall-derived 28 mm bore', () => {
  const design = tree([{ ...mount('boundary'), outerRadius: 0.015 }, { ...mount('narrow'), outerRadius: 0.01499999 }]);
  design.components[0]!.children![0] = mount('source', 0.029);
  const source = { ...motor, spec: { ...motor.spec, diameter: 0.029 } };
  expect(otherMountPlan(design, { source }, 'source')).toMatchObject({
    targets: [{ id: 'boundary' }], skipped: [{ name: 'narrow', reason: 'narrow' }],
  });
});

it('S5-b4 preserves the rounded 1 mm allowance between different bore classes', () => {
  const design = tree([mount('boundary', 0.03249), mount('outside', 0.03251)]);
  design.components[0]!.children![0] = mount('source', 0.0312);
  const source = { ...motor, spec: { ...motor.spec, diameter: 0.029 } };
  expect(otherMountPlan(design, { source }, 'source')).toMatchObject({
    targets: [{ id: 'boundary' }], skipped: [{ name: 'outside', reason: 'bore' }],
  });
});

it('round 4 restores raw stage reconciliation fields without reverting children or other stages', () => {
  const before = tree([mount('target')]);
  Object.assign(before.components[0]!, { overrideIncludesMotor: 'stale mark',
    statedStageFigures: { motor: 'stale record', launchKg: 10, massKg: 9 } });
  before.components.push({ type: 'stage', id: 'untouched', overrideMass: 3 });
  const after: RocketTree = { ...before, components: [{ ...before.components[0]!,
    overrideMass: 8, overrideCGX: 0.8, overrideSubcomponentsMass: true, overrideSubcomponentsCG: true },
  before.components[1]!] };
  delete after.components[0]!.overrideIncludesMotor;
  delete after.components[0]!.statedStageFigures;
  const changes = otherMountStageChanges(before, after);
  expect(changes.map(c => c.id)).toEqual(['stage']);
  const current = { ...after, components: [{ ...after.components[0]!, nozzleExitDiameter: 0.02,
    children: [mount('new child')] }, { ...after.components[1]!, overrideMass: 4 }] };
  expect(otherMountStagesHold(current, changes)).toBe(true);
  const restored = restoreOtherMountStages(current, changes);
  expect(restored.components[0]).toEqual({ ...before.components[0]!, nozzleExitDiameter: 0.02,
    children: current.components[0]!.children });
  expect(restored.components[1]).toBe(current.components[1]);
  expect(otherMountStagesHold({ ...after, components: [] }, changes)).toBe(false);
});

it('Dec21:BX-11 previews and loads the longest sold D13W delay in place of a C6-5 delay', () => {
  const row = { ...labelMotor('D13W', 'AeroTech', 'peer-d13'), type: 'single-use', delays: '4,7,10', delayAdjustable: false };
  const deck = testMotor(false, 7);
  const fresh = mountMotorFromDb(row, { ...motor.spec, designation: 'D13W', ejectionDelay: 7 }, 7, deck.ignition);
  const old = { ...testMotor(false, 5), label: 'C6-5' };
  expect(otherMountPlan(tree([mount('peer')]), { source: fresh, peer: old }, 'source').targets)
    .toMatchObject([{ id: 'peer', replaces: 'C6-5', loadLabel: 'D13-10W' }]);
  expect(otherMountMotor(fresh, old)).toMatchObject({ label: 'D13-10W', spec: { ejectionDelay: 10 }, meta: { autoDelay: false } });
  expect(otherMountMotor(fresh, testMotor(false, 4)).spec.ejectionDelay).toBe(4);
  expect(otherMountMotor(fresh, testMotor(false, Infinity)).spec.ejectionDelay).toBe(Infinity);
  expect(otherMountMotor(fresh, testMotor(true, 0)).meta.autoDelay).toBe(true);
  expect(otherMountMotor(fresh).spec.ejectionDelay).toBe(7);
  expect(fresh.spec.ejectionDelay).toBe(7);
});

it('Dec21:BX-11 uses the default for an unresolved every-delay reference even when it carries Auto', () => {
  const fresh = { ...motor, spec: { ...motor.spec, ejectionDelay: 2 } };
  const loaded = otherMountMotor(fresh, undefined, { designation: 'old', manufacturer: '',
    diameter: 0.075, length: 0.3, delay: 5, autoDelay: true, rktEveryDelay: true });
  expect(loaded.spec.ejectionDelay).toBe(7);
  expect(loaded.meta.autoDelay).toBe(false);
});

it('Dec21:S13b-4 offers a 38 mm motor to an estimated peer and detects a measured wall', () => {
  const estimated = { ...mount('peer', 0.03664), type: 'bodytube' as const, outerRadius: 0.02032, thickness: 0.002, boreAssumed: true };
  const design = tree([estimated, { ...estimated, id: 'measured', thickness: 0.001, boreAssumed: false }]);
  design.components[0]!.children![0] = { ...estimated, id: 'source' };
  const source = { ...motor, spec: { ...motor.spec, diameter: 0.038 } };
  const motors = { source };
  const pending = otherMountShape(design, 'source');
  const loaded = otherMountShape(design, 'source', 38);
  expect(otherMountPlan(design, motors, 'source').targets).toMatchObject([
    { id: 'peer', boreAssumed: true }, { id: 'measured' },
  ]);
  estimated.boreAssumed = false;
  expect(otherMountPlan(design, motors, 'source').skipped).toMatchObject([{ id: 'peer', reason: 'narrow' }]);
  expect(otherMountShape(design, 'source')).not.toBe(pending);
  expect(otherMountShape(design, 'source', 38)).not.toBe(loaded);
});

it.each([[0.736, 18], [0.98, 24], [1.325, 29], [1.35, 29], [1.535, 35], [1.6, 38], [2.56, 62], [4.5, 111]])(
  'Dec21:S13b-4 matches an estimated %s in tube with a measured %s mm mount, whichever holds the motor', (inches, mm) => {
    // RASAero states the outside diameter; the 2 mm wall is the app's guess.
    const outerRadius = inches * 0.0254 / 2;
    const estimated = { ...mount('estimated', 2 * outerRadius - 0.004), type: 'bodytube' as const, outerRadius, thickness: 0.002, boreAssumed: true };
    const design = tree([estimated]);
    design.components[0]!.children![0] = mount('measured', mm / 1000);
    const picked = { ...motor, spec: { ...motor.spec, diameter: (mm === 35 ? 29 : mm === 62 ? 54 : mm === 111 ? 98 : mm) / 1000 } };
    expect(otherMountPlan(design, { measured: picked }, 'measured').targets.map(t => t.id)).toEqual(['estimated']);
    expect(otherMountPlan(design, { estimated: picked }, 'estimated').targets.map(t => t.id)).toEqual(['measured']);
  });

it.each([[18.7, 13, 'bore'], [18.694, 13.208, 'bore'], [24.7, 18, 'bore'], [24.89, 19.431, 'bore'], [65, 54, 'bore'], [84, 75, 'bore'], [28, 29, 'narrow'], [38, 38, 'narrow']])(
  'Dec21:S13b-4 leaves a tube %s mm across alone beside a %s mm mount (%s): the next size up, or too small for the motor', (outside, mm, reason) => {
    const estimated = { ...mount('estimated', outside / 1000 - 0.004), type: 'bodytube' as const, outerRadius: outside / 2000, thickness: 0.002, boreAssumed: true };
    const design = tree([estimated]);
    design.components[0]!.children![0] = mount('measured', mm / 1000);
    const plan = otherMountPlan(design, { measured: { ...motor, spec: { ...motor.spec, diameter: Math.floor(mm) / 1000 } } }, 'measured');
    expect(plan.targets).toEqual([]);
    expect(plan.skipped).toMatchObject([{ id: 'estimated', reason }]);
  });

it('Dec21:S13b-4 skips a 54 mm motor on an estimated 40.64 mm peer even when both bores are estimated', () => {
  const estimated = { ...mount('peer', 0.03664), type: 'bodytube' as const, outerRadius: 0.02032, thickness: 0.002, boreAssumed: true };
  const design = tree([estimated]);
  design.components[0]!.children![0] = { ...estimated, id: 'source' };
  const source = { ...motor, spec: { ...motor.spec, diameter: 0.054 } };
  const plan = otherMountPlan(design, { source }, 'source');
  expect(plan.targets).toEqual([]);
  expect(plan.skipped).toMatchObject([{ id: 'peer', reason: 'narrow' }]);
});
