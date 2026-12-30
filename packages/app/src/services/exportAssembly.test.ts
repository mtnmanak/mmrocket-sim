// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OrkRocket, resetEngine, type ComponentNode } from '@online-openrocket/engine';
import { engineTree, motorMounts } from '../tree/treeModel.js';
import type { FlightTree, SavedConfig } from '../model/design.js';
import { testMotor, testResolution } from './autoDelay.testSupport.js';
import { prepareOrkExport, exportConfigs, exportMotorsMap, flightExportInput, type ExportHardwareCache } from './exportAssembly.js';
import * as designBuild from './buildDesign.js';
import * as dirtyState from './dirtyState.js';
import { DEFAULT_CONDITIONS, DEFAULT_TIME_STEP_S } from './launchConditions.js';
import { physicsKeyOf, provenanceKeyOf } from './designDerivation.js';
import { flightDataForExport, flownAutoDelays } from './orkFlightData.js';
import { withFlownNozzles } from './flownNozzles.js';
import { stageMotors } from './nozzleFollow.js';
import { PHYSICS_REVISION, motorDataKeyOf, recordedPositionKeys, type SimRun } from './simReport.js';
import { addExMotors, deleteExMotor, exToMotorSpec, parseEng } from './exMotors.js';
import { acknowledge } from './warningAck.js';
import { exportOrk, importOrk, orkNozzleInheritance } from './orkFile.js';
import { editedConfigNozzles } from './configSync.js';
import { planConfigSwitch } from './importApply.js';
import { matchImportedMotor } from './motorMatch.js';
import { bundledOnlyFetchSpec } from './thrustcurve.js';

const motor = testMotor(true, 4);
const tree: FlightTree = { name: 'Layers', ignitionDefaults: { a: { event: 'launch', delay: 2 } }, components: [
  { type: 'stage', id: 's', separationEvent: 'never', children: [
    { type: 'innertube', id: 'a', motorMount: true }, { type: 'innertube', id: 'b', motorMount: true },
    { type: 'parachute', id: 'chute', deployEvent: 'apogee', deployAltitude: 100, deployDelay: 0 },
  ] },
] };
const treeWithBody: FlightTree = { ...tree, components: [{ ...tree.components[0]!, children: [{
  type: 'bodytube', id: 'body', length: 0.5, outerRadius: 0.05, thickness: 0.002,
  children: tree.components[0]!.children,
}] }] };
const config = (over: Partial<SavedConfig> = {}): SavedConfig => ({ id: 'A', name: 'A', isDefault: true, motors: { a: motor }, ...over });
const exLibrary = () => [];
afterEach(() => resetEngine());

it('Dec21:S1a-b8 skips the identity library for captured motors and reads it once for legacy copies', () => {
  const ex = parseEng('X99 18 70 5 0.020 0.040 ACME\n 0 0\n 0.1 99\n 1 0')[0]!;
  const { exDefinition: _embedded, ...legacy } = exToMotorSpec(ex, 5);
  const lib = vi.fn(() => [{ ...ex, delays: '9' }]);
  const copies = (captured: boolean) => Array.from({ length: 50 }, (_, i) => config({
    id: `copy-${i}`, motors: { a: { ...motor, spec: captured ? exToMotorSpec(ex, 5) : legacy,
      meta: { ...motor.meta, manufacturer: 'EX', exMotorId: ex.motorId, availableDelays: undefined } } },
  }));
  const embedded = exportConfigs(copies(true), tree, lib);
  expect(lib).not.toHaveBeenCalled();
  expect(embedded.map(c => c.motors.a?.exDelays)).toEqual(Array(50).fill('5'));
  const resolved = exportConfigs(copies(false), tree, lib);
  expect(lib).toHaveBeenCalledOnce();
  expect(resolved.map(c => c.motors.a?.exDelays)).toEqual(Array(50).fill('9'));
  lib.mockClear();
  const savedConfigs = copies(false);
  const active = savedConfigs[0]!;
  const { design } = prepareOrkExport({
    snapshot: { tree, launch: DEFAULT_CONDITIONS, activeConfigId: active.id, savedConfigs, mountMotors: active.motors,
      measured: { massKg: null, cgM: null }, detachedOverrides: {} },
    assigned: Object.entries(active.motors), unmatchedRefs: {}, exLibrary: lib, flown: {}, flightData: {},
  });
  expect(lib).toHaveBeenCalledOnce();
  expect(design.motors?.a?.exDelays).toBe('9');
  expect(design.configs?.map(c => c.motors.a?.exDelays)).toEqual(Array(50).fill('9'));
});

it('Dec21:S1a-b8 looks up delays when the captured EX delay string is empty', () => {
  const ex = parseEng('X99 18 70 5 0.020 0.040 ACME\n 0 0\n 0.1 99\n 1 0')[0]!;
  const spec = exToMotorSpec({ ...ex, delays: '' }, 5);
  expect(spec.exDefinition?.delays).toBe('');
  const lib = vi.fn(() => [{ ...ex, delays: 'P' }]);
  const owner = config({ motors: { a: { ...motor, spec,
    meta: { ...motor.meta, manufacturer: 'EX', exMotorId: ex.motorId, availableDelays: undefined },
  } } });
  const [exported] = exportConfigs([owner], tree, lib);
  expect(exported?.motors.a?.exDelays).toBe('P');
  expect(lib).toHaveBeenCalledOnce();
});

