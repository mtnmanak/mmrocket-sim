// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrkRocket, type ComponentNode, type RocketTree, type SimulationOptions } from '@online-openrocket/engine';
import type { MountMotor } from '../model/design.js';
import { effectiveAero } from '../prefs/aeroChoice.js';
import { DEFAULT_PREFS } from '../prefs/preferences.js';
import { addChild, addStage, defaultTree, motorMounts } from '../tree/treeModel.js';
import { APP_VERSION } from '../version.js';
import { testMotor } from './autoDelay.testSupport.js';
import { buildDesign, KERNEL_HANDLES } from './buildDesign.js';
import {
  deriveLaunchInputs, designBuildInputOf, hardwareDeltaKgOf, legacyPadMassStepOf, provenanceKeyOf, type AeroState,
  type DesignState,
} from './designDerivation.js';
import { catalogueMotorMass, LEGACY_PAD_MASS_KEY } from './hardwareMass.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { loadCatalogueMotor } from './motorMatch.js';
import { assignMotorRecord } from './configSync.js';
import { flushSession, loadSession, saveSessionDebounced } from './session.js';
import type { OrkMotorRef } from './orkFile.js';
import { comparable, provenanceValues } from './simulate.testSupport.js';
import { padMassTextFor } from './unitText.js';
import { INITIAL_UNITS, IMPERIAL_UNITS, uiToSi } from '../prefs/units.js';
import { changedSinceRun, commentsOf, commentTypesOf, runMatchesDesign } from './simReport.js';
import {
  APP_DEFAULT_AERO, flyBuiltDesign, simulateDesign, SimulateDesignError, withKernel,
} from './simulateDesign.js';
import { nozzleData } from './nozzleData.js';
import { loadNozzleDb, resetNozzleDbCache } from './nozzleDb.js';

/**
 * THE HEADLESS LAUNCH, on the real kernel (2026-10-01). What simulateDesign
 * adds around flyBuiltDesign — the build, the legacy pad-mass settle App's
 * reconcile effect makes before any Launch, the Launch gate, the kernel lock
 * — and what it says when it cannot fly. flyBuiltDesign.test.ts pins the
 * flight itself; App.simulate.test.tsx pins this against the button.
 */

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline (test)'); }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const CLASSIC: AeroState = { aeroMode: 'classic', effectiveKbf: true, autoSupersonic: false };
const AUTO: AeroState = { aeroMode: 'auto', effectiveKbf: true, autoSupersonic: false };
const state = (tree: RocketTree, mountMotors: Record<string, MountMotor>, over: Partial<DesignState> = {}): DesignState => ({
  tree, mountMotors, launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null }, savedConfigs: [],
  activeConfigId: null, unmatchedRefs: {}, ...over,
});
const c6 = async () => (await loadCatalogueMotor('Estes', 'C6', 5))!;

it('completes a headless design flight without using Web Crypto', async () => {
  const s = await starter();
  const digest = vi.spyOn(crypto.subtle, 'digest').mockRejectedValue(new Error('digest failed'));
  const out = await simulateDesign(s, { aero: CLASSIC });
  expect(digest).not.toHaveBeenCalled();
  expect(out.run).not.toHaveProperty('designFingerprint');
  expect(out.run.maxAltitude).toBeGreaterThan(0);
});

it('S7b-2 the shared API/headless runner emits the same flight weights as the app projection', async () => {
  const s = await starter();
  const mount = motorMounts(s.tree)[0]!;
  const body = s.tree.components[0]!.children!.find(n => n.type === 'bodytube')!;
  s.tree = addChild(s.tree, body.id!, { ...mount, id: 'second', cluster: '3-ring' });
  s.mountMotors['second'] = { ...s.mountMotors[mount.id!]!, ignition: { event: 'launch', delay: 1 } };
  const observed: RocketTree[] = [];
  const handles = { ...KERNEL_HANDLES, build: (tree: RocketTree) => {
    observed.push(tree);
    return KERNEL_HANDLES.build(tree);
  } };
  const result = await simulateDesign(s, { handles, aero: CLASSIC, publishedExit: () => 0.01 });
  expect(motorMounts(observed.at(-1)!).map(n => n['nozzleExitWeight'])).toEqual([0.01 ** 2, 0.01 ** 2]);
  expect(JSON.stringify(result.state.tree)).not.toContain('nozzleExitWeight');
}, 60_000);

