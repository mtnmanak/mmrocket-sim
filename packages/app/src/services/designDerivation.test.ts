import { describe, expect, it } from 'vitest';
import { testMotor, testResolution } from './autoDelay.testSupport.js';
import type { ComponentNode, MotorSpec, RocketTree } from '@online-openrocket/engine';
import type { MountMotor } from '../model/design.js';
import {
  motorisedStagesWithNozzle, motorMounts, primaryMountOf, stages,
} from '../tree/treeModel.js';
import { kernelNum } from '../tree/kernelDefaults.js';
import { padMassSetKey } from './configSync.js';
import {
  assignedMotorsOf, currentSetKeyOf, deriveLaunchInputs, designBuildInputOf, effectiveSupersonicOf, filePrimaryOf,
  hardwareDeltaKgOf, launchPrimaryOf, legacyPadMassStepOf, mountNamesOf, physicsKeyOf, provenanceKeyOf,
  refusedMountIdsOf, type AeroState, type DesignState,
} from './designDerivation.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import type { OrkMotorRef } from './orkFile.js';
import { reconcileLegacyPadMass, type PadMassText } from './padMassReconcile.js';
import { changedSinceRun, designMatchKeyOf, physicsRevisionsFor, previousAutoDelayRun, previousAutoDelayRuns, recordedPositionKeys, replayMountsForRun, requiresPhysicsRevision, runMatchesDesign, runMatchesReplayDesign, shortHash, storedSimCost, PHYSICS_REVISION, type SimRun } from './simReport.js';
import type { HardwareMassResult } from './hardwareMass.js';
import { withFlownNozzles } from './flownNozzles.js';
import { stageMotors } from './nozzleFollow.js';
import { matchingRecoveryEvents } from './recoveryFlight.js';
import { DEFAULT_PREFS } from '../prefs/preferences.js';
import { effectiveAero } from '../prefs/aeroChoice.js';

/**
 * WHAT A LAUNCH DERIVES BEFORE IT BUILDS (2026-10-01). Each function is the
 * body of one App memo, moved unchanged so the button and the headless Launch
 * (simulateDesign.ts) derive from one copy. Sharing it means a mutation here
 * moves App and the headless run TOGETHER, which the agreement test cannot see
 * — so each one is pinned here against the expression it replaced, on a
 * fixture where getting it wrong shows.
 */

const motor = (designation: string, extra: Partial<MountMotor> = {}): MountMotor => ({
  label: `${designation}-5`,
  spec: { designation } as MotorSpec,
  meta: { label: `${designation}-5`, manufacturer: 'Estes' },
  ignition: { event: 'automatic', delay: 0 },
  ...extra,
});

/** A sustainer over a booster, each with a named mount; the booster's mount unnamed in one variant. */
const TWO_STAGE: RocketTree = {
  name: 'Two stage',
  components: [
    { type: 'stage', id: 'sus', name: 'Sustainer', children: [
      { type: 'bodytube', id: 'bt1', name: 'Upper tube', length: 0.3, children: [
        { type: 'innertube', id: 'm-sus', name: 'Sustainer MMT', motorMount: true },
      ] },
    ] },
    { type: 'stage', id: 'boo', name: 'Booster', children: [
      { type: 'bodytube', id: 'bt2', children: [{ type: 'innertube', id: 'm-boo', motorMount: true }] },
    ] },
  ] as ComponentNode[],
};

it('reads each applicable delay vector once for the Motors history cards', () => {
  const motor = testMotor();
  const assigned: [string, MountMotor][] = Array.from({ length: 32 }, (_, i) => [`mount-${i}`, motor]);
  const tree: RocketTree = { components: [{ type: 'stage', children: assigned.map(([id]) => ({
    type: 'innertube', id, motorMount: true,
  })) }] };
  const current = provenanceKeyOf({
    tree, physicsKey: physicsKeyOf(tree.components), assigned, hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS,
    aero: { aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false },
  });
  const resolution = testResolution(assigned, assigned.map(() => 5));
  let reads = 0;
  const run = { ...current, id: 'newest', positionKeys: undefined,
    get delayResolution() { reads++; return resolution; },
  } as unknown as SimRun;
  const older = { ...run, id: 'older' };
  reads = 0;
  const hints = previousAutoDelayRuns([run, older], current, new Map(current.delayMounts.map(({ mountId, motorIdentity }) => [
    mountId, { motor, motorIdentity },
  ])));
  expect([...hints.values()].map(hint => hint?.id)).toEqual(assigned.map(() => 'newest'));
  expect(reads).toBe(2);
});

