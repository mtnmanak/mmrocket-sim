// @vitest-environment happy-dom
import { flushTestAutosave } from '../appTestAutosave.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { StrictMode, act } from 'react';
import { strFromU8, unzipSync } from 'fflate';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrkRocket, type ComponentNode, type IgnitionEvent, type MotorSpec, type RocketTree } from '@online-openrocket/engine';
import { PrefsProvider, usePrefs } from '../prefs/PrefsContext.js';
import { uiToSi } from '../prefs/units.js';
import { appendRunComment, mainFlightStoppedClimbing, type DesignMatchKey, type SimRun } from '../services/simReport.js';
import { MOTOR_DB, MOTOR_DB_DATE, fitsMount, getCatalogue, impulseClassesForMount, isAvailable, setCatalogueOverlay } from '../services/motorDb.js';
import { batchLoadoutText } from '../services/batchLoadout.js';
import { defaultBoundaryRuns, defaultOracleUnits } from '../services/defaultSafetyOracle.testSupport.js';
import { BATCH_MY_MOTORS_KEY, loadBatchMyMotors } from '../services/batchMyMotors.js';
import { addExMotors, exToMotorSpec, parseEng } from '../services/exMotors.js';
import { noteText } from '../services/noteField.js';
import { labelMotor } from '../services/motorLabels.testSupport.js';
import { delayPolicy, policyDelayOptions } from '../services/motorDelayPolicy.js';
import * as catalogue from './useCatalogue.js';
import { testMotor, testResolution } from '../services/autoDelay.testSupport.js';
import { DEFAULT_CONDITIONS, type LaunchConditions } from './LaunchPanel.js';
import { BatchSimulate } from './BatchSimulate.js';
import { BATCH_TABLE_ROWS, batchCapNote } from '../services/batchCriteria.js';
import {
  batchMotorNames, candidateIdentity, expandBatchCandidates, mixedComboCount, runBatchSweep, type BatchMountOption, type BatchRow, type BatchSweepHooks, type BatchWeighed,
} from '../services/batchSweep.js';
import * as batchSweepService from '../services/batchSweep.js';
import { curve, entry, fetchFrom, input, nozzles, rocket } from '../services/batchSweep.testSupport.js';
import * as treeModel from '../tree/treeModel.js';
import { downloadBlob, onExportDownloadFallback } from '../services/saveFile.js';
import { addRuns, loadRuns } from '../services/simStore.js';
import { importedSummaryRuns } from '../services/orkFlightData.js';
import { asymmetricThrustWarnings } from '../services/asymmetricThrust.js';
import { balanceMotor, balanceTree } from '../services/asymmetricThrust.testSupport.js';
import { motorFitWarnings } from '../services/motorFitWarnings.js';
import * as designFingerprint from '../services/designFingerprint.js';
import { importOrk } from '../services/orkFile.js';
import { loadCatalogueMotor } from '../services/motorMatch.js';

/**
 * THE DIALOG AROUND A SWEEP — what BatchSimulate does with the rows, the
 * verdicts and the ending, with the flying itself (services/batchSweep.ts,
 * tested on the real kernel in batchSweep.test.ts) replaced by a stub. These
 * were the paths no unit test could reach while the flying lived inside the
 * component (audit 2026-09-22): the dialog only became `running` inside a
 * closure that built engine handles and simulated.
 */

vi.mock('../services/batchSweep.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/batchSweep.js')>()),
  runBatchSweep: vi.fn(),
}));
vi.mock('../services/saveFile.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/saveFile.js')>()),
  downloadBlob: vi.fn(),
}));
const sweep = vi.mocked(runBatchSweep);

it('J10 qualifies flight matching even without a published nozzle', () => {
  mount({ assignedIgnitions: { mount: { event: 'launch', delay: 2 } } });
  expect(host.textContent).not.toContain('Automatic ignition with zero delay');
  expect(host.textContent).not.toContain('replacing its assigned ignition');
  expect(host.textContent).toContain('same complete loadout, ignition, delay policies');
  expect(host.textContent).not.toContain('matches your design-page flight exactly');
});

it('W1B r4 previews the typed nozzle value beside retained results', async () => {
  const tree = { ...TREE, components: [{ ...TREE.components[0]!, nozzleExitDiameter: 0.01 }] };
  const flown = row('nozzle', 'Candidate', 200);
  flown.exitM = 0.01;
  flown.run!.nozzleStages = ['Sustainer'];
  sweep.mockResolvedValue({ rows: [flown], stopped: false });
  mount({ tree, assignedIgnitions: { mount: { event: 'launch', delay: 2 } } });
  expect(host.querySelector('.batch-nozzle')?.textContent).toContain('Typed nozzle exit under Sustainer');
  expect(host.querySelector('.batch-nozzle')?.textContent).not.toContain('flight exactly');
  expect(host.textContent).not.toContain('Automatic ignition with zero delay');
  await start();
  expect(bodyRows()).toHaveLength(1);
  const notes = [...host.querySelectorAll('.batch-nozzle')].map(p => p.textContent);
  expect(notes).toEqual([
    expect.stringContaining('no motors are expected to ignite'),
    expect.stringContaining('Next sweep: Typed nozzle exit under Sustainer'),
  ]);
});

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TREE: RocketTree = {
  name: 'Sweep bird',
  components: [{
    type: 'stage', id: 'st0', name: 'Sustainer',
    children: [{ type: 'bodytube', id: 'bt', length: 0.6, children: [{ type: 'innertube', id: 'mount', length: 0.07 }] }],
  }],
};
const MOUNTS: BatchMountOption[] = [
  { id: 'mount', label: '24 mm mount', diameterMm: 24, motorCount: 1, maxMotorLengthM: null },
];

/** A stored run with only what the table, the grading and the CSV read. */
const run = (id: string, motor: string, maxAltitude: number): SimRun => ({
  id, when: 0, rocket: 'Sweep bird', motor, manufacturer: 'Acme', motorDiameterMm: 24, delayS: 5,
  maxAltitude, maxVelocity: 60, maxMach: 0.2, maxAcceleration: 120, timeToApogee: 8, timeToBurnout: 1.2,
  timeToRodDeparture: 0.3, rodExitVelocity: 15, thrustToWeightAtRod: 8, launchMass: 0.5, rodExitAoa: null,
  launchCG: null, launchCP: null, launchStaticMarginCal: null, altitudeAtDeployment: null,
  velocityAtDeployment: null, optimumDelayS: 5,
} as unknown as SimRun);

/** A sweep row; `label` may repeat between rows, `key` never does. */
const row = (key: string, label: string, maxAltitude: number): BatchRow => ({
  key, label, combo: false, run: run(key, label, maxAltitude),
  entry: { motorId: key, manufacturerAbbrev: 'Acme', designation: label } as BatchRow['entry'],
});
/** A row that could not be flown. */
const failedRow = (key: string, label: string): BatchRow => ({
  key, label, combo: false, error: 'no thrust curve',
  entry: { motorId: key, manufacturerAbbrev: 'Acme', designation: label } as BatchRow['entry'],
});

let host: HTMLDivElement;
let root: Root;
let saved: SimRun[][];
let closes: number;
let opened: SimRun[];

beforeEach(() => {
  localStorage.clear();
  saved = [];
  closes = 0;
  opened = [];
  sweep.mockReset();
  vi.mocked(downloadBlob).mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  flushTestAutosave();
  localStorage.clear();
  setCatalogueOverlay(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A 4-ring cluster on the same mount — the shape that offers "mixed 2+2". */
const CLUSTER_TREE: RocketTree = {
  name: 'Sweep bird',
  components: [{
    type: 'stage', id: 'st0', name: 'Sustainer',
    children: [{
      type: 'bodytube', id: 'bt', length: 0.6,
      children: [{ type: 'innertube', id: 'mount', cluster: '4-ring', length: 0.07 }],
    }],
  }],
};
const CLUSTER_MOUNTS: BatchMountOption[] = [{ ...MOUNTS[0]!, label: '24 mm cluster', motorCount: 4 }];

function mount({ strict = false, launch = DEFAULT_CONDITIONS, tree = TREE, mounts = MOUNTS, weighed, retainedHardware, provenance,
  assignedIgnitions = {}, assignedMotors = {}, assignedMotorIds = {}, assignedAutoDelays, refusedMountIds, fingerprintDesign, warningAckDesignId, children }: {
  strict?: boolean; launch?: LaunchConditions; tree?: RocketTree; mounts?: BatchMountOption[]; weighed?: BatchWeighed;
  retainedHardware?: Pick<BatchWeighed, 'mountId' | 'deltaKg'>; provenance?: DesignMatchKey | null;
  assignedIgnitions?: Record<string, { event: IgnitionEvent; delay: number }>;
  assignedMotors?: Record<string, MotorSpec>; assignedAutoDelays?: Record<string, boolean>; refusedMountIds?: string[];
  assignedMotorIds?: Record<string, string>;
  fingerprintDesign?: designFingerprint.FingerprintDesign;
  warningAckDesignId?: string;
  children?: React.ReactNode;
} = {}) {
  const dialog = (
    <PrefsProvider>
      {children}
      <BatchSimulate
        tree={tree} info={{} as never} mounts={mounts} initialMountId="mount"
        assignedMountMotors={{}} assignedMotors={assignedMotors} assignedMotorIds={assignedMotorIds} assignedIgnitions={assignedIgnitions}
        assignedAutoDelays={assignedAutoDelays} refusedMountIds={refusedMountIds}
        fingerprintDesign={fingerprintDesign}
        warningAckDesignId={warningAckDesignId}
        launch={launch} rocketName="Sweep bird" weighed={weighed}
        retainedHardware={retainedHardware}
        {...(provenance !== undefined ? { provenance } : {})}
        onRunsChange={(runs) => { saved.push(runs); }}
        onClose={() => { closes++; }}
        onOpenRun={run => { opened.push(run); }}
      />
    </PrefsProvider>
  );
  act(() => root.render(strict ? <StrictMode>{dialog}</StrictMode> : dialog));
}

const buttons = () => [...host.querySelectorAll('button')];
const primary = () => buttons().find((b) => /^(Simulate|Yes —)/.test((b.textContent ?? '').trim()))!;
const closeBtn = () => buttons().find((b) => (b.textContent ?? '').includes('Close'))!;
const stopBtn = () => buttons().find((b) => b.textContent === 'Stop');
const bodyRows = () => [...host.querySelectorAll<HTMLTableRowElement>('tbody tr')];
const verdictOf = (label: string) => bodyRows()
  .find((tr) => tr.querySelector('td')?.textContent?.startsWith(label))
  ?.querySelector('td:last-child')?.textContent;
const field = (label: string) =>
  [...host.querySelectorAll('input')].find((i) => i.getAttribute('aria-label')?.startsWith(label))!;
/** Native setter + input event — how React sees a real keystroke. */
const type = (input: HTMLInputElement, text: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const start = () => act(async () => { primary().click(); });

it.each([
  { status: 'completed', retained: false }, { status: 'completed', retained: true },
  { status: 'stopped', retained: true }, { status: 'failed', retained: true },
])('Dec21:S13a-16-2 discloses kept weighed hardware once on $status rows ($retained)', async ({ status, retained }) => {
  const flown = ['a', 'b'].map<BatchRow>(id => ({ ...row(id, id, 300), ...(retained ? { retainedWeighing: true } : {}) }));
  if (status === 'stopped') sweep.mockImplementation((_input, hooks) => new Promise(resolve => {
    hooks.onRows?.(flown);
    hooks.signal.addEventListener('abort', () => resolve({ rows: flown, stopped: true }));
  }));
  else if (status === 'failed') sweep.mockImplementation(async (_input, hooks) => {
    hooks.onRows?.(flown);
    throw new Error('Fixture failure');
  });
  else sweep.mockResolvedValue({ rows: flown, stopped: false });
  mount();
  await start();
  if (status === 'stopped') await act(async () => { stopBtn()!.click(); });
  expect(bodyRows()).toHaveLength(2);
  const heading = [...host.querySelectorAll('h3')].find(h => h.textContent?.startsWith(status === 'completed' ? 'Completed sweep' : 'Stopped sweep'));
  expect(heading).toBeDefined();
  expect(heading?.nextElementSibling?.textContent?.includes('The kept motor carries weighed hardware.')).toBe(retained);
  expect(host.textContent?.match(/The kept motor carries weighed hardware\./g) ?? []).toHaveLength(retained ? 1 : 0);
});

it('Dec21:S3a-b3 describes a CG-only RASAero override in setup', () => {
  mount({ tree: { ...TREE, components: [{ ...TREE.components[0]!,
    overrideCGX: 0.24, overrideIncludesMotor: 'Unlisted E20' }] } });
  const preview = host.querySelector('.batch-included-motor')?.textContent;
  expect(preview).toContain('center of gravity');
  expect(preview).toContain('the stability margin of each flight will usually read lower than the rocket really has');
  expect(preview).not.toContain('stage weight');
});

it('Dec21:S3a-5 shows the saved motor-inclusive caution on the flown row', async () => {
  const flown = row('marked', 'Candidate', 300);
  Object.assign(flown.run!, { comments: 'Stage weight still includes “Unlisted E20”.',
    commentTypes: ['batch-included-motor'], commentLevels: ['caution'] });
  sweep.mockResolvedValue({ rows: [flown, row('clean', 'Clean', 200)], stopped: false });
  mount();
  await start();
  expect(verdictOf('Candidate')).toContain(flown.run!.comments);
  expect(verdictOf('Clean')).not.toContain(flown.run!.comments);
  expect(saved[0]?.find(run => run.id === 'marked')?.comments).toBe(flown.run!.comments);
});

it('Dec21:S3a-10 blocks an inverted apogee window until it is corrected', async () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { altitude: 'm' } }));
  sweep.mockResolvedValue({ rows: [], stopped: false });
  mount();
  type(field('Minimum apogee'), '900');
  type(field('Maximum apogee'), '600');
  expect(host.textContent).toContain('Minimum apogee must be at or below maximum apogee.');
  expect(host.textContent).not.toContain('Until then');
  expect(primary().disabled).toBe(true);
  await start();
  expect(sweep).not.toHaveBeenCalled();
  type(field('Maximum apogee'), '900');
  await start();
  expect(sweep).toHaveBeenCalledOnce();
});

it('Dec21:S3a-10 saves by the last usable window when an edit is halfway done at the finish', async () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { altitude: 'm' } }));
  let finish!: (result: Awaited<ReturnType<typeof sweep>>) => void;
  sweep.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  mount();
  type(field('Maximum apogee'), '600');
  await start();
  type(field('Minimum apogee'), '900');
  expect(host.textContent).toContain('Minimum apogee must be at or below maximum apogee. Until then the results use the last window, up to 600 m.');
  await act(async () => { finish({ rows: [row('inside', 'Inside', 300), row('above', 'Above', 700)], stopped: false }); });
  expect(saved.at(-1)?.map(run => run.id)).toEqual(['inside']);
  // The table and the closing line answer by the same window as the save.
  expect(host.querySelector('.batch-finished')?.textContent).toContain('1 met your criteria');
});

it('Dec21:S3a-10 applies every other criterion as it reads now while the apogee edit is halfway done', async () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { altitude: 'm', velocity: 'm/s' } }));
  let finish!: (result: Awaited<ReturnType<typeof sweep>>) => void;
  sweep.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  mount();
  type(field('Maximum apogee'), '600');
  await start();
  type(field('Minimum apogee'), '900');
  type(field('Minimum rod-exit'), '40');
  const slow = row('slow', 'Slow', 300), fast = row('fast', 'Fast', 300);
  await act(async () => { finish({ rows: [{ ...slow, run: { ...slow.run!, rodExitVelocity: 20 } },
    { ...fast, run: { ...fast.run!, rodExitVelocity: 45 } }], stopped: false }); });
  expect(saved.at(-1)?.map(run => run.id)).toEqual(['fast']);
  expect(host.querySelector('.batch-finished')?.textContent).toContain('1 met your criteria');
});

it('Dec21:S3a-g3 does not say that no motor is loaded for one the list does not know', () => {
  mount({ tree: { ...TREE, components: [{ ...TREE.components[0]!, nozzleExitDiameter: 0.01 }] },
    assignedMotorIds: {}, assignedMotors: { mount: testMotor().spec } });
  const preview = host.querySelector('.batch-nozzle')?.textContent;
  expect(preview).toContain('do not all hold the same listed motor');
  expect(preview).not.toContain('none is loaded');
});

it('Dec21:S3a-10 shows the apogee error alongside the My motors refusal', async () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { altitude: 'm' } }));
  mount();
  type(field('Minimum apogee'), '900');
  type(field('Maximum apogee'), '600');
  act(() => checkbox('Fly only my motors').click());
  expect(host.querySelector('.batch-refused-alert')?.textContent).toContain('No fitting motors in My motors.');
  expect(host.textContent).toContain('Minimum apogee must be at or below maximum apogee.');
  type(field('Maximum apogee'), '900');
  expect(host.textContent).not.toContain('Minimum apogee must be at or below maximum apogee.');
  expect(host.querySelector('.batch-refused-alert')?.textContent).toContain('No fitting motors in My motors.');
  expect(primary().disabled).toBe(true);
  await start();
  expect(sweep).not.toHaveBeenCalled();
});

it('Dec21:S7f-b7 marks a failed My motors write and clears the caution on a successful write', () => {
  const motor = { ...labelMotor('E20'), delays: '4,6' };
  vi.spyOn(catalogue, 'useCatalogue').mockReturnValue([motor]);
  mount();
  act(() => buttons().find(b => b.textContent === 'Edit my motors')!.click());
  const [first, second] = host.querySelectorAll<HTMLInputElement>('[aria-label="My motors"] input[type="checkbox"]');
  const storage = localStorage;
  vi.stubGlobal('localStorage', {
    getItem: storage.getItem.bind(storage), removeItem: storage.removeItem.bind(storage), clear: storage.clear.bind(storage),
    setItem: (key: string, value: string) => {
      if (key === BATCH_MY_MOTORS_KEY) throw new Error('Storage full');
      storage.setItem(key, value);
    },
  });
  act(() => first!.click());
  expect(first!.checked).toBe(true);
  expect(host.textContent).toContain('My motors changes could not be saved');
  expect(loadBatchMyMotors()).toEqual([]);
  vi.unstubAllGlobals();
  act(() => second!.click());
  expect(host.textContent).not.toContain('My motors changes could not be saved');
  expect(loadBatchMyMotors()).toHaveLength(2);
});

it('Dec21:S3a-2 hands the displayed EX definition and the start snapshot to the sweep', async () => {
  const motor = parseEng('E60 24 70 5 0.01 0.025 Home\n0 0\n0.1 60\n1 0\n')[0]!;
  addExMotors([motor]);
  sweep.mockResolvedValue({ rows: [], stopped: false });
  mount();
  addExMotors([{ ...motor, diameter: 38 }]);
  await start();
  const sweepInput = sweep.mock.calls[0]![0];
  expect(sweepInput.candidates.find(row => row.motorId === motor.motorId)?.diameter).toBe(24);
  expect(sweepInput.exLibrary?.listed.get(motor.motorId)?.diameter).toBe(24);
  expect(sweepInput.exLibrary?.current.get(motor.motorId)?.diameter).toBe(38);
});

it('BX26-4 previews typed OFF for every row even when a motor is loaded', () => {
  const motor = labelMotor('E20');
  mount({ tree: { ...TREE, components: [{ ...TREE.components[0]!, nozzleExitDiameter: 0 }] },
    assignedMotorIds: { mount: motor.motorId }, assignedMotors: { mount: { ...testMotor().spec, designation: motor.designation } } });
  const preview = host.querySelector('.batch-nozzle')?.textContent;
  expect(preview).toContain('Sustainer');
  expect(preview).toContain('Nozzle OFF (typed)');
  expect(preview).toContain('Nozzle effects are off for this stage in every row.');
  expect(preview).not.toContain(motor.designation);
});

it.each(['empty', 'same label, different ID'] as const)(
  'Dec21:S3a-g3 says a positive typed exit applies to no row when another target is %s', other => {
    const tree: RocketTree = { components: [{ type: 'stage', id: 's', nozzleExitDiameter: 0.01,
      children: ['mount', 'other'].map(id => ({
        type: 'innertube', id, name: id, motorMount: true, outerRadius: 0.013, thickness: 0.001,
      })),
    }] };
    const motors = [labelMotor('E20', 'Acme', 'first'), labelMotor('E20', 'Acme', 'second')];
    vi.spyOn(catalogue, 'useCatalogue').mockReturnValue(motors);
    const spec = { ...testMotor().spec, designation: 'E20' };
    const loaded = other !== 'empty';
    mount({ tree, mounts: [MOUNTS[0]!, { ...MOUNTS[0]!, id: 'other' }],
      assignedMotorIds: { mount: motors[0]!.motorId, ...(loaded ? { other: motors[1]!.motorId } : {}) },
      assignedMotors: { mount: spec, ...(loaded ? { other: spec } : {}) },
    });
    // The name its row carries: it tells two motors with one designation apart.
    expect(host.querySelector('.batch-nozzle')?.textContent).toContain('rows that fly Acme E20 [first] on every target mount');
    const all = [...host.querySelectorAll('label')].find(l => l.textContent?.includes('Use all 2 matching mounts'))!.querySelector('input')!;
    expect(all.checked).toBe(false);
    act(() => all.click());
    const preview = host.querySelector('.batch-nozzle')?.textContent;
    expect(preview).toContain('Typed nozzle exit');
    expect(preview).toContain('applies to no row because the target mounts do not all hold the same listed motor');
    expect(preview).not.toContain('E20');
  },
);