it.each(['never', 'different burns', 'published', 'unmatched', 'typed'] as const)(
  'ORK111-EXIT passes the right areas to the flight kernel with %s', async mode => {
    const s = await starter();
    const mount = motorMounts(s.tree)[0]!;
    const body = s.tree.components[0]!.children!.find(n => n.type === 'bodytube')!;
    s.tree = addChild(s.tree, body.id!, { ...mount, id: 'second' });
    const original = s.mountMotors[mount.id!]!;
    const first = { ...original, meta: { ...original.meta, statedNozzleExitM: 0.008 } };
    s.mountMotors[mount.id!] = first;
    if (mode === 'unmatched') {
      s.unmatchedRefs = { second: { designation: 'Unmatched', manufacturer: 'Unknown', diameter: 0.018,
        length: 0.07, delay: 0, statedNozzleExitM: 0.025 } };
    } else {
      s.mountMotors.second = { ...original, meta: { ...original.meta,
        ...(mode === 'published' ? {} : { statedNozzleExitM: 0.012 }) },
        ignition: { event: mode === 'never' ? 'never' : 'launch', delay: 0 },
        spec: { ...original.spec, times: original.spec.times.map(t => 1.7 * t) } };
    }
    if (mode === 'typed') s.tree.components[0]!['nozzleExitDiameter'] = 0.02;
    const observed: RocketTree[] = [];
    const handles = { ...KERNEL_HANDLES, build: (tree: RocketTree) => {
      observed.push(tree);
      return KERNEL_HANDLES.build(tree);
    } };
    const out = await simulateDesign(s, { handles, aero: CLASSIC, publishedExit: () => 0.006 });
    const flown = observed.at(-1)!;
    const secondExit = mode === 'published' ? 0.006 : 0.012;
    const expected = mode === 'typed' ? 0.02 : mode === 'never' || mode === 'unmatched' ? 0.008 : Math.hypot(0.008, secondExit);
    expect(flown.components[0]!['nozzleExitDiameter']).toBeCloseTo(expected, 12);
    expect(motorMounts(flown).map(n => n['nozzleExitWeight'])).toEqual(mode === 'unmatched'
      ? [undefined, undefined] : [0.008 ** 2, mode === 'never' ? 0 : secondExit ** 2]);
    expect(out.run.maxAltitude).toBeGreaterThan(0);
  });

it('ORK111-EXIT survives autosave and replacing it with the same catalogue motor makes the saved flight changed', async () => {
  const s = await starter();
  const id = motorMounts(s.tree)[0]!.id!;
  const sameCatalogueMotor = s.mountMotors[id]!;
  s.mountMotors[id] = { ...sameCatalogueMotor, meta: { ...sameCatalogueMotor.meta, statedNozzleExitM: 0.008 } };
  saveSessionDebounced({ ...s, appVersion: APP_VERSION });
  flushSession();
  const restored = loadSession();
  expect(restored?.mountMotors?.[id]?.meta.statedNozzleExitM).toBe(0.008);
  const flown = await simulateDesign(s, { aero: CLASSIC, publishedExit: () => 0.004 });
  expect(changedSinceRun(flown.run, flown.provenance)).toEqual([]);
  const mountMotors = assignMotorRecord(s.mountMotors, id, sameCatalogueMotor,
    { tree: s.tree, primaryMountId: id, droppedRef: undefined, remainingRefs: {} });
  expect(mountMotors[id]?.meta.statedNozzleExitM).toBeUndefined();
  const replacement = await simulateDesign({ ...s, mountMotors }, { aero: CLASSIC, publishedExit: () => 0.004 });
  expect(changedSinceRun(flown.run, replacement.provenance)).toContain('the design');
});

it('KS2 r3 a refused unknown nozzle rebuilds the typed handle with accepted published weights', async () => {
  const tree = defaultTree();
  const motor = testMotor(false, 5);
  const mounted = { ...motor, spec: { ...motor.spec, diameter: 0.018, length: 0.07, cgX: 0.035 } };
  const s = state(tree, { [motorMounts(tree)[0]!.id!]: mounted });
  s.tree = { ...s.tree, components: [{ ...s.tree.components[0]!, nozzleExitDiameter: 0.003 }] };
  const mount = motorMounts(s.tree)[0]!;
  const body = s.tree.components[0]!.children!.find(n => n.type === 'bodytube')!;
  for (const id of ['second', 'bad']) s.tree = addChild(s.tree, body.id!, { ...mount, id });
  const m = s.mountMotors[mount.id!]!;
  s.mountMotors[mount.id!] = { ...m, meta: { ...m.meta, motorId: 'first' } };
  s.mountMotors['second'] = { ...m, meta: { ...m.meta, motorId: 'second' }, ignition: { event: 'launch', delay: 1 } };
  s.mountMotors['bad'] = { ...m, meta: { ...m.meta, motorId: 'bad' },
    spec: { ...m.spec, masses: m.spec.masses.map((x, i, all) => i === all.length - 1 ? -0.001 : x) } };
  s.detachedOverrides = { ignitions: { bad: { event: 'launch', delay: 1 } } };
  const observed: RocketTree[] = [];
  const handles = { ...KERNEL_HANDLES, build: (tree: RocketTree) => {
    observed.push(tree); return KERNEL_HANDLES.build(tree);
  } };
  const result = await simulateDesign(s, { handles, aero: CLASSIC,
    publishedExit: id => id === 'bad' ? null : id === 'first' ? 0.01 : 0.02 });
  expect(result.build.motorFailures.map(f => f.mountId)).toEqual(['bad']);
  expect(result.run.flightOverrides ?? []).toEqual([]);
  expect(motorMounts(observed.at(-1)!).map(n => n['nozzleExitWeight']))
    .toEqual([0.01 ** 2, 0.02 ** 2, undefined]);
}, 60_000);

it('KS2 r3 a failed nozzle chunk reports equal shares for a typed mixed flight', async () => {
  resetNozzleDbCache();
  const loader = vi.spyOn(nozzleData, 'load').mockRejectedValue(new Error('offline chunk'));
  try {
    const s = await starter();
    s.tree = { ...s.tree, components: [{ ...s.tree.components[0]!, nozzleExitDiameter: 0.003 }] };
    const mount = motorMounts(s.tree)[0]!;
    const body = s.tree.components[0]!.children!.find(n => n.type === 'bodytube')!;
    s.tree = addChild(s.tree, body.id!, { ...mount, id: 'second' });
    s.mountMotors['second'] = { ...s.mountMotors[mount.id!]!, meta: { label: 'Other', motorId: 'other' },
      ignition: { event: 'launch', delay: 1 } };
    const result = await simulateDesign(s, { aero: CLASSIC });
    expect(result.run.comments).toContain('divided equally per motor copy');
    expect(result.run.comments).toContain('thrust and power-on drag');
  } finally { loader.mockRestore(); resetNozzleDbCache(); }
}, 60_000);

