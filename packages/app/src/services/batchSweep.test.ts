import * as flightRunner from './flightRunner.js';
import { batchFlightCount, batchSweepSeconds, BATCH_FLIGHT_S, gradeBatchRun } from './batchCriteria.js';
import { targetDelaySearch, notePluggedAtOptimum } from './batchSweep.js';
import type { SimRun } from './simReport.js';

it('r2 describes a hypothetical charge without inventing a recovery outcome or mixing pronouns', () => {
  const run = { comments: '', delayS: 3, delayResolution: { mounts: [
    { mountName: 'Target', flownDelay: 3, exception: 'plugged-on-charge' },
    { mountName: 'Kept', flownDelay: 5 },
  ] } } as unknown as SimRun;
  notePluggedAtOptimum(run, 1);
  expect(run.comments).not.toMatch(/no deployment|marked motors|flew them|To fly them/);
  expect(run.comments).toContain('The named motor in this loadout is');
  expect(run.comments).toContain('Target: 3 s');
  expect(run.comments).toContain('hypothetical charge');
  expect(run.comments).toContain('apogee or altitude');
});

it.each([0, 6, Infinity])('r4 marks a sold-plugged retained Auto charge with provisional delay %s', async provisional => {
  const tree = rocket({ sideMount: true });
  const kept = { spec: { ...curve('Kept'), ejectionDelay: provisional }, label: 'Kept',
    meta: { label: 'Kept', autoDelay: true, availableDelays: [Infinity] }, ignition: { event: 'automatic' as const, delay: 0 } };
  const result = await sweep(input(tree, { autoDelay: false, candidates: [entry('a', 'Acme', 'E20', '5')],
    mounts: [MOUNT, { ...MOUNT, id: 'side' }], assignedMotors: { side: kept.spec }, assignedMountMotors: { side: kept },
    assignedAutoDelays: { side: true } }), { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) });
  const row = result.rows[0]!;
  expect(row.error).toBeUndefined();
  expect(row.run?.delayResolution?.mounts.find(m => m.mountId === 'side')).toMatchObject({ mode: 'auto', exception: 'plugged-on-charge' });
  expect(row.optimumForPlugged).toBe(true);
  expect(row.run?.comments).toContain('hypothetical charge');
  expect(row.run?.comments).toContain(`${row.run!.delayResolution!.mounts.find(m => m.mountId === 'side')!.mountName}:`);
}, 60_000);

it('r4 does not call a charge-capable retained Auto motor sold plugged after toggling Plugged', async () => {
  const kept = { spec: { ...curve('Kept'), ejectionDelay: Infinity }, label: 'Kept',
    meta: { label: 'Kept', autoDelay: true, availableDelays: [5, Infinity] }, ignition: { event: 'automatic' as const, delay: 0 } };
  const result = await sweep(input(rocket({ sideMount: true }), { autoDelay: false,
    candidates: [entry('a', 'Acme', 'E20', '5')], mounts: [MOUNT, { ...MOUNT, id: 'side' }],
    assignedMotors: { side: kept.spec }, assignedMountMotors: { side: kept }, assignedAutoDelays: { side: true } }),
  { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) });
  expect(result.rows[0]?.error).toBeUndefined();
  expect(result.rows[0]?.run?.delayResolution?.mounts.find(m => m.mountId === 'side')?.exception).toBeUndefined();
  expect(result.rows[0]?.optimumForPlugged).not.toBe(true);
  expect(result.rows[0]?.run?.comments).not.toContain('sold plugged');
}, 60_000);

it.each([false, true])('r2 replaces an inherited refused target with a valid candidate Auto=%s', async autoDelay => {
  const candidates = [entry('a', 'Acme', 'E20', '5')];
  const deps = { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) };
  const mounts = [MOUNT, { ...MOUNT, id: 'side' }];
  const normal = await sweep(input(rocket({ sideMount: true }), { mounts, candidates, autoDelay }), deps);
  const replacement = await sweep(input(rocket({ sideMount: true }), { mounts, candidates, autoDelay,
    assignedMotors: { side: curve('Refused kept motor') }, refusedMountIds: ['mount', 'side'] }), deps);
  expect(replacement.rows[0]?.error).toBeUndefined();
  expect(replacement.rows[0]?.run?.maxAltitude).toBe(normal.rows[0]?.run?.maxAltitude);
  expect(replacement.rows[0]?.run?.delayResolution?.mounts.some(m => m.mountId === 'side')).toBe(false);
}, 60_000);

it('H1 per-mount plugged advice preserves warning levels with separators in names', () => {
  const run = { comments: 'Danger', commentLevels: ['warning'], delayS: 3,
    delayResolution: { mounts: [{ mountName: 'Core | Left', flownDelay: 3, exception: 'plugged-on-charge' }] } } as unknown as SimRun;
  notePluggedAtOptimum(run, 2);
  expect(commentLevelsAlign(run)).toBe(true);
  expect(commentsOf(run)[0]?.level).toBe('warning');
  expect(run.comments).toContain('Core / Left');
});
import { flyLaunch } from './flightRunner.js';
import { simulateDesign } from './simulateDesign.js';
import { flightDesignFingerprint } from './designFingerprint.js';
import { withFlownNozzles, type PublishedExitLookup } from './flownNozzles.js';
import { stageMotors } from './nozzleFollow.js';
import { publishedExitSync } from './nozzleDb.js';
import nozzlesJson from '../data/nozzles.json';
import { addExMotors, deleteExMotor, exToMotorSpec, parseEng } from './exMotors.js';
import { readFileSync } from 'node:fs';
import { probeFlight } from './autoDelay.testSupport.js';
import { canReplayDelays } from './autoDelaySolver.js';
import { flightDataForExport, flownAutoDelays } from './orkFlightData.js';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { OrkRocket, type ComponentNode, type MotorSpec, type RocketTree } from '@online-openrocket/engine';
import { DEFAULT_CONDITIONS, kernelSimOptions } from '../components/LaunchPanel.js';
import { applyStageNozzles, defaultTree, engineTree, findNode, motorMountPaths, motorMounts, splitClusterPairsTree, splitClusterTree } from '../tree/treeModel.js';
import { MOTOR_DB, MOTOR_DB_DATE, setCatalogueOverlay, type MotorDbEntry } from './motorDb.js';
import { labelMotor } from './motorLabels.testSupport.js';
import { delayConstraint, delayPolicy, fixedPluggedOnly, policyDelayOptions } from './motorDelayPolicy.js';
import * as motorDb from './motorDb.js';
import { diffCatalogue } from './catalogueOverlay.js';
import type { NozzleEntry } from './nozzleDb.js';
import { delayOptions, fetchMotorSpec } from './thrustcurve.js';
import { changedSinceRun, commentLevelsAlign, commentsOf, formatFlightChartLabel, motorDataKeyOf, motorSetKeyOf, recommendDelay, runMatchesDesign, storedSimCost } from './simReport.js';
import * as simReport from './simReport.js';
import { assignedMotorsOf, deriveLaunchInputs, designBuildInputOf, hardwareDeltaKgOf, physicsKeyOf, provenanceKeyOf, type DesignState } from './designDerivation.js';
import { buildDesign, KERNEL_HANDLES } from './buildDesign.js';
import { flownSpec, LEGACY_PAD_MASS_KEY, motorIdentity } from './hardwareMass.js';
import { padMassSetKey } from './configSync.js';
import { historyMotorLabel } from '../components/SimResults.js';
import { flightMotorSummary } from '../components/FlyScreen.js';
import { batchMountDisclosure } from './batchMountDisclosure.js';
import { batchRingSplits } from './batchRing.js';
import { batchMyCandidates } from './batchMyMotors.js';
import { batchLoadoutText } from './batchLoadout.js';
import { runConfigurationLabel } from './runConfiguration.js';
import { runsToCsv, runsToTable } from './simStore.js';
import { matchingRecoveryEvents } from './recoveryFlight.js';
import { IMPERIAL_UNITS, INITIAL_UNITS, uiToSi } from '../prefs/units.js';
import { designPrintHtml } from './designPrintReport.js';
import type { MountMotor } from '../model/design.js';
import { resolveFlightState } from './flightState.js';
import { strFromU8, unzipSync } from 'fflate';
import { buildFlightDataBundle } from './flightDataBundle.js';
import type { WeatherSnapshot } from './weatherSnapshot.js';
import {
  batchMirrorReason, batchMirrorMembers, batchSplitCombination, expandBatchCandidates, mixedComboCount,
  batchMotorIds, batchMotorNames, batchRowKey, batchSolverFlights, deploysOnEjectionCharge, listsNoDelay,
  provisionalDelay, runBatchSweep, type BatchMountOption, type BatchRow, type BatchSweepDeps, type BatchSweepInput,
} from './batchSweep.js';

/**
 * services/batchSweep.ts — the batch sweep out of its component (audit
 * 2026-09-22), flown here on the REAL TeaVM kernel. Only the network (the
 * thrust-curve download) and the lazy nozzle table are stubbed, so what these
 * pin is the sweep itself: which delay, which nozzle, which rows, which keys.
 */

afterEach(() => { vi.restoreAllMocks(); });

it.each(['finished', 'cancelled', 'error', 'setup-error'] as const)(
  'S4a-2 releases every Batch-owned handle when %s and preserves the live design', async outcome => {
    const tree = clusterRocket('4-ring', 'apogee');
    const live = OrkRocket.buildTree(tree);
    const liveLength = live.staticInfo().length;
    // input() builds the caller's static-info fixture; Batch never owns it.
    const sweepInput = input(tree, {
      candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')],
      splits: [splitClusterTree(tree, 'mount')!], autoDelay: false,
    });
    const builds = vi.spyOn(OrkRocket, 'buildTree');
    if (outcome === 'setup-error') {
      vi.spyOn(OrkRocket.prototype, 'setSupersonicAero').mockImplementationOnce(() => { throw new Error('Setup failed'); });
    }
    const ctrl = new AbortController();
    let yields = 0;
    const run = runBatchSweep(sweepInput, { signal: ctrl.signal }, {
      fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }),
      nozzleFor: nozzles({ a: 0.01, b: 0.02 }),
      yieldToUi: async () => {
        yields++;
        if (outcome === 'cancelled' && yields === 2) ctrl.abort();
        if (outcome === 'error') throw new Error('Yield failed');
      },
    });
    if (outcome === 'error' || outcome === 'setup-error') {
      await expect(run).rejects.toThrow(outcome === 'error' ? 'Yield failed' : 'Setup failed');
    }
    else {
      const result = await run;
      expect(result.stopped).toBe(outcome === 'cancelled');
      expect(result.rows.every(row => !row.error)).toBe(true);
    }
    expect(builds.mock.results.length).toBeGreaterThan(0);
    for (const build of builds.mock.results) {
      expect(() => (build.value as OrkRocket).staticInfo()).toThrow(/stale engine handle/);
    }
    expect(live.staticInfo().length).toBeCloseTo(liveLength, 12);
  }, 60_000);

it('S7b-2 batch handles carry distinct per-mount weights for mixed motor exits', async () => {
  const tree = clusterRocket('4-ring', 'apogee');
  const builds = vi.spyOn(OrkRocket, 'buildTree');
  const split = splitClusterTree(tree, 'mount')!;
  const candidates = [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')];
  const result = await sweep(input(tree, { candidates, splits: [split], includeSingles: false, autoDelay: false }),
    { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({ a: 0.01, b: 0.02 }) });
  expect(result.rows.every(row => !row.error)).toBe(true);
  const emitted = builds.mock.calls.map(([t]) => motorMounts(t).map(n => n['nozzleExitWeight']));
  expect(emitted).toContainEqual([0.01 ** 2, 0.02 ** 2]);
  expect(JSON.stringify(tree)).not.toContain('nozzleExitWeight');
}, 60_000);

it.each([false, true])('S7b-2 batch weights use published areas even for a typed total (%s)', async typed => {
  const tree = rocket({ sideMount: true, deployEvent: 'apogee', ...(typed ? { nozzleExitDiameter: 0.03 } : {}) });
  const builds = vi.spyOn(OrkRocket, 'buildTree');
  const result = await sweep(input(tree, { candidates: [entry('a', 'Acme', 'E20', '5')], autoDelay: false,
    mounts: [MOUNT, { ...MOUNT, id: 'side' }], assignedMotorIds: { mount: 'a', side: 'b' },
    assignedMotors: { side: curve('E22') } }),
  { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({ a: 0.01, b: 0.02 }) });
  expect(result.rows[0]?.error).toBeUndefined();
  const emitted = builds.mock.calls.map(([t]) => motorMounts(t).map(n => n['nozzleExitWeight']));
  expect(emitted).toContainEqual([0.01 ** 2, 0.02 ** 2]);
  // KS2 r3: provenance must capture the same published split as ordinary Launch.
  expect(result.rows[0]!.run!.designKey).toBe(designPageKey(designState(tree, {
    mount: loadedMotor('a', 'E20'), side: loadedMotor('b', 'E22'),
  }), id => id === 'a' ? 0.01 : 0.02).designKey);
}, 60_000);

it.each([0.02, null])('S7b-2 typed batch weights include known-unlit exits (%s)', async idleExit => {
  const tree = rocket({ sideMount: true, deployEvent: 'apogee', nozzleExitDiameter: 0.03 });
  const builds = vi.spyOn(OrkRocket, 'buildTree');
  const result = await sweep(input(tree, { candidates: [entry('a', 'Acme', 'E20', '5')], autoDelay: false,
    mounts: [MOUNT, { ...MOUNT, id: 'side' }], assignedMotorIds: { mount: 'a', side: 'b' },
    assignedMotors: { side: curve('E22') }, assignedIgnitions: { side: { event: 'never', delay: 0 } } }),
  { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({ a: 0.01, ...(idleExit === null ? {} : { b: idleExit }) }) });
  expect(result.rows[0]?.error).toBeUndefined();
  const emitted = builds.mock.calls.map(([t]) => motorMounts(t).map(n => n['nozzleExitWeight']));
  expect(emitted).toContainEqual(idleExit === null ? [1, 1] : [0.01 ** 2, idleExit ** 2]);
}, 60_000);

/** One 45 cm long, 42 mm diameter airframe; options change only what each test is about. */
function rocket(opts: {
  deployEvent?: string; nozzleExitDiameter?: number; sideMount?: boolean;
} = {}): RocketTree {
  return {
    name: 'Sweep bird',
    components: [{
      type: 'stage', id: 'st0', name: 'Sustainer',
      ...(opts.nozzleExitDiameter !== undefined ? { nozzleExitDiameter: opts.nozzleExitDiameter } : {}),
      children: [
        { type: 'nosecone', id: 'nc', length: 0.15, aftRadius: 0.0208, thickness: 0.002, shape: 'ogive' } as ComponentNode,
        {
          type: 'bodytube', id: 'bt', length: 0.6, outerRadius: 0.0208, thickness: 0.0008,
          children: [
            { type: 'trapezoidfinset', id: 'fins', finCount: 3, rootChord: 0.08, tipChord: 0.04, sweep: 0.04, height: 0.05, thickness: 0.003 },
            { type: 'innertube', id: 'mount', length: 0.2, outerRadius: 0.0165, thickness: 0.0005, motorMount: true },
            ...(opts.sideMount
              ? [{ type: 'innertube', id: 'side', length: 0.2, outerRadius: 0.0125, thickness: 0.0005, motorMount: true } as ComponentNode]
              : []),
            {
              type: 'parachute', id: 'chute', name: 'Main', diameter: 0.45,
              ...(opts.deployEvent ? { deployEvent: opts.deployEvent } : {}),
            } as ComponentNode,
          ],
        } as ComponentNode,
      ],
    }],
  };
}

/** An 80 mm airframe around a 24 mm cluster mount — the shape the combination passes serve. */
function clusterRocket(cluster: '4-ring' | '6-ring', deployEvent?: string): RocketTree {
  return {
    name: 'Cluster bird',
    components: [{
      type: 'stage', id: 'st0', name: 'Sustainer',
      children: [
        { type: 'nosecone', id: 'nc', length: 0.3, aftRadius: 0.04, thickness: 0.002, shape: 'ogive' } as ComponentNode,
        {
          type: 'bodytube', id: 'bt', length: 0.9, outerRadius: 0.04, thickness: 0.001,
          children: [
            { type: 'trapezoidfinset', id: 'fins', finCount: 4, rootChord: 0.15, tipChord: 0.07, sweep: 0.08, height: 0.1, thickness: 0.004 },
            { type: 'innertube', id: 'mount', length: 0.2, outerRadius: 0.0125, thickness: 0.0005, motorMount: true, cluster },
            { type: 'parachute', id: 'chute', name: 'Main', diameter: 0.8, ...(deployEvent ? { deployEvent } : {}) } as ComponentNode,
          ],
        } as ComponentNode,
      ],
    }],
  };
}

/** A 50 mm airframe around a 38 mm mount, for the catalogue motors that need one. */
function fiftyMm(): RocketTree {
  return {
    name: 'Parity bird',
    components: [{
      type: 'stage', id: 'st0', name: 'Sustainer',
      children: [
        { type: 'nosecone', id: 'nc', length: 0.25, aftRadius: 0.025, thickness: 0.002, shape: 'ogive' } as ComponentNode,
        {
          type: 'bodytube', id: 'bt', length: 0.8, outerRadius: 0.025, thickness: 0.001,
          children: [
            { type: 'trapezoidfinset', id: 'fins', finCount: 3, rootChord: 0.1, tipChord: 0.05, sweep: 0.05, height: 0.06, thickness: 0.003 },
            { type: 'innertube', id: 'mount', length: 0.35, outerRadius: 0.0195, thickness: 0.0005, motorMount: true },
            { type: 'parachute', id: 'chute', name: 'Main', diameter: 0.6 } as ComponentNode,
          ],
        } as ComponentNode,
      ],
    }],
  };
}

/** A small E-class curve; `k` scales the thrust so two candidates differ. */
const curve = (designation: string, k = 1): MotorSpec => ({
  designation, diameter: 0.024, length: 0.07,
  times: [0, 0.1, 0.3, 0.5, 1.0, 1.5, 1.85, 2.0],
  thrusts: [0, 48, 24, 20.4, 19.6, 19.2, 18, 0].map((t) => t * k),
  masses: [0.07, 0.068, 0.062, 0.057, 0.047, 0.037, 0.031, 0.03],
  cgX: 0.035, ejectionDelay: 5,
});

const entry = (motorId: string, manufacturerAbbrev: string, designation: string, delays: string): MotorDbEntry => ({
  motorId, manufacturerAbbrev, designation, commonName: designation, impulseClass: 'E', diameter: 24, length: 70,
  // Generic fixtures exercise legacy delay policy. Fixed single-use tests set their type explicitly.
  type: 'reload', avgThrustN: 20, maxThrustN: 48, totImpulseNs: 40, burnTimeS: 2, totalWeightG: 70, propWeightG: 40,
  delays, availability: 'regular',
});

const MOUNT: BatchMountOption = { id: 'mount', label: 'Motor mount', diameterMm: 32, motorCount: 1, maxMotorLengthM: null };

/** A fetch that honours the requested delay exactly as the real one does. */
const fetchFrom = (specs: Record<string, MotorSpec>): BatchSweepDeps['fetchSpec'] =>
  async (m, delay) => ({ ...specs[m.motorId]!, ejectionDelay: delay });
const nozzles = (exits: Record<string, number>): BatchSweepDeps['nozzleFor'] =>
  async (id) => (id !== undefined && exits[id] !== undefined ? ({ exitDiameterM: exits[id] } as NozzleEntry) : null);
const noYield = async () => {};

function exportedMountCells(run: SimRun) {
  const table = runsToTable([run]);
  return ['Batch candidate mount', 'Batch other mounts'].map(label => table.rows[0]![table.headers.indexOf(label)]);
}

it.each([false, true])('keeps checked plugged-only variants plugged with Batch Auto %s', async autoDelay => {
  const tree = clusterRocket('4-ring', 'ejection');
  const split = splitClusterTree(tree, 'mount')!;
  const candidates = ['I65W', 'J125W'].map(designation => ({
    ...entry(designation, 'AeroTech', designation, 'P'), type: 'SU',
  }));
  expect(batchSolverFlights({ candidates, groups: [2], autoDelay, deploysOnCharge: true, othersAuto: false })).toBe(0);
  const data = input(tree, { target: { ...MOUNT, motorCount: 4 }, candidates, autoDelay, splits: [split] });
  const out = await sweep(data, { fetchSpec: fetchFrom({ I65W: curve('I65W'), J125W: curve('J125W') }), nozzleFor: nozzles({}) });
  expect(out.rows).toHaveLength(3);
  expect(out.rows.filter(row => !row.combo).map(row => row.label)).toEqual(['AeroTech I65W-P', 'AeroTech J125W-P']);
  expect(out.rows.every(row => row.run && !row.optimumForPlugged && !row.error)).toBe(true);
  for (const row of out.rows) {
    expect(row.run!.delayResolution!.probes).toBe(0);
    expect(row.run!.delayResolution!.mounts.every(m => m.mode === 'plugged' && m.flownDelay === 'plugged')).toBe(true);
  }
}, 30_000);

it.each([false, true])('136 mixed-only sweeps fetch specs and solve charge delays without single rows (auto=%s)', async autoDelay => {
  const tree = clusterRocket('4-ring');
  const split = splitClusterTree(tree, 'mount')!;
  const candidates = [entry('a', 'Acme', 'E20', 'P'), entry('b', 'Acme', 'E22', 'P')];
  const fetchSpec = vi.fn(fetchFrom({ a: curve('E20'), b: curve('E22', 1.1) }));
  const progress = vi.fn();
  const diagnostics = vi.spyOn(OrkRocket.prototype, 'aeroDiagnostics');
  const result = await runBatchSweep(input(tree, { candidates, splits: [split], includeSingles: false, autoDelay }),
    { signal: new AbortController().signal, onProgress: progress }, { fetchSpec, nozzleFor: nozzles({}), yieldToUi: noYield });
  expect(result.rows).toHaveLength(1);
  expect(result.rows[0]!.combo).toBe(true);
  expect(result.rows[0]!.error).toBeUndefined();
  expect(result.rows[0]!.run!.motorConfig).toBe('mixed 2+2');
  expect(result.rows[0]!.run!.delayResolution!.mounts.every(m => m.status === 'resolved')).toBe(true);
  expect(result.rows[0]!.optimumForPlugged).toBe(true);
  const run = result.rows[0]!.run!;
  const exported = runsToTable([run]);
  expect(diagnostics).not.toHaveBeenCalled();
  expect(run.windAngleReserve).toBeUndefined();
  expect(exported.rows[0]?.slice(-4)).toEqual(['', '', '', '']);
  const [csvHeaders, csvValues] = runsToCsv([run]).split('\n').map(line => line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/));
  for (const [header, detail, field] of [
    ['Delay (s)', 'Delay by mount (s)', 'flownDelay'],
    ['Optimal delay (s)', 'Optimal delay by mount (s)', 'rawOptimum'],
    ['Recommended delay (s)', 'Recommended delay by mount (s)', 'recommendedDelay'],
  ] as const) {
    expect(typeof exported.rows[0]![exported.headers.indexOf(header)]).toBe('number');
    const recorded = run.delayResolution!.mounts;
    const exact = field !== 'rawOptimum';
    for (const m of recorded) {
      expect(csvValues![csvHeaders!.indexOf(header)]).toContain(`${m.mountName}:${exact ? ` ${m[field]}` : ''}`);
    }
    const detailColumn = exported.headers.indexOf(detail);
    if (recorded.every(m => m[field] === recorded[0]![field])) expect(detailColumn).toBe(-1);
    else expect(exported.rows[0]![detailColumn]).toBe(csvValues![csvHeaders!.indexOf(header)]);
  }
  expect(fetchSpec).toHaveBeenCalledTimes(2);
  expect(progress.mock.calls[0]![0]).toMatchObject({ done: 0, total: 1 });
  expect(batchSolverFlights({ candidates, groups: [2], includeSingles: false, autoDelay, deploysOnCharge: true, othersAuto: false })).toBe(1);
  const control = await sweep(input(tree, { candidates, splits: [split], autoDelay }),
    { fetchSpec, nozzleFor: nozzles({}) });
  const mixed = control.rows.find(r => r.combo)!.run!;
  // Removing an unrelated pass must not change an existing combination's flight.
  expect(result.rows[0]!.run!.maxAltitude).toBeCloseTo(mixed.maxAltitude, 6);
  expect(result.rows[0]!.run!.maxVelocity).toBeCloseTo(mixed.maxVelocity, 6);
  expect(result.rows[0]!.run!.delayResolution!.mounts).toEqual(mixed.delayResolution!.mounts);
}, 60_000);

it('136 mixed-only three-pair splits fetch each shared motor only once', async () => {
  const tree = clusterRocket('6-ring', 'apogee');
  const candidates = [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')];
  const fetchSpec = vi.fn(fetchFrom({ a: curve('E20'), b: curve('E22', 1.1) }));
  const result = await sweep(input(tree, { candidates, includeSingles: false, autoDelay: false,
    splits: [splitClusterPairsTree(tree, 'mount')!] }), { fetchSpec, nozzleFor: nozzles({}) });
  expect(result.rows).toHaveLength(2);
  expect(result.rows.every(r => r.combo && r.run?.motorConfig === 'mixed 4+2' && !r.error)).toBe(true);
  expect(fetchSpec).toHaveBeenCalledTimes(2);
}, 60_000);

it('136 a mixed-only spec failure is a row error and later combinations still fly', async () => {
  const tree = clusterRocket('4-ring', 'apogee');
  const candidates = [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5'), entry('c', 'Acme', 'E24', '5')];
  const fetchSpec = vi.fn(async (m, delay) => {
    if (m.motorId === 'a') throw new Error('No owned curve');
    return { ...curve(m.designation), ejectionDelay: delay };
  }) as ReturnType<typeof vi.fn<BatchSweepDeps['fetchSpec']>>;
  const result = await sweep(input(tree, { candidates, splits: [splitClusterTree(tree, 'mount')!], includeSingles: false, autoDelay: false }),
    { fetchSpec, nozzleFor: nozzles({}) });
  expect(result.rows).toHaveLength(3);
  expect(result.rows.filter(r => r.error === 'No owned curve')).toHaveLength(2);
  expect(result.rows.filter(r => r.run)).toHaveLength(1);
  expect(fetchSpec.mock.calls.filter(([m]) => m.motorId === 'a')).toHaveLength(1);
}, 60_000);

function input(tree: RocketTree, over: Partial<BatchSweepInput> = {}): BatchSweepInput {
  return {
    tree,
    info: OrkRocket.buildTree(engineTree(tree)).staticInfo(),
    mounts: [MOUNT], target: MOUNT, candidates: [], splits: [],
    assignedMountMotors: {}, assignedMotors: {}, assignedMotorIds: {}, assignedIgnitions: {},
    model: 'kbf', autoDelay: true, launch: DEFAULT_CONDITIONS, rocketName: 'Sweep bird',
    ...over,
  };
}

const sweep = (inp: BatchSweepInput, deps: Partial<BatchSweepDeps>, signal = new AbortController().signal) =>
  runBatchSweep(inp, { signal }, { yieldToUi: noYield, ...deps });

it.each(['never', 'burnout', 'ejectioncharge'] as const)('S7a-g3 excludes a kept mount with default %s ignition from its stage exit', async event => {
  const tree = { ...rocket({ sideMount: true }), ignitionDefaults: { side: { event, delay: 0 } } };
  const result = await sweep(input(tree, {
    candidates: [entry('cat', 'Acme', 'E22', '5')], autoDelay: false,
    mounts: [MOUNT, { ...MOUNT, id: 'side', label: 'Side' }],
    assignedMotors: { side: curve('E20') }, assignedMotorIds: { side: 'kept' },
  }), { fetchSpec: fetchFrom({ cat: curve('E22') }), nozzleFor: nozzles({ cat: 0.04, kept: 0.03 }) });
  expect(result.rows[0]?.exitM).toBeCloseTo(0.04, 12);
  expect(result.rows[0]?.run?.batchMounts?.find(m => m.mountId === 'side')?.ignition).toBe('never');
}, 60_000);

it('keeps original paths and group numbers on unloaded nested mounts of a split 4-ring', async () => {
  const tree = clusterRocket('4-ring');
  findNode(tree, 'mount')!.children = [{ type: 'innertube', id: 'nested', length: 0.05,
    outerRadius: 0.006, thickness: 0.0005, motorMount: true }];
  const result = await sweep(input(tree, {
    autoDelay: false, launch: { ...DEFAULT_CONDITIONS, maxFlightTimeS: 5 },
    candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '7')],
    splits: [splitClusterTree(tree, 'mount')!],
  }), { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({}) });
  const nestedPath = motorMountPaths(tree).get('nested');
  const combination = result.rows.find(row => row.combo)?.run;
  expect(combination?.batchMounts?.filter(m => m.role === 'empty')
    .map(m => [m.mountPath, m.group])).toEqual([[nestedPath, 1], [nestedPath, 2]]);
  const mountPath = motorMountPaths(tree).get('mount');
  expect(combination?.groupDelays).toEqual([
    { group: 1, mounts: [{ mountPath, delayS: 5 }] },
    { group: 2, mounts: [{ mountPath, delayS: 7 }] },
  ]);
  for (const row of result.rows) {
    expect(row.run?.appVersion).toBe(row.run?.exportContext?.appVersion);
    expect(row.run?.appVersion).toBeDefined();
    if (!row.combo) expect(row.run).not.toHaveProperty('groupDelays');
  }
}, 60_000);

it('completes a batch flight with a blank fingerprint when the digest rejects', async () => {
  const digest = vi.spyOn(crypto.subtle, 'digest').mockRejectedValue(new Error('digest failed'));
  try {
    const tree = rocket();
    const designFingerprint = flightDesignFingerprint({ tree, savedConfigs: [], activeConfigId: null,
      mountMotors: {}, measured: { massKg: null, cgM: null } });
    const { rows } = await runBatchSweep(input(tree, {
      launch: { ...DEFAULT_CONDITIONS, maxFlightTimeS: 5 }, autoDelay: false,
      candidates: [entry('a', 'Acme', 'E20', '5')],
    }), { signal: new AbortController().signal, designFingerprint },
    { yieldToUi: noYield, fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) });
    expect(digest).toHaveBeenCalledOnce();
    expect(rows[0]?.run?.maxAltitude).toBeGreaterThan(0);
    expect(rows[0]!.run).not.toHaveProperty('designFingerprint');
  } finally { digest.mockRestore(); }
}, 60_000);

it.each(['before sweep', 'before Stop'])('includes a fingerprint resolved %s in completed Batch rows', async timing => {
  const controller = new AbortController();
  const fingerprint = 'fp1:' + 'ab'.repeat(32);
  const published: BatchRow[][] = [];
  let resolveFingerprint!: (value: string) => void;
  const designFingerprint = new Promise<string>(resolve => { resolveFingerprint = resolve; });
  if (timing === 'before sweep') resolveFingerprint(fingerprint);
  const flight = runBatchSweep(input(rocket(), {
    launch: { ...DEFAULT_CONDITIONS, maxFlightTimeS: 5 }, autoDelay: false,
    candidates: [entry('a', 'Acme', 'E20', '5')],
  }), { signal: controller.signal, designFingerprint, onRows: rows => { published.push(rows); } },
  { yieldToUi: noYield, fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) });
  if (timing === 'before Stop') {
    await vi.waitFor(() => expect(published[0]?.[0]?.run).toBeDefined());
    expect(published[0]![0]!.run!.designFingerprint).toBeUndefined();
    resolveFingerprint(fingerprint);
    await designFingerprint;
    controller.abort();
  }
  const result = await flight;
  const publishedFlight = timing === 'before sweep' ? published[0] : published.at(-1);
  expect(publishedFlight?.[0]?.run?.designFingerprint).toBe(fingerprint);
  expect(result.rows[0]?.run?.designFingerprint).toBe(fingerprint);
  expect(result.stopped).toBe(timing === 'before Stop');
}, 5000);

