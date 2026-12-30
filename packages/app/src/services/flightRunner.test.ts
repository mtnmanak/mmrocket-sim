// @vitest-environment happy-dom
import { probeFlight, testMotor, testResolution } from './autoDelay.testSupport.js';
import { addRun, loadRuns } from './simStore.js';
import { aeroModelFor } from './flightPipeline.js';
import { motorDataKeyOf, type SimRun, buildSimRun } from './simReport.js';
import { beforeAll, describe, expect, it } from 'vitest';
import type { FlightResult, IgnitionEvent, MotorSpec, OrkRocket, RocketTree } from '@online-openrocket/engine';
import type { MountMotor } from '../model/design.js';
import { DEFAULT_CONDITIONS, kernelSimOptions } from '../components/LaunchPanel.js';
import { defaultTree, engineTree, flownRecoveryDevices, motorMounts } from '../tree/treeModel.js';
import {
  applyAssignedMotors, flyLaunch, reflyRun, writeMountMotor, type FlightHandle, type LaunchInput,
} from './flightRunner.js';
import { labelMotor } from './motorLabels.testSupport.js';
import { autoDelayCardText } from '../components/MountDelayReport.js';
import { findDbMotor } from './motorDb.js';
import { mountMotorFromDb } from './motorMatch.js';
import { fetchMotorSpec } from './thrustcurve.js';
import { samplesToMotorSpec } from './thrustcurve.js';
import { MOTOR_DB, MOTOR_DB_DATE, applyOverlay } from './motorDb.js';
import { screenEntry } from './catalogueOverlay.js';
import { buildDesign } from './buildDesign.js';

/**
 * The flight runner, flown — the behavioural replacement for the source-text
 * guards that used to live in flownIgnitionSites.test.ts (audit 2026-09-22).
 * Those counted `setFlownMotorOn(built.rocket, ` in App.tsx and stayed green
 * while "Show charts" re-flew a stored run at a delay a later Launch had left
 * on the shared handle; a count of call sites cannot see what a call writes.
 */

// ---------------------------------------------------------------------------
// The protocol, against a handle that records what it was told.
// ---------------------------------------------------------------------------

type Call =
  | ['motor', string, number]
  | ['ignition', string, IgnitionEvent, number]
  | ['supersonic', boolean]
  | ['kbf', boolean]
  | ['simulate'];

/** A stand-in handle: logs every write; `simulate` answers from `summary`. */
function recordingHandle(summary: Partial<FlightResult['summary']> = {}, opts: { throwOnSimulate?: boolean } = {}) {
  const calls: Call[] = [];
  const handle: FlightHandle = {
    setMotorById: (id: string, spec: MotorSpec) => { calls.push(['motor', id, spec.ejectionDelay]); },
    setMotorIgnitionById: (id: string, event: IgnitionEvent, delay = 0) => { calls.push(['ignition', id, event, delay]); },
    setHybridAero: () => {},
    setSupersonicAero: (on: boolean) => { calls.push(['supersonic', on]); },
    setRogersModifiedBarrowman: (on: boolean) => { calls.push(['kbf', on]); },
    simulate: (options) => {
      calls.push(['simulate']);
      if (opts.throwOnSimulate) throw new Error('kernel threw');
      return {
        ...(options?.delayProbe ? { delayProbe: probeFlight(['sustainer', 'booster'], 2 + (summary.optimumDelay ?? 6.85)).delayProbe } : {}),
        summary: { maxMachNumber: 0.3, optimumDelay: 6.85, maxAltitude: 100, ...summary },
        events: [], series: {},
      } as unknown as FlightResult;
    },
  };
  return { handle, calls };
}

const SPEC: MotorSpec = {
  designation: 'H128', diameter: 0.029, length: 0.194,
  times: [0, 0.1, 1.5], thrusts: [0, 150, 0], masses: [0.2, 0.19, 0.1],
  cgX: 0.097, ejectionDelay: 10,
};
const mm = (over: Partial<MountMotor> = {}): MountMotor => ({
  label: 'H128-10', spec: SPEC, meta: { label: 'H128-10' },
  ignition: { event: 'automatic', delay: 0 }, ...over,
});

it.each(['cache', 'overlay'].flatMap(source => [1e150, 1.7e308].map(totalWeightG => ({ source, totalWeightG }))))(
  'HF2 r5 refuses absurd motor masses before the kernel write: $source $totalWeightG', async ({ source, totalWeightG }) => {
  const real = MOTOR_DB.find(m => m.totalWeightG! > m.propWeightG! && m.propWeightG! > 0)!;
  const samples = [{ time: 0, thrust: 0 }, { time: 0.1, thrust: 10 }, { time: 1, thrust: 0 }];
  const propWeightG = totalWeightG === 1e150 ? 5e149 : 1;
  let spec: MotorSpec;
  if (source === 'cache') {
    const motor = { ...real, motorId: 'hf2-r5-cache', designation: 'Bad\n”' };
    const key = `tc:samples:v8:${motor.motorId}`;
    localStorage.setItem(key, JSON.stringify({ samples, masses: { totalWeightG, propWeightG }, curveEvidence: 2 }));
    let fallback: MotorSpec;
    try { fallback = await fetchMotorSpec(motor, 5); } finally { localStorage.removeItem(key); }
    // Invalid file-header masses are now discarded before curve conversion.
    expect(fallback.masses[0]).toBeCloseTo(real.totalWeightG! / 1000, 12);
    spec = { ...fallback, masses: fallback.masses.map(() => totalWeightG / 1000) };
  } else {
    const row = { ...real, totalWeightG, propWeightG, designation: 'Bad\n”' };
    expect(screenEntry(row)).not.toBeNull();
    const motors = applyOverlay([], { baseGenerated: MOTOR_DB_DATE, fetchedAt: new Date().toISOString(),
      liveCount: 1, added: [row], changed: [], removed: [], rejected: [] });
    // applyOverlay consumes already-screened manifests; bypassing that caller
    // still cannot bypass the curve converter's independent weight bound.
    expect(motors).toHaveLength(1);
    expect(() => samplesToMotorSpec(motors[0]!, samples, 5)).toThrow(/weights.*simulator limit/);
    // Exercise the independent kernel-write backstop with a tampered spec.
    spec = { ...SPEC, designation: row.designation, masses: SPEC.masses.map(() => totalWeightG / 1000) };
  }
  expect(spec.masses[0]).toBeGreaterThan(1e15);
  const { handle, calls } = recordingHandle();
  const tree = defaultTree();
  const id = motorMounts(tree)[0]!.id!;
  const result = buildDesign({ tree, assigned: [[id, mm({ spec })]], kbf: false, supersonic: false,
    measuredDryMassKg: null, primaryMountId: id, currentSetKey: '' }, {
    reset: () => {}, build: () => ({
      ...handle,
      staticInfo: () => ({ massEmpty: 0.03, mass: 0.03, cgEmpty: 0.2, cg: 0.2, warningTexts: [] }) as never,
    }),
  });
  expect('error' in result).toBe(false);
  if ('error' in result) return;
  expect(result.motorFailures).toHaveLength(1);
  expect(result.motorFailures[0]!.text).toContain('Bad[U+201D]');
  expect(result.motorFailures[0]!.text).toContain('left off');
  expect(calls.filter(c => c[0] === 'motor')).toHaveLength(0);
  expect(() => writeMountMotor(handle, id, spec, mm().ignition)).toThrow(/beyond the numbers/);
});