it('Dec21:S3a-g3 explains that a matching mixed row can use a positive typed exit on separate tubes', () => {
  const ids = ['mount', 'm1', 'm2', 'm3'];
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', nozzleExitDiameter: 0.01, children: [
    { type: 'bodytube', id: 'b', children: ids.map((id, i) => ({
      type: 'innertube', id, motorMount: true, length: 0.2, outerRadius: 0.0125, thickness: 0.0005,
      radialPosition: 0.025, radialDirection: i * Math.PI / 2,
    })) },
  ] }] };
  const motors = [labelMotor('E20'), labelMotor('E22')];
  vi.spyOn(catalogue, 'useCatalogue').mockReturnValue(motors);
  mount({ tree, mounts: ids.map(id => ({ ...MOUNTS[0]!, id, label: id })),
    assignedMotorIds: Object.fromEntries(ids.map((id, i) => [id, motors[i % 2]!.motorId])),
    assignedMotors: Object.fromEntries(ids.map((id, i) => [id, { ...testMotor().spec, designation: motors[i % 2]!.designation }])),
  });
  const all = [...host.querySelectorAll('label')].find(l => l.textContent?.includes('Use all 4 matching mounts'))!.querySelector('input')!;
  act(() => all.click());
  expect(host.querySelector('.batch-nozzle')?.textContent).toContain('applies to no row');
  act(() => checkbox('mixed 2+2').click());
  expect(host.querySelector('.batch-nozzle')?.textContent)
    .toContain('A mixed row uses it if it matches the motor on every target mount.');
});

it.each([false, true])('S7e-b1/b2 discloses the EX case replacement for mixed sweep=%s', mixed => {
  const ids = mixed ? ['mount', 'm1', 'm2', 'm3'] : ['mount'];
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', nozzleExitDiameter: 0.01, children: [
    { type: 'bodytube', id: 'b', children: ids.map((id, i) => ({
      type: 'innertube', id, motorMount: true, length: 0.2, outerRadius: 0.0125, thickness: 0.0005,
      radialPosition: 0.025, radialDirection: i * Math.PI / 2,
    })) },
  ] }] };
  const [original, other] = parseEng('E60 24 70 5 0.01 0.025 Home\n0 0\n0.1 60\n1 0\n'
    + 'E61 24 70 5 0.01 0.025 Home\n0 0\n0.1 61\n1 0\n');
  addExMotors([{ ...original!, length: 100 }, other!]);
  const loaded = ids.map((_, i) => i % 2 ? other! : original!);
  mount({ tree, mounts: ids.map(id => ({ ...MOUNTS[0]!, id, label: id })),
    assignedMotorIds: Object.fromEntries(ids.map((id, i) => [id, loaded[i]!.motorId])),
    assignedMotors: Object.fromEntries(ids.map((id, i) => [id, exToMotorSpec(loaded[i]!, 5)])),
  });
  if (mixed) {
    const all = [...host.querySelectorAll('label')].find(l => l.textContent?.includes('Use all 4 matching mounts'))!.querySelector('input')!;
    act(() => all.click());
    act(() => checkbox('mixed 2+2').click());
  }
  const preview = host.querySelector('.batch-nozzle')?.textContent;
  expect(preview).toContain('This setting applies to no row');
  expect(preview).not.toContain('A mixed row uses it');
});

it('Dec21:S3a-3 quotes the typed 100.4 ft/s threshold with default limits in the table and both downloads', async () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { velocity: 'ft/s', length: 'ft' } }));
  localStorage.setItem('online-openrocket.batch-criteria.v1', JSON.stringify({ minRodExit: uiToSi('velocity', 'ft/s', 100.4) }));
  const short = row('short', 'Short rail', 300);
  const speed = uiToSi('velocity', 'ft/s', 100.2);
  short.run!.railProfile = { segments: [[0, speed, 0, 3]], railM: 3, offsetM: 0, allowance: false, thrustEnded: false };
  sweep.mockResolvedValue({ rows: [short], stopped: false });
  mount();
  await start();
  const heading = 'Rail for 100.4 ft/s (ft)';
  expect(host.textContent).toContain(heading);
  expect(bodyRows()[0]?.cells[5]?.textContent).toContain('100.4 ft/s not reached');
  act(() => buttons().find(b => b.textContent === '⬇ CSV')!.click());
  act(() => buttons().find(b => b.textContent === '⬇ XLSX')!.click());
  const csv = vi.mocked(downloadBlob).mock.calls[0]![0];
  const xlsx = vi.mocked(downloadBlob).mock.calls[1]![0];
  expect(await csv.text()).toContain(heading);
  const files = unzipSync(new Uint8Array(await xlsx.arrayBuffer()));
  expect(strFromU8(files['xl/worksheets/sheet1.xml']!)).toContain(heading);
});

it('Dec21:S3a-8 labels active and stopped downloads with the published attempted count', async () => {
  let hooks!: BatchSweepHooks;
  let settle!: (result: Awaited<ReturnType<typeof runBatchSweep>>) => void;
  const published = [row('partial', 'Candidate', 300), failedRow('failed', 'Unavailable')];
  sweep.mockImplementation((_input, options) => {
    hooks = options;
    return new Promise(resolve => { settle = resolve; });
  });
  mount();
  const planned = candidateCount();
  await start();
  act(() => {
    hooks.onRows?.(published);
    hooks.onProgress?.({ done: 3, total: planned, current: 'Later candidate' });
  });
  for (const stopped of [false, true]) {
    if (stopped) {
      act(() => stopBtn()!.click());
      await act(async () => { settle({ rows: published, stopped: true }); });
    }
    act(() => buttons().find(b => b.textContent === '⬇ CSV')!.click());
    act(() => buttons().find(b => b.textContent === '⬇ XLSX')!.click());
    const calls = vi.mocked(downloadBlob).mock.calls;
    const [csv, csvName] = calls.at(-2)!;
    const [xlsx, xlsxName] = calls.at(-1)!;
    const status = `Partial sweep (${stopped ? 'stopped' : 'in progress'}) — 2 of ${planned} attempted`;
    expect(csvName).toMatch(/^Sweep_bird-batch-\d{4}-\d\d-\d\d_\d{4}-partial\.csv$/);
    expect(xlsxName).toMatch(/^Sweep_bird-batch-\d{4}-\d\d-\d\d_\d{4}-partial\.xlsx$/);
    expect(await csv.text()).toContain(status);
    const files = unzipSync(new Uint8Array(await xlsx.arrayBuffer()));
    expect(strFromU8(files['xl/worksheets/sheet1.xml']!)).toContain(status);
  }
});

it.each([
  [6.1, null],
  [8, 'Judged against your safety limits: landing 8 m/s'],
] as const)('only discloses a custom limit for the completed sweep (%s m/s)', async (maxLandingRate, disclosure) => {
  function SetLimits() {
    const { editPrefs } = usePrefs();
    return <button onClick={() => editPrefs(prefs => ({ ...prefs, safetyLimits: { maxLandingRate } }))}>Set test limits</button>;
  }
  sweep.mockResolvedValue({ rows: [row('test', 'Test motor', 300)], stopped: false });
  mount({ children: <SetLimits /> });
  act(() => buttons().find(button => button.textContent === 'Set test limits')!.click());
  await start();
  expect(host.textContent).toContain('Completed sweep');
  if (disclosure) expect(host.textContent).toContain(disclosure);
  else expect(host.textContent).not.toContain('Judged against your safety limits:');
});

it('passes the editor refusals when fingerprinting a Batch sweep', async () => {
  const fingerprint = vi.spyOn(designFingerprint, 'flightDesignFingerprint');
  const design = { tree: TREE, savedConfigs: [], activeConfigId: null, mountMotors: {},
    measured: { massKg: null, cgM: null } };
  sweep.mockResolvedValue({ rows: [], stopped: false });
  mount({ fingerprintDesign: design, refusedMountIds: ['other'] });
  await start();
  expect(fingerprint).toHaveBeenCalledWith(design, expect.any(Array), ['other']);
});

it('J23N r5 leaves candidate nozzle lookup to the actual batch runner', async () => {
  sweep.mockResolvedValue({ rows: [], stopped: false });
  mount();
  await start();
  expect(sweep.mock.calls[0]![2]).toBeUndefined();
});
const candidateCount = () => Number(/(\d+) candidate motors/.exec(host.textContent ?? '')![1]);

it.each(['Minimum apogee', 'Maximum apogee'])('r5 bounds typed and persisted %s for every altitude unit', label => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { altitude: 'm' } }));
  mount();
  type(field(label), '1e308');
  act(() => { field(label).dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
  const stored = JSON.parse(localStorage.getItem('online-openrocket.batch-criteria.v1')!);
  const key = label.startsWith('Minimum') ? 'minApogee' : 'maxApogee';
  expect(stored?.[key] == null || Number.isFinite(stored[key] / 0.3048)).toBe(true);
  act(() => root.unmount());
  root = createRoot(host);
  localStorage.setItem('online-openrocket.batch-criteria.v1', JSON.stringify({ minApogee: 1e308, maxApogee: 1e308 }));
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { altitude: 'ft' } }));
  mount();
  for (const name of ['Minimum apogee', 'Maximum apogee']) {
    expect(field(name).value).not.toMatch(/—|Infinity|NaN/);
    expect(Number.isFinite(Number(field(name).value))).toBe(true);
  }
  type(field(label), '100');
  act(() => { field(label).dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
  const repaired = JSON.parse(localStorage.getItem('online-openrocket.batch-criteria.v1')!);
  expect(Number.isFinite(repaired.minApogee / 0.3048)).toBe(true);
  expect(Number.isFinite(repaired.maxApogee / 0.3048)).toBe(true);
});

it('r5 keeps the sibling rod-exit criterion displayable after a unit change or reload', () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { velocity: 'm/s' } }));
  mount();
  type(field('Minimum rod-exit velocity'), '1e308');
  const stored = JSON.parse(localStorage.getItem('online-openrocket.batch-criteria.v1') ?? '{}');
  expect(stored.minRodExit == null || Number.isFinite(stored.minRodExit * 3.6)).toBe(true);
  act(() => root.unmount()); root = createRoot(host);
  localStorage.setItem('online-openrocket.batch-criteria.v1', JSON.stringify({ minRodExit: 1e308 }));
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { velocity: 'km/h' } }));
  mount();
  expect(field('Minimum rod-exit velocity').value).not.toMatch(/—|Infinity|NaN/);
});

const checkbox = (text: string) => [...host.querySelectorAll('label')].find(l => l.textContent?.trim().endsWith(text))!.querySelector<HTMLInputElement>('input')!;

it.each([4, 6])('S3a-4 targets the %s ring tubes beside a kept centre and a mount in another body tube', n => {
  const mounts = Array.from({ length: n + 1 }, (_, i) => ({ ...MOUNTS[0]!, id: `tube${i}`, label: `Tube ${i}` }));
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', children: [{ type: 'bodytube', id: 'b',
    outerRadius: 0.2, length: 0.6, children: mounts.map((m, i) => ({ type: 'innertube', id: m.id, name: m.label,
      motorMount: true, outerRadius: 0.0125, thickness: 0.0005,
      radialPosition: i === n ? 0 : 0.05, radialDirection: i * Math.PI * 2 / n })) }] }] };
  tree.components[0]!.children!.push({ type: 'bodytube', id: 'other', children: [{
    ...tree.components[0]!.children![0]!.children![0]!, id: 'stray', name: 'Stray',
  }] });
  mount({ tree, mounts: [...mounts, { ...mounts[0]!, id: 'stray', label: 'Stray' }] });
  expect(host.textContent).toContain(`Use all ${n + 2} matching mounts`);
  const control = [...host.querySelectorAll('label')].find(l => l.textContent?.includes(`Use only ${n} ring mounts`))!.querySelector('input')!;
  expect(control.checked).toBe(false);
  act(() => control.click());
  expect(host.textContent).toContain(`mixed ${n / 2}+${n / 2}`);
  expect(host.textContent).toContain(`Tube ${n} and Stray stay empty.`);
});

it('J1 retains a single row’s frozen loadout after a completed sweep and matching-checkbox change', async () => {
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', children: ['mount', 'other'].map(id => ({
    type: 'innertube', id, name: id, motorMount: true, outerRadius: 0.013, thickness: 0.001,
  })) }] };
  const mounts = [MOUNTS[0]!, { ...MOUNTS[0]!, id: 'other', label: 'other' }];
  const flown = row('frozen', 'Candidate', 200);
  flown.run!.batch = true;
  flown.run!.batchMounts = [
    { mountId: 'mount', mountName: 'mount', motor: 'Flown motor', count: 1, role: 'candidate' },
    { mountId: 'other', mountName: 'other', motor: 'Flown motor', count: 1, role: 'candidate' },
  ];
  sweep.mockResolvedValue({ rows: [flown, failedRow('missing', 'Failed candidate')], stopped: false });
  mount({ tree, mounts });
  expect(host.textContent).toContain('in these 2 mounts; 2 can fire');
  await start();
  const matching = [...host.querySelectorAll('label')].find(l => l.textContent?.includes('Use all 2 matching mounts'))!.querySelector('input')!;
  act(() => matching.click());
  expect(bodyRows()[0]?.textContent).toContain('Flown motor in mount, other');
  expect(host.textContent).toContain('Next sweep: Candidates fly in mount only.');
  expect(host.textContent).toContain('Completed sweep — targets: mount, other');
  expect(bodyRows()[1]?.textContent).toContain('Flown loadout unavailable');
});

it('S3a-4 marks unavailable evidence from an oversized loadout', async () => {
  const flown = row('large', 'Candidate', 200);
  flown.run!.batch = true;
  flown.run!.batchMounts = Array.from({ length: 65 }, (_, i) => ({
    mountId: `tube${i}`, mountName: `Tube ${i}`, motor: 'Candidate', count: 1, role: 'candidate',
  }));
  sweep.mockResolvedValue({ rows: [flown], stopped: false });
  mount();
  await start();
  expect(bodyRows()[0]?.textContent).toContain('Flown loadout unavailable');
});

it('W1B merge: a row stamped without its loadout reads as unavailable, not as a flight', async () => {
  const flown = row('stamped', 'Candidate', 200);
  flown.run!.batch = true;
  flown.run!.batchMounts = undefined;
  flown.run!.batchLoadoutUnavailable = true;
  sweep.mockResolvedValue({ rows: [flown], stopped: false });
  mount();
  await start();
  expect(bodyRows()[0]?.textContent).toContain('Flown loadout unavailable');
  expect(bodyRows()[0]?.textContent).not.toContain('Complete motor loadout unavailable');
});

it('S3a-1 displays staggered same-motor delays in a batch row', async () => {
  const flown = row('staggered', 'Candidate', 200);
  flown.run!.batch = true;
  flown.run!.batchMounts = ['Core', 'Outboard'].map(mountName => ({
    mountId: mountName, mountName, motor: 'Candidate', count: 1, role: 'candidate',
  }));
  flown.run!.delayResolution = testResolution([['Core', testMotor()], ['Outboard', testMotor()]], [5, 3]);
  sweep.mockResolvedValue({ rows: [flown], stopped: false });
  mount();
  await start();
  expect(bodyRows()[0]?.children[1]?.textContent).toBe('Core: 5s; Outboard: 3s');
  expect(bodyRows()[0]?.children[7]?.textContent).toBe('Core: 5.0s; Outboard: 3.0s');
});

it('Dec21:S3a-4 names the qualifying mount when just one staggered leg gets its best sold delay', async () => {
  const flown = row('partial-best', 'Candidate', 200);
  flown.bestSoldDelayMounts = ['Outboard'];
  flown.run!.batchMounts = ['Core', 'Outboard'].map(mountName => ({
    mountId: mountName, mountName, motor: 'Candidate', count: 1, role: 'candidate',
  }));
  sweep.mockResolvedValue({ rows: [flown], stopped: false });
  mount();
  await start();
  expect(bodyRows()[0]?.cells[1]?.textContent).toContain('Best sold delay: Outboard');
});

it('S3a-5 describes configured exits, OFF, incomplete data and inactive corrections using row evidence', async () => {
  const rows = [row('on', 'Published', 400), row('off', 'Typed OFF', 350), row('missing', 'Incomplete', 300),
    row('eb', 'Classic EB', 250), row('unlit', 'Unlit typed exit', 200)];
  rows[0]!.exitM = 0.01;
  rows[1]!.exitM = 0;
  rows[2]!.exitM = null;
  rows[3]!.exitM = 0.01;
  rows[3]!.run!.aeroModel = 'classic';
  rows[3]!.run!.rogersKbf = false;
  rows[0]!.run!.nozzleStages = ['Sustainer'];
  rows[3]!.run!.nozzleStages = ['Sustainer'];
  rows[4]!.exitM = 0.01;
  rows[4]!.run!.nozzleStages = ['Sustainer'];
  rows[4]!.run!.batchMounts = [{ mountId: 'mount', mountName: 'Core', role: 'candidate',
    motor: 'Unlit typed exit', count: 1, ignition: 'never' }];
  sweep.mockResolvedValue({ rows, stopped: false });
  mount();
  await start();
  expect(bodyRows().map(tr => tr.cells[0]!.textContent)).toEqual([
    expect.stringContaining('· nozzle'), expect.stringContaining('Nozzle OFF (typed)'),
    expect.stringContaining('Stage nozzle exit unavailable'), expect.stringContaining('Nozzle corrections inactive in Classic EB'),
    expect.stringContaining('· nozzle'),
  ]);
  expect(host.querySelector('.batch-nozzle')?.textContent).toContain('a configured stage exit');
  expect(host.querySelector('.batch-nozzle')?.textContent).toContain('only while motors on that stage produce thrust');
  expect(host.querySelector('.batch-nozzle')?.textContent).not.toContain('used a stage exit');
});

it('S3a-7 counts a failed row with an empty error message', async () => {
  sweep.mockResolvedValue({ rows: [{ ...failedRow('empty-error', 'Candidate'), error: '' }], stopped: false });
  mount();
  await start();
  expect(host.textContent).toContain('attempted 1 motor');
  expect(host.textContent).toContain('0 flew');
  expect(host.textContent).toContain('1 could not be flown');
  expect(verdictOf('Candidate')).toContain('error: No failure details were reported.');
});

it('S3a-12 omits a refused background motor from the setup and allows candidates to replace it', () => {
  const spec = testMotor().spec;
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', children: ['mount', 'other'].map(id => ({
    type: 'innertube', id, name: id, motorMount: true, outerRadius: 0.013, thickness: 0.001,
  })) }] };
  const mounts = [MOUNTS[0]!, { ...MOUNTS[0]!, id: 'other', label: 'other' }];
  mount({ tree, mounts, assignedMotors: { other: spec }, refusedMountIds: ['other'] });
  expect(host.textContent).toContain('other was refused at build time and is left empty for the next sweep');
  expect(host.textContent).not.toContain('other keeps');
  const picker = [...host.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === 'other'))!;
  expect(picker.closest('label')?.title).toContain('Mounts refused at build time are left empty');
  act(() => { picker.value = 'other'; picker.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(host.textContent).toContain('other can receive a replacement candidate');
});