it('S7a-1 a stage name with a pipe leaves flight comment levels and types aligned', async () => {
  resetNozzleDbCache();
  const loader = vi.spyOn(nozzleData, 'load').mockRejectedValue(new Error('offline chunk'));
  try {
    const s = await starter();
    const stage = s.tree.components[0]!;
    stage.name = 'Booster | Test';
    stage.nozzleExitDiameter = 0.003;
    const { run } = await simulateDesign(s, { aero: CLASSIC });
    expect(commentsOf(run)).toContainEqual(expect.objectContaining({
      level: 'caution', text: expect.stringContaining('nozzle throats for Booster / Test.'),
    }));
    expect(commentTypesOf(run)).toContain('nozzle-data-unavailable');
  } finally { loader.mockRestore(); resetNozzleDbCache(); }
}, 30_000);

/** The starter rocket with its C6. */
async function starter(): Promise<DesignState> {
  const tree = defaultTree();
  return state(tree, { [motorMounts(tree)[0]!.id!]: await c6() });
}

/** The starter rocket with an AeroTech F67 on Auto delay: Auto aero crosses Mach 0.9 on it (measured 1.118). */
async function f67Auto(): Promise<DesignState> {
  const tree = defaultTree();
  const f67 = (await loadCatalogueMotor('AeroTech', 'F67', 6))!;
  return state(tree, { [motorMounts(tree)[0]!.id!]: { ...f67, meta: { ...f67.meta, autoDelay: true } } });
}

/** The pad mass a build of `s` (no pad mass) would carry 20 g of hardware at. */
function padFor20g(s: DesignState, mountId: string): number {
  const d = deriveLaunchInputs(s, CLASSIC);
  const b = buildDesign(designBuildInputOf({
    tree: s.tree, assigned: d.assigned, effectiveKbf: true, effectiveSupersonic: false,
    measuredDryMassKg: null, primaryMountId: d.primaryMountId, currentSetKey: d.currentSetKey,
  }), KERNEL_HANDLES);
  if ('error' in b) throw new Error(b.error);
  return b.info.massEmpty + catalogueMotorMass(s.tree, [[mountId, s.mountMotors[mountId]!]])! + 0.02;
}

describe('APP_DEFAULT_AERO', () => {
  it('is what a first visit flies: effectiveAero over the stored defaults, before any Auto upgrade', () => {
    expect(APP_DEFAULT_AERO).toStrictEqual({ ...effectiveAero(DEFAULT_PREFS, null), autoSupersonic: false });
    expect(APP_DEFAULT_AERO).toStrictEqual({ aeroMode: 'classic', effectiveKbf: true, autoSupersonic: false });
  });
});