describe('Dec21:BX-1 ORK export after reopening', () => {
  const file = exportOrk({ name: 'Layers', tree: {
    ...treeWithBody, components: [{ ...treeWithBody.components[0]!, children: [
      { ...treeWithBody.components[0]!.children![0]!, children: [
        ...treeWithBody.components[0]!.children![0]!.children!, { type: 'launchlug', length: 0.03 },
      ] },
    ] }],
  } });
  const classic = { aeroMode: 'classic' as const, effectiveKbf: false, autoSupersonic: false };
  const assemble = (opened = importOrk(file).tree, loaded = testMotor(true, 9), active = 'A',
    slot = 0, launch = DEFAULT_CONDITIONS, aero: { aeroMode: 'classic'; effectiveKbf: boolean; autoSupersonic: boolean } = classic,
    refusedMotor?: ReturnType<typeof testMotor>, otherNozzle?: number) => {
    const mounts = motorMounts(opened);
    const id = mounts[slot]!.id!;
    const owner = config({ motors: { [id]: loaded, ...(refusedMotor ? { [mounts[1]!.id!]: refusedMotor } : {}) } });
    const alternative = testMotor(false, 3);
    if (otherNozzle !== undefined) alternative.spec.designation = 'Different motor';
    const other = config({ id: 'B', motors: { [id]: alternative },
      ...(otherNozzle === undefined ? {} : { nozzles: { [opened.components[0]!.id!]: otherNozzle } }) });
    const mountMotors = active === 'A' ? owner.motors : other.motors;
    const assigned = Object.entries(mountMotors);
    const refusedMountIds = active === 'A' && refusedMotor ? [mounts[1]!.id!] : undefined;
    const input = flightExportInput({ tree: opened, runs: [], savedConfigs: [owner, other], activeConfigId: active,
      assigned, mountMotors, mounts, refusedMountIds, detachedOverrides: {}, hardwareDeltaKg: 0, launch, ...aero,
      provenanceKey: provenanceKeyOf({ tree: opened, physicsKey: physicsKeyOf(opened.components), assigned,
        refusedMountIds, hardwareDeltaKg: 0, launch, aero }) });
    return { input, id };
  };
  const record = (original: ReturnType<typeof assemble>, loaded: ReturnType<typeof testMotor>, delay: number, refused?: string) => {
    const { input, id } = original;
    const owner = input.configurationState!('A', refused ? [refused] : undefined);
    const resolution = testResolution([[id, loaded]], [delay]);
    resolution.mounts[0]!.mountPath = owner.mountPaths?.get(id);
    return { ...owner, id: 'flight', flightConfigId: 'A', conditionsKey: input.conditionsKey, aeroModel: 'classic',
      rogersKbf: false, physicsRevision: PHYSICS_REVISION, maxAltitude: 123, delayResolution: resolution } as unknown as SimRun;
  };
  const write = ({ input, id }: ReturnType<typeof assemble>, run: SimRun) => {
    const state = { ...input, runs: [run] };
    const flown = flownAutoDelays(state);
    const configs = exportConfigs(state.savedConfigs, input.tree as FlightTree, exLibrary, flown);
    const xml = exportOrk({ name: 'Layers', tree: input.tree!, configs, launch: DEFAULT_CONDITIONS,
      motors: configs.find(c => c.id === input.activeConfigId)!.motors,
      activeConfigId: input.activeConfigId, flightData: flightDataForExport(state, flown) });
    return { flown, motor: configs[0]!.motors[id], reopened: importOrk(xml) };
  };

  it.each([
    { description: 'fixed', auto: false, active: 'A' },
    { description: 'Auto', auto: true, active: 'A' },
    { description: 'inactive Auto', auto: true, active: 'B' },
  ])('writes a matching $description result at the current mount', ({ auto, active }) => {
    const loaded = testMotor(auto, 9);
    const original = assemble(undefined, loaded);
    const current = assemble(undefined, loaded, active);
    expect(current.id).not.toBe(original.id);
    const delay = auto ? 6 : 9;
    const { flown, motor, reopened } = write(current, record(original, loaded, delay));
    expect(flown).toEqual(auto ? { A: { [current.id]: 6 } } : {});
    expect(motor?.delay).toBe(delay);
    expect(Object.values(reopened.configs.find(cfg => cfg.id === 'A')!.motors).map(ref => ref.statedDelay)).toEqual([delay]);
    expect(reopened.storedSimulations?.find(sim => sim.configId === 'A')?.data.maxAltitude).toBe(123);
  });

  it('S7c-b2 exports an inactive flight with its automatic exit and flown Auto delay', () => {
    const loaded = testMotor(true, 9);
    const original = assemble(undefined, loaded);
    const opened = importOrk(file).tree;
    const stage = opened.components[0]!;
    stage['nozzleExitDiameter'] = 0.02;
    const current = assemble(opened, loaded, 'B', 0, DEFAULT_CONDITIONS, classic, undefined, 0.02);
    const result = write(current, record(original, loaded, 6));
    expect(result.reopened.configs.find(cfg => cfg.id === 'A')?.nozzles?.[result.reopened.tree.components[0]!.id!]).toBeNull();
    expect(result.flown).toEqual({ A: { [current.id]: 6 } });
    expect(result.reopened.storedSimulations?.find(sim => sim.configId === 'A')?.data.maxAltitude).toBe(123);
  });

  it.each([false, true])('round 2 S13b-2 and S7c-b2 keep the switched exit on save (live stage has a motor %s)', async withMotor => {
    const match = async (manufacturer: string) => (await matchImportedMotor({
      designation: 'C6', manufacturer, diameter: 0.018, length: 0.07, delay: 5,
    }, { fetchSpec: bundledOnlyFetchSpec, exMotors: [] })).motor!;
    const [estes, alias] = await Promise.all([match('Estes'), match('Estes Industries')]);
    expect(estes.meta.motorId).toBeTruthy();
    expect(alias.meta.motorId).toBe(estes.meta.motorId);
    const opened = importOrk(file).tree;
    const stage = opened.components[0]!;
    const mounts = motorMounts(opened);
    const id = mounts[0]!.id!;
    const owner = config({ motors: withMotor ? { [id]: estes } : {} });
    const other = config({ id: 'B', motors: { [id]: alias } });
    const exit = 0.01;
    owner.nozzles = editedConfigNozzles(owner, [owner, other], opened, owner.motors, stage.id!, exit, true);
    expect(owner.nozzles).toEqual({ [stage.id!]: exit });
    stage['nozzleExitDiameter'] = exit;
    const savedConfigs = [owner, other];
    const switched = planConfigSwitch({ savedConfigs, activeConfigId: 'A', mountMotors: owner.motors, unmatchedRefs: {}, tree: opened },
      other, { mass: String, length: String });
    expect(switched.tree.components[0]?.['nozzleExitDiameter']).toBe(exit);
    const assigned = Object.entries(owner.motors);
    const launch = DEFAULT_CONDITIONS;
    const input = flightExportInput({ tree: opened, savedConfigs, activeConfigId: 'A', mountMotors: owner.motors, assigned,
      mounts, runs: [], detachedOverrides: {}, hardwareDeltaKg: 0, launch, ...classic,
      provenanceKey: provenanceKeyOf({ tree: opened, physicsKey: physicsKeyOf(opened.components), assigned,
        hardwareDeltaKg: 0, launch, aero: classic }) });
    const b = input.configurationState!('B');
    const otherAssigned = Object.entries(other.motors);
    const bAsActive = flightExportInput({ tree: switched.tree, savedConfigs, activeConfigId: 'B', mountMotors: other.motors,
      assigned: otherAssigned, mounts, runs: [], detachedOverrides: {}, hardwareDeltaKg: 0,
      launch, ...classic, provenanceKey: provenanceKeyOf({ tree: switched.tree, physicsKey: physicsKeyOf(switched.tree.components),
        assigned: otherAssigned, hardwareDeltaKg: 0, launch, aero: classic }) });
    const flownB = bAsActive.configurationState!('B');
    expect.soft(b.designKey).toBe(flownB.designKey);
    const delayResolution = testResolution(flownB.motors, [5]);
    delayResolution.mounts[0]!.mountPath = flownB.mountPaths?.get(id);
    const run = { ...flownB, id: 'fly-b', flightConfigId: 'B', delayResolution,
      conditionsKey: input.conditionsKey, aeroModel: 'classic', rogersKbf: false, physicsRevision: PHYSICS_REVISION,
      nozzleStages: ['Stage'], maxAltitude: 123 } as unknown as SimRun;
    const configs = exportConfigs(savedConfigs, opened, exLibrary);
    const flightData = flightDataForExport({ ...input, runs: [run] });
    const reopened = importOrk(exportOrk({ name: 'Layers', tree: opened, motors: configs[0]!.motors,
      configs, activeConfigId: 'A', launch, flightData }));
    expect(reopened.configs.find(cfg => cfg.id === 'B')?.nozzles?.[reopened.tree.components[0]!.id!]).toBe(exit);
    expect(reopened.storedSimulations?.find(sim => sim.configId === 'B')?.data.maxAltitude).toBe(123);
  });

  it('does not hand on an exit that was typed for a motor the app could not load', () => {
    const lost = { designation: 'M2700W', manufacturer: 'AeroTech', diameter: 0.098, length: 0.6, delay: 0, unresolvedReference: true as const };
    const other = { designation: 'C6', manufacturer: 'Estes', diameter: 0.018, length: 0.07, delay: 5 };
    const stage: ComponentNode = { type: 'stage', id: 's', children: [{ type: 'bodytube', id: 'a' }] };
    expect(orkNozzleInheritance(stage, 0.055, { a: lost }, true)({ a: other })).toBeNull();
    expect(orkNozzleInheritance(stage, 0.055, {}, true)({ a: other })).toBe(0.055);
  });

  it('round 2 S7c-b2 distinguishes legacy EX motors that share a writer placeholder', () => {
    const legacy = { exMotorId: 'ex:snapshot', manufacturer: 'Maker', designation: 'F50', diameter: 0.029, length: 0.1, delay: 5 };
    const inherit = orkNozzleInheritance(tree.components[0]!, 0.01, { a: legacy }, true);
    expect(inherit({ a: { ...legacy } })).toBe(0.01);
    expect(inherit({ a: { ...legacy, designation: 'F60' } })).toBeNull();
  });

  it('Dec26:BX26-1 keeps the result and the flown Auto delay when the saved file states what the design had left open', () => {
    const loaded = testMotor(true, 9);
    const open = importOrk(file).tree;
    for (const tube of motorMounts(open)) delete tube['thickness'];
    const original = assemble(open, loaded);
    const reopened = assemble(undefined, loaded, 'A', 0, { ...DEFAULT_CONDITIONS, timeStepS: DEFAULT_TIME_STEP_S });
    const run = record(original, loaded, 6);
    const now = reopened.input.configurationState!('A');
    expect(now.positionKeys?.designKey).not.toBe(run.positionKeys?.designKey);
    expect(reopened.input.conditionsKey).not.toBe(run.conditionsKey);
    // Without the key of the file, as every flight before v0.274: neither the delay nor the result.
    expect(write(reopened, run)).toMatchObject({ flown: {}, motor: { delay: 9 } });
    const keyed = { ...run, positionKeys: recordedPositionKeys(original.input.configurationState!('A')) };
    const output = write(reopened, keyed);
    expect(output.flown).toEqual({ A: { [reopened.id]: 6 } });
    expect(output.motor?.delay).toBe(6);
    expect(output.reopened.storedSimulations?.find(sim => sim.configId === 'A')?.data.maxAltitude).toBe(123);
    // Another wall is another design.
    const thicker = importOrk(file).tree;
    for (const tube of motorMounts(thicker)) tube['thickness'] = 0.0011;
    expect(write(assemble(thicker, loaded), keyed).flown).toEqual({});
  });

  it('keeps refusing changed inputs and uses session keys for v0.255 runs', () => {
    const loaded = testMotor(true, 9);
    const original = assemble(undefined, loaded);
    const run = record(original, loaded, 6);
    const reopened = importOrk(file).tree;
    const longer = structuredClone(reopened);
    longer.components[0]!.children![0]!.length = 0.8;
    const anotherMotor = { ...loaded, spec: { ...loaded.spec, designation: 'Another motor' } };
    const changedCurve = { ...loaded, spec: { ...loaded.spec, thrusts: [0, 90, 0] } };
    const changed = [
      assemble(longer, loaded),
      assemble(reopened, anotherMotor),
      assemble(reopened, changedCurve),
      assemble(reopened, testMotor(false, 9)),
      assemble(reopened, loaded, 'A', 1),
      assemble(reopened, loaded, 'A', 0, { ...DEFAULT_CONDITIONS, launchRodLengthM: 2 }),
      assemble(reopened, loaded, 'A', 0, DEFAULT_CONDITIONS, { ...classic, effectiveKbf: true }),
    ];
    const legacy = { ...run, positionKeys: undefined };
    for (const [current, saved] of [
      ...changed.map(current => [current, run] as const),
      [assemble(reopened, loaded), { ...run, physicsRevision: undefined }],
      [assemble(reopened, loaded), legacy],
    ] as const) {
      expect(current.id).not.toBe(original.id);
      const output = write(current, saved);
      expect(output.flown).toEqual({});
      expect(output.motor?.delay).toBe(9);
      expect(output.reopened.storedSimulations ?? []).toEqual([]);
    }
    expect(write(original, legacy).reopened.storedSimulations?.[0]?.data.maxAltitude).toBe(123);
  });

  it('uses recorded paths for inactive refusals and excludes a run with an unmapped refusal', () => {
    const loaded = testMotor(true, 9);
    const refusedMotor = testMotor(false, 4);
    const original = assemble(undefined, loaded, 'A', 0, undefined, classic, refusedMotor);
    const current = assemble(undefined, loaded, 'B', 0, undefined, classic, refusedMotor);
    const refused = motorMounts(original.input.tree!)[1]!.id!;
    const run = { ...record(original, loaded, 6, refused), refusedMountIds: [refused] };
    expect(write(current, run).flown).toEqual({});
    const mountPath = original.input.configurationState!('A').mountPaths?.get(refused);
    // What Launch records: the loadout and the delay vector leave a refused mount out (flyBuiltDesign.test).
    const withPath: SimRun = { ...run, refusedMountPaths: [mountPath!] };
    const output = write(current, withPath);
    expect(output.flown).toEqual({ A: { [current.id]: 6 } });
    expect(output.reopened.storedSimulations ?? []).toEqual([]);
  });
});

