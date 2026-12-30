import { describe, expect, it, vi } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { affectsBurningNozzles, affectsNozzleFade, affectsPodsOnlyBase, affectsStrapOnNozzle, nozzleShareKeyOf } from './revisionNozzle.js';
import type { MountMotor } from '../model/design.js';
import { testMotor } from './autoDelay.testSupport.js';
import { withFlownNozzles } from './flownNozzles.js';
import { stageMotors } from './nozzleFollow.js';
import { loadNozzleDb, publishedThroatSync, resetNozzleDbCache } from './nozzleDb.js';
import { MOTOR_DB } from './motorDb.js';
import { nozzleData } from './nozzleData.js';
import { changedSinceRun, describeRunChanges, physicsRevisionsFor, sameFlownDesign, type SimRun } from './simReport.js';
import { physicsKeyOf, provenanceKeyOf } from './designDerivation.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';

const tree = (...children: ComponentNode[]): RocketTree => ({
  name: 'Revision', components: [{ type: 'stage', children }],
});
const mount: ComponentNode = { type: 'innertube', motorMount: true };

it.each([
  ['a published throat', 0.004, true], ['no published throat', null, false], ['an exit as wide as the throat', 0.01, false],
  ['an exit just wider than the throat', 0.0099, true], ['an exit about one and a half throats wide', 0.0067, true],
] as const)('row 203 marks saved flights as changed only where the correction fades: %s', (_, throatM, marked) => {
  const throat = () => throatM;
  const t = tree({ ...mount, id: 'm' });
  Object.assign(t.components[0]!, { id: 'stage', nozzleExitDiameter: 0.01 });
  const motor = { ...testMotor(), meta: { ...testMotor().meta, motorId: 'catalogue' } };
  const assigned: [string, MountMotor][] = [['m', motor]];
  const flown = withFlownNozzles(t, stageMotors(t, assigned), () => 0.01, throat).tree;
  expect(affectsNozzleFade(flown)).toBe(marked);
  expect(physicsRevisionsFor(flown, assigned).includes('nozzle-fade-v17')).toBe(marked);
  const never: [string, MountMotor][] = [['m', { ...motor, ignition: { event: 'never', delay: 0 } }]];
  expect(affectsNozzleFade(withFlownNozzles(t, stageMotors(t, never), () => 0.01, throat).tree)).toBe(false);
});

it('row 203 keys a flight apart when failed nozzle data kept it from fading', async () => {
  const t = tree({ ...mount, id: 'm' });
  Object.assign(t.components[0]!, { id: 'stage', nozzleExitDiameter: 0.01 });
  const assigned: [string, MountMotor][] = [['m', { ...testMotor(), meta: { ...testMotor().meta, motorId: 'catalogue' } }]];
  const load = vi.spyOn(nozzleData, 'load').mockRejectedValue(new Error('offline'));
  try {
    resetNozzleDbCache();
    expect(nozzleShareKeyOf(t, assigned)).toBe('');
    expect(await loadNozzleDb()).toBe('failed');
    expect(nozzleShareKeyOf(t, assigned)).toContain('no-nozzle-data');
    expect(nozzleShareKeyOf(t, [['m', { ...testMotor(), meta: { ...testMotor().meta, motorId: 'ex:own', exMotorId: 'ex:own' } }]])).toBe('');
  } finally {
    load.mockRestore();
    resetNozzleDbCache();
  }
});

