// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import { strFromU8 } from 'fflate';
import type { ComponentNode } from '@online-openrocket/engine';
import type { MountMotor, SavedConfig } from '../model/design.js';
import { defaultTree, motorMounts, nozzleMotorCount, nozzleStages } from '../tree/treeModel.js';
import { autosaveToOrk } from './autosaveBackup.js';
import type { DesignSnapshot } from './dirtyState.js';
import { addExMotors, exToMotorSpec, loadExMotorExportLibrary, loadExMotors, parseEng } from './exMotors.js';
import { flightExportInput, prepareOrkExport } from './exportAssembly.js';
import { flightDataBundleContents } from './flightDataBundle.js';
import { sharedFlightFixture } from './flightDataBundle.testSupport.js';
import { planConfigSwitch, reconcileConfigTree } from './importApply.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { installedStageMotorKey, stageMotors } from './nozzleFollow.js';
import { exportOrk, importOrk, type OrkTreeExportInput } from './orkFile.js';
import { flightDataForExport, summaryDocument } from './orkFlightData.js';
import { provenanceKeyOf, physicsKeyOf } from './designDerivation.js';
import { SESSION_VERSIONS } from './session.js';
import { simulateDesign } from './simulateDesign.js';
import { planHeadlessImport } from './simulateFile.js';

const EXIT = 0.012;
const launch = { ...DEFAULT_CONDITIONS, latitudeDeg: 45 };
const aero = { aeroMode: 'classic' as const, effectiveKbf: true, autoSupersonic: false };
const text = { mass: String, length: String };
const eng = (peak: number, designation = 'D30') => ({
  ...parseEng(`${designation} 18 70 0 0.012 0.024 Fixture\n0 0\n0.1 ${peak}\n0.9 ${peak}\n1 0\n`)[0]!,
  addedAt: 1,
});

afterEach(() => localStorage.clear());

function fixture(topology: 'single' | 'cluster' | 'two mounts' | 'parallel booster') {
  const original = eng(30);
  const replacement = eng(40);
  const different = eng(35, 'D35');
  addExMotors([original, different]);
  const originalId = loadExMotors().find(m => m.designation === original.designation)!.motorId;
  const mounted = (definition: typeof original, exMotorId = originalId): MountMotor => ({
    spec: exToMotorSpec({ ...definition, motorId: exMotorId }, 0),
    label: definition.designation,
    meta: { label: definition.designation, manufacturer: 'EX', exMotorId },
    ignition: { event: 'automatic', delay: 0 },
  });
  const first = mounted(original);
  expect(addExMotors([replacement]).replaced).toContain(original.designation);
  const current = loadExMotors().find(m => m.designation === original.designation)!;
  expect(current.motorId).toBe(originalId);
  const changed = mounted(current);
  const other = mounted(different, loadExMotors().find(m => m.designation === different.designation)!.motorId);
  const tree = defaultTree();
  const stage = tree.components[0]!;
  const mount = motorMounts(tree)[0]!;
  const body = stage.children!.find(n => n.type === 'bodytube')!;
  let variedMount = mount.id!;
  if (topology === 'cluster') mount['cluster'] = 'double';
  if (topology === 'two mounts' || topology === 'parallel booster') {
    const second: ComponentNode = { ...mount, id: 'side-mount', name: 'Side mount' };
    if (topology === 'parallel booster') {
      body.children!.push({ type: 'parallelstage', id: 'boost', name: 'Strap-on', instanceCount: 2,
        nozzleExitDiameter: EXIT * 2, children: [{ ...body, id: 'boost-tube', name: 'Boost tube', children: [second] }] });
    } else {
      body.children!.push(second);
    }
    variedMount = second.id!;
  }
  stage['nozzleExitDiameter'] = EXIT;
  const nozzles = Object.fromEntries(nozzleStages(tree).map(n => [n.id!, n['nozzleExitDiameter'] as number]));
  const motors = { [mount.id!]: first, [variedMount]: first };
  const row = (id: string, rowMotors = motors, rowNozzles?: SavedConfig['nozzles']): SavedConfig => ({
    id, name: id, isDefault: id === 'A', motors: rowMotors, ...(rowNozzles ? { nozzles: rowNozzles } : {}),
  });
  const variedStage = topology === 'parallel booster' ? 'boost' : stage.id!;
  const savedConfigs = [
    row('A', motors, nozzles), row('B'), row('C', { ...motors, [variedMount]: changed }),
    row('D', { ...motors, [variedMount]: other }),
    row('off', motors, { [variedStage]: 0 }), row('auto', motors, { [variedStage]: null }),
  ];
  const snapshot: DesignSnapshot = { tree, savedConfigs, mountMotors: motors, activeConfigId: 'A',
    launch, measured: { massKg: null, cgM: null }, detachedOverrides: {}, unmatchedRefs: {} };
  return { snapshot, variedMount, variedStage };
}