describe('export assembly (S2-8)', () => {
  it('prepares matching fields and delay notes for Save, share and bundle from one design', () => {
    const input = { snapshot: { tree, launch: DEFAULT_CONDITIONS, activeConfigId: 'A',
      savedConfigs: [config({ motors: { a: testMotor(false, 11) } })], mountMotors: { a: motor },
      measured: { massKg: 1, cgM: 0.2 }, detachedOverrides: {} },
      assigned: [['a', motor]] as [string, typeof motor][], unmatchedRefs: {}, exLibrary,
      flown: { A: { a: 7 } }, flightData: {} };
    const save = prepareOrkExport(input);
    const share = prepareOrkExport({ ...input, context: 'share' });
    const bundle = prepareOrkExport(input);
    expect(save.design).toEqual(bundle.design);
    expect(save.design).toEqual(share.design);
    expect(save.design.motors?.a?.delay).toBe(7);
    expect(save.design.configs?.[0]?.motors.a?.delay).toBe(7);
    expect(save.design.notes).toHaveLength(1);
    expect(save.design.notes?.[0]).toContain('Auto (optimal)');
    expect(save.savedConfigs[0]?.motors.a).toEqual(motor);
    // A provisional delay has route-specific advice, retained by the seam.
    const provisionalSave = prepareOrkExport({ ...input, flown: {} });
    const provisionalShare = prepareOrkExport({ ...input, flown: {}, context: 'share' });
    expect(provisionalSave.design.notes?.join(' ')).toContain('Launch, then save');
    expect(provisionalShare.design.notes?.join(' ')).toContain('Launch, then copy the share link again');
    expect(input.snapshot.savedConfigs[0]?.motors.a?.spec.ejectionDelay).toBe(11);
  });
  it('ORK111-EXIT carries matched and unresolved motor exits through Save .ork assembly', () => {
    const loaded = { ...motor, meta: { ...motor.meta, statedNozzleExitM: 0.008 } };
    const unmatchedRefs = { b: { designation: 'Unmatched', diameter: 0.024, length: 0.07, manufacturer: 'Fixture',
      delay: Infinity, statedNozzleExitM: 0.01 } };
    const { design } = prepareOrkExport({
      snapshot: { tree: treeWithBody, launch: DEFAULT_CONDITIONS, activeConfigId: 'A',
        savedConfigs: [config({ motors: { a: loaded }, unmatchedRefs })], mountMotors: { a: loaded },
        measured: { massKg: null, cgM: null }, detachedOverrides: {} },
      assigned: [['a', loaded]], unmatchedRefs, exLibrary, flown: {}, flightData: {},
    });
    const reopened = importOrk(exportOrk(design));
    expect(Object.values(reopened.configs[0]!.motors).map(ref => ref.statedNozzleExitM)).toEqual([0.008, 0.01]);
  });

  it('does not build inactive hardware for stale design, conditions or model', () => {
    const savedConfigs = [config(), config({ id: 'B', motors: { a: { ...motor, padMassKg: 0.75 } } })];
    const aero = { aeroMode: 'classic' as const, effectiveKbf: false, autoSupersonic: false };
    const hardwareCache: ExportHardwareCache = new Map();
    const assemble = (currentTree = tree) => flightExportInput({ tree: currentTree, runs: [], savedConfigs,
      activeConfigId: 'A', assigned: [['a', motor]], mountMotors: { a: motor }, detachedOverrides: {},
      mounts: tree.components[0]!.children!.slice(0, 2), hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS,
      provenanceKey: provenanceKeyOf({ tree: currentTree, physicsKey: physicsKeyOf(currentTree.components),
        assigned: [['a', motor]], hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS, aero }), ...aero }, hardwareCache);
    const original = assemble();
    const owner = original.configurationState!('B');
    const run = { id: 'old', flightConfigId: 'B', designKey: owner.designKey,
      conditionsKey: original.conditionsKey, aeroModel: 'classic', rogersKbf: false,
      physicsRevision: PHYSICS_REVISION } as SimRun;
    hardwareCache.clear();
    const buildSpy = vi.spyOn(designBuild, 'buildDesign');
    try {
      const edited = assemble({ ...tree, components: [{ ...tree.components[0]!, length: 0.8 }] });
      expect(edited.configurationState!('B').designKey).not.toBe(run.designKey);
      edited.runs = [run];
      expect(flownAutoDelays(edited)).toEqual({});
      expect(flightDataForExport(edited)).toEqual({});
      expect(buildSpy).not.toHaveBeenCalled();
      const changedConditions = assemble();
      changedConditions.runs = [{ ...run, conditionsKey: 'old-conditions' }];
      expect(flownAutoDelays(changedConditions)).toEqual({});
      expect(flightDataForExport(changedConditions)).toEqual({});
      expect(buildSpy).not.toHaveBeenCalled();
      const changedModel = assemble();
      changedModel.runs = [{ ...run, aeroModel: 'supersonic' }];
      expect(flownAutoDelays(changedModel)).toEqual({});
      expect(flightDataForExport(changedModel)).toEqual({});
      expect(buildSpy).not.toHaveBeenCalled();
    } finally { buildSpy.mockRestore(); }
  });
  it('does not rebuild inactive hardware when a name, colour, comment or notice changes', () => {
    const savedConfigs = [config(), config({ id: 'B', motors: { a: { ...motor, padMassKg: 0.75 } } })];
    const aero = { aeroMode: 'classic' as const, effectiveKbf: false, autoSupersonic: false };
    const hardwareCache: ExportHardwareCache = new Map();
    const assemble = (currentTree = tree) => flightExportInput({ tree: currentTree, runs: [], savedConfigs,
      activeConfigId: 'A', assigned: [['a', motor]], mountMotors: { a: motor }, detachedOverrides: {},
      mounts: tree.components[0]!.children!.slice(0, 2), hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS,
      provenanceKey: provenanceKeyOf({ tree: currentTree, physicsKey: physicsKeyOf(currentTree.components),
        assigned: [['a', motor]], hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS, aero }), ...aero }, hardwareCache);
    const buildSpy = vi.spyOn(designBuild, 'buildDesign');
    try {
      assemble().configurationState!('B').getHardwareDeltaKg!();
      expect(buildSpy).toHaveBeenCalledTimes(1);
      const renamed = { ...tree, components: [{ ...tree.components[0]!, name: 'Renamed', comment: 'note', color: '#123456' }] };
      const owner = assemble(renamed).configurationState!('B');
      expect(owner.designKey).toBe(assemble().configurationState!('B').designKey);
      const serialize = vi.spyOn(dirtyState, 'stableJson');
      owner.getHardwareDeltaKg!();
      const calls = serialize.mock.calls.length;
      owner.getHardwareDeltaKg!();
      owner.getHardwareDeltaKg!();
      expect(serialize).toHaveBeenCalledTimes(calls);
      serialize.mockRestore();
      const acknowledged = acknowledge(renamed, { type: 'MOTOR_TOO_LONG', subject: [['id', 'a']], value: 0.03 });
      assemble(acknowledged).configurationState!('B').getHardwareDeltaKg!();
      const reviewed: FlightTree = { ...acknowledged, legacyPositionCheck: { pending: [] } };
      assemble(reviewed).configurationState!('B').getHardwareDeltaKg!();
      expect(buildSpy).toHaveBeenCalledTimes(1);
    } finally { buildSpy.mockRestore(); }
  });
  it.each([0, NaN])('memoizes even a cached hardware result of %s', delta => {
    const aero = { aeroMode: 'classic' as const, effectiveKbf: false, autoSupersonic: false };
    const hardwareCache: ExportHardwareCache = new Map();
    const assemble = () => flightExportInput({ tree, runs: [], savedConfigs: [config({ id: 'B',
      motors: { a: { ...motor, padMassKg: 0.75 } } })], activeConfigId: 'A',
      assigned: [['a', motor]], mountMotors: { a: motor }, detachedOverrides: {},
      mounts: tree.components[0]!.children!.slice(0, 2), hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS,
      provenanceKey: provenanceKeyOf({ tree, physicsKey: physicsKeyOf(tree.components),
        assigned: [['a', motor]], hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS, aero }), ...aero }, hardwareCache);
    assemble().configurationState!('B').getHardwareDeltaKg!();
    hardwareCache.get('B')!.delta = delta;
    const owner = assemble().configurationState!('B');
    const serialize = vi.spyOn(dirtyState, 'stableJson');
    try {
      expect(owner.getHardwareDeltaKg!()).toBe(delta);
      expect(owner.getHardwareDeltaKg!()).toBe(delta);
      expect(owner.getHardwareDeltaKg!()).toBe(delta);
      expect(serialize).toHaveBeenCalledOnce();
    } finally { serialize.mockRestore(); }
  });
  it('matches an inactive flight against its actual hardware including a refused zero delta', () => {
    const mounts = tree.components[0]!.children!;
    const physicalTree = treeWithBody;
    const aero = { aeroMode: 'classic' as const, effectiveKbf: false, autoSupersonic: false };
    const savedConfigs = [config(), config({ id: 'B' })];
    const activeHandle = OrkRocket.buildTree(engineTree(physicalTree));
    const activeInfo = activeHandle.staticInfo();
    const hardwareCache: ExportHardwareCache = new Map();
    const assemble = (launch = DEFAULT_CONDITIONS) => flightExportInput({ tree: physicalTree, runs: [], savedConfigs, activeConfigId: 'A', assigned: [['a', motor]],
      measuredDryMassKg: 0.5,
      mountMotors: { a: motor }, detachedOverrides: {}, mounts: [mounts[0]!],
      provenanceKey: provenanceKeyOf({ tree, physicsKey: physicsKeyOf(tree.components), assigned: [['a', motor]],
        hardwareDeltaKg: 0, launch, aero }), hardwareDeltaKg: 0, launch, ...aero }, hardwareCache);
    const input = assemble();
    const owner = input.configurationState!('B');
    const run = { id: 'old', flightConfigId: 'B', designKey: owner.designKey, conditionsKey: input.conditionsKey,
      motorSetKey: input.motorSetKeyOf(owner.motors, 0), motorDataKey: motorDataKeyOf(owner.motors),
      delayResolution: testResolution(owner.motors, [8]), physicsRevision: PHYSICS_REVISION,
      aeroModel: 'classic', rogersKbf: false, maxAltitude: 100 } as SimRun;
    input.runs = [run];
    expect(flownAutoDelays(input)).toHaveProperty('B', { a: 8 });
    expect(flightDataForExport(input)).toHaveProperty('B');
    savedConfigs[1]!.motors = { a: { ...motor, padMassKg: 100 } };
    const weighed = { ...assemble(), runs: [run] };
    // This weight exceeds the airframe ceiling, so Launch applies zero.
    expect(weighed.configurationState!('B').getHardwareDeltaKg!()).toBe(0);
    expect(flownAutoDelays(weighed)).toHaveProperty('B');
    expect(flightDataForExport(weighed)).toHaveProperty('B');
    weighed.runs = [{ ...run, motorSetKey: weighed.motorSetKeyOf(owner.motors, 0.1) }];
    expect(flownAutoDelays(weighed)).not.toHaveProperty('B');
    expect(flightDataForExport(weighed)).not.toHaveProperty('B');
    savedConfigs[1]!.motors = { a: { ...motor, padMassKg: 0.75 } };
    const positive = assemble();
    const state = positive.configurationState!('B');
    expect(state.getHardwareDeltaKg!()).toBeCloseTo(0.05, 10);
    const buildSpy = vi.spyOn(designBuild, 'buildDesign');
    try {
      const edited = assemble({ ...DEFAULT_CONDITIONS, launchAltitudeM: 123 });
      expect(edited.configurationState!('B').getHardwareDeltaKg!()).toBeCloseTo(0.05, 10);
      expect(buildSpy).not.toHaveBeenCalled();
      expect(edited.conditionsKey).not.toBe(positive.conditionsKey);
    } finally { buildSpy.mockRestore(); }
    positive.runs = [{ ...run, motorSetKey: positive.motorSetKeyOf(state.motors, state.getHardwareDeltaKg!()) }];
    expect(flownAutoDelays(positive)).toHaveProperty('B');
    expect(flightDataForExport(positive)).toHaveProperty('B');
    expect(activeHandle.staticInfo()).toEqual(activeInfo);
    for (const pad of [{ padMassKg: 0.69999 }, { padMassKg: 0.1 },
      { padMassKg: 0.75, padMassWeighedWith: 'stale' }]) {
      savedConfigs[1]!.motors = { a: { ...motor, ...pad } };
      const zero = assemble();
      zero.runs = [run];
      expect(zero.configurationState!('B').getHardwareDeltaKg!()).toBe(0);
      expect(flownAutoDelays(zero)).toHaveProperty('B');
      expect(flightDataForExport(zero)).toHaveProperty('B');
    }
  });
  it('releases every inactive weighing handle when the shifted motor write is refused and retried', () => {
    const aero = { aeroMode: 'classic' as const, effectiveKbf: false, autoSupersonic: false };
    const savedConfigs = [config(), config({ id: 'B', motors: { a: { ...motor, padMassKg: 0.75 } } })];
    const input = flightExportInput({ tree: treeWithBody, runs: [], savedConfigs, activeConfigId: 'A',
      assigned: [['a', motor]], mountMotors: { a: motor }, detachedOverrides: {},
      mounts: [tree.components[0]!.children![0]!], measuredDryMassKg: 0.5, hardwareDeltaKg: 0,
      launch: DEFAULT_CONDITIONS, provenanceKey: provenanceKeyOf({ tree: treeWithBody,
        physicsKey: physicsKeyOf(treeWithBody.components), assigned: [['a', motor]],
        hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS, aero }), ...aero });
    const build = designBuild.KERNEL_HANDLES.build;
    const editor = build(engineTree(treeWithBody));
    const refuseShiftedWrite = vi.fn(() => { throw new Error('shifted motor refused by test'); });
    const builds = vi.spyOn(designBuild.KERNEL_HANDLES, 'build').mockImplementationOnce(engine => {
      const rocket = build(engine);
      const installMotor = rocket.setMotorById.bind(rocket);
      vi.spyOn(rocket, 'setMotorById').mockImplementationOnce(installMotor).mockImplementationOnce(refuseShiftedWrite);
      return rocket;
    });
    try {
      expect(input.configurationState!('B').getHardwareDeltaKg!()).toBe(0);
      expect(refuseShiftedWrite).toHaveBeenCalledOnce();
      const weighingRockets = builds.mock.results.filter(result => result.type === 'return').map(result => result.value);
      expect(weighingRockets).toHaveLength(2);
      for (const rocket of weighingRockets) expect(() => rocket.staticInfo()).toThrow(/stale engine handle/i);
      expect(() => editor.staticInfo()).not.toThrow();
    } finally { builds.mockRestore(); }
  });
  it('keeps working records first and stored references first when tied mounts carry pad weights', () => {
    const weighted = { ...motor, padMassKg: 2 };
    const refs = { b: { mountId: 'b', designation: 'missing', manufacturer: 'Test', diameter: 0.029,
      length: 0.1, delay: 5, padMassKg: 3, digest: 'original' } };
    const working = exportMotorsMap({ assigned: [['a', weighted]], unmatchedRefs: refs, tree, activeConfigId: 'A', exLibrary }, { A: { a: 7 } });
    expect(Object.keys(working)).toEqual(['a', 'b']);
    expect(working.a).toMatchObject({ padMassKg: 2, delay: 7 });
    expect(working.b).not.toHaveProperty('padMassKg');
    expect(working.b).toMatchObject({ designation: 'missing', digest: 'original' });
    const stored = exportConfigs([config({ motors: { a: weighted }, unmatchedRefs: refs })], tree, exLibrary, { A: { a: 9 } });
    expect(Object.keys(stored[0]!.motors)).toEqual(['b', 'a']);
    expect(stored[0]!.motors.b).toHaveProperty('padMassKg', 3);
    expect(stored[0]!.motors.a).not.toHaveProperty('padMassKg');
    expect(stored[0]!.motors.a).toHaveProperty('delay', 9);
  });

  it('preserves sparse Option C layers, activeness, mass and refusal without materializing defaults', () => {
    const row = config({ ignitions: { a: { event: 'burnout', delay: 1 } },
      deployments: { chute: { deployEvent: 'ejection', deployAltitude: 800, deployDelay: 2 } },
      separations: { s: { separationEvent: 'never', separationAltitude: 20, separationDelay: 3 } },
      stageMassOverrides: { s: { overrideMass: 1 } }, nozzles: { s: null },
      stageActiveness: { s: false }, motorLoadoutRefusal: 'ambiguous' });
    const before = structuredClone(row);
    expect(exportConfigs([row], tree, exLibrary)[0]).toMatchObject({ ...row, motors: { a: expect.any(Object) } });
    const bare = exportConfigs([config()], tree, exLibrary)[0]!;
    for (const key of ['ignitions', 'deployments', 'separations', 'stageActiveness', 'nozzles']) expect(bare).not.toHaveProperty(key);
    expect(row).toEqual(before);
  });

  it('resolves live, inactive and detached flight owners using their own layers and motor sets', () => {
    const savedConfigs = [config(), config({ id: 'B', motors: { b: motor },
      ignitions: { b: { event: 'burnout', delay: 4 } },
      deployments: { chute: { deployEvent: 'ejection', deployAltitude: 800, deployDelay: 2 } } })];
    const aero = { aeroMode: 'classic' as const, effectiveKbf: false, autoSupersonic: false };
    const assigned: [string, typeof motor][] = [['a', motor]];
    const provenanceKey = provenanceKeyOf({ tree, physicsKey: physicsKeyOf(tree.components), assigned,
      hardwareDeltaKg: 0.3, launch: DEFAULT_CONDITIONS, aero });
    const input = flightExportInput({ tree, runs: [], savedConfigs, activeConfigId: 'A', assigned,
      mountMotors: { a: motor }, detachedOverrides: { ignitions: { a: { event: 'ejectioncharge', delay: 5 } } },
      refusedMountIds: ['a'], mounts: tree.components[0]!.children!.slice(0, 2), provenanceKey,
      hardwareDeltaKg: 0.3, launch: DEFAULT_CONDITIONS, ...aero });
    expect(input.mountIds).toEqual(['a', 'b']);
    expect(input.refusedMountIds).toEqual(['a']);
    expect(input.primaryMountOf(['b', 'a'])).toBe('b');
    const live = input.configurationState!('A');
    const inactive = input.configurationState!('B');
    expect(input.configurationState!('A')).toBe(live);
    expect(input.configurationState!('B')).toBe(inactive);
    const detached = input.configurationState!(null);
    expect(live.motors[0]![1].ignition).toEqual({ event: 'launch', delay: 2 });
    expect(inactive.motors.map(([id]) => id)).toEqual(['b']);
    expect(inactive.motors[0]![1].ignition).toEqual({ event: 'burnout', delay: 4 });
    expect(inactive.designKey).not.toBe(live.designKey);
    expect(detached.motors[0]![1].ignition).toEqual({ event: 'ejectioncharge', delay: 5 });
    expect(tree.components[0]!.children![2]!.deployEvent).toBe('apogee');
    expect(motor.ignition).toEqual({ event: 'automatic', delay: 0 });
  });
});