describe('simulateDesign flies the design', () => {
  it.each(['', '   '])('Dec21:BX-14 records a blank Launch name as Rocket (%j)', async name => {
    const input = await starter();
    const { run } = await simulateDesign({ ...input, tree: { ...input.tree, name } }, { aero: CLASSIC });
    expect(run.rocket).toBe('Rocket');
  });

  it.each([false, true])('releases the headless engine handle when the launch rejects: %s', async fails => {
    const input = fails ? state(defaultTree(), {}) : await starter();
    const build = vi.fn(KERNEL_HANDLES.build);
    const launch = simulateDesign(input, { handles: { ...KERNEL_HANDLES, build } });
    if (fails) await expect(launch).rejects.toMatchObject({ kind: 'no-motor' });
    else await expect(launch).resolves.toHaveProperty('result.summary');
    expect(build).toHaveBeenCalledOnce();
    expect(() => build.mock.results[0]!.value.staticInfo()).toThrow('stale engine handle');
  });

  it('protects a persisted loadout refusal before reporting a headless flight error', async () => {
    const input = state(defaultTree(), {}, { activeConfigId: 'refused', savedConfigs: [{
      id: 'refused', name: 'Club', isDefault: true, motors: {}, motorLoadoutRefusal: 'Refused “motor”\n\u200b\u202e',
    }] });
    await expect(simulateDesign(input)).rejects.toThrow('Flight configuration “Club”. Refused “motor”[U+200B][U+202E]'); // Dec21:S7c-6
  });
  it('defaults to microtask yields with the watchdog on during an auto-delay flight', async () => {
    const input = await f67Auto();
    const timer = vi.spyOn(globalThis, 'setTimeout');
    try {
      const out = await simulateDesign(input, { kernelDeadHolderMs: 10_000 });
      expect(out.flight.delayResolution.probes).toBeGreaterThan(0);
      expect(out.flight.delayResolution.mounts.some(mount => mount.mode === 'auto')).toBe(true);
      expect(timer).not.toHaveBeenCalled();
    } finally { timer.mockRestore(); }
  }, 60_000);

  it('floors every Auto/Mach probe and reported flight only when opted in', async () => {
    const input = await f67Auto();
    input.launch = { ...input.launch, timeStepS: 0.01 };
    const observed: number[] = [];
    const originalBuild = KERNEL_HANDLES.build;
    const handles = { ...KERNEL_HANDLES, build: (...args: Parameters<typeof originalBuild>) => {
      const rocket = originalBuild(...args);
      const simulate = rocket.simulate.bind(rocket);
      vi.spyOn(rocket, 'simulate').mockImplementation(options => {
        observed.push(options?.timeStep ?? 0.05);
        return simulate(options);
      });
      return rocket;
    } };
    const normal = await simulateDesign(input, { handles, aero: AUTO });
    expect(observed.length).toBeGreaterThan(1);
    expect(observed.every(step => step === 0.01)).toBe(true);
    expect(normal.run.timeStepS).toBe(0.01);
    observed.length = 0;
    const floored = await simulateDesign(input, { handles, aero: AUTO, minTimeStepS: 0.05 });
    expect(floored.flight.delayResolution.probes).toBeGreaterThan(0);
    expect(floored.autoSupersonic).toBe(true);
    expect(observed.length).toBeGreaterThan(1);
    expect(observed.every(step => step === 0.05)).toBe(true);
    expect(floored.run.timeStepS).toBe(0.05);
    expect(input.launch.timeStepS).toBe(0.01);
  }, 60_000);

  it('threads summary series through the headless Launch and leaves full as the default', async () => {
    const input = await starter();
    const diagnostics = vi.spyOn(OrkRocket.prototype, 'aeroDiagnostics');
    const full = await simulateDesign(input);
    expect(diagnostics).not.toHaveBeenCalled();
    expect(full.run.windAngleReserve).toBeUndefined();
    const summary = await simulateDesign(input, { reportSeries: 'summary', windReserve: true });
    expect(full.result.series['Vs']?.length).toBeGreaterThan(0);
    expect(full.run.loads?.maxQ).toMatchObject({ value: expect.any(Number) });
    expect(summary.result.series['Vs']).toHaveLength(summary.result.series.time.length);
    expect(summary.result.series['Vs']).toEqual(full.result.series['Vs']);
    expect(summary.result.series['g']).toBeUndefined();
    expect(summary.run.loads).toEqual({ maxQ: null, maxQAlpha: null });
    expect(summary.run.windAngleReserve).toBeUndefined();
    expect(diagnostics).not.toHaveBeenCalled();
    diagnostics.mockRestore();
    expect(summary.result.summary).toEqual(full.result.summary);
    expect(summary.result.series.altitude).toEqual(full.result.series.altitude);
  }, 60_000);

  it('keeps the kernel series and events identical when safety limits change', async () => {
    const input = await starter();
    const defaults = await simulateDesign(input);
    const custom = await simulateDesign(input, { safetyLimits: { minRodExitVelocity: 500, maxLandingRate: 0.25 } });
    expect(custom.result).toEqual(defaults.result);
    expect(provenanceValues(custom.provenance)).toEqual(provenanceValues(defaults.provenance));
    expect(custom.run.safetyLimits).toEqual({ minRodExitVelocity: 500, maxLandingRate: 0.25 });
    expect(custom.run.safeLiftoffSpeed).toBe(false);
  }, 60_000);

  it('forwards the host yield through the Launch path', async () => {
    const yieldToUi = vi.fn(() => Promise.resolve());
    const out = await simulateDesign(await f67Auto(), { yieldToUi });
    expect(out.flight.delayResolution.probes).toBeGreaterThan(0);
    expect(yieldToUi).toHaveBeenCalled();
  }, 60_000);

  it('N007 headless Launch uses imperial limit entries in frozen report comments', async () => {
    const s = await starter();
    const out = await simulateDesign(s, { units: IMPERIAL_UNITS,
      advisoryLimits: { maxAirspeedMs: uiToSi('velocity', 'ft/s', 10) } });
    expect(out.run.comments).toContain('10 ft/s (3 m/s)');
  });
  it.each([1000, 10])('N003 a charge at late ignition %s s has conditional configuration advice, not deployment attribution', async (ignitionDelay) => {
    const s = await starter();
    const mount = motorMounts(s.tree)[0]!;
    const late: ComponentNode = { ...structuredClone(mount), id: 'late-mount', name: 'Late motor mount' };
    const insert = (nodes: ComponentNode[]): boolean => {
      for (const node of nodes) {
        if (node.children?.some(child => child.id === mount.id)) { node.children.push(late); return true; }
        if (insert(node.children ?? [])) return true;
      }
      return false;
    };
    expect(insert(s.tree.components)).toBe(true);
    const zero = (await loadCatalogueMotor('Estes', 'C6', 0))!;
    s.mountMotors[late.id!] = { ...zero, ignition: { event: 'launch', delay: ignitionDelay } };
    const out = await simulateDesign(s);
    const charge = out.result.events.find(e => e.type === 'EJECTION_CHARGE' && e.motorMountId === late.id)!;
    const deployment = out.result.events.find(e => e.type === 'RECOVERY_DEVICE_DEPLOYMENT')!;
    expect(charge.time).toBeGreaterThan(deployment.time);
    if (ignitionDelay === 1000) {
      expect(charge.time).toBeGreaterThan(out.result.events.find(e => e.type === 'GROUND_HIT')!.time);
    } else expect(charge.time).toBeLessThan(out.result.events.find(e => e.type === 'GROUND_HIT')!.time);
    const advice = commentsOf(out.run).find(c => c.text.includes('zero-second'))!;
    expect(advice.level).toBe('caution');
    expect(advice.text).toContain('Configuration caution');
    expect(advice.text).toContain('if');
    expect(advice.text).toContain('already deployed');
    expect(advice.text).toContain('before landing');
    expect(advice.text).not.toMatch(/and triggers|triggered/);
  }, 30_000);
  it('W2-WARN personal advice leaves the entire real-kernel flight unchanged', async () => {
    const s = await starter();
    const plain = await simulateDesign(s);
    const advised = await simulateDesign(s, { advisoryLimits: { maxAirspeedMs: 1, maxMach: 0.01,
      armingAltitudeM: 1000, armingCautionBandM: 100 } });
    // Differential comparison in one Node runtime, not a hard-coded kernel float.
    expect(advised.result).toEqual(plain.result);
    expect(provenanceValues(advised.provenance)).toEqual(provenanceValues(plain.provenance));
    expect(advised.run.advisoryLimits?.armingAltitudeM).toBe(1000);
    expect(advised.run.comments).toContain('your maximum');
  });
  it.each([false, true])('R7: Launch and headless keep a legacy motor identity with Auto=%s', async (autoDelay) => {
    const s = await starter();
    const [id, mm] = Object.entries(s.mountMotors)[0]!;
    delete mm.meta.motorId;
    delete mm.meta.exMotorId;
    mm.meta.autoDelay = autoDelay;
    const out = await simulateDesign(s, { aero: CLASSIC });
    const derived = deriveLaunchInputs(s, CLASSIC);
    const built = buildDesign(designBuildInputOf({
      tree: s.tree, assigned: derived.assigned, effectiveKbf: true, effectiveSupersonic: false,
      measuredDryMassKg: null, primaryMountId: id, currentSetKey: derived.currentSetKey,
    }), KERNEL_HANDLES);
    if ('error' in built) throw new Error(built.error);
    const launched = await flyBuiltDesign({
      built, tree: s.tree, derived: { ...derived, primaryMountId: id },
      launch: s.launch, aero: CLASSIC, activeConfigId: null, savedConfigs: [],
      provenance: out.provenance, onSupersonicUpgrade: () => {},
    });
    mm.meta.autoDelay = !autoDelay;
    const changed = provenanceKeyOf({ ...deriveLaunchInputs(s, CLASSIC), tree: s.tree,
      launch: s.launch, hardwareDeltaKg: 0, aero: CLASSIC });
    for (const run of [out.run, launched.run]) {
      expect(run.delayResolution!.mounts[0]!.motorIdentity).toBe('Estes/C6');
      expect(runMatchesDesign(run, out.provenance)).toBe(true);
      expect(changedSinceRun(run, out.provenance)).toEqual([]);
      expect(changed.motorSetKey).toBe(run.motorSetKey);
      expect(runMatchesDesign(run, changed)).toBe(false);
      expect(changedSinceRun(run, changed)).toEqual(['the motor delay policy']);
    }
  }, 30000);

  it('says which build flew it, the state it flew, and the full provenance key', async () => {
    const s = await starter();
    const out = await simulateDesign(s);
    expect(out.appVersion).toBe(APP_VERSION);
    expect(out.state).toBe(s); // no legacy value: nothing to settle
    expect(out.autoSupersonic).toBe(false);
    expect(out.build.hardware.state).toBe('none');
    const d = deriveLaunchInputs(s, APP_DEFAULT_AERO);
    expect(provenanceValues(out.provenance)).toStrictEqual(provenanceValues(provenanceKeyOf({
      physicsKey: d.physicsKey, tree: s.tree, assigned: d.assigned, hardwareDeltaKg: 0, launch: s.launch,
      aero: APP_DEFAULT_AERO,
    })));
    expect(out.run.designKey).toBe(out.provenance.designKey);
    expect(out.run.motorSetKey).toBe(out.provenance.motorSetKey);
    expect(out.run.motorDataKeys).toEqual(out.provenance.motorDataKeys);
    expect(Object.keys(out.run.motorDataKeys!)).toEqual(d.assigned.map(([id]) => id));
    expect(out.result.summary.maxAltitude).toBeGreaterThan(0);
  }, 30000);

  it('says when Auto crossed Mach 0.9 — what App would now fly the design on', async () => {
    const out = await simulateDesign(await f67Auto(), { aero: AUTO });
    expect(out.flight.usedSupersonic).toBe(true);
    expect(out.autoSupersonic).toBe(true);
    expect(out.run.aeroModel).toBe('auto-supersonic');
    expect(out.provenance.autoSupersonic).toBe(false); // stamped as of the click, as App stamps it
  }, 30000);

  it('passes aero.autoSupersonic through: the second Launch App would fly', async () => {
    const out = await simulateDesign(await f67Auto(), { aero: { ...AUTO, autoSupersonic: true } });
    expect(out.autoSupersonic).toBe(true);
    expect(out.provenance.autoSupersonic).toBe(true);
  }, 30000);

  it.each([
    [{ pressureThrustEnabled: false }, 'pressureThrustNs', 'baseReliefNs'],
    [{ nozzleBaseReliefEnabled: false }, 'baseReliefNs', 'pressureThrustNs'],
  ] as const)('passes nozzle switches %j through the Auto probe and Supersonic re-flight', async (nozzleTerms, disabled, enabled) => {
    const input = await f67Auto();
    input.tree.components[0]!.nozzleExitDiameter = 0.02;
    input.launch = { ...input.launch, launchAltitudeM: 1400 };
    const observed: (SimulationOptions | undefined)[] = [];
    const handles = { ...KERNEL_HANDLES, build: (tree: RocketTree) => {
      const rocket = KERNEL_HANDLES.build(tree);
      const simulate = rocket.simulate.bind(rocket);
      vi.spyOn(rocket, 'simulate').mockImplementation(options => {
        observed.push(options);
        return simulate(options);
      });
      return rocket;
    } };
    const out = await simulateDesign(input, { handles, aero: AUTO, nozzleTerms });
    expect(out.flight.usedSupersonic).toBe(true);
    expect(out.run.aeroModel).toBe('auto-supersonic');
    expect(observed.length).toBeGreaterThan(1);
    for (const options of observed) expect(options).toEqual(expect.objectContaining(nozzleTerms));
    expect(out.result.summary.nozzleImpulses?.[disabled]).toBe(0);
    expect(out.result.summary.nozzleImpulses?.[enabled]).toBeGreaterThan(0);
  }, 60_000);
});

