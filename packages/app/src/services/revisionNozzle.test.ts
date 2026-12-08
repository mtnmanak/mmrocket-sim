import { describe, expect, it } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { affectsBurningNozzles, affectsPodsOnlyBase, affectsStrapOnNozzle, nozzleShareKeyOf } from './revisionNozzle.js';
import type { MountMotor } from '../model/design.js';
import { testMotor } from './autoDelay.testSupport.js';
import { withFlownNozzles } from './flownNozzles.js';
import { stageMotors } from './nozzleFollow.js';

const tree = (...children: ComponentNode[]): RocketTree => ({
  name: 'Revision', components: [{ type: 'stage', children }],
});
const mount: ComponentNode = { type: 'innertube', motorMount: true };

describe('nozzle revision predicates (tree only)', () => {
  it('S7b-g10 counts only the installed mounts belonging to the stage with the positive exit', () => {
    const core = { ...mount, id: 'core' };
    const booster = { type: 'parallelstage', id: 'booster', nozzleExitDiameter: 0.02, children: [
      { ...mount, id: 'inner' }, { ...mount, id: 'outer' }, { ...mount, id: 'spare', motorMount: false },
    ] } satisfies ComponentNode;
    const t = tree(core, { type: 'bodytube', children: [booster] });
    t.components[0]!['nozzleExitDiameter'] = 0.03;
    expect(affectsBurningNozzles(t, new Set(['core', 'inner', 'spare']))).toBe(false);
    expect(affectsBurningNozzles(t, new Set(['inner', 'outer']))).toBe(true);
    booster.nozzleExitDiameter = 0;
    expect(affectsBurningNozzles(t)).toBe(false);
  });

  it.each([1, 4])('S7b-g10 r3 distinguishes equal automatic and typed exits and sorts unlit mounts (%s firing copies)', copies => {
    const t = tree({ type: 'podset', id: 'pods', instanceCount: copies, children: [{ ...mount, id: 'lit' }] },
      { ...mount, id: 'unlit-a' }, { ...mount, id: 'unlit-b' });
    const stage = t.components[0]!;
    stage.id = 'stage';
    const unlit: MountMotor = {
      ...testMotor(), ignition: { event: 'never', delay: 0 },
    };
    const assigned: [string, MountMotor][] = [['lit', testMotor()], ['unlit-b', unlit], ['unlit-a', unlit]];
    const resolve = () => withFlownNozzles(t, stageMotors(t, assigned), () => 0.01).tree;
    const automatic = resolve();
    stage['nozzleExitDiameter'] = automatic.components[0]!['nozzleExitDiameter'];
    const typed = resolve();
    expect(typed.components[0]!['nozzleExitDiameter']).toBeCloseTo(Math.sqrt(copies) * 0.01, 12);
    expect(nozzleShareKeyOf(automatic, assigned)).not.toBe(nozzleShareKeyOf(typed, assigned));
    expect(nozzleShareKeyOf(typed, assigned)).toBe(nozzleShareKeyOf(typed, [...assigned].reverse()));
  });

  it('finds a nested strap-on exit or owned mount, even empty, OFF or never separating', () => {
    for (const detail of [{ nozzleExitDiameter: 0.02 }, { nozzleExitDiameter: 0, children: [mount] }]) {
      expect(affectsStrapOnNozzle(tree({ type: 'bodytube', children: [{
        type: 'parallelstage', separationEvent: 'never', ...detail,
      }] }))).toBe(true);
    }
    for (const d of [undefined, 0, -1, NaN, Infinity]) {
      expect(affectsStrapOnNozzle(tree({ type: 'parallelstage', nozzleExitDiameter: d }))).toBe(false);
    }
    expect(affectsStrapOnNozzle(tree(mount))).toBe(false);
    expect(affectsStrapOnNozzle(tree({ type: 'podset', children: [mount] }))).toBe(false);
    expect(affectsStrapOnNozzle(tree({ type: 'parallelstage', children: [
      { type: 'bodytube', motorMount: false },
    ] }))).toBe(false);
  });

  it('finds pod mounts on serial or parallel stages, including mixed loadouts', () => {
    const pod: ComponentNode = { type: 'podset', children: [{ type: 'bodytube', children: [mount] }] };
    expect(affectsPodsOnlyBase(tree(pod, mount))).toBe(true);
    expect(affectsPodsOnlyBase(tree({ type: 'parallelstage', children: [pod] }))).toBe(true);
    expect(affectsPodsOnlyBase(tree(mount))).toBe(false);
    expect(affectsPodsOnlyBase(tree({ type: 'podset', children: [{ type: 'bodytube' }] }))).toBe(false);
    // The outer pod is not a pod line of the nested parallel stage's core motor.
    expect(affectsPodsOnlyBase(tree({ type: 'podset', children: [
      { type: 'parallelstage', children: [mount] },
    ] }))).toBe(false);
  });
});