it('Dec21:BX-1 keeps new flights current after a reopen with fresh part IDs', () => {
  const motor = testMotor(false, 5);
  const key = (tree: RocketTree, id: string, loaded = motor) => provenanceKeyOf({
    tree, physicsKey: physicsKeyOf(tree.components), assigned: [[id, loaded]],
    hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS,
    aero: { aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false },
  });
  const original = key(TWO_STAGE, 'm-sus');
  const delayResolution = testResolution([['m-sus', motor]], [5]);
  delayResolution.mounts[0]!.mountPath = 'mp1:stage[0]/bodytube[0]/innertube[0]';
  const run = { ...original, delayResolution, delayS: 5, physicsRevision: PHYSICS_REVISION,
    aeroModel: 'classic', rogersKbf: false } as unknown as SimRun;
  const reopened = structuredClone(TWO_STAGE);
  reopened.components[0]!.id = 'fresh-stage';
  reopened.components[0]!.children![0]!.id = 'fresh-body';
  reopened.components[0]!.children![0]!.children![0]!.id = 'fresh-mount';
  expect(runMatchesDesign(run, key(reopened, 'fresh-mount'))).toBe(true);
  expect(runMatchesDesign({ ...run, positionKeys: undefined }, key(reopened, 'fresh-mount'))).toBe(false);
  expect(runMatchesDesign({ ...run, positionKeys: undefined }, original)).toBe(true);
  expect(runMatchesReplayDesign(run, key(reopened, 'fresh-mount'), [['fresh-mount', motor]], 'm-sus', reopened)).toBe(true);
  expect(replayMountsForRun(run, reopened, 'm-sus').primaryMountId).toBe('fresh-mount');
  const recovery = { ...run, recoveryEvents: [{ type: 'BURNOUT' as const, time: 1, motorMountId: 'm-sus' }] };
  expect(matchingRecoveryEvents([recovery], original, () => undefined)).toEqual(recovery.recoveryEvents);
  expect(matchingRecoveryEvents([recovery], key(reopened, 'fresh-mount'), () => undefined)).toBeUndefined();
  expect(changedSinceRun(run, key(reopened, 'fresh-mount', testMotor(false, 7)))).toContain('the motor');
  reopened.components[0]!.children![0]!.length = 0.4;
  expect(changedSinceRun(run, key(reopened, 'fresh-mount'))).toContain('the design');
});

it('Dec21:BX-1 finds stored cost and the previous Auto delay across fresh mount IDs', () => {
  const motor = testMotor();
  const key = (tree: RocketTree, id: string, loaded = motor) => provenanceKeyOf({
    tree, physicsKey: physicsKeyOf(tree.components), assigned: [[id, loaded]], hardwareDeltaKg: 0,
    launch: DEFAULT_CONDITIONS, aero: { aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false },
  });
  const original = key(TWO_STAGE, 'm-sus');
  const delayResolution = testResolution([['m-sus', motor]], [5]);
  delayResolution.mounts[0]!.mountPath = original.mountPaths!.get('m-sus');
  const run = { ...original, delayResolution, execMs: 1300 } as unknown as SimRun;
  const reopened = structuredClone(TWO_STAGE);
  const stage = reopened.components[0]!;
  stage.id = 'fresh-stage';
  const tube = stage.children![0]!;
  tube.id = 'fresh-body';
  tube.children![0]!.id = 'fresh-mount';
  const current = key(reopened, 'fresh-mount');
  const identity = current.delayMounts[0]!.motorIdentity;
  expect(storedSimCost([run], current, 'Two stage')).toEqual({ ms: 1300 });
  expect(previousAutoDelayRun([run], current, 'fresh-mount', motor, identity)?.delayResolution?.mounts)
    .toMatchObject([{ mountId: 'fresh-mount', recommendedDelay: 5 }]);
  const editedMotor = { ...motor, spec: { ...motor.spec, length: 0.11 } };
  const editedMotorKey = key(reopened, 'fresh-mount', editedMotor);
  expect(storedSimCost([run], editedMotorKey, 'Two stage')).toBeNull();
  expect(previousAutoDelayRun([run], editedMotorKey, 'fresh-mount', editedMotor, identity)).toBeUndefined();
  const differentMotor = { ...motor, spec: { ...motor.spec, designation: 'another motor' } };
  const differentMotorKey = key(reopened, 'fresh-mount', differentMotor);
  expect(previousAutoDelayRun([run], differentMotorKey, 'fresh-mount', differentMotor,
    differentMotorKey.delayMounts[0]!.motorIdentity)).toBeUndefined();
  tube.length = 0.4;
  const editedDesign = key(reopened, 'fresh-mount');
  expect(storedSimCost([run], editedDesign, 'Two stage')).toBeNull();
  expect(previousAutoDelayRun([run], editedDesign, 'fresh-mount', motor, identity)).toBeUndefined();
  const legacy = { ...run, positionKeys: undefined };
  expect(previousAutoDelayRun([legacy], original, 'm-sus', motor, identity)?.delayResolution).toBe(delayResolution);
  expect(previousAutoDelayRun([legacy], current, 'fresh-mount', motor, identity)).toBeUndefined();
});

/** One stage with a core mount and a three-pod set, each pod with a mount. */
const PODS: RocketTree = {
  name: 'Pods',
  components: [
    { type: 'stage', id: 's', name: 'Sustainer', children: [
      { type: 'bodytube', id: 'bt', children: [
        { type: 'innertube', id: 'core', motorMount: true },
        { type: 'podset', id: 'pods', instanceCount: 3, children: [
          { type: 'bodytube', id: 'pod-bt', children: [{ type: 'innertube', id: 'pod-mmt', motorMount: true }] },
        ] },
      ] },
    ] },
  ] as ComponentNode[],
};

const AERO: AeroState = { aeroMode: 'classic', effectiveKbf: true, autoSupersonic: false };
const TEXT: PadMassText = { mass: (kg) => `${Math.round(kg * 1000)} g`, motorName: (l) => l.replace(/-\d+$/, '') };

describe('assignedMotorsOf', () => {
  it('keeps only motors whose mount is in the tree, in record order', () => {
    const records = { gone: motor('D12'), 'm-boo': motor('C6'), 'm-sus': motor('B6') };
    expect(assignedMotorsOf(records, motorMounts(TWO_STAGE)))
      .toEqual([['m-boo', records['m-boo']], ['m-sus', records['m-sus']]]);
  });
});