it('does not stamp completed Batch rows when the digest first resolves after Stop', async () => {
  const controller = new AbortController();
  let resolveFingerprint!: (value: string) => void;
  const designFingerprint = new Promise<string>(resolve => { resolveFingerprint = resolve; });
  const result = await runBatchSweep(input(rocket(), {
    launch: { ...DEFAULT_CONDITIONS, maxFlightTimeS: 5 }, autoDelay: false,
    candidates: [entry('a', 'Acme', 'E20', '5')],
  }), {
    signal: controller.signal, designFingerprint, onRows: rows => {
      if (rows[0]?.run) {
        controller.abort();
        resolveFingerprint('fp1:' + 'ab'.repeat(32));
      }
    },
  }, { yieldToUi: noYield, fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) });
  expect(result.stopped).toBe(true);
  expect(result.rows[0]?.run?.maxAltitude).toBeGreaterThan(0);
  expect(result.rows[0]!.run).not.toHaveProperty('designFingerprint');
}, 5000);

it('publishes completed Batch rows and allows Stop during a pending digest', async () => {
  const controller = new AbortController();
  const tree = rocket();
  const digest = vi.spyOn(crypto.subtle, 'digest').mockReturnValue(new Promise(() => {}));
  try {
    const designFingerprint = flightDesignFingerprint({ tree, savedConfigs: [], activeConfigId: null,
      mountMotors: {}, measured: { massKg: null, cgM: null } });
    const published = vi.fn();
    const flight = runBatchSweep(input(tree, {
      launch: { ...DEFAULT_CONDITIONS, maxFlightTimeS: 5 }, autoDelay: false,
      candidates: [entry('a', 'Acme', 'E20', '5')],
    }), { signal: controller.signal, designFingerprint, onRows: published },
    { yieldToUi: noYield, fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) });
    await vi.waitFor(() => expect(published.mock.lastCall?.[0][0]?.run?.maxAltitude).toBeGreaterThan(0));
    expect(digest).toHaveBeenCalledOnce();
    controller.abort();
    const result = await flight;
    expect(result.stopped).toBe(true);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]!.run).not.toHaveProperty('designFingerprint');
  } finally {
    controller.abort();
    digest.mockRestore();
  }
}, 5000);

it('S7a-g3 runs both Classic Extended Barrowman Batch passes without the nozzle chunk', async () => {
  const tree = clusterRocket('4-ring');
  tree.components[0]!.children![1]!.children!.push({
    type: 'innertube', id: 'side', length: 0.2, outerRadius: 0.0125, thickness: 0.0005, motorMount: true,
  });
  const result = await sweep(input(tree, {
    model: 'eb', autoDelay: false,
    launch: { ...DEFAULT_CONDITIONS, maxFlightTimeS: 5 },
    mounts: [MOUNT, { ...MOUNT, id: 'side', label: 'Kept' }],
    assignedMotors: { side: curve('E20') }, assignedMotorIds: { side: 'kept' },
    candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')],
    splits: [splitClusterTree(tree, 'mount')!],
  }), {
    fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }),
    nozzleFor: async () => { throw new Error('Nozzle chunk did not load'); },
  });
  expect(result.rows).toHaveLength(3);
  expect(result.rows.every(row => row.run && row.exitM === null && !row.run.nozzleStages)).toBe(true);
  expect(result.rows.every(row => row.run?.batchMounts?.some(m => m.mountId === 'side' && m.role === 'kept' && m.ignition !== 'never'))).toBe(true);
}, 60_000);

it('S7a-g3 keeps a Classic EB Batch flight current with a published exit', async () => {
  const tree = rocket();
  const launch = { ...DEFAULT_CONDITIONS, maxFlightTimeS: 5 };
  const candidate = entry('cat', 'Acme', 'E22', '5');
  const motor = loadedMotor('cat', 'E22');
  const assigned: [string, MountMotor][] = [['mount', motor]];
  const flownTree = withFlownNozzles(tree, stageMotors(tree, assigned), () => 0.04).tree;
  expect(physicsKeyOf(flownTree.components)).not.toBe(physicsKeyOf(tree.components));
  const current = provenanceKeyOf({
    tree: flownTree, assigned, physicsKey: physicsKeyOf(flownTree.components), hardwareDeltaKg: 0, launch,
    aero: { aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false },
  });
  const { rows } = await sweep(input(tree, {
    launch, model: 'eb', autoDelay: false, candidates: [candidate],
    assignedMountMotors: { mount: motor }, assignedMotors: { mount: motor.spec }, assignedMotorIds: { mount: 'cat' },
  }), { fetchSpec: fetchFrom({ cat: motor.spec }), nozzleFor: nozzles({ cat: 0.04 }) });
  expect(rows[0]?.exitM).toBeNull();
  expect(rows[0]?.run?.designKey).toBe(current.designKey);
  expect(changedSinceRun(rows[0]!.run!, current)).not.toContain('the design');
}, 60_000);

it('S7a-g3 keys three Classic EB exits like Launch when Batch puts kept motors first', async () => {
  const tree = rocket({ sideMount: true });
  const tubes = tree.components[0]!.children![1]!.children!;
  tubes.push({ ...tubes.find(tube => tube.id === 'side')!, id: 'third' });
  const mounts = [MOUNT, { ...MOUNT, id: 'side', label: 'Side' }, { ...MOUNT, id: 'third', label: 'Third' }];
  const launch = { ...DEFAULT_CONDITIONS, maxFlightTimeS: 5 };
  const mountMotors = {
    mount: loadedMotor('a', 'E20'), side: loadedMotor('b', 'E22'), third: loadedMotor('c', 'E24'),
  };
  const exits = new Map([['a', 0.010], ['b', 0.011], ['c', 0.014]]);
  const assigned = assignedMotorsOf(mountMotors, motorMounts(tree));
  const flownTree = withFlownNozzles(tree, stageMotors(tree, assigned), id => exits.get(id) ?? null).tree;
  const current = provenanceKeyOf({
    tree: flownTree, assigned, physicsKey: physicsKeyOf(flownTree.components), hardwareDeltaKg: 0, launch,
    aero: { aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false },
  });
  const fly = vi.spyOn(flightRunner, 'flyLaunch');
  const { rows } = await sweep(input(tree, {
    launch, mounts, model: 'eb', autoDelay: false, candidates: [entry('a', 'Acme', 'E20', '5')],
    assignedMountMotors: mountMotors, assignedMotorIds: batchMotorIds(mountMotors),
    assignedMotors: Object.fromEntries(assigned.map(([id, motor]) => [id, motor.spec])),
  }), { fetchSpec: fetchFrom({ a: mountMotors.mount.spec }), nozzleFor: nozzles(Object.fromEntries(exits)) });
  expect(fly.mock.calls[0]?.[1].assigned.map(([id]) => id)).toEqual(['side', 'third', 'mount']);
  expect(rows[0]?.exitM).toBeNull();
  const run = rows[0]!.run!;
  expect(run.designKey).toBe(current.designKey);
  expect(changedSinceRun(run, current)).not.toContain('the design');
}, 60_000);

it('S7a-g3 keys a Classic EB mixed flight like Launch with the same separate mounts', async () => {
  const setup = separateRing();
  const split = batchRingSplits(setup.tree, setup.mounts).halves!;
  const launch = { ...DEFAULT_CONDITIONS, maxFlightTimeS: 5 };
  const exits = { a: 0.01, b: 0.012 };
  const fly = vi.spyOn(flightRunner, 'flyLaunch');
  const { rows } = await sweep(input(setup.tree, {
    ...setup, launch, model: 'eb', autoDelay: false, includeSingles: false, splits: [split],
    candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')],
  }), { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles(exits) });
  expect(rows).toHaveLength(2);
  expect(fly).toHaveBeenCalledTimes(rows.length);
  rows.forEach((row, i) => {
    const assigned = fly.mock.calls[i]![1].assigned.map(([id, motor]): [string, MountMotor] => [id, motor]);
    const tree = withFlownNozzles(setup.tree, stageMotors(setup.tree, assigned), id => id === 'a' ? exits.a : exits.b).tree;
    const key = provenanceKeyOf({
      tree, assigned, physicsKey: physicsKeyOf(tree.components), hardwareDeltaKg: 0, launch,
      aero: { aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false },
    });
    expect(row.exitM).toBeNull();
    expect(row.run?.designKey).toBe(key.designKey);
  });
}, 60_000);

it('BH-11 refuses a staged Batch before building its sweep handles', async () => {
  const tree = rocket();
  tree.components.push({ type: 'stage', id: 'bottom', children: [
    { type: 'bodytube', id: 'lower-tube', length: 0.2, outerRadius: 0.05 },
  ] });
  await expect(sweep(input(tree), {})).rejects.toThrow(/one stage/i);
});

it('BH-5 exports every installed motor and lists kept motors that ignite', async () => {
  const s = separateRing();
  const target = s.mounts[0]!;
  const kept = s.mounts.slice(1);
  const { rows } = await sweep(input(s.tree, {
    target, mounts: s.mounts, autoDelay: false, candidates: [entry('a', 'Acme', 'E20', '5')],
    assignedMotors: Object.fromEntries(kept.map(m => [m.id, curve('E22')])),
    assignedMotorIds: Object.fromEntries(kept.map(m => [m.id, 'kept'])),
  }), { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) });
  const run = rows[0]?.run;
  expect(run).toBeDefined();
  expect(run?.boosterMotors).toHaveLength(3);
  expect(run?.boosterMotors?.every(label => label.includes('E22'))).toBe(true);
  const table = runsToTable([run!]);
  expect(table.rows[0]?.[table.headers.indexOf('Motor count')]).toBe(4);
  expect(table.rows[0]?.[table.headers.indexOf('Motor count scope')]).toBe('installed in complete flight');
  expect(String(table.rows[0]?.[table.headers.indexOf('Other motors')]).split('; ')).toHaveLength(3);
}, 60_000);


it('S3a-12 refuses mixed splits that would drop a loaded descendant mount', async () => {
  const tree = clusterRocket('4-ring', 'apogee');
  const cluster = tree.components[0]!.children![1]!.children!.find(m => m.id === 'mount')!;
  cluster.children = [{ type: 'innertube', id: 'child', name: 'Nested mount', motorMount: true,
    outerRadius: 0.011, thickness: 0.001, length: 0.07 }];
  const split = splitClusterTree(tree, 'mount')!;
  const inp = input(tree, { splits: [split], mounts: [MOUNT, { ...MOUNT, id: 'child' }],
    candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')],
    assignedMotors: { child: curve('E20') }, autoDelay: false });
  const deps = { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({}) };
  await expect(sweep(inp, deps)).rejects.toThrow('Mixed batches cannot keep the motors nested inside the cluster');
  const singles = await sweep({ ...inp, splits: [] }, deps);
  expect(singles.rows[0]!.run?.batchMounts?.find(m => m.mountId === 'child')?.role).toBe('kept');
}, 30_000);

it.each([[24, 8], [1601, 9]])('S3a-12 uses the row and clock thresholds with %i planned rows', async (total, interval) => {
  const tree = clusterRocket('4-ring', 'apogee');
  const candidates = Array.from({ length: total }, (_, i) => entry(`failed-${i}`, 'Acme', `E${20 + i}`, '5'));
  let time = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => time);
  const snapshots: number[] = [];
  try {
    const { rows } = await runBatchSweep(input(tree, { candidates }), {
      signal: new AbortController().signal,
      onProgress: ({ done }) => {
        if (done === interval - 1) time = 249;
        if (done === interval + 1) time = 250;
        if (done === 2 * interval) time = 500;
      },
      onRows: published => snapshots.push(published.length),
    }, { yieldToUi: noYield, fetchSpec: async () => { throw new Error('Curve unavailable'); }, nozzleFor: nozzles({}) });
    expect(rows).toHaveLength(total);
    expect(snapshots).toEqual([1, interval + 2, 2 * interval + 2, total]);
  } finally {
    clock.mockRestore();
  }
});

it('J10 a single-target sweep retains its typed nozzle exit', async () => {
  const tree = rocket({ nozzleExitDiameter: 0.01, sideMount: true, deployEvent: 'apogee' });
  const candidate = entry('j10', 'Acme', 'E20', '5');
  const { rows } = await sweep(input(tree, { candidates: [candidate], autoDelay: false,
    assignedMotorIds: { mount: candidate.motorId }, assignedIgnitions: { mount: { event: 'launch', delay: 2 } },
  }), { fetchSpec: fetchFrom({ j10: curve('E20') }), nozzleFor: nozzles({ j10: 0.008 }) });
  expect(rows[0]!.error).toBeUndefined();
  expect(rows[0]!.exitM).toBeCloseTo(0.01, 12);
  expect(rows[0]!.run!.nozzleStages).toEqual(['Sustainer']);
}, 60_000);

it('143 records flown loadouts for single and combination rows without claiming the design configuration', async () => {
  const tree = clusterRocket('4-ring', 'apogee');
  const candidates = [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')];
  const configuration = { flightConfig: 'Design motors', flightConfigId: 'design-config', flightOverrides: [] };
  const result = await sweep(input(tree, { candidates, configuration, autoDelay: false,
    splits: [splitClusterTree(tree, 'mount')!] }),
  { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22', 1.1) }), nozzleFor: nozzles({}) });
  expect(result.rows).toHaveLength(3);
  for (const row of result.rows) {
    expect(row.error).toBeUndefined();
    expect(row.run!.flightConfigId).toBeUndefined();
    expect(row.run!.flightOverrides).toEqual([]);
    expect(row.run!.flightConfig).toContain('E2');
    expect(row.run!.flightConfig).not.toContain('Design motors');
    const csv = runsToCsv([row.run!]);
    expect(csv).not.toContain('Design motors');
    expect(runsToTable([row.run!]).rows[0]).not.toContain('Design motors');
  }
  const mixed = result.rows.find(row => row.combo)!.run!;
  expect(mixed.flightConfig).toContain('E20');
  expect(mixed.flightConfig).toContain('E22');
}, 60_000);

it('r3-2 raw EX collisions receive stable id suffixes regardless of ordering', () => {
  const motors = ['ex:one', 'ex:two'].map(id => ({ ...entry(id, 'EX', 'E20', '5'), realManufacturer: 'Maker' }));
  const names = batchMotorNames(motors);
  expect(new Set(names.values()).size).toBe(2);
  expect(names.get('ex:one')).toBe('Maker (EX) E20 [ex:one]');
  expect(batchMotorNames([...motors].reverse())).toEqual(names);
});

it.each(['single', 'mixed'] as const)('S3a-b2 a %s no-liftoff row has no editor-loadout values at guide exit', async mode => {
  const tree = clusterRocket('4-ring');
  const mixed = mode === 'mixed';
  const weak = entry('a', 'Fixture', 'Weak-A', '5');
  const options = input(tree, {
    candidates: mixed ? [weak, entry('b', 'Fixture', 'Weak-B', '5')] : [weak],
    splits: mixed ? [splitClusterTree(tree, 'mount')!] : [], includeSingles: !mixed, autoDelay: false,
  });
  const out = await sweep(options, {
    fetchSpec: fetchFrom({ a: curve('Weak-A', 0.001), b: curve('Weak-B', 0.002) }), nozzleFor: nozzles({}),
  });
  expect(out.rows).toHaveLength(1);
  const row = out.rows[0]!;
  expect(row.error).toBeUndefined();
  expect(row.combo === true).toBe(mixed);
  expect(row.run?.simWarnings?.some(w => w.message.includes('burned out without lifting'))).toBe(true);
  expect(row.run).toMatchObject({ launchCG: null, launchCP: null, launchStaticMarginCal: null });
}, 60_000);

it('J23 keeps the single-mount ignition delay and matches Launch', async () => {
  const candidate = entry('a', 'Acme', 'E20', '5');
  const fly = vi.spyOn(flightRunner, 'flyLaunch');
  const result = await sweep(input(rocket(), { autoDelay: false, candidates: [candidate],
    assignedIgnitions: { mount: { event: 'launch', delay: 1 } } }),
  { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) });
  expect(result.rows[0]!.error).toBeUndefined();
  const flown = result.rows[0]!.run!;
  const assigned = Object.fromEntries(fly.mock.calls[0]![1].assigned);
  expect(assigned['mount']!.ignition).toEqual({ event: 'launch', delay: 1 });
  const ordinary = await simulateDesign(designState(rocket(), assigned), { aero: provenanceAero, yieldToUi: noYield });
  expect(flown.maxAltitude).toBeCloseTo(ordinary.run.maxAltitude, 6);
  const baseline = await sweep(input(rocket(), { autoDelay: false, candidates: [candidate] }),
    { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) });
  expect(flown.maxAltitude).not.toBe(baseline.rows[0]!.run!.maxAltitude);
  expect(flown.motorSetKey).toContain('launch');
  expect(flown.motorSetKey).toContain('1');
}, 60_000);

it('J23 keeps tree ignition defaults on swept and background mounts', async () => {
  const tree = rocket({ sideMount: true });
  const ignitions = { mount: { event: 'launch' as const, delay: 0.3 }, side: { event: 'launch' as const, delay: 0.7 } };
  const fly = vi.spyOn(flightRunner, 'flyLaunch');
  const result = await sweep(input({ ...tree, ignitionDefaults: ignitions } as RocketTree, {
    autoDelay: false, candidates: [entry('a', 'Acme', 'E20', '5')], mounts: [MOUNT, { ...MOUNT, id: 'side' }],
    assignedMotors: { side: curve('Other') },
  }), { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) });
  expect(result.rows[0]?.error).toBeUndefined();
  expect(Object.fromEntries(fly.mock.calls[0]![1].assigned.map(([id, m]) => [id, m.ignition]))).toEqual(ignitions);
}, 60_000);

it('J23 split-cluster legs inherit the original target ignition', async () => {
  const tree = clusterRocket('4-ring');
  const fly = vi.spyOn(flightRunner, 'flyLaunch');
  const ignition = { event: 'launch' as const, delay: 1 };
  const result = await sweep(input(tree, { autoDelay: false, includeSingles: false,
    assignedIgnitions: { mount: ignition }, splits: [splitClusterTree(tree, 'mount')!],
    candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')],
  }), { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({}) });
  expect(result.rows).toHaveLength(1);
  expect(result.rows[0]!.error).toBeUndefined();
  expect(fly.mock.calls[0]![1].assigned).toHaveLength(2);
  for (const [id, motor] of fly.mock.calls[0]![1].assigned) {
    expect(id).not.toBe('mount');
    expect(motor.ignition).toEqual(ignition);
  }
}, 60_000);