function save(snapshot: DesignSnapshot, flightData: NonNullable<OrkTreeExportInput['flightData']> = {}) {
  let id = 0;
  const { design } = prepareOrkExport({
    snapshot, assigned: Object.entries(snapshot.mountMotors), unmatchedRefs: snapshot.unmatchedRefs!,
    exLibrary: loadExMotorExportLibrary, flown: {}, flightData,
  });
  return { ...design, newId: () => `generated-${++id}` };
}

function switchTo(snapshot: DesignSnapshot, id: string) {
  const selected = snapshot.savedConfigs.find(c => c.id === id)!;
  const switched = planConfigSwitch({ ...snapshot, unmatchedRefs: snapshot.unmatchedRefs! }, selected, text);
  // The settled inheritance decision that App's nozzle-follow hook makes on a switch.
  const previous = new Map(stageMotors(snapshot.tree, Object.entries(snapshot.mountMotors))
    .map(stage => [stage.stageId, installedStageMotorKey(stage)]));
  const { tree } = reconcileConfigTree(snapshot.tree, switched.config, text, previous);
  return { ...snapshot, ...switched, tree };
}

it.each(['single', 'cluster', 'two mounts', 'parallel booster'] as const)(
  'keeps pre-archive nozzle inheritance through Save and reopen with %s',
  topology => {
    const { snapshot, variedMount, variedStage } = fixture(topology);
    const design = save(snapshot);
    const before = structuredClone(design.configs);
    const oldId = snapshot.mountMotors[variedMount]!.meta.exMotorId;
    const reopened = importOrk(exportOrk(design));
    if (topology === 'cluster') expect(nozzleMotorCount(reopened.tree, motorMounts(reopened.tree)[0]!.id!)).toBe(2);
    if (topology === 'two mounts') expect(Object.keys(reopened.configs[0]!.motors)).toHaveLength(2);
    const stageIds = nozzleStages(reopened.tree).map(stage => stage.id!);
    const varied = topology === 'parallel booster' ? 1 : 0;
    const variedId = stageIds[varied]!;
    const row = (id: string) => reopened.configs.find(c => c.id === id)!;
    const exit = (id: string) => row(id).nozzles?.[variedId];
    expect(exit('B')).toBe(topology === 'parallel booster' ? EXIT * 2 : EXIT);
    expect(exit('C')).toBe(exit('B'));
    expect(exit('D')).toBeNull();
    expect(exit('off')).toBe(0);
    expect(exit('auto')).toBeNull();
    if (topology === 'parallel booster') expect(row('D').nozzles?.[stageIds[0]!]).toBe(EXIT);
    const ids = (id: string) => Object.values(row(id).motors).map(m => m.exMotorId);
    expect(ids('B')).toEqual(ids('A'));
    expect(ids('B')).not.toContain(oldId);
    expect(ids('C')).not.toEqual(ids('B'));
    expect(design.configs).toEqual(before);
    expect(snapshot.mountMotors[variedMount]!.meta.exMotorId).toBe(oldId);
    expect(snapshot.savedConfigs[1]!.nozzles?.[variedStage]).toBeUndefined();
  },
);

it('decides inheritance before renaming even for writer inputs without mounted-ID metadata', () => {
  const { snapshot, variedMount } = fixture('single');
  const design = save(snapshot);
  const writerMotors = (motors: NonNullable<OrkTreeExportInput['motors']>) => {
    const { nozzleMotorId: _installed, ...motor } = motors[variedMount]!;
    return { [variedMount]: motor };
  };
  const reopened = importOrk(exportOrk({ ...design, motors: writerMotors(design.motors!),
    configs: design.configs!.map(cfg => ({ ...cfg, motors: writerMotors(cfg.motors) })) }));
  const stageId = reopened.tree.components[0]!.id!;
  expect(reopened.configs.find(cfg => cfg.id === 'B')?.nozzles?.[stageId]).toBe(EXIT);
});