it('J23-N an inactive blank configuration keeps its own flown exit and export key', () => {
  const first = { ...motor, meta: { ...motor.meta, motorId: 'first' } };
  const second = { ...motor, meta: { ...motor.meta, motorId: 'second' },
    ignition: { event: 'launch' as const, delay: 2 } };
  const aero = { aeroMode: 'classic' as const, effectiveKbf: true, autoSupersonic: false };
  const lookup = (id: string) => id === 'first' ? 0.01 : 0.02;
  const flownTree = withFlownNozzles(tree, stageMotors(tree, [['a', second]]), lookup).tree;
  const expected = provenanceKeyOf({ tree: flownTree, physicsKey: physicsKeyOf(flownTree.components),
    assigned: [['a', second]], hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS, aero });
  const assembled = flightExportInput({ tree, runs: [], savedConfigs: [
    config({ motors: { a: first }, nozzles: { s: null } }),
    config({ id: 'B', motors: { a: second }, nozzles: { s: null } }),
  ], activeConfigId: 'A', assigned: [['a', first]], mountMotors: { a: first },
    detachedOverrides: {}, mounts: tree.components[0]!.children!.slice(0, 2),
    hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS, provenanceKey: expected, publishedExit: lookup, ...aero });
  expect(assembled.configurationState!('B').designKey).toBe(expected.designKey);
  expect(assembled.configurationState!('A').designKey).not.toBe(expected.designKey);
  expect(assembled.hasNozzle).toBe(true);
  expect(tree.components[0]!['nozzleExitDiameter']).toBeUndefined();
  const run = { id: 'inactive', flightConfigId: 'B', designKey: expected.designKey,
    conditionsKey: expected.conditionsKey, motorSetKey: expected.motorSetKey, motorDataKey: expected.motorDataKey,
    delayResolution: testResolution([['a', second]], [8]), physicsRevision: PHYSICS_REVISION,
    aeroModel: 'classic', rogersKbf: true, nozzleStages: ['Stage'], maxAltitude: 100 } as SimRun;
  assembled.runs = [run];
  expect(flightDataForExport(assembled)).toHaveProperty('B');
});