it('143 records flown loadouts for single and combination rows without claiming the design configuration', async () => {
  const tree = clusterRocket('4-ring', 'apogee');
  const candidates = [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')];
  const configuration = { flightConfig: 'Design motors', flightConfigId: 'design-config', flightOverrides: [] };
  const result = await sweep(input(tree, { candidates, configuration, autoDelay: false,
    splits: [splitClusterTree(tree, 'mount')!] }),
  { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22', 1.1) }), nozzleFor: nozzles({}) });
  expect(result.rows).toHaveLength(3);
  for (const row of result.rows) {
    expect(row.error).toBeUndefined();
    expect(row.run!.flightConfigId).toBeUndefined();
    expect(row.run!.flightOverrides).toEqual([]);
    expect(row.run!.flightConfig).toContain('E2');
    expect(row.run!.flightConfig).not.toContain('Design motors');
    const csv = runsToCsv([row.run!]);
    expect(csv).not.toContain('Design motors');
    expect(runsToTable([row.run!]).rows[0]).not.toContain('Design motors');
  }
  const mixed = result.rows.find(row => row.combo)!.run!;
  expect(mixed.flightConfig).toContain('E20');
  expect(mixed.flightConfig).toContain('E22');
}, 60_000);

it('r3-2 raw EX collisions receive stable id suffixes regardless of ordering', () => {
  const motors = ['ex:one', 'ex:two'].map(id => ({ ...entry(id, 'EX', 'E20', '5'), realManufacturer: 'Maker' }));
  const names = batchMotorNames(motors);
  expect(new Set(names.values()).size).toBe(2);
  expect(names.get('ex:one')).toBe('Maker (EX) E20 [ex:one]');
  expect(batchMotorNames([...motors].reverse())).toEqual(names);
});

it.each([true, false])('W1F r3 labels the installed Batch motor with a no-ignition abort: %s', async aborted => {
  const fly = flightRunner.flyLaunch;
  vi.spyOn(flightRunner, 'flyLaunch').mockImplementation(async (...args) => {
    const flight = await fly(...args);
    return { ...flight, result: { ...flight.result, branches: [],
      events: aborted ? [{ type: 'SIM_ABORT', time: 0, cause: 'NO_MOTORS_FIRED' }] : [] } };
  });
  const { rows } = await sweep(input(rocket(), { autoDelay: false, candidates: [entry('a', 'Acme', 'E20', '5')],
    assignedIgnitions: { mount: { event: 'launch', delay: 5 } },
  }), { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) });
  expect(rows[0]?.error).toBeUndefined();
  expect(rows[0]?.run?.batchMounts?.[0]?.role).toBe('candidate');
  expect(rows[0]?.run?.batchMounts?.[0]?.ignition).toBe(aborted ? 'never' : undefined);
  expect(rows[0]?.run?.flightConfig?.includes('(never ignites)')).toBe(aborted);
});

it('129 every batch candidate and split uses and records Maximum flight time', async () => {
  const tree = clusterRocket('4-ring');
  const split = splitClusterTree(tree, 'mount');
  expect(split).not.toBeNull();
  const spy = vi.spyOn(flightRunner, 'flyLaunch');
  const candidates = [entry('limit-a', 'Home', 'E20', '5'), entry('limit-b', 'Home', 'E22', '5')];
  const out = await sweep(input(tree, { candidates, splits: split ? [split] : [], autoDelay: false,
    launch: { ...DEFAULT_CONDITIONS, maxFlightTimeS: 1 } }), {
    fetchSpec: fetchFrom({ 'limit-a': curve('E20'), 'limit-b': curve('E22') }), nozzleFor: nozzles({}),
  });
  expect(out.rows.length).toBeGreaterThanOrEqual(2);
  expect(out.rows.some(row => row.combo)).toBe(true);
  for (const row of out.rows) {
    expect(row.error).toBeUndefined();
    expect(row.run?.maxFlightTimeS).toBe(1);
    expect(row.run?.totalFlightTime).toBeLessThan(2);
    expect(row.run?.simWarnings?.some(w => w.key === 'INCOMPLETE_FLIGHT')).toBe(true);
  }
  expect(spy).toHaveBeenCalled();
  for (const [, launch] of spy.mock.calls) expect(launch.simOptions.maxTime).toBe(1);
}, 60_000);

it('Round 5 reserves split-group names against kept design mounts on every disclosure surface', async () => {
  const tree = clusterRocket('4-ring');
  const body = tree.components[0]!.children![1]!;
  body.children!.find(m => m.id === 'mount')!.name = 'Cluster';
  body.children!.push({ type: 'innertube', id: 'side', name: 'Cluster (pair A)', length: 0.2,
    outerRadius: 0.0125, thickness: 0.0005, motorMount: true });
  const target = { ...MOUNT, motorCount: 4 };
  const mounts = [target, { ...MOUNT, id: 'side' }];
  const assignedMotors = { side: curve('E20') };
  const metadata = { side: { spec: assignedMotors.side, label: 'E20',
    ignition: { event: 'automatic' as const, delay: 0 }, meta: { label: '', manufacturer: 'Acme', motorId: 'a' } } };
  const out = await sweep(input(tree, { mounts, target, candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Bolt', 'E22', '5')],
    splits: [splitClusterTree(tree, 'mount')!], autoDelay: false, assignedMotors, assignedMountMotors: metadata,
    assignedMotorIds: { side: 'a' },
  }), { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({}) });
  expect(out.rows).toHaveLength(3);
  expect(batchMountDisclosure(tree, mounts, target, assignedMotors, metadata, { side: 'a' }, {}).text)
    .toContain('Cluster (pair A) keeps E20');
  for (const row of out.rows) {
    expect(row.error).toBeUndefined();
    const run = row.run!;
    expect(run.batchMounts!.find(m => m.role === 'kept')?.mountName).toBe('Cluster (pair A)');
    const candidateNames = row.combo ? ['Cluster (pair A) 2', 'Cluster (pair B)'] : ['Cluster'];
    expect(run.batchMounts!.filter(m => m.role === 'candidate').map(m => m.mountName)).toEqual(candidateNames);
    if (row.combo) expect(run.delayResolution!.mounts.filter(m => m.mountId !== 'side').map(m => m.mountName)).toEqual(candidateNames);
    expect(batchLoadoutText(run)).toContain('in Cluster (pair A)');
    expect(exportedMountCells(run)).toEqual([candidateNames.join('; '), 'E20 in Cluster (pair A)']);
    expect(runsToCsv([run])).toContain(`${candidateNames.join('; ')},E20 in Cluster (pair A)`);
  }
}, 60_000);

it('Round 5 discards an entire new record vector with an oversized resolved name', async () => {
  const tree = rocket({ sideMount: true });
  const candidate = entry('ex:oversized-round5', 'EX', 'K'.repeat(1_000_000), '5');
  const out = await sweep(input(tree, { candidates: [candidate], autoDelay: false }), {
    fetchSpec: fetchFrom({ [candidate.motorId]: curve('E20') }), nozzleFor: nozzles({}),
  });
  expect(out.rows[0]?.error).toBeUndefined();
  expect(out.rows[0]?.run).toBeDefined();
  expect(out.rows[0]?.run?.batchMounts).toBeUndefined();
}, 60_000);

it.each([{ diameter: 1001 }, { masses: [1e16] }])('J1 leaves a build-refused over-limit background motor off each row: %j', async invalid => {
  const out = await sweep(input(rocket({ sideMount: true }), { autoDelay: false,
    candidates: [entry('a', 'Acme', 'E20', '5')], assignedMotors: { side: { ...curve('Refused'), ...invalid } },
  }), { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) });
  expect(out.rows[0]?.error).toBeUndefined();
  expect(out.rows[0]?.run?.batchMounts?.find(m => m.mountId === 'side')?.role).toBe('empty');
  expect(out.rows[0]?.run?.comments).toContain('Build-refused mounts were left off');
}, 60_000);

it('Round 4 groups a legacy kept catalogue motor with the same swept motor', async () => {
  const candidate = entry('round7-delayed', 'Cesaroni', '381I224-15A', '5');
  vi.spyOn(motorDb, 'getCatalogue').mockReturnValue([candidate]);
  const spec = curve(candidate.designation);
  const out = await sweep(input(rocket({ sideMount: true }), { autoDelay: false, candidates: [candidate],
    assignedMotors: { side: spec }, assignedMountMotors: { side: {
      spec, label: '', meta: { label: '', manufacturer: candidate.manufacturerAbbrev }, ignition: { event: 'automatic', delay: 0 },
    } },
  }), { fetchSpec: fetchFrom({ [candidate.motorId]: spec }), nozzleFor: nozzles({}) });
  expect(out.rows[0]?.error).toBeUndefined();
  expect(out.rows[0]?.run?.batchMounts?.map(m => m.motor)).toEqual(['I224', 'I224']);
  expect(batchLoadoutText(out.rows[0]!.run!)).toBe('I224 in Motor mount 1, Motor mount 2');
  expect(runConfigurationLabel(out.rows[0]!.run!)).toBe('Batch \u00b7 I224 in Motor mount 1, Motor mount 2');
}, 60_000);

it.each([['M1780NT', 'M1780NT-PS'], ['K1499N', 'K1499N-PS']])(
  'distinguishes a plugged %s candidate from a kept finite-delay instance', async (designation, purchaseName) => {
    const candidate = entry('factory-plugged', 'AeroTech', designation, 'P');
    vi.spyOn(motorDb, 'getCatalogue').mockReturnValue([candidate]);
    const spec = curve(designation);
    const out = await sweep(input(rocket({ sideMount: true, deployEvent: 'apogee' }), {
      autoDelay: false, candidates: [candidate], assignedMotors: { side: spec },
      assignedMountMotors: { side: { spec, label: designation,
        meta: { label: designation, manufacturer: 'AeroTech', motorId: candidate.motorId },
        ignition: { event: 'automatic', delay: 0 } } },
    }), { fetchSpec: fetchFrom({ [candidate.motorId]: spec }), nozzleFor: nozzles({}) });
    expect(out.rows[0]?.error).toBeUndefined();
    const run = out.rows[0]!.run!;
    const keptName = `${designation} (Custom simulation, 5 s)`;
    expect(run.batchMounts?.map(m => m.motor)).toEqual([purchaseName, keptName]);
    expect(runConfigurationLabel(run)).toBe(`Batch \u00b7 ${purchaseName} in Motor mount 1; ${keptName} in Motor mount 2`);
    expect(exportedMountCells(run)).toEqual(['Motor mount 1', `${keptName} in Motor mount 2`]);
  }, 60_000);

it('Round 7 preserves typographic quotes in frozen records and both export columns', async () => {
  const tree = rocket({ sideMount: true });
  const mounts = motorMounts(tree);
  mounts[0]!.name = '3” MMT';
  mounts[1]!.name = '54mm “main” tube';
  const candidate = entry('round7-quotes', 'Home', '“Candidate”', '5');
  const spec = curve(candidate.designation);
  const out = await sweep(input(tree, { autoDelay: false, candidates: [candidate],
    assignedMotors: { side: curve('“Kept”') },
  }), { fetchSpec: fetchFrom({ [candidate.motorId]: spec }), nozzleFor: nozzles({}) });
  expect(out.rows[0]?.error).toBeUndefined();
  const run = out.rows[0]!.run!;
  expect(run.batchMounts?.map(m => [m.mountName, m.motor])).toEqual([
    ['3” MMT', '“Candidate”'], ['54mm “main” tube', '“Kept”'],
  ]);
  expect(batchLoadoutText(run)).toBe('“Candidate” in 3” MMT; “Kept” in 54mm “main” tube');
  expect(exportedMountCells(run)).toEqual(['3” MMT', '“Kept” in 54mm “main” tube']);
  expect(runsToCsv([run])).toContain('3” MMT,\u201cKept\u201d in 54mm “main” tube');
}, 60_000);

it('Round 4 records the uncatalogued candidate designation from the actual sweep', async () => {
  const candidate = entry('0123456789abcdef01234567', 'Uncatalogued', 'Candidate42', '5');
  expect(MOTOR_DB.some(m => m.motorId === candidate.motorId)).toBe(false);
  const out = await sweep(input(rocket({ sideMount: true }), { autoDelay: false, candidates: [candidate] }), {
    fetchSpec: fetchFrom({ [candidate.motorId]: curve(candidate.designation) }), nozzleFor: nozzles({}),
  });
  expect(out.rows[0]?.error).toBeUndefined();
  expect(out.rows[0]?.run?.batchMounts?.find(m => m.role === 'candidate')?.motor).toBe(candidate.designation);
}, 60_000);

it('Round 3 freezes design numbering for ordinary rows, split groups and the picker', async () => {
  const tree = clusterRocket('4-ring');
  const body = tree.components[0]!.children![1]!;
  body.children!.find(m => m.id === 'mount')!.name = 'Inner Tube';
  for (const id of ['side', 'side2']) body.children!.push({ type: 'innertube', id, name: 'Inner Tube', length: 0.2,
    outerRadius: 0.0125, thickness: 0.0005, motorMount: true });
  const target = { ...MOUNT, motorCount: 4 };
  const mounts = [target, { ...MOUNT, id: 'side' }, { ...MOUNT, id: 'side2' }];
  const assignedMotors = { side: curve('E20'), side2: curve('E20') };
  const metadata = Object.fromEntries(['side', 'side2'].map(id => [id, {
    spec: assignedMotors[id as keyof typeof assignedMotors], label: 'E20', ignition: { event: 'automatic' as const, delay: 0 },
    meta: { label: '', manufacturer: 'Acme', motorId: 'a' },
  }]));
  const out = await sweep(input(tree, { mounts, target, candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Bolt', 'E22', '5')],
    splits: [splitClusterTree(tree, 'mount')!], autoDelay: false, assignedMotors, assignedMountMotors: metadata,
    assignedMotorIds: { side: 'a', side2: 'a' },
  }), { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({}) });
  expect(out.rows).toHaveLength(3);
  for (const row of out.rows) {
    expect(row.error).toBeUndefined();
    expect(row.run!.batchMounts!.filter(m => m.role === 'kept').map(m => m.mountName)).toEqual(['Inner Tube 2', 'Inner Tube 3']);
    expect(row.run!.batchMounts!.filter(m => m.role === 'candidate').map(m => m.mountName))
      .toEqual(row.combo ? ['Inner Tube 1 (pair A)', 'Inner Tube 1 (pair B)'] : ['Inner Tube 1']);
  }
  expect(batchMountDisclosure(tree, mounts, target, assignedMotors, metadata, { side: 'a', side2: 'a' }, {}).text)
    .toContain('Inner Tube 2 and Inner Tube 3 keep E20');
  expect(batchLoadoutText(out.rows[0]!.run!)).toBe('E20 ×4 in Inner Tube 1, ×1 in Inner Tube 2, ×1 in Inner Tube 3');
}, 60_000);

it('Round 3 names both roles together and never exports the imported real maker', async () => {
  const tree = rocket({ sideMount: true });
  const candidates = [entry('a', 'Acme', 'E20', '5'), entry('b', 'Bolt', 'E20', '5'),
    { ...entry('ex:round3', 'EX', 'E22', '5'), realManufacturer: 'Private maker' }];
  const out = await sweep(input(tree, { candidates, autoDelay: false,
    assignedMotors: { side: curve('E20') }, assignedMotorIds: { side: 'a' },
    assignedMountMotors: { side: { spec: curve('E20'), label: 'E20', ignition: { event: 'automatic', delay: 0 },
      meta: { label: '', manufacturer: 'Acme', motorId: 'a' } } },
  }), { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E20'), 'ex:round3': curve('E22') }), nozzleFor: nozzles({}) });
  expect(out.rows).toHaveLength(3);
  for (const row of out.rows) expect(row.error).toBeUndefined();
  expect(out.rows.map(row => row.run!.batchMounts!.map(m => m.motor))).toEqual([
    ['E20', 'E20'], ['Bolt E20', 'Acme E20'], ['E22', 'E20'],
  ]);
  expect(JSON.stringify(out.rows.map(row => row.run!.batchMounts))).not.toContain('Private maker');
}, 60_000);

it('records actual ordinary and mixed loadouts in tree order, including kept-never and empty mounts', async () => {
  const tree = clusterRocket('4-ring');
  const body = tree.components[0]!.children![1]!;
  body.children!.push({ type: 'innertube', id: 'side', name: 'Other mount', length: 0.2,
    outerRadius: 0.0125, thickness: 0.0005, motorMount: true },
  { type: 'innertube', id: 'empty', name: 'Empty mount', length: 0.2,
    outerRadius: 0.0125, thickness: 0.0005, motorMount: true });
  const target = { ...MOUNT, label: 'Picker label (⌀ 24 mm ×4)', motorCount: 4 };
  const split = splitClusterTree(tree, 'mount')!;
  const out = await sweep(input(tree, { target, mounts: [target, { ...MOUNT, id: 'side', label: 'Other mount' }],
    candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Bolt', 'E22', '5')], splits: [split], autoDelay: false,
    assignedMotors: { side: curve('Side') }, assignedIgnitions: { side: { event: 'never', delay: 0 } },
  }), { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22', 1.1) }), nozzleFor: nozzles({}) });
  expect(out.rows).toHaveLength(3);
  for (const row of out.rows) {
    expect(row.error).toBeUndefined();
    const records = row.run!.batchMounts!;
    expect(records.map(m => m.mountId)).toEqual(motorMounts(row.combo ? split.tree : tree).map(m => m.id));
    expect(records.find(m => m.mountId === 'side')).toEqual({ mountId: 'side', mountName: 'Other mount',
      mountPath: 'mp1:stage[0]/bodytube[0]/innertube[1]', role: 'kept', motor: 'Side', count: 1, ignition: 'never' });
    expect(records.find(m => m.mountId === 'empty')).toEqual({ mountId: 'empty', mountName: 'Empty mount',
      mountPath: 'mp1:stage[0]/bodytube[0]/innertube[2]', role: 'empty', motor: null, count: 1 });
    const candidates = records.filter(m => m.role === 'candidate');
    if (!row.combo) expect(candidates[0]?.mountName).not.toContain('Picker label');
    expect(candidates.map(m => [m.motor, m.count])).toEqual(row.combo ? [['E20', 2], ['E22', 2]] : [[row.entry.designation, 4]]);
  }
}, 60_000);

it('does not claim a background motor with a refused ignition event was kept', async () => {
  const tree = rocket({ sideMount: true });
  const out = await sweep(input(tree, { autoDelay: false, candidates: [entry('a', 'Acme', 'E20', '5')],
    assignedMotors: { side: curve('Refused') },
    assignedIgnitions: { side: { event: 'bogus' as never, delay: 0 } },
  }), { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) });
  expect(out.rows[0]?.error).toBeUndefined();
  expect(out.rows[0]?.run?.batchMounts?.find(m => m.mountId === 'side')).toMatchObject({ role: 'empty', motor: null });
}, 60_000);

it('row 127 warns from each candidate loadout and Danger fails Batch acceptance', async () => {
  const tree = rocket({ sideMount: true });
  Object.assign(motorMounts(tree).find(m => m.id === 'mount')!, { radialPosition: 0.01, radialDirection: 0 });
  Object.assign(motorMounts(tree).find(m => m.id === 'side')!, { radialPosition: 0.01, radialDirection: Math.PI });
  const out = await sweep(input(tree, { autoDelay: false,
    mounts: [MOUNT, { ...MOUNT, id: 'side' }], assignedMotors: { side: curve('Other') },
    candidates: [entry('matched', 'Acme', 'Matched', '5'), entry('strong', 'Acme', 'Stronger', '5')],
  }), { fetchSpec: fetchFrom({ matched: curve('Matched'), strong: curve('Stronger', 2) }), nozzleFor: nozzles({}) });
  expect(out.rows).toHaveLength(2);
  const matched = out.rows.find(r => r.entry.motorId === 'matched')!.run!;
  const strong = out.rows.find(r => r.entry.motorId === 'strong')!.run!;
  expect(matched).toBeDefined(); expect(strong).toBeDefined();
  expect(matched.simWarnings?.some(w => w.key.startsWith('ASYMMETRIC_THRUST_')) ?? false).toBe(false);
  expect(strong.simWarnings?.map(w => w.key)).toContain('ASYMMETRIC_THRUST_DANGER');
  const criteria = { minRodExit: null, minThrustToWeight: null, minApogee: null, maxApogee: null,
    autoDelay: false, includeOOP: false, manufacturers: [], classes: [], impulse: [] };
  expect(gradeBatchRun(strong, criteria)).toContain('danger');
  expect(gradeBatchRun({ ...strong, simWarnings: [], comments: '', commentLevels: [] }, criteria)).not.toContain('danger');
}, 60_000);
it.each(['toString', 'constructor', '__proto__'])('flies a loaded legacy sibling without inherited motor metadata: %s', async id => {
  const tree = rocket({ sideMount: true });
  tree.components[0]!.children![1]!.children!.find(n => n.id === 'side')!.id = id;
  const out = await sweep(input(tree, { mounts: [MOUNT, { ...MOUNT, id }],
    assignedMotors: { [id]: curve('E20') },
    assignedMotorIds: { [id]: undefined },
    candidates: [entry('a', 'Acme', 'E20', '5')], autoDelay: false }),
    { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: async motorId => motorId === 'a' ? {
      motorId, designation: 'E20', manufacturer: 'Acme', exitDiameterM: 0.012, confidence: 'high', drawings: [],
    } : null });
  expect(out.rows).toHaveLength(1);
  expect(out.rows[0]?.error).toBeUndefined();
  expect(out.rows[0]?.run).toBeDefined();
  // J1 S7a-3: an installed ID-less motor has an unknown exit; a partial sum is unsafe.
  expect(out.rows[0]?.run?.nozzleStages).toBeUndefined();
});
it.each(['constructor', 'toString', '__proto__'])('ignores an unloaded sibling id %s when looking up nozzle exits', async id => {
  const tree = rocket({ sideMount: true });
  tree.components[0]!.children![1]!.children!.find(n => n.id === 'side')!.id = id;
  const requested: unknown[] = [];
  const out = await sweep(input(tree, { mounts: [MOUNT, { ...MOUNT, id }], candidates: [entry('a', 'Acme', 'E20', '5')], autoDelay: false }),
    { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: async motorId => { requested.push(motorId); return null; } });
  expect(out.rows).toHaveLength(1);
  expect(requested.every(value => typeof value === 'string')).toBe(true);
});

it.each(['constructor', 'toString', '__proto__'])('sweeps beside legacy motor %s without inherited IDs or ignition', async id => {
  const tree = rocket({ sideMount: true });
  motorMounts(tree).find(m => m.id === 'side')!.id = id;
  const requested: unknown[] = [];
  const result = await sweep(input(tree, { autoDelay: false, candidates: [entry('a', 'Acme', 'E20', '5')],
    mounts: [MOUNT, { ...MOUNT, id }], assignedMotors: { [id]: curve('Side') },
  }), { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: async motorId => {
    requested.push(motorId);
    if (motorId !== undefined && typeof motorId !== 'string') throw new Error('Non-string motor ID');
    return null;
  } });
  expect(requested.every(v => v === undefined || typeof v === 'string')).toBe(true);
  expect(result.rows).toHaveLength(1);
  expect(result.rows[0]!.error).toBeUndefined();
  expect(result.rows[0]!.run!.delayResolution!.mounts.map(m => m.mountId)).toContain(id);
});

it('bundle metadata freezes scalar weather before single and mixed batch flights without changing their numbers', async () => {
  const tree = clusterRocket('4-ring');
  const target = { ...MOUNT, motorCount: 4 };
  const launch = { ...DEFAULT_CONDITIONS, latitudeDeg: 61.234567, longitudeDeg: -149.765432,
    temperatureC: 12, pressureHPa: 1000, windAverage: 4 };
  const weather: WeatherSnapshot = {
    v: 1, provider: 'open-meteo', endpoint: 'forecast', model: 'best_match',
    place: { label: '61.234567, -149.765432', latitudeDeg: 61.234567, longitudeDeg: -149.765432, method: 'coordinates' },
    grid: { latitudeDeg: 61.2, longitudeDeg: -149.7 }, demElevationM: 100, forAltitudeM: 100,
    timezone: 'America/Anchorage', validUnix: 1700000000, retrievedAt: '2026-10-13T00:00:00Z',
    fetched: { temperatureC: 12, pressureHPa: 1000, windSpeedMs: 4, windGustMs: 7, windFromDeg: 20 },
    applied: { temperatureC: 12, pressureHPa: 1000, windAverage: 4 },
    before: { temperatureC: null, pressureHPa: null, windAverage: 0 },
  };
  const expected = structuredClone(weather);
  const baseline = input(tree, { model: 'eb', autoDelay: false, launch, target, mounts: [target],
    splits: [splitClusterTree(tree, 'mount')!],
    candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')] });
  const deps = { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({}) };
  const plain = await sweep(baseline, deps);
  const withWeather = await sweep({ ...baseline, weatherSnapshot: weather }, { ...deps,
    fetchSpec: async (...args) => {
      // Edits after the sweep starts must not rewrite either pass's receipt.
      weather.fetched.windSpeedMs = 99;
      weather.applied.temperatureC = 99;
      weather.before.windAverage = 99;
      weather.place.label = 'Changed during sweep';
      return deps.fetchSpec(...args);
    },
  });
  expect(withWeather.rows).toHaveLength(3);
  expect(withWeather.rows.map(row => row.combo)).toEqual([false, false, true]);
  for (const [i, row] of withWeather.rows.entries()) {
    expect(row.error).toBeUndefined();
    const run = row.run!;
    expect(run.exportContext?.weather).toEqual(expected);
    expect(run.exportContext?.launch).toEqual(launch);
    expect(run.windLevels).toBeUndefined();
    expect(plain.rows[i]!.run!.exportContext?.weather).toBeNull();
    // Same kernel/runtime/inputs: metadata must not move even the last bit.
    expect(run.maxAltitude).toBe(plain.rows[i]!.run!.maxAltitude);
    expect(run.maxVelocity).toBe(plain.rows[i]!.run!.maxVelocity);
    expect(run.conditionsKey).toBe(plain.rows[i]!.run!.conditionsKey);
    for (const includeCoordinates of [false, true]) {
      const files = unzipSync(buildFlightDataBundle({ design: { name: tree.name!, tree, launch }, run,
        changedSince: [], includeCoordinates,
        measurements: { altimeterType: '', apogeeM: null, maxVelocityMs: null, liftoffMassKg: null, notes: '' },
      }).bytes);
      const context = JSON.parse(strFromU8(files['launch-and-weather.json']!));
      expect(context.weather.fetched.windSpeedMs).toBe(4);
      expect(context.weather.applied.temperatureC).toBe(12);
      expect(context.weather.before.windAverage).toBe(0);
      expect(JSON.parse(strFromU8(files['manifest.json']!)).weatherCredit.source.href).toBe('https://open-meteo.com/');
      if (includeCoordinates) expect(context.weather).toEqual(expected);
      else {
        expect(context.weather.place).toBeUndefined();
        expect(context.weather.grid).toBeUndefined();
        const all = Object.values(files).map(file => strFromU8(file)).join('\n');
        expect(all).not.toContain('61.234567');
        expect(all).not.toContain('-149.765432');
      }
    }
  }
}, 30_000);

it('N003 Batch and Launch name the same kept custom setting in the recovery caution', async () => {
  const motor = labelMotor('F25W', 'AeroTech');
  const tree = rocket({ sideMount: true, deployEvent: 'ejection' });
  findNode(tree, 'side')!['maxMotorLength'] = 0.06;
  const mountMotor = (delay: number): MountMotor => ({
    spec: { ...curve(motor.designation), ejectionDelay: delay },
    label: motor.designation,
    meta: { label: motor.designation, motorId: motor.motorId, manufacturer: motor.manufacturerAbbrev },
    ignition: { event: 'automatic', delay: 0 },
  });
  const side = mountMotor(0);
  const { rows } = await sweep(input(tree, {
    candidates: [{ ...motor, batchDelay: 6 }], autoDelay: false, model: 'eb',
    mounts: [MOUNT, { ...MOUNT, id: 'side', label: 'Side' }], assignedMountMotors: { side },
    assignedMotors: { side: side.spec }, assignedMotorIds: { side: motor.motorId },
  }), { fetchSpec: fetchFrom({ [motor.motorId]: side.spec }), nozzleFor: nozzles({}) });
  expect(rows).toHaveLength(1);
  expect(rows[0]?.error).toBeUndefined();
  const batch = rows[0]!.run!;
  const { run: launch } = await simulateDesign(designState(tree, { mount: mountMotor(6), side }), {
    aero: { aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false }, publishedExit: () => null, yieldToUi: noYield,
  });
  const cautions = (run: typeof batch) => commentsOf(run).filter(note => note.text.includes('zero-second'))
    .map(note => ({ ...note, text: note.text.slice(`${run.flightConfig} — `.length) }));
  expect(cautions(launch)).toEqual([{ level: 'caution', text: expect.stringContaining(
    'F25W (Custom simulation, 0 s): Configuration caution: This motor\'s zero-second delay',
  ) }]);
  expect(cautions(batch)).toEqual(cautions(launch));
  for (const run of [batch, launch]) {
    expect(run.simWarnings).toContainEqual(expect.objectContaining({
      key: 'MOTOR_TOO_LONG', sources: [expect.anything(), { name: 'F25W' }],
    }));
  }
}, 30_000);

it('N003 mixed zero-delay rows keep the recovery caution for both temporary group mounts', async () => {
  const tree = clusterRocket('4-ring', 'ejection');
  const split = splitClusterTree(tree, 'mount')!;
  const custom = { ...labelMotor('F25W', 'AeroTech'), batchDelay: 0 };
  const { rows } = await sweep(input(tree, { autoDelay: false, splits: [split],
    candidates: [custom, entry('b', 'Acme', 'E22', '0')], units: IMPERIAL_UNITS,
    advisoryLimits: { maxAirspeedMs: uiToSi('velocity', 'ft/s', 1) },
  }), { fetchSpec: fetchFrom({ [custom.motorId]: curve(custom.designation), b: curve('E22') }),
    nozzleFor: nozzles({ [custom.motorId]: 0.005, b: 0.006 }) });
  expect(rows).toHaveLength(3);
  for (const row of rows) {
    expect(row.error).toBeUndefined();
    expect(row.run!.comments).toContain('1 ft/s (0.3 m/s)');
    const notes = commentsOf(row.run!).filter(c => c.text.includes('zero-second'));
    expect(notes).toHaveLength(row.combo ? 2 : 1);
    expect(notes.every(c => c.level === 'caution' && c.text.includes('Main'))).toBe(true);
    if (row.combo) {
      expect(row.run!.delayResolution!.mounts.every(m => m.mountName.includes('Mount') || m.mountName.includes('mount'))).toBe(true);
      expect(notes.some(c => c.text.includes(' — F25W (Custom simulation, 0 s): Configuration caution:'))).toBe(true);
      expect(notes.some(c => c.text.includes(' — E22'))).toBe(true);
    }
  }
}, 30_000);

it('W2-WARN freezes advisory limits on single and mixed rows without changing their flight numbers', async () => {
  const tree = clusterRocket('4-ring');
  const split = splitClusterTree(tree, 'mount')!;
  const baseline = input(tree, { autoDelay: false, splits: [split],
    candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')] });
  const deps = { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({}) };
  const plain = await sweep(baseline, deps);
  const limits = { maxMach: 0.001 };
  const advised = await sweep({ ...baseline, advisoryLimits: limits }, deps);
  limits.maxMach = 99;
  expect(advised.rows).toHaveLength(3);
  for (const [i, row] of advised.rows.entries()) {
    expect(row.run?.advisoryLimits).toEqual({ maxMach: 0.001 });
    expect(row.run?.comments).toContain('your maximum');
    // Same runtime and same inputs: advisory data must not move even the last bit.
    expect(row.run?.maxAltitude).toBe(plain.rows[i]?.run?.maxAltitude);
    expect(row.run?.maxVelocity).toBe(plain.rows[i]?.run?.maxVelocity);
  }
}, 30_000);

it('RES-1 freezes overrides while recording flown loadouts on single and mixed batch rows', async () => {
  const tree = clusterRocket('4-ring');
  const split = splitClusterTree(tree, 'mount')!;
  const configuration: NonNullable<BatchSweepInput['configuration']> = {
    flightConfig: 'Club base', flightConfigId: 'club', flightOverrides: [{ family: 'recovery', kind: 'parachute', partName: 'Main',
      flies: { deployEvent: 'ejection', deployAltitude: 0, deployDelay: 0 },
      own: { deployEvent: 'apogee', deployAltitude: 0, deployDelay: 0 } }],
  };
  const expected = structuredClone(configuration);
  const { rows } = await sweep(input(tree, { configuration, autoDelay: false, splits: [split],
    candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')],
  }), { fetchSpec: async (motor, delay) => {
    configuration.flightConfig = 'Renamed during sweep';
    configuration.flightOverrides![0]!.partName = 'Renamed part';
    return { ...curve(motor.designation), ejectionDelay: delay };
  }, nozzleFor: nozzles({}) });
  expect(rows).toHaveLength(3);
  expect(rows.some(r => r.combo)).toBe(true);
  for (const row of rows) {
    expect(row.run).toMatchObject({ flightOverrides: expected.flightOverrides, batch: true });
    expect(row.run!.flightConfigId).toBeUndefined();
    expect(row.run!.flightConfig).not.toContain('Club base');
    expect(row.run!.flightConfig).not.toContain('Renamed');
  }
}, 30_000);

it('S7a-5: the live combo probe uses split mounts and drops the replaced motor', async () => {
  const tree = clusterRocket('4-ring');
  const split = splitClusterTree(tree, 'mount')!;
  const target = { ...MOUNT, motorCount: 4 };
  const slow = { ...curve('E20'), times: curve('E20').times.map((t) => t * 4.5) };
  const flights = vi.spyOn(OrkRocket.prototype, 'simulate');
  let atComboStart = -1;
  const out = await runBatchSweep(input(tree, {
    model: 'auto', autoDelay: false, mounts: [target], target, splits: [split],
    candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')],
    assignedMotors: { mount: { ...slow, times: [0, 15, 30], thrusts: [0, 10, 0], masses: [0.07, 0.05, 0.03] } },
  }), {
    signal: new AbortController().signal,
    onProgress: (p) => { if (p.done === 2) atComboStart = flights.mock.calls.length; },
  }, { fetchSpec: fetchFrom({ a: slow, b: { ...slow, designation: 'E22' } }), nozzleFor: nozzles({}), yieldToUi: noYield });
  expect(out.rows).toHaveLength(3);
  expect(out.rows.map((r) => r.error)).toEqual([undefined, undefined, undefined]);
  expect(atComboStart).toBeGreaterThan(0);
  // A 9 s synthetic burn plus the 3 s probe margin; no exact kernel float.
  expect(flights.mock.calls[atComboStart]![0]!.maxTime).toBe(12);
}, 30_000);

it('S7a-1 keeps explicit nozzle OFF for the loaded candidate only', async () => {
  const { rows } = await sweep(input(rocket({ nozzleExitDiameter: 0 }), {
    candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')],
    assignedMotorIds: { mount: 'a' }, autoDelay: false,
  }), { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({ a: 0.01, b: 0.012 }) });
  expect(rows[0]?.error).toBeUndefined();
  expect(rows[0]?.exitM).toBe(0);
  expect(rows[0]?.run).toBeDefined();
  expect(rows[0]?.run?.nozzleStages).toBeUndefined();
  expect(rows[1]?.exitM).toBeCloseTo(0.012, 12);
}, 30_000);

it('rail-needed sweep timing control: three fixed-delay motors, one flight each', async () => {
  const inp = input(rocket(), {
    candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5'), entry('c', 'Acme', 'E24', '5')],
    autoDelay: false,
    launch: { ...DEFAULT_CONDITIONS, launchRodLengthM: 3 },
  });
  const flights = vi.spyOn(OrkRocket.prototype, 'simulate');
  const diagnostics = vi.spyOn(OrkRocket.prototype, 'aeroDiagnostics');
  const start = performance.now();
  const result = await sweep(inp, {
    fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22', 1.1), c: curve('E24', 1.2) }),
    nozzleFor: nozzles({}),
  });
  console.log(`Rail-needed sweep: ${(performance.now() - start).toFixed(1)} ms; ${flights.mock.calls.length} flights`);
  expect(result.rows).toHaveLength(3);
  expect(result.rows.every((r) => r.run && !r.error)).toBe(true);
  expect(flights).toHaveBeenCalledTimes(3);
  expect(diagnostics).not.toHaveBeenCalled();
  expect(result.rows.map(row => row.run?.windAngleReserve)).toEqual([undefined, undefined, undefined]);
  expect(runsToTable(result.rows.map(row => row.run!)).rows.map(row => row.slice(-4)))
    .toEqual(Array.from({ length: 3 }, () => ['', '', '', '']));
}, 30000);

describe('per-mount policy plumbing', () => {
  it('S7a-b1 retains a Never motor on Auto without probing its delay', async () => {
    const tree = rocket({ sideMount: true });
    const { rows } = await sweep(input(tree, {
      autoDelay: false, candidates: [entry('a', 'Acme', 'E20', '5')],
      mounts: [MOUNT, { ...MOUNT, id: 'side', label: 'Side' }],
      assignedMotors: { side: curve('E22') }, assignedAutoDelays: { side: true },
      assignedIgnitions: { side: { event: 'never', delay: 0 } },
    }), { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) });
    expect(rows[0]?.run?.delayResolution).toMatchObject({ probes: 0 });
    expect(rows[0]?.run?.batchMounts?.find(m => m.mountId === 'side')).toMatchObject({ role: 'kept', ignition: 'never' });
  }, 60_000);

  function fakeTelemetry() {
    const baseline = OrkRocket.buildTree(engineTree(rocket()));
    baseline.setMotorById('mount', curve('E20'));
    const normal = baseline.simulate(kernelSimOptions(DEFAULT_CONDITIONS));
    const installed = new Map<OrkRocket, Map<string, MotorSpec>>();
    const vectors: Record<string, number>[] = [];
    const realWrite = OrkRocket.prototype.setMotorById;
    vi.spyOn(OrkRocket.prototype, 'setMotorById').mockImplementation(function (this: OrkRocket, id, spec) {
      const state = installed.get(this) ?? new Map<string, MotorSpec>();
      state.set(id, spec); installed.set(this, state);
      return realWrite.call(this, id, spec);
    });
    let refused = false;
    vi.spyOn(OrkRocket.prototype, 'simulate').mockImplementation(function (this: OrkRocket, o) {
      const state = installed.get(this)!;
      if (o?.delayProbe) {
        vectors.push(Object.fromEntries([...state].map(([id, spec]) => [id, spec.ejectionDelay])));
        const p = probeFlight([...state.keys()]);
        if (refused) delete p.delayProbe;
        return p;
      }
      return normal;
    });
    return { vectors, refuse: (value: boolean) => { refused = value; } };
  }

  it.each([0, 600])('J1 throttles growing table snapshots including %s ms flights', async elapsed => {
    fakeTelemetry();
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => { now += elapsed; return now; });
    const candidates = Array.from({ length: 12 }, (_, i) => entry(`m${i}`, 'Acme', `E${20 + i}`, '5'));
    const onRows = vi.fn();
    const result = await runBatchSweep(input(rocket(), { candidates, autoDelay: false }),
      { signal: new AbortController().signal, onRows }, { fetchSpec: async (_e, delay) => ({ ...curve('E20'), ejectionDelay: delay }),
        nozzleFor: nozzles({}), yieldToUi: noYield });
    expect(result.rows).toHaveLength(12);
    expect(onRows.mock.calls.length).toBeLessThanOrEqual(4);
    expect(onRows.mock.calls.at(-1)?.[0]).toEqual(result.rows);
  }, 30_000);

  it('carries background Auto, resets each row and leaves plugged neighbours alone', async () => {
    const { vectors } = fakeTelemetry();
    const cands = [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')];
    const inp = input(rocket({ sideMount: true }), { candidates: cands, autoDelay: false,
      assignedMotors: { side: { ...curve('background'), ejectionDelay: 0 } }, assignedAutoDelays: { side: true },
      mounts: [MOUNT, { ...MOUNT, id: 'side', label: 'Side' }],
    });
    const { rows } = await sweep(inp, { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({}) });
    expect(rows.every((r) => r.run)).toBe(true);
    expect(vectors.map((v) => v['side'])).toEqual([0, 10, 0, 10]);
    expect(rows[1]!.run!.delayResolution!.mounts.find((m) => m.mountId === 'side')!.flownDelay).toBe(10);
    expect(vectors.every((v) => v['mount'] === 5)).toBe(true);
    const plugged = await sweep({ ...inp, candidates: [cands[0]!], assignedAutoDelays: {},
      assignedMotors: { side: { ...curve('background'), ejectionDelay: Infinity } } },
    { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) });
    expect(plugged.rows[0]!.run!.delayResolution!.mounts.find((m) => m.mountId === 'side')!.flownDelay).toBe('plugged');
  });

  it('solves a no-listed-delay leg in a mixed combination while its fixed leg stays fixed', async () => {
    fakeTelemetry();
    const t = clusterRocket('4-ring'); const split = splitClusterTree(t, 'mount')!;
    const cands = [entry('a', 'Acme', 'E20', ''), entry('b', 'Acme', 'E22', '5')];
    const { rows } = await sweep(input(t, { candidates: cands, splits: [split], autoDelay: false }),
      { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({}) });
    const records = rows.find((r) => r.combo)!.run!.delayResolution!.mounts;
    expect(records.map((m) => m.mode).sort()).toEqual(['auto', 'manual']);
    expect(records.find((m) => m.mode === 'manual')!.flownDelay).toBe(5);
    expect(records.find((m) => m.mode === 'auto')!.status).toBe('resolved');
  });

  it('records a named failed row and continues to the next candidate', async () => {
    const telemetry = fakeTelemetry(); telemetry.refuse(true);
    const cands = [entry('a', 'Acme', 'E20', ''), entry('b', 'Acme', 'E22', '')];
    const rows = await runBatchSweep(input(rocket(), { candidates: cands }), {
      signal: new AbortController().signal, onRows: () => telemetry.refuse(false),
    }, { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({}), yieldToUi: noYield });
    expect(rows.rows[0]!.error).toMatch(/Motor mount.*telemetry/);
    expect(rows.rows[0]!.run).toBeUndefined(); expect(rows.rows[1]!.run).toBeDefined();
  });

  /**
   * WHICH FLIGHTS SEARCH FOR THEIR DELAY (review of the batch cap,
   * 2026-10-01). The dialog's estimate prices a flight that runs the delay
   * solver at several times one at a fixed delay, and "optimal delay per
   * motor" unticked does not mean that no flight searches. batchSolverFlights
   * counts them by rule; these fly the sweep and count them from each run's
   * own delay record.
   */
  describe('batchSolverFlights', () => {
    // One motor that lists no delay, two sold plugged only and one with a
    // delay: every case, alone and in each of the six 2+2 pairs.
    const cands = [
      entry('nd', 'Acme', 'E20', ''), entry('p1', 'Acme', 'E21', 'P'), entry('p2', 'Acme', 'E22', 'P'),
      entry('f', 'Acme', 'E23', '5'),
    ];
    const specs = { nd: curve('E20'), p1: curve('E21'), p2: curve('E22'), f: curve('E23') };
    const searched = (rows: readonly BatchRow[]) =>
      rows.filter((r) => r.run!.delayResolution!.mounts.some((m) => m.mode === 'auto')).length;

    it.each([false, true])('i1 matches an entirely unlit sweep with autoDelay %s', async autoDelay => {
      fakeTelemetry();
      const t = rocket();
      const { rows } = await sweep(input(t, { candidates: cands, autoDelay,
        assignedIgnitions: { mount: { event: 'never', delay: 0 } } }),
      { fetchSpec: fetchFrom(specs), nozzleFor: nozzles({}) });
      expect(rows).toHaveLength(cands.length);
      expect(rows.every(r => r.run)).toBe(true);
      expect(searched(rows)).toBe(0);
      expect(batchSolverFlights({ candidates: cands, groups: [], autoDelay,
        deploysOnCharge: true, othersAuto: false, targetsCanIgnite: false })).toBe(0);
      expect(batchSolverFlights({ candidates: cands, groups: [], autoDelay,
        deploysOnCharge: true, othersAuto: true, targetsCanIgnite: false })).toBe(cands.length);
    }, 30_000);

    it.each([
      ['waits for the motor’s charge', 'ejection', 7],
      ['deploys at apogee', 'apogee', 4],
    ])('counts the flights an unticked sweep searches, when the recovery %s', async (_, deployEvent, expected) => {
      fakeTelemetry();
      const t = clusterRocket('4-ring', deployEvent); const split = splitClusterTree(t, 'mount')!;
      const { rows } = await sweep(input(t, { candidates: cands, splits: [split], autoDelay: false }),
        { fetchSpec: fetchFrom(specs), nozzleFor: nozzles({}) });
      expect(rows.every((r) => r.run)).toBe(true);
      expect(rows).toHaveLength(4 + 6);
      expect(searched(rows)).toBe(expected);
      expect(batchSolverFlights({
        candidates: cands, groups: [split.mountIds.length], autoDelay: false,
        deploysOnCharge: deploysOnEjectionCharge(t), othersAuto: false,
      })).toBe(expected);
    });

    it('counts every flight when the box is ticked, or another mount’s motor is on Auto', async () => {
      fakeTelemetry();
      const t = rocket({ sideMount: true });
      const base = input(t, { candidates: cands, mounts: [MOUNT, { ...MOUNT, id: 'side', label: 'Side' }] });
      const deps = { fetchSpec: fetchFrom(specs), nozzleFor: nozzles({}) };
      const ticked = await sweep(base, deps);
      expect(searched(ticked.rows)).toBe(4);
      expect(batchSolverFlights({ candidates: cands, groups: [], autoDelay: true, deploysOnCharge: true, othersAuto: false }))
        .toBe(4);
      const beside = await sweep({ ...base, autoDelay: false,
        assignedMotors: { side: { ...curve('background'), ejectionDelay: 0 } }, assignedAutoDelays: { side: true } }, deps);
      expect(searched(beside.rows)).toBe(4);
      expect(batchSolverFlights({ candidates: cands, groups: [], autoDelay: false, deploysOnCharge: true, othersAuto: true }))
        .toBe(4);
    });
  });
});

it('r2 hands the built recovery snapshot to both Batch report producers', async () => {
  const tree = clusterRocket('4-ring', 'never');
  const split = splitClusterTree(tree, 'mount')!;
  const report = vi.spyOn(simReport, 'buildSimRun');
  const { rows } = await sweep(input(tree, { autoDelay: false, splits: [split],
    candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')],
  }), { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({}) });
  expect(rows.map(r => r.combo)).toEqual([false, false, true]);
  expect(report.mock.calls).toHaveLength(3);
  for (const [args] of report.mock.calls) {
    expect(args.flownRecovery).toEqual([expect.objectContaining({ id: 'chute', deployEvent: 'never', cd: 0.8 })]);
  }
}, 30000);

const verifiedGliderWithCurve = MOTOR_DB.find((m) => m.manufacturerAbbrev === 'AeroTech' && m.designation === 'F13-RCT');

it.skipIf(!verifiedGliderWithCurve)('Batch builds the switched recovery tree and keeps the verified F13-RCT plugged', async () => {
  const config = (deployEvent: string, deployAltitude = 200) => ({
    motors: {}, deployments: { chute: { deployEvent, deployAltitude, deployDelay: 0 } }, separations: {},
  });
  const base = rocket();
  const ejection = resolveFlightState(base, [], null, config('ejection'), {}).tree;
  const back = resolveFlightState(base, [], null, config('altitude', 50), {}).tree;
  const f13 = verifiedGliderWithCurve!;
  for (const [tree, charge] of [[ejection, true], [back, false]] as const) {
    expect(deploysOnEjectionCharge(tree)).toBe(charge);
    const inp = input(tree, { candidates: [f13], autoDelay: false });
    const build = vi.spyOn(OrkRocket, 'buildTree');
    const result = await sweep(inp, { fetchSpec: fetchMotorSpec, nozzleFor: nozzles({}) });
    expect(result.rows[0]!.error).toBeUndefined();
    expect(result.rows[0]!.optimumForPlugged).toBeUndefined();
    expect(result.rows[0]!.run!.delayS).toBe(Infinity);
    expect(build.mock.calls.length).toBeGreaterThan(0);
    for (const [builtTree] of build.mock.calls) {
      expect(JSON.stringify(builtTree)).toContain(`"deployEvent":"${charge ? 'ejection' : 'altitude'}"`);
    }
    build.mockRestore();
  }
  // Flies real kernel flights, now through the per-mount Auto solver's probes as
  // well: CI's Node 22 is slower than a laptop, and 5 s timed out (the v0.143
  // K9 tests' lesson, b82402c).
}, 60_000);

it('the shipped engine deploys at the switched altitude or delayed charge', () => {
  const base = rocket();
  for (const [deployEvent, deployAltitude, deployDelay] of [['altitude', 50, 0], ['ejection', 200, 2]] as const) {
    const tree = resolveFlightState(base, [], null, { separations: {},
      deployments: { chute: { deployEvent, deployAltitude, deployDelay } } }, {}).tree;
    const handle = OrkRocket.buildTree(engineTree(tree));
    handle.setMotorById('mount', curve('E20'));
    const flight = handle.simulate({ launchRodLength: 1, windAverage: 0 });
    const deployed = flight.events.find((e) => e.type === 'RECOVERY_DEVICE_DEPLOYMENT')!;
    expect(deployed).toBeDefined();
    if (deployEvent === 'ejection') {
      const charge = flight.events.find((e) => e.type === 'EJECTION_CHARGE')!;
      // Adaptive event stepping can cross a scheduled time by one step (< 0.05 s).
      expect(Math.abs(deployed.time - charge.time - 2)).toBeLessThan(0.05);
    } else {
      const apogee = flight.events.find((e) => e.type === 'APOGEE')!;
      expect(deployed.time).toBeGreaterThan(apogee.time);
      // The altitude event fires on the first recorded row at or below the requested
      // 50 m, not a row earlier or later. A fixed metres allowance does not hold: this
      // calm vertical flight tumbles after apogee (OR #3183) and the tumble stepper's
      // rows are ~0.5 s / ~5 m apart, so the crossing row can sit anywhere in that span.
      const { time, altitude } = flight.series;
      const fromApogee = time.findIndex((t) => t >= apogee.time);
      const cross = altitude.findIndex((a, i) => i > fromApogee && a <= 50);
      expect(cross).toBeGreaterThan(fromApogee);
      expect(altitude[cross - 1]!).toBeGreaterThan(50);
      expect(deployed.time).toBeGreaterThanOrEqual(time[cross]!);
      expect(deployed.time - time[cross]!).toBeLessThan(0.01);
    }
  }
});

describe('provisionalDelay', () => {
  it('keeps the browser defaults for unknown motors', () => {
    const picks = [
      [entry('listed', 'X', 'A', '3,5,7'), 7],
      [entry('with-plugged', 'X', 'A', '6,10,P'), 10],
      [entry('plugged', 'X', 'A', 'P'), Infinity],
      [entry('unlisted', 'X', 'A', ''), 0],
    ] as const;
    for (const [motor, expected] of picks) expect(provisionalDelay(motor)).toBe(expected);
    expect(picks.map(([motor]) => listsNoDelay(motor))).toEqual([false, false, false, true]);
  });

  it('starts an adjustable motor at the shipped setting and fixed variants at their own setting', () => {
    const adjustable = { ...entry('shipped', 'Fixture', 'E20-8A', '6,8,10'), delayAdjustable: true };
    expect(provisionalDelay(adjustable)).toBe(8);
    const fixed = { ...entry('variants', 'AeroTech', 'F25W', '4,6,7,9'), type: 'SU', delayAdjustable: false };
    expect(expandBatchCandidates([fixed]).map(provisionalDelay)).toEqual([4, 6, 9]);
  });
});

describe('deploysOnEjectionCharge', () => {
  it("reads a device with no event as the kernel's default, the ejection charge", () => {
    expect(deploysOnEjectionCharge(rocket())).toBe(true);
    expect(deploysOnEjectionCharge(rocket({ deployEvent: 'ejection' }))).toBe(true);
  });

  it('is false when every device deploys on electronics', () => {
    expect(deploysOnEjectionCharge(rocket({ deployEvent: 'apogee' }))).toBe(false);
    expect(deploysOnEjectionCharge(rocket({ deployEvent: 'altitude' }))).toBe(false);
  });

  it('finds a streamer on the charge beside an apogee chute, and says false for no device at all', () => {
    const t = rocket({ deployEvent: 'apogee' });
    const bt = t.components[0]!.children![1]!;
    bt.children!.push({ type: 'streamer', id: 's', stripLength: 1, stripWidth: 0.05 } as ComponentNode);
    expect(deploysOnEjectionCharge(t)).toBe(true);
    bt.children = bt.children!.filter((c) => c.type !== 'parachute' && c.type !== 'streamer');
    expect(deploysOnEjectionCharge(t)).toBe(false);
  });
});

describe('batchMotorNames and batchRowKey — rows that can be told apart', () => {
  it('names the manufacturer, and falls back to the raw designation only where two candidates would read alike', () => {
    const cti = ['229H255-14A', '315H255-14A'].map(d => labelMotor(d, 'Cesaroni'));
    expect(cti.map((m) => m.designation).sort()).toEqual(['229H255-14A', '315H255-14A']);
    const other = labelMotor('F13-RCT', 'AeroTech');
    const names = batchMotorNames([...cti, other]);
    expect(names.get(other.motorId)).toBe('AeroTech F13-RCT');
    expect(names.get(cti[0]!.motorId)).toBe(`Cesaroni ${cti[0]!.designation}`);
    expect(new Set(names.values()).size).toBe(3);
    // Alone in a sweep, the Cesaroni motor keeps its display designation.
    expect(batchMotorNames([cti[0]!]).get(cti[0]!.motorId)).toBe('Cesaroni H255-14A');
  });

  it('keys a row on its configuration and the multiset of motor ids it flew', () => {
    expect(batchRowKey('mixed 4+2', ['b', 'a', 'a'])).toBe('mixed 4+2:a+a+b');
    expect(batchRowKey('mixed 4+2', ['a', 'b', 'b'])).not.toBe(batchRowKey('mixed 4+2', ['a', 'a', 'b']));
    expect(batchRowKey('mixed 3+3', ['a', 'b'])).not.toBe(batchRowKey('single', ['a', 'b']));
  });
});

it.each([false, true])('flies all F25 variants and their mixed layouts with Auto=%s', async autoDelay => {
  const candidate = { ...entry('fixture-f25', 'AeroTech', 'F25W', '4,6,7,9'), type: 'SU', delayAdjustable: false };
  const tree = clusterRocket('4-ring', 'apogee');
  motorMounts(tree)[0]!['maxMotorLength'] = 0.06;
  const split = splitClusterTree(tree, 'mount')!;
  const groups = [batchSplitCombination(split, { canIgnite: () => true })];
  const data = input(tree, { candidates: [candidate], autoDelay, splits: [split], model: 'eb' });
  const released = OrkRocket.prototype.simulate;
  const installed = new WeakMap<OrkRocket, Map<string, number>>();
  const setMotor = OrkRocket.prototype.setMotorById;
  vi.spyOn(OrkRocket.prototype, 'setMotorById').mockImplementation(function (this: OrkRocket, id, spec) {
    const state = installed.get(this) ?? new Map<string, number>();
    installed.set(this, state.set(id, spec.ejectionDelay));
    return setMotor.call(this, id, spec);
  });
  const flights: number[][] = [];
  let probes = 0;
  vi.spyOn(OrkRocket.prototype, 'simulate').mockImplementation(function (this: OrkRocket, options) {
    const current = installed.get(this);
    if (!current) return released.call(this, options);
    if (options?.delayProbe) {
      probes++;
      const p = probeFlight([...current.keys()], 7.2);
      for (const event of p.delayProbe!.branches[0]!.events) if (event.type === 'BURNOUT') event.time = 2;
      return p;
    }
    flights.push([...current.values()]);
    return released.call(this, options);
  });
  const onProgress = vi.fn();
  const fetchSpec = vi.fn(fetchFrom({ [candidate.motorId]: curve('F25W') }));
  const { rows } = await runBatchSweep(data, { signal: new AbortController().signal, onProgress },
    { fetchSpec, nozzleFor: nozzles({}), yieldToUi: noYield });
  expect(rows.map(r => r.error)).toEqual(Array(6).fill(undefined));
  expect(rows.filter(r => !r.combo).map(r => [r.label, r.run?.delayS, r.run?.batchMounts?.[0]?.motor])).toEqual([
    ['AeroTech F25-4W', 4, 'F25-4W'], ['AeroTech F25-6W', 6, 'F25-6W'], ['AeroTech F25-9W', 9, 'F25-9W'],
  ]);
  expect(rows.filter(r => !r.combo && r.bestSoldDelayMounts?.length).map(r => r.run?.delayS)).toEqual(autoDelay ? [6] : []);
  expect(flights).toEqual([[4], [6], [9], [4, 6], [4, 9], [6, 9]]);
  expect(rows.filter(r => r.combo).map(r => r.label)).toEqual([
    expect.stringMatching(/F25-4W.*F25-6W/), expect.stringMatching(/F25-4W.*F25-9W/), expect.stringMatching(/F25-6W.*F25-9W/),
  ]);
  expect(rows[0]!.run!.simWarnings).toContainEqual(expect.objectContaining({
    key: 'MOTOR_TOO_LONG', message: expect.stringContaining('F25-4W'),
  }));
  const mixedWarnings = rows.find(r => r.combo)!.run!.simWarnings!.filter(w => w.key === 'MOTOR_TOO_LONG');
  expect(mixedWarnings.map(w => w.message)).toEqual(expect.arrayContaining([
    expect.stringContaining('F25-4W'), expect.stringContaining('F25-6W'),
  ]));
  const estimate = batchFlightCount(expandBatchCandidates(data.candidates).length, groups);
  expect(rows).toHaveLength(estimate);
  expect(onProgress.mock.calls.map(([p]) => p.total)).toEqual(Array(estimate).fill(estimate));
  expect(onProgress.mock.calls[1]?.[0]?.current).toBe('AeroTech F25-6W');
  expect(new Set(rows.map(r => r.key)).size).toBe(estimate);
  expect(fetchSpec).toHaveBeenCalledTimes(1);
  expect(probes).toBe(batchSolverFlights({ candidates: data.candidates, groups, autoDelay, deploysOnCharge: false, othersAuto: false }));
}, 60_000);

it('uses the flown adjustable model name in both single and mixed fit warnings', async () => {
  const fixed = { ...entry('fixed-fit', 'AeroTech', 'F25W', '4,6,9'), type: 'SU', batchDelay: 6 };
  const adjustable = { ...entry('adjustable-fit', 'AeroTech', 'G72DM-14A', '14'), type: 'SU', delayAdjustable: true };
  const tree = clusterRocket('4-ring', 'apogee');
  motorMounts(tree)[0]!['maxMotorLength'] = 0.06;
  const split = splitClusterTree(tree, 'mount')!;
  const { rows } = await sweep(input(tree, { candidates: [fixed, adjustable], splits: [split], autoDelay: false }), {
    fetchSpec: fetchFrom({ [fixed.motorId]: curve(fixed.designation), [adjustable.motorId]: curve(adjustable.designation) }),
    nozzleFor: nozzles({}),
  });
  const names = (row: BatchRow) => row.run?.simWarnings?.filter(w => w.key === 'MOTOR_TOO_LONG')
    .map(w => w.sources?.[1]?.name);
  expect(rows.map(row => names(row)?.sort())).toEqual([['F25-6W'], ['G72DM'], ['F25-6W', 'G72DM']]);
}, 30_000);

it('uses the legacy delay-suffixed names for each spelling-unverified single-use variant', async () => {
  const motor = { ...entry('fixture-scr', 'SCR', 'SCR-C6', '3,5'), type: 'SU', delayAdjustable: false };
  const { rows } = await sweep(input(rocket(), { candidates: [motor], autoDelay: false }),
    { fetchSpec: fetchFrom({ [motor.motorId]: curve('SCR-C6') }), nozzleFor: nozzles({}) });
  expect(rows.map(r => [r.label, r.run?.motorDisplayName, r.run?.batchMounts?.[0]?.motor, r.run?.delayS])).toEqual([
    ['SCR SCR-C6-3', 'SCR-C6-3', 'SCR-C6-3', 3],
    ['SCR SCR-C6-5', 'SCR-C6-5', 'SCR-C6-5', 5],
  ]);
}, 60_000);

it('DLY-r9 distinguishes custom candidates in the completed Batch row, loadout and CSV', async () => {
  const motor = { ...entry('custom-f25', 'AeroTech', 'F25W', '4,6,7,9'), type: 'SU', delayAdjustable: false };
  const { rows } = await sweep(input(rocket(), {
    candidates: [7, 8, 9].map(batchDelay => ({ ...motor, batchDelay })), autoDelay: false,
  }), { fetchSpec: fetchFrom({ [motor.motorId]: curve(motor.designation) }), nozzleFor: nozzles({}) });
  expect(new Set(rows.map(row => row.key)).size).toBe(3);
  const names = ['F25W (Custom simulation, 7 s)', 'F25W (Custom simulation, 8 s)', 'F25-9W'];
  expect(rows.map(row => row.label)).toEqual(names.map(name => `AeroTech ${name}`));
  const runs = rows.map(row => row.run!);
  expect(runs.map(run => run.batchMounts?.[0]?.motor)).toEqual(names);
  for (const [i, name] of names.entries()) {
    expect(runConfigurationLabel(runs[i]!)).toContain(`${name} in `);
    expect(formatFlightChartLabel(runs[i]!)).toContain(name);
    expect(flightMotorSummary(runs[i]!)).toBe(`AeroTech ${name}`);
  }
  const csv = runsToCsv(runs, INITIAL_UNITS);
  const [headers, ...values] = csv.split(/\r?\n/).map(line => line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/));
  expect(values.map(row => row[headers!.indexOf('Designation')])).toEqual([
    '"F25W (Custom simulation, 7 s)"', '"F25W (Custom simulation, 8 s)"', 'F25-9W',
  ]);
}, 60_000);

it('records an unsold H128W plug consistently in a single Batch run', async () => {
  const motor = { ...entry('custom-h128w', 'AeroTech', 'H128W', '4,6,8,10'), batchDelay: Infinity };
  const { rows } = await sweep(input(rocket(), { candidates: [motor], autoDelay: false }),
    { fetchSpec: fetchFrom({ [motor.motorId]: curve(motor.designation) }), nozzleFor: nozzles({}) });
  const row = rows[0]!;
  const name = 'H128W (Custom simulation, plugged)';
  expect(row.label).toBe(`AeroTech ${name}`);
  expect(row.run?.motorDisplayName).toBe(name);
  expect(row.run?.batchMounts?.[0]?.motor).toBe(name);
  expect(row.run?.delayResolution?.mounts[0]).toMatchObject({ flownDelay: 'plugged', customDelay: true });
  expect(flightMotorSummary(row.run!)).toBe(`AeroTech ${name}`);
}, 60_000);

it('distinguishes custom settings in the mixed-row headline and frozen loadout', async () => {
  const tree = clusterRocket('4-ring', 'apogee');
  const motor = { ...entry('mixed-custom-f25', 'AeroTech', 'F25W', '4,6,9'), type: 'SU' };
  const { rows } = await sweep(input(tree, {
    candidates: [7, 8].map(batchDelay => ({ ...motor, batchDelay })),
    splits: [splitClusterTree(tree, 'mount')!], autoDelay: false, includeSingles: false,
  }), { fetchSpec: fetchFrom({ [motor.motorId]: curve(motor.designation) }), nozzleFor: nozzles({}) });
  expect(rows).toHaveLength(1);
  const row = rows[0]!;
  expect(row.error).toBeUndefined();
  const headline = '2× AeroTech F25W (Custom simulation, 7 s) + 2× AeroTech F25W (Custom simulation, 8 s)';
  expect(row.label).toBe(headline);
  expect(row.run?.motorDisplayName).toBe(headline);
  expect(row.run?.batchMounts?.map(m => m.motor)).toEqual([
    'F25W (Custom simulation, 7 s)', 'F25W (Custom simulation, 8 s)',
  ]);
}, 60_000);

it('groups sold Apogee settings across Batch candidate and kept mounts', async () => {
  const motor = { ...entry('sold-apogee', 'Apogee', '1/2A2', '2,4,6'), type: 'SU' };
  const tree = rocket({ sideMount: true });
  const keptSpec = { ...curve(motor.designation), ejectionDelay: 4 };
  const { rows } = await sweep(input(tree, {
    candidates: [2, 4, 6].map(batchDelay => ({ ...motor, batchDelay })), autoDelay: false,
    mounts: [MOUNT, { ...MOUNT, id: 'side', label: 'Side' }],
    assignedMotors: { side: keptSpec },
    assignedMountMotors: { side: { spec: keptSpec, label: '1/2A2-4',
      meta: { label: '1/2A2-4', motorId: motor.motorId, manufacturer: motor.manufacturerAbbrev, delayPolicyMotor: motor },
      ignition: { event: 'automatic', delay: 0 } } },
  }), { fetchSpec: fetchFrom({ [motor.motorId]: curve(motor.designation) }), nozzleFor: nozzles({}) });
  expect(rows.map(r => r.run?.batchMounts?.map(m => m.motor)))
    .toEqual([['1/2A2-2', '1/2A2-4'], ['1/2A2-4', '1/2A2-4'], ['1/2A2-6', '1/2A2-4']]);
  expect(rows[1]?.run?.flightConfig).toMatch(/^1\/2A2-4 in [^;]+, [^;]+$/);
}, 60_000);

it.each([false, true])('flies narrow My motors or all legacy F25 variants (legacy=%s)', async legacy => {
  const motor = { ...entry('owned-f25', 'AeroTech', 'F25W', '4,6,7,9'), type: 'SU', delayAdjustable: false };
  const owned = legacy ? [motor.motorId] : [{ motorId: motor.motorId, delay: 6 }];
  const { candidates } = batchMyCandidates(owned, [motor], [MOUNT], INITIAL_UNITS);
  const { rows } = await sweep(input(rocket(), { candidates, autoDelay: false }),
    { fetchSpec: fetchFrom({ [motor.motorId]: curve('F25W') }), nozzleFor: nozzles({}) });
  expect(rows.map(r => r.run?.delayS)).toEqual(legacy ? [4, 6, 9] : [6]);
}, 60_000);

describe('the sweep, flown on the real kernel', () => {
  it('starts unticked Batch at the documented RMS shipped delay', () => {
    const motor = { ...labelMotor('H128W', 'AeroTech'), type: 'reload' as const, delays: '4,6,8,10' };
    expect(provisionalDelay(motor)).toBe(14);
  });
  /**
   * AUDIT 2026-09-22, MEASURED THERE ON THE F13-RCT: with "optimal delay per
   * motor" unticked a plugged-only motor flew `?? 0`, deploying at burnout —
   * 32.6 % low, graded "too low" and ranked last. This flies the real
   * bundled, offline curve with an unverified policy to exercise the legacy
   * hypothetical charge. The verified F13-RCT policy keeps its real charge absent.
   */

  it('F13-RCT has a verified plugged-only policy', () => {
    const fixture = { ...labelMotor('F13-RCT', 'AeroTech'), delays: 'P' };
    expect(policyDelayOptions(fixture)).toEqual([Infinity]);
    expect(fixedPluggedOnly(delayPolicy(fixture))).toBe(true);
  });

  it.skipIf(!verifiedGliderWithCurve)('flies a plugged-only motor at its optimum, marked, when the recovery waits for the charge — never at 0', async () => {
    const f13 = verifiedGliderWithCurve!;
    const tree = rocket();
    const legacy = { ...f13, motorId: 'unverified-glider', manufacturerAbbrev: 'Fixture', designation: 'F13 fixture',
      delays: 'P', delayAdjustable: false };
    const deps = { fetchSpec: async (_motor, delay) => ({ ...await fetchMotorSpec(f13, delay),
      designation: legacy.designation }), nozzleFor: nozzles({}) } satisfies Partial<BatchSweepDeps>;
    const { rows } = await sweep(input(tree, { candidates: [legacy], autoDelay: false }), deps);
    const row = rows[0]!;
    expect(row.error).toBeUndefined();
    expect(row.optimumForPlugged).toBe(true);
    expect(row.run!.delayS).toBe(recommendDelay(row.run!.optimumDelayS));
    // …and the RUN says so, not only the dialog: the run is what reaches the
    // history, the CSV and the XLSX, where its Delay column reads a delay the
    // motor is not sold with.
    const said = row.run!.comments.split(' | ');
    expect(said[said.length - 1]).toBe('This motor is sold plugged (no ejection charge), so the '
      + 'batch flew it with a hypothetical charge at the optimum delay of '
      + `${row.run!.delayS} s. Recovery follows the design's deployment settings; other motors may also supply charges. `
      + 'To fly it as sold, untick optimal delay per motor and use apogee or altitude electronics wherever recovery would otherwise depend on those charges.');
    expect(commentLevelsAlign(row.run!)).toBe(true);
    // What the old `?? 0` flew, on the same airframe.
    const r = OrkRocket.buildTree(engineTree(tree));
    r.setRogersModifiedBarrowman(true);
    r.setMotorById('mount', await fetchMotorSpec(f13, 0));
    const atBurnout = r.simulate({ launchRodLength: 1 }).summary.maxAltitude;
    expect(row.run!.maxAltitude).toBeGreaterThan(atBurnout * 1.3);

    // With the recovery on electronics it flies plugged — exactly how it
    // would fly — and reaches the same top, because nothing deploys before it.
    const apogee = await sweep(input(rocket({ deployEvent: 'apogee' }), { candidates: [legacy], autoDelay: false }), deps);
    expect(apogee.rows[0]!.optimumForPlugged).toBeUndefined();
    expect(apogee.rows[0]!.run!.delayS).toBe(Infinity);
    expect(apogee.rows[0]!.run!.comments).not.toContain('the batch flew it');
    expect(apogee.rows[0]!.run!.maxAltitude).toBeCloseTo(row.run!.maxAltitude, 0);
  }, 60000);

  /**
   * THE SAME MOTOR READS THE SAME IN BOTH PLACES (v0.135) — for a plugged-only
   * motor under "optimal delay per motor" as well. Flown beside the design
   * page's own sequence: the motor browser's auto load flies `longest
   * prescribed ?? 0` (pinned above), and App re-flies at the rounded optimum.
   * The first cut of the row-407 fix flew such a motor PLUGGED here, and the
   * kernel takes a flight's optimum from a coast probe when the recovery
   * deploys before apogee but from the flight's own apogee when nothing has —
   * a few hundredths of a second apart. On this airframe the Ellis I160 then
   * rounded to 10 s here against 9 s on the design page.
   */
  it('flies a plugged-only motor under auto delay exactly as the design page does', async () => {
    const i160 = MOTOR_DB.find((m) => m.manufacturerAbbrev === 'Ellis' && m.designation === 'I160')!;
    expect(delayOptions(i160)).toEqual([Infinity]);
    const tree = fiftyMm();
    const opts = kernelSimOptions(DEFAULT_CONDITIONS);
    const r = OrkRocket.buildTree(engineTree(tree));
    r.setRogersModifiedBarrowman(true);
    const spec = await fetchMotorSpec(i160, 0);
    r.setMotorById('mount', spec);
    const launch = await flyLaunch(r, {
      assigned: [['mount', { spec, label: spec.designation, meta: { label: spec.designation, autoDelay: true }, ignition: { event: 'automatic', delay: 0 } }]],
      hardware: undefined, primaryMountId: 'mount', simOptions: opts,
      aeroMode: 'classic', supersonic: false, isOnLaunchStage: () => true, onSupersonicUpgrade: () => {},
    });
    const rec = launch.flownDelayS;
    const designPage = launch.result.summary.maxAltitude;

    const target = { ...MOUNT, diameterMm: 38 };
    const { rows } = await sweep(input(tree, { mounts: [target], target, candidates: [i160] }), {
      fetchSpec: fetchMotorSpec, nozzleFor: nozzles({}),
    });
    expect(rows[0]!.run!.delayS).toBe(rec);
    expect(rows[0]!.run!.maxAltitude).toBe(designPage);
  }, 60000);

  it('stamps the aero model through flightPipeline, and keeps Kbf off anything flown supersonic', async () => {
    const specs = { m1: curve('E20') };
    const cand = [entry('m1', 'Acme', 'E20', '5')];
    const stamp = async (model: BatchSweepInput['model']) => {
      const { rows } = await sweep(input(rocket(), { candidates: cand, model }), {
        fetchSpec: fetchFrom(specs), nozzleFor: nozzles({}),
      });
      return { aeroModel: rows[0]!.run!.aeroModel, rogersKbf: rows[0]!.run!.rogersKbf };
    };
    expect(await stamp('kbf')).toEqual({ aeroModel: 'classic', rogersKbf: true });
    expect(await stamp('eb')).toEqual({ aeroModel: 'classic', rogersKbf: false });
    expect(await stamp('supersonic')).toEqual({ aeroModel: 'supersonic', rogersKbf: false });
    expect(await stamp('hybrid')).toEqual({ aeroModel: 'hybrid', rogersKbf: true });
    // A subsonic E under Auto stays classic, with Kbf on as Auto flies it.
    expect(await stamp('auto')).toEqual({ aeroModel: 'classic', rogersKbf: true });
  }, 60000);

  it('does not re-fly a combination whose legs already sit at the optimum (the single pass never did)', async () => {
    const tree = clusterRocket('4-ring');
    const split = splitClusterTree(tree, 'mount')!;
    const cands = [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')];
    const specs = { a: curve('E20'), b: curve('E22', 1.05) };
    const target = { ...MOUNT, motorCount: 4 };
    // First find the combination's own optimum…
    const first = await sweep(input(tree, { mounts: [target], target, candidates: cands, splits: [split] }), {
      fetchSpec: fetchFrom(specs), nozzleFor: nozzles({}),
    });
    const combo = first.rows.find((r) => r.combo)!;
    const rec = combo.run!.delayS;
    expect(rec).toBe(recommendDelay(combo.run!.optimumDelayS));
    // …then hand every leg that delay up front: the flight is already the one
    // the rule wants, so the combination flies ONCE, where it used to fly twice.
    const atRec = { a: { ...specs.a }, b: { ...specs.b } };
    const fixedDelay: BatchSweepDeps['fetchSpec'] = async (m) => ({ ...atRec[m.motorId as 'a' | 'b'], ejectionDelay: rec });
    const flights = vi.spyOn(OrkRocket.prototype, 'simulate');
    let atComboStart = -1;
    const again = await runBatchSweep(input(tree, { mounts: [target], target, candidates: cands, splits: [split] }), {
      signal: new AbortController().signal,
      // The combination pass starts at progress `done === candidates.length`.
      onProgress: (p) => { if (p.done === cands.length) atComboStart = flights.mock.calls.length; },
    }, { fetchSpec: fixedDelay, nozzleFor: nozzles({}), yieldToUi: noYield });
    expect(atComboStart).toBeGreaterThan(0);
    // 'kbf' flies no Mach probe, so this is the combination's flights exactly.
    expect(flights.mock.calls.length - atComboStart).toBe(2); // one confirming target probe, one normal flight
    // …and it is the same flight the re-fly used to produce.
    expect(again.rows.find((r) => r.combo)!.run!.maxAltitude).toBe(combo.run!.maxAltitude);
  }, 60000);

  it('names the manufacturer in every leg of a combination label, and keys every row uniquely', async () => {
    const tree = clusterRocket('6-ring');
    const pair = splitClusterPairsTree(tree, 'mount')!;
    const cands = [entry('a', 'Acme', 'E20', '5'), entry('b', 'Bolt', 'E20', '5')];
    const specs = { a: curve('E20'), b: curve('E20', 1.1) };
    const target = { ...MOUNT, motorCount: 6 };
    const { rows } = await sweep(input(tree, { mounts: [target], target, candidates: cands, splits: [pair], autoDelay: false }), {
      fetchSpec: fetchFrom(specs), nozzleFor: nozzles({}),
    });
    const combos = rows.filter((r) => r.combo);
    // [a,a,b] and [a,b,b]: the two 4+2 rows.
    expect(combos.map((r) => r.label).sort()).toEqual(['2× Acme E20 + 4× Bolt E20', '4× Acme E20 + 2× Bolt E20']);
    expect(combos.every((r) => r.run!.motor === r.label)).toBe(true);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
    // The run history prints `<manufacturer> <motor>`; a label that already
    // names every maker must not get them all a second time in front of it.
    for (const c of combos) expect(historyMotorLabel(c.run!)).toBe(c.label);
    expect(rows.filter(r => !r.combo).map(r => historyMotorLabel(r.run!)).sort())
      .toEqual(['Acme E20 ×6 in Motor mount', 'Bolt E20 ×6 in Motor mount']);
  }, 60000);

  /**
   * A cluster inside a POD SET (audit 2026-09-22, row 351, from review). The
   * single-motor pass counts the pods through `target.motorCount`; the
   * combination pass counted each group as `split.groupSize` alone — a 4-ring
   * in three pods read "2× A + 2× B", was stored as 4 motors and was given four
   * motors' equivalent exit, where the kernel burns twelve.
   */
  it('counts a combination’s groups as every pod fires them', async () => {
    const base = clusterRocket('4-ring');
    const bt = base.components[0]!.children![1]!;
    const mount = bt.children!.find((c) => c.id === 'mount')!;
    bt.children = [
      ...bt.children!.filter((c) => c.id !== 'mount'),
      {
        type: 'podset', id: 'pods', instanceCount: 3, radiusMethod: 'relative', radiusOffset: 0, angleOffset: 0,
        position: { method: 'bottom', offset: 0 },
        children: [{
          type: 'bodytube', id: 'pb', length: 0.3, outerRadius: 0.03, thickness: 0.001,
          children: [mount],
        } as ComponentNode],
      } as ComponentNode,
    ];
    const split = splitClusterTree(base, 'mount')!;
    const cands = [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')];
    const specs = { a: curve('E20'), b: curve('E22', 1.05) };
    const target = { ...MOUNT, motorCount: 12 };
    const { rows } = await sweep(input(base, { mounts: [target], target, candidates: cands, splits: [split], autoDelay: false }), {
      fetchSpec: fetchFrom(specs), nozzleFor: nozzles({ a: 0.01, b: 0.01 }),
    });
    const combo = rows.find((r) => r.combo)!;
    expect(combo.label).toBe('6× Acme E20 + 6× Acme E22');
    expect(combo.run!.motorCount).toBe(12);
    expect(combo.run!.batchMounts?.map(m => [m.role, m.motor, m.count])).toEqual([
      ['candidate', 'E20', 6], ['candidate', 'E22', 6],
    ]);
    // Twelve 10 mm exits, summed by area: 10·√12 mm.
    expect(combo.exitM).toBeCloseTo(0.01 * Math.sqrt(12), 12);
    // The single-motor rows already counted the pods, and still do.
    expect(rows.find((r) => !r.combo)!.run!.motorCount).toBe(12);
    expect(rows.find((r) => !r.combo)!.run!.batchMounts?.[0]?.count).toBe(12);
  }, 60000);

  it('the history keeps the maker in front of a combination stored before its label named one', () => {
    expect(historyMotorLabel({ manufacturer: 'Acme+Bolt', motor: '4× E20 + 2× E20', motorConfig: 'mixed 4+2' }))
      .toBe('Acme+Bolt 4× E20 + 2× E20');
    expect(historyMotorLabel({ manufacturer: 'Acme', motor: 'E20', motorConfig: 'single' })).toBe('Acme E20');
    expect(historyMotorLabel({ manufacturer: '', motor: 'E20' })).toBe('E20');
  });

  it('records nothing for a motor whose download Stop cut short — it was never flown', async () => {
    const ctrl = new AbortController();
    const specs = { a: curve('E20'), b: curve('E22') };
    const fetchSpec: BatchSweepDeps['fetchSpec'] = (m, delay, signal) => (m.motorId === 'a'
      ? Promise.resolve({ ...specs.a, ejectionDelay: delay })
      // The second download hangs until Stop, then rejects the way fetch does.
      : new Promise((_, reject) => {
        signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        ctrl.abort();
      }));
    const { rows, stopped } = await sweep(input(rocket(), {
      candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5'), entry('c', 'Acme', 'E24', '5')],
    }), { fetchSpec, nozzleFor: nozzles({}) }, ctrl.signal);
    expect(stopped).toBe(true);
    expect(rows.map((r) => r.entry.motorId)).toEqual(['a']);
    expect(rows.some((r) => r.error)).toBe(false);
  }, 60000);

  it('still records a real download failure as a row that could not be flown', async () => {
    const fetchSpec: BatchSweepDeps['fetchSpec'] = async () => { throw new Error('HTTP 500'); };
    const { rows, stopped } = await sweep(input(rocket(), { candidates: [entry('a', 'Acme', 'E20', '5')] }), {
      fetchSpec, nozzleFor: nozzles({}),
    });
    expect(stopped).toBe(false);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.error).toBe('HTTP 500');
  });

  /**
   * v0.137 made nozzleFollow read `motorId ?? exMotorId`; App's batch wiring
   * still read `motorId` alone (audit 2026-09-22). With the ex: id handed
   * over, an imported motor counts on both sides of the nozzle rule.
   */
  it('an imported motor loaded on the target flies the exit typed for it', async () => {
    const tree = rocket({ nozzleExitDiameter: 0.05 });
    const cands = [entry('ex:mine', 'EX', 'E20', '5'), entry('cat', 'Acme', 'E22', '5')];
    const specs = { 'ex:mine': curve('E20'), cat: curve('E22') };
    const { rows } = await sweep(input(tree, { candidates: cands, assignedMotorIds: { mount: 'ex:mine' } }), {
      fetchSpec: fetchFrom(specs), nozzleFor: nozzles({ cat: 0.02 }),
    });
    expect(rows.find((r) => r.entry.motorId === 'ex:mine')!.exitM).toBe(0.05);
    // …and only for it.
    expect(rows.find((r) => r.entry.motorId === 'cat')!.exitM).toBeCloseTo(0.02, 12);
  }, 60000);

  it("App's ids read an imported motor by its ex: id — the id nozzleFollow reads for the same motor", () => {
    const tree = rocket({ sideMount: true });
    const mm = (meta: MountMotor['meta']) => ({ label: meta.label, spec: curve('E20'), meta } as MountMotor);
    const motors = {
      mount: mm({ label: 'E22', manufacturer: 'Acme', motorId: 'cat' }),
      side: mm({ label: 'E20', manufacturer: 'EX', exMotorId: 'ex:side' }),
    };
    const ids = batchMotorIds(motors);
    expect(ids).toEqual({ mount: 'cat', side: 'ex:side' });
    // …which is exactly what nozzleFollow sees on the design page.
    const follow = stageMotors(tree, Object.entries(motors))[0]!.motors;
    expect(Object.fromEntries(follow.map((m) => [m.mountId, m.motorId]))).toEqual(ids);
  });

  it("an imported motor on another mount adds its file's exit to every candidate's stage sum", async () => {
    const side: BatchMountOption = { id: 'side', label: 'Side', diameterMm: 24, motorCount: 1, maxMotorLengthM: null };
    const tree = rocket({ sideMount: true });
    const { rows } = await sweep(input(tree, {
      mounts: [MOUNT, side], candidates: [entry('cat', 'Acme', 'E22', '5')],
      assignedMotors: { side: curve('E20') }, assignedMotorIds: { side: 'ex:side' },
    }), { fetchSpec: fetchFrom({ cat: curve('E22') }), nozzleFor: nozzles({ cat: 0.04, 'ex:side': 0.03 }) });
    // 3-4-5: the two areas sum to one 0.05 m equivalent.
    expect(rows[0]!.exitM).toBeCloseTo(0.05, 12);
  }, 60000);

  /**
   * applyOthers' ignition restore, FLOWN rather than counted in the source
   * (flownIgnitionSites.test.ts can only see that a write happened). Every
   * setMotorById installs a fresh MotorConfiguration, so without the restore a
   * mount the design set never to light fired through the whole sweep.
   */
  it("keeps another mount's ignition: a motor set never to light rides along unlit", async () => {
    const side: BatchMountOption = { id: 'side', label: 'Side', diameterMm: 24, motorCount: 1, maxMotorLengthM: null };
    const over = {
      mounts: [MOUNT, side], candidates: [entry('cat', 'Acme', 'E22', '5')],
      assignedMotors: { side: curve('E20') },
    };
    const deps = { fetchSpec: fetchFrom({ cat: curve('E22') }), nozzleFor: nozzles({}) };
    const lit = await sweep(input(rocket({ sideMount: true }), over), deps);
    const unlit = await sweep(input(rocket({ sideMount: true }), {
      ...over, assignedIgnitions: { side: { event: 'never', delay: 0 } },
    }), deps);
    expect(unlit.rows[0]!.run!.maxAltitude).toBeLessThan(lit.rows[0]!.run!.maxAltitude * 0.8);
  }, 60000);

  /**
   * THE ROW-283 GAP (seam review of audit 2026-09-22). The design page refuses a
   * motor whose ignition event the kernel does not know — `writeMountMotor`
   * checks the event BEFORE the motor goes on — and flies without it. Batch
   * wrote the motor first, then the ignition threw into a catch meant for a
   * missing mount, so the same motor flew here on AUTOMATIC: 240.34 m in Batch
   * against 122.06 m on the design page, on the review's two-mount design.
   */
  it("refuses another mount's motor whose ignition the kernel does not know, as the design page does", async () => {
    const side: BatchMountOption = { id: 'side', label: 'Side', diameterMm: 24, motorCount: 1, maxMotorLengthM: null };
    const base = { mounts: [MOUNT, side], candidates: [entry('cat', 'Acme', 'E22', '5')] };
    const deps = { fetchSpec: fetchFrom({ cat: curve('E22') }), nozzleFor: nozzles({}) };
    const refused = await sweep(input(rocket({ sideMount: true }), {
      ...base, assignedMotors: { side: curve('E20') },
      assignedIgnitions: { side: { event: 'bogus' as never, delay: 0 } },
    }), deps);
    const absent = await sweep(input(rocket({ sideMount: true }), base), deps);
    expect(refused.rows[0]!.run!.maxAltitude).toBe(absent.rows[0]!.run!.maxAltitude);
  }, 60000);

  it("strips the design's own nozzle: a candidate with no published exit flies none", async () => {
    const cands = [entry('cat', 'Acme', 'E22', '5')];
    const deps = { fetchSpec: fetchFrom({ cat: curve('E22') }), nozzleFor: nozzles({}) };
    const withDesignNozzle = await sweep(input(rocket({ nozzleExitDiameter: 0.03 }), { candidates: cands, model: 'supersonic' }), deps);
    const without = await sweep(input(rocket(), { candidates: cands, model: 'supersonic' }), deps);
    expect(withDesignNozzle.rows[0]!.exitM).toBeNull();
    expect(withDesignNozzle.rows[0]!.run!.nozzleStages).toBeUndefined();
    expect(withDesignNozzle.rows[0]!.run!.maxAltitude).toBe(without.rows[0]!.run!.maxAltitude);
  }, 60000);
});

/**
 * The handle discipline, pinned in the source because what matters is what can
 * NEVER be written: a handle built from a tree that still carries the design's
 * nozzle, or a resetEngine() that frees the design's own handle mid-sweep.
 * These moved here from BatchSimulate.test.tsx with the code they read.
 */
describe('the sweep builds every handle over a stripped tree', () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), './batchSweep.ts'), 'utf8');

  it('strips the design nozzle before the single-motor pass', () => {
    expect(src).toContain('const sweepTree = clearStageNozzles(tree);');
    // 124: the same stripped-tree pool now excludes the entire target set.
    expect(src).toContain('const sweepHandle = handlePool(sweepTree, targetIds);');
  });

  it('strips it for the combination passes too — split.tree comes from the design tree', () => {
    expect(src).toContain('handlePool(clearStageNozzles(split.tree)');
  });

  it('no handle is built from a raw tree', () => {
    expect(src).not.toContain('engineTree(tree)');
    expect(src).not.toContain('engineTree(split.tree)');
  });

  it('builds every handle through the pool, from the stripped base', () => {
    expect(src.match(/OrkRocket\.buildTree\(/g)).toHaveLength(1);
    expect(src).toContain('applyStageNozzles(base, { [stageIdOfTarget]: equivM as number })');
  });

  it('never frees the engine mid-sweep', () => {
    // Comments are stripped first — the warning against calling it is itself written in one.
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toContain('resetEngine(');
  });

  it('falls back to no nozzle when a candidate has none', () => {
    expect(src).toContain("const key = usable ? (equivM as number).toFixed(6) : 'none';");
  });
});


it('flies every batch candidate with the same aloft profile as Launch', async () => {
  const design = rocket();
  const specs = { m1: curve('E20'), m2: curve('E22', 1.1) };
  const candidates = [entry('m1', 'Acme', 'E20', '5'), entry('m2', 'Acme', 'E22', '5')];
  const launch = { ...DEFAULT_CONDITIONS, windAverage: 3, windLevels: [
    { altitude: 10, speed: 3, direction: 0, standardDeviation: 0 },
    { altitude: 80, speed: 12, direction: 0.2, standardDeviation: 0 },
  ] };
  const { rows } = await sweep(input(design, { candidates, launch, autoDelay: false, model: 'eb' }), {
    fetchSpec: fetchFrom(specs), nozzleFor: nozzles({}),
  });
  expect(rows).toHaveLength(2);
  for (let i = 0; i < rows.length; i++) {
    const r = OrkRocket.buildTree(engineTree(design));
    r.setRogersModifiedBarrowman(false);
    r.setMotorById('mount', Object.values(specs)[i]!);
    const direct = r.simulate(kernelSimOptions(launch));
    expect(rows[i]!.run!.windLevels).toEqual(launch.windLevels);
    expect(rows[i]!.run!.maxAltitude).toBe(direct.summary.maxAltitude);
  }
}, 60000);


it('S7a-2 flies candidates despite a motor left on a deleted mount', async () => {
  const inp = input(rocket(), {
    candidates: [entry('a', 'Acme', 'E20', '5')], autoDelay: false,
    assignedMotors: { deleted: curve('E20') }, assignedMotorIds: { deleted: 'gone' },
    assignedIgnitions: { deleted: { event: 'automatic', delay: 0 } },
  });
  const result = await sweep(inp, { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) });
  expect(result.rows).toHaveLength(1);
  expect(result.rows[0]!.error).toBeUndefined();
  expect(result.rows[0]!.run).toBeDefined();
}, 30000);

it('K7: Batch row carries provenance keys (motorDataKey, designKey, motorSetKey) matching design, and a changed curve makes runMatchesDesign false', async () => {
  const tree = rocket();
  const specA = curve('E20');
  const cand = entry('a', 'Acme', 'E20', '5');
  const inp = input(tree, {
    candidates: [cand],
    autoDelay: false,
  });
  const result = await sweep(inp, { fetchSpec: fetchFrom({ a: specA }), nozzleFor: nozzles({}) });
  expect(result.rows).toHaveLength(1);
  const row = result.rows[0]!;
  expect(row.run).toBeDefined();
  const run = row.run!;

  // 1. A Batch row carries motorDataKey equal to motorDataKeyOf for its motors
  const expectedAssigned: [string, MountMotor][] = [[
    'mount',
    {
      spec: { ...specA, ejectionDelay: 5 },
      label: specA.designation,
      meta: {
        label: cand.designation,
        manufacturer: cand.manufacturerAbbrev,
        motorId: cand.motorId,
        autoDelay: false,
      },
      ignition: { event: 'automatic', delay: 0 },
    },
  ]];
  expect(run.motorDataKey).toBeDefined();
  expect(run.motorDataKey).toBe(motorDataKeyOf(expectedAssigned));

  // 2. Also carries designKey and motorSetKey matching the swept design and motor
  const cur = provenanceKeyOf({
    physicsKey: physicsKeyOf(tree.components),
    tree,
    assigned: expectedAssigned,
    hardwareDeltaKg: 0,
    launch: DEFAULT_CONDITIONS,
    aero: { aeroMode: 'classic', effectiveKbf: true, autoSupersonic: false },
  });
  expect(run.designKey).toBe(cur.designKey);
  expect(run.motorSetKey).toBe(cur.motorSetKey);
  expect(run.motorDataKeys).toEqual(cur.motorDataKeys);
  expect(runMatchesDesign(run, cur)).toBe(true);

  // 3. A changed curve makes runMatchesDesign false for it
  const changedSpec = { ...specA, thrusts: specA.thrusts.map((t) => t * 1.5) };
  const changedAssigned: [string, MountMotor][] = [[
    'mount',
    {
      ...expectedAssigned[0]![1],
      spec: changedSpec,
    },
  ]];
  const changedCur = provenanceKeyOf({
    physicsKey: physicsKeyOf(tree.components),
    tree,
    assigned: changedAssigned,
    hardwareDeltaKg: 0,
    launch: DEFAULT_CONDITIONS,
    aero: { aeroMode: 'classic', effectiveKbf: true, autoSupersonic: false },
  });
  expect(changedCur.motorDataKey).not.toBe(run.motorDataKey);
  expect(runMatchesDesign(run, changedCur)).toBe(false);
}, 30000);

it('K7: combination Batch row keys the original design and the flown group motors', async () => {
  const t = clusterRocket('4-ring');
  const split = splitClusterTree(t, 'mount')!;
  const cands = [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')];
  const { rows } = await sweep(input(t, { candidates: cands, splits: [split], autoDelay: false }),
    { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({}) });
  const comboRow = rows.find((r) => r.combo);
  expect(comboRow?.run).toBeDefined();
  const run = comboRow!.run!;
  expect(run.motorDataKey).toBeDefined();
  expect(run.designKey).toBe(provenanceKeyOf({
    physicsKey: physicsKeyOf(t.components),
    tree: t,
    assigned: [],
    hardwareDeltaKg: 0,
    launch: DEFAULT_CONDITIONS,
    aero: { aeroMode: 'classic', effectiveKbf: true, autoSupersonic: false },
  }).designKey);
  expect(run.motorSetKey).toBeDefined();
  const state = designState(split.tree, Object.fromEntries(split.mountIds.map((id, i) =>
    [id, loadedMotor(cands[i]!.motorId, cands[i]!.designation)])));
  const cur = provenanceKeyOf({
    ...deriveLaunchInputs(state, provenanceAero), physicsKey: physicsKeyOf(t.components), tree: state.tree, launch: state.launch,
    hardwareDeltaKg: 0, aero: provenanceAero,
  });
  expect(run.motorDataKey).toBe(cur.motorDataKey);
  expect(run.motorDataKeys).toEqual(cur.motorDataKeys);
  const original = designPageKey(designState(t, { mount: loadedMotor('a', 'E20') }));
  expect(changedSinceRun(run, original)).toEqual(['the motor']);
  expect(runMatchesDesign(run, cur)).toBe(true);
  expect(changedSinceRun(run, cur)).toEqual([]);
}, 30000);

const provenanceAero = { aeroMode: 'classic', effectiveKbf: true, autoSupersonic: false } as const;
const loadedMotor = (id: string, designation: string): MountMotor => ({
  label: designation, spec: curve(designation),
  meta: { label: designation, manufacturer: 'Acme', motorId: id, autoDelay: false },
  ignition: { event: 'automatic', delay: 0 },
});

it.each([false, true])('R7 ID-less legacy-policy Batch target stays current with Auto=%s until its policy changes', async (autoDelay) => {
  const tree = defaultTree();
  const mountId = motorMounts(tree)[0]!.id!;
  const candidate = entry('fixture-idless', 'Acme', 'E20', '3,7');
  onTestFinished(() => setCatalogueOverlay(null));
  setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: new Date(0).toISOString(), liveCount: 1,
    added: [candidate], changed: [], removed: [], rejected: [] });
  const spec = { ...curve('E20'), ejectionDelay: 7 };
  const motor: MountMotor = { label: 'E20-7', spec, meta: { label: 'E20-7', manufacturer: 'Acme', autoDelay },
    ignition: { event: 'automatic', delay: 0 } };
  const assigned: [string, MountMotor][] = [[mountId, motor]];
  const motors = { [mountId]: motor };
  const target = { ...MOUNT, id: mountId };
  const state = designState(tree, motors);
  const { rows } = await sweep(input(tree, { target, mounts: [target], candidates: [candidate], autoDelay,
    assignedMountMotors: motors, assignedMotors: { [mountId]: spec }, assignedMotorIds: batchMotorIds(motors),
  }), { fetchSpec: fetchFrom({ [candidate.motorId]: spec }), nozzleFor: nozzles({}) });
  expect(rows[0]!.error).toBeUndefined();
  const run = { ...rows[0]!.run!, flightConfigId: 'c1' };
  const key = designPageKey(state);
  expect(run.delayResolution!.mounts[0]!.motorIdentity).toBe(candidate.motorId);
  expect(key.delayMounts![0]!.motorIdentity).toBe('Acme/E20');
  expect(run.motorSetKey).toBe(key.motorSetKey);
  expect(run.motorDataKey).toBe(key.motorDataKey);
  // 143: Batch is never a design configuration's flight. Retain the policy
  // controls below using an otherwise identical non-batch run.
  const exportInput = { runs: [{ ...run, batch: undefined }], savedConfigs: [{ id: 'c1', name: 'C6', isDefault: true, motors }], activeConfigId: 'c1',
    assigned, mountIds: [mountId], designKey: key.designKey, conditionsKey: key.conditionsKey,
    model: provenanceAero, hasNozzle: false, motorSetKeyOf, hardwareDeltaKg: 0, primaryMountOf: () => mountId };
  const before = JSON.stringify(run);
  expect(changedSinceRun(run, key)).toEqual([]);
  expect(runMatchesDesign(run, key)).toBe(true);
  expect(matchingRecoveryEvents([run], key, () => undefined)).toEqual(run.recoveryEvents);
  expect(canReplayDelays(run.delayResolution, assigned, mountId, run.delayS, true)).toBe(true);
  expect(flightDataForExport({ ...exportInput, runs: [run] })).toEqual({});
  expect(flownAutoDelays({ ...exportInput, runs: [run] })).toEqual({});
  expect(Object.keys(flightDataForExport(exportInput))).toEqual(['c1']);
  expect(flownAutoDelays(exportInput)).toEqual(autoDelay ? { c1: { [mountId]: run.delayS } } : {});
  motor.meta.autoDelay = !autoDelay;
  const toggled = designPageKey(state);
  expect(toggled.motorSetKey).toBe(key.motorSetKey);
  expect(changedSinceRun(run, toggled)).toEqual(['the motor delay policy']);
  expect(runMatchesDesign(run, toggled)).toBe(false);
  expect(matchingRecoveryEvents([run], toggled, () => undefined)).toBeUndefined();
  expect(canReplayDelays(run.delayResolution, assigned, mountId, run.delayS, true)).toBe(false);
  expect(flightDataForExport(exportInput)).toEqual({});
  expect(flownAutoDelays(exportInput)).toEqual({});
  expect(JSON.stringify(run)).toBe(before);
}, 30000);

it.each([
  { autoDelay: false, legacy: false }, { autoDelay: true, legacy: false },
  { autoDelay: false, legacy: true }, { autoDelay: true, legacy: true },
  { autoDelay: false, legacy: true, legacyTarget: true }, { autoDelay: true, legacy: true, legacyTarget: true },
])('R7: Batch Auto=$autoDelay legacy=$legacy target=$legacyTarget rejects a same-number policy toggle on the target or retained mount', async ({ autoDelay, legacy, legacyTarget }) => {
  const tree = rocket({ sideMount: true });
  const mountMotors = { mount: loadedMotor('a', 'E20'), side: loadedMotor('b', 'E22') };
  if (legacy) {
    delete mountMotors.side.meta.motorId;
    delete mountMotors.side.meta.exMotorId;
  }
  if (legacyTarget) delete mountMotors.mount.meta.motorId;
  for (const mm of Object.values(mountMotors)) mm.meta.autoDelay = autoDelay;
  const state = designState(tree, mountMotors);
  const { rows } = await sweep(input(tree, {
    candidates: [entry('a', 'Acme', 'E20', '3,5')], autoDelay,
    assignedMountMotors: mountMotors,
    assignedMotors: { mount: mountMotors.mount.spec, side: mountMotors.side.spec },
    assignedMotorIds: batchMotorIds(mountMotors),
    assignedAutoDelays: { side: autoDelay },
  }), { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({}) });
  const run = rows[0]!.run!;
  expect(rows[0]!.error).toBeUndefined();
  const current = designPageKey(state);
  expect(changedSinceRun(run, current)).toEqual([]);
  expect(runMatchesDesign(run, current)).toBe(true);
  expect(run.delayResolution!.mounts.find((m) => m.mountId === 'side')!.motorIdentity)
    .toBe(legacy ? 'Acme/E22' : 'b');
  expect(run.recoveryEvents).toBeDefined();
  expect(matchingRecoveryEvents([run], current, () => undefined)).toEqual(run.recoveryEvents);
  const assigned = Object.entries(mountMotors);
  const exportInput = () => ({ runs: [{ ...run, batch: undefined, flightConfigId: 'c1' }],
    savedConfigs: [{ id: 'c1', name: 'Batch', isDefault: true, motors: mountMotors }], activeConfigId: 'c1',
    assigned, mountIds: ['mount', 'side'], designKey: current.designKey, conditionsKey: current.conditionsKey,
    model: provenanceAero, hasNozzle: false, motorSetKeyOf, hardwareDeltaKg: 0,
    primaryMountOf: () => 'mount',
  });
  const expectedAuto = autoDelay ? { c1: Object.fromEntries(run.delayResolution!.mounts.map(m => [m.mountId, m.flownDelay])) } : {};
  expect(canReplayDelays(run.delayResolution, assigned, 'mount', run.delayS, true)).toBe(true);
  expect(flightDataForExport({ ...exportInput(), runs: [{ ...run, flightConfigId: 'c1' }] })).toEqual({});
  expect(flownAutoDelays({ ...exportInput(), runs: [{ ...run, flightConfigId: 'c1' }] })).toEqual({});
  expect(Object.keys(flightDataForExport(exportInput()))).toEqual(['c1']);
  expect(flownAutoDelays(exportInput())).toEqual(expectedAuto);
  for (const mm of Object.values(mountMotors)) {
    mm.meta.autoDelay = !autoDelay;
    const changed = designPageKey(state);
    expect(changed.motorSetKey).toBe(current.motorSetKey);
    expect(changedSinceRun(run, changed)).toEqual(['the motor delay policy']);
    expect(runMatchesDesign(run, changed)).toBe(false);
    expect(matchingRecoveryEvents([run], changed, () => undefined)).toBeUndefined();
    expect(canReplayDelays(run.delayResolution, assigned, 'mount', run.delayS, true)).toBe(false);
    expect(flightDataForExport(exportInput())).toEqual({});
    expect(flownAutoDelays(exportInput())).toEqual({});
    mm.meta.autoDelay = autoDelay;
  }
}, 30000);

it.each([false, true])('R7: mixed Batch retains a legacy background motor with Auto=%s', async (autoDelay) => {
  const tree = clusterRocket('4-ring');
  tree.components[0]!.children![1]!.children!.push({
    type: 'innertube', id: 'side', length: 0.2, outerRadius: 0.0125, thickness: 0.0005, motorMount: true,
  } as ComponentNode);
  const split = splitClusterTree(tree, 'mount')!;
  const side = loadedMotor('legacy', 'E22');
  delete side.meta.motorId;
  delete side.meta.exMotorId;
  side.meta.autoDelay = autoDelay;
  const { rows } = await sweep(input(tree, {
    mounts: [MOUNT, { ...MOUNT, id: 'side' }],
    candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')],
    splits: [split], autoDelay: false,
    assignedMountMotors: { side }, assignedMotors: { side: side.spec },
    assignedMotorIds: batchMotorIds({ side }), assignedAutoDelays: { side: autoDelay },
  }), { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({}) });
  const row = rows.find((r) => r.combo)!;
  expect(row.error).toBeUndefined();
  const run = row.run!;
  const motors = { side, ...Object.fromEntries(split.mountIds.map((id, i) =>
    [id, loadedMotor(i === 0 ? 'a' : 'b', i === 0 ? 'E20' : 'E22')])) };
  const current = () => ({ ...designPageKey(designState(split.tree, motors)),
    // Batch's temporary group mounts retain the original design's tree stamp.
    designKey: designPageKey(designState(tree, { side })).designKey });
  expect(run.delayResolution!.mounts.find((m) => m.mountId === 'side')!.motorIdentity).toBe('Acme/E22');
  expect(changedSinceRun(run, current())).toEqual([]);
  expect(runMatchesDesign(run, current())).toBe(true);
  expect(matchingRecoveryEvents([run], current(), () => undefined)).toEqual(run.recoveryEvents);
  side.meta.autoDelay = !autoDelay;
  expect(changedSinceRun(run, current())).toEqual(['the motor delay policy']);
  expect(runMatchesDesign(run, current())).toBe(false);
  expect(matchingRecoveryEvents([run], current(), () => undefined)).toBeUndefined();
}, 30000);
const designState = (tree: RocketTree, mountMotors: Record<string, MountMotor>): DesignState => ({
  tree, mountMotors, launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null },
  savedConfigs: [], activeConfigId: null,
});