describe('launchPrimaryOf and filePrimaryOf', () => {
  it('the primary is the sustainer’s mount, whichever order the motors were picked in', () => {
    const a = motor('C6');
    const b = motor('B6');
    expect(launchPrimaryOf(TWO_STAGE, [['m-boo', a], ['m-sus', b]])).toBe('m-sus');
    expect(launchPrimaryOf(TWO_STAGE, [['m-sus', b], ['m-boo', a]])).toBe('m-sus');
    expect(launchPrimaryOf(TWO_STAGE, [])).toBeNull();
  });

  it('the FILE’s primary counts an unmatched reference: the sustainer, while the launch primary is the booster', () => {
    const assigned: [string, MountMotor][] = [['m-boo', motor('C6')]];
    const refs = { 'm-sus': { designation: 'K550' } as OrkMotorRef };
    expect(launchPrimaryOf(TWO_STAGE, assigned)).toBe('m-boo');
    expect(filePrimaryOf(TWO_STAGE, assigned, refs)).toBe('m-sus');
    expect(filePrimaryOf(TWO_STAGE, assigned, {})).toBe('m-boo');
  });
});

describe('effectiveSupersonicOf', () => {
  it.each<[AeroState['aeroMode'], boolean, boolean]>([
    ['auto', true, true],
    ['auto', false, false],
    ['supersonic', false, true],
    ['classic', true, false],
    ['hybrid', false, false],
    ['hybrid', true, false],
  ])('%s with Auto upgraded %s flies supersonic: %s', (mode, auto, want) => {
    expect(effectiveSupersonicOf(mode, auto)).toBe(want);
  });
});

describe('physicsKeyOf', () => {
  const base = physicsKeyOf(TWO_STAGE.components);
  const edit = (patch: (n: ComponentNode) => ComponentNode): string => {
    const walk = (ns: ComponentNode[]): ComponentNode[] => ns.map((n) => patch({ ...n, ...(n.children ? { children: walk(n.children) } : {}) }));
    return physicsKeyOf(walk(TWO_STAGE.components));
  };

  it('J23 file-motor browser choices do not invalidate a recorded flight', () => {
    expect(edit(n => ({ ...n, fileMotorIds: ['file-motor'] }))).toBe(base);
  });

  it('r5 bore provenance does not invalidate a recorded flight', () => {
    for (const boreAssumed of [true, false]) expect(edit(n => ({ ...n, boreAssumed }))).toBe(base);
  });

  it('a rename or a colour change keeps the key — a nested child’s name too', () => {
    expect(edit((n) => (n.id === 'bt1' ? { ...n, name: 'Renamed' } : n))).toBe(base);
    expect(edit((n) => (n.id === 'm-sus' ? { ...n, name: 'Renamed mount' } : n))).toBe(base);
    expect(edit((n) => (n.id === 'bt1' ? { ...n, color: '#ff0000' } as ComponentNode : n))).toBe(base);
  });

  it('a length or a motor-mount flag changes it', () => {
    expect(edit((n) => (n.id === 'bt1' ? { ...n, length: 0.31 } : n))).not.toBe(base);
    expect(edit((n) => (n.id === 'm-boo' ? { ...n, motorMount: false } : n))).not.toBe(base);
  });
});

describe('currentSetKeyOf', () => {
  it('is configSync’s key over the ASSIGNED motors, pod instances multiplied — a stale record left out', () => {
    const records = { core: motor('D12'), 'pod-mmt': motor('C6'), stale: motor('E9') };
    const assigned = assignedMotorsOf(records, motorMounts(PODS));
    expect(currentSetKeyOf(PODS, assigned)).toBe(padMassSetKey(PODS, { core: records.core, 'pod-mmt': records['pod-mmt'] }));
    expect(currentSetKeyOf(PODS, assigned)).not.toBe(padMassSetKey(PODS, records));
    // The pod set's three instances are part of the key.
    const one = { ...PODS, components: [{ ...PODS.components[0]!, children: [{ ...PODS.components[0]!.children![0]!, children: [
      PODS.components[0]!.children![0]!.children![0]!,
      { ...PODS.components[0]!.children![0]!.children![1]!, instanceCount: 1 },
    ] }] }] } as RocketTree;
    expect(currentSetKeyOf(one, assigned)).not.toBe(currentSetKeyOf(PODS, assigned));
  });
});