it('S3a-12 explains unavailable mixed batching for a single ordinary mount and a loaded descendant', () => {
  mount();
  expect(host.textContent).toContain('Mixed batches (2+2, 3+3) need a 4-ring or 6-ring cluster');
  const tree = structuredClone(CLUSTER_TREE);
  const node = tree.components[0]!.children![0]!.children![0]!;
  node.children = [{ id: 'child', type: 'innertube', name: 'Nested mount', motorMount: true }];
  const mounts = [...CLUSTER_MOUNTS, { ...MOUNTS[0]!, id: 'child', label: 'Nested mount' }];
  mount({ tree, mounts, assignedMotors: { child: testMotor().spec } });
  expect([...host.querySelectorAll('label')].some(label =>
    label.querySelector('[type=checkbox]') && label.textContent?.trim() === 'mixed 2+2')).toBe(false);
  expect(host.textContent).toContain('Mixed batches cannot keep the motors nested inside this cluster (Nested mount)');
  const picker = [...host.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === 'child'))!;
  act(() => { picker.value = 'child'; picker.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(host.textContent).toContain('Nested mount represents 4 tubes');
  expect(host.textContent).not.toMatch(/Choose .* in the mount picker for mixed batches/);
});

it('S3a-12 does not recheck mirror eligibility or kept Auto mounts on every progress update', async () => {
  const reason = vi.spyOn(batchSweepService, 'batchMirrorReason');
  const scan = vi.spyOn(treeModel, 'motorMounts');
  let hooks!: BatchSweepHooks;
  let finish!: () => void;
  sweep.mockImplementation((_input, activeHooks) => new Promise(resolve => {
    hooks = activeHooks;
    finish = () => resolve({ rows: [], stopped: false });
  }));
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', children: ['mount', 'other'].map(id => ({
    type: 'innertube', id, motorMount: true, outerRadius: 0.013, thickness: 0.001,
  })) }] };
  mount({ tree, mounts: [MOUNTS[0]!, { ...MOUNTS[0]!, id: 'other', label: 'Other' }],
    assignedMotors: { other: testMotor().spec }, assignedAutoDelays: { other: true } });
  await start();
  expect(scan).toHaveBeenCalled();
  reason.mockClear();
  scan.mockClear();
  act(() => hooks.onProgress?.({ done: 1, total: 2, current: 'Next candidate' }));
  expect(host.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')).toBe('1');
  expect(reason).not.toHaveBeenCalled();
  expect(scan).not.toHaveBeenCalled();
  await act(async () => { finish(); });
});

it('S3a-3 excludes a kept Never Auto mount from the delay-probe estimate', () => {
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', children: ['mount', 'other'].map(id => ({
    type: 'innertube', id, motorMount: true, outerRadius: 0.013, thickness: 0.001,
  })) }] };
  const mounts = [MOUNTS[0]!, { ...MOUNTS[0]!, id: 'other', label: 'Other' }];
  mount({ tree, mounts, assignedMotors: { other: testMotor().spec }, assignedAutoDelays: { other: true },
    assignedIgnitions: { mount: { event: 'never', delay: 0 }, other: { event: 'never', delay: 0 } } });
  expect(host.textContent).not.toContain('Every flight searches for a delay (probe count varies)');
  mount({ tree, mounts, assignedMotors: { other: testMotor().spec }, assignedAutoDelays: { other: true },
    assignedIgnitions: { mount: { event: 'never', delay: 0 }, other: { event: 'launch', delay: 0 } } });
  expect(host.textContent).toContain('Every flight searches for a delay (probe count varies)');
});

it.each([4, 6])('S3a-g5 points from a centre-first mount to the %s ring before and after selecting all mounts', n => {
  const mounts = Array.from({ length: n + 1 }, (_, i) => ({
    ...MOUNTS[0]!, id: i === 0 ? 'mount' : `tube${i}`, label: i === 0 ? 'Centre' : `Tube ${i}`,
  }));
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', children: [{ type: 'bodytube', id: 'b',
    outerRadius: 0.2, length: 0.6, children: mounts.map((m, i) => ({ type: 'innertube', id: m.id, name: m.label,
      motorMount: true, outerRadius: 0.0125, thickness: 0.0005,
      radialPosition: i === 0 ? 0 : 0.05, radialDirection: i * Math.PI * 2 / n })) }] }] };
  mount({ tree, mounts });
  const hint = `Choose Tube 1 in the mount picker, then tick Use only ${n} ring mounts`;
  expect(host.textContent).toContain(hint);
  const all = [...host.querySelectorAll('label')].find(l => l.textContent?.includes(`Use all ${n + 1} matching mounts`))!.querySelector('input')!;
  act(() => all.click());
  expect(host.textContent).toContain(hint);
  const picker = [...host.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === 'tube1'))!;
  act(() => { picker.value = 'tube1'; picker.dispatchEvent(new Event('change', { bubbles: true })); });
  const ringOnly = [...host.querySelectorAll('label')].find(l => l.textContent?.includes(`Use only ${n} ring mounts`));
  expect(ringOnly?.textContent?.trim()).toBe(`Use only ${n} ring mounts`);
});

it('J1 locks sweep-defining filters and delay/mix controls while a sweep is running', async () => {
  sweep.mockImplementation((_input, hooks) => new Promise(resolve => {
    hooks.signal.addEventListener('abort', () => resolve({ rows: [], stopped: true }));
  }));
  mount({ tree: CLUSTER_TREE, mounts: CLUSTER_MOUNTS });
  await start();
  expect(checkbox('mixed 2+2').disabled).toBe(true);
  expect(checkbox('optimal delay per motor').disabled).toBe(true);
  expect(checkbox('include OOP').disabled).toBe(true);
  expect(host.querySelector('fieldset')?.disabled).toBe(true);
  act(() => stopBtn()!.click());
});

it.each(['CSV', 'XLSX'])('r3 keeps a failed batch %s export local and retains the finished flights', async format => {
  sweep.mockResolvedValue({ rows: [row('a', 'Acme E20', 300)], stopped: false });
  mount(); await start();
  vi.mocked(downloadBlob).mockImplementationOnce(() => { throw new Error('blocked download'); });
  const button = buttons().find(b => b.textContent?.includes(format))!;
  await act(async () => button.click());
  expect(host.textContent).toContain('Batch-table export failed: blocked download');
  expect(host.querySelector('.batch-failed')).toBeNull();
  expect(bodyRows()).toHaveLength(1);
  await act(async () => button.click());
  expect(host.textContent).not.toContain('Batch-table export failed');
});

it.each(['CSV', 'XLSX'])('S1d-b8 shows the %s fallback receipt within the Batch dialog', async format => {
  sweep.mockResolvedValue({ rows: [row('a', 'Acme E20', 300)], stopped: false });
  mount(); await start();
  const actual = await vi.importActual<typeof import('../services/saveFile.js')>('../services/saveFile.js');
  vi.mocked(downloadBlob).mockImplementationOnce(actual.downloadBlob);
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('showSaveFilePicker', vi.fn(async () => ({
    name: 'chosen', createWritable: async () => { throw new Error('disk full'); },
  })));
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  await act(async () => buttons().find(b => b.textContent?.includes(format))!.click());
  expect(download).toHaveBeenCalledOnce();
  const dialog = host.querySelector('[role="dialog"]')!;
  expect(dialog.querySelector('.batch-export-receipt')?.textContent)
    .toMatch(new RegExp(`disk full.*browser's downloads.*batch-.*\\.${format.toLowerCase()}`));
});

it.each(['closing', 'another export', 'another sweep'])('O2 forwards a Batch fallback after %s', async action => {
  sweep.mockResolvedValue({ rows: [row('a', 'Acme E20', 300)], stopped: false });
  mount(); await start();
  const actual = await vi.importActual<typeof import('../services/saveFile.js')>('../services/saveFile.js');
  vi.mocked(downloadBlob).mockImplementationOnce(actual.downloadBlob);
  const earlier = vi.fn();
  const unsubscribe = onExportDownloadFallback(() => earlier);
  let fail!: (error: Error) => void;
  const write = vi.fn(() => new Promise<void>((_resolve, reject) => { fail = reject; }));
  vi.stubGlobal('isSecureContext', true);
  const picker = vi.fn().mockResolvedValueOnce({
    name: 'chosen', createWritable: async () => ({ write, close: async () => {} }),
  }).mockResolvedValueOnce({
    name: 'second', createWritable: async () => { throw new Error('second disk full'); },
  });
  vi.stubGlobal('showSaveFilePicker', picker);
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const receipt = () => host.querySelector('.batch-export-receipt')?.textContent;
  try {
    await act(async () => buttons().find(b => b.textContent?.includes('CSV'))!.click());
    expect(write).toHaveBeenCalledOnce();
    if (action === 'closing') act(() => root.render(null));
    if (action === 'another sweep') {
      await start();
      expect(sweep).toHaveBeenCalledTimes(2);
    }
    if (action === 'another export') {
      vi.mocked(downloadBlob).mockImplementationOnce(actual.downloadBlob);
      await act(async () => buttons().find(b => b.textContent?.includes('XLSX'))!.click());
      expect(receipt()).toMatch(/second disk full.*\.xlsx/);
    }
    const currentReceipt = receipt();
    unsubscribe();
    await act(async () => fail(new Error('disk full')));
    expect(download).toHaveBeenCalledTimes(action === 'another export' ? 2 : 1);
    expect(earlier).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/disk full.*\.csv/));
    expect(receipt()).toBe(currentReceipt);
  } finally {
    unsubscribe();
  }
});

it('W2-s forwards both pending CSV and XLSX fallback receipts when Batch closes', async () => {
  sweep.mockResolvedValue({ rows: [row('a', 'Acme E20', 300)], stopped: false });
  mount();
  await start();
  const actual = await vi.importActual<typeof import('../services/saveFile.js')>('../services/saveFile.js');
  vi.mocked(downloadBlob).mockImplementationOnce(actual.downloadBlob).mockImplementationOnce(actual.downloadBlob);
  const outside = vi.fn();
  const unsubscribe = onExportDownloadFallback(() => outside);
  const writes: ((reason: Error) => void)[] = [];
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('showSaveFilePicker', vi.fn(async ({ suggestedName }: { suggestedName: string }) => ({
    name: suggestedName, createWritable: async () => ({
      write: () => new Promise<void>((_resolve, reject) => { writes.push(reject); }),
      close: async () => {},
    }),
  })));
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    for (const format of ['CSV', 'XLSX']) {
      await act(async () => buttons().find(b => b.textContent?.includes(format))!.click());
    }
    expect(writes).toHaveLength(2);
    act(() => root.render(null));
    await act(async () => { for (const reject of writes) reject(new Error('disk full')); });
    expect(download).toHaveBeenCalledTimes(2);
    expect(outside.mock.calls.flat()).toEqual([
      expect.stringMatching(/disk full.*\.csv/), expect.stringMatching(/disk full.*\.xlsx/),
    ]);
  } finally {
    unsubscribe();
    download.mockRestore();
  }
});

it('W4-r18(e) keeps both Batch fallbacks in App until each is dismissed', async () => {
  const { App } = await import('../App.js');
  const { APP_VERSION } = await import('../version.js');
  const canvas = new Proxy({}, { get: (_target, key) => key === 'measureText' ? () => ({ width: 0 }) : () => undefined });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(canvas as CanvasRenderingContext2D);
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline (test)'); }));
  localStorage.setItem('online-openrocket.workspace.v1', 'motors');
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true }));
  localStorage.setItem('online-openrocket.session.v1', JSON.stringify({
    tree: { ...treeModel.defaultTree(), name: 'Earlier Batch design' },
    launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
  }));
  sweep.mockResolvedValue({ rows: [row('a', 'Acme E20', 300)], stopped: false });
  const actual = await vi.importActual<typeof import('../services/saveFile.js')>('../services/saveFile.js');
  vi.mocked(downloadBlob).mockImplementation(actual.downloadBlob);
  const writes = new Map<string, (reason: Error) => void>();
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('showSaveFilePicker', vi.fn(async ({ suggestedName }: { suggestedName: string }) => ({
    name: suggestedName,
    createWritable: async () => ({
      write: () => new Promise<void>((_resolve, reject) => {
        writes.set(suggestedName.slice(suggestedName.lastIndexOf('.') + 1), reject);
      }),
      close: async () => {},
    }),
  })));
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  await act(async () => root.render(<PrefsProvider><App /></PrefsProvider>));
  const batch = () => host.querySelector('[aria-label="Batch simulate motors"]');
  const control = (parent: ParentNode, label: string) =>
    [...parent.querySelectorAll('button')].find(b => b.textContent?.trim().includes(label));
  await vi.waitFor(() => expect(control(host, 'Batch simulate motors…')?.disabled).toBe(false));
  await act(async () => control(host, 'Batch simulate motors…')!.click());
  // Batch waits while the starter motor's nozzle settles; a click before that does nothing (CI, 29 December 2026).
  await vi.waitFor(() => expect(control(batch()!, 'Simulate')?.disabled).toBe(false), { timeout: 15_000 });
  await act(async () => control(batch()!, 'Simulate')!.click());
  await vi.waitFor(() => expect(control(batch()!, 'CSV')).toBeDefined(), { timeout: 15_000 });
  await act(async () => {
    control(batch()!, 'CSV')!.click();
    control(batch()!, 'XLSX')!.click();
  });
  expect([...writes.keys()].sort()).toEqual(['csv', 'xlsx']);
  await act(async () => control(batch()!, 'Close')!.click());
  expect(batch()).toBeNull();
  const designTab = [...host.querySelectorAll<HTMLButtonElement>('.workspace-tabs button')]
    .find(b => b.textContent?.trim() === 'Design')!;
  await act(async () => designTab.click());
  await act(async () => control(host, 'New')!.click());
  const discard = control(host, 'Discard & start new');
  if (discard) await act(async () => discard.click());
  const receipt = () => host.querySelector('.earlier-save-note')!;
  await act(async () => writes.get('xlsx')!(new Error('XLSX folder unavailable')));
  expect(receipt().textContent).toMatch(/XLSX folder unavailable.*\.xlsx/);
  await act(async () => writes.get('csv')!(new Error('CSV folder unavailable')));
  expect(download).toHaveBeenCalledTimes(2);
  expect(receipt().textContent).toMatch(/XLSX folder unavailable.*\.xlsx/);
  await act(async () => control(receipt(), 'Dismiss')!.click());
  expect(receipt().textContent).toMatch(/CSV folder unavailable.*\.csv/);
  await act(async () => control(receipt(), 'Dismiss')!.click());
  expect(receipt().textContent).toBe('');
}, 30000);

it('141 opens the saved combination object and closes on the top saved row in table order', async () => {
  const low = row('low', 'Low', 200), top = { ...row('top', '2× A + 2× B', 400), combo: true };
  const rejected = row('rejected', 'Too low', 1);
  sweep.mockResolvedValue({ rows: [low, rejected, top, failedRow('error', 'Error')], stopped: false });
  mount();
  type(field('Minimum apogee'), '100');
  await start();
  const opens = buttons().filter(b => b.textContent === 'Open');
  const resultsRegion = host.querySelector<HTMLElement>('[role="region"][aria-label="Batch simulation results"]');
  expect(resultsRegion?.tabIndex).toBe(0);
  expect(opens).toHaveLength(2);
  expect(opens[0]!.getAttribute('aria-label')).toBe('Open 2× A + 2× B in Results');
  expect(opens[0]!.tabIndex).toBe(0);
  expect(host.textContent).toContain('Open is available for rows saved when the sweep ended');
  act(() => opens[0]!.click());
  expect(opened[0]).toBe(saved[0]!.find(run => run.id === 'top'));
  expect(closes).toBe(1);
  opened = [];
  act(() => closeBtn().click());
  expect(opened[0]).toBe(saved[0]!.find(run => run.id === 'top'));
});

it('S3a-g7 / 141 makes results scrollable and opens the top saved row in table order', async () => {
  const low = row('low', 'Low', 200), top = { ...row('top', '2× A + 2× B', 400), combo: true };
  const rejected = row('rejected', 'Too low', 1);
  sweep.mockResolvedValue({ rows: [low, rejected, top, failedRow('error', 'Error')], stopped: false });
  mount();
  type(field('Minimum apogee'), '100');
  await start();
  const opens = buttons().filter(b => b.textContent === 'Open');
  const resultsRegion = host.querySelector<HTMLElement>('[role="region"][aria-label="Batch simulation results"]');
  expect(resultsRegion?.tabIndex).toBe(0);
  expect(opens).toHaveLength(2);
  expect(opens[0]!.getAttribute('aria-label')).toBe('Open 2× A + 2× B in Results');
  expect(opens[0]!.tabIndex).toBe(0);
  expect(host.textContent).toContain('Open is available for rows saved when the sweep ended');
  act(() => opens[0]!.click());
  expect(opened[0]).toBe(saved[0]!.find(run => run.id === 'top'));
  expect(closes).toBe(1);
  opened = [];
  act(() => closeBtn().click());
  expect(opened[0]).toBe(saved[0]!.find(run => run.id === 'top'));
});

it.each(['before', 'stopped', 'empty', 'quota', 'slots-full', 'overflow', 'running', 'escape', 'backdrop'] as const)(
  '141 close/open handles %s without selecting an unsaved or unfinished run', async mode => {
    const rows = mode === 'overflow' ? Array.from({ length: 501 }, (_, i) => row(`r${i}`, `Motor ${i}`, i + 100))
      : mode === 'empty' ? [] : [row('saved', 'Saved', 200)];
    if (mode === 'quota') {
      const original = localStorage;
      vi.stubGlobal('localStorage', {
        getItem: original.getItem.bind(original), removeItem: original.removeItem.bind(original), clear: original.clear.bind(original),
        setItem: (key: string, value: string) => {
          if (key === 'online-openrocket.sim-runs.v1') throw new Error('quota');
          original.setItem(key, value);
        },
      });
    }
    if (mode === 'slots-full') {
      const key = 'online-openrocket.sim-runs.v1';
      localStorage.setItem(key, '{damaged');
      for (const suffix of ['', '.2', '.3']) localStorage.setItem(`${key}.unreadable-backup${suffix}`, `{earlier${suffix}`);
    }
    if (mode === 'running') sweep.mockImplementation((_input, hooks) => new Promise(resolve => {
      hooks.onRows?.(rows);
      hooks.signal.addEventListener('abort', () => resolve({ rows, stopped: true }));
    }));
    else sweep.mockResolvedValue({ rows, stopped: mode === 'stopped' });
    mount();
    if (mode !== 'before') await start();
    if (mode === 'running') {
      expect(buttons().some(b => b.textContent === 'Open')).toBe(false);
      expect(closeBtn().disabled).toBe(true);
      await act(async () => stopBtn()!.click());
    }
    if (mode === 'overflow') {
      expect(buttons().filter(b => b.textContent === 'Open')).toHaveLength(BATCH_TABLE_ROWS - 1);
      expect(bodyRows()[0]!.textContent).toContain('Motor 500');
      expect(bodyRows()[0]!.querySelector('button')).toBeNull();
    }
    if (mode === 'quota') {
      const caution = host.querySelector('.batch-retention');
      expect(caution?.textContent).toContain('Browser storage refused the save for 1 accepted run.');
      expect(caution?.textContent).toContain('download one before closing');
    }
    if (mode === 'slots-full') {
      expect(host.querySelector('.batch-retention')?.textContent).toContain('All three run history recovery slots are occupied.');
      expect(host.querySelector('.batch-retention')?.textContent).toContain('download one before closing');
    }
    if (mode === 'escape') act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    else if (mode === 'backdrop') {
      const backdrop = host.querySelector('.prefs-overlay')!;
      act(() => {
        backdrop.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        backdrop.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
        backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
    } else act(() => closeBtn().click());
    if (['overflow', 'escape', 'backdrop'].includes(mode)) {
      expect(opened).toHaveLength(1);
      expect(opened[0]).toBe(saved[0]!.find(run => run.id === (mode === 'overflow' ? 'r499' : 'saved')));
    } else expect(opened).toEqual([]);
    expect(closes).toBe(1);
  });

it('r3-2 identical imported motor names remain distinct in the editor, summary and exclusions', () => {
  const base = MOTOR_DB.find(m => fitsMount(24, m))!;
  const added = ['ex:first', 'ex:second'].map(motorId => ({ ...base, motorId,
    manufacturerAbbrev: 'EX', realManufacturer: 'Maker', designation: 'E999', length: 1000 }));
  setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: new Date(0).toISOString(), liveCount: 0,
    added, changed: [], removed: [], rejected: [] });
  localStorage.setItem('online-openrocket.batch-my-motors.v1', JSON.stringify(added.map(m => m.motorId)));
  mount({ mounts: [{ ...MOUNTS[0]!, maxMotorLengthM: 0.2 }] });
  for (const m of added) expect(host.textContent).toContain(`Maker (EX) E999 [${m.motorId}]`);
  act(() => buttons().find(b => b.textContent === 'Edit my motors')!.click());
  const panel = host.querySelector('[aria-label="My motors"]')!;
  for (const m of added) expect(panel.textContent).toContain(`Maker (EX) E999 [${m.motorId}]`);
  act(() => host.querySelector<HTMLButtonElement>('fieldset .series-chip')!.click());
  act(() => checkbox('Fly only my motors').click());
  for (const m of added) expect(host.textContent).toContain(`Maker (EX) E999 [${m.motorId}]: too long`);
  const selected = host.querySelector<HTMLButtonElement>('fieldset .series-chip-on')!;
  expect(selected.closest('fieldset')!.disabled).toBe(true);
  expect(selected.getAttribute('aria-pressed')).toBe('true');
  expect(selected.textContent).toContain('✓');
});