it('HF2 r5 flies a real catalogue motor unchanged through the backstop', async () => {
  const { OrkRocket: Ork } = await import('@online-openrocket/engine');
  const db = MOTOR_DB.find(m => m.diameter === 18 && m.impulseClass === 'C' && m.totalWeightG! > 0)!;
  const spec = await fetchMotorSpec(db, 5, undefined, { bundleOnly: true });
  const saved = structuredClone(spec);
  const tree = defaultTree();
  const id = motorMounts(tree)[0]!.id!;
  const direct = Ork.buildTree(engineTree(tree));
  const guarded = Ork.buildTree(engineTree(tree));
  direct.setMotorById(id, spec);
  writeMountMotor(guarded, id, spec, { event: 'automatic', delay: 0 });
  const options = kernelSimOptions(DEFAULT_CONDITIONS);
  const before = direct.simulate(options).summary.maxAltitude;
  const after = guarded.simulate(options).summary.maxAltitude;
  expect(Number.isFinite(after)).toBe(true);
  // Same runtime and kernel, with tolerance for accumulated integration roundoff.
  expect(after).toBeCloseTo(before, 8);
  expect(spec).toEqual(saved);
});

/**
 * A staged design the way `assignMotor` leaves it: the sustainer (the PRIMARY)
 * electronics-timed at booster burnout + 1 s, the booster on AUTOMATIC.
 */
const staged = (autoDelay: boolean): LaunchInput => ({
  assigned: [
    ['sustainer', mm({ ignition: { event: 'burnout', delay: 1 }, meta: { label: 'H128-10', autoDelay } })],
    ['booster', mm()],
  ],
  hardware: undefined,
  primaryMountId: 'sustainer',
  simOptions: {},
  aeroMode: 'classic',
  supersonic: false,
  isOnLaunchStage: (id) => id === 'booster',
  onSupersonicUpgrade: () => {},
});

it('S7a-b1 leaves a Never motor installed without asking for its Auto delay', async () => {
  const recorded = recordingHandle();
  const launch = staged(false);
  const result = await flyLaunch(recorded.handle, {
    ...launch, primaryMountId: 'booster', isOnLaunchStage: () => true,
    assigned: [
      ['sustainer', mm({ ignition: { event: 'never', delay: 0 }, meta: { label: 'H128-10', autoDelay: true } })],
      ['booster', mm()],
    ],
  });
  expect(result.delayResolution.probes).toBe(0);
  expect(result.delayResolution.mounts.find(m => m.mountId === 'sustainer')).toMatchObject({ flownDelay: 10, status: 'fixed' });
  expect(recorded.calls).toContainEqual(['ignition', 'sustainer', 'never', 0]);
});

it('flies and cancels with a floor-browser signal lacking throwIfAborted', async () => {
  const { handle, calls } = recordingHandle();
  const legacy = { aborted: false, reason: new Error('Stopped before flight') };
  await expect(flyLaunch(handle, { ...staged(false), signal: legacy as AbortSignal })).resolves.toBeDefined();
  expect(calls.filter(call => call[0] === 'simulate')).toHaveLength(1);
  calls.length = 0;
  legacy.aborted = true;
  await expect(flyLaunch(handle, { ...staged(false), signal: legacy as AbortSignal })).rejects.toBe(legacy.reason);
  expect(calls.filter(call => call[0] === 'simulate')).toHaveLength(0);
});

it('J1 names the build refusal when the assigned fixed primary was left off', async () => {
  const { handle } = recordingHandle();
  await expect(flyLaunch(handle, { ...staged(false), refusedMountIds: ['sustainer'] }))
    .rejects.toThrow('The motor on the primary mount was refused at build time');
});

it('S7a-b4 keeps the Auto Mach probe inside the reported time limit', async () => {
  const { handle } = recordingHandle();
  const simulate = handle.simulate;
  const limits: (number | undefined)[] = [];
  handle.simulate = options => {
    limits.push(options?.maxTime);
    const flight = simulate(options);
    flight.summary.maxMachNumber = (options?.maxTime ?? Infinity) > 1 ? 1.1 : 0.3;
    return flight;
  };
  const result = await flyLaunch(handle, { ...staged(false), aeroMode: 'auto', simOptions: { maxTime: 1 } });
  expect(limits[0]).toBe(1);
  expect(result.usedSupersonic).toBe(false);
});