it('keeps installed IDs on export inputs after ordinary copying', () => {
  const { snapshot, variedMount } = fixture('single');
  const design = structuredClone(save(snapshot).configs);
  expect(design?.[0]?.motors[variedMount]?.nozzleMotorId).toBe(snapshot.mountMotors[variedMount]!.meta.exMotorId);
});

it('writes the live exit when the active row still holds an older setting', () => {
  const { snapshot, variedStage } = fixture('single');
  const design = save(snapshot);
  const configs = design.configs!.map(cfg => cfg.id === 'A' ? { ...cfg, nozzles: { [variedStage]: null } } : cfg);
  const reopened = importOrk(exportOrk({ ...design, configs }));
  expect(reopened.configs[0]?.nozzles?.[reopened.tree.components[0]!.id!]).toBe(EXIT);
});

it('writes an inherited exit exactly as a stated one, for a catalogue motor and a single EX definition', async () => {
  const { snapshot, variedMount, variedStage } = fixture('single');
  const ex = snapshot.mountMotors[variedMount]!;
  // A made-up catalogue motor, so that a refresh of the real catalogue cannot change this test.
  const catalogue: MountMotor = { ...ex, meta: { label: 'T1', manufacturer: 'Test maker', motorId: 'test-motor' } };
  for (const motor of [catalogue, ex]) {
    const motors = { [variedMount]: motor };
    const rows = snapshot.savedConfigs.slice(0, 2).map(cfg => ({ ...cfg, motors }));
    const inherited = { ...snapshot, mountMotors: motors, savedConfigs: rows };
    const stated = { ...inherited, savedConfigs: rows.map(cfg => ({ ...cfg, nozzles: { [variedStage]: EXIT } })) };
    const xml = exportOrk(save(inherited));
    expect(xml).toBe(exportOrk(save(stated)));
    expect(xml.match(new RegExp(`<nozzleconfiguration configid="[AB]">${EXIT}</nozzleconfiguration>`, 'g'))).toHaveLength(2);
  }
});

it('matches live Launch for both captured curves and keeps only matching stored flights current', async () => {
  const { snapshot } = fixture('single');
  const b = await simulateDesign(switchTo(snapshot, 'B'), { aero });
  const c = await simulateDesign(switchTo(snapshot, 'C'), { aero });
  const off = await simulateDesign(switchTo(snapshot, 'off'), { aero });
  expect(b.run.nozzleStages).toHaveLength(1);
  expect(c.run.nozzleStages).toEqual(b.run.nozzleStages);
  expect(c.run.maxAltitude).toBeGreaterThan(b.run.maxAltitude);
  expect(off.run.nozzleStages).toBeUndefined();
  const { tree, savedConfigs, mountMotors, activeConfigId, measured, detachedOverrides } = snapshot;
  const assigned = Object.entries(mountMotors);
  const input = flightExportInput({ tree, savedConfigs, mountMotors, activeConfigId, assigned, detachedOverrides: detachedOverrides!,
    mounts: motorMounts(tree), hardwareDeltaKg: 0, launch, measuredDryMassKg: measured.massKg,
    runs: [b.run, c.run, { ...b.run, id: 'now-off', flightConfigId: 'off' }], ...aero,
    provenanceKey: provenanceKeyOf({ tree, assigned, physicsKey: physicsKeyOf(tree.components), hardwareDeltaKg: 0, launch, aero }),
  });
  const design = save(snapshot, flightDataForExport(input));
  const reopened = importOrk(exportOrk(design));
  const status = new Map(reopened.storedSimulations?.map(sim => [sim.configId, sim.status]));
  const { snapshot: opened } = await planHeadlessImport({ ...reopened, sourceFormat: 'ork' });
  for (const [id, before] of [['B', b], ['C', c], ['off', b]] as const) {
    const after = await simulateDesign(switchTo(opened, id), { aero });
    // Compare like-for-like launches to 10 micrometres to allow round-off.
    const same = Math.abs(after.run.maxAltitude - before.run.maxAltitude) < 0.00001;
    expect.soft(same, id).toBe(id !== 'off');
    expect.soft(status.get(id) === 'uptodate', id).toBe(same);
  }
  expect(status.has('off')).toBe(false);

  const measurements = { altimeterType: '', apogeeM: null, maxVelocityMs: null, liftoffMassKg: null, notes: '' };
  const sharedFlight = sharedFlightFixture(c.run, c.result);
  for (const includeCoordinates of [true, false]) {
    const { files } = flightDataBundleContents({ design, run: c.run, result: c.result, sharedFlight,
      changedSince: null, includeCoordinates, measurements });
    const bundled = importOrk(strFromU8(files['design.ork']!));
    const stageId = bundled.tree.components[0]!.id!;
    expect.soft(bundled.configs.map(cfg => cfg.nozzles?.[stageId]), `bundle includeCoordinates=${includeCoordinates}`)
      .toEqual([EXIT, EXIT, EXIT, null, 0, null]);
    expect(bundled.storedSimulations?.map(sim => [sim.configId, sim.status]) ?? [])
      .toEqual(includeCoordinates ? [['B', 'uptodate'], ['C', 'uptodate']] : []);
  }

  const recovery = autosaveToOrk({ ...snapshot, ...SESSION_VERSIONS, savedAt: 1,
    importedDocument: summaryDocument(reopened) });
  const recovered = importOrk(recovery.xml);
  const stageId = recovered.tree.components[0]!.id!;
  expect(recovered.configs.map(cfg => cfg.nozzles?.[stageId])).toEqual([EXIT, EXIT, EXIT, null, 0, null]);
  expect(recovered.storedSimulations?.map(sim => [sim.configId, sim.status])).toEqual([['B', 'outdated'], ['C', 'outdated']]);
});

