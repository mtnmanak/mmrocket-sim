// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { ComponentNode } from '@online-openrocket/engine';
import { buildDesign, KERNEL_HANDLES } from './buildDesign.js';
import { designCdOf } from './designCd.js';
import { designBuildInputOf, deriveLaunchInputs } from './designDerivation.js';
import { DESCRIBE_BASIS, describeFile, MAX_STAGE_PARTITIONS, motorFreeOrk, stagePartitionReconstructs, motorFreeProjection, type DescribeFileResult } from './describeFile.js';
import { resolveFlightState } from './flightState.js';
import { exportOrk, importOrk } from './orkFile.js';
import { decodeShareFragment, encodeShareFragment, MAX_FRAGMENT_CHARS, MAX_INFLATED_BYTES, SHARE_TOO_LARGE_ERROR_NAME } from './shareLink.js';
import { shownCp } from './simReport.js';
import { APP_DEFAULT_AERO, resetKernelForTests, SimulateDesignError, withKernel } from './simulateDesign.js';
import { openHeadlessDesign, planHeadlessImport, simulateFile } from './simulateFile.js';
import { engineTree, launchMountOf, motorMounts, stages } from '../tree/treeModel.js';
import { drawnRadius } from '../tree/schematicLayout.js';
import { resolveTransitionRadii } from '../tree/transitionRadii.js';
import { DELAY_HINT_GRAMMAR, motorLinkParams } from './motorLink.js';
import { MOTOR_DB } from './motorDb.js';
import { bundleHasCurve, defaultDelay } from './thrustcurve.js';
import * as thrustcurve from './thrustcurve.js';
import * as delayPolicy from './motorDelayPolicy.js';
import * as fileServices from './simulateFile.js';
import * as shareLinks from './shareLink.js';
import { importRkt } from './rocksimFile.js';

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
  it.each([false, true])('changes only import text when the E15W RockSim every-delay default changes (staged=%s)', async staged => {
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
    expect(current).toEqual({ ...previous, notes: { ...previous.notes,
      import: { ...previous.notes.import, text: current.notes.import.text } } });
    expect(current.notes.import.text).toContain('uses 7 s, the longest verified delay sold');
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
    .filter(name => /\.(ork|rkt|cdx1)$/i.test(name)).sort())('%s: separate aero model and Kbf fields', async file => {
    const out = await describeFile(bytes(file), file);
    expect(out.analysis.aeroModel).toBe('classic');
    expect(out.analysis.rogersKbf).toBe(true);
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

  it('reports the committed CDX1 nozzle loss in the link and the shared .ork writer', async () => {
    const file = '38-54 2-stage.CDX1';
    const source = await opened(bytes(file), file);
    const [sustainer, booster] = source.tree.components;
    expect(source.savedConfigs).toHaveLength(4);
    expect(source.activeConfigId).toBe('rasaero-sim-2');
    expect(source.savedConfigs.map(c => c.nozzles![booster!.id!]))
      // RASAero's stated 0 now means explicit OFF, not an automatic null.
      .toEqual([0, booster!['nozzleExitDiameter'], sustainer!['nozzleExitDiameter'], booster!['nozzleExitDiameter']]);
    const out = await describeFile(bytes(file), file);
    const note = out.notes.export.find(n => /Nozzle exit diameters differ/.test(n));
    expect(note).toMatch(/1 stage in 2 saved configurations/);
    const notes: string[] = [];
    const p = motorFreeProjection(source);
    exportOrk({ name: file, tree: p.tree, configs: p.savedConfigs, activeConfigId: p.activeConfigId, notes });
    expect(notes).toContain(note);
    const back = importOrk(await decodeShareFragment(out.fragment));
    expect(back.tree.components.map(s => s['nozzleExitDiameter']))
      .toEqual(source.tree.components.map(s => s['nozzleExitDiameter']));
    expect(back.configs.every(c => c.nozzles === undefined)).toBe(true);
  }, 60_000);

  it('counts nozzle loss by distinct stage and configuration, including automatic, off and parallel stages', () => {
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
      exportOrk({ name: 'Nozzles', tree, configs, notes });
      return notes;
    };
    expect(write([config('a', { s: null, p: null }), config('b', { p: 0.01, auto: 0 })]))
      .toEqual([expect.stringMatching(/3 stages in 2 saved configurations/)]);
    expect(write([config('one', { p: null })])).toEqual([expect.stringMatching(/1 stage in 1 saved configuration;/)]);
    expect(write([config('same', { s: 0.02, p: 0, auto: null, nan: null, negative: null, text: null, inf: null, missing: 0.03, undefined: 0.02 }), config('absent')])).toEqual([]);
    expect(write([])).toEqual([]);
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