describe('provenanceKeyOf', () => {
  it.each([false, true])('round r2 understands Auto’s Classic stamp and requires real Kbf share evidence (positional %s)', positioned => {
    const tree: RocketTree = { components: [{ type: 'stage', id: 's', nozzleExitDiameter: 0.03,
      children: ['a', 'b'].map(id => ({ type: 'innertube', id, motorMount: true })) }] };
    const assigned: [string, MountMotor][] = ['a', 'b'].map(id => [id, {
      ...testMotor(true, 5), meta: { label: id, motorId: id, autoDelay: true },
    }]);
    const key = (aero: AeroState, otherExit = 0.02) => {
      const flown = withFlownNozzles(tree, stageMotors(tree, assigned), id => id === 'a' ? 0.01 : otherExit).tree;
      return provenanceKeyOf({ tree: flown, assigned, physicsKey: physicsKeyOf(flown.components),
        hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS, aero });
    };
    const storedPreference = { ...DEFAULT_PREFS, aeroModel: 'auto' as const, rogersKbf: false };
    const auto = { ...effectiveAero(storedPreference, null), autoSupersonic: false };
    const classic = { ...AERO, effectiveKbf: false };
    const stored = key(auto);
    const current = key(classic);
    const runFor = (stamp: ReturnType<typeof key>, rogersKbf: boolean) => ({
      designKey: stamp.designKey, positionKeys: positioned ? stamp.positionKeys : undefined,
      conditionsKey: stamp.conditionsKey, motorSetKey: stamp.motorSetKey, motorDataKey: stamp.motorDataKey,
      aeroModel: 'classic', rogersKbf, physicsRevision: PHYSICS_REVISION, nozzleStages: ['s'],
      delayResolution: testResolution(assigned, [5, 5]),
    } as unknown as SimRun);
    const storedClassic = runFor(stored, false);
    expect(stored.designKey).not.toBe(current.designKey);
    expect(changedSinceRun(storedClassic, current) ?? []).not.toContain('the design');
    expect(changedSinceRun(runFor(current, false), stored) ?? []).not.toContain('the design');
    expect(previousAutoDelayRun([storedClassic], current, 'a', assigned[0]![1],
      current.delayMounts[0]!.motorIdentity)).toBeDefined();
    const kbfEqual = runFor(key(AERO, 0.01), true);
    expect(changedSinceRun(kbfEqual, current)).toContain('the design');
    expect(previousAutoDelayRun([kbfEqual], current, 'a', assigned[0]![1],
      current.delayMounts[0]!.motorIdentity)).toBeUndefined();
    // Recovery sizing reads the flight's own burnouts and separations through the same comparison.
    const recoveryEvents = [{ type: 'BURNOUT', time: 1, sourceId: 'a', motorMountId: 'a' }];
    const evidence = (run: SimRun) => ({ ...run, id: 'flown', when: 1, recoveryEvents }) as unknown as SimRun;
    expect(matchingRecoveryEvents([evidence(storedClassic)], current, () => undefined)).toEqual(recoveryEvents);
    expect(matchingRecoveryEvents([evidence(runFor(current, false))], stored, () => undefined)).toEqual(recoveryEvents);
    expect(matchingRecoveryEvents([evidence(kbfEqual)], current, () => undefined)).toBeUndefined();
  });

  /** The same design with the figures stated that the first tree leaves open, as its own saved file states them. */
  const reopenedOf = (tree: RocketTree): RocketTree => {
    const next = structuredClone(tree);
    const visit = (nodes: ComponentNode[]) => { for (const n of nodes) {
      n.id = `fresh-${n.id}`;
      if (n.type === 'innertube') Object.assign(n, { thickness: kernelNum(n, 'thickness') });
      visit(n.children ?? []);
    } };
    visit(next.components);
    return next;
  };

  it.each([
    ['Classic', false, true, ['the aerodynamics model']],
    ['Kbf', true, false, ['the aerodynamics model']],
  ] as const)('Dec26:BX26-1 names only the model for a %s flight of the same design opened from its file', (_what, wasKbf, isKbf, expected) => {
    const tree: RocketTree = { components: [{ type: 'stage', id: 's', nozzleExitDiameter: 0.03,
      children: ['a', 'b'].map(id => ({ type: 'innertube', id, motorMount: true })) }] };
    const loaded: [string, MountMotor][] = ['a', 'b'].map(id => [id, { ...testMotor(false, 5), meta: { label: id, motorId: id } }]);
    const key = (design: RocketTree, prefix: string, effectiveKbf: boolean, otherExit = 0.02) => {
      const assigned = loaded.map(([id, m]): [string, MountMotor] => [prefix + id, m]);
      const flown = withFlownNozzles(design, stageMotors(design, assigned), id => id === 'a' ? 0.01 : otherExit).tree;
      return { assigned, key: provenanceKeyOf({ tree: flown, assigned, physicsKey: physicsKeyOf(flown.components),
        hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS, aero: { ...AERO, effectiveKbf } }) };
    };
    const flight = key(tree, '', wasKbf);
    const delayResolution = testResolution(flight.assigned, [5, 5]);
    for (const mount of delayResolution.mounts) mount.mountPath = flight.key.mountPaths!.get(mount.mountId);
    const run = { ...flight.key, positionKeys: recordedPositionKeys(flight.key), delayResolution, aeroModel: 'classic', rogersKbf: wasKbf,
      physicsRevision: PHYSICS_REVISION, nozzleStages: ['stage'] } as unknown as SimRun;
    const now = key(reopenedOf(tree), 'fresh-', isKbf).key;
    expect(now.positionKeys!.designKey).not.toBe(run.positionKeys!.designKey);
    expect(now.nozzleShareDesignKeys!.positionedOther).not.toBe(run.positionKeys!.designKey);
    expect(changedSinceRun(run, now)).toEqual(expected);
    // Another ratio between the two nozzles is another design for the model that uses it, and only for that one.
    const otherShares = key(reopenedOf(tree), 'fresh-', isKbf, 0.04).key;
    if (!wasKbf) { expect(changedSinceRun(run, otherShares)).toEqual(expected); return; }
    expect(changedSinceRun(run, otherShares)).toContain('the design');
    // Equal nozzles have no shares, and the file does not say what the nozzles are: a Kbf flight of them is no flight of unequal ones.
    const equal = key(tree, '', true, 0.01).key;
    const ofEqual = { ...run, ...equal, positionKeys: recordedPositionKeys(equal) } as SimRun;
    expect(ofEqual.positionKeys!.fileKey).toBe(now.fileKey!(false));
    expect(changedSinceRun(ofEqual, now)).toContain('the design');
  });

  it('Dec26:BX26-1 finds the previous Auto delay and the stored time of a design opened from its file', () => {
    const loaded = testMotor();
    const key = (tree: RocketTree, id: string) => provenanceKeyOf({
      tree, physicsKey: physicsKeyOf(tree.components), assigned: [[id, loaded]], hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS, aero: AERO,
    });
    const original = key(TWO_STAGE, 'm-sus');
    const delayResolution = testResolution([['m-sus', loaded]], [5]);
    delayResolution.mounts[0]!.mountPath = original.mountPaths!.get('m-sus');
    const run = { ...original, positionKeys: recordedPositionKeys(original), delayResolution, execMs: 1300 } as unknown as SimRun;
    const now = key(reopenedOf(TWO_STAGE), 'fresh-m-sus');
    const identity = now.delayMounts[0]!.motorIdentity;
    expect(storedSimCost([run], now, 'Two stage')).toEqual({ ms: 1300 });
    expect(previousAutoDelayRun([run], now, 'fresh-m-sus', loaded, identity)?.delayResolution?.mounts).toMatchObject([{ mountId: 'fresh-m-sus', recommendedDelay: 5 }]);
    const before = { ...run, positionKeys: original.positionKeys } as SimRun;
    expect(storedSimCost([before], now, 'Two stage')).toBeNull();
    expect(previousAutoDelayRun([before], now, 'fresh-m-sus', loaded, identity)).toBeUndefined();
  });

  it.each([false, true])('Dec21:S2-3 compares the stored v0.258 key on the flown model (Kbf %s)', wasKbf => {
    const tree: RocketTree = { components: [{ type: 'stage', id: 's', nozzleExitDiameter: 0.03,
      children: ['a', 'b'].map(id => ({ type: 'innertube', id, motorMount: true })) }] };
    const assigned: [string, MountMotor][] = ['a', 'b'].map(id => [id, {
      ...testMotor(false, 5), meta: { label: id, motorId: id },
    }]);
    const flown = withFlownNozzles(tree, stageMotors(tree, assigned), id => id === 'a' ? 0.01 : 0.02).tree;
    const input = { tree: flown, assigned, physicsKey: physicsKeyOf(flown.components),
      hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS };
    const from = provenanceKeyOf({ ...input, aero: { ...AERO, effectiveKbf: wasKbf } });
    const current = provenanceKeyOf({ ...input, aero: { ...AERO, effectiveKbf: !wasKbf } });
    // A run as v0.258 stored it: these hashes were written down from that version's own code (0a8b03a1), never from today's.
    const recorded = wasKbf ? { designKey: 'q47ps8', positionKey: 'uq1wok' } : { designKey: 'xikqzr', positionKey: '125504u' };
    const run = { designKey: recorded.designKey,
      positionKeys: { designKey: recorded.positionKey, motorDataKey: '1o6ph8i',
        motorSetKey: 'mp1:stage[0]/innertube[0]:/test:5:automatic:0|mp1:stage[0]/innertube[1]:/test:5:automatic:0' },
      conditionsKey: 'latitudeDeg=28.61|launchAltitudeM=0|launchRodAngleDeg=0|launchRodLengthM=1|pressureHPa=|temperatureC=|windAverage=0|windStdDev=0',
      motorSetKey: 'a:/test:5:automatic:0|b:/test:5:automatic:0', motorDataKey: '15xam66', aeroModel: 'classic', rogersKbf: wasKbf,
      physicsRevision: PHYSICS_REVISION, nozzleStages: ['stage'], delayS: 5,
      delayResolution: testResolution(assigned, [5, 5]),
    } as unknown as SimRun;
    expect(from).toMatchObject({ designKey: run.designKey, positionKeys: run.positionKeys, conditionsKey: run.conditionsKey,
      motorSetKey: run.motorSetKey, motorDataKey: run.motorDataKey });
    expect(from.designKey).not.toBe(current.designKey);
    expect(changedSinceRun(run, current)).toEqual(['the aerodynamics model']);
    expect(runMatchesReplayDesign(run, { ...current, effectiveKbf: wasKbf }, assigned, 'a', flown)).toBe(true);
  });
  it('KS2 r3 captures changing published shares without invalidating homogeneous clustered flights', () => {
    const tree: RocketTree = { components: [{ type: 'stage', id: 's', nozzleExitDiameter: 0.03,
      children: ['a', 'b'].map(id => ({ type: 'innertube', id, motorMount: true, cluster: '3-ring' })) }] };
    const assigned: [string, MountMotor][] = ['a', 'b'].map(id => [id, {
      ...testMotor(false, 4), meta: { label: id, motorId: id },
    }]);
    const key = (exits: number[], motors = assigned, design = tree, aero = AERO) => {
      const flown = withFlownNozzles(design, stageMotors(design, motors), id => exits[id === 'a' ? 0 : 1]!).tree;
      return provenanceKeyOf({ tree: flown, assigned: motors, physicsKey: physicsKeyOf(flown.components),
        hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS, aero });
    };
    const before = key([0.01, 0.02]);
    const after = key([0.02, 0.01]);
    expect(after.designKey).not.toBe(before.designKey);
    expect(key([0.02, 0.04]).designKey).toBe(before.designKey); // Only relative area matters.
    const legacy = (motors: [string, MountMotor][], design = tree) => designMatchKeyOf({
      physicsKey: physicsKeyOf(design.components), assigned: motors, hardwareDeltaKg: 0,
      launch: DEFAULT_CONDITIONS, ...AERO, hasNozzle: true,
    }).designKey;
    expect(key([0.01, 0.01]).designKey).toBe(legacy(assigned));
    expect(key([0.01, 0.02], assigned.slice(0, 1)).designKey).toBe(legacy(assigned.slice(0, 1)));
    const classic = { ...AERO, effectiveKbf: false };
    expect(key([0.01, 0.02], assigned, tree, classic).designKey).toBe(legacy(assigned));
    const off = { components: [{ ...tree.components[0]!, nozzleExitDiameter: 0 }] };
    expect(key([0.01, 0.02], assigned, off).designKey).toBe(legacy(assigned, off));
    // Automatic magnitudes can stay equal while published exits exchange mounts.
    const automatic = { components: [{ ...tree.components[0]!, nozzleExitDiameter: undefined }] };
    expect(key([0.01, 0.02], assigned, automatic).designKey)
      .not.toBe(key([0.02, 0.01], assigned, automatic).designKey);
  });
  it('KS2 r3b: the nozzle-share key does not depend on assignment order (never-lit motors included)', () => {
    const tree: RocketTree = { components: [{ type: 'stage', id: 's', nozzleExitDiameter: 0.03,
      children: ['a', 'b', 'c'].map(id => ({ type: 'innertube', id, motorMount: true })) }] };
    const exits: Record<string, number> = { a: 0.01, b: 0.02, c: 0.03 };
    const motor = (id: string): [string, MountMotor] => [id, { ...testMotor(false, 4), meta: { label: id, motorId: id },
      ...(id === 'a' ? {} : { ignition: { event: 'never', delay: 0 } }) } as MountMotor];
    const key = (order: string[]) => {
      const motors = order.map(motor);
      const flown = withFlownNozzles(tree, stageMotors(tree, motors), id => exits[id]!).tree;
      return provenanceKeyOf({ tree: flown, assigned: motors, physicsKey: physicsKeyOf(flown.components),
        hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS, aero: AERO }).designKey;
    };
    expect(key(['a', 'c', 'b'])).toBe(key(['a', 'b', 'c']));
    expect(key(['c', 'b', 'a'])).toBe(key(['a', 'b', 'c']));
  });
  it('S7b-2 passes only installed assignments to nozzle revision provenance', () => {
    const tree: RocketTree = { components: [{ type: 'stage', nozzleExitDiameter: 0.02, children: [
      { type: 'podset', instanceCount: 3, children: [{ type: 'innertube', id: 'a', motorMount: true }] },
      { type: 'innertube', id: 'b', motorMount: true },
    ] }] };
    const assigned: [string, MountMotor][] = [['a', motor('A')], ['b', motor('B')]];
    const input = { physicsKey: 'same', tree, assigned, hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS,
      aero: { aeroMode: 'classic' as const, effectiveKbf: true, autoSupersonic: false } };
    const affected = (a: Parameters<typeof provenanceKeyOf>[0]) =>
      provenanceKeyOf(a).physicsRevisions?.includes('burning-motor-nozzle-share-v9');
    expect(affected(input)).toBe(true);
    expect(affected({ ...input, assigned: assigned.slice(0, 1) })).toBe(false);
    expect(affected({ ...input, refusedMountIds: ['b'] })).toBe(false);
    expect(affected({ ...input, assigned: [assigned[0]!, ['b', { ...motor('B'), ignition: { event: 'unknown' as never, delay: 0 } }]] })).toBe(false);
    expect(affected({ ...input, assigned: [assigned[0]!, ['b', { ...motor('B'), ignition: { event: 'never', delay: 0 } }]] })).toBe(true);
  });
  it.each([4, 1])('S7b-g2 invalidates old equal-exit runs across automatic and typed with %s firing copies', firingCopies => {
    const raw: RocketTree = { components: [{ type: 'stage', id: 'stage', children: [
      { type: 'podset', id: 'ring', instanceCount: firingCopies, children: [
        { type: 'innertube', id: 'lit', motorMount: true },
      ] },
      { type: 'innertube', id: 'unlit', motorMount: true },
    ] }] };
    const assigned: [string, MountMotor][] = [['lit', testMotor(false, 5)],
      ['unlit', { ...testMotor(false, 5), ignition: { event: 'never', delay: 0 } }]];
    const build = () => withFlownNozzles(raw, stageMotors(raw, assigned), () => 0.01).tree;
    const key = (tree: RocketTree) => provenanceKeyOf({ tree, assigned, physicsKey: physicsKeyOf(tree.components),
      hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS, aero: AERO });
    const automatic = build();
    raw.components[0]!['nozzleExitDiameter'] = Math.sqrt(firingCopies) * 0.01;
    const typed = build();
    expect(automatic.components[0]!['nozzleExitDiameter']).toBe(typed.components[0]!['nozzleExitDiameter']);
    const oldDesignKey = shortHash(physicsKeyOf(automatic.components));
    expect(oldDesignKey).toBe(shortHash(physicsKeyOf(typed.components)));
    expect(key(automatic).designKey).not.toBe(key(typed).designKey);
    const [flown, changed] = firingCopies === 4 ? [automatic, typed] : [typed, automatic];
    const run = { ...key(flown), aeroModel: 'classic', rogersKbf: true, physicsRevision: PHYSICS_REVISION,
      nozzleStages: ['stage'], delayResolution: testResolution(assigned, [5, 5]),
    } as unknown as SimRun;
    const oldRun = JSON.parse(JSON.stringify({ ...run, designKey: oldDesignKey, positionKeys: undefined })) as SimRun;
    expect(changedSinceRun(run, key(flown))).toEqual([]);
    expect(changedSinceRun(oldRun, key(changed))).toEqual(['the design']);
    expect(runMatchesDesign(oldRun, key(changed))).toBe(false);
  });
  it('R7: compares only installed delay policies while retaining refused motors in the persisted key', () => {
    const assigned: [string, MountMotor][] = [['m-sus', testMotor()], ['m-boo', testMotor(false, 5)]];
    const input: Parameters<typeof provenanceKeyOf>[0] = {
      physicsKey: physicsKeyOf(TWO_STAGE.components), tree: TWO_STAGE, assigned,
      refusedMountIds: ['m-boo'], hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS,
      aero: { aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false },
    };
    const key = provenanceKeyOf(input);
    const run = { ...key, aeroModel: 'classic', rogersKbf: false,
      delayResolution: testResolution([assigned[0]!], [7]),
    } as unknown as SimRun;
    expect(key.motorSetKey).toContain('m-boo:');
    expect(changedSinceRun(run, key)).toEqual([]);
    expect(runMatchesDesign(run, key)).toBe(true);
    const changed = provenanceKeyOf({ ...input, assigned: [assigned[0]!, ['m-boo', testMotor(true, 5)]] });
    expect(changed.motorSetKey).toBe(key.motorSetKey);
    expect(changedSinceRun(run, changed)).toBeNull();
    expect(runMatchesDesign(run, changed)).toBe(false);
  });

  it('keeps the v0.290 Auto comparison for a mount that now flies at a provisional delay', () => {
    const sustainer = testMotor(true, 5);
    const assigned: [string, MountMotor][] = [['m-sus', sustainer], ['m-boo', testMotor(false, Infinity)]];
    const key = provenanceKeyOf({
      tree: TWO_STAGE, physicsKey: physicsKeyOf(TWO_STAGE.components), assigned, hardwareDeltaKg: 0,
      launch: DEFAULT_CONDITIONS, aero: { aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false },
    });
    const legacy = { ...key, aeroModel: 'classic', rogersKbf: false, appVersion: '0.290',
      physicsRevision: PHYSICS_REVISION, delayResolution: testResolution(assigned, [7, Infinity]) } as unknown as SimRun;
    const modern = { ...legacy, appVersion: '0.291',
      delayResolution: testResolution([['m-sus', testMotor(false, 5)], assigned[1]!], [5, Infinity]) };
    expect(changedSinceRun(legacy, key)).toEqual([]);
    expect(changedSinceRun(modern, key)).toEqual([]);
    expect(changedSinceRun({ ...legacy, appVersion: modern.appVersion }, key)).toEqual(['the motor delay policy']);
  });

  const withNozzle = (stageId: string): RocketTree => ({
    ...TWO_STAGE,
    components: TWO_STAGE.components.map((s) => (s.id === stageId ? { ...s, nozzleExitDiameter: 0.02 } : s)),
  });
  const handMade = (tree: RocketTree, assigned: [string, MountMotor][]) => designMatchKeyOf({
    physicsKey: physicsKeyOf(tree.components), assigned, hardwareDeltaKg: 0.02, launch: DEFAULT_CONDITIONS,
    tree, positionPhysicsKey: physicsKeyOf(tree.components, false),
    aeroMode: 'auto', effectiveKbf: false, autoSupersonic: true,
    hasNozzle: motorisedStagesWithNozzle(tree, assigned).length > 0,
    requiresPhysicsRevision: requiresPhysicsRevision(tree),
    physicsRevisions: physicsRevisionsFor(tree, assigned),
  });
  const of = (tree: RocketTree, assigned: [string, MountMotor][]) => provenanceKeyOf({
    physicsKey: physicsKeyOf(tree.components), tree, assigned, hardwareDeltaKg: 0.02, launch: DEFAULT_CONDITIONS,
    aero: { aeroMode: 'auto', effectiveKbf: false, autoSupersonic: true },
  });

  /** Without the key of the saved file, which is made on demand (Dec26:BX26-1). */
  const plain = ({ fileKey, ...key }: ReturnType<typeof of>) => {
    expect(fileKey).toBeTypeOf('function');
    return key;
  };

  it('is designMatchKeyOf, hand-assembled, with no nozzle', () => {
    const assigned: [string, MountMotor][] = [['m-sus', motor('C6')]];
    expect(plain(of(TWO_STAGE, assigned))).toStrictEqual(handMade(TWO_STAGE, assigned));
    expect(of(TWO_STAGE, assigned).hasNozzle).toBe(false);
  });

  it('S13a-9-4 requires motor-order replay evidence only when both mounts are loaded', () => {
    const installed = of(TWO_STAGE, [['m-sus', motor('C6')], ['m-boo', motor('B6')]]);
    const single = of(TWO_STAGE, [['m-sus', motor('C6')]]);
    expect(installed.physicsRevisions).toContain('motor-recovery-order-v7a');
    expect(single.physicsRevisions).not.toContain('motor-recovery-order-v7a');
  });

  it('a nozzle on a MOTORISED stage counts; one on a stage with no motor does not', () => {
    const assigned: [string, MountMotor][] = [['m-sus', motor('C6')]];
    expect(of(withNozzle('sus'), assigned).hasNozzle).toBe(true);
    expect(plain(of(withNozzle('sus'), assigned))).toStrictEqual(handMade(withNozzle('sus'), assigned));
    expect(of(withNozzle('boo'), assigned).hasNozzle).toBe(false);
    expect(plain(of(withNozzle('boo'), assigned))).toStrictEqual(handMade(withNozzle('boo'), assigned));
  });
});