it('S7b-b4 matches an outage flight with a typed exit only if the restored database supplies no throat', async () => {
  const t = tree({ ...mount, id: 'm' });
  Object.assign(t.components[0]!, { id: 'stage', nozzleExitDiameter: 0.025 });
  const snapshot = (motorId: string) => {
    const base = testMotor();
    const assigned: [string, MountMotor][] = [['m', { ...base, meta: { ...base.meta, motorId } }]];
    const flown = withFlownNozzles(t, stageMotors(t, assigned), () => null).tree;
    return provenanceKeyOf({ tree: flown, assigned, physicsKey: physicsKeyOf(flown.components), hardwareDeltaKg: 0,
      launch: DEFAULT_CONDITIONS, aero: { aeroMode: 'supersonic', effectiveKbf: true, autoSupersonic: false } });
  };
  const estes = MOTOR_DB.find(m => m.designation === 'C6' && m.manufacturerAbbrev === 'Estes')!;
  resetNozzleDbCache();
  await loadNozzleDb();
  const hasThroat = MOTOR_DB.find(m => (publishedThroatSync(m.motorId) ?? 0) > 0 && publishedThroatSync(m.motorId)! < 0.025)!;
  expect(publishedThroatSync(estes.motorId)).toBeNull();
  resetNozzleDbCache();
  const load = vi.spyOn(nozzleData, 'load').mockRejectedValue(new Error('offline'));
  try {
    expect(await loadNozzleDb()).toBe('failed');
    const noThroatRun = { ...snapshot(estes.motorId), aeroModel: 'supersonic' as const };
    const throatRun = { ...snapshot(hasThroat.motorId), aeroModel: 'supersonic' as const };
    load.mockRestore();
    expect(await loadNozzleDb()).toBe('ready');
    expect(sameFlownDesign(noThroatRun, snapshot(estes.motorId))).toBe(true);
    expect(sameFlownDesign(throatRun, snapshot(hasThroat.motorId))).toBe(false);
  } finally {
    load.mockRestore();
    resetNozzleDbCache();
  }
});

it.each(['typed', 'stated', 'automatic'])('NOZZLE-FAIL-NOTE-1 names the missing nozzle data and keeps a flight made without it valid: %s exit', async kind => {
  const t = tree({ ...mount, id: 'm' });
  Object.assign(t.components[0]!, { id: 'stage', ...(kind === 'typed' ? { nozzleExitDiameter: 0.01 } : {}) });
  const base = testMotor();
  const assigned: [string, MountMotor][] = [['m', { ...base, meta: { ...base.meta, motorId: 'catalogue', ...(kind === 'stated' ? { statedNozzleExitM: 0.01 } : {}) } }]];
  const state = (loaded: boolean, length = 0.5, aeroMode: 'supersonic' | 'classic' = 'supersonic') => {
    const design = structuredClone(t); design.components[0]!['length'] = length;
    const flown = withFlownNozzles(design, stageMotors(design, assigned), () => loaded ? 0.01 : null, () => loaded ? 0.004 : null).tree;
    return provenanceKeyOf({ tree: flown, assigned, physicsKey: physicsKeyOf(flown.components), hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS,
      aero: { aeroMode, effectiveKbf: aeroMode !== 'classic', autoSupersonic: false } });
  };
  const run = (key: ReturnType<typeof state>) => ({ ...key, aeroModel: 'supersonic', rogersKbf: true, nozzleStages: ['stage'],
    physicsRevision: 'nozzle-fade-v17' }) as unknown as SimRun;
  resetNozzleDbCache();
  const before = run(state(true));
  const load = vi.spyOn(nozzleData, 'load').mockRejectedValue(new Error('offline'));
  try {
    expect(await loadNozzleDb()).toBe('failed');
    const missing = state(false);
    expect(describeRunChanges(changedSinceRun(before, missing)!)).toBe('the design (or only its nozzle data, which the app could not load) changed since');
    const now = run(missing);
    // null: this short record has no delay policy, so nothing differs but the match stays unproven.
    expect(changedSinceRun(now, missing)).toBeNull();
    expect(changedSinceRun(now, state(false, 0.6))).toHaveLength(1);
    expect(describeRunChanges([...changedSinceRun(before, missing)!, 'the motor', 'the launch conditions'])).not.toContain(',,');
    // Classic: a typed exit needs no nozzle data, the other two put the published exit or nothing in the key.
    const classic = state(false, 0.5, 'classic');
    expect(classic.nozzleDataMissing ?? false).toBe(kind === 'automatic');
  } finally {
    load.mockRestore();
    resetNozzleDbCache();
  }
});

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
