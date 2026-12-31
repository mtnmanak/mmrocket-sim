// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { importCdx1 } from './rasaeroFile.js';
import { exportOrk, importOrk } from './orkFile.js';
import { orkMotorSet } from './orkExportMotors.js';
import { applyConfigSwitchPlan, attachedOf, planConfigSwitch, planImport, planOrkSave, resolveImportMotors, type ImportedDesign } from './importApply.js';
import { buildDesign, KERNEL_HANDLES } from './buildDesign.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { createLoadedConfig, padMassSetKey, withActiveConfigTreeSynced } from './configSync.js';
import { primaryMountOf, addStage, removeNode } from '../tree/treeModel.js';
import { reconcileIncludedMotor, retireIncludedMotorFigure } from './statedLaunchWeight.js';
import { applyStageMass, captureStageMass } from './stageMassOverrides.js';
import { useTreeHistory, type TreeHistory } from '../hooks/useTreeHistory.js';

const TEXT = { mass: (n: number) => `${n} kg`, length: (n: number) => `${n} m` };
const sim = (motor: string, weight: number, cg: number) => `<Simulation>
  <SustainerEngine>${motor}</SustainerEngine><SustainerLaunchWt>${weight}</SustainerLaunchWt>
  <SustainerCG>${cg}</SustainerCG></Simulation>`;
const A = sim('K250W  (AT)', 9, 40);
const B = sim('L1000  (AT)', 10, 43);
const cdx = (...sims: string[]) => `<RASAeroDocument><RocketDesign>
  <NoseCone><PartType>NoseCone</PartType><Length>10</Length><Diameter>3</Diameter><Shape>Conical</Shape></NoseCone>
  <BodyTube><PartType>BodyTube</PartType><Length>60</Length><Diameter>3</Diameter></BodyTube>
  </RocketDesign><SimulationList>${sims.join('')}</SimulationList></RASAeroDocument>`;
async function open(imported: ImportedDesign) {
  const p = planImport(imported, await resolveImportMotors(imported), { launch: DEFAULT_CONDITIONS, text: TEXT });
  return { ...p.snapshot, unmatchedRefs: p.unmatchedRefs };
}
type State = Awaited<ReturnType<typeof open>>;
const switchTo = (s: State, index: number): State => ({ ...s, ...planConfigSwitch(s, s.savedConfigs[index]!, TEXT) });
function built(s: State) {
  const b = buildDesign({ tree: s.tree, assigned: Object.entries(s.mountMotors), kbf: false, supersonic: false,
    measuredDryMassKg: null, primaryMountId: primaryMountOf(s.tree, Object.keys(s.mountMotors)),
    currentSetKey: padMassSetKey(s.tree, s.mountMotors) }, KERNEL_HANDLES);
  if ('error' in b) throw new Error(b.error);
  expect(b.motorFailures).toEqual([]);
  return b.info;
}
function expectStated(s: State, pounds: number, inches: number) {
  const info = built(s);
  // 10 milligrams / 10 micrometres cover source conversion rounding and kernel last bits.
  expect(Math.abs(info.mass - pounds * 0.45359237)).toBeLessThan(1e-5);
  expect(Math.abs(info.cg - inches * 0.0254)).toBeLessThan(1e-5);
}
function save(s: State) {
  const configs = planOrkSave(s, s.unmatchedRefs).savedConfigs;
  const motors = (records: State['mountMotors'], configKey: string) => orkMotorSet({
    records, tree: s.tree, configKey, exLibrary: () => [], first: 'records',
  });
  return exportOrk({ name: 'synthetic', tree: s.tree, activeConfigId: s.activeConfigId,
    motors: motors(s.mountMotors, s.activeConfigId ?? ''),
    configs: configs.map(c => ({ ...c, motors: motors(c.motors, c.id) })),
  });
}
afterEach(() => vi.unstubAllGlobals());