function designPageKey(state: DesignState, lookup: PublishedExitLookup = publishedExitSync) {
  state = { ...state, tree: withFlownNozzles(state.tree,
    stageMotors(state.tree, Object.entries(state.mountMotors)), lookup).tree };
  const derived = deriveLaunchInputs(state, provenanceAero);
  const built = buildDesign(designBuildInputOf({
    tree: state.tree, assigned: derived.assigned, effectiveKbf: true, effectiveSupersonic: false,
    measuredDryMassKg: null, primaryMountId: derived.primaryMountId, currentSetKey: derived.currentSetKey,
  }), KERNEL_HANDLES);
  if ('error' in built) throw new Error(built.error);
  expect(built.motorFailures).toEqual([]);
  return provenanceKeyOf({
    ...derived, tree: state.tree, launch: state.launch,
    hardwareDeltaKg: hardwareDeltaKgOf(built), aero: provenanceAero,
  });
}

it('J23-N a loaded batch row matches single Launch on a blank automatic stage', async () => {
  const tree = rocket();
  const state = designState(tree, { mount: loadedMotor('a', 'E20') });
  const cur = designPageKey(state, () => 0.012);
  const { rows } = await sweep(input(tree, {
    candidates: [entry('a', 'Acme', 'E20', '5')], autoDelay: false,
    assignedMountMotors: state.mountMotors,
    assignedMotors: { mount: state.mountMotors.mount!.spec },
    assignedMotorIds: batchMotorIds(state.mountMotors),
  }), { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({ a: 0.012 }) });
  expect(rows[0]!.error).toBeUndefined();
  const run = rows[0]!.run!;
  expect(run.nozzleStages).toEqual(['Sustainer']);
  expect(run.motorSetKey).toBe(cur.motorSetKey);
  expect(run.motorDataKey).toBe(cur.motorDataKey);
  expect(run.motorDataKeys).toEqual(cur.motorDataKeys);
  expect(runMatchesDesign(run, cur)).toBe(true);
  expect(changedSinceRun(run, cur)).toEqual([]);
  const single = await simulateDesign(state, { aero: provenanceAero, publishedExit: () => 0.012, yieldToUi: noYield });
  expect(single.run.maxAltitude).toBeCloseTo(run.maxAltitude, 8);
  expect(single.run.nozzleStages).toEqual(run.nozzleStages);
  expect(tree.components[0]!['nozzleExitDiameter']).toBeUndefined();
}, 30000);