describe('the small ones', () => {
  it('designBuildInputOf passes every term through, the measured dry mass null or a number', () => {
    const assigned: [string, MountMotor][] = [['m-sus', motor('C6')]];
    const common = { tree: TWO_STAGE, assigned, effectiveKbf: false, effectiveSupersonic: true, primaryMountId: 'm-sus', currentSetKey: 'k' };
    expect(designBuildInputOf({ ...common, measuredDryMassKg: null })).toStrictEqual({
      tree: TWO_STAGE, assigned, kbf: false, supersonic: true, measuredDryMassKg: null, primaryMountId: 'm-sus', currentSetKey: 'k',
    });
    expect(designBuildInputOf({ ...common, measuredDryMassKg: 0.42 }).measuredDryMassKg).toBe(0.42);
  });

  it('hardwareDeltaKgOf is the delta only when the build carries hardware', () => {
    const ok = { state: 'ok', deltaKg: 0.02 } as HardwareMassResult;
    expect(hardwareDeltaKgOf({ hardware: ok })).toBe(0.02);
    expect(hardwareDeltaKgOf({ hardware: { state: 'none', why: 'no-pad-mass' } as HardwareMassResult })).toBe(0);
    expect(hardwareDeltaKgOf({ hardware: { state: 'stale-set', deltaKg: 0.02 } as unknown as HardwareMassResult })).toBe(0);
    expect(hardwareDeltaKgOf(null)).toBe(0);
  });

  it('refusedMountIdsOf names the refused mounts in order', () => {
    expect(refusedMountIdsOf([{ mountId: 'a' }, { mountId: 'b' }])).toEqual(['a', 'b']);
  });

  it('mountNamesOf names an unnamed mount "Motor mount", never by its id', () => {
    expect(mountNamesOf(motorMounts(TWO_STAGE))).toEqual({ 'm-sus': 'Sustainer MMT', 'm-boo': 'Motor mount' });
  });
});