it('round 3: added-stage edits survive A to minted C to A after save and reopen', async () => {
  const a = await open(importCdx1(cdx(A, B)));
  const added = addStage(a.tree);
  a.tree = applyStageMass(added.tree, { [added.newId]: { overrideMass: 31, overrideCGX: 1.2 } });
  // Apply None writes back A, then loading a motor makes Save mint C.
  const none = { ...a, savedConfigs: planOrkSave(a, a.unmatchedRefs).savedConfigs,
    activeConfigId: null, mountMotors: {} };
  const custom = { ...none, mountMotors: a.mountMotors };
  const reopened = await open(importOrk(save(custom)));
  expect(reopened.savedConfigs).toHaveLength(3);
  const restoredId = reopened.tree.components.at(-1)!.id!;
  const activeA = switchTo(reopened, 0);
  activeA.tree = applyStageMass(activeA.tree, { [restoredId]: { overrideMass: 32, overrideCGX: 1.3 } });
  const activeC = switchTo(activeA, 2);
  expect(captureStageMass(activeC.tree.components.at(-1)!)).toMatchObject({ overrideMass: 31, overrideCGX: 1.2 });
  expect(captureStageMass(switchTo(activeC, 0).tree.components.at(-1)!))
    .toMatchObject({ overrideMass: 32, overrideCGX: 1.3 });
  for (const c of reopened.savedConfigs) {
    expect(c.stageMassOverrides).toHaveProperty(restoredId);
  }
});

it('round 3: direct export completes partial maps before minting, including empty stages', async () => {
  const a = await open(importCdx1(cdx(A, B)));
  const added = addStage(a.tree);
  const original = structuredClone(a.savedConfigs);
  // Exercise the common writer without planOrkSave, with no active config.
  const xml = exportOrk({ name: 'partial', tree: added.tree, activeConfigId: null,
    motors: orkMotorSet({ records: a.mountMotors, tree: added.tree, configKey: '',
      exLibrary: () => [], first: 'records' }),
    configs: a.savedConfigs.map(c => ({ ...c, motors: {} })),
  });
  const reopened = await open(importOrk(xml));
  const id = reopened.tree.components.at(-1)!.id!;
  for (const c of reopened.savedConfigs) expect(c.stageMassOverrides![id]).toEqual({});
  const edited = switchTo(reopened, 0);
  edited.tree = applyStageMass(edited.tree, { [id]: { overrideMass: 32, overrideCGX: 1.3 } });
  expect(captureStageMass(switchTo(edited, 2).tree.components.at(-1)!)).toEqual({});
  expect(a.savedConfigs).toEqual(original);
});

it('round 3: sync completes every snapshot map even under None and retains deleted entries', async () => {
  const a = await open(importCdx1(cdx(A, B)));
  const added = addStage(a.tree);
  const tree = applyStageMass(added.tree, { [added.newId]: { overrideMass: 31, overrideCGX: 1.2 } });
  const configs: State['savedConfigs'] = a.savedConfigs.map(c => ({ ...c, stageMassOverrides: {
    ...c.stageMassOverrides, deleted: { overrideMass: 7 },
  } }));
  const completed = withActiveConfigTreeSynced(configs, null, tree);
  for (const c of completed) {
    expect(c.stageMassOverrides![added.newId]).toEqual({ overrideMass: 31, overrideCGX: 1.2 });
    expect(c.stageMassOverrides!['deleted']).toEqual({ overrideMass: 7 });
    expect(c.stageMassOverrides![tree.components[0]!.id!])
      .toEqual(configs.find(original => original.id === c.id)!.stageMassOverrides![tree.components[0]!.id!]);
  }
  expect(withActiveConfigTreeSynced(completed, null, tree)).toBe(completed);
  const snapshotFree = [{ ...a.savedConfigs[0]!, stageMassOverrides: undefined }];
  expect(withActiveConfigTreeSynced(snapshotFree, null, tree)).toBe(snapshotFree);
});

it('round 5: CDX1 added-stage mass stays with A through A to B to A before and after save', async () => {
  const a = await open(importCdx1(cdx(A, B)));
  const added = addStage(a.tree);
  a.tree = applyStageMass(added.tree, { [added.newId]: { overrideMass: 1, overrideCGX: 0.4 } });
  const b = switchTo(a, 1);
  b.tree = applyStageMass(b.tree, { [added.newId]: { overrideMass: 2, overrideCGX: 0.6 } });
  const returned = switchTo(b, 0);
  expect(captureStageMass(returned.tree.components.at(-1)!)).toEqual({ overrideMass: 1, overrideCGX: 0.4 });
  const reopened = await open(importOrk(save(returned)));
  expect(captureStageMass(reopened.tree.components.at(-1)!)).toEqual({ overrideMass: 1, overrideCGX: 0.4 });
  expect(captureStageMass(switchTo(reopened, 1).tree.components.at(-1)!))
    .toEqual({ overrideMass: 2, overrideCGX: 0.6 });
});