it('gives Batch and Launch the same nozzle share key for either order of collating-equal mount ids', async () => {
  const ids = ['z', 'z\u00ad'];
  const tree = rocket({ sideMount: true, nozzleExitDiameter: 0.03 });
  motorMounts(tree).forEach((mount, i) => { mount.id = ids[i]!; });
  const motors = [loadedMotor('a', 'E20'), loadedMotor('b', 'E22')];
  const exits: Record<string, number> = { a: 0.01, b: 0.02 };
  const fetchSpec = fetchFrom(Object.fromEntries(motors.map(m => [m.meta.motorId!, m.spec])));
  const keys = [];
  for (const order of [[0, 1], [1, 0]]) {
    const assigned = order.map(i => [ids[i]!, motors[i]!] as const);
    const mountMotors = Object.fromEntries(assigned);
    const mounts = assigned.map(([id]) => ({ ...MOUNT, id }));
    const target = mounts[1]!;
    const motorId = mountMotors[target.id]!.meta.motorId!;
    const { rows } = await sweep(input(tree, {
      mounts, target, candidates: [entry(motorId, 'Acme', mountMotors[target.id]!.spec.designation, '5')],
      autoDelay: false, assignedMountMotors: mountMotors,
      assignedMotors: Object.fromEntries(assigned.map(([id, m]) => [id, m.spec])),
      assignedMotorIds: Object.fromEntries(assigned.map(([id, m]) => [id, m.meta.motorId])),
    }), { fetchSpec, nozzleFor: nozzles(exits) });
    expect(rows[0]?.error).toBeUndefined();
    const launch = await simulateDesign(designState(tree, mountMotors), {
      aero: provenanceAero, publishedExit: id => exits[id] ?? null, yieldToUi: noYield,
    });
    expect(rows[0]?.run?.designKey).toBe(launch.run.designKey);
    keys.push(launch.run.designKey);
  }
  expect(keys[0]).toEqual(keys[1]);
}, 30000);