it.each([{ probeMach: 2.5, flightsBeforeUpgrade: 1 }, { probeMach: 0.8, flightsBeforeUpgrade: 2 }])(
  '193(b) stamps an Auto flight with probe Mach $probeMach and flight Mach 2.2 as auto-supersonic',
  async ({ probeMach, flightsBeforeUpgrade }) => {
    const { handle, calls } = recordingHandle();
    const simulate = handle.simulate;
    handle.simulate = options => {
      const result = simulate(options);
      result.summary.maxMachNumber = options?.delayProbe === false ? 2.2 : probeMach;
      return result;
    };
    const out = await flyLaunch(handle, { ...staged(false), aeroMode: 'auto' });
    const upgrade = calls.findIndex(([type, enabled]) => type === 'supersonic' && enabled === true);
    expect(upgrade).toBeGreaterThanOrEqual(0);
    expect(calls.slice(0, upgrade).filter(([type]) => type === 'simulate')).toHaveLength(flightsBeforeUpgrade);
    expect(aeroModelFor('auto', out.usedSupersonic)).toBe('auto-supersonic');
    expect(out.result.summary.maxMachNumber).toBe(2.2);
  },
);

it.each(['constructor', 'toString', '__proto__'])('names a refused Auto mount %s without an inherited label', async id => {
  const { handle } = recordingHandle();
  await expect(flyLaunch(handle, { ...staged(false), assigned: [[id, testMotor()]],
    primaryMountId: id, refusedMountIds: [id], mountNames: {},
  })).rejects.toThrow(`Auto delay did not settle for ${id}:`);
});

it('escapes a refused Auto mount name before showing the flight error', async () => {
  const { handle } = recordingHandle();
  await expect(flyLaunch(handle, { ...staged(false), assigned: [['a', testMotor()]],
    primaryMountId: 'a', refusedMountIds: ['a'], mountNames: { a: 'Bad\n\u200b”' },
  })).rejects.toThrow('Auto delay did not settle for Bad[U+200B][U+201D]:');
});

describe('Hybrid handle protocol', () => {
  it('keeps Kbf on, disables inherited Supersonic, and never runs the Auto upgrade', async () => {
    const { handle, calls } = recordingHandle({ maxMachNumber: 2 });
    const hybrids: boolean[] = [];
    handle.setHybridAero = (on) => { hybrids.push(on); };
    let upgrades = 0;
    const out = await flyLaunch(handle, { ...staged(false), aeroMode: 'hybrid', supersonic: true,
      onSupersonicUpgrade: () => { upgrades++; } });
    expect(hybrids).toEqual([true]);
    expect(calls).toContainEqual(['kbf', true]);
    expect(calls).toContainEqual(['supersonic', false]);
    expect(calls.filter((c) => c[0] === 'simulate')).toHaveLength(1);
    expect(out.usedSupersonic).toBe(false);
    expect(upgrades).toBe(0);
  });

  it.each([false, true])('restores Hybrid after replay, including kernel failure=%s', (fail) => {
    const { handle } = recordingHandle({}, { throwOnSimulate: fail });
    const hybrids: boolean[] = [];
    handle.setHybridAero = (on) => { hybrids.push(on); };
    const replay = () => reflyRun(handle, { ...staged(false), delayS: 10,
      fly: { hybrid: false, supersonic: true, kbf: true },
      restore: { hybrid: true, supersonic: false, kbf: true } });
    if (fail) expect(replay).toThrow('kernel threw');
    else replay();
    expect(hybrids).toEqual([false, true]);
  });
});

describe('reported flight series selection', () => {
  it.each([undefined, 'full', 'summary'] as const)('requests %s while leaving probes on their default', async (reportSeries) => {
    const { handle } = recordingHandle();
    const simulate = handle.simulate;
    const options: Parameters<FlightHandle['simulate']>[0][] = [];
    handle.simulate = (o) => { options.push(o); return simulate(o); };
    await flyLaunch(handle, { ...staged(true), aeroMode: 'auto',
      ...(reportSeries ? { reportSeries } : {}) });
    const reported = options.filter(o => o?.delayProbe === false);
    const probes = options.filter(o => o?.delayProbe !== false);
    expect(reported).toHaveLength(1);
    expect(reported[0]?.series).toBe(reportSeries ?? 'full');
    expect(probes.length).toBeGreaterThan(1); // Mach and delay probes both ran.
    expect(probes.every(o => o?.series === undefined)).toBe(true);
  });
});

describe('Auto atmosphere upgrade (OR #2731)', () => {
  it.each(['probe', 'final'] as const)('switches pad air when the %s flight upgrades', async (when) => {
    const { handle } = recordingHandle();
    const originalSimulate = handle.simulate;
    const temperatures: number[] = [];
    handle.simulate = (options) => {
      temperatures.push(options!.temperature!);
      const result = originalSimulate(options);
      // Row 129: full flights now carry maxTime too; delayProbe=false names the report flight.
      result.summary.maxMachNumber = when === 'probe' || options?.delayProbe === false ? 1.1 : 0.3;
      return result;
    };
    const launch = { ...DEFAULT_CONDITIONS, launchAltitudeM: 10000, pressureHPa: 800 };
    const classic = kernelSimOptions(launch, { aeroMode: 'classic' });
    const supersonic = kernelSimOptions(launch, { aeroMode: 'supersonic' });
    expect(classic.temperature).not.toBe(supersonic.temperature);
    const result = await flyLaunch(handle, { ...staged(false), aeroMode: 'auto',
      simOptions: classic, supersonicSimOptions: supersonic });
    expect(result.usedSupersonic).toBe(true);
    expect(temperatures[0]).toBe(classic.temperature);
    expect(temperatures.at(-1)).toBe(supersonic.temperature);
    expect(temperatures).toEqual(when === 'probe'
      ? [classic.temperature, supersonic.temperature]
      : [classic.temperature, classic.temperature, supersonic.temperature]);
  });
});