it('r2-2 makes singles effective when a target change removes all combinations', async () => {
  const motor = MOTOR_DB.find(m => fitsMount(24, m))!;
  localStorage.setItem('online-openrocket.batch-my-motors.v1', JSON.stringify([motor.motorId]));
  sweep.mockResolvedValue({ rows: [row('one', 'One motor', 300)], stopped: false });
  mount({ tree: CLUSTER_TREE, mounts: CLUSTER_MOUNTS });
  act(() => checkbox('Fly only my motors').click());
  act(() => checkbox('Also fly each motor in every position').click());
  expect(primary().disabled).toBe(true);
  mount(); // Same dialog, now targeting a design with no mixed option.
  expect(host.textContent).not.toContain('Nothing to fly');
  expect(primary().disabled).toBe(false);
  expect(primary().textContent).toContain('Simulate 1 motor');
  await start();
  expect(sweep.mock.calls[0]![0].includeSingles).toBe(true);
  expect(host.querySelector('.batch-finished')!.textContent).toContain('simulated 1 motor;');
});

it('r2-2 resets singles and combinations when a saved target choice becomes stale', () => {
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', children: [{ type: 'bodytube', id: 'b', children:
    [0, 90, 180, 270].map((deg, i) => ({ type: 'innertube', id: i ? `m${i}` : 'mount', motorMount: true,
      outerRadius: 0.0125, thickness: 0.0005, radialPosition: 0.025, radialDirection: deg * Math.PI / 180 })) }] }] };
  const mounts = ['mount', 'm1', 'm2', 'm3'].map(id => ({ ...MOUNTS[0]!, id, label: id }));
  mount({ tree, mounts });
  const all = () => [...host.querySelectorAll('label')].find(l => l.textContent?.includes('Use all'))!.querySelector('input')!;
  act(() => all().click());
  act(() => all().click()); // Keep an explicit target choice with all tubes on.
  act(() => checkbox('mixed 2+2').click());
  act(() => checkbox('Also fly each motor in every position').click());
  mount({ tree: structuredClone(tree), mounts });
  expect(checkbox('Also fly each motor in every position').checked).toBe(true);
  expect(checkbox('mixed 2+2').checked).toBe(false);
});

it('r2-3 lets disabled filter chips shrink inside their fieldset', () => {
  mount();
  const fieldset = host.querySelector('fieldset')!;
  expect(fieldset.style.minWidth).toMatch(/^0(px)?$/);
  expect(fieldset.style.borderWidth).toMatch(/^0(px)?$/);
});

it('r2-4 uses collision-aware names in the owned list and singular/plural summary', () => {
  const added = ['123E999-9A', '234E999-9A'].map((designation, i) => ({
    ...labelMotor(designation, 'Cesaroni', `collision-${i}`), type: 'reload',
  }));
  setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: new Date(0).toISOString(), liveCount: 0,
    added, changed: [], removed: [], rejected: [] });
  localStorage.setItem('online-openrocket.batch-my-motors.v1', JSON.stringify(added.map(m => m.motorId)));
  mount();
  expect(host.textContent).toContain(`2 motors: Cesaroni ${added[0]!.designation}, Cesaroni ${added[1]!.designation}`);
  act(() => buttons().find(b => b.textContent === 'Edit my motors')!.click());
  const panel = host.querySelector('[aria-label="My motors"]')!;
  const selected = [...panel.querySelectorAll<HTMLInputElement>('input:checked')];
  added.forEach(m => expect(selected.some(input => input.closest('label')!.textContent?.includes(`Cesaroni ${m.designation}`))).toBe(true));
  act(() => selected[1]!.click());
  act(() => buttons().find(b => b.textContent === 'Edit my motors')!.click());
  expect(host.textContent).toContain('1 motor: Cesaroni ');
});

it('r2-6 shows the fine-step caution only when there are flights to run', () => {
  mount({ tree: CLUSTER_TREE, mounts: CLUSTER_MOUNTS, launch: { ...DEFAULT_CONDITIONS, timeStepS: 0.01 } });
  expect(host.textContent).toContain('is finer than');
  act(() => checkbox('Also fly each motor in every position').click());
  expect(candidateCount()).toBeGreaterThan(0);
  expect(host.textContent).not.toContain('is finer than');
  act(() => checkbox('mixed 2+2').click());
  expect(host.textContent).toContain('is finer than');
});

it('r2-7 typing in Search my motors filters the tick-list and clearing restores it', () => {
  mount();
  act(() => buttons().find(b => b.textContent === 'Edit my motors')!.click());
  const panel = host.querySelector('[aria-label="My motors"]')!;
  const search = panel.querySelector<HTMLInputElement>('input[type="search"]')!;
  const count = () => panel.querySelectorAll('input[type="checkbox"]').length;
  const before = count();
  type(search, 'no-such-motor-r2');
  expect(search.value).toBe('no-such-motor-r2');
  expect(count()).toBe(0);
  type(search, '');
  expect(count()).toBe(before);
  const motor = MOTOR_DB.find(m => fitsMount(24, m))!;
  type(search, motor.designation);
  expect(count()).toBeGreaterThan(0);
  expect(count()).toBeLessThan(before);
});

it('finds individual purchase names and shows a legacy single variant by its name', () => {
  const f25 = { ...labelMotor('F25W', 'AeroTech', 'inventory-f25'), delays: '4,6,7,9' };
  const c5 = { ...labelMotor('C5', 'Estes', 'inventory-c5'), delays: '3' };
  vi.spyOn(catalogue, 'useCatalogue').mockReturnValue([f25, c5]);
  localStorage.setItem('online-openrocket.batch-my-motors.v1', JSON.stringify([c5.motorId]));
  mount();
  expect(host.textContent).toContain('1 motor: Estes C5-3');
  act(() => buttons().find(b => b.textContent === 'Edit my motors')!.click());
  const panel = host.querySelector('[aria-label="My motors"]')!;
  expect(panel.textContent).not.toContain('all sold delays selected');
  const search = panel.querySelector<HTMLInputElement>('input[type="search"]')!;
  type(search, 'f25-6w');
  expect([...panel.querySelectorAll('label')].filter(label => label.querySelector('[type="checkbox"]'))
    .map(label => label.textContent)).toEqual([expect.stringContaining('AeroTech F25-6W')]);
  type(search, 'F25W');
  expect(panel.querySelectorAll('[type="checkbox"]')).toHaveLength(3);
});

it('finds a motor that is one row by each of its package names', () => {
  const g80 = { ...labelMotor('G80T', 'AeroTech', 'inventory-g80'), delays: '4,7,10,13,14' };
  vi.spyOn(catalogue, 'useCatalogue').mockReturnValue([g80]);
  localStorage.setItem('online-openrocket.batch-my-motors.v1', JSON.stringify([g80.motorId]));
  mount();
  act(() => buttons().find(b => b.textContent === 'Edit my motors')!.click());
  const panel = host.querySelector('[aria-label="My motors"]')!;
  const search = panel.querySelector<HTMLInputElement>('input[type="search"]')!;
  for (const name of ['G80-7T', 'g80-10t', 'G80T-14A']) {
    type(search, name);
    expect.soft(panel.querySelectorAll('[type="checkbox"]').length, name).toBeGreaterThan(0);
  }
  type(search, 'G80-8T');
  expect(panel.querySelectorAll('[type="checkbox"]')).toHaveLength(0);
});

it('r2-7 a three-candidate mixed-only 2+2 finishes as three flights', async () => {
  const motors = ['E10', 'E20', 'E30'].map(name => ({ ...labelMotor(name), type: 'reload' }));
  vi.spyOn(catalogue, 'useCatalogue').mockReturnValue(motors);
  localStorage.setItem('online-openrocket.batch-my-motors.v1', JSON.stringify(motors.map(m => m.motorId)));
  const rows = motors.map((_, i) => ({ ...row(`mix-${i}`, `Mix ${i}`, 300), combo: true }));
  sweep.mockResolvedValue({ rows, stopped: false });
  mount({ tree: CLUSTER_TREE, mounts: CLUSTER_MOUNTS });
  act(() => checkbox('Fly only my motors').click());
  act(() => checkbox('mixed 2+2').click());
  act(() => checkbox('Also fly each motor in every position').click());
  expect(primary().textContent).toContain('Simulate 3 flights');
  await start();
  expect(sweep.mock.calls[0]![0].includeSingles).toBe(false);
  expect(sweep.mock.calls[0]![0].candidates).toHaveLength(3);
  expect(host.querySelector('.batch-finished')!.textContent).toContain('simulated 3 flights;');
});

it.each(['cluster', 'separate tubes'])('S13a-9-3 discloses which passes use the weighing on %s', kind => {
  const separate = kind === 'separate tubes';
  const mounts = separate ? ['mount', 'm1', 'm2', 'm3'].map(id => ({ ...MOUNTS[0]!, id })) : CLUSTER_MOUNTS;
  const tree: RocketTree = separate ? { components: [{ type: 'stage', id: 's', children: [{ type: 'bodytube', id: 'b',
    children: mounts.map(({ id }, i) => ({ type: 'innertube', id, motorMount: true,
      outerRadius: 0.0125, thickness: 0.0005, radialPosition: 0.025, radialDirection: i * Math.PI / 2 })),
  }] }] } : CLUSTER_TREE;
  const fitting = MOTOR_DB.find(m => fitsMount(24, m) && isAvailable(m))!;
  const candidate = { ...fitting, motorId: 'weighing-test-long', designation: 'E100W4V', commonName: 'E100' };
  const otherMotor = { ...fitting, motorId: 'weighing-test-short', designation: 'E10W4V', commonName: 'E10' };
  const motors = [candidate, otherMotor];
  setCatalogueOverlay({
    baseGenerated: MOTOR_DB_DATE, fetchedAt: new Date().toISOString(), liveCount: 0,
    added: motors, changed: [], removed: [], rejected: [],
  });
  localStorage.setItem('online-openrocket.batch-my-motors.v1', JSON.stringify(motors.map(m => m.motorId)));
  mount({ tree, mounts, weighed: { mountId: 'mount', identity: candidateIdentity(candidate), pinned: false,
    name: candidate.designation, perMotorShiftKg: 0.01, deltaKg: separate ? 0.01 : 0.04 } });
  act(() => checkbox('Fly only my motors').click());
  const note = () => host.querySelector('.batch-weighed')!.textContent;
  expect(note()).toContain(`${candidate.designation} flies with`);
  act(() => checkbox('mixed 2+2').click());
  act(() => checkbox('Also fly each motor in every position').click());
  if (separate) {
    expect(note()).toContain('Mixed flights use the weighing only when that motor is in the weighed tube.');
    expect(note()).not.toContain('No selected pass');
    act(() => buttons().find(button => button.textContent === 'Edit my motors')!.click());
    const otherName = noteText(batchMotorNames(getCatalogue()).get(otherMotor.motorId)!);
    const other = [...host.querySelectorAll<HTMLLabelElement>('[aria-label="My motors"] label')].find(label =>
      label.textContent?.trim().split(' · Class ', 1)[0] === otherName && label.querySelector('input[type="checkbox"]:checked'));
    expect(other).toBeDefined();
    act(() => other!.querySelector('input')!.click());
    expect(loadBatchMyMotors()).toEqual([candidate.motorId]);
    expect(candidateCount()).toBe(1);
    expect(note()).toContain('No selected pass uses the weighing');
  } else {
    expect(note()).toContain('No selected pass uses the weighing');
    expect(note()).not.toContain('flies with');
    act(() => checkbox('Also fly each motor in every position').click());
    expect(note()).toContain('Only the all-same pass uses the weighing. Mixed flights use catalogue weights.');
  }
});

it.each([4, 8])('Dec21:S3a-7 names mixed-only tabs for %s motors and omits the empty same-motor tab', async motorCount => {
  const r = { ...row('mixed', 'two motors', 300), combo: true };
  r.run!.motorConfig = 'mixed 2+2';
  r.run!.motorCount = motorCount;
  sweep.mockResolvedValue({ rows: [r], stopped: false });
  const fitting = MOTOR_DB.filter(m => fitsMount(24, m) && isAvailable(m));
  const maker = fitting.find(m => {
    const n = fitting.filter(other => other.manufacturerAbbrev === m.manufacturerAbbrev).length;
    return n >= 2 && n < 10;
  })!.manufacturerAbbrev;
  localStorage.setItem('online-openrocket.batch-criteria.v1', JSON.stringify({ manufacturers: [maker] }));
  mount({ tree: CLUSTER_TREE, mounts: CLUSTER_MOUNTS, assignedIgnitions: { mount: { event: 'launch', delay: 1 } } });
  expect(checkbox('Also fly each motor in every position').checked).toBe(true);
  act(() => checkbox('Also fly each motor in every position').click());
  expect(primary().disabled).toBe(true);
  expect(host.textContent).toContain('Nothing to fly');
  act(() => checkbox('mixed 2+2').click());
  expect(host.querySelector('h2')?.textContent).toContain('Next sweep: mixed flights only');
  expect(host.querySelector('h2')?.textContent).not.toContain('each candidate installs');
  expect(host.textContent).toContain('Next sweep: The sweep targets 4 motor positions');
  await start();
  expect(sweep.mock.calls[0]![0].includeSingles).toBe(false);
  act(() => buttons().find(b => b.textContent?.includes('XLSX'))!.click());
  const bytes = new Uint8Array(await vi.mocked(downloadBlob).mock.calls[0]![0].arrayBuffer());
  const workbook = strFromU8(unzipSync(bytes)['xl/workbook.xml']!);
  expect(workbook).toContain('All results');
  expect(workbook).toContain(`name="Mixed 2+2${motorCount === 8 ? ' per cluster' : ''}"`);
  expect(workbook).not.toContain('Same motor in every target');
});

it('137 renders the current bore impulse chips, loads legacy criteria, and persists a class toggle', () => {
  localStorage.setItem('online-openrocket.batch-criteria.v1', JSON.stringify({ manufacturers: [], classes: [] }));
  mount();
  const group = host.querySelector('[aria-label="Impulse classes"]')!;
  expect(group).not.toBeNull();
  expect(group.textContent).toContain('Class');
  const chips = [...group.querySelectorAll('button')];
  const offered = impulseClassesForMount(24, false, MOTOR_DB);
  expect(chips).toHaveLength(offered.length);
  offered.forEach((c, i) => {
    expect(chips[i]!.textContent?.trim()).toBe(`${c.letter} ${c.count}`);
  });
  expect(chips.every(b => b.getAttribute('aria-pressed') === 'false')).toBe(true);
  act(() => chips[0]!.click());
  expect(chips[0]!.getAttribute('aria-pressed')).toBe('true');
  expect(chips[0]!.textContent).toContain('✓');
  const selected = JSON.parse(localStorage.getItem('online-openrocket.batch-criteria.v1')!).impulse;
  expect(selected).toHaveLength(1);
  expect(MOTOR_DB.filter(m => fitsMount(24, m)).some(m => m.impulseClass.startsWith(selected[0]))).toBe(true);
});

it('138 My motors overrides OOP and chips, feeds combinations, persists editing, and refuses an empty list', async () => {
  const oop = { ...labelMotor('E10'), availability: 'OOP' };
  const other = { ...labelMotor('E20'), delays: '4,6' };
  vi.spyOn(catalogue, 'useCatalogue').mockReturnValue([oop, other]);
  localStorage.setItem('online-openrocket.batch-my-motors.v1', JSON.stringify([oop.motorId, other.motorId]));
  localStorage.setItem('online-openrocket.batch-criteria.v1', JSON.stringify({ manufacturers: ['Invisible'], classes: [1], impulse: ['Z'] }));
  sweep.mockResolvedValue({ rows: [], stopped: false });
  mount({ tree: CLUSTER_TREE, mounts: CLUSTER_MOUNTS });
  act(() => checkbox('Fly only my motors').click());
  act(() => checkbox('mixed 2+2').click());
  expect(candidateCount()).toBe(3);
  expect(checkbox('include OOP').disabled).toBe(true);
  expect(host.querySelector('fieldset')!.disabled).toBe(true);
  expect(host.textContent).toContain('your choices are kept');
  await start();
  expect(sweep.mock.calls[0]![0].candidates.map(m => [m.motorId, m.batchDelay])).toEqual([
    [oop.motorId, 5], [other.motorId, 4], [other.motorId, 6],
  ]);
  expect(sweep.mock.calls[0]![0].splits).toHaveLength(1);
  act(() => buttons().find(b => b.textContent === 'Edit my motors')!.click());
  const panel = host.querySelector('[aria-label="My motors"]')!;
  expect(panel.querySelectorAll('input[type="checkbox"]:checked')).toHaveLength(3);
  act(() => buttons().find(b => b.textContent === 'Clear list')!.click());
  expect(JSON.parse(localStorage.getItem('online-openrocket.batch-my-motors.v1')!)).toEqual([]);
  expect(primary().disabled).toBe(true);
  expect(host.textContent).toContain('No fitting motors in My motors');
  act(() => panel.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  expect(JSON.parse(localStorage.getItem('online-openrocket.batch-my-motors.v1')!)).toHaveLength(1);
  expect(candidateCount()).toBe(1);
  act(() => checkbox('Fly only my motors').click());
  expect(host.querySelector('fieldset')!.disabled).toBe(false);
  expect(JSON.parse(localStorage.getItem('online-openrocket.batch-criteria.v1')!).impulse).toEqual(['Z']);
});

it('138 displays named fit, length and unavailable exclusions as Information', () => {
  const wide = MOTOR_DB.find(m => !fitsMount(24, m))!;
  const long = MOTOR_DB.find(m => fitsMount(24, m) && m.length > 50)!;
  localStorage.setItem('online-openrocket.batch-my-motors.v1', JSON.stringify([wide.motorId, long.motorId, 'ex:missing']));
  mount({ mounts: [{ ...MOUNTS[0]!, label: 'Target\u202eMMT', maxMotorLengthM: 0.05 }] });
  act(() => checkbox('Fly only my motors').click());
  expect(host.textContent).toContain('too wide for Target[U+202E]MMT');
  expect(host.textContent).toContain('too long for Target[U+202E]MMT (max');
  expect(host.textContent).toContain('ex:missing: unavailable');
  const information = [...host.querySelectorAll('p')].find(p => p.textContent?.includes('ex:missing: unavailable'))!;
  expect(information).toBeDefined();
  expect(information.classList.contains('message-tier')).toBe(false);
});

it('Round 5 filters every target bore and names the limiting mount, preserving box-OFF candidates', async () => {
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', children: [{ type: 'bodytube', id: 'b', children:
    [16.90, 16.49].map((bore, i) => ({ type: 'innertube', id: i ? 'narrow' : 'mount', name: i ? 'Narrow MMT' : 'Wide MMT',
      motorMount: true, outerRadius: bore / 2000 + 0.0005, thickness: 0.0005 })) }] }] };
  const mounts = [{ ...MOUNTS[0]!, diameterMm: 17, label: 'Wide MMT' },
    { ...MOUNTS[0]!, id: 'narrow', diameterMm: 16, label: 'Narrow MMT' }];
  sweep.mockResolvedValue({ rows: [], stopped: false });
  const narrow = { ...labelMotor('C25'), diameter: 13, delays: '4,6' };
  const wide = { ...labelMotor('D25'), diameter: 18, delays: '3,5,7' };
  vi.spyOn(catalogue, 'useCatalogue').mockReturnValue([narrow, wide]);
  mount({ tree, mounts });
  expect(candidateCount()).toBe(2);
  expect(host.textContent).toContain('excluded — too wide for Narrow MMT');
  await start();
  expect(sweep.mock.calls[0]![0].candidates).toEqual([4, 6].map(batchDelay => ({ ...narrow, batchDelay })));
  const allBox = [...host.querySelectorAll('label')].find(l => l.textContent?.includes('Use all'))!.querySelector('input')!;
  act(() => allBox.click());
  expect(candidateCount()).toBe(5);
  expect(host.textContent).not.toContain('excluded — too wide for');
  await start();
  expect(sweep.mock.calls[1]![0].targetMountIds).toBeUndefined();
  expect(sweep.mock.calls[1]![0].candidates).toEqual([
    ...[4, 6].map(batchDelay => ({ ...narrow, batchDelay })),
    ...[3, 5, 7].map(batchDelay => ({ ...wide, batchDelay })),
  ]);
});