it('J23N r5 Batch candidates and companions use the same live EX library definition', async () => {
  const ex = { ...parseEng('G100 18 70 5 0.01 0.025 Home\n0 0\n0.1 100\n1 0\n')[0]!, exitDiameterM: 0.008 };
  const updated = { ...ex, exitDiameterM: 0.012 };
  addExMotors([updated]);
  const tree = rocket({ sideMount: true });
  const mounted: MountMotor = { spec: exToMotorSpec(ex, 5), label: 'EX', meta: { label: 'EX', exMotorId: ex.motorId }, ignition: { event: 'automatic', delay: 0 } };
  const motors = { mount: mounted, side: mounted };
  const { rows } = await sweep(input(tree, { autoDelay: false,
    candidates: [entry(ex.motorId, 'Home', ex.designation, '5')],
    mounts: [MOUNT, { ...MOUNT, id: 'side' }], assignedMountMotors: motors,
    assignedMotors: { mount: mounted.spec, side: mounted.spec }, assignedMotorIds: batchMotorIds(motors),
  }), { fetchSpec: fetchFrom({ [ex.motorId]: exToMotorSpec(updated, 5) }) });
  expect(rows[0]!.error).toBeUndefined();
  expect(rows[0]!.exitM).toBeCloseTo(Math.sqrt(2) * updated.exitDiameterM, 10);
  expect(rows[0]!.run!.designKey).toBe(designPageKey(designState(tree, motors), () => updated.exitDiameterM).designKey);
  deleteExMotor(ex.motorId);
}, 30000);

it('J23N r3 Batch default lookup retains an EX companion exit absent from the library', async () => {
  const row = nozzlesJson.motors.find(m => m.motorId && m.exitDiameterM)!;
  const ex = { ...parseEng('G100 18 70 5 0.01 0.025 Home\n0 0\n0.1 100\n1 0\n')[0]!, exitDiameterM: 0.008 };
  deleteExMotor(ex.motorId);
  const tree = rocket({ sideMount: true });
  const candidate = loadedMotor(row.motorId!, row.designation);
  const companion: MountMotor = { spec: exToMotorSpec(ex, 5), label: 'EX',
    meta: { label: 'EX', exMotorId: ex.motorId }, ignition: { event: 'automatic', delay: 0 } };
  const state = designState(tree, { mount: candidate, side: companion });
  const lookup = (id: string) => id === ex.motorId ? ex.exitDiameterM : row.exitDiameterM!;
  const current = designPageKey(state, lookup);
  const { rows } = await sweep(input(tree, { autoDelay: false,
    candidates: [entry(row.motorId!, 'Acme', row.designation, '5')],
    mounts: [MOUNT, { ...MOUNT, id: 'side' }], assignedMountMotors: state.mountMotors,
    assignedMotors: { mount: candidate.spec, side: companion.spec }, assignedMotorIds: batchMotorIds(state.mountMotors),
  }), { fetchSpec: fetchFrom({ [row.motorId!]: candidate.spec }) });
  expect(rows[0]!.error).toBeUndefined();
  expect(rows[0]!.run!.nozzleStages).toEqual(['Sustainer']);
  expect(rows[0]!.run!.designKey).toBe(current.designKey);
  expect(tree.components[0]!.nozzleExitDiameter).toBeUndefined();
}, 30000);

it('J4 r2 S7b-g2 S7b-g4 names a blank batch nozzle stage as Motors & Configuration does', async () => {
  const tree = rocket();
  tree.components[0]!.name = '   ';
  const { rows } = await sweep(input(tree, {
    candidates: [entry('a', 'Acme', 'E20', '5')], autoDelay: false,
  }), { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({ a: 0.012 }) });
  expect(rows[0]!.error).toBeUndefined();
  expect(rows[0]!.run!.nozzleStages).toEqual(['Stage 1']);
}, 30000);

it.each([0.016, null])('K7: a batch candidate matches the design after following its nozzle %s', async (exitB) => {
  const exitA = 0.012;
  const tree = rocket({ nozzleExitDiameter: exitA });
  const state = designState(tree, { mount: loadedMotor('a', 'E20') });
  const { rows } = await sweep(input(tree, {
    candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')], autoDelay: false,
    assignedMountMotors: state.mountMotors,
    assignedMotors: { mount: state.mountMotors.mount!.spec },
    assignedMotorIds: batchMotorIds(state.mountMotors),
  }), {
    fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }),
    nozzleFor: nozzles({ a: exitA, ...(exitB !== null ? { b: exitB } : {}) }),
  });
  const curA = designPageKey(state);
  const curB = designPageKey(designState(
    applyStageNozzles(tree, { st0: exitB }), { mount: loadedMotor('b', 'E22') },
  ));
  for (const [id, cur] of [['a', curA], ['b', curB]] as const) {
    const row = rows.find((r) => r.entry.motorId === id)!;
    expect(row.error).toBeUndefined();
    expect(runMatchesDesign(row.run!, cur)).toBe(true);
    expect(changedSinceRun(row.run!, cur)).toEqual([]);
  }
}, 30000);

it.each([0.016, null])('K7: combination provenance follows its equivalent nozzle %s', async (exitB) => {
  const tree = applyStageNozzles(clusterRocket('4-ring'), { st0: 0.04 });
  const split = splitClusterTree(tree, 'mount')!;
  const { rows } = await sweep(input(tree, {
    candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')],
    splits: [split], autoDelay: false,
  }), {
    fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }),
    nozzleFor: nozzles({ a: 0.012, ...(exitB !== null ? { b: exitB } : {}) }),
  });
  const row = rows.find((r) => r.combo)!;
  expect(row.error).toBeUndefined();
  const exitM = exitB === null ? null : Math.sqrt(2 * 0.012 ** 2 + 2 * exitB ** 2);
  if (exitM === null) expect(row.exitM).toBeNull();
  else expect(row.exitM).toBeCloseTo(exitM, 10);
  const cur = designPageKey(designState(
    applyStageNozzles(split.tree, { st0: exitM }),
    Object.fromEntries(split.mountIds.map((id, i) => [id, loadedMotor(i === 0 ? 'a' : 'b', i === 0 ? 'E20' : 'E22')])),
  ));
  const original = designPageKey(designState(
    applyStageNozzles(tree, { st0: exitM }), { mount: loadedMotor('a', 'E20') },
  ));
  expect(row.run!.designKey).toBe(original.designKey);
  expect(changedSinceRun(row.run!, original)).toEqual(['the motor']);
  expect(runMatchesDesign(row.run!, { ...cur, designKey: original.designKey })).toBe(true);
}, 30000);

it.each([
  { name: 'weighed target', sideMount: false, weighed: true, targetId: 'mount' },
  { name: 'two catalogue mounts', sideMount: true, weighed: false, targetId: 'mount' },
  { name: 'weighed retained mount', sideMount: true, weighed: true, targetId: 'side' },
  { name: 'legacy weighed retained mount', sideMount: true, weighed: true, targetId: 'side', legacy: true },
])('K7: design-page provenance matches a real batch row with $name', async ({ sideMount, weighed, targetId, legacy }) => {
  const tree = rocket({ sideMount });
  const state = designState(tree, {
    mount: loadedMotor('a', 'E20'),
    ...(sideMount ? { side: loadedMotor('b', 'E22') } : {}),
  });
  if (weighed) {
    const dryKg = OrkRocket.buildTree(engineTree(tree)).staticInfo().massEmpty;
    state.mountMotors.mount!.padMassKg = dryKg + (sideMount ? 0.14 : 0.07) + 0.01;
    state.mountMotors.mount!.padMassWeighedWith = legacy ? LEGACY_PAD_MASS_KEY : padMassSetKey(tree, state.mountMotors);
  }
  const derived = deriveLaunchInputs(state, provenanceAero);
  const built = buildDesign(designBuildInputOf({
    tree, assigned: derived.assigned, effectiveKbf: true, effectiveSupersonic: false,
    measuredDryMassKg: null, primaryMountId: derived.primaryMountId, currentSetKey: derived.currentSetKey,
  }), KERNEL_HANDLES);
  if ('error' in built) throw new Error(built.error);
  expect(built.motorFailures).toEqual([]);
  const hw = built.hardware;
  if (weighed) expect(hw.state).toBe('ok');
  const current = () => provenanceKeyOf({
    ...deriveLaunchInputs(state, provenanceAero), tree, launch: state.launch,
    hardwareDeltaKg: hardwareDeltaKgOf(built), aero: provenanceAero,
  });
  const cur = current();
  const mounts = [MOUNT, ...(sideMount ? [{ ...MOUNT, id: 'side' }] : [])];
  const mm = state.mountMotors[targetId]!;
  const inp = input(tree, {
    mounts, target: mounts.find((m) => m.id === targetId)!,
    candidates: [entry(mm.meta.motorId!, 'Acme', mm.spec.designation, '5')], autoDelay: false,
    assignedMountMotors: state.mountMotors,
    assignedMotors: Object.fromEntries(derived.assigned.map(([id, motor]) => [id, flownSpec(id, motor.spec, hw)])),
    assignedMotorIds: batchMotorIds(state.mountMotors),
    assignedIgnitions: Object.fromEntries(derived.assigned.map(([id, motor]) => [id, motor.ignition])),
    ...(hw.state === 'ok' ? { retainedHardware: { mountId: hw.appliedTo, deltaKg: hw.deltaKg } } : {}),
    ...(hw.state === 'ok' && !legacy ? { weighed: {
      mountId: hw.appliedTo, identity: motorIdentity(state.mountMotors[hw.appliedTo]!.meta, 'E20'),
      pinned: false, name: 'E20', perMotorShiftKg: hw.perMotorShiftKg, deltaKg: hw.deltaKg,
    } } : {}),
  });
  const { rows } = await sweep(inp, {
    fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({}),
  });
  expect(rows[0]!.error).toBeUndefined();
  const run = rows[0]!.run!;
  expect(run.launchMass).toBeCloseTo(built.info.mass, 8);
  expect(run.motorDataKey).toBe(cur.motorDataKey);
  expect(run.motorDataKeys).toEqual(cur.motorDataKeys);
  expect(run.motorSetKey).toBe(cur.motorSetKey);
  expect(runMatchesDesign(run, cur)).toBe(true);
  expect(changedSinceRun(run, cur)).toEqual([]);
  expect(storedSimCost([run], cur, tree.name!)).toEqual({ ms: run.execMs });
  mm.spec = { ...mm.spec, thrusts: mm.spec.thrusts.map((t) => t * 1.5) };
  expect(runMatchesDesign(run, current())).toBe(false);
  expect(changedSinceRun(run, current())).toEqual(['the motor']);
  expect(storedSimCost([run], current(), tree.name!)).toBeNull();
}, 30000);


it.each(['removed', 'refused', 'target'] as const)('R9: excludes retained hardware for a %s mount', async (kind) => {
  const tree = rocket({ sideMount: true });
  const motor = loadedMotor('a', 'E20');
  motor.padMassWeighedWith = LEGACY_PAD_MASS_KEY;
  const mountId = kind === 'removed' ? 'missing' : kind === 'target' ? 'mount' : 'side';
  const base = input(tree, {
    candidates: [entry('a', 'Acme', 'E20', '5')], autoDelay: false,
    assignedMountMotors: { [mountId]: motor },
    assignedMotors: { [mountId]: { ...motor.spec, masses: motor.spec.masses.map((m) => m + 0.01) } },
    assignedIgnitions: { [mountId]: { event: (kind === 'target' ? 'launch' : 'invalid') as MountMotor['ignition']['event'], delay: 0 } },
  });
  const deps = { fetchSpec: fetchFrom({ a: motor.spec }), nozzleFor: nozzles({}) };
  const control = (await sweep(base, deps)).rows[0]!;
  const result = (await sweep({ ...base, retainedHardware: { mountId, deltaKg: 0.01 } }, deps)).rows[0]!;
  expect(result.error).toBeUndefined();
  expect(result.run!.motorSetKey).toBe(control.run!.motorSetKey);
  expect(result.run!.launchMass).toBeCloseTo(control.run!.launchMass!, 8);
  if (kind === 'target') {
    expect(result.run!.launchMass).toBeCloseTo(base.info.massEmpty + 0.07, 8);
  }
});

it('R9: retains legacy hardware provenance and flown mass in single and mixed rows', async () => {
  const tree = clusterRocket('4-ring');
  tree.components[0]!.children!.find((n) => n.id === 'bt')!.children!.push({ type: 'innertube', id: 'side', length: 0.2,
    outerRadius: 0.0125, thickness: 0.0005, motorMount: true } as ComponentNode);
  const split = splitClusterTree(tree, 'mount')!;
  const side = loadedMotor('c', 'E24');
  side.padMassWeighedWith = LEGACY_PAD_MASS_KEY;
  const base = input(tree, {
    mounts: [{ ...MOUNT, motorCount: 4 }, { ...MOUNT, id: 'side' }],
    target: { ...MOUNT, motorCount: 4 }, splits: [split],
    candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')], autoDelay: false,
    assignedMountMotors: { side }, assignedMotorIds: { side: 'c' },
    assignedMotors: { side: { ...side.spec, masses: side.spec.masses.map((m) => m + 0.01) } },
    assignedIgnitions: { side: side.ignition },
  });
  const deps = { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({}) };
  const control = await sweep(base, deps);
  const result = await sweep({ ...base, retainedHardware: { mountId: 'side', deltaKg: 0.01 } }, deps);
  expect(result.rows).toHaveLength(3);
  expect(result.rows.filter((r) => r.combo)).toHaveLength(1);
  for (const [index, row] of result.rows.entries()) {
    expect(row.error).toBeUndefined();
    expect(row.run!.launchMass).toBeCloseTo(control.rows[index]!.run!.launchMass!, 8);
    expect(row.run!.launchMass).toBeCloseTo(base.info.massEmpty + 0.36, 8);
    expect(row.run!.motorSetKey).toBe(`${control.rows[index]!.run!.motorSetKey}|hw:100`);
    expect(row.run!.motorDataKey).toBe(control.rows[index]!.run!.motorDataKey);
  }
}, 60000);

it('K7: plugged exception provenance matches Auto and rejects P on charge recovery', async () => {
  const tree = rocket({ deployEvent: 'ejection' });
  const mm = loadedMotor('p', 'E20');
  mm.spec = { ...mm.spec, ejectionDelay: Infinity };
  const state = designState(tree, { mount: mm });
  const { rows } = await sweep(input(tree, {
    candidates: [entry('p', 'Acme', 'E20', 'P')], autoDelay: false,
    assignedMountMotors: state.mountMotors,
    assignedMotors: { mount: mm.spec }, assignedMotorIds: { mount: 'p' },
  }), { fetchSpec: fetchFrom({ p: curve('E20') }), nozzleFor: nozzles({}) });
  const row = rows[0]!;
  expect(row.error).toBeUndefined();
  expect(row.optimumForPlugged).toBe(true);
  expect(row.run!.delayResolution!.mounts[0]!.mode).toBe('auto');
  const plugged = designPageKey(state);
  expect(runMatchesDesign(row.run!, plugged)).toBe(false);
  expect(changedSinceRun(row.run!, plugged)).toContain('the motor delay policy');
  const auto = designPageKey(designState(tree, { mount: {
    ...mm, spec: { ...mm.spec, ejectionDelay: Infinity }, meta: { ...mm.meta, autoDelay: true },
  } }));
  expect(runMatchesDesign(row.run!, auto)).toBe(true);
  expect(changedSinceRun(row.run!, auto)).toEqual([]);
}, 30000);

it('K7: plugged combination provenance keys every target leg at Auto', async () => {
  const tree = clusterRocket('4-ring', 'ejection');
  const split = splitClusterTree(tree, 'mount')!;
  const fly = vi.spyOn(flightRunner, 'flyLaunch');
  const { rows } = await sweep(input(tree, {
    candidates: [entry('a', 'Acme', 'E20', 'P'), entry('b', 'Acme', 'E22', 'P')],
    splits: [split], autoDelay: false,
  }), { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({}) });
  const row = rows.find((r) => r.combo)!;
  expect(row.error).toBeUndefined();
  expect(row.optimumForPlugged).toBe(true);
  const index = rows.indexOf(row);
  const original = fly.mock.calls[index]![1].assigned;
  expect(original.map(([, mm]) => mm.spec.ejectionDelay)).toEqual([Infinity, Infinity]);
  const flight: Awaited<ReturnType<typeof flightRunner.flyLaunch>> = await fly.mock.results[index]!.value;
  const path = motorMountPaths(tree).get('mount');
  expect(row.run!.groupDelays).toEqual(split.mountIds.map((id, i) => {
    const delay = flight.delayResolution.mounts.find(m => m.mountId === id)?.flownDelay;
    expect(typeof delay === 'number' && Number.isFinite(delay)).toBe(true);
    return { group: i + 1, mounts: [{ mountPath: path, delayS: delay }] };
  }));
  const assigned = Object.fromEntries(split.mountIds.map((id, i) => {
    const mm = loadedMotor(i === 0 ? 'a' : 'b', i === 0 ? 'E20' : 'E22');
    return [id, { ...mm, spec: { ...mm.spec, ejectionDelay: Infinity }, meta: { ...mm.meta, autoDelay: true } }];
  }));
  const cur = designPageKey(designState(split.tree, assigned));
  expect(row.run!.motorSetKey).toBe(cur.motorSetKey);
  expect(row.run!.motorDataKeys).toEqual(cur.motorDataKeys);
}, 30000);

it('batch flight mount labels use the catalogue designation and chosen delay', async () => {
  const fly = vi.spyOn(flightRunner, 'flyLaunch');
  const candidate = entry('label-test', 'Cesaroni', '1013J453-16A', '5');
  const result = await sweep(input(rocket(), { candidates: [candidate], autoDelay: false }),
    { fetchSpec: fetchFrom({ 'label-test': curve('old-spec-name') }), nozzleFor: nozzles({}) });
  expect(result.rows[0]!.run).toBeDefined();
  expect(fly.mock.calls[0]![1].assigned[0]![1].label).toBe('J453-5');
  expect(fly.mock.calls[0]![1].assigned[0]![1].meta.label).toBe('J453-5');
});

it.each(['eb', 'kbf', 'supersonic', 'hybrid', 'auto'] as const)('batch %s prepares model-selected partial weather and Auto upgrade air', async (model) => {
  const fly = vi.spyOn(flightRunner, 'flyLaunch');
  const candidate = entry('isa-test', 'Acme', 'E20', '5');
  const launch = { ...DEFAULT_CONDITIONS, launchAltitudeM: 10000, pressureHPa: 800 };
  await sweep(input(rocket(), { model, launch, candidates: [candidate], autoDelay: false }),
    { fetchSpec: fetchFrom({ 'isa-test': curve('E20') }), nozzleFor: nozzles({}) });
  expect(fly).toHaveBeenCalled();
  const options = fly.mock.calls[0]![1];
  const classic = kernelSimOptions(launch, { aeroMode: 'classic' });
  const corrected = kernelSimOptions(launch, { aeroMode: 'supersonic' });
  expect(options.simOptions).toStrictEqual(model === 'eb' ? classic : corrected);
  expect(options.supersonicSimOptions).toStrictEqual(corrected);
});

it('batch background labels follow an overlay without changing the loaded spec', async () => {
  const fly = vi.spyOn(flightRunner, 'flyLaunch');
  const before = MOTOR_DB.find(m => m.designation === 'F67C')!;
  const after = { ...before, designation: 'F67C-UPDATED' };
  setCatalogueOverlay({ ...diffCatalogue([before], [after]), baseGenerated: MOTOR_DB_DATE,
    fetchedAt: '2026-10-04T00:00:00Z', liveCount: 1, rejected: [] });
  try {
    const spec = curve(before.designation);
    const candidate = entry('label-test', 'Cesaroni', '1013J453-16A', '5');
    const { rows } = await sweep(input(rocket({ sideMount: true }), {
      candidates: [candidate], autoDelay: false,
      mounts: [MOUNT, { ...MOUNT, id: 'side', label: 'Side' }],
      assignedMotors: { side: spec }, assignedMotorIds: { side: before.motorId },
    }), { fetchSpec: fetchFrom({ 'label-test': curve(candidate.designation) }), nozzleFor: nozzles({}) });
    expect(rows[0]!.run).toBeDefined();
    const background = fly.mock.calls[0]![1].assigned.find(([id]) => id === 'side')![1];
    expect(background.label).toBe('F67C-UPDATED-5');
    expect(background.meta.label).toBe(background.label);
    expect(background.spec).toEqual(spec);
  } finally {
    setCatalogueOverlay(null);
  }
});

function separateRing(n = 4) {
  const tree = clusterRocket(n === 4 ? '4-ring' : '6-ring', 'apogee');
  const body = tree.components[0]!.children![1]!;
  const original = body.children!.find(m => m.id === 'mount')!;
  const tubes = Array.from({ length: n }, (_, i) => ({ ...original, id: `ring${i}`, name: `MMT ${i + 1}`,
    cluster: 'single', radialPosition: 0.023, radialDirection: i * Math.PI * 2 / n } as ComponentNode));
  body.children = [...body.children!.filter(m => m.id !== 'mount'), ...tubes];
  const mounts = tubes.map(m => ({ ...MOUNT, id: m.id!, label: m.name!, diameterMm: 24 }));
  return { tree, mounts, target: mounts[0]!, targetMountIds: mounts.map(m => m.id) };
}

it.each([null, 0.2])('records the resolved curves and per-row weighing for single and mixed batches (dry mass %s)', async measuredDryMassKg => {
  const setup = separateRing();
  setup.tree.components[0]!.nozzleExitDiameter = 0.014;
  const candidates = [entry('a', 'Acme', 'E20', '3-5-7'), entry('b', 'Acme', 'E22', '3-5-7')];
  const loaded = loadedMotor('a', 'E20');
  const split = batchRingSplits(setup.tree, setup.mounts).halves!;
  const { rows } = await sweep(input(setup.tree, { ...setup, candidates, splits: [split], autoDelay: true, model: 'kbf',
    measuredDryMassKg, assignedMountMotors: { ring0: loaded }, assignedMotorIds: { ring0: 'a' },
    assignedMotors: { ring0: loaded.spec }, weighed: { mountId: 'ring0', identity: 'Acme/E20', name: 'E20', pinned: false,
      deltaKg: 0.01, perMotorShiftKg: 0.01 },
  }), { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({ a: 0.01 }) });
  expect(rows.filter(row => row.combo)).toHaveLength(2);
  expect(rows.filter(row => !row.combo)).toHaveLength(2);
  const weighedRows = rows.filter(row => row.run?.batchMounts?.find(mount => mount.mountId === 'ring0')?.motor?.includes('E20'));
  expect(weighedRows.map(row => row.combo)).toEqual([false, true]);
  for (const row of rows) {
    expect(row.error).toBeUndefined();
    const run = row.run!;
    expect(run.delayResolution?.mounts.some(mount => mount.mode === 'auto')).toBe(true);
    const recorded = run.batchMounts!.flatMap(mount => mount.motor === null ? [] : [mount.motor]);
    expect(recorded).toHaveLength(4);
    expect(run.flownCurves?.map(report => report.motor).sort()).toEqual(recorded.sort());
    for (const report of run.flownCurves!) {
      expect(report.motor).not.toContain('auto delay');
      expect(report.missingPublishedExit).toBe(report.motor.includes('E22') ? true : undefined);
    }
    expect(run.unweighed).toBe(measuredDryMassKg !== null ? undefined : weighedRows.includes(row) ? 'airframe' : 'pad');
  }
}, 60_000);