it('round 5: Create owns an added CDX1 stage and keeps A edits through A to C to A', async () => {
  const a = await open(importCdx1(cdx(A, B)));
  const added = addStage(a.tree);
  a.tree = applyStageMass(added.tree, { [added.newId]: { overrideMass: 1, overrideCGX: 0.4 } });
  const original = structuredClone(a.savedConfigs);
  const created = { ...a, ...createLoadedConfig(a)! };
  expect(created.savedConfigs.slice(0, 2)).toEqual(original.map(c => ({ ...c,
    stageMassOverrides: { ...c.stageMassOverrides, [added.newId]: { overrideMass: 1, overrideCGX: 0.4 } },
  })));
  expect(a.savedConfigs).toEqual(original);
  expect(created.savedConfigs[2]!.stageMassOverrides![added.newId])
    .toEqual({ overrideMass: 1, overrideCGX: 0.4 });
  const activeA = switchTo(created, 0);
  activeA.tree = applyStageMass(activeA.tree, { [added.newId]: { overrideMass: 3, overrideCGX: 0.8 } });
  const activeC = switchTo(activeA, 2);
  expect(captureStageMass(activeC.tree.components.at(-1)!)).toEqual({ overrideMass: 1, overrideCGX: 0.4 });
  expect(captureStageMass(switchTo(activeC, 0).tree.components.at(-1)!))
    .toEqual({ overrideMass: 3, overrideCGX: 0.8 });
});

it('round 6: Create completes old stage-mass owners before C edits, switching and saving', async () => {
  const a = await open(importCdx1(cdx(A, B)));
  const added = addStage(a.tree);
  a.tree = applyStageMass(added.tree, { [added.newId]: { overrideMass: 1, overrideCGX: 0.4 } });
  const c = { ...a, ...createLoadedConfig(a)! };
  c.tree = applyStageMass(c.tree, { [added.newId]: { overrideMass: 2, overrideCGX: 0.6 } });
  for (const index of [0, 1]) {
    expect(captureStageMass(switchTo(c, index).tree.components.at(-1)!))
      .toEqual({ overrideMass: 1, overrideCGX: 0.4 });
  }
  const reopened = await open(importOrk(save(c)));
  expect(reopened.activeConfigId).toBe(c.activeConfigId);
  expect(captureStageMass(reopened.tree.components.at(-1)!)).toEqual({ overrideMass: 2, overrideCGX: 0.6 });
  for (const index of [0, 1]) {
    expect(captureStageMass(switchTo(reopened, index).tree.components.at(-1)!))
      .toEqual({ overrideMass: 1, overrideCGX: 0.4 });
  }
});

it('round 2: a custom loadout saved after Apply None owns a complete live snapshot', async () => {
  const a = await open(importCdx1(cdx(A, B)));
  const stage = a.tree.components[0]!;
  const custom = { ...a, activeConfigId: null,
    tree: { ...a.tree, components: [{ ...stage, overrideMass: 3, overrideCGX: 0.8 }] } };
  const reopened = await open(importOrk(save(custom)));
  expect(reopened.savedConfigs).toHaveLength(3);
  const live = captureStageMass(reopened.tree.components[0]!);
  expect(live).toMatchObject({ overrideMass: 3, overrideCGX: 0.8 });
  expect(captureStageMass(switchTo(switchTo(reopened, 1), 2).tree.components[0]!)).toEqual(live);
  const empty = { ...custom, tree: applyStageMass(custom.tree, { [stage.id!]: {} }) };
  const cleared = await open(importOrk(save(empty)));
  expect(captureStageMass(switchTo(switchTo(cleared, 1), 2).tree.components[0]!)).toEqual({});
});

