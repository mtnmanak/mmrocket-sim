import { expect, it } from 'vitest';
import type { MotorSpec, RocketTree } from '@online-openrocket/engine';
import type { MountMotor } from '../model/design.js';
import { ignitionChargeContext, missingIgnitionCharge, motorisedStagesWithNozzle } from '../tree/treeModel.js';
import { stageMotors } from './nozzleFollow.js';
import { withFlownNozzles } from './flownNozzles.js';
import { testMotor } from './autoDelay.testSupport.js';

it.each(['ejectioncharge', 'automatic'] as const)('Dec21:S13a-17-1 keeps the burnout motor exit when the %s mount cannot light', event => {
  const mount = (id: string) => ({ type: 'bodytube' as const, id, motorMount: true });
  const tree: RocketTree = { components: [
    { type: 'stage', id: 'upper', children: [mount('burnout'), mount('charge')] },
    { type: 'stage', id: 'lower', children: [mount('booster')] },
  ] };
  const loaded = testMotor(false, Infinity);
  const motors = [['burnout', { ...loaded, meta: { ...loaded.meta, motorId: 'burnout-motor' }, ignition: { event: 'burnout', delay: 0 } }],
    ['charge', { ...loaded, meta: { ...loaded.meta, motorId: 'charge-motor' }, ignition: { event, delay: 0 } }], ['booster', loaded]] as const;
  const loadout = stageMotors(tree, motors);
  const [upper] = loadout;
  expect(upper?.unlitMotors?.map(m => m.mountId)).toEqual(['charge']);
  const projected = withFlownNozzles(tree, loadout, id => id === 'burnout-motor' ? 0.02 : null);
  expect(projected.tree.components[0]!.nozzleExitDiameter).toBeCloseTo(0.02, 8);
});

it('Dec21:UNLIT-SOURCE-1 follows a chain: a middle motor that stays dark gives the top one no charge', () => {
  const mount = (id: string) => ({ type: 'bodytube' as const, id, motorMount: true });
  const tree: RocketTree = { components: [
    { type: 'stage', id: 'top', children: [mount('own'), mount('charge')] },
    { type: 'stage', id: 'middle', children: [mount('mid')] },
    { type: 'stage', id: 'lower', children: [mount('booster')] },
  ] };
  const motors = (boosterDelay: number) => {
    const loaded = testMotor(false, 5);
    return [['own', { ...loaded, meta: { ...loaded.meta, motorId: 'own-motor' }, ignition: { event: 'launch', delay: 0 } }],
      ['charge', { ...loaded, meta: { ...loaded.meta, motorId: 'charge-motor' }, ignition: { event: 'automatic', delay: 0 } }],
      ['mid', { ...loaded, ignition: { event: 'automatic', delay: 0 } }], ['booster', testMotor(false, boosterDelay)]] as const;
  };
  expect(missingIgnitionCharge(tree, 'mid', 'automatic', motors(Infinity))).toBe('plugged');
  expect(missingIgnitionCharge(tree, 'charge', 'automatic', motors(Infinity))).toBe('empty');
  expect(missingIgnitionCharge(tree, 'charge', 'automatic', motors(5))).toBeUndefined();
  // A plugged booster burns out like any other; a middle motor that never lights does not.
  expect(missingIgnitionCharge(tree, 'mid', 'burnout', motors(Infinity))).toBeUndefined();
  expect(missingIgnitionCharge(tree, 'charge', 'burnout', motors(Infinity))).toBe('no-burnout');
  expect(missingIgnitionCharge(tree, 'charge', 'burnout', motors(5))).toBeUndefined();
  expect(missingIgnitionCharge(tree, 'mid', 'burnout', [])).toBe('no-burnout');
  const loadout = stageMotors(tree, motors(Infinity));
  expect(loadout[0]?.unlitMotors?.map(m => m.mountId)).toEqual(['charge']);
  const projected = withFlownNozzles(tree, loadout, id => id === 'own-motor' ? 0.02 : null);
  expect(projected.tree.components[0]!.nozzleExitDiameter).toBeCloseTo(0.02, 8);
});