describe('DP1 per-lit-group delay-probe counts', () => {
  const cases = [
    { deployEvent: 'apogee', delays: '', expected: 2 },
    { deployEvent: 'ejection', delays: 'P', expected: 2 },
  ];
  async function check(deployEvent: string, delays: string, neverIds: string[], autoDelay = false, includeSingles = true) {
    const setup = separateRing();
    setup.tree.components[0]!.children![1]!.children!.find(m => m.id === 'chute')!.deployEvent = deployEvent;
    const split = batchRingSplits(setup.tree, setup.mounts).halves!;
    const candidates = [entry('a', 'Acme', 'E20', delays), entry('b', 'Acme', 'E22', '5')];
    const { rows } = await sweep(input(setup.tree, { ...setup, candidates, splits: [split], autoDelay, includeSingles,
      assignedIgnitions: Object.fromEntries(neverIds.map(id => [id, { event: 'never' as const, delay: 0 }])),
    }), { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22', 1.1) }), nozzleFor: nozzles({}) });
    expect(rows).toHaveLength(includeSingles ? 4 : 2);
    for (const row of rows) expect(row.error).toBeUndefined();
    const searched = rows.filter(r => r.run!.delayResolution!.mounts.some(m => m.mode === 'auto')).length;
    const counted = batchSolverFlights({ candidates, groups: [batchSplitCombination(split, { canIgnite: id => !neverIds.includes(id) })],
      targetsCanIgnite: setup.targetMountIds.some(id => !neverIds.includes(id)),
      autoDelay, deploysOnCharge: deployEvent === 'ejection', othersAuto: false, includeSingles });
    expect(counted).toBe(searched);
    return searched;
  }

  it.each(cases)('matches partial Never with $deployEvent recovery and "$delays" delays', async ({ deployEvent, delays, expected }) => {
    expect(await check(deployEvent, delays, ['ring0', 'ring2'])).toBe(expected);
  }, 120_000);

  it('keeps the all-lit control at three searches', async () => {
    expect(await check('apogee', '', [])).toBe(3);
  }, 120_000);

  it('matches recorded Auto mounts across ignition, delay-kind, recovery and single-pass settings', async () => {
    for (const autoDelay of [false, true]) for (const { deployEvent, delays } of cases) {
      for (const neverIds of [[], ['ring0', 'ring2'], ['ring1', 'ring3'], ['ring0'], ['ring0', 'ring1', 'ring2', 'ring3']]) {
        for (const includeSingles of [false, true]) await check(deployEvent, delays, neverIds, autoDelay, includeSingles);
      }
    }
  }, 240_000);
});

describe('152 identical-tube mirror reduction', () => {
  function setup(n = 4) {
    const s = separateRing(n);
    const fins = s.tree.components[0]!.children![1]!.children!.find(c => c.type === 'trapezoidfinset')!;
    fins['finCount'] = n;
    fins['crossSection'] = 'airfoil';
    return s;
  }
  const settings = { assignedMountMotors: {}, launch: DEFAULT_CONDITIONS, model: 'kbf' as const };
  it.each([
    ['name', 'Other name'], ['color', '#abcdef'], ['comment', 'Imported tube'], ['fileMotorIds', []],
    ['boreAssumed', true], ['presetManufacturer', 'Maker'], ['presetPartNo', 'Part'],
    ['orkPresetManufacturer', 'Maker'], ['orkPresetPartNo', 'Part'], ['orkPresetDigest', 'digest'],
    ['orkPresetImportState', 'imported'], ['materialName', 'Other label'],
  ])('B153 r2 ignores non-physical tube %s', (key, value) => {
    const s = setup();
    motorMounts(s.tree)[1]![key as string] = value;
    expect(batchMirrorReason(s.tree, s.targetMountIds, {}, settings)).toBeNull();
  });
  it.each([4, 6])('B153 r2 equates missing density with the bulk default on a %s-ring', n => {
    const s = setup(n), tubes = motorMounts(s.tree);
    for (const tube of tubes) delete tube['density'];
    tubes[1]!['density'] = 680;
    expect(batchMirrorReason(s.tree, s.targetMountIds, {}, settings)).toBeNull();
    delete tubes[1]!['density'];
    tubes[0]!['density'] = 680;
    expect(batchMirrorReason(s.tree, s.targetMountIds, {}, settings)).toBeNull();
  });
  it.each([4, 6])('B153 r2 equates default axial positions regardless of key order on a %s-ring', n => {
    const s = setup(n), tubes = motorMounts(s.tree);
    for (const tube of tubes) delete tube.position;
    tubes[1]!.position = { offset: 0, method: 'bottom' };
    expect(batchMirrorReason(s.tree, s.targetMountIds, {}, settings)).toBeNull();
    tubes[0]!.position = { method: 'bottom', offset: 0 };
    expect(batchMirrorReason(s.tree, s.targetMountIds, {}, settings)).toBeNull();
    tubes[1]!.position.offset = 0.01;
    expect(batchMirrorReason(s.tree, s.targetMountIds, {}, settings)).toBe('The tubes need identical axial positions.');
    tubes[1]!.position = { method: 'top', offset: 0 };
    expect(batchMirrorReason(s.tree, s.targetMountIds, {}, settings)).toBe('The tubes need identical axial positions.');
  });
  it.each([
    { key: 'density', value: 500, label: 'material density' },
    { key: 'outerRadius', value: 1 / 64, label: 'outer radius' },
    { key: 'overrideMass', value: 0.05, label: 'mass override' },
    { key: 'overrideCGX', value: 0.05, label: 'centre of gravity override' },
    { key: 'overrideCD', value: 0.5, label: 'drag coefficient override' },
    { key: 'overrideSubcomponentsMass', value: true, label: 'subcomponent mass override' },
    { key: 'overrideSubcomponentsCG', value: true, label: 'subcomponent centre of gravity override' },
    { key: 'overrideSubcomponentsCD', value: true, label: 'subcomponent drag override' },
    { key: 'retention', value: 'clip', label: 'motor retention' },
    { key: 'clusterScale', value: 2, label: 'cluster spacing' },
    { key: 'clusterRotation', value: 0.1, label: 'cluster rotation' },
  ])('B153 r2 names mapped physical $key differences', ({ key, value, label }) => {
    const s = setup();
    if (key === 'outerRadius') {
      // Binary fractions keep both bores exactly equal while wall/OD differ.
      for (const tube of motorMounts(s.tree)) {
        tube['outerRadius'] = 1 / 128;
        tube['thickness'] = 1 / 1024;
      }
      motorMounts(s.tree)[1]!['thickness'] = 9 / 1024;
    }
    motorMounts(s.tree)[1]![key] = value;
    expect(batchMirrorReason(s.tree, s.targetMountIds, {}, settings)).toBe(`The tubes need identical ${label} settings.`);
  });
  it('B153 r2 names an unlabelled physical difference', () => {
    const s = setup();
    motorMounts(s.tree)[1]!['motorMount'] = false;
    expect(batchMirrorReason(s.tree, s.targetMountIds, {}, settings)).toBe('The tubes differ in another setting (motorMount).');
  });
  it.each([4, 6].flatMap(n => ['parachute', 'streamer'].map(type => ({ n, type }))))(
    '153 reads stored recovery case on a $n-ring with a $type', ({ n, type }) => {
    const s = setup(n);
    const recovery = s.tree.components[0]!.children![1]!.children!.find(m => m.id === 'chute')!;
    recovery.type = type as ComponentNode['type'];
    for (const event of ['Apogee', 'APOGEE', 'Altitude', 'NEVER', 'Launch']) {
      recovery['deployEvent'] = event;
      expect(batchMirrorReason(s.tree, s.targetMountIds, {}, settings), event).toBeNull();
    }
    for (const event of ['ejection', 'Ejection', 'EJECTION', 'lowerstageseparation', undefined]) {
      recovery['deployEvent'] = event;
      expect(batchMirrorReason(s.tree, s.targetMountIds, {}, settings), event).toContain('recovery independent');
    }
  });
  it.each([4, 6].flatMap(n => [
    { key: 'motorOverhang', value: 0 }, { key: 'cluster', value: 'single' },
    { key: 'clusterScale', value: 1 }, { key: 'clusterRotation', value: 0 },
    { key: 'overrideSubcomponentsMass', value: false }, { key: 'overrideSubcomponentsCG', value: false },
    { key: 'overrideSubcomponentsCD', value: false },
    { key: 'maxMotorLength', value: 0.25 },
  ].map(change => ({ n, ...change }))))(
    '153 allows omitted defaults or a fit-only $key on a $n-ring', ({ n, key, value }) => {
    const s = setup(n), tubes = motorMounts(s.tree);
    for (const tube of tubes) delete tube[key];
    tubes[1]![key] = value;
    expect(batchMirrorReason(s.tree, s.targetMountIds, {}, settings)).toBeNull();
    // Also exercise a value present on the comparison's first tube only.
    delete tubes[1]![key];
    tubes[0]![key] = value;
    expect(batchMirrorReason(s.tree, s.targetMountIds, {}, settings)).toBeNull();
  });
  it.each([
    { key: 'density', value: 500, reason: 'The tubes need identical material density settings.' },
    { key: 'overrideCGX', value: 0.05, reason: 'The tubes need identical centre of gravity override settings.' },
    { key: 'unknownSetting', value: true, reason: 'The tubes differ in another setting (unknownSetting).' },
    { key: 'constructor', value: true, reason: 'The tubes differ in another setting (constructor).' },
    { key: 'file\nsetting\u202e', value: true, reason: 'The tubes differ in another setting (filesetting[U+202E]).' },
  ])('153 names the actual differing $key', ({ key, value, reason }) => {
    const s = setup();
    motorMounts(s.tree)[1]![key] = value;
    expect(batchMirrorReason(s.tree, s.targetMountIds, {}, settings)).toBe(reason);
  });
  it.each([
    { deployEvent: 'apogee', delays: '' }, { deployEvent: 'ejection', delays: 'P' },
  ])('i1 counts recorded searches and button estimate with mirrors requested: $deployEvent/$delays', async ({ deployEvent, delays }) => {
    for (const neverIds of [[], ['ring0', 'ring2']]) {
      const s = setup();
      s.tree.components[0]!.children![1]!.children!.find(m => m.id === 'chute')!.deployEvent = deployEvent;
      const split = batchRingSplits(s.tree, s.mounts).halves!;
      const candidates = [entry('a', 'Acme', 'E20', delays), entry('b', 'Acme', 'E22', '5')];
      const inp = input(s.tree, { ...s, candidates, autoDelay: false, skipMirrors: true, splits: [split],
        assignedIgnitions: Object.fromEntries(neverIds.map(id => [id, { event: 'never' as const, delay: 0 }])),
      });
      const totals: number[] = [];
      const { rows } = await runBatchSweep(inp, {
        signal: new AbortController().signal, onProgress: progress => totals.push(progress.total),
      }, {
        yieldToUi: noYield,
        fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22', 1.1) }), nozzleFor: nozzles({}),
      });
      const eligible = batchMirrorReason(s.tree, s.targetMountIds, inp.assignedIgnitions, inp) === null;
      expect(eligible).toBe(neverIds.length === 0 && deployEvent === 'apogee');
      expect(rows).toHaveLength(eligible ? 3 : 4);
      for (const row of rows) expect(row.error).toBeUndefined();
      const searched = rows.filter(r => r.run!.delayResolution!.mounts.some(m => m.mode === 'auto')).length;
      const groups = [batchSplitCombination(split, { skipMirrors: eligible, canIgnite: id => !neverIds.includes(id) })];
      const flights = batchFlightCount(candidates.length, groups);
      const solverFlights = batchSolverFlights({ candidates, groups, autoDelay: false,
        deploysOnCharge: deployEvent === 'ejection', othersAuto: false });
      expect(flights).toBe(rows.length);
      expect(new Set(totals)).toEqual(new Set([flights]));
      expect(solverFlights).toBe(searched);
      expect(batchSweepSeconds({ flights, solverFlights })).toBeCloseTo(
        searched * BATCH_FLIGHT_S.optimalDelay + (rows.length - searched) * BATCH_FLIGHT_S.fixedDelay, 10);
    }
  }, 120_000);

  it('i1 counts only searching representatives for each lit-group mask', () => {
    const candidates = [entry('a', 'Acme', 'E20', ''), entry('b', 'Acme', 'E22', '5'), entry('c', 'Acme', 'E24', 'P')];
    for (const size of [2, 3]) for (let mask = 0; mask < 2 ** size; mask++) {
      const litGroups = Array.from({ length: size }, (_, i) => Boolean(mask & (1 << i)));
      for (const autoDelay of [false, true]) for (const deploysOnCharge of [false, true]) {
        const assignments: number[][] = [];
        const visit = (prefix: number[]) => {
          if (prefix.length === size) {
            if (!prefix.every(i => i === prefix[0])) assignments.push(prefix);
            return;
          }
          for (let i = prefix.at(-1) ?? 0; i < candidates.length; i++) visit([...prefix, i]);
        };
        visit([]);
        const expected = assignments.filter(ids => {
          const lit = ids.filter((_, i) => litGroups[i]);
          return lit.length > 0 && (autoDelay || lit.includes(0) || deploysOnCharge && lit.every(i => i === 2));
        }).length;
        expect(batchSolverFlights({ candidates, groups: [{ groups: size, ordered: true, skipMirrors: true, litGroups }],
          includeSingles: false, autoDelay, deploysOnCharge, othersAuto: false })).toBe(expected);
      }
    }
  });

  it.each([4, 6])('152 allows the %s-ring in every aero model, wind and rod setting', n => {
    for (const model of ['kbf', 'eb', 'auto', 'supersonic', 'hybrid'] as const) {
      for (const launch of [DEFAULT_CONDITIONS,
        { ...DEFAULT_CONDITIONS, windAverage: 5 },
        { ...DEFAULT_CONDITIONS, windStdDev: 1 },
        { ...DEFAULT_CONDITIONS, windLevels: [{ altitude: 100, speed: 8, direction: 1 }] },
        { ...DEFAULT_CONDITIONS, launchRodAngleDeg: 5, launchRodAimDeg: 17 },
        { ...DEFAULT_CONDITIONS, windAverage: 5, windStdDev: 1, launchRodAngleDeg: 5, launchRodAimDeg: 73,
          windLevels: [{ altitude: 100, speed: 8, direction: 1 }] },
      ]) {
        const s = setup(n);
        expect(batchMirrorReason(s.tree, s.targetMountIds, {}, { ...settings, launch, model })).toBeNull();
      }
    }
  });
  it('152 merges both reflections and rotations of six-ring opposite pairs', () => {
    expect(batchMirrorMembers([0, 1, 2])).toEqual([
      [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0],
    ]);
    expect(batchMirrorMembers([0, 0, 1])).toEqual([[0, 0, 1], [0, 1, 0], [1, 0, 0]]);
    expect(batchMirrorMembers([1, 1, 1])).toEqual([[1, 1, 1]]);
  });
  it.each([4, 6])('152 Off preserves planned flights and exact kernel inputs for %s tubes', async n => {
    const s = setup(n), ring = batchRingSplits(s.tree, s.mounts);
    const candidates = [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')];
    const inp = input(s.tree, { ...s, candidates, autoDelay: false, includeSingles: false,
      splits: [ring.halves!, ...(ring.pairs ? [ring.pairs] : [])] });
    const deps = { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22', 1.1) }), nozzleFor: nozzles({}) };
    const handle = OrkRocket.buildTree(engineTree(rocket()));
    handle.setMotorById('mount', curve('E20'));
    const normal = handle.simulate(kernelSimOptions(DEFAULT_CONDITIONS));
    const calls: unknown[] = [];
    const realBuild = OrkRocket.buildTree, realSet = OrkRocket.prototype.setMotorById;
    vi.spyOn(OrkRocket, 'buildTree').mockImplementation(tree => { calls.push(['tree', structuredClone(tree)]); return realBuild(tree); });
    vi.spyOn(OrkRocket.prototype, 'setMotorById').mockImplementation(function (this: OrkRocket, id, spec) {
      calls.push(['motor', id, structuredClone(spec)]); return realSet.call(this, id, spec);
    });
    vi.spyOn(OrkRocket.prototype, 'simulate').mockImplementation(options => {
      calls.push(['simulate', structuredClone(options)]); return structuredClone(normal);
    });
    const full = await sweep(inp, deps), planned = structuredClone(calls);
    calls.length = 0;
    const off = await sweep({ ...inp, skipMirrors: false }, deps);
    expect(calls).toEqual(planned);
    const rows = (rs: BatchRow[]) => rs.map(r => ({ key: r.key, label: r.label, combo: r.combo, error: r.error,
      mirrors: r.mirrors, loadout: r.run?.batchMounts, delay: r.run?.delayResolution, motor: r.run?.motor,
      config: r.run?.motorConfig, comments: r.run?.comments, exitM: r.exitM }));
    expect(rows(off.rows)).toEqual(rows(full.rows));
    expect(full.rows).toHaveLength(n === 4 ? 2 : 8);
    if (process.env['B152_BASE'] === '1') {
      const { createHash } = await import('node:crypto');
      console.log('B152_OFF_PLAN', n, createHash('sha256').update(JSON.stringify({ planned, rows: rows(full.rows) })).digest('hex'));
    }
  }, 30_000);
  it.runIf(process.env['B152_MEASURE'] === '1')('152 measures ring symmetries and repeatability', async () => {
    if (process.env['B152_REUSE'] === '1') {
      const realBuild = OrkRocket.buildTree, handles = new Map<string, OrkRocket>();
      vi.spyOn(OrkRocket, 'buildTree').mockImplementation(tree => {
        const key = JSON.stringify(tree);
        if (!handles.has(key)) handles.set(key, realBuild(tree));
        return handles.get(key)!;
      });
    }
    const candidates = MOTOR_DB.filter(m => m.diameter === 24 && m.length <= 200
      && !delayConstraint(m) && policyDelayOptions(m).some(Number.isFinite)).slice(0, 3);
    const deps = { fetchSpec: fetchFrom(Object.fromEntries(candidates.map((m, i) => [m.motorId,
      { ...curve(m.designation, 1 + i / 10), diameter: m.diameter / 1000, length: m.length / 1000,
        ...(process.env['B152_FOUR_MASS'] === '1' ? { masses: curve(m.designation).masses.map(mass => mass * (1 + i / 10)) } : {}),
      }]))), nozzleFor: nozzles({}) };
    const fields = ['maxAltitude', 'maxVelocity', 'timeToApogee'] as const;
    for (const n of [4, 6]) for (const wind of [0, 5]) for (const tilt of [0, 5]) for (const offset of [0, 0.173]) {
      if (process.env['B152_BASE'] === '1' && (wind || tilt || offset)) continue;
      if (process.env['B152_FOUR_MASS'] === '1' && (n !== 4 || wind || tilt)) continue;
      const s = setup(n);
      for (const tube of motorMounts(s.tree)) tube['radialDirection'] = Number(tube['radialDirection']) + offset;
      s.tree.components[0]!.children![1]!.children!.find(c => c.type === 'trapezoidfinset')!['rotation'] = offset;
      const ring = batchRingSplits(s.tree, s.mounts);
      const inp = input(s.tree, { ...s, candidates, autoDelay: false, includeSingles: false,
        launch: { ...DEFAULT_CONDITIONS, windAverage: wind, windStdDev: 0, launchRodAngleDeg: tilt, launchRodAimDeg: 17 },
        splits: [ring.halves!, ...(ring.pairs ? [ring.pairs] : [])] });
      const full = await sweep(inp, deps), repeat = await sweep(inp, deps);
      const maxima = { repeat: [0, 0, 0], reflection: [0, 0, 0], rotation: [0, 0, 0] };
      const assignment = (r: BatchRow) => (JSON.parse(r.key.slice(r.key.indexOf(':') + 1)) as [string[], string][]).map(([, id]) => id);
      const measure = (kind: keyof typeof maxima, a: BatchRow, b: BatchRow) => {
        expect(a.error).toBeUndefined(); expect(b.error).toBeUndefined();
        fields.forEach((field, i) => { maxima[kind][i] = Math.max(maxima[kind][i]!, Math.abs(a.run![field] - b.run![field])); });
      };
      for (let i = 0; i < full.rows.length; i++) {
        const row = full.rows[i]!, a = assignment(row);
        measure('repeat', row, repeat.rows[i]!);
        for (let k = 0; k < a.length; k++) for (const kind of ['reflection', 'rotation'] as const) {
          const transformed = a.map((_, j) => a[(k + (kind === 'rotation' ? j : a.length - j)) % a.length]);
          const other = full.rows.find(r => r.run!.motorConfig === row.run!.motorConfig && JSON.stringify(assignment(r)) === JSON.stringify(transformed))!;
          measure(kind, row, other);
        }
      }
      console.log('B152_MEASURE', JSON.stringify({ n, wind, tilt, offset, ...maxima }));
    }
  }, 600_000);
  it('proves a synthetic four-ring, ignoring only names and paint', () => {
    const s = setup();
    motorMounts(s.tree)[1]!.name = 'Other name';
    motorMounts(s.tree)[1]!['color'] = '#abcdef';
    expect(batchMirrorReason(s.tree, s.targetMountIds, {}, settings)).toBeNull();
  });
  it('BH-9 accepts roundoff in tube geometry without changing the symmetry criteria', () => {
    const s = setup();
    const tube = motorMounts(s.tree)[1]!;
    tube['radialPosition'] = 0.05656839999999999;
    const ring = motorMounts(s.tree);
    ring.filter(t => t !== tube).forEach(t => { t['radialPosition'] = 0.0565684; });
    expect(batchMirrorReason(s.tree, s.targetMountIds, {}, settings)).toBeNull();
  });
  it.each(([
    ['component kind', (s: ReturnType<typeof setup>) => { motorMounts(s.tree)[1]!.type = 'bodytube'; }, 'same body tube'],
    ['inner diameter', (s: ReturnType<typeof setup>) => { motorMounts(s.tree)[1]!['thickness'] = 0.0006; }, 'inner diameters'],
    ['unknown bore', (s: ReturnType<typeof setup>) => { delete motorMounts(s.tree)[0]!['thickness']; }, 'inner diameters'],
    ['length', (s: ReturnType<typeof setup>) => { motorMounts(s.tree)[1]!['length'] = 0.21; }, 'lengths'],
    ['axial position', (s: ReturnType<typeof setup>) => { motorMounts(s.tree)[1]!.position = { method: 'bottom', offset: 0.01 }; }, 'axial positions'],
    ['radius', (s: ReturnType<typeof setup>) => { motorMounts(s.tree)[1]!['radialPosition'] = 0.0231; }, 'distances'],
    ['overhang', (s: ReturnType<typeof setup>) => { motorMounts(s.tree)[1]!['motorOverhang'] = 0.001; }, 'overhang'],
    ['retention', (s: ReturnType<typeof setup>) => { motorMounts(s.tree)[1]!['retention'] = 'different'; }, 'retention'],
    ['tube mass', (s: ReturnType<typeof setup>) => { motorMounts(s.tree)[1]!['overrideMass'] = 0.1; }, 'mass override'],
    ['attached child', (s: ReturnType<typeof setup>) => { motorMounts(s.tree)[1]!.children = [{ type: 'masscomponent', id: 'child' }]; }, 'Attached parts'],
    ['angle', (s: ReturnType<typeof setup>) => { motorMounts(s.tree)[1]!['radialDirection'] = Math.PI / 2 + 1e-5; }, 'equally spaced'],
    ['unknown angle', (s: ReturnType<typeof setup>) => { delete motorMounts(s.tree)[1]!['radialDirection']; }, 'known, equally spaced'],
    ['fin count', (s: ReturnType<typeof setup>) => { s.tree.components[0]!.children![1]!.children![0]!['finCount'] = 3; }, 'fins'],
    ['fin cant', (s: ReturnType<typeof setup>) => { s.tree.components[0]!.children![1]!.children![0]!['cant'] = 0.01; }, 'fins'],
    ['fin rotation', (s: ReturnType<typeof setup>) => { s.tree.components[0]!.children![1]!.children![0]!['rotation'] = 0.1; }, 'fins'],
    ['off-axis mass', (s: ReturnType<typeof setup>) => { s.tree.components[0]!.children![1]!.children!.push({ type: 'masscomponent', id: 'offset', radialPosition: 0.01 }); }, 'off the centreline'],
    ['attachment', (s: ReturnType<typeof setup>) => { s.tree.components[0]!.children![1]!.children!.push({ type: 'railbutton', id: 'button' }); }, 'attachment'],
    ['charge recovery', (s: ReturnType<typeof setup>) => { s.tree.components[0]!.children![1]!.children!.find(c => c.type === 'parachute')!['deployEvent'] = 'ejection'; }, 'recovery independent'],
    ['typed nozzle', (s: ReturnType<typeof setup>) => { s.tree.components[0]!['nozzleExitDiameter'] = 0; }, 'typed stage nozzle'],
    ['missing component identity', (s: ReturnType<typeof setup>) => { delete s.tree.components[0]!.children![0]!.id; }, 'unique identity'],
    ['another cluster', (s: ReturnType<typeof setup>) => { s.tree.components[0]!.children![1]!.children!.push({ type: 'innertube', id: 'extra', cluster: '3-ring' }); }, 'Another cluster'],
  ] as const).flatMap(([name, change, reason]) => [4, 6].map(n => ({ name, change, reason, n }))))(
    'disables when only $name differs on a $n-ring', ({ change, reason, n }) => {
    const s = setup(n);
    change(s);
    expect(batchMirrorReason(s.tree, s.targetMountIds, {}, settings)).toContain(reason);
  });
  it('152 reports the first failed design condition even with wind, tilt and another aero model', () => {
    const s = setup(6);
    motorMounts(s.tree)[1]!['length'] = 0.21;
    motorMounts(s.tree)[2]!['radialPosition'] = 0.03;
    expect(batchMirrorReason(s.tree, s.targetMountIds, {}, { ...settings, model: 'hybrid',
      launch: { ...DEFAULT_CONDITIONS, windAverage: 5, launchRodAngleDeg: 5 },
    })).toContain('lengths');
  });
  it.each([4, 6])('checks %s-tube configuration ignition, ignition delays and weighed hardware', n => {
    const s = setup(n);
    expect(batchMirrorReason(s.tree, s.targetMountIds, { ring1: { event: 'never', delay: 0 } }, settings)).toContain('identical ignition');
    expect(batchMirrorReason(s.tree, s.targetMountIds, { ring1: { event: 'automatic', delay: 1 } }, settings)).toContain('ignition-delay');
    const delayed = Object.fromEntries(s.targetMountIds.map(id => [id, { event: 'launch' as const, delay: 1 }]));
    expect(batchMirrorReason(s.tree, s.targetMountIds, delayed, settings)).toContain('together at launch');
    // Loaded fixed/Auto/plugged delays are replaced by the sweep's candidate policy.
    expect(batchMirrorReason(s.tree, s.targetMountIds, {}, { ...settings, assignedAutoDelays: { ring1: true } })).toBeNull();
    expect(batchMirrorReason(s.tree, s.targetMountIds, {}, { assignedMountMotors: { ring1: {
      spec: curve('Delay'), label: 'Delay', meta: { label: 'Delay' }, ignition: { event: 'automatic', delay: 0 },
    } }, launch: DEFAULT_CONDITIONS, model: 'kbf' })).toBeNull();
    expect(batchMirrorReason(s.tree, s.targetMountIds, {}, { assignedMountMotors: { ring1: {
      spec: { ...curve('Plugged'), ejectionDelay: Infinity }, label: 'Plugged', meta: { label: 'Plugged' }, ignition: { event: 'automatic', delay: 0 },
    } }, launch: DEFAULT_CONDITIONS, model: 'kbf' })).toBeNull();
    expect(batchMirrorReason(s.tree, s.targetMountIds, {}, { ...settings,
      weighed: { mountId: 'ring1', identity: 'Acme/E20', name: 'E20', pinned: false, perMotorShiftKg: 0.01, deltaKg: 0.01 },
    })).toContain('weighed');
  });
  it.each([4, 6].flatMap(n => [false, true].map(autoDelay => ({ n, autoDelay }))))(
    '152 replaces loaded ring delays with candidate policy: %j', async ({ n, autoDelay }) => {
    const s = setup(n), ring = batchRingSplits(s.tree, s.mounts);
    const candidates = MOTOR_DB.filter(m => m.diameter === 24 && m.length <= 200
      && !delayConstraint(m) && policyDelayOptions(m).some(Number.isFinite)).slice(0, 2);
    expect(candidates).toHaveLength(2);
    const assignedMountMotors = Object.fromEntries(s.targetMountIds.map((id, i) => [id, {
      spec: { ...curve(i % 2 ? 'Loaded B' : 'Loaded A'), ejectionDelay: i % 2 ? 7 : 5 },
      label: 'Loaded', meta: { label: 'Loaded', autoDelay: i % 2 === 0 },
      ignition: { event: 'automatic' as const, delay: 0 },
    }]));
    const fly = vi.spyOn(flightRunner, 'flyLaunch');
    const result = await sweep(input(s.tree, { ...s, candidates, autoDelay, includeSingles: false,
      splits: [ring.halves!], skipMirrors: true, assignedMountMotors,
      assignedMotors: Object.fromEntries(s.targetMountIds.map(id => [id, assignedMountMotors[id]!.spec])),
      assignedAutoDelays: Object.fromEntries(s.targetMountIds.map((id, i) => [id, i % 2 === 0])),
    }), { fetchSpec: fetchFrom(Object.fromEntries(candidates.map(m => [m.motorId,
      { ...curve(m.designation), diameter: m.diameter / 1000, length: m.length / 1000 }]))), nozzleFor: nozzles({}) });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]!.run).toBeDefined();
    expect(result.rows[0]!.mirrors).toHaveLength(1);
    expect(fly).toHaveBeenCalledTimes(1);
    const assigned = fly.mock.calls[0]![1].assigned;
    expect(assigned).toHaveLength(n);
    for (const [, mm] of assigned) {
      const candidate = candidates.find(m => m.motorId === mm.meta.motorId)!;
      expect(candidate).toBeDefined();
      expect(mm.spec.ejectionDelay).toBe(provisionalDelay(candidate));
      expect(mm.meta.autoDelay).toBe(autoDelay);
    }
  }, 60_000);
  it('152 r6 persists stored motor names in both sides of every mirror mapping', async () => {
    const s = setup(), ring = batchRingSplits(s.tree, s.mounts);
    const candidates = MOTOR_DB.filter(m => m.diameter === 24 && m.length <= 200
      && delayOptions(m).some(Number.isFinite)).slice(0, 2).map((m, i) => ({
      ...m, motorId: `ex:mirror-${i}`, manufacturerAbbrev: 'EX', realManufacturer: `Mirror maker ${i}`,
    }));
    expect(candidates).toHaveLength(2);
    const result = await sweep(input(s.tree, { ...s, candidates, autoDelay: false, includeSingles: false,
      splits: [ring.halves!], skipMirrors: true }), {
      fetchSpec: fetchFrom(Object.fromEntries(candidates.map(m => [m.motorId,
        { ...curve(m.designation), diameter: m.diameter / 1000, length: m.length / 1000 }]))), nozzleFor: nozzles({}),
    });
    expect(result.rows).toHaveLength(1);
    const row = result.rows[0]!;
    expect(row.error).toBeUndefined();
    const run = row.run!;
    const comment = commentsOf(run).find(c => c.text.startsWith('Skipped symmetric'))!.text;
    const storedNames = batchMotorNames(candidates, false), displayNames = batchMotorNames(candidates);
    const arrangement = (assignment: readonly number[]) => ring.halves!.mountGroups!.map((ids, k) =>
      `${ids.map(id => s.mounts.find(m => m.id === id)!.label).join(', ')}: ${storedNames.get(candidates[assignment[k]!]!.motorId)!}`).join('; ');
    expect(comment).toContain(`${arrangement([1, 0])} — same flight as ${arrangement([0, 1])}`);
    const table = runsToTable([run]);
    const exportedComment = table.rows[0]![table.headers.indexOf('Comments')];
    expect(exportedComment).toContain(comment);
    expect(runsToCsv([run])).toContain(comment);
    for (const candidate of candidates) {
      expect(run.motor).toContain(storedNames.get(candidate.motorId));
      expect(comment).not.toContain(displayNames.get(candidate.motorId));
      expect(row.mirrors![0]).toContain(displayNames.get(candidate.motorId));
    }
  }, 60_000);
  it.each([4, 6])('counts the %s-ring classes and all their members', n => {
    const s = setup(n), ring = batchRingSplits(s.tree, s.mounts);
    expect(mixedComboCount(3, batchSplitCombination(ring.halves!, { skipMirrors: true }))).toBe(3);
    expect(mixedComboCount(2, batchSplitCombination(ring.halves!, { skipMirrors: true }))).toBe(1);
    if (ring.pairs) {
      expect(mixedComboCount(2, batchSplitCombination(ring.pairs, { skipMirrors: true }))).toBe(2); // six 4+2 arrangements -> two classes
      expect(mixedComboCount(3, batchSplitCombination(ring.pairs, { skipMirrors: true }))).toBe(7); // eighteen 4+2 -> six; six 2+2+2 -> one
    }
    expect(batchMirrorMembers([0, 1])).toEqual([[0, 1], [1, 0]]);
  });
  it.each([
    { n: 4, wind: 0, tilt: 0, model: 'kbf' }, { n: 6, wind: 0, tilt: 0, model: 'kbf' },
    { n: 4, wind: 5, tilt: 5, model: 'eb' }, { n: 6, wind: 5, tilt: 5, model: 'auto' },
  ] as const)(
    'flies only representatives and records every skipped loadout: %j', async ({ n, wind, tilt, model }) => {
    const s = setup(n), ring = batchRingSplits(s.tree, s.mounts);
    const candidates = MOTOR_DB.filter(m => m.diameter === 24 && m.length <= 200
      && !delayConstraint(m) && policyDelayOptions(m).some(Number.isFinite)).slice(0, 3);
    expect(candidates).toHaveLength(3);
    const names = batchMotorNames(candidates);
    const inp = input(s.tree, { ...s, candidates, autoDelay: false, includeSingles: false, model,
      launch: { ...DEFAULT_CONDITIONS, windAverage: wind, windStdDev: wind ? 1 : 0,
        launchRodAngleDeg: tilt, launchRodAimDeg: 17,
        ...(wind ? { windLevels: [{ altitude: 100, speed: 8, direction: 1 }] } : {}),
      }, splits: [ring.halves!, ...(ring.pairs ? [ring.pairs] : [])] });
    // Real catalogue identities selected at runtime; synthetic curves isolate
    // permutation behavior from network access and catalogue curve revisions.
    const deps = { fetchSpec: fetchFrom(Object.fromEntries(candidates.map((m, i) => [m.motorId,
      { ...curve(m.designation, 1 + i / 10), diameter: m.diameter / 1000, length: m.length / 1000 }]))), nozzleFor: nozzles({}) };
    const full = await sweep(inp, deps);
    const reduced = await sweep({ ...inp, skipMirrors: true }, deps);
    expect(full.rows).toHaveLength(n === 4 ? 6 : 30);
    expect(reduced.rows).toHaveLength(n === 4 ? 3 : 10);
    expect(reduced.rows.every(r => r.run && !r.error)).toBe(true);
    expect(reduced.rows.filter(r => r.run!.motorConfig === 'mixed 4+2')).toHaveLength(n === 4 ? 0 : 6);
    expect(reduced.rows.filter(r => r.run!.motorConfig === 'mixed 2+2+2')).toHaveLength(n === 4 ? 0 : 1);
    expect(reduced.rows.reduce((sum, r) => sum + 1 + (r.mirrors?.length ?? 0), 0)).toBe(full.rows.length);
    const groupIds = (row: BatchRow) => JSON.parse(row.key.slice(row.key.indexOf(':') + 1)) as [string[], string][];
    const classKey = (row: BatchRow) => `${row.run!.motorConfig}:${groupIds(row).map(([, motor]) => motor).sort().join(',')}`;
    const classes = new Set(reduced.rows.map(classKey));
    expect(classes.size).toBe(reduced.rows.length);
    expect(new Set(full.rows.map(classKey))).toEqual(classes);
    for (const row of reduced.rows) {
      const representative = full.rows.find(r => r.key === row.key)!;
      expect(representative).toBeDefined();
      const comment = commentsOf(row.run!).find(c => c.text.startsWith('Skipped symmetric'))!;
      expect(comment.level).toBe('info');
      expect(comment.text).toContain('Delay and optimum delay are not shown');
      expect(comment.text).toContain('computed numbers can differ slightly from rounding (by millimetres in the app’s tests)');
      expect(comment.text).not.toContain('few millimetres');
      expect(commentLevelsAlign(row.run!)).toBe(true);
      for (const mirror of row.mirrors!) {
        expect(comment.text).toContain(`${mirror} — same flight as`);
        expect(runsToCsv([row.run!])).toContain(mirror);
      }
      expect(row.run!.batchMounts).toEqual(representative.run!.batchMounts);
      const members = full.rows.filter(r => classKey(r) === classKey(row));
      expect(members).toHaveLength(1 + row.mirrors!.length);
      for (const member of members) {
        if (member.key === row.key) continue;
        const arrangement = groupIds(member).map(([ids, motorId]) =>
          `${ids.map(id => member.run!.batchMounts!.find(m => m.mountId === id)!.mountName).join(', ')}: ${names.get(motorId)!}`).join('; ');
        expect(row.mirrors).toContain(arrangement);
      }
    }
    // Off is checked above against exact kernel inputs and fixed telemetry.
    // The opt-in characterization measures real repeat flights separately;
    // UUID-dependent motor iteration makes their floats unsuitable as a golden.
    const invalid = { ...inp, assignedIgnitions: { ring1: { event: 'never' as const, delay: 0 } }, skipMirrors: true };
    expect((await sweep(invalid, deps)).rows).toHaveLength(full.rows.length);
  }, 300_000); // The six-tube Auto case takes ~47 s locally and passed 120 s on a loaded CI shard (API deploy 49115611846).
});

it('r2 replaces refused secondary targets in matching and mixed ring flights', async () => {
  const setup = separateRing();
  const ring = batchRingSplits(setup.tree, setup.mounts);
  setup.tree.components[0]!.children!.find(n => n.id === 'bt')!.children!.push({
    ...motorMounts(setup.tree)[0]!, id: 'kept-refused', radialPosition: 0,
  });
  const result = await sweep(input(setup.tree, { ...setup, mounts: [...setup.mounts, { ...MOUNT, id: 'kept-refused' }],
    assignedMotors: { 'kept-refused': curve('Refused kept motor') }, refusedMountIds: [...setup.targetMountIds, 'kept-refused'],
    candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')],
    autoDelay: false, splits: [ring.halves!] }),
  { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({}) });
  expect(result.rows).toHaveLength(4);
  for (const row of result.rows) {
    expect(row.error).toBeUndefined();
    expect(row.run?.batchMounts).toHaveLength(5);
    expect(row.run?.batchMounts?.filter(m => m.mountId !== 'kept-refused').every(m => m.role === 'candidate' && m.motor !== null)).toBe(true);
    expect(row.run?.batchMounts?.find(m => m.mountId === 'kept-refused')).toMatchObject({ role: 'empty', motor: null });
    expect(row.run?.delayResolution?.mounts.some(m => m.mountId === 'kept-refused')).toBe(false);
  }
}, 60_000);

it.each([false, true])('J1 does not invent a charge when every target is unlit, Auto=%s', async autoDelay => {
  const setup = separateRing();
  const body = setup.tree.components[0]!.children![1]!;
  body.children!.find(m => m.id === 'chute')!.deployEvent = 'ejection';
  body.children!.push({ ...body.children!.find(m => m.id === 'ring0')!, id: 'kept', name: 'Kept', radialPosition: 0 });
  const out = await sweep(input(setup.tree, { ...setup, autoDelay,
    mounts: [...setup.mounts, { ...MOUNT, id: 'kept', label: 'Kept' }],
    candidates: [entry('p', 'Acme', 'E20', 'P')],
    assignedMotors: { kept: curve('E22') }, assignedMotorIds: { kept: 'kept' },
    assignedIgnitions: Object.fromEntries(setup.targetMountIds.map(id => [id, { event: 'never', delay: 0 }])),
  }), { fetchSpec: fetchFrom({ p: curve('E20') }), nozzleFor: nozzles({ p: 0.01, kept: 0.012 }) });
  expect(out.rows[0]?.error).toBeUndefined();
  expect(out.rows[0]?.optimumForPlugged).toBeUndefined();
  expect(out.rows[0]?.run?.comments).not.toContain('hypothetical charge');
  expect(out.rows[0]?.run?.comments).not.toContain('Infinity s');
  expect(out.rows[0]?.exitM).toBeCloseTo(0.012, 10);
}, 30_000);

it('Round 5 refuses an oversized candidate on a narrower matching target before installing any leg', async () => {
  const tree = rocket({ sideMount: true, deployEvent: 'apogee' });
  const tubes = motorMounts(tree);
  tubes.forEach((m, i) => {
    m.outerRadius = [16.90, 16.49][i]! / 2000 + 0.0005; m.thickness = 0.0005; m.name = i ? 'Narrow MMT' : 'Wide MMT';
  });
  const mounts = tubes.map((m, i) => ({ ...MOUNT, id: m.id!, label: i ? 'Narrow MMT' : 'Wide MMT', diameterMm: i ? 16 : 17 }));
  const candidate = { ...entry('a', 'Acme', 'D18', '5'), diameter: 18 };
  expect(motorDb.fitsMount(mounts[0]!.diameterMm, candidate)).toBe(true);
  expect(motorDb.fitsMount(mounts[1]!.diameterMm, candidate)).toBe(false);
  const fly = vi.spyOn(flightRunner, 'flyLaunch');
  const deps = { fetchSpec: fetchFrom({ a: { ...curve('D18'), diameter: 0.018 } }), nozzleFor: nozzles({}) };
  const inp = input(tree, { target: mounts[0]!, mounts, candidates: [candidate], autoDelay: false,
    targetMountIds: mounts.map(m => m.id) });
  const refused = await sweep(inp, deps);
  expect(refused.rows[0]!.run).toBeUndefined();
  expect(refused.rows[0]!.error).toContain('Motor diameter does not fit Narrow MMT');
  expect(fly).not.toHaveBeenCalled();
  const assumed = await sweep({ ...inp, mounts: [mounts[0]!, { ...mounts[1]!, boreAssumed: true }] }, deps);
  expect(assumed.rows[0]!.error).toBeUndefined();
  expect(assumed.rows[0]!.run!.batchMounts?.find(m => m.mountId === 'side')?.role).toBe('candidate');
  const off = await sweep({ ...inp, targetMountIds: undefined }, deps);
  expect(off.rows[0]!.error).toBeUndefined();
  expect(off.rows[0]!.run!.batchMounts?.find(m => m.mountId === 'side')?.role).toBe('empty');
}, 30000);

it('Round 5 validates each separate-ring mixed leg against its own bore', async () => {
  const setup = separateRing();
  motorMounts(setup.tree).forEach((m, i) => {
    m.outerRadius = (i % 2 ? 16.49 : 16.90) / 2000 + 0.0005; m.thickness = 0.0005;
    setup.mounts[i]!.diameterMm = i % 2 ? 16 : 17;
  });
  const ring = batchRingSplits(setup.tree, setup.mounts);
  const candidates = [{ ...entry('a', 'Acme', 'D18', '5'), diameter: 18 }, { ...entry('b', 'Acme', 'D13', '5'), diameter: 13 }];
  const fly = vi.spyOn(flightRunner, 'flyLaunch');
  const out = await sweep(input(setup.tree, { ...setup, candidates, autoDelay: false, splits: [ring.halves!] }),
    { fetchSpec: fetchFrom({ a: { ...curve('D18'), diameter: 0.018 }, b: { ...curve('D13'), diameter: 0.013 } }), nozzleFor: nozzles({}) });
  const mixed = out.rows.filter(r => r.combo);
  expect(mixed).toHaveLength(2);
  expect(mixed.filter(r => r.run)).toHaveLength(1);
  expect(mixed.find(r => r.error)?.error).toContain('Motor diameter does not fit MMT 2');
  expect(fly).toHaveBeenCalledTimes(2); // One fitting homogeneous row and one fitting arrangement.
  for (const [, options] of fly.mock.calls) {
    for (const [id, m] of options.assigned) {
      expect(motorDb.fitsMount(setup.mounts.find(target => target.id === id)!.diameterMm,
        { diameter: m.spec.diameter * 1000 })).toBe(true);
    }
  }
}, 30000);

it('124 sweeps every target with its own ignition, sums nozzle counts and freezes all roles', async () => {
  const setup = separateRing();
  const c = entry('a', 'Acme', 'E20', '5');
  const fly = vi.spyOn(flightRunner, 'flyLaunch');
  const ignitions = Object.fromEntries(setup.mounts.map((m, i) => [m.id,
    { event: 'launch' as const, delay: i % 2 ? 0.4 : 0 }]));
  const inp = input(setup.tree, { ...setup, candidates: [c], autoDelay: false, assignedIgnitions: ignitions });
  const result = await sweep(inp,
    { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({ a: 0.01 }) });
  const row = result.rows[0]!;
  expect(row.error).toBeUndefined();
  expect(row.exitM).toBeCloseTo(0.02, 10);
  expect(row.run!.motorCount).toBe(4);
  expect(row.run!.batchTargetMountIds).toEqual(setup.targetMountIds);
  expect(row.run!.batchMounts?.map(m => [m.mountId, m.role])).toEqual(setup.mounts.map(m => [m.id, 'candidate']));
  expect(fly.mock.calls[0]![1].assigned.map(([id, m]) => [id, m.ignition])).toEqual(Object.entries(ignitions));
  expect(exportedMountCells(row.run!)).toEqual(['MMT 1; MMT 2; MMT 3; MMT 4', '']);
  expect(batchLoadoutText(row.run!)).toBe('E20 in MMT 1, MMT 2, MMT 3, MMT 4');
  const table = runsToTable([row.run!]);
  expect(['Batch candidate mount', 'Batch other mounts'].map(header => table.rows[0]?.[table.headers.indexOf(header)]))
    .toEqual(['MMT 1; MMT 2; MMT 3; MMT 4', '']);
  expect(batchLoadoutText(row.run!)).toBe('E20 in MMT 1, MMT 2, MMT 3, MMT 4');
  expect(table.rows[0]![table.headers.indexOf('Motor count')]).toBe(4);
  const printed = designPrintHtml({ tree: setup.tree, info: inp.info, units: INITIAL_UNITS,
    radiusMode: 'diameter', withMotors: true, appVersion: 'test', run: row.run!, changedSince: [] });
  expect(printed).toContain('Motor count (installed in candidate mounts): 4');
  expect(printed).toContain('Complete flight motor count: 4');
  expect(printed).toContain('E20 in MMT 1, MMT 2, MMT 3, MMT 4');
  expect(row.run!.delayResolution!.mounts).toHaveLength(4);
}, 30000);

it('124 excludes a candidate too long for any target and names that mount', async () => {
  const setup = separateRing(); setup.mounts[2]!.maxMotorLengthM = 0.06;
  const result = await sweep(input(setup.tree, { ...setup,
    candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')],
    splits: [batchRingSplits(setup.tree, setup.mounts).halves!] }),
    { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({}) });
  expect(result.rows[0]!.run).toBeUndefined();
  expect(result.rows[0]!.error).toContain('max motor length in MMT 3');
  expect(result.rows).toHaveLength(4);
  expect(result.rows.every(r => !r.run && r.error?.includes('max motor length in MMT 3'))).toBe(true);
}, 60_000);

it('124 weighed hardware follows its own target only, including a non-selected mount', async () => {
  const setup = separateRing();
  const cands = [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')];
  const fetchSpec = fetchFrom({ a: curve('E20'), b: curve('E22') });
  const fly = vi.spyOn(flightRunner, 'flyLaunch');
  const weighed = { mountId: 'ring2', identity: 'Acme/E20', pinned: false, name: 'E20', perMotorShiftKg: 0.1, deltaKg: 0.1 };
  const result = await sweep(input(setup.tree, { ...setup, candidates: cands, autoDelay: false, weighed }), { fetchSpec, nozzleFor: nozzles({}) });
  expect(result.rows.every(r => r.run)).toBe(true);
  const masses = (i: number) => fly.mock.calls[i]![1].assigned.map(([id, m]) => [id, m.spec.masses[0]]);
  expect(masses(0)).toEqual(setup.mounts.map(m => [m.id, m.id === weighed.mountId ? 0.17 : 0.07]));
  expect(masses(1)).toEqual(setup.mounts.map(m => [m.id, 0.07]));
  expect(result.rows[0]!.run!.launchMass! - result.rows[1]!.run!.launchMass!).toBeCloseTo(0.1, 6);
}, 30000);

it.each([4, 6])('Round 4: 125 flies every separate %s-ring arrangement into symmetric tube groups', async n => {
  const setup = separateRing(n);
  const ring = batchRingSplits(setup.tree, setup.mounts);
  const cands = [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5'),
    ...(n === 6 ? [entry('c', 'Acme', 'E24', '5')] : [])];
  const fly = vi.spyOn(flightRunner, 'flyLaunch');
  const result = await sweep(input(setup.tree, { ...setup, candidates: cands, autoDelay: false,
    splits: [ring.halves!, ...(ring.pairs ? [ring.pairs] : [])] }),
  { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22', 1.1), c: curve('E24', 1.2) }), nozzleFor: nozzles({ a: 0.01, b: 0.012, c: 0.014 }) });
  expect(result.rows).toHaveLength(n === 4 ? 4 : 33);
  expect(new Set(result.rows.map(r => r.key)).size).toBe(result.rows.length);
  expect(result.rows.every(r => r.run && !r.error)).toBe(true);
  expect(result.rows[cands.length]!.run!.motorConfig).toBe(n === 4 ? 'mixed 2+2' : 'mixed 3+3');
  expect(result.rows[cands.length]!.run!.motor).toBe(`${n / 2}× Acme E20 + ${n / 2}× Acme E22`);
  if (n === 6) {
    expect(result.rows.filter(r => r.run!.motorConfig === 'mixed 3+3')).toHaveLength(6);
    expect(result.rows.filter(r => r.run!.motorConfig === 'mixed 4+2')).toHaveLength(18);
    expect(result.rows.filter(r => r.run!.motorConfig === 'mixed 2+2+2')).toHaveLength(6);
  }
  for (let index = cands.length; index < result.rows.length; index++) {
    const assigned = fly.mock.calls[index]![1].assigned;
    expect(assigned).toHaveLength(n);
    const run = result.rows[index]!.run!;
    expect(run.batchMounts?.every(m => m.role === 'candidate')).toBe(true);
    const split = n === 4 || run.motorConfig === 'mixed 3+3' ? ring.halves! : ring.pairs!;
    const expectedGroups = new Map(split.mountGroups!.flatMap((ids, group) => ids.map(id => [id, group + 1])));
    const paths = motorMountPaths(setup.tree);
    expect(run.groupDelays).toEqual(split.mountGroups!.map((ids, i) => ({ group: i + 1,
      mounts: ids.map(id => ({ mountPath: paths.get(id), delayS: 5 })),
    })));
    for (const mount of run.delayResolution!.mounts) {
      const identity = { mountPath: `mp1:stage[0]/bodytube[0]/innertube[${mount.mountId.slice(4)}]`,
        group: expectedGroups.get(mount.mountId), count: 1 };
      expect(mount).toMatchObject(identity);
      expect(run.batchMounts!.find(m => m.mountId === mount.mountId)).toMatchObject(identity);
    }
    expect(result.rows[index]!.run!.motorCount).toBe(n);
    const moment = assigned.reduce((sum, [id, mm]) => {
      const angle = Number(findMount(id)['radialDirection']);
      return [sum[0]! + mm.spec.thrusts[1]! * Math.cos(angle), sum[1]! + mm.spec.thrusts[1]! * Math.sin(angle)];
    }, [0, 0]);
    expect(Math.hypot(...moment)).toBeLessThan(1e-10);
  }
  function findMount(id: string) { return motorMounts(setup.tree).find(m => m.id === id)!; }
}, 120_000); // The six-tube case flies 33 arrangements under coverage too.

it('124 resolves Auto separately on every target, and fixed-delay targets retain Never ignition', async () => {
  const setup = separateRing();
  const c = entry('a', 'Acme', 'E20', '5');
  const assignedIgnitions: BatchSweepInput['assignedIgnitions'] = Object.fromEntries(setup.mounts.map((m, i) => [m.id,
    { event: 'launch' as const, delay: i % 2 ? 1.1 : 0 }]));
  const out = await sweep(input(setup.tree, { ...setup, candidates: [c], assignedIgnitions }),
    { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) });
  expect(out.rows[0]!.error).toBeUndefined();
  expect(out.rows[0]!.run!.delayResolution!.mounts).toHaveLength(4);
  expect(out.rows[0]!.run!.delayResolution!.mounts.every(m => m.mode === 'auto' && m.status === 'resolved')).toBe(true);
  assignedIgnitions.ring3!.event = 'never';
  const fixed = await sweep(input(setup.tree, { ...setup, candidates: [c], assignedIgnitions, autoDelay: false }),
    { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) });
  expect(fixed.rows[0]!.error).toBeUndefined();
  const run = fixed.rows[0]!.run!;
  expect(run.batchMounts?.find(m => m.mountId === 'ring3')?.ignition).toBe('never');
  expect(batchLoadoutText(run)).toContain('never ignites');
  const exported = runsToTable([run]);
  expect(exported.rows[0]![exported.headers.indexOf('Delay (s)')]).toBe(run.delayS);
  for (const label of ['Delay by mount (s)', 'Optimal delay by mount (s)', 'Recommended delay by mount (s)']) {
    expect(exported.rows[0]![exported.headers.indexOf(label)]).toContain('did not ignite');
  }
  expect(run.delayResolution!.mounts).toHaveLength(4);
  expect(run.delayResolution!.mounts.every(m => m.mode === 'manual' && m.status === 'fixed')).toBe(true);
}, 30000);

it.each(['ring1', 'ring2'])('Round 2 carries weighed hardware and provenance on separate-ring mixed leg %s', async mountId => {
  const setup = separateRing();
  const cands = [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')];
  const motor = mountId === 'ring1' ? 'E22' : 'E20';
  const weighed = { mountId, identity: `Acme/${motor}`, pinned: false, name: motor, perMotorShiftKg: 0.1, deltaKg: 0.1 };
  const base = input(setup.tree, { ...setup, candidates: cands, autoDelay: false,
    splits: [batchRingSplits(setup.tree, setup.mounts).halves!] });
  const deps = { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({}) };
  const control = await sweep(base, deps);
  const fly = vi.spyOn(flightRunner, 'flyLaunch');
  const result = await sweep({ ...base, weighed }, deps);
  const mixedIndex = result.rows.findIndex(r => r.combo && r.weighed);
  const mixed = result.rows[mixedIndex]!;
  const bare = control.rows.find(r => r.combo)!;
  expect(mixed.error).toBeUndefined();
  expect(mixed.run!.launchMass! - bare.run!.launchMass!).toBeCloseTo(0.1, 8);
  expect(mixed.run!.motorSetKey).toBe(`${bare.run!.motorSetKey}|hw:1000`);
  expect(mixed.weighed).toBe(true);
  expect(mixed.run!.motorDataKey).toBe(bare.run!.motorDataKey);
  expect(mixed.run!.motorDataKeys).toEqual(bare.run!.motorDataKeys);
  const assigned = fly.mock.calls[mixedIndex]![1].assigned;
  expect(assigned.find(([id]) => id === weighed.mountId)![1].spec.masses[0]).toBeCloseTo(0.17, 8);
  const ordinary = await flyLaunch(OrkRocket.buildTree(engineTree(setup.tree)), {
    ...fly.mock.calls[mixedIndex]![1], assigned: assigned.map(([id, mm]) => [id, id === weighed.mountId
      ? { ...mm, spec: { ...curve(motor), masses: curve(motor).masses.map(m => m + 0.1) } } : mm]),
  });
  expect(mixed.run!.launchMass).toBeCloseTo(ordinary.result.series.mass[0]!, 3);
}, 30000);

it('Round 2 empty targets retain own ignition defaults', async () => {
  const setup = separateRing();
  const tree = { ...setup.tree, ignitionDefaults: { ring1: { event: 'launch' as const, delay: 1 } } };
  const fly = vi.spyOn(flightRunner, 'flyLaunch');
  const out = await sweep(input(tree, { ...setup, tree, candidates: [entry('a', 'Acme', 'E20', '5')], autoDelay: false }),
    { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) });
  expect(out.rows[0]!.error).toBeUndefined();
  expect(fly.mock.calls[0]![1].assigned.find(([id]) => id === 'ring1')![1].ignition).toEqual({ event: 'launch', delay: 1 });
}, 30000);

it.each(['never', 'burnout', 'ejectioncharge'] as const)('S3a-3 keeps an unlit %s background motor aboard without probing', async event => {
  const setup = separateRing();
  const out = await sweep(input(setup.tree, { ...setup, targetMountIds: [setup.target.id],
    candidates: [entry('a', 'Acme', 'E20', '5')], autoDelay: false,
    assignedMotors: { ring3: curve('E22') }, assignedAutoDelays: { ring3: true },
    assignedIgnitions: { ring3: { event, delay: 0 } },
  }), { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) });
  expect(out.rows[0]!.error).toBeUndefined();
  expect(out.rows[0]!.run!.delayResolution).toMatchObject({ probes: 0 });
  expect(out.rows[0]!.run!.delayResolution!.mounts.find(m => m.mountId === 'ring3')).toMatchObject({
    mode: 'manual', flownDelay: curve('E22').ejectionDelay, rawOptimum: null,
  });
  expect(out.rows[0]!.run!.batchMounts?.find(m => m.mountId === 'ring3')).toMatchObject({ role: 'kept', ignition: 'never' });
}, 30000);

it.each(['never', 'burnout', 'ejectioncharge'] as const)('Round 2 Auto excludes an unlit %s target from solving', async event => {
  const setup = separateRing();
  const fly = vi.spyOn(flightRunner, 'flyLaunch');
  const out = await sweep(input(setup.tree, { ...setup, candidates: [entry('a', 'Acme', 'E20', '5')],
    assignedIgnitions: { ring3: { event, delay: 0 } } }),
    { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) });
  expect(out.rows[0]!.error).toBeUndefined();
  expect(out.rows[0]!.run!.delayResolution!.mounts.find(m => m.mountId === 'ring3')?.mode).toBe('manual');
  expect(fly.mock.calls[0]![1].assigned.find(([id]) => id === 'ring3')![1].meta.autoDelay).toBe(false);
  expect(out.rows[0]!.run!.batchMounts?.find(m => m.mountId === 'ring3')?.ignition).toBe('never');
  const printed = designPrintHtml({ tree: setup.tree, info: input(setup.tree).info, units: INITIAL_UNITS,
    radiusMode: 'diameter', withMotors: true, appVersion: 'test', run: out.rows[0]!.run!, changedSince: [] });
  expect(printed).toContain('including 1 that never ignite');
  expect(printed).toContain('<td>Did not ignite</td>');
  const primary = await sweep(input(setup.tree, { ...setup, candidates: [entry('a', 'Acme', 'E20', '5')],
    assignedIgnitions: { ring0: { event, delay: 0 } } }),
    { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) });
  expect(primary.rows[0]!.error).toBeUndefined();
  expect(primary.rows[0]!.run!.delayResolution!.mounts.find(m => m.mountId === 'ring0')?.mode).toBe('manual');
  expect(primary.rows[0]!.label).not.toContain('automatic delay');
}, 30000);