it('J23N r5 configurations use the live EX library, retaining owner exits only after deletion', () => {
  const ex = { ...parseEng('G100 18 70 5 0.01 0.025 Home\n0 0\n0.1 100\n1 0\n')[0]!, exitDiameterM: 0.008 };
  const first = { ...motor, spec: exToMotorSpec(ex, 5), meta: { label: 'EX', exMotorId: ex.motorId } };
  const second = { ...first, spec: exToMotorSpec({ ...ex, exitDiameterM: 0.009 }, 5) };
  addExMotors([{ ...ex, exitDiameterM: 0.012 }]);
  const aero = { aeroMode: 'classic' as const, effectiveKbf: true, autoSupersonic: false };
  const expected = (mm: typeof first, exit: number) => {
    const flown = withFlownNozzles(tree, stageMotors(tree, [['a', mm]]), () => exit).tree;
    return provenanceKeyOf({ tree: flown, physicsKey: physicsKeyOf(flown.components), assigned: [['a', mm]],
      hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS, aero });
  };
  const assemble = () => flightExportInput({ tree, runs: [], savedConfigs: [
    config({ motors: { a: first }, nozzles: { s: null } }),
    config({ id: 'B', motors: { a: second }, nozzles: { s: null } }),
  ], activeConfigId: 'A', assigned: [['a', first]], mountMotors: { a: first }, detachedOverrides: {},
    mounts: tree.components[0]!.children!.slice(0, 2), hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS,
    provenanceKey: expected(first, ex.exitDiameterM), ...aero });
  const assembled = assemble();
  expect(assembled.configurationState!('A').designKey).toBe(expected(first, 0.012).designKey);
  expect(assembled.configurationState!('B').designKey).toBe(expected(second, 0.012).designKey);
  deleteExMotor(ex.motorId);
  const retained = assemble();
  expect(retained.configurationState!('A').designKey).toBe(expected(first, 0.008).designKey);
  expect(retained.configurationState!('B').designKey).toBe(expected(second, 0.009).designKey);
});