describe('complete per-mount Launch protocol', () => {
  it('S3a-3 flies with a Never mount installed at its provisional delay and can replay it', async () => {
    const { handle, calls } = recordingHandle();
    const base = staged(false);
    const input: LaunchInput = { ...base, assigned: base.assigned.map(([id, motor]) => id === 'booster'
      ? [id, { ...motor, meta: { ...motor.meta, autoDelay: true }, ignition: { event: 'never', delay: 0 } }]
      : [id, motor]) };
    const flight = await flyLaunch(handle, input);
    expect(flight.delayResolution.probes).toBe(0);
    expect(flight.delayResolution.mounts.find(m => m.mountId === 'booster')).toMatchObject({
      mode: 'manual', flownDelay: SPEC.ejectionDelay, rawOptimum: null,
    });
    expect(calls).toContainEqual(['ignition', 'booster', 'never', 0]);
    expect(() => reflyRun(handle, { ...input, delayResolution: flight.delayResolution, delayS: flight.flownDelayS,
      fly: { supersonic: false, kbf: false }, restore: { supersonic: false, kbf: false } })).not.toThrow();
  });

  it.each(['burnout', 'ejectioncharge'] as const)('S3a-3 uses source-less %s at the provisional delay and can replay it', async event => {
    const { handle, calls } = recordingHandle();
    const base = staged(false);
    const tree: RocketTree = { components: [{ type: 'stage', id: 'single', children: [
      { type: 'innertube', id: 'sustainer', motorMount: true },
      { type: 'innertube', id: 'booster', motorMount: true },
    ] }] };
    const input = { ...base, tree, assigned: base.assigned.map(([id, motor]) => id === 'booster'
      ? [id, { ...motor, meta: { ...motor.meta, autoDelay: true }, ignition: { event, delay: 0 } }] as const
      : [id, motor] as const) };
    const flight = await flyLaunch(handle, input);
    expect(flight.delayResolution.probes).toBe(0);
    expect(flight.delayResolution.mounts.find(m => m.mountId === 'booster')).toMatchObject({
      mode: 'manual', flownDelay: SPEC.ejectionDelay, rawOptimum: null,
    });
    expect(calls).toContainEqual(['ignition', 'booster', event, 0]);
    expect(() => reflyRun(handle, { ...input, delayResolution: flight.delayResolution, delayS: flight.flownDelayS,
      fly: { supersonic: false, kbf: false }, restore: { supersonic: false, kbf: false } })).not.toThrow();
    const withSource = await flyLaunch(handle, { ...input,
      assigned: input.assigned.map(([id, motor]) => [id, id === 'sustainer'
        ? { ...motor, ignition: { event: 'launch', delay: 0 } } : motor]),
      isOnLaunchStage: id => id === 'sustainer', tree: { components: [
      { ...tree.components[0]!, children: [{ type: 'innertube', id: 'booster', motorMount: true }] },
      { type: 'stage', id: 'lower', children: [{ type: 'innertube', id: 'sustainer', motorMount: true }] },
    ] } });
    expect(withSource.delayResolution.probes).toBeGreaterThan(0);
    expect(withSource.delayResolution.mounts.find(m => m.mountId === 'booster')?.mode).toBe('auto');
  });
  function setup() {
    const specs = new Map<string, MotorSpec>();
    const snapshots: { probe: boolean; delays: number[]; supersonic: boolean }[] = [];
    let supersonic = false;
    const handle: FlightHandle = {
      setMotorById: (id, spec) => { specs.set(id, spec); }, setMotorIgnitionById: () => {},
      setHybridAero: () => {},
      setSupersonicAero: (on) => { supersonic = on; }, setRogersModifiedBarrowman: () => {},
      simulate: (o) => {
        snapshots.push({ probe: !!o?.delayProbe, delays: [...specs.values()].map((s) => s.ejectionDelay), supersonic });
        const p = probeFlight(undefined, supersonic ? 14 : 12);
        if (!o?.delayProbe) delete p.delayProbe;
        return p;
      },
    };
    const input: LaunchInput = { ...staged(false), assigned: [['a', testMotor()], ['b', testMotor()], ['manual', testMotor(false, 4)], ['plugged', testMotor(false, Infinity)]],
      primaryMountId: 'a', yieldToUi: async () => {}, mountNames: { a: 'Core', b: 'Booster MMT' } };
    return { handle, input, snapshots, specs };
  }

  it('flies the complete settled vector, persists/reloads/replays it and restores all mounts', async () => {
    const { handle, input, snapshots, specs } = setup();
    const f = await flyLaunch(handle, input);
    expect(snapshots).toEqual([
      { probe: true, delays: [0, 0, 4, Infinity], supersonic: false },
      { probe: true, delays: [10, 7, 4, Infinity], supersonic: false },
      { probe: false, delays: [10, 7, 4, Infinity], supersonic: false },
    ]);
    expect([...specs.values()].map((s) => s.ejectionDelay)).toEqual([0, 0, 4, Infinity]);
    localStorage.clear();
    addRun({ id: 'vector', delayS: f.flownDelayS, delayResolution: f.delayResolution } as SimRun);
    const saved = loadRuns()[0]!;
    reflyRun(handle, { ...input, delayS: saved.delayS, delayResolution: saved.delayResolution,
      fly: { kbf: false, supersonic: false }, restore: { kbf: false, supersonic: false } });
    expect(snapshots.at(-1)!.delays).toEqual([10, 7, 4, Infinity]);
    expect(snapshots.filter((s) => s.probe)).toHaveLength(2); // replay never optimizes
  });

  it('recomputes targets when the final normal flight upgrades Auto aero', async () => {
    const { handle, input, snapshots } = setup();
    const simulate = handle.simulate;
    handle.simulate = (o) => {
      const p = simulate(o);
      if (o?.delayProbe === false) p.summary.maxMachNumber = 1.1;
      return p;
    };
    const f = await flyLaunch(handle, { ...input, aeroMode: 'auto' });
    expect(f.usedSupersonic).toBe(true);
    expect(f.delayResolution.probes).toBe(4);
    expect(f.delayResolution.mounts.slice(0, 2).map((m) => m.flownDelay)).toEqual([12, 9]);
    expect(snapshots.at(-1)).toMatchObject({ probe: false, supersonic: true, delays: [12, 9, 4, Infinity] });
  });

  it('refuses unavailable telemetry without a normal flight and restores the setup', async () => {
    const { handle, input, specs } = setup();
    handle.simulate = () => { const p = probeFlight(); delete p.delayProbe; return p; };
    await expect(flyLaunch(handle, input)).rejects.toThrow('Core');
    expect([...specs.values()].map((s) => s.ejectionDelay)).toEqual([0, 0, 4, Infinity]);
  });

  it('refuses corrupt saved vectors before simulating', async () => {
    const { handle, input, snapshots } = setup();
    const f = await flyLaunch(handle, input); const count = snapshots.length;
    expect(() => reflyRun(handle, { ...input, delayS: f.flownDelayS,
      delayResolution: { ...f.delayResolution, mounts: f.delayResolution.mounts.slice(1) },
      fly: { kbf: false, supersonic: false }, restore: { kbf: false, supersonic: false },
    })).toThrow('incomplete');
    expect(snapshots).toHaveLength(count);
  });

  it('keeps weighed hardware through probes, final writes and restoration', async () => {
    const { handle, input, specs } = setup();
    input.hardware = { state: 'ok', appliedTo: 'a', motorCount: 1, perMotorShiftKg: 0.05,
      deltaKg: 0.05, motorMassKg: 0.4, mountCount: 2, installedMotorCount: 2, dryMassKg: 0.2, drySource: 'computed', large: false };
    const simulate = handle.simulate;
    handle.simulate = (o) => {
      expect(specs.get('a')!.masses[0]).toBeCloseTo(testMotor().spec.masses[0]! + 0.05, 12);
      expect(specs.get('b')!.masses).toEqual(testMotor().spec.masses);
      return simulate(o);
    };
    await flyLaunch(handle, input);
    expect(specs.get('a')!.masses[0]).toBeCloseTo(0.25, 12);
  });

  it('omits a refused fixed mount and refuses an uninstalled Auto mount by name', async () => {
    const { handle, input } = setup();
    const f = await flyLaunch(handle, { ...input, refusedMountIds: ['manual'] });
    expect(f.delayResolution.mounts.some((m) => m.mountId === 'manual')).toBe(false);
    await expect(flyLaunch(handle, { ...input, refusedMountIds: ['b'] })).rejects.toThrow(/Booster MMT.*refused at build/);
  });

  /**
   * A REFUSED MOUNT IS LEFT OUT OF THE REPLAY THE WAY IT WAS LEFT OUT OF THE
   * LAUNCH (audit 2026-09-30). Launch stores the delay vector for the mounts it
   * flew, and a replay checked it against EVERY assigned mount, so the lengths
   * never matched: "Show charts" hid itself for every run of the design, and the
   * flight-data download refused with "Saved mount delays are incomplete" —
   * which no Launch could clear. Both refusals the build reports: a curve the
   * kernel refused (App passes those ids), and an ignition event the kernel does
   * not know, which writeMountMotor refuses whether or not anyone passes it.
   */
  it.each([
    ['a mount the build refused', (input: LaunchInput): LaunchInput => ({ ...input, refusedMountIds: ['manual'] })],
    ['a mount whose ignition the kernel does not know', (input: LaunchInput): LaunchInput => ({
      ...input,
      assigned: input.assigned.map(([id, m]) => [id, id === 'manual'
        ? { ...m, ignition: { event: 'bogus' as IgnitionEvent, delay: 0 } } : m] as const),
    })],
  ])('re-flies a run launched without %s on the mounts that flew', async (_what, refuse) => {
    const { handle, input, snapshots } = setup();
    const launched = refuse(input);
    const f = await flyLaunch(handle, launched);
    const flown = snapshots.at(-1)!;
    expect(flown).toMatchObject({ probe: false, delays: [10, 7, Infinity] });
    reflyRun(handle, { ...launched, delayS: f.flownDelayS, delayResolution: f.delayResolution,
      fly: { kbf: false, supersonic: false }, restore: { kbf: false, supersonic: false } });
    expect(snapshots.at(-1)).toEqual(flown);
  });
});