/**
 * THE LEGACY PAD-MASS SETTLE. App's reconcile effect runs after the first
 * build and before any Launch, so the Launch button never flies a value keyed
 * 'legacy'. The branch that moves a number is the drop for a file whose
 * primary motor is not loaded: before the effect, the build flies the value as
 * hardware under the booster. The headless run must fly the settled state.
 */
describe('simulateDesign settles a legacy pad mass as App does before any Launch', () => {
  /** A sustainer whose motor is only an unmatched reference, over a booster carrying a C6 with a legacy pad mass. */
  async function legacyTwoStage(): Promise<{ legacy: DesignState; booster: string }> {
    const base = defaultTree();
    const sustainerMount = motorMounts(base)[0]!.id!;
    const { tree: staged, newId } = addStage(base);
    const tree = addChild(staged, newId, {
      type: 'bodytube', id: 'boo-bt', name: 'Booster tube', length: 0.1, outerRadius: 0.0124, thickness: 0.0003,
      children: [{ type: 'innertube', id: 'boo-mmt', name: 'Booster MMT', motorMount: true,
        length: 0.07, outerRadius: 0.0095, thickness: 0.0003 } as ComponentNode],
    } as ComponentNode);
    const booster = 'boo-mmt';
    expect(motorMounts(tree).map((m) => m.id)).toEqual([sustainerMount, booster]);
    const plain = state(tree, { [booster]: await c6() }, {
      unmatchedRefs: { [sustainerMount]: { designation: 'K550', delay: 10, padMassKg: 1.2 } as OrkMotorRef },
    });
    const kg = padFor20g(plain, booster);
    const legacy = { ...plain, mountMotors: { [booster]: { ...plain.mountMotors[booster]!, padMassKg: kg, padMassWeighedWith: LEGACY_PAD_MASS_KEY } } };
    return { legacy, booster };
  }

  it('drops it when the file’s primary is not loaded: flies the settled state, not the hardware', async () => {
    const { legacy, booster } = await legacyTwoStage();
    // Without the settle the value would fly as hardware — else this proves nothing.
    const d = deriveLaunchInputs(legacy, CLASSIC);
    const raw = buildDesign(designBuildInputOf({
      tree: legacy.tree, assigned: d.assigned, effectiveKbf: true, effectiveSupersonic: false, measuredDryMassKg: null,
      primaryMountId: d.primaryMountId, currentSetKey: d.currentSetKey,
    }), KERNEL_HANDLES);
    expect('error' in raw ? null : raw.hardware.state).toBe('ok');
    expect(d.filePrimaryMountId).not.toBe(d.primaryMountId);

    const out = await simulateDesign(legacy, { aero: CLASSIC });
    expect(out.build.hardware.state).not.toBe('ok');
    // The reason the apogee moved, in the notice App shows for it (verify-step1 finding 6).
    const step = legacyPadMassStepOf({ state: legacy, derived: d, hardware: 'error' in raw ? null : raw.hardware, text: padMassTextFor(INITIAL_UNITS) });
    expect(step?.kind).toBe('drop');
    expect(out.padMassNote).toStrictEqual(step!.note);
    expect('padMassKg' in out.state.mountMotors[booster]!).toBe(false);
    expect('padMassWeighedWith' in out.state.mountMotors[booster]!).toBe(false);
    expect(Object.values(out.state.unmatchedRefs ?? {}).some((r) => 'padMassKg' in r)).toBe(false);
    // The settled state, flown on its own, is the same flight: App's state after its effect.
    const settled = await simulateDesign(out.state, { aero: CLASSIC });
    expect(comparable(out.run)).toStrictEqual(comparable(settled.run));
    expect(out.result.summary).toStrictEqual(settled.result.summary);
  }, 60000);

  it('re-keys it to the set now loaded when it checks out: the value is kept and flown', async () => {
    const s = await starter();
    const mount = Object.keys(s.mountMotors)[0]!;
    const kg = padFor20g(s, mount);
    const legacy = { ...s, mountMotors: { [mount]: { ...s.mountMotors[mount]!, padMassKg: kg, padMassWeighedWith: LEGACY_PAD_MASS_KEY } } };
    const out = await simulateDesign(legacy, { aero: CLASSIC });
    const key = deriveLaunchInputs(legacy, CLASSIC).currentSetKey;
    expect(out.state.mountMotors[mount]).toMatchObject({ padMassKg: kg, padMassWeighedWith: key });
    expect(out.build.hardware.state).toBe('ok');
    expect(out.padMassNote).toMatchObject({ severity: 'info' });
    expect(out.padMassNote!.text).toContain('now belongs to the motor it was weighed with');
    const rekeyed = { ...legacy, mountMotors: { [mount]: { ...legacy.mountMotors[mount]!, padMassWeighedWith: key } } };
    const direct = await simulateDesign(rekeyed, { aero: CLASSIC });
    expect(comparable(out.run)).toStrictEqual(comparable(direct.run));
    // Nothing to settle, nothing to say.
    expect(direct.padMassNote).toBeNull();
  }, 60000);
});