it('r4-5 distinguishes six-ring arrangements with identical motor totals in Open accessible names', async () => {
  const mixed = (key: string, pairs: string[]): BatchRow => {
    const result = { ...row(key, '4× Acme E22 + 2× Acme E20', 300), combo: true };
    result.run = { ...result.run!, batch: true, motorConfig: 'mixed 4+2', batchMounts:
      Array.from({ length: 6 }, (_, i) => ({ mountId: `tube${i + 1}`, mountName: `MMT ${i + 1}`,
        role: 'candidate' as const, motor: `Acme ${pairs[i % 3]}`, count: 1 })) };
    return result;
  };
  const rows = [mixed('a', ['E22', 'E20', 'E22']), mixed('b', ['E22', 'E22', 'E20'])];
  sweep.mockResolvedValue({ rows, stopped: false });
  mount();
  await start();
  const cells = bodyRows().map(tr => tr.querySelector('td')!.textContent!);
  for (const r of rows) expect(cells.find(text => text.includes(batchLoadoutText(r.run!)!))).toBeDefined();
  expect(cells[0]).not.toBe(cells[1]);
  const opens = buttons().filter(b => b.textContent === 'Open');
  const names = opens.map(b => b.getAttribute('aria-label'));
  expect(new Set(names).size).toBe(2);
  for (const r of rows) expect(names).toContain(`Open ${r.label} · ${batchLoadoutText(r.run!)} in Results`);
  act(() => opens[1]!.click());
  expect(opened[0]).toBe(saved[0]!.find(run => run.id === 'b'));
  // Editing the current picker/tree cannot replace a completed row's evidence.
  mount({ tree: structuredClone(TREE), mounts: [{ ...MOUNTS[0]!, label: 'Renamed today' }] });
  expect(bodyRows().map(tr => tr.querySelector('td')!.textContent!)).toEqual(cells);
});

it.each([2, 3, 4, 6])('152 r6 shows mirror skipping only for selectable separate ring splits: %s tubes', n => {
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', children: [{ type: 'bodytube', id: 'b', children:
    Array.from({ length: n }, (_, i) => ({ type: 'innertube', id: i ? `m${i}` : 'mount', motorMount: true,
      length: 0.2, outerRadius: 0.0125, thickness: 0.0005, radialPosition: 0.025, radialDirection: i * 2 * Math.PI / n })) }] }] };
  const mounts = Array.from({ length: n }, (_, i) => ({ ...MOUNTS[0]!, id: i ? `m${i}` : 'mount' }));
  mount({ tree, mounts });
  expect(host.textContent?.includes('Skip mirror arrangements')).toBe(n === 4 || n === 6);
  expect(host.querySelector('#batch-mirror-condition') !== null).toBe(n === 4 || n === 6);
  if (n === 4 || n === 6) {
    act(() => [...host.querySelectorAll('label')].find(l => l.textContent?.includes(`Use all ${n} matching mounts`))!.querySelector('input')!.click());
    expect(checkbox('Skip mirror arrangements').disabled).toBe(true);
    expect(host.querySelector('#batch-mirror-condition')).not.toBeNull();
  }
});

it.each([4, 6].flatMap(n => [
  { setting: 'motorOverhang', value: 0 }, { setting: 'cluster', value: 'single' },
  { setting: 'maxMotorLength', value: 0.25 }, { setting: 'density', value: 500 },
].map(change => ({ n, ...change }))))('153 shows correct mirror eligibility and reason for $setting on $n tubes', ({ n, setting, value }) => {
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', children: [{ type: 'bodytube', id: 'b', children: [
    ...Array.from({ length: n }, (_, i) => ({ type: 'innertube' as const, id: i ? `m${i}` : 'mount', motorMount: true,
      length: 0.2, outerRadius: 0.0125, thickness: 0.0005, radialPosition: 0.025, radialDirection: i * 2 * Math.PI / n })),
    { type: 'parachute', id: 'chute', deployEvent: 'Apogee' },
  ] }] }] };
  const mounts = Array.from({ length: n }, (_, i) => ({ ...MOUNTS[0]!, id: i ? `m${i}` : 'mount' }));
  const tube = tree.components[0]!.children![0]!.children![1]!;
  tube[setting] = value;
  mount({ tree, mounts });
  expect(checkbox('Skip mirror arrangements').disabled).toBe(setting === 'density');
  if (setting === 'density') {
    expect(host.querySelector('#batch-mirror-condition')!.textContent).toContain('identical material density settings');
  } else {
    expect(host.querySelector('#batch-mirror-condition')!.textContent).not.toContain('recovery independent of motor ejection charges to prove');
  }
});

it.each([4, 6])('152 hides mirror skipping for one %s-ring cluster mount', n => {
  const tree = structuredClone(CLUSTER_TREE);
  tree.components[0]!.children![0]!.children![0]!['cluster'] = `${n}-ring`;
  mount({ tree, mounts: [{ ...CLUSTER_MOUNTS[0]!, motorCount: n }] });
  expect(checkbox(n === 4 ? 'mixed 2+2' : 'mixed 3+3')).toBeDefined();
  expect(host.textContent).not.toContain('Skip mirror arrangements');
  expect(host.querySelector('#batch-mirror-condition')).toBeNull();
});

it.each([4, 6])('152 keeps mirror skipping off and offers wide %s-ring reduction with rounding disclosure', async n => {
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', children: [{ type: 'bodytube', id: 'b', children:
    Array.from({ length: n }, (_, i) => ({ type: 'innertube', id: i ? `m${i}` : 'mount', name: `MMT ${i + 1}`, motorMount: true,
      length: 0.2, outerRadius: 0.0125, thickness: 0.0005, radialPosition: 0.025, radialDirection: i * 2 * Math.PI / n })) }] }] };
  const mounts = Array.from({ length: n }, (_, i) => ({ ...MOUNTS[0]!, id: i ? `m${i}` : 'mount' }));
  const motors = ['E10', 'E20', 'E30'].map(name => ({ ...labelMotor(name), type: 'reload' }));
  vi.spyOn(catalogue, 'useCatalogue').mockReturnValue(motors);
  localStorage.setItem('online-openrocket.batch-my-motors.v1', JSON.stringify(motors.map(m => m.motorId)));
  const r = { ...row('representative', 'Representative', 300), combo: true, mirrors: ['MMT 1: B; MMT 2: A'] };
  r.run = { ...r.run!, batch: true, batchMounts: [
    { mountId: 'mount', mountName: 'MMT 1', motor: 'A', role: 'candidate', count: 1 },
    { mountId: 'm1', mountName: 'MMT 2', motor: 'B', role: 'candidate', count: 1 },
  ] };
  sweep.mockResolvedValue({ rows: [r], stopped: false });
  mount({ tree, mounts });
  act(() => checkbox('Fly only my motors').click());
  const halvesName = n === 4 ? 'mixed 2+2' : 'mixed 3+3';
  act(() => checkbox(halvesName).click());
  if (n === 6) act(() => checkbox('mixed 4+2 / 2+2+2').click());
  const mirrors = checkbox('Skip mirror arrangements');
  expect(mirrors.checked).toBe(false);
  expect(mirrors.disabled).toBe(false); // Auto is the dialog default.
  expect(checkbox(halvesName).closest('label')!.title).toContain('adds 6 mixed flights');
  expect(checkbox(halvesName).closest('label')!.title).toContain('Fly every arrangement across the separate tubes.');
  await start();
  expect(sweep.mock.calls[0]![0].skipMirrors).toBeUndefined();
  expect(primary().textContent).toContain(`Simulate ${n === 4 ? 9 : 33} flights`);
  act(() => mirrors.click());
  expect(mirrors.checked).toBe(true);
  expect(checkbox(halvesName).closest('label')!.title).toContain('adds 3 mixed flights');
  expect(host.querySelector('#batch-mirror-condition')!.textContent).toContain(`${halvesName} adds 3 mixed flights`);
  expect(host.querySelector('#batch-mirror-condition')!.textContent).toContain('no per-motor');
  expect(host.querySelector('#batch-mirror-condition')!.textContent).toContain('Mirrored layouts of identical tubes fly the same physics');
  expect(host.querySelector('#batch-mirror-condition')!.textContent).toContain('computed numbers can differ slightly from rounding (by millimetres in the app’s tests)');
  expect(host.querySelector('#batch-mirror-condition')!.textContent).not.toContain('few millimetres');
  if (n === 6) {
    expect(checkbox('mixed 4+2 / 2+2+2').closest('label')!.title).toContain('adds 7 mixed flights');
    expect(host.querySelector('#batch-mirror-condition')!.textContent).toContain('mixed 4+2 / 2+2+2 adds 7 mixed flights');
  }
  expect(primary().textContent).toContain(`Simulate ${n === 4 ? 6 : 13} flights`);
  await start();
  expect(sweep.mock.calls[1]![0].skipMirrors).toBe(true);
  expect(bodyRows()[0]!.textContent).toContain('MMT 1: B; MMT 2: A — same flight as A in MMT 1; B in MMT 2');
  expect(bodyRows()[0]!.textContent).toContain('Delay and optimum delay not shown');
  for (const launch of [{ ...DEFAULT_CONDITIONS, windAverage: 5 }, { ...DEFAULT_CONDITIONS, launchRodAngleDeg: 5 }]) {
    mount({ tree, mounts, launch });
    expect(checkbox('Skip mirror arrangements').disabled).toBe(false);
    expect(checkbox('Skip mirror arrangements').checked).toBe(true);
    expect(primary().textContent).toContain(`Simulate ${n === 4 ? 6 : 13} flights`);
  }
  mount({ tree, mounts, assignedIgnitions: { m1: { event: 'never', delay: 0 } } });
  expect(checkbox('Skip mirror arrangements').disabled).toBe(true);
  expect(checkbox('Skip mirror arrangements').checked).toBe(false);
  expect(host.querySelector('#batch-mirror-condition')!.textContent).toContain('identical ignition');
  await start();
  expect(sweep.mock.calls[2]![0].skipMirrors).toBeUndefined();
  // Keep the choice discoverable when only one tube is currently targeted:
  // selecting all matching mounts makes the separate ring available again.
  act(() => [...host.querySelectorAll('label')].find(l => l.textContent?.includes(`Use all ${n} matching mounts`))!.querySelector('input')!.click());
  expect(checkbox('Skip mirror arrangements').disabled).toBe(true);
  expect(host.querySelector('#batch-mirror-condition')!.textContent).toContain('Select four or six separate ring tubes');
});

it('124/125 offers all matching empty tubes by default, restores defaults on picker change and passes ring groups', async () => {
  localStorage.setItem('online-openrocket.batch-criteria.v1', JSON.stringify({ manufacturers: ['Klima'] }));
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', children: [{ type: 'bodytube', id: 'b', children:
    [0, 90, 180, 270].map((deg, i) => ({ type: 'innertube', id: i ? `m${i}` : 'mount', name: 'MMT', motorMount: true,
      outerRadius: 0.0125, thickness: 0.0005, radialPosition: 0.025, radialDirection: deg * Math.PI / 180 })) }] }] };
  const mounts = ['mount', 'm1', 'm2', 'm3'].map(id => ({ ...MOUNTS[0]!, id, label: id }));
  sweep.mockResolvedValue({ rows: [], stopped: false });
  mount({ tree, mounts });
  const allBox = () => [...host.querySelectorAll('label')].find(l => l.textContent?.includes('Use all'))!.querySelector('input')!;
  expect(allBox().checked).toBe(true);
  expect(host.textContent).toContain('Candidates fly in MMT 1, MMT 2, MMT 3 and MMT 4.');
  const mixed = [...host.querySelectorAll('label')].find(l => l.textContent?.trim() === 'mixed 2+2')!.querySelector('input')!;
  act(() => mixed.click());
  await start();
  expect(sweep.mock.calls[0]![0].targetMountIds).toEqual(['mount', 'm1', 'm2', 'm3']);
  expect(sweep.mock.calls[0]![0].splits[0]?.mountGroups).toEqual([['mount', 'm2'], ['m1', 'm3']]);
  mount({ tree, mounts, assignedIgnitions: { m1: { event: 'launch', delay: 1 }, m3: { event: 'launch', delay: 1 } } });
  const count = candidateCount();
  expect(host.textContent).toContain(`+${count * (count - 1)} mixed 2+2 combinations`);
  expect(mixed.closest('label')!.title).toContain(`${count * (count - 1)} mixed flights`);
  expect(mixed.closest('label')!.title).toContain('every arrangement');
  expect(primary().textContent).toContain(`Simulate ${new Intl.NumberFormat('en-US').format(count ** 2)} flights`);
  mount({ tree, mounts });
  act(() => allBox().click());
  expect(allBox().checked).toBe(false);
  expect(host.textContent).toContain('Each row is that mix');
  const picker = [...host.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === 'm1'))!;
  act(() => { picker.value = 'm1'; picker.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(allBox().checked).toBe(true);
  act(() => allBox().click());
  expect(allBox().checked).toBe(false);
  mount({ tree, mounts }); // Same design and picker: the explicit tick is retained.
  // mount() restores initialMountId only when mounting; the existing component stays on m1.
  expect(allBox().checked).toBe(false);
  mount({ tree: structuredClone(tree), mounts });
  expect(allBox().checked).toBe(true);
  mount({ tree, mounts }); // Returning to an old tree must not resurrect an old explicit tick.
  expect(allBox().checked).toBe(true);
  mount({ tree, mounts: mounts.map(m => m.id === 'm2' ? { ...m, maxMotorLengthM: 0 } : m) });
  expect(candidateCount()).toBe(0);
  expect(host.textContent).toContain('m2’s max motor length');
});

it.each([55.4, 55.432])('shows the same %s ft/s personal threshold in the Batch disclosure, headers and cells', async threshold => {
  const minRodExitVelocity = uiToSi('velocity', 'ft/s', threshold);
  const rodExitVelocity = uiToSi('velocity', 'ft/s', 55.2);
  const safetyLimits = { minRodExitVelocity };
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { velocity: 'ft/s', length: 'ft' }, safetyLimits }));
  const short = row('short', 'Short rail', 300);
  Object.assign(short.run!, { safetyLimits, rodExitVelocity, safeLiftoffSpeed: false,
    railProfile: { segments: [[0, rodExitVelocity, 0, 3]], railM: 3, offsetM: 0, allowance: false, thrustEnded: false } });
  sweep.mockResolvedValue({ rows: [short], stopped: false });
  mount();
  await start();
  expect(host.textContent).toContain(`Judged against your safety limits: rod exit ${threshold} ft/s`);
  const headers = [...host.querySelectorAll('.motor-table th')].map(header => header.textContent);
  expect(headers.slice(4, 6)).toEqual([`Travel for ${threshold} ft/s (ft)`, `Rail for ${threshold} ft/s (ft)`]);
  for (const index of [4, 5]) expect(bodyRows()[0]?.children[index]?.textContent).toContain(`${threshold} ft/s not reached`);
});

it('Dec21:S3a-6 names rejected recovery checks and exposes their details in the row', async () => {
  const landing = row('landing', 'Fast landing', 300);
  const opening = row('opening', 'Fast opening', 300);
  const landingText = 'Landing under the main is too fast and can damage the rocket.';
  const openingText = 'The main opens too fast and can tear or break its attachment.';
  Object.assign(landing.run!, { comments: landingText, commentTypes: ['landing-rate'], commentLevels: ['warning'] });
  Object.assign(opening.run!, { comments: openingText, commentTypes: ['opening-speed'], commentLevels: ['warning'] });
  sweep.mockResolvedValue({ rows: [landing, opening], stopped: false });
  mount();
  await start();
  for (const [name, cause, detail] of [['Fast landing', 'Landing rate', landingText],
    ['Fast opening', 'Recovery opening speed', openingText]] as const) {
    const tr = bodyRows().find(row => row.cells[0]!.textContent?.includes(name)) as HTMLTableRowElement;
    const verdict = tr.cells[tr.cells.length - 1]!;
    expect(verdict.textContent).toContain('⚠ danger');
    expect(verdict.querySelector('details summary')?.textContent).toBe(cause);
    expect(verdict.querySelector('details')?.textContent).toContain(detail);
    expect(tr.querySelector('button[aria-label^="Open "]')).toBeNull();
  }
});

it('BX26-15 shows the real missed-main Caution alongside an accepted sweep verdict', async () => {
  const { runBatchSweep: fly } = await vi.importActual<typeof import('../services/batchSweep.js')>('../services/batchSweep.js');
  const { tree } = importOrk(readFileSync('src/data/examples/dual-deploy.ork'));
  const chutes: ComponentNode[] = [];
  const findChutes = (nodes: ComponentNode[]) => {
    for (const node of nodes) {
      if (node.type === 'parachute') chutes.push(node);
      findChutes(node.children ?? []);
    }
  };
  findChutes(tree.components);
  const main = chutes.find(chute => chute.deployEvent === 'altitude')!;
  const drogue = chutes.find(chute => chute.deployEvent === 'apogee')!;
  main.deployAltitude = 3000;
  drogue.diameter = 36 * 0.0254;
  const mountId = treeModel.motorMounts(tree)[0]!.id!;
  const target = { ...MOUNTS[0]!, id: mountId, diameterMm: 29 };
  const candidate = MOTOR_DB.find(entry => entry.manufacturerAbbrev === 'AeroTech' && entry.designation === 'H128W')!;
  const motor = (await loadCatalogueMotor('AeroTech', 'H128W', 8))!;
  const rocket = OrkRocket.buildTree(treeModel.engineTree(tree));
  try {
    const flown = await fly({ tree, info: rocket.staticInfo(), mounts: [target], target, candidates: [candidate], splits: [],
      assignedMotors: {}, assignedMountMotors: {}, assignedMotorIds: {}, assignedIgnitions: {}, autoDelay: false, model: 'kbf',
      launch: DEFAULT_CONDITIONS, rocketName: tree.name! }, { signal: new AbortController().signal },
      { fetchSpec: async () => motor.spec, nozzleFor: async () => null, yieldToUi: async () => {} });
    expect(flown.rows[0]?.run?.commentTypes).toContain('recovery-missed');
    sweep.mockResolvedValue(flown);
    mount();
    await start();
    const verdict = bodyRows()[0]?.lastElementChild;
    expect(verdict?.textContent).toContain('\u2713 accepted');
    expect([...verdict!.querySelectorAll('.message-caution')].map(note => note.textContent))
      .toContainEqual(expect.stringContaining('did not open in flight'));
    expect(host.textContent).toContain('1 met your criteria');
  } finally { rocket.release(); }
}, 30000);

it('S13b-5 qualifies the Apogee cell when a real Batch flight stops climbing before apogee', async () => {
  const { runBatchSweep: fly } = await vi.importActual<typeof import('../services/batchSweep.js')>('../services/batchSweep.js');
  const candidate = entry('a', 'Acme', 'E20', '5');
  const tree = rocket({ deployEvent: 'apogee' });
  const run = (maxFlightTimeS: number) => fly(input(tree, {
    candidates: [candidate], autoDelay: false, launch: { ...DEFAULT_CONDITIONS, maxFlightTimeS },
  }), { signal: new AbortController().signal },
  { fetchSpec: fetchFrom({ a: curve('E20') }), nozzleFor: nozzles({}) });
  const short = await run(1);
  const complete = await run(1200);
  expect(mainFlightStoppedClimbing(short.rows[0]!.run!)).toBe(true);
  expect(mainFlightStoppedClimbing(complete.rows[0]!.run!)).toBe(false);
  mount();
  const apogeeCell = () => {
    const column = [...host.querySelectorAll('th')].findIndex(th => th.textContent?.startsWith('Apogee ('));
    return bodyRows()[0]?.cells[column]?.textContent;
  };
  sweep.mockResolvedValueOnce(short);
  await start();
  expect(apogeeCell()).toContain('highest recorded');
  sweep.mockResolvedValueOnce(complete);
  await start();
  expect(apogeeCell()).toMatch(/^\d/);
  expect(apogeeCell()).not.toContain('highest recorded');
}, 30000);

it('Dec21:S3a-6 names recorded guidance failures on a row that passes Batch and labels the exported flags', async () => {
  localStorage.setItem('online-openrocket.batch-criteria.v1', JSON.stringify({ minRodExit: 12, minThrustToWeight: 3 }));
  const safetyLimits = { minRodExitVelocity: 18, minThrustToWeight: 6 };
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ safetyLimits }));
  const warned = row('warned', 'Warning motor', 300);
  Object.assign(warned.run!, { safetyLimits, rodExitVelocity: 13, thrustToWeightAtRod: 4, safeLiftoffSpeed: false, safeThrustToWeight: false, simWarnings: [],
    comments: 'Rod-exit speed 13 < guidance. | Thrust:weight 4:1 at rod exit < 5:1.', commentLevels: ['warning', 'warning'],
    commentChecks: ['minRodExitVelocity', 'minThrustToWeight'] });
  sweep.mockResolvedValue({ rows: [warned], stopped: false });
  mount();
  await start();
  const verdict = bodyRows()[0]!.querySelector('td:last-child')!;
  expect(verdict.textContent).toContain('✓ accepted');
  expect(verdict.textContent).toContain('⚠ danger');
  expect([...verdict.querySelectorAll('summary')].map(summary => summary.textContent))
    .toEqual(['Low rod-exit speed', 'Low thrust-to-weight ratio']);
  expect([...verdict.querySelectorAll('details p')].map(detail => detail.textContent))
    .toEqual(['Rod-exit speed 13 < guidance.', 'Thrust:weight 4:1 at rod exit < 5:1.']);
  expect(host.textContent).toContain('1 met your criteria');
  expect(loadRuns().map(r => r.id)).toEqual(['warned']);
  const disclosure = [...host.querySelectorAll('p.motor-db-meta')].filter(p => p.textContent?.startsWith('Batch uses a minimum'));
  expect(disclosure).toHaveLength(2);
  expect(disclosure[1]?.textContent).toContain('Batch uses a minimum rod-exit speed of 12.0 m/s');
  expect(disclosure[1]?.textContent).toContain('Batch uses a minimum thrust to weight of 3:1 for acceptance.');
  act(() => { buttons().find(b => b.textContent === '⬇ CSV')!.click(); });
  const csv = await vi.mocked(downloadBlob).mock.calls[0]![0].text();
  const [header, data] = csv.split('\n').map(line => line.split(','));
  for (const label of ['Lift-off speed OK (recorded flight check)', 'Thrust:weight OK (recorded flight check)']) {
    expect(data?.[header!.indexOf(label)]).toBe('NO');
  }
  act(() => { buttons().find(b => b.textContent === '⬇ XLSX')!.click(); });
  const files = unzipSync(new Uint8Array(await vi.mocked(downloadBlob).mock.calls[1]![0].arrayBuffer()));
  expect(strFromU8(files['xl/worksheets/sheet1.xml']!)).toContain('Lift-off speed OK (recorded flight check)');
  expect(strFromU8(files['xl/worksheets/sheet1.xml']!)).toContain('Thrust:weight OK (recorded flight check)');
});

