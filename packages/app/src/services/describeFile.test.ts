// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { act, createElement, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { OrkRocket, type ComponentNode, type RocketTree } from '@online-openrocket/engine';
import { flightDesignFingerprint } from './designFingerprint.js';
import { prepareOrkExport } from './exportAssembly.js';
import { applyConfigSwitchPlan, planConfigSwitch } from './importApply.js';
import { createLoadedConfig, duplicateActiveConfig } from './configSync.js';
import { loadCatalogueMotor, matchImportedMotor } from './motorMatch.js';
import { addExMotors, exToMotorSpec, flightIdentity, loadExMotors, parseEng, parseRse } from './exMotors.js';
import { applyStageNozzles, defaultTree, makeNode } from '../tree/treeModel.js';
import { runBatchSweep } from './batchSweep.js';
import { useNozzleFollow } from '../hooks/useNozzleFollow.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import type { DesignSnapshot } from './dirtyState.js';
import type { FlightTree, MountMotor, SavedConfig } from '../model/design.js';
import { buildDesign, KERNEL_HANDLES } from './buildDesign.js';
import { designCdOf } from './designCd.js';
import { designBuildInputOf, deriveLaunchInputs } from './designDerivation.js';
import { DESCRIBE_BASIS, describeFile, MAX_STAGE_PARTITIONS, motorFreeOrk, stagePartitionReconstructs, motorFreeProjection, type DescribeFileResult } from './describeFile.js';
import { resolveFlightState } from './flightState.js';
import { applyStageMass, captureStageMass } from './stageMassOverrides.js';
import { mountedDelaySelection } from './autoDelaySolver.js';
import { exportOrk, importOrk } from './orkFile.js';
import { decodeShareFragment, encodeShareFragment, MAX_FRAGMENT_CHARS, MAX_INFLATED_BYTES, SHARE_TOO_LARGE_ERROR_NAME } from './shareLink.js';
import { shownCp } from './simReport.js';
import { APP_DEFAULT_AERO, KernelUnavailableError, resetKernelForTests, inspectDesignIdentity, simulateDesign, SimulateDesignError, withKernel } from './simulateDesign.js';
import { loadNozzleDb, nozzleForMountedEx, publishedExitSync, resetNozzleDbCache } from './nozzleDb.js';
import * as nozzleDb from './nozzleDb.js';
import { nozzleData } from './nozzleData.js';
import { stageMotors } from './nozzleFollow.js';
import { withAuto, withDelay } from './mountDelayEdits.js';
import { loadSession } from './session.js';
import { designStateFromSession } from './sessionRestore.js';
import { openHeadlessDesign, planHeadlessImport, simulateFile } from './simulateFile.js';
import { engineTree, launchMountOf, motorMounts, stages } from '../tree/treeModel.js';
import { drawnRadius } from '../tree/schematicLayout.js';
import { resolveTransitionRadii } from '../tree/transitionRadii.js';
import { DELAY_HINT_GRAMMAR, motorLinkParams } from './motorLink.js';
import { findDbMotor, getCatalogueOverlay, MOTOR_DB, MOTOR_DB_DATE, setCatalogueOverlay } from './motorDb.js';
import { bundleHasCurve, defaultDelay } from './thrustcurve.js';
import * as thrustcurve from './thrustcurve.js';
import * as delayPolicy from './motorDelayPolicy.js';
import * as fileServices from './simulateFile.js';
import * as shareLinks from './shareLink.js';
import { exportRkt, importRkt } from './rocksimFile.js';
import { currentXmlParser, setXmlParser } from './xmlParse.js';
import { jsXmlParser } from './xmlParseJs.js';

/**
 * THE /describe v1 SERVICE (describeFile.ts), on the committed fixtures only.
 * Every expected number is computed afresh here — from the flight build, the
 * Design tab's own loaded build or the fixture's own XML — never pinned.
 * The tester corpus is local-only and is not run here.
 */

function repoRoot(): string {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, 'version.json'))) return dir;
    dir = dirname(dir);
  }
  return process.cwd();
}
const bytes = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(join(repoRoot(), 'packages', 'app', 'src', 'services', '__fixtures__', name)));
const referenceXml = () => strFromU8(unzipSync(bytes('reference.ork'))['rocket.ork']!);
const ork = (xml: string) => zipSync({ 'rocket.ork': strToU8(xml) });
const bodyMountOrk = () => ork(referenceXml()
  .replace(/<motormount>[\s\S]*?<\/motormount>/, '')
  .replace('<bodytube>', '<bodytube><motormount/>'));
const twoStageOrk = () => new Uint8Array(readFileSync(join(repoRoot(), 'packages/app/src/data/examples/two-stage.ork')));
/** Same arithmetic, same kernel, same tree: only float-identical paths are compared at this tolerance. */
const close = (actual: number | null, expected: number) => {
  expect(actual).not.toBeNull();
  expect(Math.abs(actual! - expected)).toBeLessThanOrEqual(1e-12 * Math.max(1, Math.abs(expected)));
};
const opened = async (data: Uint8Array, name: string) =>
  (await planHeadlessImport(await openHeadlessDesign(data, name, { network: 'forbid' }), { network: 'forbid' })).snapshot;
const FORMATS = [['reference.ork', 'ork'], ['rocksimTestRocket1.rkt', 'rkt'], ['Show-off.CDX1', 'cdx1']] as const;

async function fingerprintOf(...args: Parameters<typeof flightDesignFingerprint>): Promise<string> {
  const result = await flightDesignFingerprint(...args);
  expect(result).toMatch(/^fp1:[a-f0-9]{64}$/);
  return result!;
}

function twoMountDesign() {
  const tree = defaultTree();
  const first = motorMounts(tree)[0]!;
  const body = tree.components[0]!.children!.find(n => n.type === 'bodytube')!;
  const second = { ...first, id: 'second-mount', radialPosition: 0.005 };
  body.children!.push(second);
  return { tree, first: first.id!, second: second.id };
}

const savedOrk = (snapshot: DesignSnapshot) => {
  const { design } = prepareOrkExport({ snapshot, assigned: Object.entries(snapshot.mountMotors),
    unmatchedRefs: snapshot.unmatchedRefs ?? {}, exLibrary: () => [], flown: {}, flightData: {} });
  return ork(exportOrk(design));
};

async function sweepUnderNone(snapshot: DesignSnapshot, motor: MountMotor, allMounts = false) {
  const none = { ...snapshot, activeConfigId: null, mountMotors: {}, unmatchedRefs: {}, detachedOverrides: {} };
  const { tree } = resolveFlightState(none.tree, none.savedConfigs, none.activeConfigId, none.detachedOverrides, none.mountMotors);
  const mounts = motorMounts(tree).map(mount => ({ id: mount.id!, label: mount.name ?? 'Mount',
    diameterMm: 18, motorCount: 1, maxMotorLengthM: null }));
  const handle = OrkRocket.buildTree(engineTree(tree));
  const info = handle.staticInfo();
  handle.release();
  const entry = findDbMotor('C6', 18, MOTOR_DB, 'Estes')!;
  const targets = allMounts ? mounts : mounts.slice(0, 1);
  const result = await runBatchSweep({ tree, info, mounts, target: targets[0]!, targetMountIds: targets.map(mount => mount.id),
    splits: [], candidates: [{ ...entry, batchDelay: 5 }], assignedMountMotors: none.mountMotors,
    assignedMotors: {}, assignedMotorIds: {}, assignedIgnitions: {}, model: 'eb', autoDelay: false,
    launch: none.launch, rocketName: tree.name! },
  { signal: new AbortController().signal, designFingerprint: fingerprintOf(none) },
  { fetchSpec: async () => motor.spec, nozzleFor: async () => null, yieldToUi: () => Promise.resolve() });
  expect(result.rows).toHaveLength(1);
  expect(result.rows[0]?.error).toBeUndefined();
  const run = result.rows[0]!.run!;
  expect(run.batchMounts?.map(mount => mount.role)).toEqual(mounts.map(mount => targets.includes(mount) ? 'candidate' : 'empty'));
  expect(run.designFingerprint).toMatch(/^fp1:[a-f0-9]{64}$/);
  return run;
}

/** Batch's `eb` model flown directly, as a same-process oracle for a Batch row's apogee. */
async function ebApogee(state: DesignSnapshot): Promise<number> {
  const { run } = await simulateDesign(state, { aero: { aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false },
    yieldToUi: () => Promise.resolve(), publishedExit: () => null });
  return run.maxAltitude;
}

function expectStageReconstruction(out: DescribeFileResult) {
  let mass = 0;
  let moment = 0;
  for (const stage of out.stages) {
    if (stage.dryMassKg === null || stage.dryMassKg === 0) {
      expect(stage.dryCgM).toBeNull();
      if (stage.dryMassKg === null) {
        expect(stage.kind).toBe('strapOn');
        expect(out.stages.find(core => core.kind === 'stage' && core.stageIndex === stage.stageIndex)?.massIncludesStrapOns).toBe(true);
      }
      continue;
    }
    expect(stage.dryCgM).not.toBeNull();
    mass += stage.dryMassKg;
    moment += stage.dryMassKg * stage.dryCgM!;
  }
  // Compare at one part in 10^10 of the intact mass and first moment in these fixtures.
  expect(Math.abs(mass - out.analysis.dryMassKg)).toBeLessThanOrEqual(1e-10 * out.analysis.dryMassKg);
  if (out.analysis.dryCgM !== null) {
    const expected = out.analysis.dryMassKg * out.analysis.dryCgM;
    expect(Math.abs(moment - expected)).toBeLessThanOrEqual(1e-10 * Math.abs(expected));
  }
  for (const mount of out.mounts) {
    expect(out.stages.find(stage => stage.kind === 'stage' && stage.stageIndex === mount.stageIndex)?.name).toBe(mount.stageName);
  }
}

const fetchSpy = vi.fn(() => { throw new Error('describe must not fetch'); });
beforeEach(() => { fetchSpy.mockClear(); vi.stubGlobal('fetch', fetchSpy); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); expect(fetchSpy).not.toHaveBeenCalled(); });

describe('describeFile: dry statics on the shipped data, no flight', () => {
  it.each([false, true])('keeps the v0.232 E15W RockSim every-delay default and its text on /describe (staged=%s)', async staged => {
    const body = (serial: number) => `<BodyTube><SerialNo>${serial}</SerialNo>
      <OD>40</OD><ID>38</ID><Len>300</Len><IsMotorMount>1</IsMotorMount></BodyTube>`;
    const engine = (serial: number, delay: number, code: string, maker: string) => `<EngineSet><EngineCode>${code}</EngineCode>
      <EngineMfg>${maker}</EngineMfg><MountSerialNo>${serial}</MountSerialNo>
      <EjectionDelay>${delay}</EjectionDelay><IgnitionDelay>0</IgnitionDelay></EngineSet>`;
    const xml = staged ? `<RockSimDocument><DesignInformation><RocketDesign><StageCount>2</StageCount>
      <Stage3Parts>${body(3)}</Stage3Parts><Stage2Parts>${body(1)}${body(2)}</Stage2Parts>
      <SimulationResultsList><SimulationResults><Stage3Engines>${engine(3, 5, 'C6', 'Estes')}</Stage3Engines>
      <Stage2Engines>${engine(1, -1, 'E15W', 'AeroTech')}${engine(2, 10, 'E15W', 'AeroTech')}</Stage2Engines>
      </SimulationResults></SimulationResultsList></RocketDesign></DesignInformation></RockSimDocument>`
      : strFromU8(bytes('rocksimTestRocket1.rkt'))
      .replace(/<EngineCode>[^<]*<\/EngineCode>/g, '<EngineCode>E15W</EngineCode>')
      .replace(/<EngineMfg>[^<]*<\/EngineMfg>/g, '<EngineMfg>AeroTech</EngineMfg>')
      .replace(/<EjectionDelay>[^<]*<\/EjectionDelay>/g, '<EjectionDelay>-1</EjectionDelay>');
    const data = strToU8(xml);
    const current = await describeFile(data, 'every-delay.rkt');
    expect(current.designFingerprint).toBe(await fingerprintOf(await opened(data, 'every-delay.rkt')));
    if (staged) {
      const app = importRkt(xml);
      expect(app.configs?.flatMap(c => Object.values(c.ignitions ?? {}))).not.toContainEqual({ event: 'ejectioncharge', delay: 0 });
    }
    const isE15 = (motor: delayPolicy.DelayPolicyMotor) => motor.designation === 'E15W' && motor.manufacturerAbbrev === 'AeroTech';
    const currentDefault = thrustcurve.defaultDelay;
    const currentDisclosure = delayPolicy.revisedFixedDefault;
    vi.spyOn(thrustcurve, 'defaultDelay').mockImplementation(motor => isE15(motor) ? 10 : currentDefault(motor));
    vi.spyOn(delayPolicy, 'revisedFixedDefault').mockImplementation(motor => isE15(motor) ? undefined : currentDisclosure(motor));
    const previous = await describeFile(data, 'every-delay.rkt');
    expect(previous.notes.import.text).toContain('this takes 10 s');
    if (staged) {
      const oldLink = importOrk(await decodeShareFragment(previous.fragment));
      expect(oldLink.configs?.flatMap(c => Object.values(c.ignitions ?? {}))).toContainEqual({ event: 'ejectioncharge', delay: 0 });
    }
    // /describe keeps v0.232's default (10 s) and must not claim the app uses 7 s (v0.233 claim check).
    expect({ ...current, designFingerprint: null }).toEqual({ ...previous, designFingerprint: null });
    expect(current.notes.import.text).not.toContain('uses 7 s');
  });
  it('S8-b1 reports no dry CG or stability for a zero-mass design', async () => {
    const xml = referenceXml().replace('<stage>', '<stage><overridemass>0</overridemass>'
      + '<massoverridden>true</massoverridden><overridesubcomponentsmass>true</overridesubcomponentsmass>');
    const out = await describeFile(ork(xml), 'massless.ork');
    expect(out.analysis.dryMassKg).toBe(0);
    expect(out.analysis.cpM).not.toBeNull();
    expect(out.analysis.dryCgM).toBeNull();
    expect(out.analysis.stabilityCalibers).toBeNull();
    expect(out.notes.analysis.join(' ')).toMatch(/zero dry mass/i);
    expect(out.stages).toHaveLength(1);
    expect(out.stages[0]).toMatchObject({ dryMassKg: 0, dryCgM: null, massIncludesStrapOns: false });
    expectStageReconstruction(out);
  });

  it('S8-b2 preserves per-mount bore provenance', async () => {
    const rasaero = await describeFile(bytes('Show-off.CDX1'), 'Show-off.CDX1');
    expect(rasaero.mounts.length).toBeGreaterThan(0);
    expect(rasaero.mounts.every(m => m.boreAssumed === true)).toBe(true);
    const measured = await describeFile(bytes('reference.ork'), 'reference.ork');
    expect(measured.mounts[0]?.boreAssumed).toBe(false);
  });

  it('Dec21:S5a-g4 reports assumed and measured bores independently in one .ork', async () => {
    const tree: RocketTree = { components: [{ type: 'stage', children: [{
      type: 'bodytube', length: 0.4, outerRadius: 0.03, children: [
        { type: 'innertube', id: 'assumed', name: 'Assumed', length: 0.1, outerRadius: 0.01, thickness: 0.001,
          motorMount: true, boreAssumed: true },
        { type: 'innertube', id: 'measured', name: 'Measured', length: 0.1, outerRadius: 0.01, thickness: 0.001,
          motorMount: true, boreAssumed: false },
      ],
    }] }] };
    const out = await describeFile(ork(exportOrk({ name: 'Mixed bores', tree })), 'mixed-bores.ork');
    expect(out.mounts).toHaveLength(2);
    expect(out.mounts).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'Assumed', boreAssumed: true }),
      expect.objectContaining({ name: 'Measured', boreAssumed: false }),
    ]));
  });

  it.each(['mass', 'CG', 'both'] as const)('Dec21:S3a-b3 describes the marked RASAero overrides in dry analysis (%s)', async kind => {
    const filename = 'Wildman_Mach 2 this one.CDX1';
    const body = strToU8(strFromU8(bytes(filename))
      .replace(/<SustainerEngine>[^<]+/g, '<SustainerEngine>Z99999-NOPE  (AT)')
      .replace(/<SustainerLaunchWt>[^<]+/g, `<SustainerLaunchWt>${kind === 'CG' ? 0 : 7.3}`)
      .replace(/<SustainerCG>[^<]+/g, `<SustainerCG>${kind === 'mass' ? 0 : 31}`));
    const out = await describeFile(body, filename);
    const note = out.notes.analysis.find(text => text.includes('the import could not back out'));
    expect(note).toBeDefined();
    expect(note?.includes('dry mass')).toBe(kind !== 'CG');
    expect(note?.includes('center of gravity')).toBe(kind !== 'mass');
    if (kind === 'mass') expect(note).not.toContain('CG');
    const applied = out.notes.import?.text ?? '';
    expect(applied).toContain('Applied WITH the motor still included');
    expect(applied.includes('it still includes that motor’s weight.')).toBe(kind !== 'CG');
    expect(applied.includes('Its stated CG includes that motor too.')).toBe(kind === 'both');
    expect(/the stated CG of [^—]+ is used as it stands — it still includes that motor\./.test(applied)).toBe(kind === 'CG');
  }, 60_000);

  it('Dec21:S3a-b3 does not call a refused stage weight used as it stands', async () => {
    const filename = 'Complex.Two-Stage.CDX1';
    const out = await describeFile(strToU8(strFromU8(bytes(filename))
      .replace(/<(SustainerEngine|Booster1Engine)>[^<]+/g, '<$1>Z99999-NOPE  (AT)')
      .replace(/<Booster1LaunchWt>[^<]+/g, '<Booster1LaunchWt>0.5')
      .replace(/<Booster1CG>[^<]+/g, '<Booster1CG>0')), filename);
    const lines = (out.notes.import?.text ?? '').split('\n');
    const refused = lines.find(line => line.includes('NOT applied from the RASAero simulation'));
    const applied = lines.find(line => line.includes('Applied WITH the motor still included'));
    expect(refused).toContain('is LESS than');
    // Only the refused figure is replaced: the other one may have been applied.
    expect(refused).toContain('the app keeps its own figure');
    expect(refused).not.toContain('mass and CG');
    expect(refused).not.toContain('stated CG');
    expect(applied).toBeDefined();
    expect(applied!.match(/is used as it stands/g)).toHaveLength(1);
    expect(applied).not.toContain('Booster:');
  }, 60_000);

  it('Dec21:S3a-b3 names a stated CG that falls with the refused weight', async () => {
    const filename = 'Complex.Two-Stage.CDX1';
    const out = await describeFile(strToU8(strFromU8(bytes(filename))
      .replace(/<Booster1LaunchWt>[^<]+/g, '<Booster1LaunchWt>0.5')), filename);
    const refused = (out.notes.import?.text ?? '').split('\n').find(line => line.includes('NOT applied from the RASAero simulation'));
    expect(refused).toMatch(/Booster keeps its computed mass and CG: Its <Booster1LaunchWt> .* is LESS than .*<SustainerLaunchWt>/);
    expect(refused).toMatch(/<Booster1CG> .* gives the CG of the whole stack down to this stage\. .* needs both launch weights/);
    expect(refused?.match(/Booster keeps its computed/g)).toHaveLength(1);
  }, 60_000);

  it('Dec21:S3a-b3 names the balance point too when one of several stages is too heavy', async () => {
    const filename = 'Complex.Two-Stage.CDX1';
    const body = strToU8(strFromU8(bytes(filename))
      .replace(/<(SustainerEngine|Booster1Engine)>[^<]+/g, '<$1>Z99999-NOPE  (AT)')
      .replace(/<(SustainerCG|Booster1CG)>[^<]+/g, '<$1>0'));
    const out = await describeFile(body, filename);
    expect(out.notes.analysis.find(text => text.includes('the import could not back out'))).toContain('dry mass and center of gravity');
  }, 60_000);

  it('J23-L4 counts the leading kernel warning notes separately from app analysis', async () => {
    const real = KERNEL_HANDLES.build;
    vi.spyOn(KERNEL_HANDLES, 'build').mockImplementation(engine => {
      const rocket = real(engine), staticInfo = rocket.staticInfo.bind(rocket);
      rocket.staticInfo = () => ({ ...staticInfo(), warningTexts: ['[Warning.Other] Fixture warning'] });
      rocket.dragSweep = () => { throw new Error('Fixture drag failure'); };
      return rocket;
    });
    const out = await describeFile(bytes('reference.ork'), 'reference.ork');
    expect(out.analysisWarningCount).toBe(out.notes.analysis.findIndex(text => text.includes('Fixture drag failure')));
    expect(out.analysisWarningCount).toBeGreaterThan(0);
    expect(out.notes.analysis[0]).toContain('Fixture warning');
    expect(out.notes.analysis.slice(out.analysisWarningCount).join(' ')).toContain('Fixture drag failure');
  });
  it.each(readdirSync(join(repoRoot(), 'packages', 'app', 'src', 'services', '__fixtures__'))
    .filter(name => /\.(ork|rkt|cdx1)$/i.test(name)).sort())('%s: aero provenance and mount multiplicity', async file => {
    const out = await describeFile(bytes(file), file);
    expect(out.analysis.aeroModel).toBe('classic');
    expect(out.analysis.rogersKbf).toBe(true);
    for (const { count, placement } of out.mounts) {
      expect(placement.motorsPerTube * placement.podCopies * placement.strapOnCopies * placement.enclosingClusterCopies).toBe(count);
    }
    const imported = await openHeadlessDesign(bytes(file), file, { network: 'forbid' });
    const plan = await planHeadlessImport(imported, { network: 'forbid' });
    const source = plan.snapshot;
    const ids = motorMounts(source.tree).map(m => m.id!);
    const id = launchMountOf(source.tree, ids);
    expect(out.launchMount).toBe(id === null ? null : `m${ids.indexOf(id) + 1}`);
    const ref = id === null ? undefined : (imported.configs?.find(c => c.id === source.activeConfigId)?.motors ?? imported.motors)[id];
    const delay = ref?.autoDelay || ref?.rktEveryDelay ? undefined
      : ref?.statedDelay;
    expect(motorLinkParams(out.fragment).delayHint).toBe(delay ?? null);
  }, 60_000);

  it.each(FORMATS)('%s: SI, dry basis and the Design tab conditions, finite JSON only', async (file, format) => {
    const out = await describeFile(bytes(file), file);
    expect(out.sourceFormat).toBe(format);
    const a = out.analysis;
    expect(a.basis).toBe(DESCRIBE_BASIS);
    expect(a.aeroModel).toBe('classic');
    expect(a.rogersKbf).toBe(true);
    expect([a.mach, a.angleOfAttackRad, a.cdEstimate.mach, a.cdEstimate.powerState]).toEqual([0.3, 0, 0.3, 'off']);
    close(a.cdEstimate.referenceAreaM2, Math.PI * a.referenceDiameterM ** 2 / 4);
    // One caliber is the reference diameter; the margin is measured from the dry CG.
    expect(Math.abs(a.stabilityCalibers! - (a.cpM! - a.dryCgM!) / a.referenceDiameterM)).toBeLessThan(1e-9);
    expect(JSON.parse(JSON.stringify(out))).toEqual(out);
    expect(out.fragment.startsWith('#d=1.')).toBe(true);
    expect(out.fragment).toMatch(new RegExp(`^#d=1\\.[A-Za-z0-9_-]+(?:&delay=${DELAY_HINT_GRAMMAR.source.slice(1, -1)})?$`));
  }, 60_000);

  it.each(FORMATS)('%s: the dry figures are the flight build\'s own, and Cd is the Design tab\'s loaded figure', async file => {
    const out = await describeFile(bytes(file), file);
    const flown = await simulateFile(bytes(file), file, { reportSeries: 'summary', network: 'forbid' });
    const info = flown.build.info;
    close(out.analysis.dryMassKg, info.massEmpty);
    close(out.analysis.dryCgM, info.cgEmpty);
    close(out.analysis.cpM, shownCp(info));
    close(out.analysis.lengthM, info.length);
    close(out.analysis.referenceDiameterM, info.refDiameter);
    // App's designCd memo reads the build WITH the opened motors; power-off drag does not depend on them.
    const s = await opened(bytes(file), file);
    const state = { ...s, ...resolveFlightState(s.tree, s.savedConfigs, s.activeConfigId, {}, s.mountMotors) };
    const d = deriveLaunchInputs(state, APP_DEFAULT_AERO);
    expect(d.assigned.length).toBeGreaterThan(0);
    const loadedCd = await withKernel(() => {
      const built = buildDesign(designBuildInputOf({ tree: state.tree, assigned: d.assigned, effectiveKbf: true,
        effectiveSupersonic: false, measuredDryMassKg: s.measured.massKg, primaryMountId: d.primaryMountId,
        currentSetKey: d.currentSetKey }), KERNEL_HANDLES);
      if ('error' in built) throw new Error(built.error);
      return designCdOf(built.rocket);
    });
    close(out.analysis.cdEstimate.value, loadedCd!);
  }, 60_000);

  it('gives no CP or margin, with a note, when nothing produces normal force', async () => {
    const xml = referenceXml().replace(/<nosecone>[\s\S]*?<\/nosecone>/, '').replace(/<trapezoidfinset>[\s\S]*?<\/trapezoidfinset>/, '');
    const out = await describeFile(ork(xml), 'bare.ork');
    expect(out.analysis.cpM).toBeNull();
    expect(out.analysis.stabilityCalibers).toBeNull();
    expect(out.notes.analysis.join(' ')).toMatch(/no aerodynamic normal force|produces aerodynamic normal force/);
    expect(Number.isFinite(out.analysis.dryMassKg)).toBe(true);
  }, 60_000);

  it('a motorless and an unmatched-motor design are both described', async () => {
    const motorless = await describeFile(ork(referenceXml().replace(/<motor configid[\s\S]*?<\/motor>/, '')), 'motorless.ork');
    expect(motorless.mounts).toHaveLength(1);
    expect(motorless.notes.export.some(n => /Motor selections were removed/.test(n))).toBe(false);
    const unknown = await describeFile(ork(referenceXml().replace(/<designation>[^<]*<\/designation>/, '<designation>Z99999-NOPE</designation>')), 'unknown.ork');
    expect(unknown.notes.import.text).toMatch(/Z99999-NOPE/);
    expect(unknown.mounts).toEqual(motorless.mounts);
    close(unknown.analysis.dryMassKg, motorless.analysis.dryMassKg);
    expect(unknown.notes.export.join(' ')).toMatch(/unmatched references included/);
    const source = await opened(ork(referenceXml().replace(/<designation>[^<]*<\/designation>/, '<designation>Z99999-NOPE</designation>')), 'unknown.ork');
    expect(source.savedConfigs.some(c => Object.keys(c.unmatchedRefs ?? {}).length > 0)).toBe(true);
    for (const c of motorFreeProjection(source).savedConfigs) {
      expect(['unmatched', 'unmatchedRefs', 'motorLoadoutRefusal'].filter(key => key in c)).toEqual([]);
    }
  }, 60_000);

  it('builds only once it holds the kernel lock (the import before it runs outside)', async () => {
    let release!: () => void;
    const holder = withKernel(() => new Promise<void>(resolve => { release = resolve; }));
    const build = vi.spyOn(KERNEL_HANDLES, 'build');
    const pending = describeFile(bytes('reference.ork'), 'reference.ork');
    // Long enough for the whole import (all of it outside the lock) to finish.
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(build).not.toHaveBeenCalled();
    release();
    await holder;
    await expect(pending).resolves.toMatchObject({ name: 'Reference Rocket' });
    expect(build).toHaveBeenCalled();
  }, 60_000);

  it('refuses a design the kernel will not build, then the lock serves the next one', async () => {
    const build = vi.spyOn(KERNEL_HANDLES, 'build').mockImplementation(() => { throw new Error('test kernel refusal'); });
    const err = await describeFile(bytes('reference.ork'), 'reference.ork').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SimulateDesignError);
    expect(err).toMatchObject({ kind: 'build', message: expect.stringContaining('test kernel refusal') });
    build.mockRestore();
    await expect(describeFile(bytes('reference.ork'), 'reference.ork')).resolves.toMatchObject({ name: 'Reference Rocket' });
  }, 60_000);

  it('refuses an essential non-finite figure; a missing CG or Cd is null with a note', async () => {
    const real = KERNEL_HANDLES.build;
    const patch = (info: Record<string, number>, sweepThrows = false) => vi.spyOn(KERNEL_HANDLES, 'build').mockImplementation(engine => {
      const rocket = real(engine);
      const staticInfo = rocket.staticInfo.bind(rocket);
      rocket.staticInfo = () => ({ ...staticInfo(), ...info });
      if (sweepThrows) rocket.dragSweep = () => { throw new Error('test sweep refusal'); };
      return rocket;
    });
    patch({ massEmpty: NaN });
    await expect(describeFile(bytes('reference.ork'), 'reference.ork')).rejects.toMatchObject({ kind: 'build', message: expect.stringMatching(/dry mass/) });
    vi.restoreAllMocks();
    patch({ cgEmpty: NaN }, true);
    const out = await describeFile(bytes('reference.ork'), 'reference.ork');
    expect(out.analysis.dryCgM).toBeNull();
    expect(out.analysis.cdEstimate.value).toBeNull();
    expect(out.notes.analysis.join(' ')).toMatch(/dry CG[\s\S]*test sweep refusal|test sweep refusal[\s\S]*dry CG/);
    expect(JSON.stringify(out)).not.toMatch(/NaN|Infinity/);
  }, 60_000);
});