describe('simulateDesign says why it did not fly, in the app’s words', () => {
  it("'no-motor' with no motor on any mount — App's Launch button is disabled", async () => {
    const tree = defaultTree();
    await expect(simulateDesign(state(tree, {}))).rejects.toMatchObject({ kind: 'no-motor' });
  }, 30000);

  it("'build' with the build's own error, verbatim, when the kernel will not build the design", async () => {
    const s = await starter();
    // A part the kernel does not know (buildDesign.test.ts's own refusal).
    const body = s.tree.components[0]!.children!.find((n) => n.type === 'bodytube')!;
    const broken = { ...s, tree: addChild(s.tree, body.id!, { id: 'w', type: 'widget', name: 'Widget' } as unknown as ComponentNode) };
    const d = deriveLaunchInputs(broken, APP_DEFAULT_AERO);
    const expected = buildDesign(designBuildInputOf({
      tree: broken.tree, assigned: d.assigned, effectiveKbf: true, effectiveSupersonic: false, measuredDryMassKg: null,
      primaryMountId: d.primaryMountId, currentSetKey: d.currentSetKey,
    }), KERNEL_HANDLES);
    expect('error' in expected).toBe(true);
    const err = await simulateDesign(broken).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SimulateDesignError);
    expect(err).toMatchObject({ kind: 'build', message: (expected as { error: string }).error });
  }, 30000);

  it("'flight' with the flight's own message when the flight refuses", async () => {
    // An Auto-delay motor the kernel refused: flyLaunch refuses by the mount's name.
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const m = await c6();
    const refused = { ...m, meta: { ...m.meta, autoDelay: true },
      spec: { ...m.spec, masses: m.spec.masses.map((x, i, all) => (i === all.length - 1 ? -0.001 : x)) } };
    const pod = addChild(tree, tree.components[0]!.children!.find((n) => n.type === 'bodytube')!.id!, {
      type: 'podset', instanceCount: 2, children: [{ type: 'bodytube', length: 0.1, outerRadius: 0.01, thickness: 0.0005,
        children: [{ type: 'innertube', id: 'pod-mmt', name: 'Pod MMT', motorMount: true, length: 0.07, outerRadius: 0.0095, thickness: 0.0003 } as ComponentNode],
      } as ComponentNode],
    } as ComponentNode);
    const err = await simulateDesign(state(pod, { [mount]: m, 'pod-mmt': refused })).catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: 'flight' });
    expect((err as Error).message).toMatch(/^Auto delay did not settle for Pod MMT/);
  }, 30000);
});