it('round 2: deletion retains snapshots for undo, then a configuration switch prunes them', async () => {
  const a = await open(importCdx1(cdx(A, B)));
  const added = addStage(a.tree);
  a.tree = applyStageMass(added.tree, { [added.newId]: { overrideMass: 31, overrideCGX: 1.2 } });
  a.savedConfigs = a.savedConfigs.map(c => ({ ...c, stageMassOverrides: {
    ...c.stageMassOverrides, [added.newId]: { overrideMass: 31, overrideCGX: 1.2 },
  } }));
  let h: TreeHistory;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  function Probe() { h = useTreeHistory(a.tree); return null; }
  const root = createRoot(document.createElement('div'));
  try {
    act(() => root.render(<Probe />));
    act(() => h.setTree(removeNode(h.tree, added.newId)));
    const retained = withActiveConfigTreeSynced(a.savedConfigs, a.activeConfigId, h!.tree);
    expect(retained[0]!.stageMassOverrides![added.newId]).toMatchObject({ overrideMass: 31 });
    act(() => h.undo());
    expect(captureStageMass(h!.tree.components.at(-1)!)).toMatchObject({ overrideMass: 31, overrideCGX: 1.2 });
    act(() => h.redo());
    const switched = switchTo({ ...a, tree: h!.tree, savedConfigs: retained }, 1);
    for (const c of switched.savedConfigs) expect(c.stageMassOverrides).not.toHaveProperty(added.newId);
  } finally { act(() => root.unmount()); }
});

it('opens, switches, switches back, and opens in reverse with each simulation own mass and CG', async () => {
  const first = await open(importCdx1(cdx(A, B)));
  expectStated(first, 9, 40);
  const second = switchTo(first, 1);
  expectStated(second, 10, 43);
  expectStated(switchTo(second, 0), 9, 40);
  const reverse = await open(importCdx1(cdx(B, A)));
  expectStated(reverse, 10, 43);
  expectStated(switchTo(reverse, 1), 9, 40);
});

it('clears absent target overrides and preserves edited or removed overrides on switching back', async () => {
  const a = await open(importCdx1(cdx(A, sim('L1000  (AT)', 0, 0))));
  const b = switchTo(a, 1);
  expect(captureStageMass(b.tree.components[0]!)).toEqual({});
  expectStated(switchTo(b, 0), 9, 40);
  const stage = a.tree.components[0]!;
  const edited = { ...a, tree: { ...a.tree, components: [{ ...stage, overrideMass: 3, overrideCGX: 0.8 }] } };
  const returned = switchTo(switchTo(edited, 1), 0);
  expect(captureStageMass(returned.tree.components[0]!)).toMatchObject({ overrideMass: 3, overrideCGX: 0.8 });
  const cleared = { ...a, tree: applyStageMass(a.tree, { [stage.id!]: {} }) };
  expect(captureStageMass(switchTo(switchTo(cleared, 1), 0).tree.components[0]!)).toEqual({});
});

it('a swap after switching keeps dry overrides and never subtracts a second motor', async () => {
  const a = await open(importCdx1(cdx(A, B)));
  const b = switchTo(a, 1);
  const id = Object.keys(b.mountMotors)[0]!;
  const replacement = a.mountMotors[id]!;
  expect(reconcileIncludedMotor(b.tree, id, { designation: replacement.spec.designation,
    launchMassKg: replacement.spec.masses[0]!, lengthM: replacement.spec.length,
    cgXFromFrontM: replacement.spec.cgX }, TEXT)).toBeNull();
  const swapped = { ...b, mountMotors: { [id]: replacement } };
  const info = built(swapped);
  expect(info.mass).toBeCloseTo(built(b).massEmpty + replacement.spec.masses[0]!, 7);
  expect(built(switchTo(switchTo(swapped, 0), 1)).mass).toBeCloseTo(info.mass, 7);
});