it('does not hand the exit to a configuration that only matches after it lost an extra motor', () => {
  const { snapshot, variedMount } = fixture('two mounts');
  const design = save(snapshot);
  const only = (motors: NonNullable<OrkTreeExportInput['motors']>) =>
    Object.fromEntries(Object.entries(motors).filter(([mount]) => mount !== variedMount));
  const extra = { ...design.motors![variedMount]!, exMotorMissing: true as const, exMotorSpec: undefined, exDefinition: undefined };
  const configs = design.configs!.filter(cfg => cfg.id === 'A' || cfg.id === 'B').map(cfg => ({ ...cfg,
    motors: cfg.id === 'A' ? only(cfg.motors) : { ...only(cfg.motors), [variedMount]: extra } }));
  const reopened = importOrk(exportOrk({ ...design, motors: only(design.motors!), configs }));
  const row = (id: string) => reopened.configs.find(cfg => cfg.id === id)!;
  const stageId = reopened.tree.components[0]!.id!;
  expect(Object.keys(row('A').motors)).toHaveLength(1);
  expect(Object.keys(row('B').motors)).toHaveLength(1);
  expect(row('A').nozzles?.[stageId]).toBe(EXIT);
  expect(row('B').nozzles?.[stageId]).toBeNull();
});

it('does not hand an inherited exit to a configuration that loses a motor in the archive', () => {
  const { snapshot, variedMount } = fixture('two mounts');
  const design = save(snapshot);
  const configs = design.configs!.map(cfg => cfg.id !== 'B' ? cfg : { ...cfg, motors: { ...cfg.motors,
    [variedMount]: { ...cfg.motors[variedMount]!, exMotorMissing: true as const, exMotorSpec: undefined, exDefinition: undefined } } });
  const notes: string[] = [];
  const reopened = importOrk(exportOrk({ ...design, configs, notes }));
  expect(notes.join('\n')).toContain('saved the design without this motor');
  const row = (id: string) => reopened.configs.find(cfg => cfg.id === id)!;
  const stageId = reopened.tree.components[0]!.id!;
  expect(Object.keys(row('A').motors)).toHaveLength(2);
  expect(Object.keys(row('B').motors)).toHaveLength(1);
  expect(row('A').nozzles?.[stageId]).toBe(EXIT);
  expect(row('B').nozzles?.[stageId]).toBeNull();
});