it('J23N r3 inactive nozzle keys and Auto-delay evidence exclude that run\'s refused motors', () => {
  const accepted = { ...motor, meta: { ...motor.meta, motorId: 'accepted' }, ignition: { event: 'launch' as const, delay: 2 } };
  const refused = { ...motor, meta: { ...motor.meta, motorId: 'refused', autoDelay: false }, ignition: { event: 'launch' as const, delay: 0 } };
  const motors: [string, typeof motor][] = [['a', accepted], ['b', refused]];
  const lookup = (id: string) => id === 'accepted' ? 0.006 : 0.008;
  const aero = { aeroMode: 'classic' as const, effectiveKbf: true, autoSupersonic: false };
  const flownTree = withFlownNozzles(tree, stageMotors(tree, motors, ['b']), lookup).tree;
  const key = provenanceKeyOf({ tree: flownTree, physicsKey: physicsKeyOf(flownTree.components), assigned: motors,
    hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS, aero });
  const run = { id: 'refused-owner', flightConfigId: 'B', ...key,
    delayResolution: testResolution([['a', accepted]], [8]), refusedMountIds: ['b'],
    physicsRevision: PHYSICS_REVISION, aeroModel: 'classic', rogersKbf: true,
    nozzleStages: ['Stage'], maxAltitude: 100 } as unknown as SimRun;
  const assembled = flightExportInput({ tree, runs: [run], savedConfigs: [config(), config({ id: 'B',
    motors: Object.fromEntries(motors), nozzles: { s: null } })], activeConfigId: 'A', assigned: [['a', motor]],
    mountMotors: { a: motor }, detachedOverrides: {}, mounts: tree.components[0]!.children!.slice(0, 2),
    hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS, provenanceKey: key, publishedExit: lookup, ...aero });
  expect(flownAutoDelays(assembled)).toHaveProperty('B', { a: 8 });
  // The flown Auto input survives; a partial flight must still not represent both motors.
  expect(flightDataForExport(assembled)).not.toHaveProperty('B');
  const state = assembled.configurationState! as (id: string, refused?: readonly string[]) => { designKey: string };
  expect(state('B', ['b']).designKey).toBe(key.designKey);
  expect(state('B', []).designKey).not.toBe(key.designKey);
});

it('J23N r3 a typed nozzle on an inactive refused-only stage needs no flown nozzle stamp', () => {
  const typed = { ...tree, components: [{ ...tree.components[0]!, nozzleExitDiameter: 0.01 }] };
  const aero = { aeroMode: 'classic' as const, effectiveKbf: true, autoSupersonic: false };
  const key = provenanceKeyOf({ tree: typed, physicsKey: physicsKeyOf(typed.components), assigned: [['a', motor]],
    hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS, aero });
  const input = flightExportInput({ tree: typed, runs: [], savedConfigs: [config(), config({ id: 'B' })],
    activeConfigId: 'A', assigned: [['a', motor]], mountMotors: { a: motor }, detachedOverrides: {},
    mounts: tree.components[0]!.children!.slice(0, 2), hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS,
    provenanceKey: key, ...aero });
  expect(input.configurationState!('B', ['a']).hasNozzle).toBe(false);
  expect(input.configurationState!('B', []).hasNozzle).toBe(true);
});