it.each(['SIM_ABORT', 'INCOMPLETE_FLIGHT'])('Dec21:S3a-6 shows a stopped branch and its reason once (%s)', async key => {
  const stopped = row('stopped', 'Stopped flight', 300);
  const reason = key === 'SIM_ABORT'
    ? 'The Booster stage’s flight stopped before it finished. The motor burned out without lifting the rocket.'
    : 'The Booster stage’s flight ended at the simulation time limit before ground contact.';
  Object.assign(stopped.run!, { simWarnings: [{ key, priority: 'HIGH', message: reason }] });
  sweep.mockResolvedValue({ rows: [stopped], stopped: false });
  mount();
  await start();
  const verdict = bodyRows()[0]!.lastElementChild!.textContent!;
  expect(verdict.match(/flight stopped early/gi)).toHaveLength(1);
  expect(verdict.split(reason)).toHaveLength(2);
});

it('Dec21:S3a-6 shows each cause once when a failed Batch check or plugged-charge note already names it', async () => {
  localStorage.setItem('online-openrocket.batch-criteria.v1', JSON.stringify({ minRodExit: 12, minThrustToWeight: 3 }));
  const warned = row('warned-once', 'Warning motor', 300);
  const charge = 'Main | 36in waits for an ejection charge that this motor cannot fire.';
  Object.assign(warned.run!, { rodExitVelocity: 10, thrustToWeightAtRod: 2, safeLiftoffSpeed: false, safeThrustToWeight: false,
    comments: ['Rod-exit speed 10 < guidance.', 'Thrust:weight 2:1 at rod exit < guidance.', charge.replace('|', '/')].join(' | '),
    commentLevels: ['warning', 'warning', 'warning'], commentChecks: ['minRodExitVelocity', 'minThrustToWeight', null],
    pluggedChargeConsequences: [charge] });
  sweep.mockResolvedValue({ rows: [warned], stopped: false });
  mount();
  await start();
  const verdict = bodyRows()[0]!.lastElementChild!;
  expect(verdict.textContent).toContain('rod-exit velocity, thrust:weight');
  expect(verdict.textContent).toContain(charge);
  expect(verdict.querySelector('details')).toBeNull();
});

it('preserves the base Batch copy and export labels for default safety limits and a 14 m/s criterion', async () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { velocity: 'm/s', length: 'm' } }));
  localStorage.setItem('online-openrocket.batch-criteria.v1', JSON.stringify({ minRodExit: 14 }));
  const warned = row('warned-default', 'Warning motor', 300);
  Object.assign(warned.run!, { rodExitVelocity: 14.5, safeLiftoffSpeed: false,
    comments: 'Rod-exit speed 14.5 < guidance.', commentLevels: ['warning'], commentChecks: ['minRodExitVelocity'] });
  sweep.mockResolvedValue({ rows: [warned], stopped: false });
  mount();
  expect(host.textContent).not.toContain('Batch uses a minimum');
  await start();
  // Pinned from 047da438 BatchSimulate.tsx, simStore.ts and railNeeded.ts.
  expect(host.textContent).toContain('Open is available for rows saved when the sweep ended. Changing criteria updates verdicts.');
  expect(host.textContent).not.toContain('Batch uses a minimum');
  expect(bodyRows()[0]?.lastElementChild?.textContent).toContain('✓ accepted');
  const railLabels = ['Travel for 14.0 m/s (m)', 'Rail for 14.0 m/s (m)'];
  expect([...host.querySelectorAll('.motor-table th')].map(header => header.textContent).slice(4, 6)).toEqual(railLabels);
  act(() => { buttons().find(b => b.textContent === '⬇ CSV')!.click(); });
  const csvHeader = (await vi.mocked(downloadBlob).mock.calls[0]![0].text()).split('\n')[0]!.split(',');
  act(() => { buttons().find(b => b.textContent === '⬇ XLSX')!.click(); });
  const files = unzipSync(new Uint8Array(await vi.mocked(downloadBlob).mock.calls[1]![0].arrayBuffer()));
  const sheet = strFromU8(files['xl/worksheets/sheet1.xml']!);
  for (const label of [...railLabels, 'Lift-off speed OK', 'Thrust:weight OK']) {
    expect(csvHeader).toContain(label);
    expect(sheet).toContain(`>${label}</t>`);
  }
  expect(csvHeader.join(',')).not.toContain('(recorded flight check)');
  expect(sheet).not.toContain('(recorded flight check)');
});

it('uses the explicit 15 m/s Batch minimum in the ft/s disclosure, rail cells and both exports', async () => {
  const safetyLimits = { minRodExitVelocity: uiToSi('velocity', 'ft/s', 60) };
  const rodExitVelocity = uiToSi('velocity', 'ft/s', 49.1);
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { velocity: 'ft/s', length: 'ft' }, safetyLimits }));
  localStorage.setItem('online-openrocket.batch-criteria.v1', JSON.stringify({ minRodExit: 15 }));
  const short = row('explicit', 'Short rail', 300);
  Object.assign(short.run!, { safetyLimits, rodExitVelocity, safeLiftoffSpeed: false,
    railProfile: { segments: [[0, rodExitVelocity, 0, 3]], railM: 3, offsetM: 0, allowance: false, thrustEnded: false } });
  sweep.mockResolvedValue({ rows: [short], stopped: false });
  mount();
  await start();
  expect(host.textContent).toContain('Batch uses a minimum rod-exit speed of 49.213 ft/s (15 m/s) for acceptance.');
  const labels = ['Travel for 49.213 ft/s (ft)', 'Rail for 49.213 ft/s (ft)'];
  expect([...host.querySelectorAll('.motor-table th')].map(header => header.textContent).slice(4, 6)).toEqual(labels);
  for (const index of [4, 5]) expect(bodyRows()[0]?.children[index]?.textContent).toContain('49.213 ft/s not reached');
  expect(bodyRows()[0]?.lastElementChild?.textContent).toContain('✗ rod-exit velocity');
  act(() => { buttons().find(b => b.textContent === '⬇ CSV')!.click(); });
  const csvHeader = (await vi.mocked(downloadBlob).mock.calls[0]![0].text()).split('\n')[0]!.split(',');
  act(() => { buttons().find(b => b.textContent === '⬇ XLSX')!.click(); });
  const files = unzipSync(new Uint8Array(await vi.mocked(downloadBlob).mock.calls[1]![0].arrayBuffer()));
  for (const label of labels) {
    expect(csvHeader).toContain(label);
    expect(strFromU8(files['xl/worksheets/sheet1.xml']!)).toContain(`>${label}</t>`);
  }
});

it.each(defaultOracleUnits.flatMap(display => [undefined, 14].map(criterion => ({ display, criterion }))))(
  'pins default Batch boundary output with $display.velocity and criterion $criterion', async ({ display, criterion }) => {
    // Keep asynchronous design fingerprint completion out of the safety-output fixture.
    vi.spyOn(designFingerprint, 'flightDesignFingerprint').mockResolvedValue(undefined);
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: display }));
    if (criterion !== undefined) localStorage.setItem('online-openrocket.batch-criteria.v1', JSON.stringify({ minRodExit: criterion }));
    const rows = defaultBoundaryRuns(display).map(({ run }) => ({ ...row(run.id, run.id, run.maxAltitude), run }));
    sweep.mockResolvedValue({ rows, stopped: false });
    mount();
    await start();
    expect(bodyRows()).toHaveLength(81);
    const headers = [...host.querySelectorAll('.motor-table th')].map(header => header.textContent);
    const cells = bodyRows().map(row => [...row.cells].map(cell => cell.textContent));
    expect(cells.some(row => /not reached within/i.test(row[5] ?? ''))).toBe(true);
    act(() => { buttons().find(b => b.textContent === '⬇ CSV')!.click(); });
    const csv = await vi.mocked(downloadBlob).mock.calls[0]![0].text();
    act(() => { buttons().find(b => b.textContent === '⬇ XLSX')!.click(); });
    const files = unzipSync(new Uint8Array(await vi.mocked(downloadBlob).mock.calls[1]![0].arrayBuffer()));
    const xlsxSheet = strFromU8(files['xl/worksheets/sheet1.xml']!);
    expect(csv).toContain("the app's default opening-speed limits"); // Dec21:BX-27
    expect(xlsxSheet).toContain('Thrust:weight at rod exit is just below 5:1.'); // Dec21:BX-18
    const outputs = { headers: JSON.stringify(headers), cells: JSON.stringify(cells), csv, xlsxSheet };
    const digests = Object.fromEntries(Object.entries(outputs).map(([key, output]) =>
      [key, createHash('sha256').update(output).digest('hex')]));
    const scenario = `${display.velocity} ${criterion ?? 'default'}`;
    expect(digests).toEqual(BASE_BATCH_BOUNDARY_DIGESTS[scenario]);
  });

// Dec21:S3a-6 shows recorded guidance failures in the verdict cells unless Batch already names that check.
// BX26-15 adds the recorded recovery Cautions to the verdict cells.
// Headers and export digests still use the base values.
const BASE_BATCH_BOUNDARY_DIGESTS: Record<string, Record<string, string>> = {
  'm/s default': {
    headers: '65d84861b97e3117d790fc46411f5500123a936c630186364d46533b62ed62f9',
    cells: '0fb2d1115acb45b28c14bcae40a6724934e02de3631f6de63e67e936b45a2841',
    csv: 'fc7d6cb6dbe34b5c505b6f59b7cc4020bbc91343ea52a6706c4b277a9de92690',
    xlsxSheet: '86c1847bc50b2fe19c7e6a2cc5e32e8f66002551a1e021a50877d38997bcdc2c',
  },
  'm/s 14': {
    headers: '252c780e00b547ca7c19625fc08dbeb1ad6be832547fe25b35ffda4e46055e98',
    cells: '3ada8598e5697ab3dd599413761a85413a50e29a2f5861f955526fae6edb088e',
    csv: '2dffd693ee4afb898cd5d0b7613779fbf5c66337002a924208d60122405162da',
    xlsxSheet: 'fed77a54a089e6d7eebdeb34811021a30330c3c26b7c8771d1828512ceb3fbf6',
  },
  'ft/s default': {
    headers: '161f25058295a16a663abb7cc2d0ee2ea46f24a74a7723f9de2ab75bb3184072',
    cells: 'ac9ae8eda83f140c3f13caf385c261f66e75038729a6e3af24e1a93189604dcb',
    csv: 'e7bab29963116a1e8301308f24d65aa5edddc6ca71a8566ee69ae5851baa017d',
    xlsxSheet: '62bd45c2e596bfd9f013428e1a4f44492f61f3232e75904a2fd32bf2b4fe0407',
  },
  'ft/s 14': {
    // Dec21:S3a-3 quotes 45.932 ft/s in the headings and unreached cells.
    headers: 'ba9001c5103f92090a023a386ee2d71591df195c894c40167a9096448809d23f',
    cells: '710982c417317bd85ead87133fb9870b158c1ed943012bb1174316f42e1873d6',
    csv: '0058013776d75068347ed67911fd4018a1d942746ac863b2d26ed446212a9714',
    xlsxSheet: '19efe987f38fb20491a9b68335f94ff1fb14a3e77538de3928fe39a9844c4a86',
  },
};

it('J23 and S3c-8 include the final row’s thrust mark in the dialog Tab order', async () => {
  const warned = row('warned', 'Unbalanced', 310), balanced = row('balanced', 'Balanced', 300);
  warned.run!.simWarnings = asymmetricThrustWarnings(balanceTree(2), [['m0', balanceMotor()]]);
  sweep.mockResolvedValue({ rows: [warned, balanced], stopped: false });
  mount();
  await start();
  const warnedRow = bodyRows().find(tr => tr.querySelector('td')?.textContent?.startsWith('Unbalanced'))!;
  const balancedRow = bodyRows().find(tr => tr.querySelector('td')?.textContent?.startsWith('Balanced'))!;
  expect(warnedRow.querySelector('td:last-child')?.textContent).toContain('⚠ danger');
  expect(warnedRow.querySelector('td:last-child')?.textContent).not.toContain('accepted');
  expect(balancedRow.querySelector('td:last-child')?.textContent).toContain('accepted');
  expect(host.textContent).toContain('1 met your criteria');
  expect(loadRuns().map(r => r.id)).toEqual(['balanced']);
  const mark = warnedRow.querySelector('details.message-danger')!;
  expect(mark).not.toBeNull();
  expect(balancedRow.querySelector('details.message-danger')).toBeNull();
  const summary = mark.querySelector('summary')!;
  expect(bodyRows().at(-1)).toBe(warnedRow);
  // happy-dom does not perform native Tab navigation. Check when the trap
  // lets the browser handle Tab and when it wraps back to the first control.
  const open = balancedRow.querySelector('button')!;
  open.focus();
  const next = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
  act(() => { open.dispatchEvent(next); });
  expect(next.defaultPrevented).toBe(false);
  summary.focus();
  const wrap = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
  act(() => { summary.dispatchEvent(wrap); });
  expect(wrap.defaultPrevented).toBe(true);
  expect(document.activeElement?.textContent).toBe('✕ Close');
  act(() => mark.querySelector('summary')!.click());
  expect(mark.hasAttribute('open')).toBe(true);
  expect(mark.querySelector('p')?.textContent).toContain('simulation does not show this turn');
});

it.each(['NO_RECOVERY_DEVICE', 'TUMBLE_UNDER_THRUST', 'RECOVERY_LAUNCH_ROD'])(
  'J23 excludes any stored Danger %s with default criteria', async key => {
    const warned = row('warned', 'Warning motor', 300);
    warned.run!.simWarnings = [{ key, message: `[Warning.${key}]` }];
    sweep.mockResolvedValue({ rows: [warned], stopped: false });
    mount();
    await start();
    expect(bodyRows()[0]!.querySelector('td:last-child')?.textContent).toContain('⚠ danger');
    expect(host.textContent).toContain('0 met your criteria');
    expect(loadRuns()).toEqual([]);
  });

it.each(['MOTOR_TOO_LONG', 'MOTOR_TOO_WIDE'])('J23 marks a %s Batch row at Caution beside the verdict without failing it', async key => {
  const warned = row('warned', 'Long motor', 300);
  warned.run!.simWarnings = [{ key, message: 'MMT: Long motor: does not fit the mount.' }];
  sweep.mockResolvedValue({ rows: [warned], stopped: false });
  mount();
  await start();
  const verdict = bodyRows()[0]!.querySelector('td:last-child')!;
  expect(verdict.textContent).toContain('motor fit');
  expect(verdict.querySelector('details.message-caution')).not.toBeNull();
  expect(verdict.textContent).not.toContain('⚠ danger');
});

it('W1F r3 renders Batch motor-fit cautions in their newly selected units', async () => {
  const warned = row('warned', 'Long wide motor', 300);
  const tree = balanceTree(1), motor = balanceMotor();
  motor.spec.length = 0.1016;
  motor.spec.diameter = 0.0508;
  tree.components[0]!.children![0]!.children![0]!['maxMotorLength'] = 0.0254;
  warned.run!.simWarnings = motorFitWarnings(tree, [['m0', motor]]);
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { motorDimensions: 'in' } }));
  sweep.mockResolvedValue({ rows: [warned], stopped: false });
  mount();
  await start();
  const fit = bodyRows()[0]!.querySelector('td:last-child details.message-caution p')?.textContent;
  expect(fit).toMatch(/Motor length [\d.]+ in \([\d.]+ mm\) exceeds Max motor length/);
  expect(fit).toMatch(/motor diameter [\d.]+ in \([\d.]+ mm\) exceeds the mount bore/);
});

it.each([true, false])('BH-2 shows each missed action on the Batch row (known cause: %s)', async knownCause => {
  const warned = row('warned', 'Plugged motor', 300);
  const cause = 'Plugged motors produced no ejection charge for “Drogue”, “Upper mount”.';
  const consequences = ['“Drogue” did not deploy.', 'The motor in “Upper mount” did not ignite.'];
  Object.assign(warned.run!, { simWarnings: knownCause ? [{ key: 'PLUGGED_CHARGE_MISSING', message: cause }] : [],
    pluggedChargeConsequences: consequences,
    comments: [...consequences, 'Landing was too fast.'].join(' | '), commentLevels: ['warning', 'warning', 'warning'] });
  sweep.mockResolvedValue({ rows: [warned], stopped: false });
  mount();
  await start();
  const verdict = bodyRows()[0]!.querySelector('td:last-child')!;
  expect(verdict.textContent).toContain('⚠ danger');
  if (knownCause) expect(verdict.querySelector('.message-caution')?.textContent).toContain(cause);
  else expect(verdict.querySelector('.message-caution')).toBeNull();
  const dangers = [...verdict.querySelectorAll('.message-danger')].map(note => note.textContent);
  expect(dangers).toEqual(consequences.map(text => expect.stringContaining(text)));
});

it.each([
  { label: 'slow guide exit', patch: { rodExitVelocity: 7.8, safeLiftoffSpeed: false } },
  { label: 'low thrust to weight', patch: { thrustToWeightAtRod: 4.1, safeThrustToWeight: false } },
  { label: 'under-stable margin', patch: { launchStaticMarginCal: -0.74, staticMarginOk: false } },
])('J23 excludes report Danger for $label without a Danger engine key', async ({ label, patch }) => {
  const warned = row('warned', 'Warning motor', 300);
  Object.assign(warned.run!, patch, { simWarnings: [{ key: 'LargeAOA', message: 'Large angle of attack' }],
    comments: label, commentLevels: ['warning'] });
  sweep.mockResolvedValue({ rows: [warned], stopped: false });
  mount();
  await start();
  expect(bodyRows()[0]!.querySelector('td:last-child')?.textContent).toContain('⚠ danger');
  expect(host.textContent).toContain('0 met your criteria');
  expect(loadRuns()).toEqual([]);
});

it('shows a short-rocket caution and keeps a row that meets the batch criteria', async () => {
  const short = row('short', 'Short fixture motor', 300);
  Object.assign(short.run!, { launchStaticMarginCal: 0.85, stabilityFloorCal: 0.67, staticMarginOk: true,
    comments: 'Static margin 0.85 cal meets the short-rocket floor.', commentLevels: ['caution'] });
  sweep.mockResolvedValue({ rows: [short], stopped: false });
  mount();
  await start();
  const verdict = bodyRows()[0]!.querySelector('td:last-child')!;
  expect(verdict.className).toBe('stability-warn');
  expect(verdict.textContent).toContain('△ short-rocket caution');
  expect(host.textContent).toContain('1 met your criteria');
});

it('Dec21:S7b-5 shows a stored nozzle fallback caution on the Batch row', async () => {
  const affected = row('nozzle', 'Nozzle fixture', 300);
  const caution = 'Nozzle data could not be loaded, so the flight used no automatic exit.';
  Object.assign(affected.run!, { comments: '', commentLevels: [], commentTypes: [] });
  appendRunComment('nozzle-data-unavailable', affected.run!, caution, 'caution');
  sweep.mockResolvedValue({ rows: [affected], stopped: false });
  mount();
  await start();
  expect(bodyRows()[0]!.querySelector('.message-caution')?.textContent ?? '').toContain(caution);
});