describe('flight runner — every motor write keeps its ignition', () => {
  /**
   * The bridge's `setMotorById` installs a FRESH MotorConfiguration, so a write
   * that does not re-apply the ignition silently returns the mount to
   * AUTOMATIC. On a staged design that lights the sustainer off the booster's
   * ejection charge instead of burnout + 1 s — and the auto-delay re-fly is the
   * flight `buildSimRun` stores (2026-09-08 audit).
   */
  const everyWriteKeepsIgnition = (calls: Call[]) => {
    calls.forEach((c, i) => {
      if (c[0] !== 'motor') return;
      if (c[1] === 'sustainer') {
        expect(calls[i + 1], `write #${i} of the sustainer lost its burnout + 1 s ignition`)
          .toEqual(['ignition', 'sustainer', 'burnout', 1]);
      } else {
        // AUTOMATIC with no timer is left exactly as the kernel configured it.
        expect(calls[i + 1]?.[0]).not.toBe('ignition');
      }
    });
  };

  it('on Launch, including the auto-delay write', async () => {
    const { handle, calls } = recordingHandle();
    const flight = await flyLaunch(handle, staged(true));
    expect(flight.flownDelayS).toBe(7); // 6.85 rounded — the auto delay DID write
    expect(calls.filter((c) => c[0] === 'motor' && c[1] === 'sustainer' && c[2] === 7)).toHaveLength(2);
    everyWriteKeepsIgnition(calls);
  });

  it('on a re-fly, including the delay write and every restore', async () => {
    const { handle, calls } = recordingHandle();
    const launch = await flyLaunch(handle, staged(true));
    reflyRun(handle, {
      ...staged(true), delayS: launch.flownDelayS, delayResolution: launch.delayResolution,
      fly: { supersonic: false, kbf: false }, restore: { supersonic: false, kbf: false },
    });
    expect(calls.some((c) => c[0] === 'motor' && c[1] === 'sustainer' && c[2] === 7)).toBe(true);
    everyWriteKeepsIgnition(calls);
  });
});