it('restores unresolved motor marks, refuses unrelated motors, and spends matching marks once', async () => {
  vi.stubGlobal('fetch', async () => { throw new Error('unavailable synthetic motor'); });
  const a = await open(importCdx1(cdx(A, sim('Z999TEST  (EX)', 10, 43))));
  const b = switchTo(a, 1);
  const id = Object.keys(b.unmatchedRefs)[0]!;
  expect(b.tree.components[0]!['overrideIncludesMotor']).toBe('Z999TEST');
  const motor = { designation: 'Z999TEST', launchMassKg: 1, lengthM: 0.3, cgXFromFrontM: 0.15 };
  const corrected = reconcileIncludedMotor(b.tree, id, motor, TEXT)!;
  expect(corrected.tree.components[0]!['overrideMass']).toBeCloseTo(10 * 0.45359237 - 1, 6);
  expect(reconcileIncludedMotor(corrected.tree, id, motor, TEXT)).toBeNull();
  const unrelated = reconcileIncludedMotor(b.tree, id, { ...motor, designation: 'K250W' }, TEXT)!;
  const cleared = captureStageMass(unrelated.tree.components[0]!);
  expect(cleared).toEqual({ statedStageFigures: {
    motor: 'Z999TEST', mountId: id, launchKg: b.tree.components[0]!['overrideMass'],
    launchCgM: b.tree.components[0]!['overrideCGX'],
  } });
  const recovered = reconcileIncludedMotor(unrelated.tree, id, motor, TEXT)!;
  expect(recovered.tree.components[0]!['overrideMass']).toBeCloseTo(10 * 0.45359237 - 1, 6);
  expect(reconcileIncludedMotor(recovered.tree, id, motor, TEXT)).toBeNull();
  const back = switchTo(switchTo({ ...b, tree: corrected.tree }, 0), 1);
  expect(captureStageMass(back.tree.components[0]!)).toEqual(captureStageMass(corrected.tree.components[0]!));
});

it('saves both configurations while B is active and opens/switches their own overrides', async () => {
  const b = switchTo(await open(importCdx1(cdx(A, B))), 1);
  const xml = save(b);
  expect(xml).toContain('<stagemassconfiguration');
  const reopened = await open(importOrk(xml));
  expectStated(reopened, 10, 43);
  expectStated(switchTo(reopened, 0), 9, 40);
  expectStated(switchTo(switchTo(reopened, 0), 1), 10, 43);
  expectStated(await open(importOrk(xml, { configId: b.savedConfigs[0]!.id })), 9, 40);
});

it('empty saved snapshots clear bare values; CG-only marks survive; ordinary overrides stay global', async () => {
  const a = await open(importCdx1(cdx(A, B)));
  const stage = a.tree.components[0]!;
  const values = { overrideCGX: 0.8, overrideSubcomponentsCG: true, overrideIncludesMotor: 'Z999TEST' };
  const configs = a.savedConfigs.map((c, i) => ({ ...c, stageMassOverrides: { [stage.id!]: i === 0 ? {} : values } }));
  const xml = exportOrk({ name: 'snapshot', tree: a.tree, configs: configs.map(c => ({ ...c, motors: {} })) });
  expect(captureStageMass(importOrk(xml, { configId: configs[0]!.id }).tree.components[0]!)).toEqual({});
  expect(captureStageMass(importOrk(xml, { configId: configs[1]!.id }).tree.components[0]!)).toEqual({ ...values,
    statedStageFigures: { motor: 'Z999TEST', includesMotor: true, launchCgM: 0.8, cgM: 0.8 } });
  const noConfig = { name: 'normal', components: [{ type: 'stage' as const, id: 's', overrideMass: 2 }] };
  expect(applyStageMass(noConfig)).toBe(noConfig);
  expect(captureStageMass({ overrideMass: NaN, overrideCGX: Infinity, overrideIncludesMotor: 'stale' })).toEqual({});
  const untouched = applyStageMass(noConfig, { other: {} });
  expect(untouched.components[0]).toBe(noConfig.components[0]);
  expect(captureStageMass({ overrideMass: 0, overrideCGX: 0, overrideSubcomponentsMass: false,
    overrideSubcomponentsCG: false, overrideCD: 2 })).toEqual({ overrideMass: 0, overrideCGX: 0,
    overrideSubcomponentsMass: false, overrideSubcomponentsCG: false });
});

it('Dec21:S3a-b1 keeps a mass-only mark in an inactive configuration with a separately typed CG', async () => {
  const a = await open(importCdx1(cdx(A, B)));
  const stage = { ...a.tree.components[0]!, overrideMass: 3, overrideCGX: 0.8, overrideIncludesMotor: 'Z999TEST' };
  const edited = { ...stage, ...retireIncludedMotorFigure(stage, 'cg'), overrideCGX: 0.4 };
  const configs = a.savedConfigs.map((c, i) => ({ ...c, motors: {},
    stageMassOverrides: { [stage.id!]: i === 0 ? {} : captureStageMass(edited) } }));
  const xml = exportOrk({ name: 'partial mark', tree: a.tree, configs });
  const reopened = importOrk(xml, { configId: configs[1]!.id }).tree.components[0]!;
  expect(captureStageMass(reopened)).toMatchObject({
    overrideMass: 3, overrideCGX: 0.4, overrideIncludesMotor: 'Z999TEST',
    statedStageFigures: { massKg: 3 },
  });
  expect(captureStageMass(reopened).statedStageFigures?.cgM).toBeUndefined();
});