describe('the candidates', () => {
  it.each(['synchronous', 'ignition', 'weighed'] as const)('Round 4 six-ring tooltip and visible counts agree for %s groups', async reason => {
    localStorage.setItem('online-openrocket.batch-criteria.v1', JSON.stringify({ manufacturers: ['Klima'] }));
    const tree: RocketTree = { components: [{ type: 'stage', id: 's', children: [{ type: 'bodytube', id: 'b', children:
      Array.from({ length: 6 }, (_, i) => ({ type: 'innertube', id: i ? `m${i}` : 'mount', name: `MMT ${i + 1}`,
        motorMount: true, outerRadius: 0.0125, thickness: 0.0005, radialPosition: 0.025, radialDirection: i * Math.PI / 3 })) }] }] };
    const mounts = ['mount', 'm1', 'm2', 'm3', 'm4', 'm5'].map(id => ({ ...MOUNTS[0]!, id }));
    sweep.mockResolvedValue({ rows: [], stopped: false });
    mount({ tree, mounts });
    await start();
    const candidate = sweep.mock.calls[0]![0].candidates[0]!;
    const weighed = { mountId: 'mount', identity: candidateIdentity(candidate), pinned: false,
      name: candidate.designation, perMotorShiftKg: 0.1, deltaKg: 0.1 };
    mount({ tree, mounts, ...(reason === 'weighed' ? { weighed }
      : reason === 'ignition' ? { assignedIgnitions: { mount: { event: 'launch' as const, delay: 1 } } } : {}) });
    const n = candidateCount();
    for (const [name, extra] of [['mixed 3+3', n ** 2 - n], ['mixed 4+2 / 2+2+2', n ** 3 - n]] as const) {
      const label = [...host.querySelectorAll('label')].find(l => l.textContent?.trim() === name)!;
      expect(label.title).toContain(`${extra} mixed flights`);
      expect(label.title).toContain('every arrangement');
      act(() => label.querySelector('input')!.click());
      expect(host.textContent).toContain(`+${extra} ${name} combinations`);
    }
    expect(primary().textContent).toContain(`Simulate ${new Intl.NumberFormat('en-US').format(n ** 3 + n ** 2 - n)} flights`);
  });

  it('Round 2 marks a separate-ring mixed row carrying weighed hardware', async () => {
    sweep.mockResolvedValue({ rows: [{ ...row('mix', '2× E20 + 2× E22', 300), combo: true, weighed: true }], stopped: false });
    mount();
    await start();
    expect(bodyRows()[0]!.querySelector('td')!.textContent).toContain('· weighed');
  });
  it('N032 batch criteria and apogee cells use Altitude with mixed horizontal units', async () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { altitude: 'ft', distance: 'km' } }));
    sweep.mockResolvedValue({ rows: [row('split', 'Split', 304.8)], stopped: false });
    mount();
    type(host.querySelector<HTMLInputElement>('#batch-min')!, '500');
    expect(JSON.parse(localStorage.getItem('online-openrocket.batch-criteria.v1')!).minApogee).toBeCloseTo(152.4, 10);
    await start();
    const index = [...host.querySelectorAll('thead th')].findIndex(th => th.textContent?.startsWith('Apogee'));
    expect(bodyRows()[0]!.querySelectorAll('td')[index]?.textContent).toBe('1000');
  });
  it.each([undefined, '5', null, {}, Infinity])('storage hardening: draws unavailable optimum delay (%j)', async (optimumDelayS) => {
    const bad = row('bad', 'Bad', 100);
    bad.run = { ...bad.run, optimumDelayS } as SimRun;
    sweep.mockResolvedValue({ rows: [bad, row('good', 'Good', 100)], stopped: false });
    mount();
    await start();
    const headers = [...host.querySelectorAll('thead th')];
    const index = headers.findIndex((th) => th.textContent?.includes('Opt. delay'));
    expect(index).toBeGreaterThanOrEqual(0);
    expect(bodyRows()[0]!.querySelectorAll('td')[index]?.textContent).toBe('—');
    expect(bodyRows()[1]!.querySelectorAll('td')[index]?.textContent).toBe('5.0s');
  });
  /**
   * THE EFFECTIVE CATALOGUE (audit 2026-09-22). The candidates came from the
   * static MOTOR_DB import while every other motor path read the live
   * thrustcurve.org overlay, so after a check the same motor flew a changed
   * row on the design page and the stale one here — two apogees for one motor.
   */
  it('follow a thrustcurve.org overlay, installed while the dialog is open', async () => {
    sweep.mockResolvedValue({ rows: [], stopped: false });
    mount();
    const before = candidateCount();
    const shipped = MOTOR_DB.find(m => m.diameter === 24 && isAvailable(m)
      && delayPolicy(m).kind === 'fixed' && delayPolicy(m).soldDelays.length > 1)!;
    const changed = { ...shipped, totImpulseNs: shipped.totImpulseNs + 1 };
    const added = labelMotor('E99-T', 'Fixture', 'overlay-added');
    act(() => setCatalogueOverlay({
      baseGenerated: MOTOR_DB_DATE, fetchedAt: new Date(0).toISOString(), liveCount: 0,
      added: [added],
      changed: [{ motorId: shipped.motorId, before: shipped, after: changed, fields: ['totImpulseNs'] }],
      removed: [], rejected: [],
    }));
    expect(candidateCount()).toBe(before + 1);
    await start();
    const flown = sweep.mock.calls[0]![0].candidates;
    // Tier 0 rows 180/182 create a candidate per sold delay from the live row.
    expect(flown.filter(m => m.motorId === added.motorId)).toEqual([{ ...added, batchDelay: 5 }]);
    expect(flown.filter(m => m.motorId === shipped.motorId)).toEqual(
      policyDelayOptions(shipped).map(batchDelay => ({ ...changed, batchDelay })),
    );
  });
});

describe('the filter chips', () => {
  /**
   * They are toggles, and said so only by a CSS class — outside Daylight a
   * border and text shade, no fill — with no aria-pressed (audit 2026-09-22).
   * The filters persist, so a chip left on hides motors with nothing to say why.
   */
  it('say whether they are on, to a screen reader and without colour', () => {
    mount();
    for (const group of ['Manufacturers', 'Diameter classes']) {
      const chip = () => host.querySelector<HTMLButtonElement>(`[aria-label="${group}"] button.series-chip`)!;
      expect(chip().getAttribute('aria-pressed'), group).toBe('false');
      expect(chip().textContent, group).not.toContain('✓');
      act(() => { chip().click(); });
      expect(chip().getAttribute('aria-pressed'), group).toBe('true');
      expect(chip().textContent, group).toContain('✓');
      // The tick is visual only: aria-pressed already says it.
      expect(chip().querySelector('[aria-hidden="true"]')?.textContent, group).toBe('✓');
    }
  });
});

describe('a maker chosen where this mount does not offer it', () => {
  /**
   * The criteria persist across sessions and mounts, and the maker chips draw
   * only what THIS mount offers. The batch filtered by the stored list as it
   * stood, so Loki chosen on a 54 mm mount — Loki makes nothing under 38 mm —
   * left a 24 mm batch at "0 candidate motors", Simulate disabled, no chip
   * pressed and nothing on screen to say why; an out-of-production-only maker
   * did the same once "include OOP" was unticked (audit 2026-09-30). The
   * motor browser intersects the stored list with the chips it draws, and the
   * diameter classes here always did; the makers now do too. The stored list
   * is left alone, so the choice comes back on a mount that offers it.
   */
  const store = (criteria: Record<string, unknown>) =>
    localStorage.setItem('online-openrocket.batch-criteria.v1', JSON.stringify(criteria));
  const pressedMakers = () => [...host.querySelectorAll('[aria-label="Manufacturers"] button[aria-pressed="true"]')]
    .map((b) => (b.textContent ?? '').replace(/^✓/, '').trim().split(' ')[0]);
  const allButton = () => [...host.querySelectorAll('[aria-label="Manufacturers"] button')]
    .find((b) => b.textContent === 'all');
  /** The dialog's own candidate count with no maker stored — read from a fresh mount. */
  const unfiltered = () => {
    mount();
    const n = candidateCount();
    act(() => root.unmount());
    root = createRoot(host);
    return n;
  };

  it('a stored maker this mount does not offer filters nothing', async () => {
    const all = unfiltered();
    expect(all).toBeGreaterThan(0);
    store({ manufacturers: ['Loki'] });
    mount();
    expect(candidateCount()).toBe(all);
    expect(pressedMakers()).toEqual([]);
    // Nothing applies, so there is nothing for "all" to clear.
    expect(allButton()).toBeUndefined();
    expect(primary().disabled).toBe(false);
    sweep.mockResolvedValue({ rows: [], stopped: false });
    await start();
    expect(sweep.mock.calls[0]![0].candidates).toHaveLength(all);
    // Kept for a mount that offers it.
    expect(JSON.parse(localStorage.getItem('online-openrocket.batch-criteria.v1')!).manufacturers).toEqual(['Loki']);
  });

  it('nor does a maker whose motors here are all out of production, with "include OOP" unticked', () => {
    const all = unfiltered();
    // Ellis's 24 mm motors are all out of production in the shipped catalogue.
    expect(MOTOR_DB.some((m) => m.manufacturerAbbrev === 'Ellis' && m.diameter === 24)).toBe(true);
    expect(MOTOR_DB.some((m) => m.manufacturerAbbrev === 'Ellis' && m.diameter === 24 && isAvailable(m))).toBe(false);
    store({ manufacturers: ['Ellis'], includeOOP: false });
    mount();
    expect(candidateCount()).toBe(all);
  });

  it('a stored maker the mount DOES offer still applies beside one it does not', () => {
    const klima = expandBatchCandidates(MOTOR_DB.filter((m) => m.manufacturerAbbrev === 'Klima' && m.diameter <= 24 && isAvailable(m))).length;
    expect(klima).toBeGreaterThan(0);
    store({ manufacturers: ['Loki', 'Klima'] });
    mount();
    expect(candidateCount()).toBe(klima);
    expect(pressedMakers()).toEqual(['Klima']);
    expect(allButton()).toBeDefined();
  });
});

describe('the criteria boxes', () => {
  /**
   * A <label> with no `for` names its FIRST labelable descendant, which in the
   * three with a unit is the UnitChip <select> — so min rod-exit, min apogee
   * and max apogee were all announced by their placeholder, "—" (audit
   * 2026-09-22), and a value typed in the wrong one changes which motors pass.
   */
  it('each name themselves, and no two alike', () => {
    mount();
    const names = [...host.querySelectorAll('.motor-filter-row input:not([type="checkbox"])')]
      .map((i) => i.getAttribute('aria-label'));
    for (const n of ['Minimum rod-exit velocity (', 'Minimum apogee (', 'Maximum apogee (']) {
      expect(names.filter((x) => x?.startsWith(n)), n).toHaveLength(1);
    }
  });
});

describe('a sweep that throws', () => {
  /**
   * `start()` had no try/finally (audit 2026-09-22). Anything that threw
   * outside one flight left `running` true for good, and a running dialog
   * cannot be closed: the close button is disabled, the backdrop inert and
   * Escape guarded — a dead dialog over the whole app.
   */
  it('ends the run, says why, and leaves the dialog closable', async () => {
    sweep.mockRejectedValue(new Error('the nozzle table could not be loaded'));
    mount();
    await start();
    expect(stopBtn()).toBeUndefined();
    expect(primary()).toBeDefined();
    expect(closeBtn().disabled).toBe(false);
    expect(host.querySelector('.batch-failed')?.textContent)
      .toBe('The batch stopped before it finished: the nozzle table could not be loaded');
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(closes).toBe(1);
  });

  // Live-region sweep (audit 2026-09-22): the alert and the Note around it were
  // both inserted with the failure; they now exist, empty and untiered, first.
  it('reports into an alert region, inside an outcome Note, that were both there before the run', async () => {
    sweep.mockRejectedValue(new Error('the nozzle table could not be loaded'));
    mount();
    const notes = host.querySelector('.batch-outcome-notes');
    const alert = host.querySelector('.batch-outcome-notes > .batch-failed-alert');
    expect(notes).not.toBeNull();
    expect(notes!.textContent).toBe('');
    expect(notes!.classList.contains('message-tier')).toBe(false);
    expect(alert?.getAttribute('role')).toBe('alert');
    expect(alert!.textContent).toBe('');
    await start();
    expect(host.querySelector('.batch-outcome-notes')).toBe(notes);
    expect(host.querySelector('.batch-outcome-notes > .batch-failed-alert')).toBe(alert);
    expect(alert!.querySelector('.batch-failed')?.textContent)
      .toBe('The batch stopped before it finished: the nozzle table could not be loaded');
    expect(notes!.classList.contains('message-danger')).toBe(true);
  });

  it('keeps the rows it flew before it failed, and says they still download', async () => {
    sweep.mockImplementation(async (_input, hooks: BatchSweepHooks) => {
      hooks.onRows?.([row('a', 'Acme E20', 300)]);
      throw new Error('boom');
    });
    mount();
    await start();
    expect(bodyRows()).toHaveLength(1);
    expect(host.querySelector('.batch-failed')?.textContent).toContain('still download');
  });
});

describe('Stop', () => {
  it('reaches the sweep through its signal, and the ending says it was stopped', async () => {
    sweep.mockImplementation((_input, hooks: BatchSweepHooks) => new Promise((resolve) => {
      hooks.onRows?.([row('a', 'Acme E20', 300)]);
      hooks.signal.addEventListener('abort', () => resolve({ rows: [row('a', 'Acme E20', 300)], stopped: true }));
    }));
    mount();
    primary().focus();
    await start();
    expect(stopBtn()).toBeDefined();
    expect(document.activeElement === stopBtn()).toBe(true);
    await act(async () => { stopBtn()!.click(); });
    expect(host.querySelector('.batch-finished')?.textContent).toMatch(/^Stopped early/);
    expect(document.activeElement).toBe(host.querySelector('[aria-label="Batch simulation results"]'));
  });

  it('S3a-b10 moves from Stop back to Simulate when the sweep finishes without rows', async () => {
    let finish!: () => void;
    sweep.mockImplementation(() => new Promise(resolve => { finish = () => resolve({ rows: [], stopped: false }); }));
    mount();
    await start();
    stopBtn()!.focus();
    await act(async () => { finish(); });
    expect(document.activeElement).toBe(primary());
  });
});

describe('the finished line', () => {
  /**
   * It counted every sweep in MOTORS (audit 2026-09-30): with "mixed 2+2"
   * ticked the button said "Simulate 28 flights" and the end of the run
   * "simulated 28 motors", beside "7 candidate motors" in the meta line.
   */
  it('counts flights, as the button did, when a combination mode is ticked', async () => {
    // Klima's seven 24 mm motors: 7 + C(7,2) = 28 flights.
    localStorage.setItem('online-openrocket.batch-criteria.v1', JSON.stringify({ manufacturers: ['Klima'] }));
    mount({ tree: CLUSTER_TREE, mounts: CLUSTER_MOUNTS });
    const n = candidateCount();
    expect(n).toBeGreaterThan(1);
    const flights = n + mixedComboCount(n, 2);
    const box = [...host.querySelectorAll('label')].find((l) => (l.textContent ?? '').includes('mixed 2+2'))!
      .querySelector('input')!;
    act(() => { box.click(); });
    expect((primary().textContent ?? '').trim()).toMatch(new RegExp(`^Simulate ${flights} flights`));
    sweep.mockResolvedValue({
      rows: Array.from({ length: flights }, (_, i) => row(`k${i}`, `Acme E${i}`, 300)), stopped: false,
    });
    await start();
    const done = host.querySelector('.batch-finished')?.textContent ?? '';
    expect(done).toContain(`simulated ${flights} flights;`);
    expect(done).not.toContain('motors');
  });

  it('still counts motors on a sweep that flies only motors', async () => {
    sweep.mockResolvedValue({ rows: [row('a', 'Acme E20', 300), row('b', 'Acme E22', 310)], stopped: false });
    mount();
    await start();
    expect(host.querySelector('.batch-finished')?.textContent).toContain('simulated 2 motors;');
  });
});

describe('the finished line reaches a screen reader (audit 2026-09-30)', () => {
  /**
   * It was a role="status" paragraph MOUNTED with its text already in it — the
   * pattern this dialog's own progress region says is announced unreliably —
   * and it is the announcement a screen-reader user waits a multi-minute sweep
   * for; the progress region speaks only each tenth. The region is now always
   * mounted, and the line is rendered into it.
   */
  it('lands in a status region that was there, empty, before the sweep started', async () => {
    sweep.mockResolvedValue({ rows: [row('a', 'Acme E20', 300)], stopped: false });
    mount();
    const region = host.querySelector('.batch-status');
    expect(region?.getAttribute('role')).toBe('status');
    expect(region!.textContent).toBe('');
    await start();
    // The same node, not a fresh one inserted with the text in place.
    expect(host.querySelector('.batch-status')).toBe(region);
    expect(region!.textContent).toMatch(/^Finished — simulated 1 motor;/);
    // One live region, not one nested inside another.
    expect(region!.querySelectorAll('[role="status"]')).toHaveLength(0);
  });

  it('empties when the next sweep starts, so that sweep’s ending is new text again', async () => {
    sweep.mockResolvedValue({ rows: [row('a', 'Acme E20', 300)], stopped: false });
    mount();
    await start();
    const region = host.querySelector('.batch-status')!;
    expect(region.textContent).not.toBe('');
    let finish!: () => void;
    sweep.mockImplementation(() => new Promise((resolve) => {
      finish = () => resolve({ rows: [row('a', 'Acme E20', 300)], stopped: false });
    }));
    await start();
    expect(region.textContent).toBe('');
    await act(async () => { finish(); });
    expect(host.querySelector('.batch-status')).toBe(region);
    expect(region.textContent).toMatch(/^Finished/);
  });
});

describe('under StrictMode', () => {
  /**
   * The unmount flag was set in the effect's cleanup and never cleared, and
   * dev StrictMode mounts, unmounts and re-mounts every component once — so
   * under `npm run dev` the dialog believed itself unmounted from the start:
   * every sweep ended with no completion line and saved no runs (audit
   * 2026-09-22). Production was unaffected; anyone testing there was misled.
   */
  it('a finished sweep still announces itself and still saves its accepted runs', async () => {
    sweep.mockResolvedValue({ rows: [row('a', 'Acme E20', 300)], stopped: false });
    mount({ strict: true, warningAckDesignId: 'batch-design' });
    await start();
    expect(host.querySelector('.batch-finished')?.textContent).toMatch(/^Finished/);
    expect(saved).toHaveLength(1);
    expect(saved[0]!.map((r) => r.id)).toEqual(['a']);
    expect(loadRuns()[0]?.warningAckDesignId).toBe('batch-design');
  });
});

describe('the 500-run cap (audit 2026-09-22)', () => {
  it('the finished line says how many old runs saving the sweep removed', async () => {
    addRuns(Array.from({ length: 499 }, (_, i) => run(`old${i}`, 'Acme B4', 100)));
    sweep.mockResolvedValue({
      rows: [row('a', 'Acme E20', 300), row('b', 'Acme E22', 310), row('c', 'Acme E30', 320)], stopped: false,
    });
    mount();
    await start();
    expect(saved[0]).toHaveLength(500);
    // Its own Caution block (review of NOTES-1, finding 4: D7 G12), still in
    // the status region that announces the finished line.
    const retention = host.querySelector('.batch-status .batch-retention')!;
    expect(retention.textContent)
      .toContain('Saved simulations keeps up to 500 runs, so the oldest 2 were removed to make room.');
    expect(retention.textContent).not.toContain('not saved');
    expect(retention.classList.contains('message-caution')).toBe(true);
    expect(retention.textContent).toMatch(/^⚠ Caution: Saved simulations keeps/);
    expect(host.querySelector('.batch-finished')?.textContent).not.toContain('Saved simulations keeps');
  });

  it('a sweep that accepts more than 500 says which runs were removed and which never fit (from review)', async () => {
    // 100 saved, 600 accepted: the cut falls inside the sweep. One lumped count
    // said "the oldest 200"; 100 saved runs went, and 100 accepted never saved.
    addRuns(Array.from({ length: 100 }, (_, i) => run(`old${i}`, 'Acme B4', 100)));
    sweep.mockResolvedValue({
      rows: Array.from({ length: 600 }, (_, i) => row(`m${i}`, `Acme E${i}`, 300)), stopped: false,
    });
    mount();
    await start();
    expect(saved[0]).toHaveLength(500);
    expect(saved[0]!.some((r) => r.id.startsWith('old'))).toBe(false);
    expect(host.querySelector('.batch-retention')?.textContent).toContain(
      'Saved simulations keeps up to 500 runs, so the oldest 100 were removed to make room,'
      + ' and 100 new runs did not fit and were not saved. The CSV and XLSX above still carry every accepted run');
    expect(host.querySelector('.batch-retention')!.classList.contains('message-caution')).toBe(true);
  });

  it('and says nothing when there was room', async () => {
    sweep.mockResolvedValue({ rows: [row('a', 'Acme E20', 300)], stopped: false });
    mount();
    await start();
    expect(host.querySelector('.batch-finished')?.textContent).not.toContain('Saved simulations keeps');
    expect(host.querySelector('.batch-retention')).toBeNull();
  });
});