describe('describeFile: mounts', () => {
  it.each([0, 0.012, -0.008])('OWNER-3 reports the kernel mount aft end with stored overhang %s m', async overhang => {
    const input = ork(referenceXml().replace(/<overhang>[^<]*<\/overhang>/,
      overhang === 0 ? '' : `<overhang>${overhang}</overhang>`));
    const out = await describeFile(input, 'mount.ork');
    expect(out.mounts).toHaveLength(1);
    const [mount] = out.mounts;
    const source = await opened(input, 'mount.ork');
    const expected = await withKernel(() => {
      const rocket = KERNEL_HANDLES.build(engineTree(source.tree));
      try {
        const info = rocket.componentInfo(motorMounts(source.tree)[0]!.id!);
        return info.positionX + info.length;
      } finally {
        rocket.release();
      }
    });
    close(mount!.aftM, expected);
    expect(mount!.aftM).toBeGreaterThanOrEqual(0);
    expect(mount!.aftM).toBeLessThanOrEqual(out.analysis.lengthM);
    expect(mount!.motorOverhangM).toBe(overhang);
  });

  it.each([
    { name: 'null position', fault: { positionX: null } },
    { name: 'null length', fault: { length: null } },
    { name: 'non-finite length', fault: { length: Infinity } },
    { name: 'unknown body tube id', fault: null },
  ])('OWNER-3 names a mount with $name once', async ({ fault }) => {
    const bodyMount = fault === null;
    const input = bodyMount ? bodyMountOrk() : bytes('reference.ork');
    const real = KERNEL_HANDLES.build;
    vi.spyOn(KERNEL_HANDLES, 'build').mockImplementation(engine => {
      const rocket = real(engine);
      const componentInfo = rocket.componentInfo.bind(rocket);
      const mountId = motorMounts(engine)[0]!.id;
      rocket.componentInfo = id => {
        if (id !== mountId) return componentInfo(id);
        if (fault === null) return componentInfo('missing');
        // The bridge emits JSON null for a non-finite position or length.
        return Object.assign(componentInfo(id), fault);
      };
      return rocket;
    });
    const out = await describeFile(input, 'reference.ork');
    expect(out.mounts).toHaveLength(1);
    expect(out.mounts[0]!.aftM).toBeNull();
    const notes = out.notes.analysis.slice(out.analysisWarningCount);
    const aftNotes = notes.filter(n => n.includes('aft end'));
    expect(aftNotes).toEqual([expect.stringContaining(bodyMount ? '“Body Tube”' : '“Inner Tube”')]);
    expect(notes.filter(n => n.includes('extent'))).toEqual(bodyMount ? aftNotes : []);
    if (bodyMount) expect(aftNotes[0]).toContain('is partial');
  });

  it.each([
    { name: 'body tube', input: bodyMountOrk, index: 0, length: 0.370 },
    { name: 'two-stage booster', input: twoStageOrk, index: 1, length: 0.150 },
  ])('OWNER-3 preserves stage geometry when only the $name mount lookup fails', async ({ input, index, length }) => {
    const body = input();
    const baseline = await describeFile(body, 'mount.ork');
    const real = KERNEL_HANDLES.build;
    vi.spyOn(KERNEL_HANDLES, 'build').mockImplementation(engine => {
      const rocket = real(engine);
      const componentInfo = rocket.componentInfo.bind(rocket);
      const mountId = motorMounts(engine)[index]!.id;
      let failMountLookup = true;
      rocket.componentInfo = id => {
        if (id !== mountId || !failMountLookup) return componentInfo(id);
        // The mount reads the station first. The stage's separate read still has geometry.
        failMountLookup = false;
        if (index === 0) return componentInfo('missing');
        return { ...componentInfo(id), length: Infinity };
      };
      return rocket;
    });
    const out = await describeFile(body, 'mount.ork');
    expect(out.mounts[index]!.aftM).toBeNull();
    close(out.stages[index]!.lengthM, length);
    expect(JSON.stringify(out.stages)).toBe(JSON.stringify(baseline.stages));
    expect(out.notes.analysis.filter(n => n.includes('aft end')))
      .toEqual([expect.stringContaining(`“${baseline.mounts[index]!.name}”`)]);
    expect(out.notes.analysis.some(n => n.includes('extent'))).toBe(false);
  });

  it('notes when no motor can be placed because the design has no motor mount', async () => {
    const xml = referenceXml().replace(/<motormount>[\s\S]*?<\/motormount>/g, '');
    const out = await describeFile(ork(xml), 'no-mount.ork');
    expect(out.mounts).toEqual([]);
    expect(out.launchMount).toBeNull();
    expect(out.notes.analysis.join(' ')).toMatch(/no motor mount.*no motor can be placed/);
    const mounted = await describeFile(bytes('reference.ork'), 'reference.ork');
    expect(mounted.notes.analysis.join(' ')).not.toMatch(/no motor mount/);
  }, 60_000);

  const mountXml = (extra: string) => referenceXml().replace('<clusterconfiguration>single</clusterconfiguration>', extra);
  it('counts a cluster, reads the bore from the tube and the stored length limit (zero is real)', async () => {
    const inner = /<innertube>[\s\S]*?<outerradius>([^<]+)<\/outerradius>\s*<thickness>([^<]+)<\/thickness>/.exec(referenceXml())!;
    const bore = 2 * (Number(inner[1]) - Number(inner[2]));
    for (const [extra, count, limit] of [
      ['<clusterconfiguration>4-ring</clusterconfiguration>', 4, null],
      ['<clusterconfiguration>single</clusterconfiguration><maxmotorlength>0.07</maxmotorlength>', 1, 0.07],
      ['<clusterconfiguration>single</clusterconfiguration><maxmotorlength>0</maxmotorlength>', 1, 0],
    ] as const) {
      const [m] = (await describeFile(ork(mountXml(extra)), 'mount.ork')).mounts;
      expect(m).toMatchObject({ key: 'm1', name: 'Inner Tube', stageIndex: 0, stageName: 'Sustainer', count, maxMotorLengthM: limit });
      close(m!.diameterM, bore);
    }
  }, 60_000);

  it.each([
    ['', null, null], ['<measuredmass>0.23</measuredmass>', 0.23, null], ['<measuredcg>0.12</measuredcg>', null, 0.12],
  ] as const)('returns independent measured figures from %s', async (tags, measuredMassKg, measuredCgM) => {
    const xml = referenceXml().replace(/(<rocket(?:\s[^>]*)?>)/, `$1${tags}`);
    const out = await describeFile(ork(xml), 'measured.ork');
    expect(out.analysis).toMatchObject({ measuredMassKg, measuredCgM });
  });

  it('multiplies by pod instances, keeps stage order, and fits a case airframe to its outside', async () => {
    const tube = (id: string, extra: Record<string, unknown>) => ({ type: 'innertube', id, name: id, length: 0.08, outerRadius: 0.0095,
      thickness: 0.0005, motorMount: true, position: { method: 'bottom', offset: 0 }, ...extra }) as ComponentNode;
    const tree = { name: 'Pods', components: [
      { type: 'stage', id: 's1', name: 'Upper', children: [
        { type: 'nosecone', id: 'n1', length: 0.1, aftRadius: 0.025, thickness: 0.002 },
        { type: 'bodytube', id: 'b1', length: 0.5, outerRadius: 0.025, thickness: 0.0005, children: [
          tube('Core', {}),
          { type: 'podset', id: 'p1', name: 'Pods', instanceCount: 3, radiusMethod: 'relative', radiusOffset: 0, angleOffset: 0,
            position: { method: 'bottom', offset: 0 }, children: [
              { type: 'bodytube', id: 'pb', length: 0.7, outerRadius: 0.04, thickness: 0.0005, children: [
                tube('Pod mount', { cluster: '4-ring', position: { method: 'bottom', offset: -0.02 } }),
              ] },
            ] },
        ] },
      ] },
      { type: 'stage', id: 's2', name: 'Lower', children: [
        { type: 'bodytube', id: 'b2', name: 'Case', length: 0.3, outerRadius: 0.0145, thickness: 0.001, motorMount: true, caseAirframe: true },
      ] },
    ] as ComponentNode[] };
    const out = await describeFile(ork(exportOrk({ name: 'Pods', tree })), 'pods.ork');
    expect(out.mounts.map(m => [m.key, m.name, m.stageIndex, m.stageName, m.count]))
      .toEqual([['m1', 'Core', 0, 'Upper', 1], ['m2', 'Pod mount', 0, 'Upper', 12], ['m3', 'Case', 1, 'Lower', 1]]);
    close(out.mounts[2]!.diameterM, 0.029);
    expect(out.stages.map(stage => [stage.kind, stage.name])).toEqual([['stage', 'Upper'], ['stage', 'Lower']]);
    close(out.stages[0]!.foreM, 0);
    close(out.stages[0]!.lengthM, 0.6);
    close(out.stages[0]!.maxDiameterM, 0.05);
    const [sustainer, pod, booster] = out.mounts;
    const [upper, lower] = out.stages;
    expect(booster!.aftM).toBeGreaterThan(sustainer!.aftM!);
    close(sustainer!.aftM, upper!.foreM + upper!.lengthM);
    close(pod!.aftM, upper!.foreM + upper!.lengthM - 0.02);
    close(booster!.aftM, lower!.foreM + lower!.lengthM);
    const core = tree.components[0]!.children![1]!;
    core.children = core.children!.filter(node => node.type !== 'podset');
    const withoutPods = await describeFile(ork(exportOrk({ name: 'Without pods', tree })), 'without-pods.ork');
    expect(out.stages[0]!.dryMassKg!).toBeGreaterThan(withoutPods.stages[0]!.dryMassKg!);
    close(out.stages[1]!.dryMassKg, withoutPods.stages[1]!.dryMassKg!);
    expectStageReconstruction(out);
  }, 60_000);

  it('multiplies by strap-on (parallel stage) instances and the strap-on mount\'s own cluster', async () => {
    const coreNoseLength = 0.1;
    const coreBodyLength = 0.5;
    const strapMountOffset = -0.03;
    const tree = { name: 'Strap-ons', components: [
      { type: 'stage', id: 's1', name: 'Core stage', children: [
        { type: 'nosecone', id: 'n1', length: coreNoseLength, aftRadius: 0.025, thickness: 0.002 },
        { type: 'bodytube', id: 'b1', length: coreBodyLength, outerRadius: 0.025, thickness: 0.0005, children: [
          { type: 'innertube', id: 'core', name: 'Core', length: 0.08, outerRadius: 0.0095, thickness: 0.0005,
            motorMount: true, position: { method: 'bottom', offset: 0 } },
          { type: 'parallelstage', id: 'ps', name: 'Strap-ons', instanceCount: 2, separationEvent: 'never',
            radiusMethod: 'relative', radiusOffset: 0, angleOffset: 0, position: { method: 'bottom', offset: 0 }, children: [
              { type: 'nosecone', id: 'pn', length: 0.05, aftRadius: 0.012, thickness: 0.002 },
              { type: 'bodytube', id: 'pb', length: 0.25, outerRadius: 0.012, thickness: 0.0005, children: [
                { type: 'innertube', id: 'pm', name: 'Strap-on mount', length: 0.08, outerRadius: 0.0095, thickness: 0.0005,
                  motorMount: true, cluster: '4-ring', position: { method: 'bottom', offset: strapMountOffset } },
              ] },
            ] },
        ] },
      ] },
    ] as ComponentNode[] };
    const out = await describeFile(ork(exportOrk({ name: 'Strap-ons', tree })), 'strapons.ork');
    expect(out.launchMount).toBe('m1');
    const withMotors = await describeFile(ork(exportOrk({ name: 'Strap-ons', tree, motors: {
      core: { designation: 'Missing-core', manufacturer: 'Test', diameter: 0.018, length: 0.07, delay: 5 },
      pm: { designation: 'Missing-strap', manufacturer: 'Test', diameter: 0.018, length: 0.07, delay: 7 },
    } })), 'strapons.ork');
    expect(motorLinkParams(withMotors.fragment).delayHint).toBe(5);
    const emptyCore = await describeFile(ork(exportOrk({ name: 'Strap-ons', tree, motors: {
      pm: { designation: 'Missing-strap', manufacturer: 'Test', diameter: 0.018, length: 0.07, delay: 7 },
    } })), 'strapons.ork');
    expect(emptyCore.notes.export.join(' ')).toContain('This link carries no delay hint.');
    // Instance counts and the cluster are this test's own inputs: 2 strap-ons × a 4-motor cluster.
    expect(out.mounts.map(m => [m.name, m.stageIndex, m.stageName, m.count]))
      .toEqual([['Core', 0, 'Core stage', 1], ['Strap-on mount', 0, 'Core stage', 8]]);
    expect(out.mounts[1]!.placement).toEqual({
      inPod: false, inStrapOn: true, motorsPerTube: 4, podCopies: 1, strapOnCopies: 2, enclosingClusterCopies: 1,
    });
    expect(out.stages).toMatchObject([
      { kind: 'stage', stageIndex: 0, name: 'Core stage', count: 1, massIncludesStrapOns: false },
      { kind: 'strapOn', stageIndex: 0, name: 'Strap-ons', count: 2, massIncludesStrapOns: false },
    ]);
    close(out.stages[1]!.foreM, 0.3);
    close(out.stages[1]!.lengthM, 0.3);
    close(out.stages[1]!.maxDiameterM, 0.024);
    close(out.mounts[1]!.aftM, coreNoseLength + coreBodyLength + strapMountOffset);
    expect(out.stages[1]!.dryMassKg!).toBeGreaterThan(0);
    expectStageReconstruction(out);
  }, 60_000);

  it('keeps a pod recovery device on its booster and separates all nested mount factors', async () => {
    const tree = { components: [{ type: 'stage', id: 'core', children: [
      { type: 'bodytube', length: 0.8, outerRadius: 0.05, children: [
        { type: 'parallelstage', id: 'strap', instanceCount: 2, children: [
          { type: 'bodytube', length: 0.4, outerRadius: 0.035, children: [
            { type: 'podset', id: 'pods', instanceCount: 3, children: [
              { type: 'bodytube', length: 0.3, outerRadius: 0.025, children: [
                { type: 'parachute', id: 'chute', name: 'Pod chute', diameter: 0.3, deployEvent: 'apogee', deployAltitude: 250 },
                { type: 'streamer', name: 'Ribbon', stripLength: 0.5, stripWidth: 0.025, deployEvent: 'apogee', deployAltitude: 250 },
                { type: 'innertube', length: 0.2, outerRadius: 0.011, cluster: 'double', children: [
                  { type: 'innertube', id: 'nested', motorMount: true, length: 0.08, outerRadius: 0.005, cluster: '3-ring' },
                ] },
              ] },
            ] },
          ] },
        ] },
      ] },
    ] }] as ComponentNode[] };
    const configs = [{ id: 'selected', isDefault: true, name: 'Selected', motors: {},
      deployments: { chute: { deployEvent: 'altitude', deployAltitude: 125, deployDelay: 2 } },
    }];
    const out = await describeFile(ork(exportOrk({ name: 'Nested mount', tree, configs })), 'nested.ork');
    expect(out.mounts).toHaveLength(1);
    expect(out.mounts[0]).toMatchObject({ count: 36, placement: {
      inPod: true, inStrapOn: true, motorsPerTube: 3, podCopies: 3, strapOnCopies: 2, enclosingClusterCopies: 2,
    } });
    expect(out.stages.map(s => s.recovery)).toEqual([[], [
      { kind: 'parachute', name: 'Pod chute', diameterM: 0.3, deployEvent: 'altitude', deployAltitudeM: 125, deployDelayS: 2 },
      { kind: 'streamer', name: 'Ribbon', stripLengthM: 0.5, stripWidthM: 0.025, deployEvent: 'apogee', deployAltitudeM: null, deployDelayS: 0 },
    ]]);
  }, 60_000);
});