it('Dec21:STATED-PICK-1 preserves the inactive snapshot while writing live active edits', async () => {
  const a = await open(importCdx1(cdx(A, B)));
  const stage = a.tree.components[0]!;
  const live = { ...stage, overrideMass: 3, overrideCGX: 0.7 };
  const notes: string[] = [];
  const xml = exportOrk({ name: 'live', tree: { ...a.tree, components: [live] },
    activeConfigId: a.activeConfigId, notes,
    configs: a.savedConfigs.map(c => ({ ...c, motors: {} })),
  });
  expect(captureStageMass(importOrk(xml).tree.components[0]!)).toEqual(captureStageMass(live));
  expect(notes.join(' ')).toContain('OpenRocket desktop uses the active configuration');
  const inactive = importOrk(xml, { configId: a.savedConfigs[1]!.id });
  const { statedStageFigures: stated, ...saved } = a.savedConfigs[1]!.stageMassOverrides![stage.id!]!;
  expect(stated).toBeDefined();
  expect(captureStageMass(inactive.tree.components[0]!)).toEqual({ ...saved, statedStageFigures: {
    ...stated, mountId: inactive.tree.components[0]!.children!.find(c => c['motorMount'])!.id,
  } });
});

it('Dec21:STATED-PICK-1 restores rejected signed launch CG and discards an out-of-bounds weight record', async () => {
  const s = await open(importCdx1(cdx(A)));
  const stage = s.tree.components[0]!;
  const record = captureStageMass(stage).statedStageFigures!;
  const tree = { ...s.tree, components: [{ ...stage, overrideCGX: undefined,
    statedStageFigures: { ...record, cgM: undefined, launchCgM: -0.02 } }] };
  const xml = save({ ...s, tree });
  expect(captureStageMass(importOrk(xml).tree.components[0]!).statedStageFigures?.launchCgM).toBe(-0.02);
  const invalid = xml.replaceAll(/(&quot;launchKg&quot;:)[\d.]+/g, (_match, field: string) => `${field}1e20`);
  expect(invalid).not.toBe(xml);
  const read = captureStageMass(importOrk(invalid).tree.components[0]!);
  expect(read.statedStageFigures).toBeUndefined();
  expect(read.overrideMass).toBeCloseTo(record.massKg!, 9);
  const authored = { ...tree.components[0]!, ...retireIncludedMotorFigure(tree.components[0]!, 'mass') };
  expect(captureStageMass(authored).statedStageFigures).toBeUndefined();
  expect(captureStageMass(authored).overrideMass).toBeCloseTo(record.massKg!, 9);
});

it('Dec21:STATED-PICK-1 keeps the stated launch weight when picking a heavier motor after reopening', async () => {
  const original = await open(importCdx1(cdx(A)));
  const reopened = await open(importOrk(save(original)));
  expectStated(reopened, 9, 40);
  const [id, motor] = Object.entries(reopened.mountMotors)[0]!;
  const heavier = { ...motor, spec: { ...motor.spec, masses: motor.spec.masses.map(mass => 1.02 * mass) } };
  const correction = reconcileIncludedMotor(reopened.tree, id, attachedOf(heavier.spec), TEXT);
  expect(correction?.note).toContain('backed out again');
  expectStated({ ...reopened, tree: correction!.tree, mountMotors: { [id]: heavier } }, 9, 40);
});