/**
 * reflyRun's own half of the delay contract. Launch now hands the handle back
 * at the spec delay, so a re-fly would pass every other test here even if it
 * went back to trusting the handle — writing the run's delay only when it
 * differed from the spec's, as "Show charts" and the flight-data download did
 * until the 2026-09-22 audit. These put a foreign delay on the handle FIRST,
 * the way any path that forgets the protocol would leave one.
 */
describe('flight runner — a re-fly never trusts the delay it finds on the handle', () => {
  it('flies the run’s delay even when it is the spec’s', async () => {
    const { handle, calls } = recordingHandle();
    writeMountMotor(handle, 'sustainer', { ...SPEC, ejectionDelay: 7 }, { event: 'burnout', delay: 1 });
    reflyRun(handle, {
      ...staged(false), delayS: SPEC.ejectionDelay,
      fly: { supersonic: false, kbf: false }, restore: { supersonic: false, kbf: false },
    });
    const beforeFlight = calls.slice(0, calls.findIndex((c) => c[0] === 'simulate'));
    const flown = [...beforeFlight].reverse().find((c) => c[0] === 'motor' && c[1] === 'sustainer');
    expect(flown, 'the re-fly flew the 7 s it found on the handle').toEqual(['motor', 'sustainer', 10]);
  });
});

describe('flight runner — the shared handle is handed back', () => {
  it('a re-fly that throws still restores the model and the motor', async () => {
    const { handle, calls } = recordingHandle({}, { throwOnSimulate: true });
    expect(() => reflyRun(handle, {
      ...staged(false), delayS: 10,
      fly: { supersonic: true, kbf: true }, restore: { supersonic: false, kbf: false },
    })).toThrow('kernel threw');
    const after = calls.slice(calls.findIndex((c) => c[0] === 'simulate') + 1);
    expect(after).toContainEqual(['supersonic', false]);
    expect(after).toContainEqual(['kbf', false]);
    // The last write of the primary puts its OWN delay back, not the run's.
    const lastPrimary = [...after].reverse().find((c) => c[0] === 'motor' && c[1] === 'sustainer');
    expect(lastPrimary).toEqual(['motor', 'sustainer', 10]);
  });
});

// ---------------------------------------------------------------------------
// The delay contract, flown on the REAL kernel — the audit's measured case.
// ---------------------------------------------------------------------------

/**
 * The starter rocket on an AeroTech F39-9 from the bundled curve: 9 s is
 * longer than this flight's 6.85 s optimum, so auto delay flies 7 s. Measured
 * by the 2026-09-22 audit — the stored 9 s run deploys at 18.14 m/s; its
 * "Show charts" re-fly after an auto-delay Launch deployed at 1.76 m/s, the
 * 7 s flight, under copy promising it "reproduces this exact flight".
 */