describe('deriveLaunchInputs', () => {
  it('is the functions above composed — one assertion per field, a removed mount’s record included', () => {
    const state: DesignState = {
      tree: TWO_STAGE,
      mountMotors: { 'm-boo': motor('C6'), removed: motor('D12') },
      launch: DEFAULT_CONDITIONS,
      measured: { massKg: null, cgM: null },
      savedConfigs: [],
      activeConfigId: null,
      unmatchedRefs: { 'm-sus': { designation: 'K550' } as OrkMotorRef },
    };
    const aero: AeroState = { aeroMode: 'auto', effectiveKbf: true, autoSupersonic: true };
    const d = deriveLaunchInputs(state, aero);
    const mounts = motorMounts(TWO_STAGE);
    const assigned = assignedMotorsOf(state.mountMotors, mounts);
    expect(d.mounts).toEqual(mounts);
    expect(d.stageList).toEqual(stages(TWO_STAGE));
    expect(d.assigned).toEqual(assigned);
    expect(d.primaryMountId).toBe(primaryMountOf(TWO_STAGE, ['m-boo']));
    expect(d.filePrimaryMountId).toBe('m-sus');
    expect(d.currentSetKey).toBe(currentSetKeyOf(TWO_STAGE, assigned));
    expect(d.effectiveSupersonic).toBe(true);
    expect(d.physicsKey).toBe(physicsKeyOf(TWO_STAGE.components));
    // No unmatched references at all reads as none.
    expect(deriveLaunchInputs({ ...state, unmatchedRefs: undefined }, AERO).filePrimaryMountId).toBe('m-boo');
  });
});