/**
 * A CANCEL IS THE CALLER'S ABORT, WHEREVER IT LANDS (verify-step1 finding 7).
 * Refused while queued, `withKernel` rejects with the abort; cancelled after
 * the build, the flight's own check threw it and the catch wrapped it as a
 * `'flight'` failure — two shapes for one event, and a caller reading
 * `kind: 'flight'` as "the simulation failed" misreports a cancel.
 */
describe('a cancel', () => {
  it('after the build is reported as the abort, exactly as a cancel before the queue is — never as a failed flight', async () => {
    const s = await starter();
    const mid = new AbortController();
    // Cancelled between the build and the flight: the factory aborts as it hands the handle over.
    const handles = { reset: KERNEL_HANDLES.reset, build: (t: RocketTree) => { const h = KERNEL_HANDLES.build(t); mid.abort('stop'); return h; } };
    const during = await simulateDesign(s, { handles, signal: mid.signal }).catch((e: unknown) => e);
    const early = new AbortController();
    early.abort('stop');
    const before = await simulateDesign(s, { signal: early.signal }).catch((e: unknown) => e);
    expect(before).toMatchObject({ name: 'AbortError', message: 'stop' });
    expect(during).not.toBeInstanceOf(SimulateDesignError);
    expect(during).toMatchObject({ name: 'AbortError', message: 'stop' });
    expect((during as object).constructor).toBe((before as object).constructor);
  }, 30000);
});

/**
 * ONE AT A TIME. A build resets the kernel and a flight awaits, so two runs
 * started together would interleave one's reset into the other's flight
 * ("stale engine handle"). An Auto-delay design yields between its probes
 * (setTimeout), so a second run started in the same tick lands inside it
 * every time without the lock.
 */