describe('verdicts', () => {
  /**
   * Graded in RENDER, against the criteria on screen. They were graded once,
   * when each flight landed, while the criteria fields above the table stayed
   * editable — so tightening the window after a sweep left rows marked
   * accepted that the window on screen excluded (audit 2026-09-22).
   */
  it('follow the criteria on screen, not the ones the sweep started with', async () => {
    sweep.mockResolvedValue({ rows: [row('a', 'Acme E20', 300), row('b', 'Acme E30', 500)], stopped: false });
    mount();
    await start();
    expect(verdictOf('Acme E20')).toBe('✓ accepted');
    expect(verdictOf('Acme E30')).toBe('✓ accepted');
    type(field('Maximum apogee'), '400');
    expect(verdictOf('Acme E20')).toBe('✓ accepted');
    expect(verdictOf('Acme E30')).toBe('✗ apogee too high');
    // …and the accepted row now sorts first, as the table's own order says.
    expect(bodyRows()[0]!.textContent).toContain('Acme E20');
    expect(host.querySelector('.batch-finished')?.textContent).toContain('1 met your criteria');
    type(field('Maximum apogee'), '');
    expect(verdictOf('Acme E30')).toBe('✓ accepted');
  });

  it('S3a-8 saves against the criteria at the end and explains availability after regrading', async () => {
    let finish!: () => void;
    sweep.mockImplementation(() => new Promise((resolve) => {
      finish = () => resolve({ rows: [row('a', 'Acme E20', 300), row('b', 'Acme E30', 500)], stopped: false });
    }));
    mount();
    await start();
    // Tightened while the sweep is still flying.
    type(field('Maximum apogee'), '400');
    await act(async () => { finish(); });
    expect(saved).toHaveLength(1);
    expect(saved[0]!.map((r) => r.id)).toEqual(['a']);
    type(field('Maximum apogee'), '');
    expect(verdictOf('Acme E30')).toBe('✓ accepted');
    const unsaved = bodyRows().find(tr => tr.cells[0]?.textContent?.startsWith('Acme E30'))!;
    expect(unsaved.textContent).toContain('Unsaved');
    expect(unsaved.querySelector('button')).toBeNull();
    type(field('Maximum apogee'), '250');
    expect(verdictOf('Acme E20')).toBe('✗ apogee too high');
    expect(buttons().some(b => b.getAttribute('aria-label') === 'Open Acme E20 in Results')).toBe(true);
    expect(host.textContent).toContain('Open is available for rows saved when the sweep ended');
  });
});

describe('the table', () => {
  /**
   * RES-1c: the Batch window's ⬇ CSV / ⬇ XLSX were built with no comparison
   * key, so every Status cell read Unknown while the Saved simulations export
   * of the SAME runs said Changed / Current. App hands its provenance key in.
   */
  it.each([
    { mixed: false, provenance: true }, { mixed: true, provenance: true }, { mixed: true, provenance: false },
  ])('RES-1c exports Status against App’s provenance key in CSV and every XLSX sheet (mixed $mixed, key $provenance)', async ({ mixed, provenance }) => {
    const single = row('a', 'Acme E20', 300);
    single.run!.designKey = 'flown';
    if (mixed) single.run!.motorConfig = 'single';
    const rows = [single];
    if (mixed) {
      const combo = row('b', 'Acme E20 + Acme E22', 310);
      combo.run!.designKey = 'flown';
      combo.run!.motorConfig = 'mixed 2+2';
      rows.push(combo);
    }
    sweep.mockResolvedValue({ rows, stopped: false });
    mount({ provenance: provenance ? { designKey: 'edited' } as DesignMatchKey : undefined });
    await start();
    const want = provenance ? 'Changed' : 'Unknown';
    act(() => { buttons().find((b) => b.textContent === '⬇ CSV')!.click(); });
    const lines = (await vi.mocked(downloadBlob).mock.calls[0]![0].text()).trim().split('\n');
    const statusAt = lines[0]!.split(',').indexOf('Status');
    const configAt = lines[0]!.split(',').indexOf('Motor config');
    expect(statusAt).toBeGreaterThan(-1);
    expect(lines.slice(1).map((l) => l.split(',')[statusAt]!.trim())).toEqual(rows.map(() => want));
    if (mixed) {
      expect(lines[1]!.split(',')[configAt]).toBe('Same motor in every target');
    }
    act(() => { buttons().find((b) => b.textContent === '⬇ XLSX')!.click(); });
    const files = unzipSync(new Uint8Array(await vi.mocked(downloadBlob).mock.calls[1]![0].arrayBuffer()));
    const sheets = Object.keys(files).filter((f) => /^xl\/worksheets\/sheet\d+\.xml$/.test(f)).sort();
    // Batch alone; or All results + Same motor in every target + Mixed 2+2.
    expect(sheets).toHaveLength(mixed ? 3 : 1);
    if (mixed) expect(strFromU8(files['xl/workbook.xml']!)).toContain('name="Same motor in every target"');
    for (const name of sheets) {
      const sheet = new DOMParser().parseFromString(strFromU8(files[name]!), 'text/xml');
      const xlsxRows = [...sheet.querySelectorAll('sheetData row')];
      const ref = xlsxRows[0]!.querySelectorAll('c')[statusAt]!;
      expect(ref.textContent).toBe('Status');
      const col = ref.getAttribute('r')!.replace(/\d+$/, '');
      const cells = xlsxRows.slice(1).map((r, i) => r.querySelector(`c[r="${col}${i + 2}"]`)?.textContent);
      expect(cells.length).toBeGreaterThan(0);
      expect(cells).toEqual(cells.map(() => want));
      if (mixed && name.endsWith('/sheet2.xml')) {
        const configRef = xlsxRows[0]!.querySelectorAll('c')[configAt]!;
        expect(configRef.textContent).toBe('Motor config');
        const configCol = configRef.getAttribute('r')!.replace(/\d+$/, '');
        expect(xlsxRows[1]!.querySelector(`c[r="${configCol}2"]`)?.textContent).toBe('Same motor in every target');
      }
    }
  });

  it('shows travel and rail beside rod exit and exports both at the current threshold in CSV and XLSX', async () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { length: 'ft', velocity: 'm/s' } }));
    const reached = row('a', 'Acme E20', 300);
    reached.run!.railProfile = { segments: [[0, 20, 0, 2]], railM: 4, offsetM: 0.5, allowance: true, thrustEnded: false };
    const short = row('b', 'Acme E22', 200);
    short.run!.railProfile = { ...reached.run!.railProfile, segments: [[0, 10, 0, 2]] };
    const ended = row('c', 'Acme E23', 100);
    ended.run!.railProfile = { ...short.run!.railProfile, thrustEnded: true };
    const imported = row('d', 'Acme imported', 50);
    imported.run = importedSummaryRuns({ name: 'Imported', storedSimulations: [{ name: 'Stored', configId: null,
      data: { maxAltitude: 50 } }] })[0]!;
    // Even a stale/foreign profile must not turn a read-only summary into a measurement.
    imported.run.railProfile = reached.run!.railProfile;
    sweep.mockResolvedValue({ rows: [reached, short, ended, imported, failedRow('x', 'Acme bad')], stopped: false });
    mount();
    await start();
    const headers = () => [...host.querySelectorAll('.motor-table th')].map((x) => x.textContent);
    expect(headers().slice(4, 6)).toEqual(['Travel for 15.0 m/s (ft)', 'Rail for 15.0 m/s (ft)']);
    const lengths = (index: number) => [4, 5].map(i => bodyRows()[index]!.children[i]!.textContent);
    expect(lengths(0)).toEqual(['4.9', '6.6']);
    expect(lengths(1)).toEqual(['Not reached within 11.483 ft (3500 mm)', 'Not reached within 13.123 ft (4000 mm)']);
    expect(lengths(2)).toEqual(['Cannot reach: thrust ended', 'Cannot reach: thrust ended']);
    expect(lengths(3)).toEqual(['', '']);
    expect(lengths(4)).toEqual(['', '']);
    // The field is editable after the sweep: no new flight, and all exports follow it.
    type(field('Minimum rod-exit velocity'), '20');
    expect(headers().slice(4, 6)).toEqual(['Travel for 20.0 m/s (ft)', 'Rail for 20.0 m/s (ft)']);
    expect(lengths(0)).toEqual(['6.6', '8.2']);
    expect(sweep).toHaveBeenCalledOnce();
    act(() => { buttons().find((b) => b.textContent === '⬇ CSV')!.click(); });
    const csv = await vi.mocked(downloadBlob).mock.calls[0]![0].text();
    const exportHeaders = csv.split('\n')[0]!.split(',');
    const railAt = exportHeaders.indexOf('Rail for 20.0 m/s (ft)');
    const travelAt = exportHeaders.indexOf('Travel for 20.0 m/s (ft)');
    expect(railAt).toBeGreaterThan(-1);
    expect(travelAt).toBeGreaterThan(-1);
    expect(exportHeaders[railAt + 1]).toMatch(/^Max dynamic pressure/);
    expect(csv.split('\n')[1]!.split(',')[railAt]).toBe('8.202');
    expect(csv.split('\n')[1]!.split(',')[travelAt]!.trim()).toBe('6.562');
    expect(csv).toContain('Not reached within 13.123 ft (4000 mm)');
    expect(csv).toContain('Not reached within 11.483 ft (3500 mm)');
    expect(csv).toContain('Cannot reach: thrust ended');
    // The imported-summary comment contains quoted commas.
    const importedCsv = csv.split('\n')[4]!.trim().split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/);
    expect(importedCsv[railAt]).toBe('');
    expect(importedCsv[travelAt]).toBe('');
    act(() => { buttons().find((b) => b.textContent === '⬇ XLSX')!.click(); });
    const bytes = new Uint8Array(await vi.mocked(downloadBlob).mock.calls[1]![0].arrayBuffer());
    const xml = strFromU8(unzipSync(bytes)['xl/worksheets/sheet1.xml']!);
    expect(xml).toContain('Rail for 20.0 m/s (ft)');
    expect(xml).toContain('Travel for 20.0 m/s (ft)');
    expect(xml).toContain('<v>8.202</v>');
    expect(xml).toContain('<v>6.562</v>');
    expect(xml).toContain('Not reached within 13.123 ft (4000 mm)');
    expect(xml).toContain('Not reached within 11.483 ft (3500 mm)');
    // Inspect by column, including the imported summary's empty XLSX cells.
    const sheet = new DOMParser().parseFromString(xml, 'text/xml');
    const xlsxRows = [...sheet.querySelectorAll('sheetData row')];
    const xlsxCell = (r: number, c: number) => {
      const ref = xlsxRows[0]!.querySelectorAll('c')[c]!.getAttribute('r')!.replace(/\d+$/, String(r + 1));
      return xlsxRows[r]!.querySelector(`c[r="${ref}"]`)?.textContent ?? '';
    };
    expect(xlsxCell(1, travelAt)).toBe('6.562');
    expect(xlsxCell(1, railAt)).toBe('8.202');
    expect(xlsxCell(3, travelAt)).toBe('Cannot reach: thrust ended');
    expect(xlsxCell(3, railAt)).toBe('Cannot reach: thrust ended');
    expect(xlsxCell(4, travelAt)).toBe('');
    expect(xlsxCell(4, railAt)).toBe('');
    type(field('Minimum rod-exit velocity'), '');
    expect(headers().slice(4, 6)).toEqual(['Travel for 15.0 m/s (ft)', 'Rail for 15.0 m/s (ft)']);
  });
  /**
   * CAPPED (audit 2026-09-22): every row was drawn and re-drawn after every
   * flight, and a mixed-cluster sweep reaches tens of thousands of rows — a
   * DOM of ~200k nodes on a 25k-row sweep. The export is not capped.
   */
  it(`draws the best ${BATCH_TABLE_ROWS} flown rows, says how many it leaves out, and exports every one`, async () => {
    const rows = Array.from({ length: BATCH_TABLE_ROWS + 50 }, (_, i) => row(`m${i}`, `Acme E${i}`, 100 + i));
    sweep.mockResolvedValue({ rows, stopped: false });
    mount();
    await start();
    expect(bodyRows()).toHaveLength(BATCH_TABLE_ROWS);
    // The highest apogee first; the 50 lowest are the ones left off.
    expect(bodyRows()[0]!.textContent).toContain(`Acme E${BATCH_TABLE_ROWS + 49}`);
    expect(host.querySelector('.batch-cap')?.textContent)
      .toBe(`Showing the top ${BATCH_TABLE_ROWS} of ${BATCH_TABLE_ROWS + 50} flown rows — the CSV and XLSX carry every one.`);
    // Nothing is lost — both exports carry every flown row — so it stays
    // Information (review of NOTES-1, finding 4: D7 G12 is the retention loss).
    expect(host.querySelector('.batch-outcome-notes')!.classList.contains('message-tier')).toBe(false);
    expect(host.querySelector('.batch-outcome-notes .message-label')).toBeNull();
    act(() => { buttons().find((b) => b.textContent === '⬇ CSV')!.click(); });
    const csv = await vi.mocked(downloadBlob).mock.calls[0]![0].text();
    // A header line, then one line per row — none of them capped away.
    expect(csv.trim().split('\n')).toHaveLength(BATCH_TABLE_ROWS + 51);
  });

  /**
   * The rows that could not be flown sort LAST, so the first cut of the cap —
   * the top 400 of everything — dropped every one of them from any sweep with
   * more than 400 flown rows, and neither export carries them: which motors
   * failed, and why, was nowhere while the summary still counted them (review
   * of the cap, 2026-09-22). They get an allowance of their own.
   */
  it('still lists every row that could not be flown when the flown rows fill the cap', async () => {
    const rows = [
      ...Array.from({ length: BATCH_TABLE_ROWS + 50 }, (_, i) => row(`m${i}`, `Acme E${i}`, 100 + i)),
      failedRow('x1', 'Acme F1'), failedRow('x2', 'Acme F2'), failedRow('x3', 'Acme F3'),
    ];
    sweep.mockResolvedValue({ rows, stopped: false });
    mount();
    await start();
    expect(bodyRows()).toHaveLength(BATCH_TABLE_ROWS + 3);
    expect(bodyRows().slice(-3).map((tr) => tr.querySelector('td:last-child')!.textContent))
      .toEqual(['error: no thrust curve', 'error: no thrust curve', 'error: no thrust curve']);
    expect(host.querySelector('.batch-finished')?.textContent).toContain(`simulated ${BATCH_TABLE_ROWS + 50} motors;`);
    expect(host.querySelector('.batch-finished')?.textContent).toContain('3 could not be flown');
    // The note speaks only of the flown rows, which is what the exports carry.
    expect(host.querySelector('.batch-cap')?.textContent)
      .toBe(`Showing the top ${BATCH_TABLE_ROWS} of ${BATCH_TABLE_ROWS + 50} flown rows — the CSV and XLSX carry every one.`);
  });

  it('caps the rows that could not be flown as well, and says so', async () => {
    const rows = [
      row('a', 'Acme E20', 300),
      ...Array.from({ length: BATCH_TABLE_ROWS + 5 }, (_, i) => failedRow(`x${i}`, `Acme F${i}`)),
    ];
    sweep.mockResolvedValue({ rows, stopped: false });
    mount();
    await start();
    expect(bodyRows()).toHaveLength(BATCH_TABLE_ROWS + 1);
    expect(host.querySelector('.batch-cap')?.textContent)
      .toBe(`Listing the first ${BATCH_TABLE_ROWS} of ${BATCH_TABLE_ROWS + 5} rows that could not be flown, which neither export carries.`);
    // Rows neither export carries: this branch of the cap does lose them.
    expect(host.querySelector('.batch-outcome-notes')!.classList.contains('message-caution')).toBe(true);
  });

  it('names both cuts when both are made, and nothing when neither is', () => {
    expect(batchCapNote({ flown: 26796, failed: 3600 })).toBe(
      'Showing the top 400 of 26,796 flown rows — the CSV and XLSX carry every one. '
      + 'Listing the first 400 of 3,600 rows that could not be flown, which neither export carries.');
    expect(batchCapNote({ flown: BATCH_TABLE_ROWS, failed: BATCH_TABLE_ROWS })).toBeNull();
  });

  it('says nothing about a cap it has not reached', async () => {
    sweep.mockResolvedValue({ rows: [row('a', 'Acme E20', 300)], stopped: false });
    mount();
    await start();
    expect(host.querySelector('.batch-cap')).toBeNull();
  });

  /**
   * KEYED ON EACH ROW'S IDENTITY. Combination rows were keyed on their label,
   * and labels repeat — the audit rendered 6 rows as 8 DOM rows in a re-sorted
   * list — and single-motor rows on their sorted position, so every insertion
   * remounted the rows below it.
   */
  it('keeps one DOM row per row through a re-sort, even where two rows share a label', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    sweep.mockImplementation(async (_input, hooks: BatchSweepHooks) => {
      const out = [row('k1', '3× Acme E20 + 3× Acme E22', 300), row('k2', 'Acme E20', 200)];
      hooks.onRows?.([...out]);
      // Two more that share those labels, and sort ABOVE them.
      out.push(row('k3', '3× Acme E20 + 3× Acme E22', 600), row('k4', 'Acme E20', 500));
      hooks.onRows?.([...out]);
      out.push(row('k5', '3× Acme E20 + 3× Acme E22', 150), row('k6', 'Acme E20', 700));
      hooks.onRows?.([...out]);
      return { rows: out, stopped: false };
    });
    mount();
    await start();
    expect(bodyRows()).toHaveLength(6);
    expect(bodyRows().map((tr) => tr.querySelector('td:nth-child(3)')!.textContent))
      .toEqual(['700', '600', '500', '300', '200', '150']);
    expect(errors.mock.calls.some((c) => String(c[0]).includes('same key'))).toBe(false);
  });
});


it('hands the full profile to the batch sweep', async () => {
  sweep.mockResolvedValue({ rows: [], stopped: false });
  const windLevels = [{ altitude: 10, speed: 3, direction: 0, standardDeviation: 0 }, { altitude: 80, speed: 12, direction: 0.2, standardDeviation: 0 }];
  mount({ launch: { ...DEFAULT_CONDITIONS, windLevels } });
  await start();
  expect(sweep).toHaveBeenCalledOnce();
  expect(sweep.mock.calls[0]![0].launch.windLevels).toEqual(windLevels);
});

it('hands retained hardware to the sweep without enabling weighed candidates', async () => {
  sweep.mockResolvedValue({ rows: [], stopped: false });
  mount({ retainedHardware: { mountId: 'other', deltaKg: 0.01 } });
  await start();
  expect(sweep).toHaveBeenCalledOnce();
  expect(sweep.mock.calls[0]![0].retainedHardware).toEqual({ mountId: 'other', deltaKg: 0.01 });
  expect(sweep.mock.calls[0]![0].weighed).toBeUndefined();
});

it.each([
  [{ mass: 'g' }, '50 g (1.76 oz)'],
  [{ mass: 'oz' }, '1.76 oz (50 g)'],
] as const)('pairs the weighed hardware notice (%j)', (units, mass) => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units }));
  mount({ weighed: { mountId: 'other', identity: 'Home/Test', pinned: false, name: 'Test', perMotorShiftKg: 0.05, deltaKg: 0.05 } });
  expect(host.querySelector('.batch-weighed')?.textContent).toContain(`keeps its ${mass} of hardware in every flight`);
});

it.each(['auto', 'eb'] as const)('S3a-9: finished %s badges follow the flown model and mount', async (model) => {
  const flown = row('motor', 'C6', 100);
  Object.assign(flown.run!, { aeroModel: model === 'eb' ? 'classic' : 'auto', rogersKbf: false,
    nozzleStages: [{ stageId: 'st0', stageName: 'Sustainer', exitDiameterM: 0.01 }] });
  sweep.mockResolvedValue({ rows: [flown], stopped: false });
  mount({ mounts: [...MOUNTS, { ...MOUNTS[0]!, id: 'other', label: 'Other mount' }],
    weighed: { mountId: 'mount', identity: 'Acme/C6', pinned: false, name: 'C6', perMotorShiftKg: 0.01, deltaKg: 0.01 } });
  const select = (value: string) => [...host.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === value))!;
  const pick = (el: HTMLSelectElement, value: string) => act(() => { el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); });
  pick(select('eb'), model);
  await act(async () => primary().click());
  expect(bodyRows()[0]!.textContent).toContain('· weighed');
  pick(select('other'), 'other');
  pick(select('eb'), model === 'eb' ? 'auto' : 'eb');
  expect.soft(bodyRows()[0]!.textContent).toContain('· weighed');
  expect.soft(bodyRows()[0]!.textContent?.includes('· nozzle')).toBe(model === 'auto');
  expect.soft(host.querySelector('.batch-nozzle') !== null).toBe(model === 'auto');
  expect(sweep).toHaveBeenCalledOnce();
});