describe('legacyPadMassStepOf', () => {
  it('hands reconcileLegacyPadMass the FILE’s primary and the launch primary apart — so the drop branch is reachable', () => {
    const state = {
      tree: TWO_STAGE,
      mountMotors: { 'm-boo': motor('C6', { padMassKg: 0.3, padMassWeighedWith: 'legacy' }) },
      unmatchedRefs: { 'm-sus': { designation: 'K550' } as OrkMotorRef },
    };
    const derived = { primaryMountId: 'm-boo', filePrimaryMountId: 'm-sus', currentSetKey: 'k' };
    const hardware = { state: 'ok', deltaKg: 0.01 } as HardwareMassResult;
    const step = legacyPadMassStepOf({ state, derived, hardware, text: TEXT });
    expect(step?.kind).toBe('drop');
    expect(step).toStrictEqual(reconcileLegacyPadMass({
      hardware, primaryMountId: 'm-boo', filePrimaryMountId: 'm-sus', motors: state.mountMotors,
      unmatchedRefs: state.unmatchedRefs, tree: TWO_STAGE, currentSetKey: 'k', text: TEXT,
    }));
    // The same record with the file's primary loaded is re-keyed instead.
    expect(legacyPadMassStepOf({ state, derived: { ...derived, filePrimaryMountId: 'm-boo' }, hardware, text: TEXT })?.kind)
      .toBe('rekey');
  });
});
