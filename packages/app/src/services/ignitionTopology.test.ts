import { expect, it } from 'vitest';
import type { MotorSpec, RocketTree } from '@online-openrocket/engine';
import { missingIgnitionCharge, motorisedStagesWithNozzle } from '../tree/treeModel.js';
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
    { type: 'stage', id: 'top', children: [mount('burnout'), mount('charge')] },
    { type: 'stage', id: 'middle', children: [mount('mid')] },
    { type: 'stage', id: 'lower', children: [mount('booster')] },
  ] };
  const motors = (boosterDelay: number) => {
    const loaded = testMotor(false, 5);
    return [['burnout', { ...loaded, meta: { ...loaded.meta, motorId: 'burnout-motor' }, ignition: { event: 'burnout', delay: 0 } }],
      ['charge', { ...loaded, meta: { ...loaded.meta, motorId: 'charge-motor' }, ignition: { event: 'automatic', delay: 0 } }],
      ['mid', { ...loaded, ignition: { event: 'automatic', delay: 0 } }], ['booster', testMotor(false, boosterDelay)]] as const;
  };
  expect(missingIgnitionCharge(tree, 'mid', 'automatic', motors(Infinity))).toBe('plugged');
  expect(missingIgnitionCharge(tree, 'charge', 'automatic', motors(Infinity))).toBe('empty');
  expect(missingIgnitionCharge(tree, 'charge', 'automatic', motors(5))).toBeUndefined();
  const loadout = stageMotors(tree, motors(Infinity));
  expect(loadout[0]?.unlitMotors?.map(m => m.mountId)).toEqual(['charge']);
  const projected = withFlownNozzles(tree, loadout, id => id === 'burnout-motor' ? 0.02 : null);
  expect(projected.tree.components[0]!.nozzleExitDiameter).toBeCloseTo(0.02, 8);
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