describe('describeFile: stage geometry and dry mass partition', () => {
  const stage = (id: string, children: ComponentNode[]): ComponentNode => ({ type: 'stage', id, name: id, children });
  const shell = (id: string, length: number, outerRadius: number): ComponentNode => ({
    type: 'bodytube', id, name: id, length, outerRadius, thickness: 0.001, density: 600,
  });
  const withStraps = (id: string, coreMass?: number, strapMass?: number): ComponentNode => stage(id, [{
    ...shell(`${id} shell`, 0.5, 0.025), overrideMass: coreMass, children: [
      { type: 'parallelstage', id: `${id} straps`, name: `${id} straps`, instanceCount: 2,
        radiusMethod: 'relative', radiusOffset: 0, position: { method: 'bottom', offset: 0 },
        children: [{ ...shell(`${id} strap shell`, 0.2, 0.012), overrideMass: strapMass }] },
    ],
  }]);
  const design = (...components: ComponentNode[]) => ork(exportOrk({ name: 'Stage test', tree: { components } }));

  it('uses the intact single-stage figures and body diameter', async () => {
    const out = await describeFile(bytes('reference.ork'), 'reference.ork');
    expect(out.stages).toHaveLength(1);
    expect(out.stages[0]).toMatchObject({ kind: 'stage', stageIndex: 0, count: 1, foreM: 0 });
    close(out.stages[0]!.lengthM, out.analysis.lengthM);
    close(out.stages[0]!.maxDiameterM, out.analysis.referenceDiameterM);
    expectStageReconstruction(out);
  });

  it('matches the drawing for both stages of the bundled two-stage example', async () => {
    const input = twoStageOrk();
    const out = await describeFile(input, 'two-stage.ork');
    const drawing = resolveTransitionRadii((await opened(input, 'two-stage.ork')).tree);
    expect(out.stages.map(entry => [entry.kind, entry.stageIndex, entry.name])).toEqual([
      ['stage', 0, 'Sustainer'], ['stage', 1, 'Booster'],
    ]);
    for (const [index, node] of stages(drawing).entries()) {
      const bodies = node.children!.filter(part => ['bodytube', 'nosecone', 'transition'].includes(part.type));
      close(out.stages[index]!.maxDiameterM, 2 * Math.max(...bodies.map(drawnRadius)));
    }
    close(out.stages[1]!.foreM, out.stages[0]!.lengthM);
    expectStageReconstruction(out);
  });

  it('reports three axial stages in order and honours a component subtree mass and CG override', async () => {
    const covered: ComponentNode = {
      ...shell('Covered shell', 0.4, 0.03),
      overrideMass: 0.2, overrideCGX: 0.13, overrideSubcomponentsMass: true, overrideSubcomponentsCG: true,
      children: [{ type: 'masscomponent', id: 'ballast', mass: 0.1, position: { method: 'top', offset: 0.2 } }],
    };
    const input = design(stage('Top', [shell('Top shell', 0.2, 0.02)]), stage('Middle', [covered]),
      stage('Bottom', [shell('Bottom shell', 0.4, 0.035)]));
    const out = await describeFile(input, 'three-stage.ork');
    expect(out.stages.map(entry => entry.name)).toEqual(['Top', 'Middle', 'Bottom']);
    close(out.stages[1]!.dryMassKg, 0.2);
    close(out.stages[1]!.dryCgM, out.stages[1]!.foreM + 0.13);
    expectStageReconstruction(out);
  });

  it('reconstructs the committed Three-stage rocket.CDX1 fixture', async () => {
    const file = 'Three-stage rocket.CDX1';
    const out = await describeFile(bytes(file), file);
    expect(out.stages.map(entry => [entry.kind, entry.stageIndex])).toEqual([['stage', 0], ['stage', 1], ['stage', 2]]);
    expectStageReconstruction(out);
  });

  it('reports zero masses and null CGs for two massless axial stages', async () => {
    const massless = (name: string) => ({ ...stage(name, [shell(`${name} shell`, 0.3, 0.025)]),
      overrideMass: 0, overrideSubcomponentsMass: true });
    const out = await describeFile(design(massless('Upper'), massless('Lower')), 'massless-stages.ork');
    expect(out.stages).toMatchObject([{ dryMassKg: 0, dryCgM: null }, { dryMassKg: 0, dryCgM: null }]);
    expectStageReconstruction(out);
  });

  it.each([true, false])('merges a whole-stage override with its straps (subcomponents flag %s)', async flag => {
    const core = { ...withStraps('Core', 0.04, 0.08), overrideMass: 0.1, overrideSubcomponentsMass: flag };
    const out = await describeFile(design(core), 'whole-stage-override.ork');
    expect(out.stages).toMatchObject([
      { kind: 'stage', massIncludesStrapOns: true },
      { kind: 'strapOn', count: 2, dryMassKg: null, dryCgM: null, massIncludesStrapOns: false },
    ]);
    expect(out.notes.analysis.filter(note => note.includes('strap-ons'))).toEqual([expect.stringContaining('A mass or CG override on “Core”')]);
    expectStageReconstruction(out);
  });

  it('merges only the straps under an unflagged zero-CG override', async () => {
    const core = withStraps('Core');
    core.children![0]!['overrideCGX'] = 0;
    core.children!.push(withStraps('Other').children![0]!);
    const out = await describeFile(design(core), 'local-cg-override.ork');
    expect(out.stages).toMatchObject([
      { name: 'Core', massIncludesStrapOns: true }, { name: 'Core straps', dryMassKg: null, dryCgM: null },
      { name: 'Other straps', massIncludesStrapOns: false },
    ]);
    expect(out.stages[2]!.dryMassKg!).toBeGreaterThan(0);
    expect(out.notes.analysis.filter(note => note.includes('strap-ons'))).toEqual([expect.stringContaining('A mass or CG override on “Core shell”')]);
    expectStageReconstruction(out);
  });

  it('books each stage its own override when two stages share a dry CG', async () => {
    // Equal CGs: a swap of the two masses would keep the total and the first moment.
    const upper = stage('Upper', [{ ...shell('Upper shell', 0.3, 0.025), overrideMass: 0.2, overrideCGX: 0.25 }]);
    const lower = stage('Lower', [{ ...shell('Lower shell', 0.3, 0.025), overrideMass: 0.1, overrideCGX: -0.05 }]);
    const out = await describeFile(design(upper, lower), 'same-cg.ork');
    close(out.stages[0]!.dryCgM, out.stages[1]!.dryCgM!);
    close(out.stages[0]!.dryMassKg, 0.2);
    close(out.stages[1]!.dryMassKg, 0.1);
    expectStageReconstruction(out);
  });

  it('keeps split figures when every dry CG sits at the nose tip', () => {
    // Codex's shipped-kernel probe: 0.226 kg and 0.162 kg, each with its CG at 0 m; the intact build said 8.94e-18 m.
    const entries = [{ dryMassKg: 0.226, dryCgM: 0 }, { dryMassKg: 0.162, dryCgM: 0 }];
    const intact = { dryMassKg: 0.388, dryCgM: 8.94e-18 };
    expect(stagePartitionReconstructs(entries, intact, 0.5)).toBe(true);
    // A real split error at the same scale still fails.
    expect(stagePartitionReconstructs(entries, { dryMassKg: 0.388, dryCgM: 1e-6 }, 0.5)).toBe(false);
    expect(stagePartitionReconstructs(entries, { dryMassKg: 0.389, dryCgM: 0 }, 0.5)).toBe(false);
  });

  it.each([['podset', 3], ['parallelstage', 3]])('counts every flown copy of strap-ons nested in a %s', async (outer, copies) => {
    const inner: ComponentNode = { type: 'parallelstage', id: 'inner', name: 'Inner straps', instanceCount: 2,
      radiusMethod: 'relative', radiusOffset: 0, position: { method: 'bottom', offset: 0 }, children: [{
        ...shell('Inner shell', 0.1, 0.008), children: [{ type: 'innertube', id: 'inner mount', name: 'Inner mount', length: 0.05,
          outerRadius: 0.006, thickness: 0.0005, motorMount: true, position: { method: 'bottom', offset: 0 } }] }] };
    const core = stage('Core', [{ ...shell('Core shell', 0.5, 0.025), children: [{ type: outer as ComponentNode['type'], id: 'outer', name: 'Outer',
      instanceCount: copies, radiusMethod: 'relative', radiusOffset: 0, position: { method: 'bottom', offset: 0 },
      children: [{ ...shell('Outer shell', 0.3, 0.012), children: [inner] }] }] }]);
    const out = await describeFile(design(core), 'nested.ork');
    const strap = out.stages.find(entry => entry.name === 'Inner straps')!;
    const mount = out.mounts.find(m => m.name === 'Inner mount')!;
    expect(strap.count).toBe(copies * 2);
    expect(strap.count).toBe(mount.count);
    expectStageReconstruction(out);
  }, 60_000);

  it('names the part that carries a merging override, and the stage once when the stage carries it', async () => {
    // The .ork importer names an unnamed tube "Body Tube"; DISPLAY_NAME covers a tree that reaches the service unnamed.
    const onTube = withStraps('Core');
    delete onTube.children![0]!.name;
    onTube.children![0]!['overrideMass'] = 0.05;
    const tube = await describeFile(design(onTube), 'unnamed-tube.ork');
    expect(tube.notes.analysis.filter(note => note.includes('strap-ons'))).toEqual([
      'A mass or CG override on “Body Tube” in “Core” leaves the affected strap-ons without separate dry figures. The stage\'s dry mass and CG include them.',
    ]);
    const onStage = { ...withStraps('Core'), overrideMass: 0.1 };
    const whole = await describeFile(design(onStage), 'stage-override.ork');
    expect(whole.notes.analysis.filter(note => note.includes('strap-ons'))).toEqual([
      'A mass or CG override on “Core” leaves the affected strap-ons without separate dry figures. The stage\'s dry mass and CG include them.',
    ]);
  });

  it(`keeps every stage's dry figures at exactly ${MAX_STAGE_PARTITIONS} separate entries`, async () => {
    const many = Array.from({ length: MAX_STAGE_PARTITIONS }, (_, i) => stage(`S${i}`, [shell(`S${i} shell`, 0.1, 0.02)]));
    const out = await describeFile(design(...many), 'cap-stages.ork');
    expect(out.stages.every(entry => entry.dryMassKg !== null && entry.dryMassKg > 0)).toBe(true);
    expect(out.notes.analysis.some(note => note.includes('splits dry mass by stage for at most'))).toBe(false);
    expectStageReconstruction(out);
  }, 60_000);

  it(`withholds every stage's dry figures past ${MAX_STAGE_PARTITIONS} separate entries`, async () => {
    const build = vi.spyOn(KERNEL_HANDLES, 'build');
    try {
      const many = Array.from({ length: MAX_STAGE_PARTITIONS + 1 }, (_, i) => stage(`S${i}`, [shell(`S${i} shell`, 0.1, 0.02)]));
      const out = await describeFile(design(...many), 'many-stages.ork');
      expect(out.stages).toHaveLength(MAX_STAGE_PARTITIONS + 1);
      expect(out.stages.every(entry => entry.dryMassKg === null && entry.dryCgM === null)).toBe(true);
      expect(out.stages.every(entry => entry.lengthM > 0)).toBe(true);
      expect(out.notes.analysis).toContain(`This design has ${MAX_STAGE_PARTITIONS + 1} stages and strap-on sets with separate dry figures. The app splits dry mass by stage for at most ${MAX_STAGE_PARTITIONS}, so no stage has a dry mass or CG of its own here.`);
      // The intact build only: no partition builds ran.
      expect(build).toHaveBeenCalledTimes(1);
    } finally {
      build.mockRestore();
    }
  }, 60_000);

  it('charges an automatic transition to its own stage at the intact joint radius', async () => {
    const joint: ComponentNode = { type: 'transition', id: 'joint', name: 'Joint', length: 0.1, foreRadius: 0.025, thickness: 0.001, density: 600 };
    const tree = { components: [stage('Upper', [shell('Upper shell', 0.3, 0.025), joint]), stage('Lower', [shell('Lower shell', 0.3, 0.06)])] };
    // Bare "auto" resolves during import; omit the element to exercise kernel auto geometry.
    const input = ork(exportOrk({ name: 'Automatic joint', tree }).replace('<aftradius>auto</aftradius>', ''));
    const source = await opened(input, 'joint.ork');
    const upper = stages(source.tree)[0]!;
    expect(upper.children![1]!['aftRadius']).toBeUndefined();
    const massOfUpper = await withKernel(() => {
      const rocket = KERNEL_HANDLES.build(source.tree);
      try { return upper.children!.reduce((mass, part) => mass + rocket.componentInfo(part.id!).mass, 0); }
      finally { rocket.release(); }
    });
    const out = await describeFile(input, 'joint.ork');
    close(out.stages[0]!.maxDiameterM, 0.12);
    close(out.stages[0]!.dryMassKg, massOfUpper);
    expectStageReconstruction(out);
  });

  it.each([false, true])('checks the first moment, retries only the failing stage, and checks again (retry corrupt %s)', async corruptRetry => {
    const upperStage = withStraps('Upper');
    upperStage.children!.push(withStraps('Extra').children![0]!);
    const input = design(upperStage, withStraps('Lower'));
    const baseline = await describeFile(input, 'fallback.ork');
    expectStageReconstruction(baseline);
    const real = KERNEL_HANDLES.build;
    const measured = vi.spyOn(KERNEL_HANDLES, 'build').mockImplementation(tree => {
      const rocket = real(tree);
      const [upper, lower] = tree.components;
      const core = upper?.children?.[0];
      const strap = core?.children?.[0]?.children?.[0];
      if (lower?.['overrideMass'] === 0 && core?.['overrideMass'] === undefined && strap) {
        const staticInfo = rocket.staticInfo.bind(rocket);
        if (strap['overrideMass'] === 0) rocket.staticInfo = () => {
          const info = staticInfo();
          return { ...info, cgEmpty: info.cgEmpty + 0.1 };
        };
        else if (corruptRetry) rocket.staticInfo = () => {
          const info = staticInfo();
          // Corrupt only the retry mass, keeping its first moment intact.
          return { ...info, massEmpty: info.massEmpty * 1.1, cgEmpty: info.cgEmpty / 1.1 };
        };
      }
      return rocket;
    });
    const out = await describeFile(input, 'fallback.ork');
    expect(measured.mock.calls.some(([tree]) => tree.components[1]?.['overrideMass'] === 0
      && tree.components[0]?.children?.[0]?.children?.[0]?.children?.[0]?.['overrideMass'] === undefined)).toBe(true);
    const geometry = (result: DescribeFileResult) => result.stages.map(entry =>
      [entry.name, entry.kind, entry.count, entry.foreM, entry.lengthM, entry.maxDiameterM]);
    expect(geometry(out)).toEqual(geometry(baseline));
    if (corruptRetry) {
      for (const entry of out.stages) expect(entry).toMatchObject({ dryMassKg: null, dryCgM: null, massIncludesStrapOns: false });
      expect(out.notes.analysis).toContain("The app could not split this design's dry mass by stage, so no stage has a dry mass or CG of its own here.");
    } else {
      expect(out.stages[0]!.massIncludesStrapOns).toBe(true);
      expect(out.stages.slice(1, 3)).toMatchObject([
        { name: 'Upper straps', dryMassKg: null, dryCgM: null }, { name: 'Extra straps', dryMassKg: null, dryCgM: null },
      ]);
      expect(out.stages.slice(3)).toEqual(baseline.stages.slice(3));
      expect(out.notes.analysis).toContain('The split dry figures for “Upper” did not match its combined figures, so its dry mass and CG include all its strap-ons. The strap-ons have no separate dry figures.');
      expectStageReconstruction(out);
    }
  });
});