it.each([4, 6])('Round 2 enumerates both arrangements for distinct ignition groups in a %s-ring', async n => {
  const setup = separateRing(n);
  const ring = batchRingSplits(setup.tree, setup.mounts);
  const splits = [ring.halves!, ...(ring.pairs ? [ring.pairs] : [])];
  const cands = [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')];
  const fly = vi.spyOn(flightRunner, 'flyLaunch');
  const inp = input(setup.tree, { ...setup, splits, candidates: cands, autoDelay: false,
    assignedIgnitions: { ring1: { event: 'launch', delay: 1 }, ring3: { event: 'launch', delay: 1 } } });
  const deps = { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22', 1.1) }), nozzleFor: nozzles({}) };
  const out = await sweep(inp, deps);
  expect(out.rows).toHaveLength(n === 4 ? 4 : 10);
  expect(new Set(out.rows.map(r => r.key)).size).toBe(out.rows.length);
  expect(out.rows.every(r => r.run && !r.error)).toBe(true);
  const vectors = fly.mock.calls.slice(cands.length).map(([, options]) => Object.fromEntries(options.assigned.map(([id, m]) => [id, m.meta.motorId])));
  expect(vectors).toContainEqual(Object.fromEntries(setup.mounts.map((m, i) => [m.id, i % 2 ? 'a' : 'b'])));
  expect(vectors).toContainEqual(Object.fromEntries(setup.mounts.map((m, i) => [m.id, i % 2 ? 'b' : 'a'])));
  const reversed = await sweep({ ...inp, candidates: [...cands].reverse() }, deps);
  expect(reversed.rows.map(r => r.key).sort()).toEqual(out.rows.map(r => r.key).sort());
}, 60000);

it.each([0, 0.03])('Round 3 matching mixed loadout preserves the typed stage exit %s m', async exit => {
  const setup = separateRing();
  setup.tree.components[0]!.nozzleExitDiameter = exit;
  const split = batchRingSplits(setup.tree, setup.mounts).halves!;
  const ids = Object.fromEntries(split.mountGroups!.flatMap((group, k) => group.map(id => [id, k ? 'b' : 'a'])));
  const result = await sweep(input(setup.tree, { ...setup, autoDelay: false, splits: [split],
    candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')], assignedMotorIds: ids,
    assignedIgnitions: { ring1: { event: 'launch', delay: 1 } } }),
  { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({ a: 0.01, b: 0.012 }) });
  const mixed = result.rows.find(r => r.combo)!;
  expect(mixed.error).toBeUndefined();
  expect(mixed.exitM).toBe(exit);
  expect(mixed.run!.nozzleStages).toEqual(exit ? ['Sustainer'] : undefined);
  expect(mixed.run!.batchTargetMountIds).toEqual(split.mountGroups!.flat());
  // KS2 r3: real separate mounts share Launch's published-area provenance too.
  expect(mixed.run!.designKey).toBe(designPageKey(designState(setup.tree,
    Object.fromEntries(Object.entries(ids).map(([id, motorId]) => [id,
      loadedMotor(motorId, motorId === 'a' ? 'E20' : 'E22')]))),
  id => id === 'a' ? 0.01 : 0.012).designKey);
  expect(result.rows.filter(r => r.combo)[1]!.exitM).toBeCloseTo(Math.sqrt(2 * 0.01 ** 2 + 2 * 0.012 ** 2), 12);
}, 60_000);

it('Round 3 weighed synchronous groups enumerate and key both arrangements independent of candidate order', async () => {
  const setup = separateRing();
  const candidates = [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')];
  const weighed = { mountId: 'ring1', identity: 'Acme/E20', pinned: false, name: 'E20', perMotorShiftKg: 0.1, deltaKg: 0.1 };
  const inp = input(setup.tree, { ...setup, candidates, weighed, autoDelay: false,
    splits: [batchRingSplits(setup.tree, setup.mounts).halves!] });
  const deps = { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({}) };
  const out = await sweep(inp, deps);
  const mixed = out.rows.filter(r => r.combo);
  expect(mixed).toHaveLength(2);
  expect(mixed.every(r => r.run && !r.error)).toBe(true);
  expect(new Set(mixed.map(r => r.key)).size).toBe(2);
  expect(mixed.filter(r => r.weighed)).toHaveLength(1);
  expect(Math.abs(mixed[0]!.run!.launchMass! - mixed[1]!.run!.launchMass!)).toBeCloseTo(0.1, 8);
  const reversed = await sweep({ ...inp, candidates: [...candidates].reverse() }, deps);
  expect(reversed.rows.map(r => r.key).sort()).toEqual(out.rows.map(r => r.key).sort());
}, 60_000);

it('Round 4 synchronous overhang groups fly and key both mass arrangements', async () => {
  const setup = separateRing();
  for (const mount of motorMounts(setup.tree)) mount.motorOverhang = ['ring0', 'ring2'].includes(mount.id!) ? 0 : 0.08;
  const candidates = [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')];
  const fly = vi.spyOn(flightRunner, 'flyLaunch');
  const inp = input(setup.tree, { ...setup, candidates, autoDelay: false,
    splits: [batchRingSplits(setup.tree, setup.mounts).halves!] });
  const deps = { fetchSpec: fetchFrom({ a: curve('E20'), b: { ...curve('E22'), masses: curve('E22').masses.map(m => m + 0.1) } }),
    nozzleFor: nozzles({}) };
  const out = await sweep(inp, deps);
  const mixed = out.rows.filter(r => r.combo);
  expect(mixed).toHaveLength(2);
  expect(mixed.every(r => r.run && !r.error)).toBe(true);
  expect(new Set(mixed.map(r => r.key)).size).toBe(2);
  expect(Math.abs(mixed[0]!.run!.launchCG! - mixed[1]!.run!.launchCG!)).toBeGreaterThan(0.001);
  expect(Math.abs(mixed[0]!.run!.launchStaticMarginCal! - mixed[1]!.run!.launchStaticMarginCal!)).toBeGreaterThan(0.01);
  for (const row of mixed) {
    const options = fly.mock.calls[out.rows.indexOf(row)]![1];
    const ordinary = await simulateDesign(designState(setup.tree, Object.fromEntries(options.assigned)),
      { aero: provenanceAero, yieldToUi: noYield });
    expect(row.run!.launchCG).toBeCloseTo(ordinary.run.launchCG!, 6);
  }
  console.log('Round 4 unequal-overhang SI:', mixed.map(r => ({ key: r.key, launchCGM: r.run!.launchCG,
    staticMarginCal: r.run!.launchStaticMarginCal })));
  const reversed = await sweep({ ...inp, candidates: [...candidates].reverse() }, deps);
  expect(reversed.rows.map(r => r.key).sort()).toEqual(out.rows.map(r => r.key).sort());
}, 30000);

it('Round 4 synchronous reversed loaded pairs retain nozzle OFF and match ordinary Launch', async () => {
  const setup = separateRing();
  setup.tree.components[0]!.nozzleExitDiameter = 0;
  const split = batchRingSplits(setup.tree, setup.mounts).halves!;
  const ids = Object.fromEntries(split.mountGroups!.flatMap((group, k) => group.map(id => [id, k ? 'a' : 'b'])));
  const fly = vi.spyOn(flightRunner, 'flyLaunch');
  const result = await sweep(input(setup.tree, { ...setup, autoDelay: false, splits: [split], assignedMotorIds: ids,
    candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5')] }),
  { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22', 1.1) }), nozzleFor: nozzles({ a: 0.01, b: 0.012 }) });
  const index = fly.mock.calls.findIndex(([, options]) => options.assigned.every(([id, mm]) => mm.meta.motorId === ids[id]));
  expect(index).toBeGreaterThanOrEqual(0);
  const row = result.rows[index]!;
  expect(row.error).toBeUndefined();
  expect(row.exitM).toBe(0);
  expect(row.run!.nozzleStages).toBeUndefined();
  const ordinary = await simulateDesign(designState(setup.tree, Object.fromEntries(fly.mock.calls[index]![1].assigned)),
    { aero: provenanceAero, yieldToUi: noYield });
  expect(row.run!.launchMass).toBeCloseTo(ordinary.run.launchMass!, 6);
  expect(row.run!.maxAltitude).toBeCloseTo(ordinary.run.maxAltitude!, 6);
  console.log('Round 4 loaded OFF SI:', { batchApogeeM: row.run!.maxAltitude, launchApogeeM: ordinary.run.maxAltitude });
}, 60_000);

it.each([4, 6])('Round 4 retains v0.200 cluster-split %s-ring counts and multiset keys', async n => {
  const tree = clusterRocket(n === 4 ? '4-ring' : '6-ring', 'apogee');
  const halves = splitClusterTree(tree, 'mount')!;
  const pairs = n === 6 ? splitClusterPairsTree(tree, 'mount')! : null;
  const cands = [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '5'), entry('c', 'Acme', 'E24', '5')];
  const result = await sweep(input(tree, { target: { ...MOUNT, motorCount: n }, candidates: cands, autoDelay: false,
    splits: [halves, ...(pairs ? [pairs] : [])] }),
  { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22', 1.1), c: curve('E24', 1.2) }), nozzleFor: nozzles({}) });
  expect(result.rows).toHaveLength(n === 4 ? 6 : 13);
  expect(result.rows.every(r => r.run && !r.error)).toBe(true);
  expect(result.rows.filter(r => r.run!.motorConfig === `mixed ${n / 2}+${n / 2}`).map(r => r.key)).toEqual(
    [['a', 'b'], ['a', 'c'], ['b', 'c']].map(ids => batchRowKey(`mixed ${n / 2}+${n / 2}`, ids)));
  if (n === 6) {
    expect(result.rows.filter(r => r.run!.motorConfig === 'mixed 4+2')).toHaveLength(6);
    expect(result.rows.filter(r => r.run!.motorConfig === 'mixed 2+2+2')).toHaveLength(1);
  }
}, 30000);

it('Round 3 plugged exception provenance preserves unlit legs in both passes', async () => {
  const setup = separateRing();
  setup.tree.components[0]!.children![1]!.children!.find(c => c.id === 'chute')!.deployEvent = 'ejection';
  const fly = vi.spyOn(flightRunner, 'flyLaunch');
  const out = await sweep(input(setup.tree, { ...setup, autoDelay: false,
    candidates: [entry('a', 'Acme', 'E20', 'P'), entry('b', 'Acme', 'E22', 'P')],
    splits: [batchRingSplits(setup.tree, setup.mounts).halves!],
    assignedIgnitions: { ring3: { event: 'never', delay: 0 } } }),
  { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({}) });
  for (const [i, row] of out.rows.entries()) {
    expect(row.error).toBeUndefined();
    const assigned = fly.mock.calls[i]![1].assigned;
    const unlit = assigned.find(([id]) => id === 'ring3')![1];
    expect(unlit.meta.autoDelay).toBe(false);
    expect(unlit.spec.ejectionDelay).toBe(Infinity);
    if (row.combo) {
      const mountPath = motorMountPaths(setup.tree).get('ring3');
      expect(row.run?.groupDelays?.flatMap(group => group.mounts)).toContainEqual({ mountPath, delayS: null, ignited: false });
    }
    const current = designPageKey(designState(setup.tree, Object.fromEntries(assigned.map(([id, mm]) => [id,
      mm.meta.autoDelay ? { ...mm, spec: { ...mm.spec, ejectionDelay: Infinity } } : mm]))));
    expect(row.run!.motorSetKey).toBe(current.motorSetKey);
    expect(changedSinceRun(row.run!, current)).toEqual([]);
    expect(canReplayDelays(row.run!.delayResolution, assigned, assigned[0]![0], row.run!.delayS, true)).toBe(true);
  }
}, 60000);

it('leaves the group delay null when a delayed start occurs after the flight cutoff', async () => {
  const setup = separateRing();
  const result = await sweep(input(setup.tree, { ...setup, autoDelay: false,
    launch: { ...DEFAULT_CONDITIONS, maxFlightTimeS: 5 },
    candidates: [entry('a', 'Acme', 'E20', '5'), entry('b', 'Acme', 'E22', '7')],
    splits: [batchRingSplits(setup.tree, setup.mounts).halves!],
    assignedIgnitions: { ring3: { event: 'launch', delay: 20 } },
  }), { fetchSpec: fetchFrom({ a: curve('E20'), b: curve('E22') }), nozzleFor: nozzles({}) });
  const mixed = result.rows.find(row => row.combo);
  expect(mixed?.error).toBeUndefined();
  const path = motorMountPaths(setup.tree).get('ring3');
  const mounts = mixed?.run?.groupDelays?.flatMap(group => group.mounts);
  expect(mounts).toContainEqual({ mountPath: path, delayS: null, ignited: false });
  expect(mounts?.filter(mount => Number.isFinite(mount.delayS))).toHaveLength(3);
}, 60_000);

describe('targetDelaySearch: a checked plugged-only variant beside an unknown-policy plugged motor (closure check)', () => {
  const unknownPlugged = { motorId: 'u', designation: 'I599N-P', manufacturerAbbrev: 'AeroTech', delays: 'P', type: 'reload' } as unknown as Parameters<typeof targetDelaySearch>[0][number];
  const checkedPlugged = { ...unknownPlugged, motorId: 'c', designation: 'HP-I65W', batchDelay: Infinity };
  const withDelay = { ...unknownPlugged, motorId: 'd', designation: 'H128W', delays: '6,10' };
  it('keeps the legacy hypothetical charge on the unknown motor and leaves the checked variant plugged', () => {
    const search = targetDelaySearch([checkedPlugged, unknownPlugged], false, true);
    expect([...search.plugged]).toEqual([unknownPlugged]);
    expect(search.auto.has(unknownPlugged)).toBe(true);
    expect(search.auto.has(checkedPlugged)).toBe(false);
  });
  it('does not invent a charge when another lit motor has its own', () => {
    expect(targetDelaySearch([withDelay, unknownPlugged], false, true).plugged.size).toBe(0);
  });
});