it('Dec21:UNLIT-SOURCE-1 ignores a stage without parts, as the kernel does', () => {
  const mount = (id: string) => ({ type: 'bodytube' as const, id, motorMount: true });
  const motor = { ...testMotor(false, 5), ignition: { event: 'automatic' as const, delay: 0 } };
  // "+ Add stage": the new lowest stage is still empty, so the stage above it is the launch stage.
  const added: RocketTree = { components: [{ type: 'stage', id: 'upper', children: [mount('top')] }, { type: 'stage', id: 'new', children: [] }] };
  expect(missingIgnitionCharge(added, 'top', 'automatic', [['top', motor]])).toBeUndefined();
  expect(stageMotors(added, [['top', { ...motor, meta: { ...motor.meta, motorId: 'm' } }]])[0]?.motors.map(m => m.mountId)).toEqual(['top']);
  // Set to wait for a charge, it still waits for ever.
  expect(missingIgnitionCharge(added, 'top', 'ejectioncharge', [['top', motor]])).toBe('empty');
  // An empty stage between two others: the charge of the lowest one never reaches the top.
  const gap: RocketTree = { components: [added.components[0]!, { type: 'stage', id: 'gap', children: [] }, { type: 'stage', id: 'lower', children: [mount('booster')] }] };
  expect(missingIgnitionCharge(gap, 'top', 'automatic', [['top', motor], ['booster', motor]])).toBe('empty');
  // Next to an empty strap-on the kernel skips the early separation, and the charge arrives.
  const lower = { type: 'stage' as const, id: 'lower', separationEvent: 'burnout', separationDelay: 0, children: [mount('booster')] };
  const strap = (children: RocketTree['components']): RocketTree => ({ components: [
    { type: 'stage', id: 'upper', children: [mount('top'), { type: 'parallelstage', id: 'strap', children }] }, lower] });
  expect(missingIgnitionCharge(strap([]), 'top', 'automatic', [['top', motor], ['booster', motor]])).toBeUndefined();
  expect(missingIgnitionCharge(strap([{ type: 'bodytube', id: 'part' }]), 'top', 'automatic', [['top', motor], ['booster', motor]])).toBe('separated');
});

it('Dec21:UNLIT-SOURCE-1 ends on a damaged design whose stages share an id', () => {
  const mount = (id: string) => ({ type: 'bodytube' as const, id, motorMount: true });
  const motor = { ...testMotor(false, 5), ignition: { event: 'ejectioncharge' as const, delay: 0 } };
  for (const components of [
    [{ type: 'stage' as const, id: 's', children: [mount('a')] }, { type: 'stage' as const, id: 's', children: [mount('b')] }],
    [{ type: 'stage' as const, id: 's', children: [{ type: 'parallelstage' as const, id: 's', children: [mount('a')] }, mount('b')] }],
  ]) for (const id of ['a', 'b']) expect(() => missingIgnitionCharge({ components }, id, 'ejectioncharge', [['a', motor], ['b', motor]])).not.toThrow();
});

// A stage asks the stage below, which asks the one below it. Each mount is judged once for a design: the work grows
// with the number of mounts, not with the number of paths down the rocket (3 mounts in each of 12 stages took 0.8 s,
// and nine times that for every two stages more). The tests count readings of a motor's ignition, not milliseconds.
function deepChain(depth: number, perStage: number, event: 'ejectioncharge' | 'burnout' | 'automatic', limit: number) {
  const count = { readings: 0 };
  const plugged = testMotor(false, Infinity);
  const motors: [string, MountMotor][] = [];
  const components = Array.from({ length: depth }, (_, stage) => ({ type: 'stage' as const, id: `stage${stage}`, children: [
    { type: 'bodytube' as const, id: `tube${stage}`, children: Array.from({ length: perStage }, (_, at) => {
      const id = `mount${stage}-${at}`;
      motors.push([id, { ...plugged, meta: { ...plugged.meta, motorId: `motor${stage}-${at}` }, get ignition() {
        if (++count.readings > limit) throw new Error(`the check repeats its work: more than ${limit} readings of an ignition setting`);
        return { event, delay: 0 };
      } } as MountMotor]);
      return { type: 'innertube' as const, id, motorMount: true };
    }) }] }));
  return { tree: { components } as RocketTree, motors, count };
}

it.each([
  ['ejectioncharge', 'empty'], ['burnout', 'no-burnout'], ['automatic', 'empty'],
] as const)('Dec24:CHAIN-COST-1 judges each mount of 40 stages once when every motor waits on %s', (event, answer) => {
  const depth = 40, perStage = 3;
  const { tree, motors, count } = deepChain(depth, perStage, event, 100_000);
  expect(missingIgnitionCharge(tree, 'mount0-0', event, motors)).toBe(answer);
  // One mount is asked; each mount below reads the motors of the stage under it once.
  expect(count.readings).toBeLessThanOrEqual(depth * perStage * perStage);
});