describe('the kernel lock', () => {
  it('two Launches started together each fly exactly as they fly alone', async () => {
    const a = await f67Auto();
    const b = await starter();
    const [ra, rb] = await Promise.all([simulateDesign(a, { aero: AUTO }), simulateDesign(b)]);
    const soloA = await simulateDesign(a, { aero: AUTO });
    const soloB = await simulateDesign(b);
    expect(ra.flight.delayResolution.probes).toBeGreaterThan(0); // it did yield
    expect(comparable(ra.run)).toStrictEqual(comparable(soloA.run));
    expect(comparable(rb.run)).toStrictEqual(comparable(soloB.run));
  }, 60000);

  it('runs one job at a time, in order', async () => {
    const log: string[] = [];
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    const first = withKernel(async () => { log.push('a-start'); await gate; log.push('a-end'); return 'a'; });
    const second = withKernel(() => { log.push('b'); return 'b'; });
    await new Promise((r) => setTimeout(r, 10));
    expect(log).toEqual(['a-start']);
    open();
    await expect(Promise.all([first, second])).resolves.toEqual(['a', 'b']);
    expect(log).toEqual(['a-start', 'a-end', 'b']);
  });

  it('a job that rejects does not block the next one', async () => {
    const failed = withKernel(() => { throw new Error('build refused'); });
    const next = withKernel(() => 'next');
    await expect(failed).rejects.toThrow('build refused');
    await expect(next).resolves.toBe('next');
  });

  it('an aborted caller is refused at once — before the queue, and while it waits — and its job never runs', async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    const holding = withKernel(async () => { await gate; return 'held'; });
    const ran: string[] = [];
    const already = new AbortController();
    already.abort(new Error('already aborted'));
    await expect(withKernel(() => { ran.push('already'); }, already.signal)).rejects.toThrow('already aborted');
    const later = new AbortController();
    const queued = withKernel(() => { ran.push('queued'); }, later.signal);
    later.abort(new Error('aborted while queued'));
    await expect(queued).rejects.toThrow('aborted while queued');
    open();
    await expect(holding).resolves.toBe('held');
    await withKernel(() => {});
    expect(ran).toEqual([]);
  });
});

/**
 * A HANDLE THAT HAS SERVED THE DESIGN PAGE FLIES THE SAME FLIGHT. App flies the
 * handle its drag panel, component table and statics have already read;
 * simulateDesign flies a fresh one. If these ever differ, App's numbers depend
 * on which panels the user opened — an App defect to fix in the kernel or the
 * bridge, never one to copy into the headless path.
 */
describe('a used handle and a fresh one', () => {
  it('fly the same flight', async () => {
    const s = await starter();
    const fly = async (use: boolean) => {
      const d = deriveLaunchInputs(s, CLASSIC);
      const built = buildDesign(designBuildInputOf({
        tree: s.tree, assigned: d.assigned, effectiveKbf: true, effectiveSupersonic: false, measuredDryMassKg: null,
        primaryMountId: d.primaryMountId, currentSetKey: d.currentSetKey,
      }), KERNEL_HANDLES);
      if ('error' in built) throw new Error(built.error);
      if (use) {
        built.rocket.dragSweep({ machMax: 1.5 });
        for (const n of d.mounts) built.rocket.componentInfo(n.id!);
        built.rocket.staticInfo();
      }
      return flyBuiltDesign({
        built, tree: s.tree, derived: { ...d, primaryMountId: d.primaryMountId! }, launch: s.launch, aero: CLASSIC,
        activeConfigId: null, savedConfigs: [], onSupersonicUpgrade: () => {},
        provenance: provenanceKeyOf({ physicsKey: d.physicsKey, tree: s.tree, assigned: d.assigned,
          hardwareDeltaKg: hardwareDeltaKgOf(built), launch: s.launch, aero: CLASSIC }),
      });
    };
    const fresh = await fly(false);
    const used = await fly(true);
    expect(comparable(used.run)).toStrictEqual(comparable(fresh.run));
    expect(used.flight.result.summary).toStrictEqual(fresh.flight.result.summary);
  }, 60000);
});


it('flies and stamps Hybrid through the transonic band without an Auto upgrade', async () => {
  const s = await f67Auto();
  const out = await simulateDesign(s, { aero: { ...CLASSIC, aeroMode: 'hybrid' } });
  expect(out.result.summary.maxMachNumber).toBeGreaterThan(0.9);
  expect(out.run.aeroModel).toBe('hybrid');
  expect(out.run.rogersKbf).toBe(true);
  expect(out.autoSupersonic).toBe(false);
  expect(out.flight.usedSupersonic).toBe(false);
  expect(out.provenance.aeroMode).toBe('hybrid');
}, 30000);

it.each([undefined, 0.006])('row 203: a Launch takes the published throat by itself (typed exit %s)', async typedExit => {
  expect(await loadNozzleDb()).toBe('ready');
  const motor = (await loadCatalogueMotor('AeroTech', 'D13', 10))!;
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!;
  if (typedExit) tree.components[0]!.nozzleExitDiameter = typedExit;
  const state = { tree, mountMotors: { [mount.id!]: motor }, launch: { ...DEFAULT_CONDITIONS, launchAltitudeM: 1500 }, measured: { massKg: null },
    savedConfigs: [], activeConfigId: null } as unknown as DesignState;
  const options = { aero: { ...effectiveAero(DEFAULT_PREFS, 'kbf'), autoSupersonic: false }, yieldToUi: () => Promise.resolve() };
  const flown = await simulateDesign(state, options);
  const stepped = await simulateDesign(state, { ...options, publishedThroat: () => null });
  expect(flown.result.summary.pressureThrustTailoff).toMatchObject({ missingThroatStages: 0 });
  expect(flown.result.summary.pressureThrustTailoff!.faded).toBeGreaterThan(0);
  expect(stepped.result.summary.pressureThrustTailoff!.faded).toBe(0);
  expect(flown.run.maxAltitude).toBeLessThan(stepped.run.maxAltitude);
}, 30_000);