it('switch resets undo and redo so neither restores previous overrides under the new motor', async () => {
  const a = await open(importCdx1(cdx(A, B)));
  let h: TreeHistory;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  function Probe() { h = useTreeHistory(a.tree); return null; }
  const root = createRoot(document.createElement('div'));
  try {
    act(() => root.render(<Probe />));
    act(() => h.setTree({ ...a.tree, name: 'edited' }));
    act(() => h.undo());
    expect(h!.canRedo).toBe(true);
    const plan = planConfigSwitch({ ...a, tree: h!.tree }, a.savedConfigs[1]!, TEXT);
    act(() => applyConfigSwitchPlan(plan, a.savedConfigs, { history: h!, seedNozzleFollow: vi.fn(),
      setSavedConfigs: vi.fn(), setMountMotors: vi.fn(), setUnmatchedRefs: vi.fn(), setActiveConfigId: vi.fn(), setNote: vi.fn() }));
    act(() => { h.undo(); h.redo(); });
    expect(h!.canUndo).toBe(false); expect(h!.canRedo).toBe(false);
    expectStated({ ...a, ...plan, tree: h!.tree }, 10, 43);
  } finally { act(() => root.unmount()); }
});

const applied = (s: State, index: number) => planConfigSwitch(s, s.savedConfigs[index]!, TEXT).note;

it('D30 F6-1 says on a switch that the simulation states no weight or CG, once and only there', async () => {
  const imported = importCdx1(cdx(A, sim('L1000  (AT)', 0, 0)));
  expect(imported.notes.join('\n')).not.toContain('states no usable launch weight');
  const a = await open(imported);
  const note = applied(a, 1);
  expect(note.severity).toBe('warn');
  expect(note.text.match(/RASAero simulation 2 states no usable launch weight or CG for “Sustainer”\./g)).toHaveLength(1);
  expect(note.text).toContain('That mass can be far too low.');
  expect(applied(switchTo(a, 1), 0).text).not.toContain('states no usable');
});

it('D30 F6-1 stops once the mass and CG are entered by hand', async () => {
  const b = switchTo(await open(importCdx1(cdx(A, sim('L1000  (AT)', 0, 0)))), 1);
  const weighed = (own: Record<string, number>) => {
    const s = { ...b, tree: { ...b.tree, components: [{ ...b.tree.components[0]!, ...own }] } };
    return applied(switchTo(s, 0), 1).text;
  };
  expect(weighed({ overrideMass: 2 })).toContain('states no usable');
  expect(weighed({ overrideMass: 2, overrideCGX: 0.4 })).not.toContain('states no usable');
});

it.each([['CG', 9, 0, false], ['launch weight', 0, 40, true]] as const)('D30 F6-1 names only the missing %s', async (figure, weight, cg, low) => {
  const text = applied(await open(importCdx1(cdx(A, sim('L1000  (AT)', weight, cg)))), 1).text;
  expect(text).toContain(`states no usable ${figure} for “Sustainer”.`);
  expect(text.includes('far too low')).toBe(low);
});

it('D30 F6-1 leaves a refused figure to its own sentence', async () => {
  const text = applied(await open(importCdx1(cdx(A, sim('L1000  (AT)', 10, -5)))), 1).text;
  expect(text).toContain('NOT applied from the RASAero simulation');
  expect(text).not.toContain('states no usable');
});

it('D30 F6-1 the opened simulation keeps its one open-time caution about default walls', async () => {
  const notes = importCdx1(cdx(sim('L1000  (AT)', 0, 0), A)).notes.join('\n');
  expect(notes).toContain('review masses before trusting the numbers');
  expect(notes).not.toContain('states no usable launch weight');
});

it('D30 F6-2 repeats on a switch that a weight without a named motor can include one', async () => {
  const two = (weight: number) => sim('', 9, 40).replace('</Simulation>', `<IncludeBooster1>True</IncludeBooster1>
    <Booster1Engine>K250W  (AT)</Booster1Engine><Booster1LaunchWt>${weight}</Booster1LaunchWt><Booster1CG>60</Booster1CG></Simulation>`);
  const file = cdx(two(20), two(21)).replace('</RocketDesign>', '<Booster><PartType>Booster</PartType><Length>30</Length><Diameter>3</Diameter></Booster></RocketDesign>');
  const imported = importCdx1(file);
  expect(imported.notes.join('\n').match(/counts twice/g)).toHaveLength(1);
  const text = applied(await open(imported), 1).text;
  expect(text.match(/RASAero simulation 2 names no motor for “Sustainer”.*counts twice/g)).toHaveLength(1);
  expect(text).not.toContain('states no usable');
});