it('Dec24:CHAIN-COST-1 answers for all mounts of a design from one reading', () => {
  const depth = 40, perStage = 3, mounts = depth * perStage;
  const { tree, motors, count } = deepChain(depth, perStage, 'ejectioncharge', 100_000);
  const loadout = stageMotors(tree, motors);
  expect(loadout.reduce((sum, stage) => sum + (stage.unlitMotors?.length ?? 0), 0)).toBe(mounts);
  expect(loadout.reduce((sum, stage) => sum + stage.motors.length, 0)).toBe(0);
  expect(count.readings).toBeLessThanOrEqual(20 * mounts);
  // The shared reading gives the answers of a question asked alone, and is used only for the design it was made for.
  const shared = ignitionChargeContext(tree, motors);
  // In a design of one stage the same mount id has no stage below it; the long design's reading would say "no-burnout".
  const other = deepChain(1, 1, 'burnout', 1_000);
  for (const [id] of motors.slice(0, 12)) {
    expect(missingIgnitionCharge(tree, id, 'ejectioncharge', motors, undefined, shared))
      .toBe(missingIgnitionCharge(tree, id, 'ejectioncharge', motors));
  }
  expect(missingIgnitionCharge(tree, 'mount0-0', 'burnout', motors, undefined, shared)).toBe('no-burnout');
  expect(missingIgnitionCharge(other.tree, 'mount0-0', 'burnout', other.motors, undefined, shared)).toBeUndefined();
});

it('Dec24:CHAIN-COST-1 uses a shared reading only for its own tree, its own motors and its own overrides', () => {
  const mount = (id: string) => ({ type: 'bodytube' as const, id, motorMount: true });
  const tree: RocketTree = { components: [
    { type: 'stage', id: 'top', children: [mount('upper')] }, { type: 'stage', id: 'lower', children: [mount('booster')] }] };
  const lit = { ...testMotor(false, 5), ignition: { event: 'launch' as const, delay: 0 } };
  const motors = [['upper', lit], ['booster', lit]] as const;
  const shared = ignitionChargeContext(tree, motors);
  const ask = (list: Parameters<typeof missingIgnitionCharge>[3] = motors, overrides?: Parameters<typeof missingIgnitionCharge>[4]) =>
    missingIgnitionCharge(tree, 'upper', 'ejectioncharge', list, overrides, shared);
  expect(ask()).toBeUndefined();
  // Each of the three changed alone gives its own answer, not the one of the shared reading.
  expect(ask([['upper', lit]])).toBe('empty');
  expect(ask(motors, { ignitions: { booster: { event: 'never', delay: 0 } }, separations: {} })).toBe('empty');
  expect(missingIgnitionCharge({ components: [tree.components[0]!] }, 'upper', 'ejectioncharge', motors, undefined, shared)).toBeUndefined();
  expect(missingIgnitionCharge({ components: [tree.components[0]!, { type: 'stage', id: 'lower', children: [] }] },
    'upper', 'ejectioncharge', motors, undefined, shared)).toBe('empty');
});

it('Dec24:CHAIN-COST-1 looks only at the motors of the stages that can light a mount', () => {
  // One carrier with 30 mounts and 30 strap-ons under a top stage: every question has 31 source stages.
  const each = 30;
  const mount = (id: string) => ({ type: 'innertube' as const, id, motorMount: true });
  const plugged = { ...testMotor(false, Infinity), ignition: { event: 'ejectioncharge' as const, delay: 0 } };
  const tree: RocketTree = { components: [
    { type: 'stage', id: 'top', children: [{ type: 'bodytube', id: 'tube', children: Array.from({ length: each }, (_, at) => mount(`top${at}`)) }] },
    { type: 'stage', id: 'carrier', children: [{ type: 'bodytube', id: 'core', children: [
      ...Array.from({ length: each }, (_, at) => mount(`core${at}`)),
      ...Array.from({ length: each }, (_, at) => ({ type: 'parallelstage' as const, id: `strap${at}`, children: [mount(`side${at}`)] })),
    ] }] },
  ] };
  const list: [string, MountMotor][] = ['top', 'core', 'side'].flatMap(kind =>
    Array.from({ length: each }, (_, at): [string, MountMotor] => [`${kind}${at}`, plugged as MountMotor]));
  let rows = 0;
  const motors = new Proxy(list, { get: (target, key, receiver) => {
    if (typeof key === 'string' && /^\d+$/.test(key)) rows++;
    return Reflect.get(target, key, receiver) as unknown;
  } });
  const shared = ignitionChargeContext(tree, motors);
  for (const [id] of list) expect(missingIgnitionCharge(tree, id, 'ejectioncharge', motors, undefined, shared), id)
    .toBe(id.startsWith('side') ? undefined : 'empty');
  // The list is read once, when the reading is made. Before, every question read it once for each source stage.
  expect(rows).toBeLessThanOrEqual(2 * list.length);
});