describe('flight runner — a stored run re-flies at the delay it flew (real kernel)', () => {
  let rocket: OrkRocket;
  let engine: ReturnType<typeof engineTree>;
  let motors: (auto: boolean) => LaunchInput;

  beforeAll(async () => {
    const { OrkRocket: Ork, resetEngine } = await import('@online-openrocket/engine');
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const db = findDbMotor('F39', undefined, undefined, 'AeroTech')!;
    const f39 = mountMotorFromDb(db, await fetchMotorSpec(db, 9), 9, { event: 'automatic', delay: 0 });
    resetEngine();
    engine = engineTree(tree);
    rocket = Ork.buildTree(engine);
    rocket.setRogersModifiedBarrowman(false);
    rocket.setSupersonicAero(false);
    rocket.setMotorById(mount, f39.spec);
    motors = (auto) => ({
      assigned: [[mount, { ...f39, meta: { ...f39.meta, autoDelay: auto } }]],
      hardware: undefined,
      primaryMountId: mount,
      simOptions: kernelSimOptions(DEFAULT_CONDITIONS),
      aeroMode: 'classic',
      supersonic: false,
      isOnLaunchStage: () => true,
      onSupersonicUpgrade: () => {},
    });
  }, 60_000);

  const deployAt = (res: FlightResult, delayS: number) => buildSimRun({
    result: res, info: rocket.staticInfo(),
    motor: { ...motors(false).assigned[0]![1].spec, ejectionDelay: delayS },
    meta: { label: 'F39-9' }, launch: DEFAULT_CONDITIONS, rocketName: 'starter', execMs: 1,
    flownRecovery: flownRecoveryDevices(engine),
  }).velocityAtDeployment;
  const classic = { supersonic: false, kbf: false };

  it('Show charts after an auto-delay Launch reproduces the stored 9 s flight, not the 7 s one', async () => {
    const runA = await flyLaunch(rocket, motors(false)); // auto off: flies the spec
    expect(runA.result.series['ρ']?.some(v => v != null && v > 0)).toBe(true);
    expect(runA.result.series['dynamicPressure']?.some(v => v != null && v > 0)).toBe(true);
    const runB = await flyLaunch(rocket, motors(true)); // auto on: flies the optimum
    expect(runA.flownDelayS).toBe(9);
    expect(runB.flownDelayS).toBe(runB.delayResolution.mounts[0]!.recommendedDelay);
    expect(deployAt(runA.result, 9)).not.toBe(deployAt(runB.result, runB.flownDelayS));

    const refly = reflyRun(rocket, {
      ...motors(true), delayS: runA.flownDelayS,
      simOptions: kernelSimOptions(DEFAULT_CONDITIONS), fly: classic, restore: classic,
    });
    expect(refly.summary).toEqual(runA.result.summary);
    expect(refly.series['dynamicPressure']).toEqual(runA.result.series['dynamicPressure']);
  }, 60_000);

  it('converges at the rounded in-range Auto delay on an AeroTech adjustable reload', async () => {
    const [mount, f39] = motors(true).assigned[0]!;
    const row = { ...labelMotor('H128W', 'AeroTech', 'adjustable-kernel-fixture'),
      type: 'reload' as const, delays: '4,7,10', delayAdjustable: false };
    const adjustable = mountMotorFromDb(row, { ...f39.spec, designation: row.designation }, f39.spec.ejectionDelay,
      f39.ignition, { autoDelay: true });
    const run = await flyLaunch(rocket, { ...motors(true), assigned: [[mount, adjustable]] });
    const evidence = run.delayResolution.mounts[0]!;
    expect(evidence.constraint).toEqual({ kind: 'adjustable', shippedDelay: 14, minimumDelay: 4 });
    expect(evidence.rawOptimum!).toBeGreaterThan(4);
    expect(evidence.rawOptimum!).toBeLessThan(10);
    expect(Number.isInteger(evidence.rawOptimum)).toBe(false);
    expect(run.flownDelayS).toBe(Math.round(evidence.rawOptimum!));
    expect(evidence.flownDelay).toBe(run.flownDelayS);
    expect(run.delayResolution.probes).toBeGreaterThan(1);
  }, 60_000);

  it('a stored 9 s run re-flies at 9 s whatever delay the handle was left carrying', async () => {
    const runA = await flyLaunch(rocket, motors(false));
    // A foreign 7 s put on the handle directly — not by a Launch, whose own
    // restore would hide a re-fly that trusts the handle.
    const [mount, f39] = motors(false).assigned[0]!;
    writeMountMotor(rocket, mount, { ...f39.spec, ejectionDelay: 7 }, f39.ignition);
    const refly = reflyRun(rocket, {
      ...motors(false), delayS: runA.flownDelayS,
      simOptions: kernelSimOptions(DEFAULT_CONDITIONS), fly: classic, restore: classic,
    });
    expect(deployAt(refly, 9)).toBeCloseTo(deployAt(runA.result, 9)!, 8);
    expect(refly.summary).toEqual(runA.result.summary);
  }, 60_000);

  it('Launch hands the handle back at the spec delay, whatever auto delay flew', async () => {
    const plain = (await flyLaunch(rocket, motors(false))).result.summary;
    await flyLaunch(rocket, motors(true));
    // Anything that flies the bare handle next — the next path to forget the
    // protocol — gets the design as it stands, not the auto delay.
    expect(rocket.simulate(kernelSimOptions(DEFAULT_CONDITIONS)).summary).toEqual(plain);
  }, 60_000);

  it('the auto-delay run itself re-flies at its own 7 s', async () => {
    const runB = await flyLaunch(rocket, motors(true));
    const refly = reflyRun(rocket, {
      ...motors(true), delayS: runB.flownDelayS, delayResolution: runB.delayResolution,
      simOptions: kernelSimOptions(DEFAULT_CONDITIONS), fly: classic, restore: classic,
    });
    expect(refly.summary).toEqual(runB.result.summary);
  }, 60_000);
});

/**
 * An ignition event that is none of the five (audit 2026-09-22). The bridge's
 * ignition write throws for it — but only AFTER `setMotorById` has installed
 * the motor, and there is no bridge call that takes a motor back off. So the
 * build reported the mount as REFUSED (recovery weight and the pad-mass
 * arithmetic left it out) while the handle flew it on AUTOMATIC: numbers
 * computed with and without the same motor.
 */
describe('flight runner — a motor whose ignition nothing knows stays OFF the handle', () => {
  const bogus = { event: 'bogus' as IgnitionEvent, delay: 0 };

  it('is refused before anything is written', async () => {
    const { handle, calls } = recordingHandle();
    expect(() => writeMountMotor(handle, 'mount', SPEC, bogus)).toThrow(/H128.*“bogus”/);
    expect(calls).toEqual([]);
  });

  it('a known event is written in the spelling the kernel parses it by', async () => {
    const { handle, calls } = recordingHandle();
    writeMountMotor(handle, 'mount', SPEC, { event: 'BURNOUT' as IgnitionEvent, delay: 1 });
    expect(calls).toEqual([['motor', 'mount', 10], ['ignition', 'mount', 'burnout', 1]]);
  });

  it('on the real kernel, the refused mount carries no motor at all', async () => {
    const { OrkRocket: Ork } = await import('@online-openrocket/engine');
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const db = findDbMotor('C6', undefined, undefined, 'Estes')!;
    const c6 = await fetchMotorSpec(db, 5);
    const rocket = Ork.buildTree(engineTree(tree));
    expect(() => writeMountMotor(rocket, mount, c6, bogus)).toThrow();
    const info = rocket.staticInfo();
    // Dry mass only — the refusal and the handle are one fact again.
    expect(info.mass).toBeCloseTo(info.massEmpty, 9);
    // …and applyAssignedMotors, which every flight starts from, keeps it so.
    applyAssignedMotors(rocket, {
      assigned: [[mount, { label: 'C6-5', spec: c6, meta: { label: 'C6-5' }, ignition: bogus }]],
      hardware: undefined,
    });
    expect(rocket.staticInfo().mass).toBeCloseTo(info.massEmpty, 9);
  }, 60_000);
});