describe('describeFile: the motor-independent fragment', () => {
  it.each(['C6', 'Z99999-NOPE'])('reads RockSim stated delays independently of matching %s', async code => {
    for (const [value, hint] of [['-2', 'plugged'], ['-3', null], ['Infinity', null], ['0', 0], ['5', 5], ['', null], ['garbage', null], ['0x10', null], ['9'.repeat(400), null]] as const) {
      const body = strToU8(strFromU8(bytes('rocksimTestRocket1.rkt'))
        .replace(/<EngineCode>[^<]*<\/EngineCode>/g, `<EngineCode>${code}</EngineCode>`)
        .replace(/<EngineMfg>[^<]*<\/EngineMfg>/g, '<EngineMfg>Estes</EngineMfg>')
        .replace(/<EjectionDelay>[^<]*<\/EjectionDelay>/g, `<EjectionDelay>${value}</EjectionDelay>`));
      expect(motorLinkParams((await describeFile(body, 'stated.rkt')).fragment).delayHint).toBe(hint);
      if (hint === null) expect(Object.values(importRkt(body).motors).every(ref => ref.statedDelay === undefined)).toBe(true);
    }
  }, 60_000);
  it.each(['C6', 'Z99999-NOPE'])('reads RASAero stated tokens independently of matching %s', async code => {
    for (const [token, hint] of [['-P', 'plugged'], ['-0', 0], ['-5', 5], ['', null]] as const) {
      const body = strToU8(strFromU8(bytes('Show-off.CDX1'))
        .replace(/(<(?:Sustainer|Booster1|Booster2)Engine>)[^<]+/g, `$1${code}${token}  (Estes)`));
      expect(motorLinkParams((await describeFile(body, 'stated.CDX1')).fragment).delayHint).toBe(hint);
    }
  }, 60_000);
  it.each(['C3.4T', 'C6', 'Z99999-NOPE'])('omits matched and unmatched RockSim every-delay for %s', async code => {
    const body = strToU8(strFromU8(bytes('rocksimTestRocket1.rkt'))
      .replace(/<EngineCode>[^<]*<\/EngineCode>/g, `<EngineCode>${code}</EngineCode>`)
      .replace(/<EngineMfg>[^<]*<\/EngineMfg>/g, `<EngineMfg>${code === 'C3.4T' ? 'AeroTech' : 'Estes'}</EngineMfg>`)
      .replace(/<EjectionDelay>[^<]*<\/EjectionDelay>/g, '<EjectionDelay>-1</EjectionDelay>'));
    expect(motorLinkParams((await describeFile(body, 'every.rkt')).fragment).delayHint).toBeNull();
  }, 60_000);
  it.each(['none', '', 'garbage', '1e999', '0', '5'])('uses only explicit .ork delay %j', async value => {
    const xml = referenceXml().replace(/<delay>[^<]*<\/delay>/g, `<delay>${value}</delay>`);
    const out = await describeFile(ork(xml), 'stated.ork');
    const hint = value === 'none' ? 'plugged' : value === '0' ? 0 : value === '5' ? 5 : null;
    expect(motorLinkParams(out.fragment).delayHint).toBe(hint);
    if (hint === 0) expect(out.notes.export.join(' ')).toContain('a delay hint of 0 s');
  }, 60_000);
  it('ignores absent .ork delay for matched and unmatched motors', async () => {
    for (const code of ['C6', 'Z99999-NOPE']) {
      for (const [value, hint] of [['none', 'plugged'], ['5', 5], ['', null]] as const) {
        const xml = referenceXml().replace(/<designation>[^<]*<\/designation>/g, `<designation>${code}</designation>`)
          .replace(/<delay>[^<]*<\/delay>/g, value ? `<delay>${value}</delay>` : '');
        expect(motorLinkParams((await describeFile(ork(xml), 'stated.ork')).fragment).delayHint).toBe(hint);
      }
    }
  }, 60_000);
  it('does not call overflowing RASAero digits plugged', async () => {
    const body = strToU8(strFromU8(bytes('Show-off.CDX1'))
      .replace(/(<(?:Sustainer|Booster1|Booster2)Engine>)[^<]+/g, `$1I170-${'9'.repeat(400)}  (Kosdon)`));
    const imported = await openHeadlessDesign(body, 'overflow.CDX1', { network: 'forbid' });
    const refs = (imported.configs ?? []).flatMap(c => Object.values(c.motors));
    expect(refs.length).toBeGreaterThan(0);
    expect(refs.every(r => r.statedDelay === undefined)).toBe(true);
    // Pre-hint-work matching treats overflowing digits as plugged evidence.
    const legacy = structuredClone(imported);
    for (const ref of [legacy.motors, ...(legacy.configs ?? []).map(c => c.motors)].flatMap(Object.values)) {
      ref.matchContext = { source: 'rasaero', explicitDelay: 'plugged' };
    }
    const actual = (await planHeadlessImport(imported, { network: 'forbid' })).snapshot;
    const expected = (await planHeadlessImport(legacy, { network: 'forbid' })).snapshot;
    expect(Object.keys(expected.mountMotors).length).toBeGreaterThan(0);
    const identities = (s: typeof actual) => Object.values(s.mountMotors).map(m => [m.meta.motorId, m.spec]);
    expect(identities(actual)).toEqual(identities(expected));
    expect(motorLinkParams((await describeFile(body, 'overflow.CDX1')).fragment).delayHint).toBeNull();
  }, 60_000);
  it.each([undefined, 5, 'plugged'] as const)('uses only the stated RASAero delay, not synthesized Infinity or zero: %s', async stated => {
    const realOpen = fileServices.openHeadlessDesign;
    vi.spyOn(fileServices, 'openHeadlessDesign').mockImplementation(async (...args) => {
      const imported = await realOpen(...args);
      imported.sourceFormat = 'cdx1';
      for (const refs of [imported.motors, ...(imported.configs ?? []).map(c => c.motors)]) {
        for (const ref of Object.values(refs)) ref.statedDelay = stated;
      }
      return imported;
    });
    expect(motorLinkParams((await describeFile(bytes('reference.ork'), 'reference.ork')).fragment).delayHint)
      .toBe(stated === 'plugged' ? 'plugged' : stated ?? null);
  }, 60_000);
  it('omits unmatched RockSim every-delay instead of treating it as plugged', async () => {
    const body = strToU8(strFromU8(bytes('rocksimTestRocket1.rkt'))
      .replace(/<EngineCode>[^<]*<\/EngineCode>/g, '<EngineCode>Z99999-NOPE</EngineCode>')
      .replace(/<EjectionDelay>[^<]*<\/EjectionDelay>/g, '<EjectionDelay>-1</EjectionDelay>'));
    const plan = await planHeadlessImport(await openHeadlessDesign(body, 'every.rkt', { network: 'forbid' }), { network: 'forbid' });
    expect(Object.values(plan.unmatchedRefs).some(r => r.rktEveryDelay && r.delay === Infinity)).toBe(true);
    const out = await describeFile(body, 'every.rkt');
    expect(out.fragment).not.toContain('&delay=');
    expect(out.notes.export.join(' ')).toContain('This link carries no delay hint.');
  }, 60_000);
  it('reserves room for the motor suffix including the delay at the exact boundary', async () => {
    // reference.ork has a five-second hint; the encoder seam isolates character accounting.
    for (const extra of [0, 1]) {
      const bare = '#d=1.' + 'A'.repeat(MAX_FRAGMENT_CHARS - 5 - '&delay=5'.length - '&motor='.length - 24 + extra);
      const encoder = vi.spyOn(shareLinks, 'encodeShareFragment').mockResolvedValue(bare);
      if (extra) await expect(describeFile(bytes('reference.ork'), 'reference.ork')).rejects.toMatchObject({ name: SHARE_TOO_LARGE_ERROR_NAME });
      else expect((await describeFile(bytes('reference.ork'), 'reference.ork')).fragment.length + 31).toBe(MAX_FRAGMENT_CHARS);
      encoder.mockRestore();
    }
  }, 60_000);
  it.each([
    ['fixed', 'C6', 5, false, 5],
    ['plugged', 'C6', Infinity, false, 'plugged'],
    ['unmatched', 'Z99999-NOPE', 5, false, 5],
    ['unmatched plugged', 'Z99999-NOPE', Infinity, false, 'plugged'],
    ['empty', null, undefined, false, null],
    ['unrepresentable', 'Z99999-NOPE', 5.125, false, null],
  ] as const)('%s launch motor delay hint survives only outside the payload', async (_name, designation, delay, autoDelay, hint) => {
    const tree = importOrk(referenceXml()).tree;
    const id = motorMounts(tree)[0]!.id!;
    const xml = exportOrk({ name: 'Delay hint', tree, motors: designation === null ? {} : {
      [id]: { designation, manufacturer: 'Estes', diameter: 0.018, length: 0.07, delay, ...(autoDelay ? { autoDelay: true as const } : {}) },
    } });
    const source = await opened(ork(xml), 'delay.ork');
    const motor = Object.values(source.mountMotors)[0];
    if (designation === 'C6') {
      expect(motor).toBeDefined();
      expect(motor!.meta.autoDelay === true).toBe(autoDelay);
    } else expect(motor).toBeUndefined();
    const out = await describeFile(ork(xml), 'delay.ork');
    expect(motorLinkParams(out.fragment).delayHint).toBe(hint);
    if (designation !== null) expect(out.notes.export.join(' ')).toContain(hint === 'plugged'
      ? 'This link carries a plugged delay hint (no ejection charge).'
      : hint === null ? 'This link carries no delay hint.' : `This link carries a delay hint of ${hint} s.`);
    if (hint !== null) expect(out.fragment.endsWith(`&delay=${hint === 'plugged' ? 'P' : hint}`)).toBe(true);
    else expect(out.fragment).not.toContain('&delay=');
    const payload = out.fragment.split('&')[0]!;
    expect(await decodeShareFragment(out.fragment)).toBe(await decodeShareFragment(payload));
    const again = await describeFile(ork(await decodeShareFragment(payload)), 'again.ork');
    expect(again.analysis).toEqual(out.analysis);
    expect(again.mounts).toEqual(out.mounts);
  }, 60_000);

  it('omits unset delays and unmatched Auto from imported refs', async () => {
    const realOpen = fileServices.openHeadlessDesign;
    for (const mode of ['resolved unset', 'unmatched unset', 'unmatched Auto']) {
      const spy = vi.spyOn(fileServices, 'openHeadlessDesign').mockImplementation(async (...args) => {
        const imported = await realOpen(...args);
        for (const refs of [imported.motors, ...(imported.configs ?? []).map(c => c.motors)]) {
          for (const ref of Object.values(refs)) {
            if (mode !== 'resolved unset') ref.designation = 'Missing';
            if (mode === 'unmatched Auto') ref.autoDelay = true;
            else delete ref.statedDelay;
          }
        }
        return imported;
      });
      const out = await describeFile(bytes('reference.ork'), 'reference.ork');
      expect(out.fragment).not.toContain('&delay=');
      expect(out.notes.export.join(' ')).toContain('This link carries no delay hint.');
      spy.mockRestore();
    }
  }, 60_000);

  it('does not carry the provisional delay of an Auto motor from RockSim', async () => {
    let body: Uint8Array | undefined;
    for (const motor of MOTOR_DB) {
      if (defaultDelay(motor) !== null || !await bundleHasCurve(motor.motorId)) continue;
      body = strToU8(strFromU8(bytes('rocksimTestRocket1.rkt'))
        .replace(/<EngineCode>[^<]*<\/EngineCode>/g, `<EngineCode>${motor.designation}</EngineCode>`)
        .replace(/<EngineMfg>[^<]*<\/EngineMfg>/g, `<EngineMfg>${motor.manufacturerAbbrev}</EngineMfg>`)
        .replace(/<EjectionDelay>[^<]*<\/EjectionDelay>/g, '<EjectionDelay>-1</EjectionDelay>'));
      break;
    }
    expect(body).toBeDefined();
    const source = await opened(body!, 'auto.rkt');
    const id = launchMountOf(source.tree, motorMounts(source.tree).map(m => m.id!))!;
    expect(source.mountMotors[id]!.meta.autoDelay).toBe(true);
    expect(source.mountMotors[id]!.spec.ejectionDelay).toBeDefined();
    const out = await describeFile(body!, 'auto.rkt');
    expect(out.fragment).not.toContain('&delay=');
    expect(out.notes.export.join(' ')).toContain('This link carries no delay hint.');
  }, 60_000);

  it('S1d-5 reports the Mach-Alt table left out of the motor-independent link', async () => {
    const file = 'RMA53D02 - 2.CDX1';
    const out = await describeFile(bytes(file), file);
    expect(out.notes.import.text).toContain('Mach-Alt conditions table');
    expect(out.notes.export.join(' ')).toContain('leaves out the RASAero Mach-Alt table');
  });

  it('Dec21:BX-7 preserves the committed CDX1 exits in the link and shared .ork writer', async () => {
    const file = '38-54 2-stage.CDX1';
    const source = await opened(bytes(file), file);
    const [sustainer, booster] = source.tree.components;
    expect(source.savedConfigs).toHaveLength(4);
    expect(source.activeConfigId).toBe('rasaero-sim-2');
    expect(source.savedConfigs.map(c => c.nozzles![booster!.id!]))
      // RASAero's stated 0 now means explicit OFF, not an automatic null.
      .toEqual([0, booster!['nozzleExitDiameter'], sustainer!['nozzleExitDiameter'], booster!['nozzleExitDiameter']]);
    const out = await describeFile(bytes(file), file);
    expect(out.notes.export.join(' ')).not.toContain('Nozzle exit diameters differ');
    const notes: string[] = [];
    const p = motorFreeProjection(source);
    const saved = importOrk(exportOrk({ name: file, tree: p.tree, configs: p.savedConfigs, activeConfigId: p.activeConfigId, notes }));
    expect(notes.join(' ')).not.toContain('Nozzle exit diameters differ');
    const back = importOrk(await decodeShareFragment(out.fragment));
    expect(back.tree.components.map(s => s['nozzleExitDiameter']))
      .toEqual(source.tree.components.map(s => s['nozzleExitDiameter']));
    for (const reopened of [back, saved]) {
      const boosterId = reopened.tree.components[1]!.id!;
      expect(reopened.configs.map(c => c.nozzles?.[boosterId]))
        .toEqual(source.savedConfigs.map(c => c.nozzles![booster!.id!]));
    }
  }, 60_000);

  it('Dec21:S7c-b4 already carries an excluded RASAero booster flag and discloses it after reopen', async () => {
    const file = 'Complex.Two-Stage.CDX1';
    const fixture = strToU8(strFromU8(bytes(file)).replace('<IncludeBooster1>True</IncludeBooster1>',
      '<IncludeBooster1>False</IncludeBooster1>'));
    const source = await opened(fixture, file);
    const booster = source.tree.components[1]!.id!;
    const excluded = source.savedConfigs.find(c => c.stageActiveness?.[booster] === false)!;
    expect(excluded.stageMassNoteKinds).toContain('I12.booster-excluded');
    const out = await describeFile(fixture, file);
    const xml = await decodeShareFragment(out.fragment);
    expect(xml).toContain('<stage number="1" active="false"/>');
    const reopened = importOrk(xml, { configId: excluded.id });
    expect(reopened.notes.join(' ')).toContain('stage activeness isn’t applied here');
  });

  it('S13b-g2 round-trips both mount references in a stated stage record', async () => {
    const figures = { motor: 'C6', mountId: 'file-tube', loadedMountId: 'loaded-tube', massKg: 0.1,
      launchKg: 0.125, cgM: 0.12, launchCgM: 0.15 };
    const tree: RocketTree = { components: [{ type: 'stage', id: 'stage', statedStageFigures: figures,
      overrideMass: 0.1, overrideSubcomponentsMass: true, overrideCGX: 0.12, overrideSubcomponentsCG: true, children: [
        { type: 'bodytube', name: 'File tube', id: figures.mountId, motorMount: true, length: 0.3, outerRadius: 0.02 },
        { type: 'bodytube', name: 'Loaded tube', id: figures.loadedMountId, motorMount: true, length: 0.2, outerRadius: 0.015 },
      ] }] };
    const xml = exportOrk({ name: 'Stated stage', tree });
    const check = (source: string) => {
      const stage = importOrk(source).tree.components[0]!;
      const [fileTube, loadedTube] = stage.children!;
      expect(captureStageMass(stage).statedStageFigures).toEqual({
        ...figures, mountId: fileTube!.id, loadedMountId: loadedTube!.id,
      });
    };
    check(xml);
    const described = await describeFile(ork(xml), 'stated-stage.ork');
    check(await decodeShareFragment(described.fragment));
  });

  it('Dec21:BX-7 writes explicit automatic and parallel-stage nozzle settings', () => {
    const tree = { components: [
      { type: 'stage', id: 's', nozzleExitDiameter: 0.02, children: [
        { type: 'parallelstage', id: 'p', nozzleExitDiameter: 0, children: [] },
      ] },
      { type: 'stage', id: 'auto', children: [] },
      { type: 'stage', id: 'nan', nozzleExitDiameter: NaN, children: [] },
      { type: 'stage', id: 'negative', nozzleExitDiameter: -0.01, children: [] },
      { type: 'stage', id: 'text', nozzleExitDiameter: '0.02', children: [] },
      { type: 'stage', id: 'inf', nozzleExitDiameter: Infinity, children: [] },
      { type: 'stage', children: [] },
    ] as ComponentNode[] };
    const config = (id: string, nozzles?: Record<string, number | null>) =>
      ({ id, name: id, isDefault: false, motors: {}, deployments: {}, separations: {}, nozzles });
    const write = (configs: ReturnType<typeof config>[]) => {
      const notes: string[] = [];
      const xml = exportOrk({ name: 'Nozzles', tree, configs, notes });
      expect(notes.join(' ')).not.toContain('Nozzle exit diameters differ');
      return xml;
    };
    const xml = write([config('a', { s: null, p: null }), config('b', { p: 0.01, auto: 0 })]);
    expect(xml.match(/<nozzleconfiguration configid="a">auto<\/nozzleconfiguration>/g)).toHaveLength(3);
    expect(xml).toContain('<nozzleconfiguration configid="b">auto</nozzleconfiguration>');
    expect(xml).toContain('<nozzleconfiguration configid="b">0.01</nozzleconfiguration>');
    expect(xml).toContain('<nozzleconfiguration configid="b">0</nozzleconfiguration>');
    expect(write([config('absent')])).not.toContain('<nozzleconfiguration');
    expect(write([])).not.toContain('<nozzleconfiguration');
  });

  const MOTOR_TAGS = ['<motor ', '<motor>', 'mmrexmotors', '<flightdata', '<databranch', 'motorloadoutrefusal', 'measuredpadmass', 'simwarnings'];

  it.each(['lemiv-motors.ork', 'Show-off.CDX1', 'rocksimTestRocket1.rkt', 'launch-stage-motorless.CDX1'])(
    '%s: no motor survives in any configuration; geometry, overrides and mounts do', async file => {
      const source = await opened(bytes(file), file);
      const out = await describeFile(bytes(file), file);
      const xml = await decodeShareFragment(out.fragment);
      for (const tag of MOTOR_TAGS) expect(xml).not.toContain(tag);
      expect(xml).not.toMatch(/<simulation status="(uptodate|loaded|outdated)"/);
      const back = importOrk(xml);
      expect(back.motors).toEqual({});
      for (const c of back.configs) expect(c.motors).toEqual({});
      // The fragment opens to the same rocket: identical dry statics, Cd and mounts.
      const again = await describeFile(ork(xml), 'again.ork');
      expect(again.analysis).toEqual(out.analysis);
      expect(again.mounts).toEqual(out.mounts);
      // Launch conditions the file carried travel with it.
      for (const [key, value] of Object.entries(source.launch)) {
        if (value === undefined) continue;
        const got = (back.launch as Record<string, unknown> | undefined)?.[key];
        if (typeof value === 'number') expect(Math.abs((got as number) - value)).toBeLessThan(1e-9 * Math.max(1, Math.abs(value)));
        else expect(got ?? null).toEqual(value);
      }
    }, 60_000);

  it('keeps every configuration and its mount ignition layer, with no motors in it', async () => {
    const source = await opened(bytes('lemiv-motors.ork'), 'lemiv-motors.ork');
    const out = await describeFile(bytes('lemiv-motors.ork'), 'lemiv-motors.ork');
    const back = importOrk(await decodeShareFragment(out.fragment));
    expect(back.configs).toHaveLength(source.savedConfigs.length);
    const ignitions = (configs: readonly { ignitions?: Record<string, unknown> }[]) => configs.map(c => Object.values(c.ignitions ?? {}));
    expect(ignitions(back.configs)).toEqual(ignitions(source.savedConfigs));
    expect(ignitions(back.configs).flat().length).toBeGreaterThan(0);
  }, 60_000);

  it('never writes the source state, and empties inactive configurations the exporter would keep', async () => {
    const source = await opened(bytes('lemiv-motors.ork'), 'lemiv-motors.ork');
    const before = structuredClone(source);
    expect(source.savedConfigs.some(c => c.id !== source.activeConfigId && Object.keys(c.motors).length > 0)).toBe(true);
    const p = motorFreeProjection(source);
    expect(source).toEqual(before);
    expect(p.savedConfigs.every(c => Object.keys(c.motors).length === 0 && !('unmatchedRefs' in c))).toBe(true);
    // exportOrk's `motors: {}` replaces only the ACTIVE set: the projection is what clears the rest.
    const plain = exportOrk({ name: 'x', tree: source.tree, motors: {}, configs: source.savedConfigs.map(c => ({ ...c,
      motors: Object.fromEntries(Object.entries(c.motors).map(([id, m]) => [id, { designation: m.spec.designation, diameter: m.spec.diameter, length: m.spec.length, delay: 5 }])) })),
    activeConfigId: source.activeConfigId });
    expect(plain).toContain('<motor ');
    expect(motorFreeOrk(p)).not.toContain('<motor ');
  }, 60_000);

  it('projects the same upload identically although its process ids differ', async () => {
    const a = await opened(bytes('Show-off.CDX1'), 'Show-off.CDX1');
    const b = await opened(bytes('Show-off.CDX1'), 'Show-off.CDX1');
    expect(a.tree.components[0]!.id).not.toBe(b.tree.components[0]!.id);
    expect(motorFreeProjection(b)).toEqual(motorFreeProjection(a));
    expect(motorFreeOrk(motorFreeProjection(b))).toBe(motorFreeOrk(motorFreeProjection(a)));
  }, 60_000);

  it('fingerprints the motor fields the writer emits with or without the C6 catalogue row', async () => {
    const data = bytes('reference.ork');
    const parsed = await openHeadlessDesign(data, 'reference.ork');
    const loaded = (await planHeadlessImport(parsed)).snapshot;
    const unresolved = (await planHeadlessImport(parsed, {
      match: ref => matchImportedMotor(ref, { catalogue: [], exMotors: [] }),
    })).snapshot;
    expect(Object.values(loaded.mountMotors).map(m => m.spec.designation)).toEqual(['C6']);
    expect(Object.values(unresolved.unmatchedRefs ?? {}).map(m => m.designation)).toEqual(['C6']);
    expect(strFromU8(unzipSync(savedOrk(loaded))['rocket.ork']!)).toContain('<manufacturer>Estes</manufacturer>');
    expect(await fingerprintOf(unresolved)).not.toBe(await fingerprintOf(loaded));
  });

  it('keeps the default design fingerprint when .ork wraps its working loadout', async () => {
    const tree = defaultTree();
    const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const source = { tree, mountMotors: { [motorMounts(tree)[0]!.id!]: motor }, launch: DEFAULT_CONDITIONS,
      savedConfigs: [], activeConfigId: null, measured: { massKg: null, cgM: null } } satisfies DesignSnapshot;
    const after = await opened(savedOrk(source), 'default.ork');
    expect(after.savedConfigs).toHaveLength(1);
    expect(await fingerprintOf(after)).toBe(await fingerprintOf(source));
  });

  it('keeps the EX fingerprint across import times and .ork save', async () => {
    const tree = defaultTree();
    const exBytes = strFromU8(bytes('synthetic-ex-labs.rse'));
    const time = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const first = parseRse(exBytes)[0]!;
    time.mockReturnValue(2000);
    const second = parseRse(exBytes)[0]!;
    expect(second.addedAt).not.toBe(first.addedAt);
    const design = (ex: typeof first): DesignSnapshot => ({ tree, launch: DEFAULT_CONDITIONS,
      mountMotors: { [motorMounts(tree)[0]!.id!]: { label: 'EX', spec: exToMotorSpec(ex, 5),
        meta: { label: 'EX', manufacturer: 'EX', motorId: ex.motorId, exMotorId: ex.motorId },
        ignition: { event: 'automatic', delay: 0 } } },
      savedConfigs: [], activeConfigId: null, measured: { massKg: null, cgM: null } });
    const before = await fingerprintOf(design(first));
    expect(before).toMatch(/^fp1:/);
    const reopenedEx = design({ ...second, motorId: 'ex:fresh' });
    expect(await fingerprintOf(reopenedEx)).toBe(before);
    const [legacy] = Object.values(reopenedEx.mountMotors);
    legacy!.meta = { ...legacy!.meta, orkMotorId: 'ex:fresh', orkType: 'reload' };
    expect(await fingerprintOf(reopenedEx)).toBe(before);
    legacy!.meta = { label: 'EX', motorId: 'ex:fresh' };
    expect(await fingerprintOf(reopenedEx)).toBe(before);
    expect(await fingerprintOf(design({ ...second, exitDiameterM: 0.02 }))).not.toBe(before);
    time.mockRestore();
    const reopened = await opened(savedOrk(design(first)), 'experimental.ork');
    expect(await fingerprintOf(reopened)).toBe(before);
  });

  it('keeps the EX fingerprint across motor assignment orders and save/reopen', async () => {
    const { tree, first, second } = twoMountDesign();
    const curves = parseRse(strFromU8(bytes('synthetic-ex-labs.rse')));
    expect(curves).toHaveLength(2);
    const records = curves.map(ex => ({ label: ex.designation, spec: exToMotorSpec(ex, 5),
      meta: { label: ex.designation, manufacturer: 'EX', exMotorId: ex.motorId },
      ignition: { event: 'automatic' as const, delay: 0 } }));
    const source = { tree, mountMotors: { [first]: records[0]!, [second]: records[1]! },
      savedConfigs: [], activeConfigId: null, launch: DEFAULT_CONDITIONS,
      measured: { massKg: null, cgM: null } } satisfies DesignSnapshot;
    const before = await fingerprintOf(source);
    const reverse = { ...source, mountMotors: { [second]: records[1]!, [first]: records[0]! } };
    expect(await fingerprintOf(reverse)).toBe(before);
    for (const state of [source, reverse]) {
      expect(await fingerprintOf(await opened(savedOrk(state), 'ex-pair.ork'))).toBe(before);
    }
  });

  it('distinguishes the EX nozzle source when the resolved flight curve is identical to a catalogue curve', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const picked = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const catalogue = { ...picked, meta: { ...picked.meta, type: undefined } };
    const definition = { ...parseRse(strFromU8(bytes('synthetic-ex-labs.rse')))[0]!, designation: picked.spec.designation,
      realManufacturer: 'Estes', exitDiameterM: undefined, flightSnapshot: picked.spec };
    const ex = { ...catalogue, spec: exToMotorSpec(definition, 5),
      meta: { ...catalogue.meta, manufacturer: 'EX', motorId: undefined, exMotorId: definition.motorId } };
    expect(flightIdentity(ex.spec)).toBe(flightIdentity(catalogue.spec));
    const state = { tree, activeConfigId: null, savedConfigs: [], measured: { massKg: null, cgM: null } };
    expect(await fingerprintOf({ ...state, mountMotors: { [mount]: ex } })).not.toBe(
      await fingerprintOf({ ...state, mountMotors: { [mount]: catalogue } }));
  });

  it('keeps the fingerprint on the mounted EX nozzle until a same-ID replacement is loaded', async () => {
    const text = strFromU8(bytes('synthetic-ex-labs.rse'));
    const source = (exit: number) => parseRse(text.replace('dia="75"', `dia="75" exitDia="${exit}"`))[0]!;
    const original = source(15);
    const updated = source(20);
    expect(updated.motorId).toBe(original.motorId);
    const tree = defaultTree();
    const motor = { label: original.designation, spec: exToMotorSpec(original, 5),
      meta: { label: original.designation, manufacturer: 'EX', exMotorId: original.motorId },
      ignition: { event: 'automatic' as const, delay: 0 } };
    const mount = motorMounts(tree)[0]!.id!;
    const design = { tree, savedConfigs: [], activeConfigId: null, mountMotors: { [mount]: motor },
      measured: { massKg: null, cgM: null } };
    addExMotors([original]);
    expect(nozzleForMountedEx(original.motorId, motor.spec)?.exitDiameterM).toBe(0.015);
    const before = await fingerprintOf(design, loadExMotors());
    addExMotors([updated]);
    expect(nozzleForMountedEx(original.motorId, motor.spec)?.exitDiameterM).toBe(0.015);
    expect(await fingerprintOf(design, loadExMotors())).toBe(before);
    expect(await fingerprintOf(design)).toBe(before);
    expect(await fingerprintOf({ ...design, mountMotors: { [mount]: { ...motor, spec: exToMotorSpec(updated, 5) } } })).not.toBe(before);
  });

  it('distinguishes an exactly matching unresolved reference from the loaded motor', async () => {
    const { tree, first, second } = twoMountDesign();
    const id = 'c6-pair';
    const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const common = { tree, activeConfigId: id, launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null } };
    const config = { id, name: null, isDefault: true, ignitions: { [second]: { event: 'automatic' as const, delay: 0 } } };
    const loadedMotors = { [first]: motor, [second]: motor };
    const loaded = { ...common, mountMotors: loadedMotors, savedConfigs: [{ ...config, motors: loadedMotors }] };
    const ref = { designation: motor.spec.designation, manufacturer: 'Estes', motorType: 'single',
      diameter: motor.spec.diameter, length: motor.spec.length, delay: motor.spec.ejectionDelay };
    const partial = { ...loaded, mountMotors: { [first]: motor }, unmatchedRefs: { [second]: ref } };
    const ordinaryMotors = (snapshot: DesignSnapshot) => strFromU8(unzipSync(savedOrk(snapshot))['rocket.ork']!)
      .match(/<motor configid=[\s\S]*?<\/motor>/g);
    expect(ordinaryMotors(loaded)).toHaveLength(2);
    expect(ordinaryMotors(partial)).toEqual(ordinaryMotors(loaded));
    expect(await fingerprintOf(partial)).not.toBe(await fingerprintOf(loaded));
  });

  it('leaves an editor-library-only EX reference unresolved on offline headless routes', async () => {
    const ex = parseEng('Z99999 18 70 5 0.01 0.025 EditorLaboratory\n0 0\n0.1 10\n0.8 6\n1 0\n')[0]!;
    addExMotors([ex]);
    const file = 'unembedded.ork';
    const data = ork(referenceXml().replace(/(<motor configid="[^"]+">)[\s\S]*?<\/motor>/,
      '$1<manufacturer>EditorLaboratory</manufacturer><designation>Z99999</designation>'
      + '<diameter>0.018</diameter><length>0.07</length><delay>5</delay></motor>'));
    const parsed = await openHeadlessDesign(data, file, { network: 'forbid' });
    const editor = (await planHeadlessImport(parsed, { match: ref => matchImportedMotor(ref, {
      catalogue: MOTOR_DB, exMotors: loadExMotors(),
    }) })).snapshot;
    expect(Object.values(editor.mountMotors)[0]?.meta.exMotorId).toBe(ex.motorId);
    const { run } = await simulateDesign(editor, { yieldToUi: () => Promise.resolve(), publishedExit: () => null });
    expect(run.mountPath).toBe('mp1:stage[0]/bodytube[0]/innertube[0]');
    const headless = await opened(data, file);
    expect(Object.keys(headless.mountMotors)).toHaveLength(0);
    expect(Object.values(headless.unmatchedRefs ?? {})[0]).toMatchObject({
      designation: ex.designation, manufacturer: ex.realManufacturer,
    });
    const described = await describeFile(data, file);
    expect(described.mountPath).toBeNull();
    expect(described.designFingerprint).toBe(await fingerprintOf(headless));
    expect(described.designFingerprint).not.toBe(await fingerprintOf(editor, loadExMotors()));
    await expect(simulateFile(data, file, { network: 'forbid' })).rejects.toMatchObject({ kind: 'no-motor' });
  });

  it('keeps fp1 on the mounted EX exit and maker even when the library changes under a typed exit', async () => {
    const picked = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const source = { ...parseRse(strFromU8(bytes('synthetic-ex-labs.rse')))[0]!,
      designation: picked.spec.designation, flightSnapshot: picked.spec, diameter: picked.spec.diameter * 1000,
      length: picked.spec.length * 1000, exitDiameterM: 0.005, realManufacturer: 'Home Laboratory' };
    const snapshot = await opened(bytes('reference.ork'), 'reference.ork');
    const stage = snapshot.tree.components[0]!.id!;
    const mount = motorMounts(snapshot.tree)[0]!.id!;
    const fly = async (definition: typeof source, library: typeof source) => {
      const state = { ...snapshot, tree: applyStageNozzles(snapshot.tree, { [stage]: 0.012 }),
        mountMotors: { [mount]: { ...picked, spec: exToMotorSpec(definition, 5),
          meta: { label: 'EX', manufacturer: 'EX', exMotorId: definition.motorId } } } };
      return {
        fingerprint: await fingerprintOf(state, [library]),
        flight: (await simulateDesign(state, { aero: { aeroMode: 'hybrid', effectiveKbf: true, autoSupersonic: false },
          publishedExit: id => id === library.motorId ? library.exitDiameterM : null,
          yieldToUi: () => Promise.resolve() })).result,
      };
    };
    const before = await fly(source, source);
    const otherExit = await fly(source, { ...source, exitDiameterM: 0.006 });
    const otherMaker = { ...source, realManufacturer: 'EX' };
    const maker = await fly(otherMaker, otherMaker);
    expect(before.flight.summary.maxAltitude).toBeGreaterThan(250);
    expect(otherExit.fingerprint).toBe(before.fingerprint);
    expect(otherExit.flight).toEqual(before.flight);
    expect(maker.fingerprint).not.toBe(before.fingerprint);
    expect(maker.flight).toEqual(before.flight);
  });

  it('uses the first design mount when equally ranked launched motors were assigned in reverse', async () => {
    const { tree, first, second } = twoMountDesign();
    const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const source = { tree, mountMotors: { [second]: motor, [first]: motor }, savedConfigs: [],
      activeConfigId: null, launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null } };
    const described = await describeFile(savedOrk(source), 'pair.ork');
    const flight = await simulateDesign(source);
    expect(described.launchMount).toBe('m1');
    expect(flight.run.mountPath).toBe(described.mounts[0]!.mountPath);
    expect(flight.run.mountPath).not.toBe(described.mounts[1]!.mountPath);
  });

  it('matches the flown scalar mount path when only the second of two mounts is loaded', async () => {
    const { tree, second } = twoMountDesign();
    const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const data = savedOrk({ tree, mountMotors: { [second]: motor }, savedConfigs: [],
      activeConfigId: null, launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null } });
    const described = await describeFile(data, 'second.ork');
    const flight = await simulateFile(data, 'second.ork');
    expect(described.launchMount).toBe('m1');
    expect(described.mountPath).toBe(described.mounts[1]!.mountPath);
    expect(flight.run.mountPath).toBe(described.mountPath);
  });

  it('preserves a rail button angle whose exact radians cannot round trip through degrees', () => {
    const angle = 0.0011111111021111103;
    const tree = defaultTree();
    const body = tree.components[0]!.children!.find(node => node.type === 'bodytube')!;
    body.children!.push({ ...makeNode('railbutton'), angleOffset: angle });
    const xml = exportOrk({ name: 'Guide', tree });
    expect(xml).toContain('mmr-radians="' + angle.toString() + '"');
    const savedBody = importOrk(xml).tree.components[0]!.children!.find(node => node.type === 'bodytube')!;
    expect(savedBody.children!.find(node => node.type === 'railbutton')?.angleOffset).toBe(angle);
  });

  it('changes the fingerprint when the first RockSim body tube moves to absolute 150 mm', async () => {
    const file = 'rocksimTestRocket1.rkt';
    const stock = bytes(file);
    const xml = strFromU8(stock);
    const movedXml = xml.replace(/<BodyTube>[\s\S]*?<\/BodyTube>/, body => body
      .replace(/<LocationMode>[^<]+/, '<LocationMode>1')
      .replace(/<Xb>[^<]+/, '<Xb>150'));
    expect(movedXml).not.toBe(xml);
    const before = await describeFile(stock, file);
    const after = await describeFile(strToU8(movedXml), file);
    expect(before.designFingerprint).toMatch(/^fp1:[a-f0-9]{64}$/);
    expect(after.designFingerprint).toMatch(/^fp1:[a-f0-9]{64}$/);
    expect(after.designFingerprint).not.toBe(before.designFingerprint);
  });

  it('treats an imported Estes Industries alias like the same Estes catalogue pick', async () => {
    const xml = referenceXml().replace(/<manufacturer>[^<]+<\/manufacturer>/, '<manufacturer>Estes Industries</manufacturer>')
      .replace(/<digest>[^<]+<\/digest>/, '');
    const aliased = await opened(ork(xml), 'alias.ork');
    const [id, imported] = Object.entries(aliased.mountMotors)[0]!;
    expect(imported.meta.orkManufacturer).toBe('Estes Industries');
    const picked = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    expect(picked.meta.motorId).toBe(imported.meta.motorId);
    expect(await fingerprintOf(aliased)).toBe(await fingerprintOf({ ...aliased, mountMotors: { [id]: picked } }));
  });

  it('keeps the resolved reference.ork curve across describe, restore, delay edits and warm-cache open, and hashes config copies', async () => {
    const picked = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const read = thrustcurve.motorCurveFiles(picked.spec)!;
    const digests = read.files.flatMap(thrustcurve.fileDigests);
    const defaultDigest = digests.find(d => thrustcurve.pickDigestFile(read.files, d) === read.usual)!;
    const alternateDigest = digests.find(d => {
      const file = thrustcurve.pickDigestFile(read.files, d);
      return file !== null && file !== read.usual;
    })!;
    expect(defaultDigest).toBeTruthy();
    expect(alternateDigest).toBeTruthy();
    const xml = referenceXml().replace(/<digest>[^<]+<\/digest>/, '');
    const file = 'reference.ork';
    const withDigest = (digest: string) => ork(xml.replace('</motor>', `<digest>${digest}</digest></motor>`));
    const data = withDigest(defaultDigest);
    const plain = await opened(ork(xml), file);
    const same = await opened(data, file);
    const different = await opened(withDigest(alternateDigest), file);
    const motorOf = (state: typeof plain) => Object.values(state.mountMotors)[0]!;
    expect(motorOf(same).meta.orkDigest).toBe(defaultDigest);
    expect(motorOf(different).meta.orkDigest).toBe(alternateDigest);
    expect(motorOf(same).spec).toEqual(motorOf(plain).spec);
    expect(motorOf(different).spec.thrusts).not.toEqual(motorOf(plain).spec.thrusts);
    const original = await fingerprintOf(same);
    expect((await describeFile(data, file)).designFingerprint).toBe(original);

    const sessionKey = 'online-openrocket.session.v1';
    localStorage.setItem(sessionKey, JSON.stringify({ ...same, savedAt: Date.now(), configLayers: 1,
      nozzleModeVersion: 1, emptyConfigVersion: 1, fileMotorProvenanceVersion: 1, timeStepMigrationVersion: 1 }));
    try {
      const session = loadSession();
      expect(session).not.toBeNull();
      const restored = designStateFromSession(session, { legacyMaxMotorLengthM: null }).state;
      expect(motorOf(restored).spec).toEqual(motorOf(same).spec);
      expect(await fingerprintOf(restored), 'after a session JSON round trip').toBe(original);
    } finally {
      localStorage.removeItem(sessionKey);
    }

    expect(await fingerprintOf(plain)).toBe(original);
    expect(await fingerprintOf(different)).not.toBe(original);
    const [id, motor] = Object.entries(same.mountMotors)[0]!;
    const with3 = withDelay(motor, 3);
    expect(with3.spec.ejectionDelay).toBe(3);
    const edit = (delayMotor: typeof motor) => ({ ...same, mountMotors: { [id]: delayMotor } });
    expect(await fingerprintOf(edit(with3))).not.toBe(original);
    expect(await fingerprintOf(edit(withDelay(with3, 5)))).toBe(original);

    for (const copyConfig of [createLoadedConfig, duplicateActiveConfig]) {
      const copy = copyConfig({ ...same, unmatchedRefs: same.unmatchedRefs ?? {} })!;
      expect(copy.savedConfigs).toHaveLength(same.savedConfigs.length + 1);
      const cloned = copy.savedConfigs.find(c => c.id === copy.activeConfigId)!.motors;
      expect(cloned[id]!.spec).not.toBe(motor.spec);
      expect(cloned[id]!.spec).toEqual(motor.spec);
      expect(await fingerprintOf({ ...same, ...copy, mountMotors: cloned })).not.toBe(original);
    }

    const { design } = prepareOrkExport({ snapshot: same, assigned: Object.entries(same.mountMotors),
      unmatchedRefs: same.unmatchedRefs ?? {}, exLibrary: () => [], flown: {}, flightData: {} });
    expect(exportOrk(design)).toContain(`<digest>${defaultDigest}</digest>`);

    // Prime the verified cache with the same source samples and header masses.
    // An editor open consults this cache when the shipped chunk cannot load.
    const cacheKey = `tc:samples:v8:${read.motorId}`;
    localStorage.setItem(cacheKey, JSON.stringify({ curveEvidence: 2, t: Date.now(),
      samples: read.usual.samples, masses: thrustcurve.headerMasses(read.usual), digests: [defaultDigest],
      fileInfo: { simfileId: read.usual.simfileId, format: read.usual.format, source: read.usual.source } }));
    vi.resetModules();
    vi.doMock('../data/motorCurves.json', () => { throw new Error('Bundled curve load failed'); });
    try {
      const cacheReader = await import('./thrustcurve.js');
      const parsed = await openHeadlessDesign(data, file);
      const warm = (await planHeadlessImport(parsed, { match: ref => matchImportedMotor(ref, {
        catalogue: MOTOR_DB, exMotors: [], fetchSpec: (row, delay, digest) => cacheReader.fetchMotorSpec(row, delay, undefined, { digest }),
      }) })).snapshot;
      expect(cacheReader.motorCurveFiles(motorOf(warm).spec)).toMatchObject({ origin: 'cache', digest: { named: 'flown' } });
      const warmSpec = motorOf(warm).spec as thrustcurve.RepairedMotorSpec;
      expect(flightIdentity(warmSpec)).toBe(flightIdentity(motor.spec));
      expect(warmSpec.ejectionDelay).toBe(motor.spec.ejectionDelay);
      expect(warmSpec.curveSource).toEqual({
        origin: 'cache', file: { simfileId: read.usual.simfileId, format: read.usual.format, source: read.usual.source },
      });
      expect(await fingerprintOf(warm)).toBe(original);
    } finally {
      vi.doUnmock('../data/motorCurves.json');
      vi.resetModules();
      localStorage.removeItem(cacheKey);
    }
  });

  it('gives the two bundled AeroTech J1799N files with equal flight specs one fingerprint', async () => {
    const row = findDbMotor('J1799N', 54, MOTOR_DB, 'AeroTech')!;
    const spec = await thrustcurve.fetchMotorSpec(row, Infinity, undefined, { bundleOnly: true });
    const read = thrustcurve.motorCurveFiles(spec)!;
    const equivalents = [];
    for (const digest of read.files.flatMap(thrustcurve.fileDigests)) {
      if (thrustcurve.pickDigestFile(read.files, digest, row) === read.usual) continue;
      const other = await thrustcurve.fetchMotorSpec(row, Infinity, undefined, { bundleOnly: true, digest });
      if (flightIdentity(other) === flightIdentity(spec) && other.ejectionDelay === spec.ejectionDelay) equivalents.push(digest);
    }
    expect(equivalents.length).toBeGreaterThan(0);
    const xml = referenceXml().replace(/<motor configid="[^"]+">[\s\S]*?<\/motor>/, motor => motor
      .replace(/<manufacturer>[^<]+/, '<manufacturer>AeroTech').replace(/<designation>[^<]+/, '<designation>J1799N')
      .replace(/<diameter>[^<]+/, '<diameter>0.054').replace(/<length>[^<]+/, '<length>0.33')
      .replace(/<delay>[^<]+/, '<delay>none').replace(/<digest>[^<]+<\/digest>/, ''));
    const plain = await opened(ork(xml), 'j1799n.ork');
    const picked = await opened(ork(xml.replace('</motor>', `<digest>${equivalents[0]!}</digest></motor>`)), 'j1799n.ork');
    const [a] = Object.values(plain.mountMotors);
    const [b] = Object.values(picked.mountMotors);
    expect(a?.spec.designation).toBe('J1799N');
    expect(b?.meta.orkDigest).toBe(equivalents[0]);
    expect(flightIdentity(b!.spec)).toBe(flightIdentity(a!.spec));
    expect(b?.spec.ejectionDelay).toBe(a?.spec.ejectionDelay);
    expect((b!.spec as thrustcurve.RepairedMotorSpec).curveSource?.file?.simfileId)
      .not.toBe((a!.spec as thrustcurve.RepairedMotorSpec).curveSource?.file?.simfileId);
    expect(await fingerprintOf(picked)).toBe(await fingerprintOf(plain));
  });

  it('keeps effective ignition when an unresolved motor saves its ignition as a mount default', async () => {
    const { tree, first, second } = twoMountDesign();
    tree.components.push(defaultTree().components[0]!);
    const ref = { designation: 'Unknown C6', manufacturer: 'Unknown', diameter: 0, length: 0, delay: 5,
      ignitionEvent: 'burnout' as const, ignitionDelay: 1.5 };
    const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const source = { tree, unmatchedRefs: { [first]: ref }, mountMotors: { [second]: motor }, savedConfigs: [],
      activeConfigId: null, launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null } };
    expect((tree as FlightTree).ignitionDefaults).toBeUndefined();
    const reopened = await opened(savedOrk(source), 'unresolved.ork');
    const mount = motorMounts(reopened.tree)[0]!.id!;
    expect(reopened.unmatchedRefs?.[mount]?.designation).toBe(ref.designation);
    expect((reopened.tree as FlightTree).ignitionDefaults?.[mount]).toEqual({ event: 'burnout', delay: 1.5 });
    expect(await fingerprintOf(reopened)).toBe(await fingerprintOf(source));
  });

  it('keeps the fingerprint when a new staged design saves its non-automatic ignition as a mount default', async () => {
    const tree = defaultTree();
    tree.components.push(defaultTree().components[0]!);
    const [sustainer, booster] = motorMounts(tree);
    const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const ignition = { event: 'burnout' as const, delay: 0.8 };
    const source = { tree, mountMotors: { [sustainer!.id!]: { ...motor, ignition }, [booster!.id!]: motor },
      savedConfigs: [], activeConfigId: null, launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null } };
    const after = await opened(savedOrk(source), 'staged.ork');
    expect((after.tree as FlightTree).ignitionDefaults?.[motorMounts(after.tree)[0]!.id!]).toEqual(ignition);
    expect(await fingerprintOf(after)).toBe(await fingerprintOf(source));
  });

  it('drops a preserved simulation extension before hashing its opaque XML', async () => {
    const ordinary = savedOrk(await opened(bytes('reference.ork'), 'reference.ork'));
    const xml = strFromU8(unzipSync(ordinary)['rocket.ork']!);
    const opaque = "<extension extensionid='custom' xmlns:cfg='urn:example'><cfg:entry><!-- stay --><![CDATA[<data/>]]></cfg:entry></extension>";
    const parser = currentXmlParser();
    // The browser test DOM rejects CDATA. Use the app's independent XML parser here.
    setXmlParser(jsXmlParser);
    try {
      const source = await opened(ork(xml.replace('</simulation>', opaque + '</simulation>')), 'extension.ork');
      expect(strFromU8(unzipSync(savedOrk(source))['rocket.ork']!)).toContain(opaque);
      expect(await fingerprintOf(source)).toBe(await fingerprintOf(await opened(ork(xml), 'plain.ork')));
      expect(await fingerprintOf({ ...source, launch: undefined })).toBe(await fingerprintOf(source));
    } finally { setXmlParser(parser); }
  });

  it('releases the legacy weighing handle and honours the kernel dead-holder timeout', async () => {
    const data = ork(referenceXml().replace('</rocket>', '<measuredpadmass>0.073</measuredpadmass></rocket>'));
    const design = await opened(data, 'legacy.ork');
    const release = vi.spyOn(OrkRocket.prototype, 'release');
    await inspectDesignIdentity(design, {});
    expect(release).toHaveBeenCalledTimes(2);
    let finish = () => {};
    const holder = withKernel(() => new Promise<void>(resolve => { finish = resolve; }));
    try {
      await expect(inspectDesignIdentity(design, { kernelDeadHolderMs: 10 }))
        .rejects.toBeInstanceOf(KernelUnavailableError);
    } finally {
      finish();
      await holder;
    }
  }, 5000);

  it('propagates an abort when /describe is awaiting the legacy fingerprint', async () => {
    const ctrl = new AbortController();
    const abort = new Error('caller cancelled');
    vi.spyOn(crypto.subtle, 'digest').mockImplementation(async () => {
      ctrl.abort(abort);
      return new Uint8Array(32).buffer;
    });
    const data = ork(referenceXml().replace('</rocket>', '<measuredpadmass>0.073</measuredpadmass></rocket>'));
    await expect(describeFile(data, 'legacy.ork', { signal: ctrl.signal })).rejects.toBe(abort);
  });

  it('flies a file with full series without scanning the wind-angle reserve by default', async () => {
    const diagnostics = vi.spyOn(OrkRocket.prototype, 'aeroDiagnostics');
    const out = await simulateFile(bytes('reference.ork'), 'reference.ork', { network: 'forbid' });
    expect(out.result.series['g']?.length).toBeGreaterThan(0);
    expect(diagnostics).not.toHaveBeenCalled();
    expect(out.run.windAngleReserve).toBeUndefined();
  });

  it('skips the digest for a host that discards the fingerprint', async () => {
    const digest = vi.spyOn(crypto.subtle, 'digest');
    const out = await simulateFile(bytes('reference.ork'), 'reference.ork', {
      computeDesignFingerprint: false, reportSeries: 'summary', network: 'forbid',
    });
    expect(out.run.maxAltitude).toBeGreaterThan(0);
    expect(out.run.designFingerprint).toBeUndefined();
    expect(digest).not.toHaveBeenCalled();
  });

  it('returns the completed file flight when its digest rejects after the kernel unlocks', async () => {
    const unlocked = vi.fn(() => 'available');
    const digest = vi.spyOn(crypto.subtle, 'digest').mockImplementation(async () => {
      await withKernel(unlocked, undefined, { deadHolderMs: 100 });
      throw new Error('digest failed');
    });
    const out = await simulateFile(bytes('reference.ork'), 'reference.ork', { reportSeries: 'summary' });
    expect(digest).toHaveBeenCalledOnce();
    expect(unlocked).toHaveBeenCalledOnce();
    expect(out.run).not.toHaveProperty('designFingerprint');
    expect(out.run.maxAltitude).toBeGreaterThan(0);
  });

  it('changes the fingerprint when an ordinary .ork motor delay changes from 5 to 3 seconds', async () => {
    const source = await opened(bytes('reference.ork'), 'reference.ork');
    const xml = strFromU8(unzipSync(savedOrk(source))['rocket.ork']!);
    const changed = xml.replace('<delay>5</delay>', '<delay>3</delay>');
    expect(changed).not.toBe(xml);
    const before = await describeFile(ork(xml), 'delay-five.ork');
    const after = await describeFile(ork(changed), 'delay-three.ork');
    expect(before.designFingerprint).toMatch(/^fp1:[a-f0-9]{64}$/);
    expect(after.designFingerprint).toMatch(/^fp1:[a-f0-9]{64}$/);
    expect(after.designFingerprint).not.toBe(before.designFingerprint);
  });

  it('hashes different C6 Auto starting delays even when the single-stage flight is the same', async () => {
    const snapshot = await opened(bytes('reference.ork'), 'reference.ork');
    expect(stages(snapshot.tree)).toHaveLength(1);
    const [mount, motor] = Object.entries(snapshot.mountMotors)[0]!;
    const auto = (delay: number) => ({ ...snapshot, mountMotors: { [mount]: withAuto(withDelay(motor, delay), true) } });
    const short = auto(3);
    const long = auto(5);
    expect(short.mountMotors[mount]!.spec.ejectionDelay).toBe(3);
    expect(long.mountMotors[mount]!.spec.ejectionDelay).toBe(5);
    expect(mountedDelaySelection(short.mountMotors[mount]!).constraint).toEqual({ kind: 'fixed', soldDelays: [0, 3, 5, 7] });
    const fly = (state: typeof short) => simulateDesign(state, { yieldToUi: () => Promise.resolve(), publishedExit: () => null });
    const first = await fly(short);
    const second = await fly(long);
    expect(first.run.delayResolution?.mounts[0]).toMatchObject({ mode: 'auto', status: 'resolved' });
    expect(second.run.delayResolution?.mounts).toEqual(first.run.delayResolution?.mounts);
    expect(second.result).toEqual(first.result);
    expect(await fingerprintOf(long)).not.toBe(await fingerprintOf(short));
  });

  it('fingerprints the D12 Auto seed when its charge drives staging', async () => {
    const input = strFromU8(unzipSync(twoStageOrk())['rocket.ork']!);
    const staged = input.replace('<separationevent>burnout</separationevent>', '<separationevent>ejection</separationevent>')
      .replace('<ignitionevent>burnout</ignitionevent>', '<ignitionevent>ejectioncharge</ignitionevent>');
    const snapshot = await opened(ork(staged), 'two-stage.ork');
    const [booster, motor] = Object.entries(snapshot.mountMotors).find(([, mm]) => mm.spec.designation === 'D12')!;
    const auto = (seed: number) => ({ ...snapshot,
      mountMotors: { ...snapshot.mountMotors, [booster]: withAuto(withDelay(motor, seed), true) } });
    const zero = auto(0);
    const three = auto(3);
    const fly = (state: typeof zero) => simulateDesign(state, { yieldToUi: () => Promise.resolve(), publishedExit: () => null });
    const first = await fly(zero);
    const second = await fly(three);
    expect(first.run.delayResolution?.mounts.find(m => m.mountId === booster)).toMatchObject({ mode: 'auto', flownDelay: 0 });
    expect(second.run.delayResolution?.mounts.find(m => m.mountId === booster)).toMatchObject({ mode: 'auto', flownDelay: 5 });
    // Each Auto flight flies its resolved charge: the oracle is the same design with that delay fixed.
    const fixed = (delay: number) => fly({ ...snapshot,
      mountMotors: { ...snapshot.mountMotors, [booster]: withAuto(withDelay(motor, delay), false) } });
    const fixedZero = await fixed(0);
    const fixedFive = await fixed(5);
    expect(first.run.maxAltitude).toBeCloseTo(fixedZero.run.maxAltitude, 1);
    expect(second.run.maxAltitude).toBeCloseTo(fixedFive.run.maxAltitude, 1);
    expect(second.run.maxAltitude - first.run.maxAltitude).toBeGreaterThan(1);
    expect(await fingerprintOf(zero)).not.toBe(await fingerprintOf(three));
  }, 30000);

  it('reads the live Auto policy for fp1 after an offline flight used the shipped policy', async () => {
    const input = bytes('reference.ork');
    const row = findDbMotor('C6', 18, MOTOR_DB, 'Estes')!;
    const oldOverlay = getCatalogueOverlay();
    const offline = () => simulateFile(input, 'reference.ork', {
      network: 'forbid', publishedExit: () => null, yieldToUi: () => Promise.resolve(),
      match: ref => matchImportedMotor({ ...ref, autoDelay: true }, { catalogue: MOTOR_DB, exMotors: [] }),
    });
    try {
      setCatalogueOverlay(null);
      const before = await offline();
      setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: '2026-12-12T00:00:00Z',
        liveCount: MOTOR_DB.length, added: [], removed: [], rejected: [],
        changed: [{ motorId: row.motorId, before: row, after: { ...row, delays: '3' }, fields: ['delays'] }] });
      const after = await offline();
      expect(before.run.delayResolution?.mounts[0]).toMatchObject({ mode: 'auto', flownDelay: 5 });
      expect(after.run.delayResolution?.mounts[0]).toMatchObject({ mode: 'auto', flownDelay: 5 });
      expect(after.result.summary).toEqual(before.result.summary);
      expect(after.result.series).toEqual(before.result.series);
      expect(before.run.designFingerprint).toMatch(/^fp1:[a-f0-9]{64}$/);
      expect(after.run.designFingerprint).not.toBe(before.run.designFingerprint);
      expect(after.run.designFingerprint).toBe(await fingerprintOf(before.state));
      const live = await simulateDesign(before.state, { publishedExit: () => null, yieldToUi: () => Promise.resolve() });
      expect(live.run.delayResolution?.mounts[0]).toMatchObject({ mode: 'auto', flownDelay: 3 });
    } finally {
      setCatalogueOverlay(oldOverlay);
    }
  }, 15000);

  it('hashes legacy Auto on a factory plugged-only motor as plugged', async () => {
    const picked = (await loadCatalogueMotor('AeroTech', 'E6-RCT', Infinity))!;
    const legacy = withDelay(picked, 5);
    legacy.meta.autoDelay = true;
    expect(mountedDelaySelection(legacy)).toMatchObject({ legacyAuto: true, autoSelected: false, delay: Infinity });
    const snapshot = await opened(bytes('reference.ork'), 'reference.ork');
    const mount = motorMounts(snapshot.tree)[0]!.id!;
    const withMotor = (motor: typeof legacy) => ({ ...snapshot, mountMotors: { [mount]: motor } });
    expect(await fingerprintOf(withMotor(legacy))).toBe(await fingerprintOf(withMotor(withDelay(picked, Infinity))));
    expect(await fingerprintOf(withMotor(legacy))).not.toBe(await fingerprintOf(withMotor(withDelay(picked, 5))));
  });

  it('ignores a resolved legacy C6 orkType in fp1 but keeps it in ordinary Save', async () => {
    const snapshot = await opened(bytes('reference.ork'), 'reference.ork');
    const [mount, motor] = Object.entries(snapshot.mountMotors)[0]!;
    expect(motor.spec.designation).toBe('C6');
    const legacy = (orkType: 'single' | undefined) => ({ ...snapshot, mountMotors: { [mount]: {
      ...motor, meta: { ...motor.meta, type: undefined, orkMotorId: motor.meta.motorId, orkType },
    } } });
    const typed = legacy('single');
    const untyped = legacy(undefined);
    const xml = (design: DesignSnapshot) => strFromU8(unzipSync(savedOrk(design))['rocket.ork']!);
    expect(xml(typed)).toMatch(/<motor configid="[^"]+">\s*<type>single<\/type>/);
    expect(xml(untyped)).not.toMatch(/<motor configid="[^"]+">\s*<type>/);
    const fly = (state: DesignSnapshot) => simulateDesign(state, { yieldToUi: () => Promise.resolve(), publishedExit: () => null });
    expect((await fly(typed)).result).toEqual((await fly(untyped)).result);
    expect(await fingerprintOf(typed)).toBe(await fingerprintOf(untyped));
  });

  it('distinguishes C6 motor matches by 13 x 83 mm versus 18 x 70 mm cases', async () => {
    const xml = referenceXml().replace(/<manufacturer>[^<]*<\/manufacturer>/, '').replace(/<digest>[^<]*<\/digest>/, '');
    const small = xml.replace(/<motor configid=[\s\S]*?<\/motor>/, motor =>
      motor.replace(/<diameter>[^<]*<\/diameter>/, '<diameter>0.013</diameter>')
        .replace(/<length>[^<]*<\/length>/, '<length>0.083</length>'));
    const big = await opened(ork(xml), 'big.ork');
    const narrow = await opened(ork(small), 'small.ork');
    expect(Object.values(big.mountMotors).map(m => [m.spec.designation, m.meta.manufacturer])).toEqual([['C6', 'Estes']]);
    expect(Object.values(narrow.mountMotors).map(m => [m.spec.designation, m.meta.manufacturer])).toEqual([['C6', 'Apogee']]);
    expect(await fingerprintOf(narrow)).not.toBe(await fingerprintOf(big));
    // With both refs unresolved, case dimensions still distinguish the design.
    const unresolved = async (input: string) => (await planHeadlessImport(await openHeadlessDesign(ork(input), 'case.ork'),
      { match: ref => matchImportedMotor(ref, { catalogue: [], exMotors: [] }) })).snapshot;
    expect(await fingerprintOf(await unresolved(small))).not.toBe(await fingerprintOf(await unresolved(xml)));
  });

  it('uses current RASAero import rules for the fingerprint of a bare plugged booster', async () => {
    const filename = 'plugged.CDX1';
    const data = strToU8(strFromU8(bytes('Complex.Two-Stage.CDX1'))
      .replace(/<Booster1Engine>[^<]*<\/Booster1Engine>/g, '<Booster1Engine>E6-RCT  (AT)</Booster1Engine>'));
    const current = await opened(data, filename);
    const legacy = await planHeadlessImport(await openHeadlessDesign(data, filename, { legacyRktDefaults: true }),
      { legacyRktDefaults: true });
    const before = await fingerprintOf(current);
    expect(before).toMatch(/^fp1:/);
    expect(await fingerprintOf(legacy.snapshot)).not.toBe(before);
    expect((await describeFile(data, filename)).designFingerprint).toBe(before);
  });

  it.each([0.073, 0.001])('agrees with headless Launch on a legacy %s kg pad weighing', async kg => {
    const data = ork(referenceXml().replace('</rocket>', `<measuredpadmass>${kg}</measuredpadmass></rocket>`));
    const out = await describeFile(data, 'legacy.ork');
    const flown = await simulateFile(data, 'legacy.ork', { reportSeries: 'summary', network: 'forbid' });
    expect(out.designFingerprint).toMatch(/^fp1:/);
    expect(flown.run.designFingerprint).toBe(out.designFingerprint);
  });

  it('keeps the fingerprint through a native RockSim save and reopen', async () => {
    const file = 'rocksimTestRocket1.rkt';
    const xml = strFromU8(bytes(file)).replace(/(<BodyTube>[\s\S]*?<AttachedParts>)/,
      '$1\n<LaunchLug><Name>2 mm lug</Name><OD>2.0</OD><ID>1.8</ID><Len>15</Len><LocationMode>0</LocationMode><Xb>150</Xb></LaunchLug>'
      + '\n<LaunchLug><Name>4 mm lug</Name><OD>4.0</OD><ID>2.03</ID><Len>15</Len><LocationMode>0</LocationMode><Xb>150</Xb></LaunchLug>'
      + '\n<TubeFinSet><Name>Tube fins</Name><OD>30</OD><ID>29.2</ID><Len>50</Len><TubeCount>3</TubeCount></TubeFinSet>'
      + '\n<Ring><Name>Motor block</Name><OD>30</OD><ID>29.2</ID><Len>5</Len><UsageCode>2</UsageCode><Xb>20</Xb></Ring>'
      + '\n<Ring><Name>Coupler</Name><OD>30</OD><ID>29.2</ID><Len>10</Len><UsageCode>4</UsageCode><Xb>40</Xb></Ring>');
    expect(xml).toContain('<Name>2 mm lug</Name>');
    const snapshot = await opened(strToU8(xml), file);
    const { design } = prepareOrkExport({ snapshot, assigned: Object.entries(snapshot.mountMotors),
      unmatchedRefs: snapshot.unmatchedRefs ?? {}, exLibrary: () => [], flown: {}, flightData: {} });
    const native = exportRkt({ name: snapshot.tree.name ?? 'Rocket', tree: snapshot.tree,
      motors: design.motors, measured: snapshot.measured });
    const before = await fingerprintOf(snapshot);
    expect(await fingerprintOf(await opened(strToU8(native), 'native.rkt'))).toBe(before);
    expect(native).toMatch(/<LaunchLug>[\s\S]*?<OD>2<\/OD>\s*<ID>1\.8<\/ID>/);
    expect(native).toMatch(/<LaunchLug>[\s\S]*?<OD>4<\/OD>\s*<ID>2\.03<\/ID>/);
    expect(native).toMatch(/<TubeFinSet>[\s\S]*?<OD>30<\/OD>\s*<ID>29\.2<\/ID>/);
    for (const usage of [2, 4]) {
      const ring = native.match(/<Ring>[\s\S]*?<\/Ring>/g)?.find(part => part.includes(`<UsageCode>${usage}</UsageCode>`));
      expect(ring).toMatch(/<OD>30<\/OD>\s*<ID>29\.2<\/ID>/);
    }
  });

  it('distinguishes an inherited nozzle cleared on Apply from an owned nozzle, regardless of selection', async () => {
    const snapshot = await opened(bytes('reference.ork'), 'reference.ork');
    const stage = snapshot.tree.components[0]!.id!;
    const mount = motorMounts(snapshot.tree)[0]!.id!;
    const b6 = (await loadCatalogueMotor('Estes', 'B6', 4))!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const nozzles = { [stage]: 0.012 };
    const tree = applyStageNozzles(snapshot.tree, nozzles);
    const active = { id: 'a', name: null, isDefault: true, motors: { [mount]: b6 }, nozzles };
    const inactive = { id: 'b', name: null, isDefault: false, motors: { [mount]: c6 } };
    type Design = DesignSnapshot & { unmatchedRefs: NonNullable<DesignSnapshot['unmatchedRefs']> };
    const makeDesign = (owned: boolean): Design => ({ ...snapshot, tree, activeConfigId: active.id,
      savedConfigs: [active, owned ? { ...inactive, nozzles } : inactive], mountMotors: active.motors, unmatchedRefs: {} });
    const apply = async (design: Design, targetId: string): Promise<Design> => {
      const treeRef = { current: design.tree };
      let follow: ReturnType<typeof useNozzleFollow> | undefined;
      const lookup = async () => null;
      const writeTree = (next: typeof tree) => { treeRef.current = next; };
      function Probe({ state }: { state: Design }) {
        const loadout = useMemo(() => {
          const effective = resolveFlightState(state.tree, state.savedConfigs, state.activeConfigId, {}, state.mountMotors);
          return stageMotors(effective.tree, Object.entries(effective.mountMotors));
        }, [state]);
        follow = useNozzleFollow({ loadout, treeRef, writeTree, lookup });
        return null;
      }
      const root = createRoot(document.createElement('div'));
      try {
        await act(async () => { root.render(createElement(Probe, { state: design })); });
        const target = design.savedConfigs.find(c => c.id === targetId)!;
        const plan = planConfigSwitch(design, target, { mass: String, length: String });
        const after = { ...design };
        await act(async () => {
          applyConfigSwitchPlan(plan, design.savedConfigs, {
            seedNozzleFollow: follow!.seed, history: { reset: next => { if (next) writeTree(next); } }, setNote: () => {},
            setSavedConfigs: configs => { after.savedConfigs = configs; },
            setActiveConfigId: id => { after.activeConfigId = id; },
            setMountMotors: motors => { after.mountMotors = motors; },
            setUnmatchedRefs: refs => { after.unmatchedRefs = refs; },
          });
          after.tree = treeRef.current;
          root.render(createElement(Probe, { state: after }));
        });
        expect(follow?.pending).toBe(false);
        return { ...after, tree: treeRef.current };
      } finally {
        await act(async () => { root.unmount(); });
      }
    };

    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const inherited = makeDesign(false);
    const owned = makeDesign(true);
    const inheritedFingerprint = await fingerprintOf(inherited);
    const ownedFingerprint = await fingerprintOf(owned);
    expect(ownedFingerprint).not.toBe(inheritedFingerprint);
    const apogees = [];
    for (const [design, before, expectedExit] of [[inherited, inheritedFingerprint, undefined], [owned, ownedFingerprint, 0.012]] as const) {
      const selected = await apply(design, inactive.id);
      expect(selected.tree.components[0]!['nozzleExitDiameter']).toBe(expectedExit);
      const { run } = await simulateDesign(selected, { aero: { aeroMode: 'hybrid', effectiveKbf: true, autoSupersonic: false },
        publishedExit: () => null, yieldToUi: () => Promise.resolve() });
      expect(run.maxAltitude).toBeGreaterThan(250);
      apogees.push(run.maxAltitude);
      expect(await fingerprintOf(selected)).toBe(before);
      expect(await fingerprintOf(await apply(selected, active.id))).toBe(before);
    }
    expect(apogees[1]! - apogees[0]!).toBeGreaterThan(4);
  });

  it('counts the inheriting row and projects its exit from the selected configuration', async () => {
    const snapshot = await opened(bytes('reference.ork'), 'reference.ork');
    const stage = snapshot.tree.components[0]!.id!;
    const a = { id: 'a', name: null, isDefault: true, motors: snapshot.mountMotors, nozzles: { [stage]: 0.012 } };
    const b = { id: 'b', name: null, isDefault: false, motors: snapshot.mountMotors };
    const c = { ...a, id: 'c', isDefault: false, nozzles: { [stage]: 0.008 } };
    const source: DesignSnapshot & { unmatchedRefs: NonNullable<DesignSnapshot['unmatchedRefs']> } = {
      ...snapshot, tree: applyStageNozzles(snapshot.tree, a.nozzles), activeConfigId: a.id,
      savedConfigs: [a, b, c], unmatchedRefs: {} };
    const owned = { ...source, savedConfigs: [a, { ...b, nozzles: a.nozzles }, c] };
    const apply = (design: typeof source, target: SavedConfig) => ({
      ...design, ...planConfigSwitch(design, target, { mass: String, length: String }),
    });
    const fromA = await fingerprintOf(source);
    expect(await fingerprintOf({ ...source, savedConfigs: [a, c] })).not.toBe(fromA);
    expect(await fingerprintOf(owned)).toBe(fromA);
    const fromC = apply(source, c);
    expect(await fingerprintOf(fromC)).not.toBe(fromA);
    expect(await fingerprintOf(apply(owned, c))).toBe(fromA);
    const options = { aero: { aeroMode: 'hybrid' as const, effectiveKbf: true, autoSupersonic: false },
      publishedExit: () => null, yieldToUi: () => Promise.resolve() };
    const inherited = await simulateDesign(apply(fromC, b), options);
    const explicit = await simulateDesign(apply(apply(owned, c), owned.savedConfigs[1]!), options);
    expect(inherited.state.tree.components[0]!['nozzleExitDiameter']).toBe(0.008);
    expect(explicit.state.tree.components[0]!['nozzleExitDiameter']).toBe(0.012);
    expect(inherited.run.maxAltitude).toBeGreaterThan(250);
    expect(explicit.run.maxAltitude - inherited.run.maxAltitude).toBeCloseTo(2.76, 1);
  });

  it('projects inherited stage mass and CG from the selected configuration', async () => {
    const snapshot = await opened(bytes('reference.ork'), 'reference.ork');
    const stage = snapshot.tree.components[0]!.id!;
    const mount = motorMounts(snapshot.tree)[0]!.id!;
    const motors = { [mount]: (await loadCatalogueMotor('Estes', 'C6', 5))! };
    const config = (id: string, mass: number, cg?: number): SavedConfig => ({
      id, name: null, isDefault: id === 'a', motors,
      stageMassOverrides: { [stage]: { overrideMass: mass, overrideSubcomponentsMass: true,
        ...(cg === undefined ? {} : { overrideCGX: cg, overrideSubcomponentsCG: true }) } },
    });
    const b: SavedConfig = { id: 'b', name: null, isDefault: false, motors };
    const options = { aero: { aeroMode: 'hybrid' as const, effectiveKbf: true, autoSupersonic: false },
      publishedExit: () => null, yieldToUi: () => Promise.resolve() };
    for (const [a, c] of [[config('a', 0.2), config('c', 0.3)],
      [config('a', 0.2, 0.12), config('c', 0.2, 0.18)]] as const) {
      const source = { ...snapshot, tree: applyStageMass(snapshot.tree, a.stageMassOverrides), activeConfigId: a.id, mountMotors: motors,
        savedConfigs: [a, b, c], unmatchedRefs: {} };
      const ownedB = { ...b, stageMassOverrides: a.stageMassOverrides };
      const owned = { ...source, savedConfigs: [a, ownedB, c] };
      const apply = (state: typeof source, target: SavedConfig) => ({
        ...state, ...planConfigSwitch(state, target, { mass: String, length: String }),
      });
      const fromA = await fingerprintOf(source);
      expect(await fingerprintOf(owned)).toBe(fromA);
      const fromC = apply(source, c);
      expect(await fingerprintOf(fromC)).not.toBe(fromA);
      expect(await fingerprintOf(apply(owned, c))).toBe(fromA);
      const inherited = await simulateDesign(apply(fromC, b), options);
      const explicit = await simulateDesign(apply(apply(owned, c), ownedB), options);
      if (c.stageMassOverrides![stage]!.overrideCGX === undefined) {
        expect(inherited.build.info.mass).toBeCloseTo(0.3 + motors[mount]!.spec.masses[0]!, 9);
        expect(explicit.build.info.mass).toBeCloseTo(0.2 + motors[mount]!.spec.masses[0]!, 9);
        expect(explicit.run.maxAltitude - inherited.run.maxAltitude).toBeGreaterThan(20);
      } else {
        expect(inherited.state.tree.components[0]!['overrideCGX']).toBe(0.18);
        expect(explicit.state.tree.components[0]!['overrideCGX']).toBe(0.12);
        expect(inherited.build.info.cg - explicit.build.info.cg).toBeGreaterThan(0.05);
      }
    }
  });

  it('keeps a detached row with a real deployment override', async () => {
    const snapshot = await opened(bytes('reference.ork'), 'reference.ork');
    const chute = engineTree(snapshot.tree).components[0]!.children!
      .flatMap(node => node.children ?? []).find(node => node.type === 'parachute')!;
    const none = { ...snapshot, activeConfigId: null, mountMotors: {}, unmatchedRefs: {}, detachedOverrides: {} };
    const detached = { ...none, detachedOverrides: { deployments: {
      [chute.id!]: { deployEvent: 'apogee', deployDelay: 4, deployAltitude: 200 },
    } } };
    const before = await fingerprintOf(none);
    const after = await fingerprintOf(detached);
    expect(after).not.toBe(before);
    expect((await describeFile(savedOrk(detached), 'detached.ork')).designFingerprint).toBe(after);
  });

  it('records different Batch flights and fingerprints for an empty mount’s ignition delay', async () => {
    const { tree, first, second } = twoMountDesign();
    const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const entry = findDbMotor('C6', 18, MOTOR_DB, 'Estes')!;
    const saved = [{ id: 'C6', name: 'C6', isDefault: true, motors: { [first]: motor } }];
    const sweep = async (delay: number) => {
      const source = { ...tree, ignitionDefaults: { [second]: { event: 'automatic' as const, delay } } };
      const data = savedOrk({ tree: source, mountMotors: saved[0]!.motors, savedConfigs: saved, activeConfigId: 'C6',
        launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null } });
      const savedXml = strFromU8(unzipSync(data)['rocket.ork']!);
      expect(savedXml).toMatch(new RegExp(`<ignitionevent>automatic</ignitionevent>\\s*<ignitiondelay>${delay}</ignitiondelay>\\s*<overhang>[^<]+</overhang>\\s*</motormount>`));
      const snapshot = await opened(data, 'empty-mount.ork');
      const mounts = motorMounts(snapshot.tree).map(mount => ({ id: mount.id!, label: mount.name ?? 'Mount',
        diameterMm: 18, motorCount: 1, maxMotorLengthM: null }));
      const [kept, target] = mounts;
      const handle = OrkRocket.buildTree(engineTree(snapshot.tree));
      const info = handle.staticInfo();
      handle.release();
      const result = await runBatchSweep({ tree: snapshot.tree, info, mounts, target: target!, splits: [],
        candidates: [{ ...entry, batchDelay: 5 }], assignedMountMotors: snapshot.mountMotors,
        assignedMotors: { [kept!.id]: motor.spec }, assignedMotorIds: { [kept!.id]: entry.motorId }, assignedIgnitions: {},
        model: 'eb', autoDelay: false, launch: snapshot.launch, rocketName: snapshot.tree.name! },
      { signal: new AbortController().signal, designFingerprint: fingerprintOf(snapshot) },
      { fetchSpec: async () => motor.spec, nozzleFor: async () => null, yieldToUi: () => Promise.resolve() });
      expect(result.rows).toHaveLength(1);
      expect(result.rows[0]?.error).toBeUndefined();
      const run = result.rows[0]!.run!;
      expect(run.batchMounts?.map(mount => mount.role).sort()).toEqual(['candidate', 'kept']);
      expect(run.designFingerprint).toMatch(/^fp1:[a-f0-9]{64}$/);
      // The same flight with the candidate assigned to the empty mount, which keeps its ignition delay.
      const oracle = await ebApogee({ ...snapshot, mountMotors: { ...snapshot.mountMotors,
        [target!.id]: { ...motor, ignition: { event: 'automatic', delay } } } });
      return { run, oracle };
    };
    const immediate = await sweep(0);
    const delayed = await sweep(1);
    expect(immediate.run.maxAltitude).toBeCloseTo(immediate.oracle, 1);
    expect(delayed.run.maxAltitude).toBeCloseTo(delayed.oracle, 1);
    expect(delayed.run.maxAltitude - immediate.run.maxAltitude).toBeGreaterThan(1);
    expect(immediate.run.designFingerprint).not.toBe(delayed.run.designFingerprint);
  }, 30000);

  it('fingerprints a masked ignition default used by Batch under None', async () => {
    const { tree, first, second } = twoMountDesign();
    const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const override = { event: 'automatic' as const, delay: 0.5 };
    const saved: SavedConfig = { id: 'C6', name: 'C6', isDefault: true, motors: { [first]: motor },
      ignitions: { [second]: override } };
    const sweep = async (delay: number) => {
      const source = { ...tree, ignitionDefaults: { [second]: { event: 'automatic' as const, delay } } };
      const data = savedOrk({ tree: source, mountMotors: saved.motors, savedConfigs: [saved], activeConfigId: saved.id,
        launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null } });
      const snapshot = await opened(data, 'masked-ignition.ork');
      const empty = motorMounts(snapshot.tree)[1]!.id!;
      expect(snapshot.mountMotors[empty]).toBeUndefined();
      expect(snapshot.savedConfigs[0]?.ignitions?.[empty]).toEqual(override);
      expect((snapshot.tree as FlightTree).ignitionDefaults?.[empty]).toEqual({ event: 'automatic', delay });
      const run = await sweepUnderNone(snapshot, motor, true);
      // Under None the saved override is masked: the oracle flies the candidate in both mounts on the default delay.
      const [lit] = motorMounts(snapshot.tree);
      const oracle = await ebApogee({ ...snapshot, activeConfigId: null, unmatchedRefs: {}, detachedOverrides: {},
        mountMotors: { [lit!.id!]: motor, [empty]: { ...motor, ignition: { event: 'automatic', delay } } } });
      return { run, oracle };
    };
    const immediate = await sweep(0);
    const delayed = await sweep(1);
    expect(immediate.run.maxAltitude).toBeCloseTo(immediate.oracle, 1);
    expect(delayed.run.maxAltitude).toBeCloseTo(delayed.oracle, 1);
    expect(delayed.run.maxAltitude - immediate.run.maxAltitude).toBeGreaterThan(1);
    expect(immediate.run.designFingerprint).not.toBe(delayed.run.designFingerprint);
  }, 30000);

  it('fingerprints a masked recovery default used by Batch under None', async () => {
    const { tree, first } = twoMountDesign();
    const chuteOf = (tree: DesignSnapshot['tree']) => tree.components[0]!.children!
      .flatMap(node => node.children ?? []).find(node => node.type === 'parachute')!;
    const chute = chuteOf(tree);
    const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const override = { deployEvent: 'ejection', deployAltitude: 200, deployDelay: 0 };
    const saved: SavedConfig = { id: 'C6', name: 'C6', isDefault: true, motors: { [first]: motor },
      deployments: { [chute.id!]: override } };
    const sweep = async (event: 'apogee' | 'never') => {
      chute.deployEvent = event;
      const data = savedOrk({ tree, mountMotors: saved.motors, savedConfigs: [saved], activeConfigId: saved.id,
        launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null } });
      const snapshot = await opened(data, 'masked-recovery.ork');
      const reopenedChute = chuteOf(snapshot.tree);
      expect(reopenedChute['deployEvent']).toBe(event);
      expect(snapshot.savedConfigs[0]?.deployments?.[reopenedChute.id!]).toEqual(override);
      return sweepUnderNone(snapshot, motor);
    };
    const apogee = await sweep('apogee');
    const never = await sweep('never');
    expect(apogee.deployments).toHaveLength(1);
    expect(never.deployments ?? []).toHaveLength(0);
    expect(apogee.groundHitVelocity).toBeCloseTo(3.41, 1);
    expect(never.groundHitVelocity).toBeCloseTo(9.64, 1);
    expect(apogee.designFingerprint).not.toBe(never.designFingerprint);
  }, 15000);

  it('Dec21:S10a-b1 ships the same file flight and fingerprint with a conflicting browser casing', async () => {
    expect(await loadNozzleDb()).toBe('ready');
    const snapshot = await opened(bytes('reference.ork'), 'reference.ork');
    const mount = motorMounts(snapshot.tree)[0]!.id!;
    const published = (await nozzleData.load()).default.motors;
    const stock = MOTOR_DB.find(row => row.diameter <= 18.5 && published.some(entry =>
      entry.motorId === row.motorId && entry.exitDiameterM && entry.casingDiameterMm !== undefined))!;
    const picked = (await loadCatalogueMotor(stock.manufacturerAbbrev, stock.designation, 5))!;
    expect(picked.meta.motorId).toBe(stock.motorId);
    const source = { ...snapshot, mountMotors: { [mount]: picked }, savedConfigs: [], activeConfigId: null };
    const data = savedOrk(source);
    const opts = { aero: { aeroMode: 'hybrid' as const, effectiveKbf: true, autoSupersonic: false } };
    const beforeFlight = await simulateFile(data, 'casing.ork', opts);
    expect(beforeFlight.run.nozzleStages).toHaveLength(1);
    const beforeIdentity = (await describeFile(data, 'casing.ork')).designFingerprint;
    expect(beforeIdentity).toMatch(/^fp1/);
    setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: MOTOR_DB_DATE, liveCount: MOTOR_DB.length,
      added: [], changed: [{ motorId: stock.motorId, before: stock, after: { ...stock, diameter: stock.diameter + 3 },
        fields: ['diameter'] }], removed: [], rejected: [] });
    const lookup = vi.spyOn(nozzleDb, 'publishedExitSync');
    try {
      expect(publishedExitSync(stock.motorId)).toBeNull();
      expect.soft((await simulateFile(data, 'casing.ork', opts)).result.summary).toEqual(beforeFlight.result.summary);
      lookup.mockClear();
      expect((await describeFile(data, 'casing.ork')).designFingerprint).toBe(beforeIdentity);
      expect(lookup).toHaveBeenCalledWith(stock.motorId, MOTOR_DB);
    } finally {
      lookup.mockRestore();
      setCatalogueOverlay(null);
    }
  });

  it('keeps fp1 when a legacy D13W gains its published exit after native Save and reopen', async () => {
    expect(await loadNozzleDb()).toBe('ready');
    const snapshot = await opened(bytes('reference.ork'), 'reference.ork');
    const mount = motorMounts(snapshot.tree)[0]!.id!;
    const picked = (await loadCatalogueMotor('AeroTech', 'D13', 10))!;
    expect(picked.spec.designation).toBe('D13W');
    const legacy = { ...snapshot, mountMotors: { [mount]: { ...picked, meta: { ...picked.meta, motorId: undefined } } } };
    const data = savedOrk(legacy);
    const reopened = await opened(data, 'legacy-d13.ork');
    const resolved = Object.values(reopened.mountMotors)[0]!;
    expect(resolved.meta.motorId).toBe(picked.meta.motorId);
    expect(publishedExitSync(resolved.meta.motorId!)).toBeCloseTo(0.004775, 8);
    const options = { aero: { aeroMode: 'hybrid' as const, effectiveKbf: true, autoSupersonic: false },
      publishedExit: publishedExitSync, yieldToUi: () => Promise.resolve() };
    const before = await simulateDesign(legacy, options);
    const after = await simulateDesign(reopened, options);
    expect(before.run.maxAltitude).toBeGreaterThan(400);
    expect(after.run.maxAltitude - before.run.maxAltitude).toBeGreaterThan(0.5);
    const unchanged = await fingerprintOf(legacy);
    expect(await fingerprintOf(reopened)).toBe(unchanged);
    expect((await describeFile(data, 'legacy-d13.ork')).designFingerprint).toBe(unchanged);
  });

  it('keeps fp1 when the separate published nozzle chunk fails to load for D13W', async () => {
    const snapshot = await opened(bytes('reference.ork'), 'reference.ork');
    const mount = motorMounts(snapshot.tree)[0]!.id!;
    const motor = (await loadCatalogueMotor('AeroTech', 'D13', 10))!;
    expect(motor.spec.designation).toBe('D13W');
    const state = { ...snapshot, mountMotors: { [mount]: motor } };
    const options = { aero: { aeroMode: 'hybrid' as const, effectiveKbf: true, autoSupersonic: false },
      publishedExit: publishedExitSync, yieldToUi: () => Promise.resolve() };
    resetNozzleDbCache();
    const load = vi.spyOn(nozzleData, 'load').mockRejectedValue(new Error('offline nozzle chunk'));
    try {
      expect(await loadNozzleDb()).toBe('failed');
      expect(publishedExitSync(motor.meta.motorId!)).toBeNull();
      const failed = await simulateDesign(state, options);
      const failedHash = await fingerprintOf(failed.state);
      load.mockRestore();
      expect(await loadNozzleDb()).toBe('ready');
      expect(publishedExitSync(motor.meta.motorId!)).toBeCloseTo(0.004775, 8);
      const ready = await simulateDesign(state, options);
      // The published 4.775 mm exit reaches the flight, so the two flights differ (1.21 m on
      // v0.244's kernel). The apogees themselves are physics and are not pinned here.
      expect(failed.run.maxAltitude).toBeGreaterThan(400);
      expect(ready.run.maxAltitude - failed.run.maxAltitude).toBeGreaterThan(0.5);
      expect(await fingerprintOf(ready.state)).toBe(failedHash);
    } finally {
      load.mockRestore();
      resetNozzleDbCache();
    }
  }, 15000);

  it('fingerprints the mass flown from an inactive configuration’s recorded launch figures', async () => {
    const snapshot = await opened(bodyMountOrk(), 'body-mount.ork');
    const stage = snapshot.tree.components[0]!.id!;
    const mount = motorMounts(snapshot.tree)[0]!.id!;
    const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const active = { id: 'A', name: 'A', isDefault: true, motors: {} };
    const stored = (launchKg: number) => ({ id: 'B', name: 'B', isDefault: false, motors: { [mount]: motor },
      stageMassOverrides: { [stage]: { overrideMass: 0.1, overrideSubcomponentsMass: true,
        statedStageFigures: { motor: motor.spec.designation, mountId: mount, massKg: 0.1, launchKg } } } });
    const flights = [];
    const fingerprints = [];
    for (const launchKg of [0.125, 0.15]) {
      const inactive = stored(launchKg);
      const state = { ...snapshot, activeConfigId: active.id, savedConfigs: [active, inactive], mountMotors: active.motors,
        unmatchedRefs: {}, measured: { massKg: null, cgM: null } };
      fingerprints.push(await fingerprintOf(state));
      const plan = planConfigSwitch(state, inactive, { mass: String, length: String });
      const flight = await simulateDesign({ ...state, ...plan }, { publishedExit: () => null, yieldToUi: () => Promise.resolve() });
      expect(flight.build.info.mass).toBeCloseTo(launchKg, 9);
      expect(flight.run.maxAltitude).toBeGreaterThan(0);
      flights.push(flight.run.maxAltitude);
    }
    expect(flights[0]).toBeGreaterThan(flights[1]!);
    expect(fingerprints[0]).not.toBe(fingerprints[1]);
  });

  it('fingerprints the CG flown from an inactive configuration’s recorded launch figures', async () => {
    const snapshot = await opened(bodyMountOrk(), 'body-mount.ork');
    const stage = snapshot.tree.components[0]!.id!;
    const mount = motorMounts(snapshot.tree)[0]!.id!;
    const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const launchKg = 0.125;
    const dryKg = launchKg - motor.spec.masses[0]!;
    const active = { id: 'A', name: 'A', isDefault: true, motors: {} };
    const fingerprints = [];
    for (const launchCgM of [0.15, 0.2]) {
      const inactive = { id: 'B', name: 'B', isDefault: false, motors: { [mount]: motor },
        stageMassOverrides: { [stage]: { overrideMass: dryKg, overrideSubcomponentsMass: true,
          overrideCGX: 0.12, overrideSubcomponentsCG: true,
          statedStageFigures: { motor: motor.spec.designation, mountId: mount, massKg: dryKg, launchKg, cgM: 0.12, launchCgM },
        } } };
      const state = { ...snapshot, activeConfigId: active.id, savedConfigs: [active, inactive], mountMotors: active.motors,
        unmatchedRefs: {}, measured: { massKg: null, cgM: null } };
      const plan = planConfigSwitch(state, inactive, { mass: String, length: String });
      const flight = await simulateDesign({ ...state, ...plan }, { publishedExit: () => null, yieldToUi: () => Promise.resolve() });
      expect(flight.build.info.mass).toBeCloseTo(launchKg, 9);
      expect(flight.build.info.cg).toBeCloseTo(launchCgM, 9);
      fingerprints.push(await fingerprintOf(state));
    }
    expect(fingerprints[0]).not.toBe(fingerprints[1]);
  });

  it('keeps describing the file when the digest rejects', async () => {
    vi.spyOn(crypto.subtle, 'digest').mockRejectedValue(new Error('digest failed'));
    const out = await describeFile(bytes('reference.ork'), 'reference.ork');
    expect(out.designFingerprint).toBeNull();
    expect(out.analysis.lengthM).toBeGreaterThan(0);
    expect(out.fragment).toBeTruthy();
  });

  it('writes the same bytes for the same upload whatever this isolate opened before', async () => {
    const first = await describeFile(bytes('Show-off.CDX1'), 'Show-off.CDX1');
    await describeFile(bytes('lemiv-motors.ork'), 'lemiv-motors.ork');
    await simulateFile(bytes('reference.ork'), 'reference.ork', { reportSeries: 'summary', network: 'forbid' });
    await describeFile(bytes('rocksimTestRocket1.rkt'), 'rocksimTestRocket1.rkt');
    const second = await describeFile(bytes('Show-off.CDX1'), 'Show-off.CDX1');
    expect(second).toEqual(first);
    const xml = await decodeShareFragment(first.fragment);
    expect(xml).not.toMatch(/\bc\d+\b/);
  }, 120_000);

  it.each(FORMATS)('%s keeps its mount paths over separate opens, the share link and an ordinary .ork save', async file => {
    const first = await describeFile(bytes(file), file);
    const source = await opened(bytes(file), file);
    const paths = first.mounts.map(m => m.mountPath);
    expect(paths.length).toBeGreaterThan(0);
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths.every(path => /^mp1:stage\[\d+\](\/\w+\[\d+\])+$/.test(path))).toBe(true);
    const second = await describeFile(bytes(file), file);
    expect(second.mounts.map(m => m.mountPath)).toEqual(paths);
    expect(second.designFingerprint).toBe(first.designFingerprint);
    expect(first.designFingerprint).toMatch(/^fp1:[a-f0-9]{64}$/);
    const shareXml = await decodeShareFragment(first.fragment);
    expect((await describeFile(ork(shareXml), 'share.ork')).mounts.map(m => m.mountPath)).toEqual(paths);
    expect(first.designFingerprint).toBe(await fingerprintOf(source));
    const saved = savedOrk(source);
    expect((await describeFile(saved, 'saved.ork')).mounts.map(m => m.mountPath)).toEqual(paths);
    const reopened = await opened(saved, 'saved.ork');
    expect(await fingerprintOf(reopened)).toBe(first.designFingerprint);
  }, 60_000);

  it.each([
    ['reference.ork', '9611ad8206e96c662fd646d58ebff7e752180856bee4cbc4c01c72dfee0e3233'],
    ['rocksimTestRocket1.rkt', 'c357b173a52cfe9c2337cd0b5f6ffe8f4c441d2646b90d20a7e369c36e1f84d9'],
    ['Show-off.CDX1', '82744079e952547ce3592003e6304e0995ba0499f995acf0ec3498354e0f28ee'],
    ['lemiv-motors.ork', 'edfe8b44864ff3393ed329e288c6327b0826c0755d9a3a86ff575d5be9c7eabb'],
  ])(
    '%s ordinary .ork bytes match base 186df605 outside intentional angle, stage, guide and nozzle settings', async (file, expected) => {
      let xml = strFromU8(unzipSync(savedOrk(await opened(bytes(file), file)))['rocket.ork']!);
      if (file === 'rocksimTestRocket1.rkt') {
        // Dec21:BX-22. Normalize the settings and evidence from the one 1828.8 mm guide.
        expect(xml.match(/<launchrodlength>[^<]+<\/launchrodlength>/g)).toEqual(['<launchrodlength>1.8288</launchrodlength>']);
        xml = xml.replace('<launchrodlength>1.8288</launchrodlength>', '<launchrodlength>1</launchrodlength>');
        expect(importOrk(xml).configs[0]?.statedGuides).toEqual([{ simulation: 1, lengthM: 1.8288, originalFile: true }]);
        const guideAttribute = / mmrsim-stated-guides="[^"]+"/g;
        expect(xml.match(guideAttribute)).toHaveLength(1);
        xml = xml.replace(/\n +<name mmrsim-stated-guides="[^"]+"><\/name>/, '').replace(guideAttribute, '');
      }
      if (file === 'Show-off.CDX1') {
        for (const tag of ['<angleoffset method="relative">', '<radialdirection>']) {
          expect(xml).toContain(tag + '-62.21742174552633');
          xml = xml.replace(tag + '-62.21742174552633', tag + '-62.2174');
        }
        // CDX1-STAGE-1: the mark of staging read as RASAero counts it, on a text element, where desktop does not warn about it.
        expect(xml.match(/mmrsim-staging/g)).toHaveLength(1);
        expect(xml).toContain('<name mmrsim-staging="separation">');
        xml = xml.replace(' mmrsim-staging="separation"', '');
        // Dec21:S7c-1: verify the sole stage flag change before comparing all other bytes.
        expect(xml.match(/active="false"/g)).toHaveLength(1);
        const excludedBooster = /(<motorconfiguration configid="rasaero-sim-2"[^>]*>\s*<stage number="0" active="true"\/>\s*<stage number="1" active=")false/;
        expect(xml).toMatch(excludedBooster);
        xml = xml.replace(excludedBooster, '$1true');
        // Dec21:BX-7. Verify the added configuration values separately before comparing all other bytes.
        const layers = xml.match(/^[ \t]*<nozzleconfiguration configid="rasaero-sim-\d+">[^<]+<\/nozzleconfiguration>\n/gm);
        const source = await opened(bytes(file), file);
        expect(layers?.map(line => line.trim())).toEqual(source.tree.components.flatMap(stage =>
          source.savedConfigs.filter(c => Object.hasOwn(c.nozzles ?? {}, stage.id!)).map(c =>
            `<nozzleconfiguration configid="${c.id}">${String(c.nozzles?.[stage.id!] ?? 'auto')}</nozzleconfiguration>`)));
        for (const line of layers ?? []) xml = xml.replace(line, '');
        // Dec21:STATED-PICK-1. Check the saved evidence before normalizing the base digest.
        const figuresAttribute = / mmrsim-stated-stage-figures="[^"]+"/g;
        expect(xml).toMatch(figuresAttribute);
        // Desktop warns about an attribute it does not know on a component element, but not on a text element.
        expect(xml).not.toMatch(/<(?:stage|rocket) [^>]*mmrsim-stated-stage-figures/);
        const launchFigures = (stage: ComponentNode) => {
          const figures = captureStageMass(stage).statedStageFigures;
          return figures && !figures.includesMotor ? { launchKg: figures.launchKg, launchCgM: figures.launchCgM } : undefined;
        };
        expect(importOrk(xml).tree.components.map(launchFigures)).toEqual(source.tree.components.map(launchFigures));
        xml = xml.replace(figuresAttribute, '');
      }
      let id = 0;
      const normalized = xml.replace(/<id>[^<]+<\/id>/g, () => `<id>${++id}</id>`);
      expect(id).toBeGreaterThan(0);
      const digest = createHash('sha256').update(normalized).digest('hex');
      expect(digest).toBe(expected);
    });

  it('the app\'s own saves keep random ids; only an injected id source is deterministic', () => {
    const tree = importOrk(referenceXml()).tree;
    const ids = (xml: string) => [...xml.matchAll(/<id>([^<]+)<\/id>/g)].map(m => m[1]);
    const a = ids(exportOrk({ name: 'x', tree })), b = ids(exportOrk({ name: 'x', tree }));
    expect(a.length).toBeGreaterThan(1);
    expect(a.some((id, i) => id !== b[i])).toBe(true);
    let n = 0;
    const counter = () => `id-${++n}`;
    const c = exportOrk({ name: 'x', tree, newId: counter });
    n = 0;
    expect(exportOrk({ name: 'x', tree, newId: counter })).toBe(c);
  });

  it('a share link written by release v0.100 still decodes and describes like the file it came from', async () => {
    // __fixtures__/share-link-v0.100.txt: reference.ork opened, saved and encoded by v0.100's own
    // importOrk, exportOrk and encodeShareFragment (7e41330, 2026-09-03). Never regenerate it with today's code.
    const old = readFileSync(join(repoRoot(), 'packages', 'app', 'src', 'services', '__fixtures__', 'share-link-v0.100.txt'), 'utf8').trim();
    expect(old.startsWith('#d=1.')).toBe(true);
    const xml = await decodeShareFragment(old);
    expect(importOrk(xml).name).toBe('Reference Rocket');
    const fromLink = await describeFile(ork(xml), 'old-link.ork');
    const fromFile = await describeFile(bytes('reference.ork'), 'reference.ork');
    expect(fromLink.mounts).toEqual(fromFile.mounts);
    for (const key of ['lengthM', 'referenceDiameterM', 'dryMassKg', 'dryCgM', 'cpM', 'stabilityCalibers'] as const) {
      close(fromLink.analysis[key], fromFile.analysis[key]!);
    }
    close(fromLink.analysis.cdEstimate.value, fromFile.analysis.cdEstimate.value!);
    expect((await describeFile(ork(xml), 'old-link.ork')).fragment.startsWith('#d=1.')).toBe(true);
  }, 60_000);

  it('existing #d=1. links still decode, and the size refusals are named without changing their words', async () => {
    const appLink = await encodeShareFragment(referenceXml());
    expect(importOrk(await decodeShareFragment(appLink)).name).toBe('Reference Rocket');
    const tooMuchXml = await encodeShareFragment('x'.repeat(MAX_INFLATED_BYTES + 1)).catch((e: unknown) => e);
    let seed = 1;
    const noise = Array.from({ length: MAX_FRAGMENT_CHARS }, () => String.fromCharCode(33 + ((seed = (seed * 48271) % 2147483647) % 90))).join('');
    const tooLong = await encodeShareFragment(noise).catch((e: unknown) => e);
    for (const e of [tooMuchXml, tooLong]) {
      expect(e).toMatchObject({ name: SHARE_TOO_LARGE_ERROR_NAME, message: 'This design is too large for a share link — send the .ork file instead.' });
    }
  }, 60_000);
});

afterEach(() => resetKernelForTests());