it('Dec21:UNLIT-SOURCE-1 skips a never-igniting source and accepts a source without curve times', () => {
  const tree: RocketTree = { components: [
    { type: 'stage', id: 'upper', children: [{ type: 'bodytube', id: 'charge', motorMount: true }] },
    { type: 'stage', id: 'lower', children: [{ type: 'bodytube', id: 'booster', motorMount: true }] },
  ] };
  const motor = testMotor(false, 5);
  const { times: _times, ...spec } = motor.spec;
  expect(missingIgnitionCharge(tree, 'charge', 'automatic', [['booster', {
    ...motor, ignition: { event: 'never', delay: 0 },
  }]])).toBe('empty');
  expect(missingIgnitionCharge(tree, 'charge', 'automatic', [['booster', {
    ...motor, spec: spec as MotorSpec,
  }]])).toBeUndefined();
});

it.each(['burnout', 'ejectioncharge'] as const)('r3 routes %s from parallel booster to its core, never the reverse', event => {
  const tree: RocketTree = { components: [{ type: 'stage', id: 'core', nozzleExitDiameter: 0.02, children: [
    { type: 'innertube', id: 'cm', motorMount: true },
    { type: 'parallelstage', id: 'strap', nozzleExitDiameter: 0.02, children: [
      { type: 'innertube', id: 'sm', motorMount: true },
    ] },
  ] }, { type: 'stage', id: 'lower' }] };
  const motor = { ...testMotor(false, 5), ignition: { event, delay: 0 } };
  const assigned: [string, typeof motor][] = [['cm', motor], ['sm', motor]];
  const loadout = stageMotors(tree, assigned);
  expect(loadout.find(s => s.stageId === 'strap')?.motors).toEqual([]);
  // The attached booster can supply the trigger to the launch-stage core once it lights.
  tree.components.pop();
  const withLaunchingBooster = [['cm', motor], ['sm', { ...motor, ignition: { event: 'launch', delay: 0 } }]] as const;
  expect(stageMotors(tree, withLaunchingBooster).find(s => s.stageId === 'core')?.motors.map(m => m.mountId)).toEqual(['cm']);
  expect(motorisedStagesWithNozzle(tree, assigned).map(s => s.name)).toEqual(['Stage 1']);
});

it.each(['launch', 'ignition'] as const)('Dec21:S4a-b5 / Dec21:S13a-15-1 excludes a burnout cut off by %s separation', separationEvent => {
  const mount = (id: string) => ({ type: 'bodytube' as const, id, motorMount: true });
  const loaded = testMotor(false, Infinity);
  const burn = loaded.spec.times.at(-1)!;
  const ignitionDelay = 0.25;
  const cutoff = separationEvent === 'launch' ? ignitionDelay + burn : burn;
  const lower = { type: 'stage' as const, id: 'lower', separationEvent: String(separationEvent), separationDelay: cutoff - 0.1, children: [mount('booster')] };
  const tree: RocketTree = { components: [
    { type: 'stage', id: 'upper', children: [mount('live'), mount('dark')] }, lower,
  ] };
  const motors = [
    ['live', { ...loaded, meta: { ...loaded.meta, motorId: 'known-exit' }, ignition: { event: 'launch', delay: 0 } }],
    ['dark', { ...loaded, meta: { ...loaded.meta, motorId: 'unknown-exit' }, ignition: { event: 'burnout', delay: 0 } }],
    ['booster', { ...loaded, ignition: { event: 'launch', delay: ignitionDelay } }],
  ] as const;
  const exitOf = (id: string) => id === 'known-exit' ? 0.02 : null;
  expect.soft(missingIgnitionCharge(tree, 'dark', 'burnout', motors)).toBe('separated');
  const loadout = stageMotors(tree, motors);
  expect.soft(loadout[0]?.unlitMotors?.map(m => m.mountId)).toEqual(['dark']);
  expect(withFlownNozzles(tree, loadout, exitOf).tree.components[0]!.nozzleExitDiameter).toBeCloseTo(0.02, 8);
  lower.separationDelay = cutoff;
  expect(missingIgnitionCharge(tree, 'dark', 'burnout', motors)).toBeUndefined();
  lower.separationEvent = 'burnout';
  expect(missingIgnitionCharge(tree, 'dark', 'burnout', motors)).toBeUndefined();
});

it('Dec21:S4a-b5 uses the first of two launch-clock ignitions to start a stage’s separation delay', () => {
  const mount = (id: string) => ({ type: 'innertube' as const, id, motorMount: true });
  const tree: RocketTree = { components: [
    { type: 'stage', id: 'upper', children: [mount('upper-mount')] },
    { type: 'stage', id: 'lower', separationEvent: 'ignition', separationDelay: 1.5, children: [mount('first'), mount('second')] },
  ] };
  const first = testMotor(false, 5); // Burnout at 2 s.
  const second = { ...first, ignition: { event: 'launch' as const, delay: 1 },
    spec: { ...first.spec, times: [0, 0.5, 1] } }; // Burnout at 2 s too.
  expect(missingIgnitionCharge(tree, 'upper-mount', 'burnout', [['first', first], ['second', second]])).toBe('separated');
});