describe('R7 historical Batch refly', () => {
  it.each([false, true])('flies provenance-checked evidence with Auto=%s and refuses toggled or unverified replay', (autoDelay) => {
    const motor: MountMotor = { ...testMotor(autoDelay, 5),
      spec: { ...testMotor(autoDelay, 5).spec, designation: 'E22' },
      meta: { label: 'E22', manufacturer: 'Acme', autoDelay } };
    const assigned: [string, MountMotor][] = [['side', motor]];
    const resolution = testResolution(assigned, [autoDelay ? 3 : 5]);
    resolution.mounts[0]!.motorIdentity = '/E22';
    const saved: Pick<SimRun, 'delayResolution' | 'motorSetKey' | 'motorDataKeys'> = JSON.parse(JSON.stringify({ delayResolution: resolution,
      motorSetKey: 'side:Acme/E22:5:automatic:0', motorDataKeys: { side: motorDataKeyOf(assigned) } }));
    const before = JSON.stringify(saved);
    const input = { assigned, hardware: undefined, primaryMountId: 'side',
      delayS: autoDelay ? 3 : 5, delayResolution: saved.delayResolution, motorIdentityVerified: true,
      simOptions: {}, fly: { kbf: false, supersonic: false }, restore: { kbf: false, supersonic: false } };
    const { handle, calls } = recordingHandle();
    reflyRun(handle, input);
    const atFlight = calls.findIndex(c => c[0] === 'simulate');
    expect(calls.slice(0, atFlight).filter(c => c[0] === 'motor').at(-1)).toEqual(['motor', 'side', autoDelay ? 3 : 5]);
    expect(calls.filter(c => c[0] === 'motor').at(-1)).toEqual(['motor', 'side', 5]);
    expect(JSON.stringify(saved)).toBe(before);
    calls.length = 0;
    const toggled: [string, MountMotor][] = [['side', { ...motor, meta: { ...motor.meta, autoDelay: !autoDelay } }]];
    expect(() => reflyRun(handle, { ...input, assigned: toggled })).toThrow('no longer match');
    expect(() => reflyRun(handle, { ...input, motorIdentityVerified: false })).toThrow('no longer match');
    expect(calls.some(c => c[0] === 'simulate')).toBe(false);
  });
});

it.each([
  ['F25W', '4,6,7,9', false, 5.2, 6, 'Optimum 5.2 s; nearest delay sold: 6 s (F25-6W)'],
  ['HP-H182R', '6,8,10,12,14', true, 3, 6, '6 s (clamped to the minimum delay)'],
  ['HP-H182R', '6,8,10,12,14', true, 20, 14, '14 s (clamped to the shipped delay)'],
] as const)('Launch applies %s delay policy to the actual flight at optimum %s', async (designation, delays, delayAdjustable, optimum, flown, advice) => {
  const row = { ...labelMotor(designation, 'AeroTech', 'new-policy-fixture'), diameter: 29, delays, delayAdjustable };
  const motor = mountMotorFromDb(row, { ...SPEC, designation, ejectionDelay: 9 }, 9, { event: 'launch', delay: 0 }, { autoDelay: true });
  const { handle, calls } = recordingHandle({ optimumDelay: optimum });
  const launch = await flyLaunch(handle, { ...staged(false), assigned: [['sustainer', motor]], yieldToUi: async () => {} });
  expect(launch.flownDelayS).toBe(flown);
  const final = calls.slice(0, calls.findLastIndex(c => c[0] === 'simulate'));
  expect(final.filter(c => c[0] === 'motor').at(-1)).toEqual(['motor', 'sustainer', flown]);
  expect(launch.delayResolution.mounts[0]!.rawOptimum).toBeCloseTo(optimum, 12);
  expect(autoDelayCardText(launch.delayResolution.mounts[0], true)).toContain(advice);
});

it('reloads and replays a legacy Auto record at 7 s after the F25 policy becomes known', () => {
  const row = { ...labelMotor('F25W', 'AeroTech', 'legacy-fixture'), delays: '4,6,7,9', delayAdjustable: false };
  const motor = mountMotorFromDb(row, { ...SPEC, designation: row.designation, ejectionDelay: 9 }, 9,
    { event: 'launch', delay: 0 }, { autoDelay: true });
  const assigned: [string, MountMotor][] = [['sustainer', motor]];
  const record = { policy: 'carrier-ballistic-v1', probes: 2, elapsedMs: 1, mounts: [{
    mountId: 'sustainer', mountName: 'Mount', motorIdentity: row.motorId, mode: 'auto', status: 'resolved',
    rawOptimum: 7.1, recommendedDelay: 7, flownDelay: 7, burnoutTime: 2, apogeeTime: 9.1,
    branchId: 'carrier', branchName: 'Core',
  }] } as const;
  localStorage.clear();
  addRun({ id: 'v1-f25-test', delayS: 7, delayResolution: structuredClone(record) } as unknown as SimRun);
  try {
    const saved = loadRuns().find(r => r.id === 'v1-f25-test')!;
    expect(saved.delayResolution?.policy).toBe('carrier-ballistic-v1');
    const { handle, calls } = recordingHandle();
    reflyRun(handle, { assigned, hardware: undefined, primaryMountId: 'sustainer', delayS: saved.delayS,
      delayResolution: saved.delayResolution, simOptions: {}, fly: { kbf: false, supersonic: false },
      restore: { kbf: false, supersonic: false } });
    expect(calls.slice(0, calls.findIndex(c => c[0] === 'simulate')).filter(c => c[0] === 'motor').at(-1))
      .toEqual(['motor', 'sustainer', 7]);
    expect(calls.filter(c => c[0] === 'simulate')).toHaveLength(1);
  } finally { localStorage.clear(); }
});
