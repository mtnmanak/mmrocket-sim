// @vitest-environment happy-dom
import { flushTestAutosave } from './appTestAutosave.js';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi, type MockInstance } from 'vitest';
import { act, StrictMode } from 'react';
import { strFromU8, unzipSync } from 'fflate';
import { existsSync, readFileSync } from 'node:fs';
import { referenceDir } from '../../../scripts/reference-docs.mjs';
import { dirname, join } from 'node:path';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { createRoot, type Root } from 'react-dom/client';
import { App } from './App.js';
import { PrefsProvider } from './prefs/PrefsContext.js';
import { fmtSi, INITIAL_UNITS, IMPERIAL_UNITS } from './prefs/units.js';
import { diffCatalogue, OVERLAY_KEY } from './services/catalogueOverlay.js';
import { padMassSetKey } from './services/configSync.js';
import { applyDesignNameFallback } from './services/designFile.js';
import { KERNEL_HANDLES } from './services/buildDesign.js';
import { deriveLaunchInputs, type AeroState, type DesignState } from './services/designDerivation.js';
import { flightDesignFingerprint } from './services/designFingerprint.js';
import { exToMotorSpec, parseEng } from './services/exMotors.js';
import { catalogueMotorMass, LEGACY_PAD_MASS_KEY } from './services/hardwareMass.js';
import { headlessNoteText, importMark, type ImportedDesign } from './services/importApply.js';
import { DEFAULT_CONDITIONS } from './services/launchConditions.js';
import { MOTOR_DB, MOTOR_DB_DATE, setCatalogueOverlay, type MotorDbEntry } from './services/motorDb.js';
import { delayPolicy } from './services/motorDelayPolicy.js';
import { loadCatalogueMotor, mountMotorFromDb } from './services/motorMatch.js';
import { withAuto } from './services/mountDelayEdits.js';
import { labelMotor } from './services/motorLabels.testSupport.js';
import * as catalogueHooks from './components/useCatalogue.js';
import type { HeldNote } from './services/notices.js';
import type { OrkMotorRef } from './services/orkFile.js';
import { peekSession } from './services/session.js';
import { designStateFromSession } from './services/sessionRestore.js';
import { comparable, idFree, provenanceValues } from './services/simulate.testSupport.js';
import { PHYSICS_REVISION, type FreshSimRun } from './services/simReport.js';
import type { MountMotor } from './model/design.js';
import { flyBuiltDesign, simulateDesign, type SimulateDesignResult } from './services/simulateDesign.js';
import type { FinishComparisonControl } from './services/finishComparison.js';
import type { WindReserveRocket, WindReserveScan } from './services/windAngleReserve.js';
import * as impulseBand from './services/impulseBand.js';
import { withFlownNozzles } from './services/flownNozzles.js';
import { stageMotors } from './services/nozzleFollow.js';
import { publishedExitSync } from './services/nozzleDb.js';
import { exportOrk } from './services/orkFile.js';
import { simulateFile, simulateImported } from './services/simulateFile.js';
import { unzipMember } from './services/zipMember.js';
import { addChild, addStage, defaultTree, findNode, motorMounts, updateNode } from './tree/treeModel.js';
import { resolveFlightState } from './services/flightState.js';
import { APP_VERSION } from './version.js';
import { downloadBlobWithOutcome, saveFile } from './services/saveFile.js';
import { downloadBlob } from './services/fileName.js';
import * as nozzleDb from './services/nozzleDb.js';
import { savedConfigLabel } from './model/design.js';
import * as batchSweep from './services/batchSweep.js';
import * as flightRunner from './services/flightRunner.js';
import { flightDataBundleContents } from './services/flightDataBundle.js';
import type { FlightDataBundleInput } from './services/flightDataBundle.js';
import { bundleHasCurve, bundledOnlyFetchSpec, bundledSimFiles } from './services/thrustcurve.js';
import { runHistoryWriteFailure, runsToTable } from './services/simStore.js';
import { testMotor } from './services/autoDelay.testSupport.js';

/**
 * THE LAUNCH BUTTON AND THE HEADLESS LAUNCH FLY THE SAME BYTES (2026-10-01;
 * response-2026-10-01b § 3.2).
 *
 * Each case mounts the real app on the real kernel, presses Launch, and keeps
 * what the button got back, the run Saved simulations actually persisted,
 * and what App handed the shared path (flyBuiltDesign's input).
 * Then, with App unmounted (the headless build resets the kernel, which would
 * make App's held handle stale), the same design goes through the headless
 * door: `simulateDesign` for a stored session, fed the SEED as App's restore
 * reads it (designStateFromSession — so App's own legacy pad-mass reconcile,
 * which runs after the first build, must be reproduced by simulateDesign's
 * settle, not inherited from App's autosave); `simulateImported` for a file,
 * fed the importer's OWN output, captured before App touched it.
 *
 * WHY CAPTURE AND NOT RE-PARSE. Node ids come from a module-level counter
 * (treeModel's freshId), so a second parse of the same bytes numbers the same
 * parts differently, and ids are in the design key, the motor-set key and the
 * delay vector. Fed the same parse, every field is comparable byte for byte.
 *
 * WHAT IS COMPARED, per case: every field of the run but its id, timestamp and
 * two wall-clock costs, with `toStrictEqual` — floats included (same process,
 * same kernel, same inputs; never a hard-coded kernel float, which differs in
 * the last bits between Node 22 and 24); the complete FlightResult; the
 * delay flown and the model; the full provenance key App stamped; the state
 * flown (tree, assigned motors, conditions, configurations, unmatched
 * references); the build's statics and weighed hardware; Auto's upgrade; the
 * legacy pad-mass settle's notice; and for a file, the saved mark App took
 * over its own plan — the plan-level proof — and the import note App shows.
 *
 * AND THE BYTES DOOR ITSELF. A file case also runs `simulateFile` on the same
 * bytes — its own parse, with the shipped presets and the default unit words —
 * and holds it to the button on every field that carries no node id
 * (simulate.testSupport's idFree: a second parse numbers the parts afresh).
 * So "the button and simulateFile agree" is proven on every committed file and
 * every corpus file, not only through simulateImported (verify-step1 finding 3).
 *
 * AERO WIRING. A case on Supersonic, one with Rogers Kbf off, and Auto's
 * SECOND Launch (after the upgrade) each make App's aero arguments to
 * flyBuiltDesign matter: with only Classic and a first Auto Launch, App could
 * hard-code `effectiveSupersonic: false` or `effectiveKbf: true` and still
 * agree (verify-step1 finding 1).
 *
 * WHAT IT CANNOT SEE. A mistake inside the shared functions (flyBuiltDesign,
 * designDerivation, sessionRestore) moves both sides together: their own tests
 * pin those (flyBuiltDesign.test.ts holds the Launch to a frozen copy of
 * 78d3015's onLaunch). This test pins the WIRING — what App and the headless
 * doors feed them — and that the button goes through flyBuiltDesign at all.
 *
 * The corpus cases (docs/User files, local-only) are skipped when absent.
 */

// What App's Launch got back, exactly, in memory. simulateDesign's own call
// is module-local, so it never reaches this spy: the count is App's alone.
vi.mock('./services/simulateDesign.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/simulateDesign.js')>();
  return { ...real, flyBuiltDesign: vi.fn(real.flyBuiltDesign) };
});
vi.mock('./services/saveFile.js', async importOriginal => ({
  ...await importOriginal<typeof import('./services/saveFile.js')>(),
  downloadBlobWithOutcome: vi.fn(async (_blob: Blob, name: string) => ({ kind: 'downloaded', name })),
  saveFile: vi.fn(async (_data: BlobPart, opts: { suggestedName: string }) =>
    ({ kind: 'downloaded', name: opts.suggestedName })),
}));
vi.mock('./services/fileName.js', async importOriginal => ({
  ...await importOriginal<typeof import('./services/fileName.js')>(),
  downloadBlob: vi.fn(),
}));
// Each importer's OWN output, cloned before App touches it (the name fallback
// mutates it). Three literal calls: vitest hoists only top-level vi.mock.
let parsed: ImportedDesign | null = null;
// The options App's Open handed the .CDX1 import (its `flownSpec` above all).
let cdx1Opts: Parameters<typeof import('./services/rasaeroFile.js').importCdx1Flown>[1] | undefined;
vi.mock('./services/orkFile.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/orkFile.js')>();
  return {
    ...real,
    importOrk: (...a: Parameters<typeof real.importOrk>) => {
      const r = real.importOrk(...a);
      parsed = structuredClone(r);
      return r;
    },
  };
});
vi.mock('./services/rocksimFile.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/rocksimFile.js')>();
  return {
    ...real,
    importRkt: (...a: Parameters<typeof real.importRkt>) => {
      const r = real.importRkt(...a);
      parsed = structuredClone(r);
      return r;
    },
  };
});
vi.mock('./services/rasaeroFile.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/rasaeroFile.js')>();
  return {
    ...real,
    // The file door's .CDX1 entry (designFile.ts): the import with each stated
    // weight backed out by the curve the flight loads.
    importCdx1Flown: async (...a: Parameters<typeof real.importCdx1Flown>) => {
      cdx1Opts = a[1];
      const r = await real.importCdx1Flown(...a);
      parsed = structuredClone(r);
      return r;
    },
  };
});

// The notes App holds when it builds its notice list: the file's import note
// and the legacy pad-mass settle's — read from what App hands the list, not
// from the collapsed bar's first line.
let notes: { fileNote: HeldNote | null; padMassNote: HeldNote | null } = { fileNote: null, padMassNote: null };
vi.mock('./services/notices.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/notices.js')>();
  return {
    ...real,
    designNotices: (...a: Parameters<typeof real.designNotices>) => {
      notes = { fileNote: a[0].fileNote, padMassNote: a[0].padMassNote };
      return real.designNotices(...a);
    },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// happy-dom has no canvas, and a Launch lands on the Results tab's charts.
const ctx2d = new Proxy({}, {
  get: (_t, prop) => (prop === 'measureText' ? () => ({ width: 0 }) : () => undefined),
});
HTMLCanvasElement.prototype.getContext = (() => ctx2d) as unknown as HTMLCanvasElement['getContext'];
class NoPath { moveTo() {} lineTo() {} closePath() {} rect() {} arc() {} addPath() {} }
(globalThis as unknown as { Path2D: unknown }).Path2D ??= NoPath;

const SESSION_KEY = 'online-openrocket.session.v1';
const RUNS_KEY = 'online-openrocket.sim-runs.v1';

/**
 * Local inputs found by walking up from the working directory: under happy-dom
 * Vite hands this module a served `/@fs/` URL, so a URL-relative path can
 * silently resolve to nothing (lemivSweep.test.ts).
 */
function repoRoot(): string {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, 'version.json'))) return dir;
    dir = dirname(dir);
  }
  return process.cwd();
}
const FIXTURES = join(repoRoot(), 'packages', 'app', 'src', 'services', '__fixtures__');
const CORPUS = referenceDir('User files');

let mounted: { root: Root; host: HTMLElement }[] = [];

async function settle(ms = 0): Promise<void> {
  await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
}

async function waitFor(pred: () => boolean, what: string, timeoutMs = 15000): Promise<void> {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await settle(50);
  }
}

async function mountApp(strict = false): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  mounted.push({ root, host });
  const app = <PrefsProvider><App /></PrefsProvider>;
  await act(async () => { root.render(strict ? <StrictMode>{app}</StrictMode> : app); });
  return host;
}

async function unmountAll(): Promise<void> {
  window.dispatchEvent(new Event('pagehide'));
  for (const { root, host } of mounted) {
    await act(async () => { root.unmount(); });
    host.remove();
  }
  mounted = [];
}

const writtenRuns = (): FreshSimRun[] => JSON.parse(localStorage.getItem(RUNS_KEY) ?? '[]');
const runs = (): number => writtenRuns().length;
const shownName = (host: HTMLElement) => host.querySelector('.vitals-item-name .vitals-value')?.textContent;
const starterStored = () => Object.keys(peekSession()?.mountMotors ?? {}).length > 0;

async function launch(host: HTMLElement): Promise<void> {
  await act(async () => {
    [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Launch')!.click();
  });
}

async function pick(host: HTMLElement, file: File): Promise<void> {
  const picker = [...host.querySelectorAll('input')]
    .find((i) => i.getAttribute('aria-label')?.startsWith('Open a design file'))!;
  Object.defineProperty(picker, 'files', { configurable: true, value: [file] });
  await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
}

const CLASSIC: AeroState = { aeroMode: 'classic', effectiveKbf: true, autoSupersonic: false };
const AUTO: AeroState = { aeroMode: 'auto', effectiveKbf: true, autoSupersonic: false };
const SUPERSONIC: AeroState = { aeroMode: 'supersonic', effectiveKbf: true, autoSupersonic: false };
/** Extended Barrowman: the classic model with Rogers Kbf off. */
const KBF_OFF: AeroState = { aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false };

it.each(['automatic', 'burnout', 'ejectioncharge'] as const)('r2 zero-delay card advice follows launch-stage ignition %s', async event => {
  prefs(CLASSIC);
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  let mm: MountMotor | undefined;
  for (const motor of MOTOR_DB) if (motor.diameter <= 18 && motor.length <= 70 && (await bundledSimFiles(motor.motorId)).length) {
    mm = await loadCatalogueMotor(motor.manufacturerAbbrev, motor.designation, 0) ?? undefined;
    if (mm) break;
  }
  expect(mm).toBeDefined();
  if (!mm) throw new Error('No bundled small motor for zero-delay card test');
  mm.meta.autoDelay = false;
  mm.ignition = { event, delay: 0 };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree: { ...tree, ignitionDefaults: { [mount]: mm.ignition } },
    mountMotors: { [mount]: mm }, launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null },
    configLayers: 1, activeConfigId: null, savedConfigs: [], savedAt: 1, appVersion: APP_VERSION }));
  const host = await mountApp();
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Motors & Configuration')!.click());
  expect(host.querySelector('.zero-delay-recovery')?.textContent?.includes('zero-second delay')).toBe(event === 'automatic');
}, 30_000);

it.each(['Fly', 'Batch'])('RES-1b %s counts override entries rather than empty categories', async surface => {
  prefs(CLASSIC);
  const tree = defaultTree();
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree,
    mountMotors: {}, launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null },
    savedAt: 1, appVersion: APP_VERSION, configLayers: 1, activeConfigId: null, savedConfigs: [],
    detachedOverrides: { deployments: {}, ignitions: {}, separations: {} } }));
  const host = await mountApp();
  await waitFor(() => shownName(host) === tree.name, 'restored design');
  if (surface === 'Fly') {
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Fly')!.click());
    const chooser = host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!;
    expect(chooser.selectedOptions[0]!.textContent).toBe('None (no motors)');
    expect(host.textContent).not.toContain('Working settings (not saved)');
  } else {
    const sweep = vi.spyOn(batchSweep, 'runBatchSweep').mockResolvedValue({ rows: [], stopped: false });
    try {
      await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Motors & Configuration')!.click());
      await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Batch simulate motors'))!.click());
      await waitFor(() => !!host.querySelector('[aria-label="Batch simulate motors"] .launch-btn'), 'Batch dialog');
      const button = host.querySelector<HTMLButtonElement>('[aria-label="Batch simulate motors"] .launch-btn')!;
      await waitFor(() => !button.disabled, 'Batch candidates');
      await act(async () => button.click());
      expect(sweep).toHaveBeenCalledOnce();
      expect(sweep.mock.calls[0]![0].configuration).toEqual({ flightOverrides: [] });
    } finally {
      sweep.mockRestore();
    }
  }
}, 30000);

it('RES-1c Batch window exports Status against the same provenance key as Saved simulations', async () => {
  prefs(CLASSIC);
  const tree = defaultTree();
  const motor = await loadCatalogueMotor('Estes', 'C6', 5, { fetchSpec: bundledOnlyFetchSpec });
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree,
    mountMotors: { [motorMounts(tree)[0]!.id!]: motor }, launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null },
    savedAt: 1, appVersion: APP_VERSION, configLayers: 1, activeConfigId: null, savedConfigs: [] }));
  const host = await mountApp();
  await waitFor(() => shownName(host) === tree.name, 'restored design');
  // A position-based key establishes that this flight used a different design.
  const run = { id: 'stale', when: 0, rocket: tree.name, motor: 'Acme E20', manufacturer: 'Acme', motorDiameterMm: 18,
    delayS: 5, maxAltitude: 300, maxVelocity: 60, maxMach: 0.2, maxAcceleration: 120, timeToApogee: 8,
    timeToBurnout: 1.2, timeToRodDeparture: 0.3, rodExitVelocity: 15, thrustToWeightAtRod: 8, launchMass: 0.5,
    rodExitAoa: null, launchCG: null, launchCP: null, launchStaticMarginCal: null, altitudeAtDeployment: null,
    velocityAtDeployment: null, optimumDelayS: 5, designKey: 'a design this rocket is not',
    positionKeys: { designKey: 'different design by position', motorSetKey: 'motors', motorDataKey: 'curves' } } as unknown as FreshSimRun;
  const sweep = vi.spyOn(batchSweep, 'runBatchSweep').mockResolvedValue({ stopped: false, rows: [{ key: 'stale',
    label: 'Acme E20', combo: false, run, entry: { motorId: 'stale', manufacturerAbbrev: 'Acme', designation: 'E20' } as never }] });
  const blobs: Blob[] = [];
  const objectUrl = vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { blobs.push(blob as Blob); return 'blob:res1c'; });
  try {
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Motors & Configuration')!.click());
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Batch simulate motors'))!.click());
    await waitFor(() => !!host.querySelector('[aria-label="Batch simulate motors"] .launch-btn'), 'Batch dialog');
    const button = host.querySelector<HTMLButtonElement>('[aria-label="Batch simulate motors"] .launch-btn')!;
    await waitFor(() => !button.disabled, 'Batch candidates');
    await act(async () => button.click());
    expect(sweep).toHaveBeenCalledOnce();
    const csvButton = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Batch simulate motors"] button')]
      .find(b => b.textContent === '⬇ CSV')!;
    await act(async () => csvButton.click());
    await waitFor(() => blobs.length > 0, 'CSV download');
    const lines = (await blobs[0]!.text()).trim().split('\n');
    const statusAt = lines[0]!.split(',').indexOf('Status');
    expect(statusAt).toBeGreaterThan(-1);
    expect(lines[1]!.split(',')[statusAt]!.trim()).toBe('Changed');
  } finally {
    objectUrl.mockRestore();
    sweep.mockRestore();
  }
}, 30000);

it.each(['header', 'Fly'] as const)('O2 keeps both Batch fallback filenames after close and returns focus to %s', async destination => {
  prefs(CLASSIC);
  const tree = { ...defaultTree(), name: 'Batch receipts' };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: {}, launch: DEFAULT_CONDITIONS,
    measured: { massKg: null, cgM: null }, savedAt: 1, appVersion: APP_VERSION }));
  const host = await mountApp();
  await waitFor(() => shownName(host) === tree.name, 'restored design');
  const run = { id: 'receipt-run', when: 0, rocket: tree.name, motor: 'Acme E20', manufacturer: 'Acme', motorDiameterMm: 18,
    delayS: 5, maxAltitude: 300, maxVelocity: 60, maxMach: 0.2, maxAcceleration: 120, timeToApogee: 8,
    timeToBurnout: 1.2, timeToRodDeparture: 0.3, rodExitVelocity: 15, thrustToWeightAtRod: 8, launchMass: 0.5,
    rodExitAoa: null, launchCG: null, launchCP: null, launchStaticMarginCal: null, altitudeAtDeployment: null,
    velocityAtDeployment: null, optimumDelayS: 5 } as unknown as FreshSimRun;
  const sweep = vi.spyOn(batchSweep, 'runBatchSweep').mockResolvedValue({ stopped: false, rows: [{ key: run.id,
    label: 'Acme E20', combo: false, run, entry: { motorId: run.id, manufacturerAbbrev: 'Acme', designation: 'E20' } as never }] });
  const pending = new Map<string, (error: Error) => void>();
  const picker = vi.fn(async ({ suggestedName }: { suggestedName: string }) => ({
    name: suggestedName,
    createWritable: async () => ({
      write: () => new Promise<void>((_resolve, reject) => { pending.set(suggestedName, reject); }),
      close: async () => {},
    }),
  }));
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('showSaveFilePicker', picker);
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Motors & Configuration')!.click());
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Batch simulate motors'))!.click());
    const dialogSelector = '[role="dialog"][aria-label="Batch simulate motors"]';
    await waitFor(() => !!host.querySelector(`${dialogSelector} .launch-btn`), 'Batch dialog');
    const dialog = host.querySelector(dialogSelector)!;
    const launch = dialog.querySelector<HTMLButtonElement>('.launch-btn')!;
    await waitFor(() => !launch.disabled, 'Batch candidates');
    await act(async () => launch.click());
    const clickDialog = (label: string) => act(async () => [...dialog.querySelectorAll('button')].find(b => b.textContent === label)!.click());
    await clickDialog('⬇ CSV');
    await clickDialog('⬇ XLSX');
    const [csv, xlsx] = [...pending.keys()] as [string, string];
    expect(csv).toMatch(/^Batch_receipts-batch-\d{4}-\d\d-\d\d_\d{4}\.csv$/);
    expect(xlsx).toMatch(/^Batch_receipts-batch-\d{4}-\d\d-\d\d_\d{4}\.xlsx$/);
    expect(pending.size).toBe(2);
    await clickDialog('✕ Close');
    expect(host.querySelector(dialogSelector)).toBeNull();
    const exportButton = host.querySelector<HTMLButtonElement>('.file-menu-wrap > button')!;
    const fly = host.querySelector<HTMLButtonElement>('.workspace-tabs .tab-fly')!;
    if (destination === 'Fly') {
      await act(async () => fly.click());
      expect(fly.getAttribute('aria-current')).toBe('page');
      // Model the browser refusing focus on the header hidden by phone Fly CSS.
      vi.spyOn(exportButton, 'focus').mockImplementation(() => {});
    }
    const receipt = () => host.querySelector('.export-download-note');
    await act(async () => pending.get(csv)!(new Error('CSV disk full')));
    expect(receipt()?.textContent).toContain(csv);
    await act(async () => pending.get(xlsx)!(new Error('XLSX disk full')));
    expect(download).toHaveBeenCalledTimes(2);
    expect(receipt()?.textContent).toContain(xlsx);
    expect(receipt()?.textContent).toContain(csv);
    const dismiss = receipt()!.querySelector('button')!;
    dismiss.focus();
    await act(async () => dismiss.click());
    expect(receipt()?.classList.contains('sr-only')).toBe(true);
    expect(document.activeElement === (destination === 'Fly' ? fly : exportButton)).toBe(true);
    expect(receipt()?.textContent).not.toContain(csv);
    expect(receipt()?.textContent).not.toContain(xlsx);
  } finally {
    download.mockRestore();
    sweep.mockRestore();
  }
}, 30000);

it('FC-4 Launch flies layered recovery and ignition while autosave keeps defaults', async () => {
  prefs(CLASSIC);
  let tree = defaultTree();
  const chute = tree.components[0]!.children!.flatMap(n => [n, ...(n.children ?? [])]).find(n => n.type === 'parachute')!;
  expect(chute).toBeDefined();
  tree = updateNode(tree, chute.id!, { deployEvent: 'altitude', deployAltitude: 91.44, deployDelay: 0 });
  const mount = motorMounts(tree)[0]!.id!;
  const mm = (await loadCatalogueMotor('Estes', 'C6', 5))!;
  const state: DesignState = { tree: { ...tree, ignitionDefaults: { [mount]: { event: 'automatic', delay: 0 } } },
    mountMotors: { [mount]: mm }, launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null },
    activeConfigId: 'layered', configLayers: 1, detachedOverrides: {}, savedConfigs: [{
      id: 'layered', name: 'Ejection override', isDefault: true, motors: { [mount]: mm },
      deployments: { [chute.id!]: { deployEvent: 'ejection', deployAltitude: 200, deployDelay: 0 } },
      ignitions: { [mount]: { event: 'launch', delay: 0.4 } },
    }] };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ ...state, savedAt: 1, appVersion: APP_VERSION }));
  const host = await mountApp();
  const app = await launchInApp(host);
  expect(findNode(app.args.tree, chute.id!)).toMatchObject({ deployEvent: 'ejection' });
  expect(app.args.derived.assigned[0]![1].ignition).toEqual({ event: 'launch', delay: 0.4 });
  expect(findNode(peekSession()!.tree, chute.id!)).toMatchObject({ deployEvent: 'altitude', deployAltitude: 91.44 });
  await unmountAll();
  const resolved = resolveFlightState(state.tree, state.savedConfigs, state.activeConfigId, {}, state.mountMotors);
  const expected = await simulateDesign({ ...state, ...resolved, tree: { ...resolved.tree, ignitionDefaults: undefined }, savedConfigs: [], activeConfigId: null });
  expect(app.out.flight.result.events).toEqual(expected.result.events);
  expect(app.out.run.designKey).toBe(expected.run.designKey);
}, 30000);

beforeEach(() => {
  parsed = null;
  cdx1Opts = undefined;
  notes = { fileNote: null, padMassNote: null };
  vi.mocked(flyBuiltDesign).mockClear();
  localStorage.clear();
  setCatalogueOverlay(null);
  localStorage.setItem('online-openrocket.workspace.v1', 'design');
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline (test)'); }));
});

it.each([true, false])('r4 one-mount Batch discloses and records ignition with loaded motor %s', async loaded => {
  prefs(CLASSIC);
  const tree = defaultTree(), mount = motorMounts(tree)[0]!.id!;
  const motor = (await loadCatalogueMotor('Estes', 'C6', 5, { fetchSpec: bundledOnlyFetchSpec }))!;
  // No tree default: the loaded motor is the mount's own ignition baseline.
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: loaded ? { [mount]: motor } : {},
    launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null }, savedAt: 1,
    appVersion: APP_VERSION, configLayers: 1, activeConfigId: null, savedConfigs: [],
    detachedOverrides: { ignitions: { [mount]: { event: 'launch', delay: 1 } } } }));
  const host = await mountApp();
  const sweep = vi.spyOn(batchSweep, 'runBatchSweep').mockResolvedValue({ rows: [], stopped: false });
  try {
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Motors & Configuration')!.click());
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Batch simulate motors'))!.click());
    await waitFor(() => !!host.querySelector('[aria-label="Batch simulate motors"] .launch-btn'), 'Batch dialog');
    expect(host.querySelector('#launch-override-batch')?.textContent).toContain('1 s');
    const button = host.querySelector<HTMLButtonElement>('[aria-label="Batch simulate motors"] .launch-btn')!;
    await waitFor(() => !button.disabled, 'Batch candidates');
    await act(async () => button.click());
    expect(sweep.mock.calls[0]![0].configuration?.flightOverrides).toContainEqual(expect.objectContaining({
      family: 'ignition', flies: { event: 'launch', delay: 1 },
    }));
  } finally { sweep.mockRestore(); }
}, 30000);

it('S7a-12 Batch CSV leaves status Unknown for a legacy run with a differing session key', async () => {
  prefs(CLASSIC);
  const tree = defaultTree();
  const motor = await loadCatalogueMotor('Estes', 'C6', 5, { fetchSpec: bundledOnlyFetchSpec });
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree,
    mountMotors: { [motorMounts(tree)[0]!.id!]: motor }, launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null },
    savedAt: 1, appVersion: APP_VERSION, configLayers: 1, activeConfigId: null, savedConfigs: [] }));
  const host = await mountApp();
  await waitFor(() => shownName(host) === tree.name, 'restored design');
  // This older run lacks a stable key for comparison after a reopen.
  const run = { id: 'stale', when: 0, rocket: tree.name, motor: 'Acme E20', manufacturer: 'Acme', motorDiameterMm: 18,
    delayS: 5, maxAltitude: 300, maxVelocity: 60, maxMach: 0.2, maxAcceleration: 120, timeToApogee: 8,
    timeToBurnout: 1.2, timeToRodDeparture: 0.3, rodExitVelocity: 15, thrustToWeightAtRod: 8, launchMass: 0.5,
    rodExitAoa: null, launchCG: null, launchCP: null, launchStaticMarginCal: null, altitudeAtDeployment: null,
    velocityAtDeployment: null, optimumDelayS: 5, designKey: 'a design this rocket is not',
    physicsRevision: PHYSICS_REVISION } as unknown as FreshSimRun;
  const sweep = vi.spyOn(batchSweep, 'runBatchSweep').mockResolvedValue({ stopped: false, rows: [{ key: 'stale',
    label: 'Acme E20', combo: false, run, entry: { motorId: 'stale', manufacturerAbbrev: 'Acme', designation: 'E20' } as never }] });
  const blobs: Blob[] = [];
  const objectUrl = vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { blobs.push(blob as Blob); return 'blob:res1c'; });
  try {
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Motors & Configuration')!.click());
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Batch simulate motors'))!.click());
    await waitFor(() => !!host.querySelector('[aria-label="Batch simulate motors"] .launch-btn'), 'Batch dialog');
    const button = host.querySelector<HTMLButtonElement>('[aria-label="Batch simulate motors"] .launch-btn')!;
    await waitFor(() => !button.disabled, 'Batch candidates');
    await act(async () => button.click());
    expect(sweep).toHaveBeenCalledOnce();
    const csvButton = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Batch simulate motors"] button')]
      .find(b => b.textContent === '⬇ CSV')!;
    await act(async () => csvButton.click());
    await waitFor(() => blobs.length > 0, 'CSV download');
    const lines = (await blobs[0]!.text()).trim().split('\n');
    const statusAt = lines[0]!.split(',').indexOf('Status');
    expect(statusAt).toBeGreaterThan(-1);
    expect(lines[1]!.split(',')[statusAt]!.trim()).toBe('Unknown');
  } finally {
    objectUrl.mockRestore();
    sweep.mockRestore();
  }
}, 30000);
afterEach(async () => {
  await unmountAll();
  flushTestAutosave();
  setCatalogueOverlay(null);
  vi.unstubAllGlobals();
});

/** Stores the preferences App mounts with: the tour off, and the aero model and Kbf when not the defaults. */
function prefs(aero: AeroState): void {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({
    tourOff: true,
    ...(aero.aeroMode !== 'classic' ? { aeroModel: aero.aeroMode } : {}),
    ...(aero.effectiveKbf ? {} : { rogersKbf: false }),
  }));
}

describe('RASAero import note uses the effective choice', () => {
  it.each([
    { stored: CLASSIC, override: 'supersonic', label: 'Supersonic' },
    { stored: CLASSIC, override: 'eb', label: null },
    { stored: KBF_OFF, override: 'hybrid', label: 'Hybrid (experimental)' },
    { stored: SUPERSONIC, override: null, label: 'Supersonic' },
  ])('stored $stored.aeroMode / session $override', async ({ stored, override, label }) => {
    prefs(stored);
    const host = await mountApp();
    const select = host.querySelector<HTMLSelectElement>('[aria-label="Aerodynamics model (this session)"]')!;
    if (override) await act(async () => {
      select.value = override;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const storedBefore = localStorage.getItem('online-openrocket.prefs.v1');
    const selectedBefore = select.value;
    const xml = '<RASAeroDocument><RocketDesign><BodyTube><Length>20</Length><Diameter>3</Diameter></BodyTube>'
      + '<ModifiedBarrowman>False</ModifiedBarrowman></RocketDesign></RASAeroDocument>';
    await pick(host, new File([xml], 'Aero note.CDX1'));
    await waitFor(() => shownName(host) === 'Aero note', 'RASAero open');
    const note = notes.fileNote?.text ?? '';
    if (label) {
      expect(note.match(/Modified Barrowman is off in this file/g)).toHaveLength(1);
      expect(note).toContain(`When this import began, the app’s aerodynamics model was ${label}.`);
    } else expect(note).not.toContain('Modified Barrowman');
    expect(select.value).toBe(selectedBefore);
    expect(localStorage.getItem('online-openrocket.prefs.v1')).toBe(storedBefore);
    await act(async () => {
      select.value = 'auto';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(notes.fileNote?.text).toBe(note);
  }, 30000);

  it.each([
    [INITIAL_UNITS, 'more propellant (200 g [7.05 oz]) than loaded mass (100 g [3.53 oz])'],
    [IMPERIAL_UNITS, 'more propellant (7.05 oz [200 g]) than loaded mass (3.53 oz [100 g])'],
  ] as const)('Open supplies the flight curve loader with current units (%j)', async (units, refusal) => {
    prefs(CLASSIC);
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, units }));
    const host = await mountApp();
    const xml = '<RASAeroDocument><RocketDesign><BodyTube><Length>20</Length><Diameter>3</Diameter></BodyTube>'
      + '</RocketDesign></RASAeroDocument>';
    await pick(host, new File([xml], 'Flown spec.CDX1'));
    await waitFor(() => shownName(host) === 'Flown spec', 'RASAero open');
    const load = cdx1Opts?.flownSpec;
    expect(load).toBeTypeOf('function');
    const row = { ...MOTOR_DB[0]!, motorId: 'app-flown-unit-test', designation: 'UNIT', diameter: 18, length: 70,
      totalWeightG: 100, propWeightG: 50 };
    const key = 'tc:samples:v8:app-flown-unit-test';
    localStorage.setItem(key, JSON.stringify({ samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 10 }, { time: 2, thrust: 0 }], masses: null, curveEvidence: 2, t: Date.now() }));
    const spec = await load!(row, 5);
    expect(spec).toMatchObject({ designation: 'UNIT', diameter: 0.018, length: 0.07,
      times: [0, 1, 2], thrusts: [0, 10, 0], ejectionDelay: 5 });
    expect(spec.masses[0]).toBeCloseTo(0.1, 12);
    expect(spec.masses[2]).toBeCloseTo(0.05, 12);
    await expect(load!({ ...row, propWeightG: 200 }, 5)).rejects.toThrow(refusal);
  }, 30000);
});

/** What App's Launch flew and what it handed the shared path, read before App is unmounted. */
interface AppSide {
  out: Awaited<ReturnType<typeof flyBuiltDesign>>;
  persistedRun: FreshSimRun;
  args: Parameters<typeof flyBuiltDesign>[0];
  /** "M+" on the vitals strip after the flight: App's `autoSupersonic`. */
  upgraded: boolean;
  /** The unmatched references App holds, as its autosave wrote them. */
  unmatchedRefs: Record<string, OrkMotorRef>;
  /** The saved mark App took at the open (file cases). */
  savedMark: string | undefined;
  notice: string;
  /** The file note App held before the Launch: after an open, the import note. */
  fileNote: HeldNote | null;
  /** The legacy pad-mass settle's notice App held before the Launch, if any. */
  padMassNote: HeldNote | null;
}

/**
 * Press Launch `presses` times on the mounted app and keep everything the
 * comparison needs about the LAST one, then unmount. A second press flies what
 * App holds after the first: on Auto, the upgraded model.
 */
async function launchInApp(host: HTMLElement, presses = 1, onShown?: (side: AppSide) => void): Promise<AppSide> {
  const held = notes;
  for (let n = 1; n <= presses; n++) {
    await launch(host);
    await waitFor(() => runs() === n, `flight ${n} to be saved`);
    await waitFor(() => !!writtenRuns()[0]?.designFingerprint, `flight ${n} fingerprint`);
    const launched = await vi.mocked(flyBuiltDesign).mock.results[n - 1]!.value;
    if (launched.scanWindReserve) await waitFor(() => !!writtenRuns()[0]?.windAngleReserve, `flight ${n} reserve`);
  }
  // The button went through the shared path, once a press.
  expect(vi.mocked(flyBuiltDesign)).toHaveBeenCalledTimes(presses);
  const out = await (vi.mocked(flyBuiltDesign).mock.results[presses - 1]!.value as ReturnType<typeof flyBuiltDesign>);
  const args = vi.mocked(flyBuiltDesign).mock.calls[presses - 1]![0];
  // Counting writes cannot see App altering the run before addRun (2026-10-01).
  // Read the last Launch by id, with only JSON's own losses normalised below.
  const persisted = JSON.parse(localStorage.getItem(RUNS_KEY) ?? '[]') as FreshSimRun[];
  const persistedRun = persisted.find((run) => run.id === out.run.id);
  expect(persistedRun, 'the last Launch stored in run history').toBeDefined();
  // Flush the debounced autosave first (pagehide is what flushes it on a real
  // close): every change the flight made restarts the debounce, so without
  // this the stored copy can predate the reconcile's own writes.
  window.dispatchEvent(new Event('pagehide'));
  const stored = peekSession();
  const side: AppSide = {
    out, args, persistedRun: persistedRun!,
    upgraded: host.querySelector('.vitals-aero') !== null,
    unmatchedRefs: stored?.unmatchedRefs ?? {},
    savedMark: stored?.savedMark,
    notice: document.querySelector('.notice-bar')?.textContent ?? '',
    fileNote: held.fileNote,
    padMassNote: held.padMassNote,
  };
  onShown?.(side);
  await unmountAll();
  return side;
}

/**
 * A value as the autosave holds it: JSON, with an Infinity kept as the
 * autosave keeps it (session.ts revives "Infinity"). Undefined-valued keys
 * drop out, which is the only difference a JSON round trip makes here.
 */
const plain = (x: unknown): unknown => JSON.parse(JSON.stringify(x, (_k, v: unknown) => (v === Infinity ? 'Infinity' : v)));

/**
 * Every node id in `tree`, named by its place in a depth-first walk. Two
 * parses of one file mint different ids for the same parts (treeModel's
 * freshId) but agree on these, so a flight's events — which name the mount
 * and the part by id — compare across parses once both are renumbered.
 */
function positions(tree: RocketTree): Map<string, string> {
  const out = new Map<string, string>();
  let n = 0;
  const walk = (nodes: readonly ComponentNode[]) => {
    for (const node of nodes) {
      if (node.id) out.set(node.id, `#${n}`);
      n++;
      walk(node.children ?? []);
    }
  };
  walk(tree.components);
  return out;
}
// Keep undefined, nonfinite samples and every series value (2026-10-01): a
// JSON round trip would hide changes beyond the node ids that differ per parse.
const renumbered = (x: unknown, ids: Map<string, string>): unknown => {
  if (typeof x === 'string') return ids.get(x) ?? x;
  if (Array.isArray(x)) return x.map((v) => renumbered(v, ids));
  if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, renumbered(v, ids)]));
  return x;
};

/**
 * The headless Launch against App's: every comparable field, exactly. `stored`:
 * the headless input was read from App's autosave (a first visit), so the state
 * is compared as the autosave holds it.
 */
async function expectSameLaunch(app: AppSide, out: SimulateDesignResult, aero: AeroState, stored = false): Promise<void> {
  const same = (a: unknown, b: unknown) => (stored ? expect(plain(a)).toStrictEqual(plain(b)) : expect(a).toStrictEqual(b));
  const effective = resolveFlightState(out.state.tree, out.state.savedConfigs, out.state.activeConfigId,
    out.state.detachedOverrides ?? {}, out.state.mountMotors);
  effective.tree = withFlownNozzles(effective.tree,
    stageMotors(effective.tree, deriveLaunchInputs({ ...out.state, ...effective }, aero).assigned,
      out.build.motorFailures.map(f => f.mountId)), publishedExitSync).tree;
  same(effective.tree, app.args.tree);
  // The flight and the run.
  const { designFingerprint, ...flightRun } = out.run;
  const { windAngleReserve, ...primaryRun } = flightRun;
  expect(comparable(app.out.scanWindReserve ? primaryRun : flightRun)).toStrictEqual(comparable(app.out.run));
  expect(app.persistedRun.windAngleReserve).toStrictEqual(windAngleReserve);
  const expectedFingerprint = designFingerprint ?? await flightDesignFingerprint(out.state);
  expect(expectedFingerprint).toMatch(/^fp1:[a-f0-9]{64}$/);
  expect(app.persistedRun.designFingerprint).toBe(expectedFingerprint);
  expect(plain(comparable(app.persistedRun))).toStrictEqual(plain(comparable({ ...flightRun, designFingerprint: expectedFingerprint })));
  // Series and separated branches are part of the answer too (2026-10-01);
  // summary/events alone let a truncated FlightResult agree with App.
  expect(out.result).toStrictEqual(app.out.flight.result);
  expect(out.flight.flownDelayS).toBe(app.out.flight.flownDelayS);
  expect(out.flight.usedSupersonic).toBe(app.out.flight.usedSupersonic);
  // What App handed the shared path: the provenance key, the state, the build.
  expect(provenanceValues(out.provenance)).toStrictEqual(provenanceValues(app.args.provenance));
  expect(out.autoSupersonic).toBe(app.upgraded);
  same(deriveLaunchInputs({ ...out.state, ...effective }, aero).assigned, app.args.derived.assigned);
  same(out.state.launch, app.args.launch);
  same(out.state.savedConfigs, app.args.savedConfigs);
  expect(out.state.activeConfigId).toBe(app.args.activeConfigId);
  expect(plain(out.state.unmatchedRefs ?? {})).toStrictEqual(plain(app.unmatchedRefs));
  expect(out.build.info).toStrictEqual(app.args.built.info);
  expect(out.build.hardware).toStrictEqual(app.args.built.hardware);
  expect(out.appVersion).toBe(APP_VERSION);
  // The settle's notice: what App's reconcile effect put on screen, or nothing on both.
  expect(out.padMassNote).toStrictEqual(app.padMassNote);
}

/**
 * A session case: seed, fly in App, fly the SEED headless (as App's restore
 * reads it). `presses`: Launches in App, the last compared; `headless`: the
 * aero state the headless run is handed for it (App's after the earlier ones).
 */
async function sessionCase(seed: object | null, aero: AeroState, opts: { presses?: number; headless?: AeroState } = {}) {
  prefs(aero);
  if (seed) localStorage.setItem(SESSION_KEY, JSON.stringify({ appVersion: APP_VERSION, savedAt: Date.now(), ...seed }));
  // Read before App mounts: the state App's initializers restore, BEFORE its
  // reconcile effect has run — so the headless settle has to do that work.
  const seeded = seed ? designStateFromSession(peekSession(), { legacyMaxMotorLengthM: null }).state : null;
  const host = await mountApp();
  if (!seed) await waitFor(starterStored, 'the starter motor to land');
  await settle(50);
  // A first visit's design exists only once the starter motor has landed:
  // read it from the autosave, through the same restore.
  const input: DesignState = seeded ?? designStateFromSession(peekSession(), { legacyMaxMotorLengthM: null }).state;
  const app = await launchInApp(host, opts.presses);
  const headless = opts.headless ?? aero;
  const out = await simulateDesign(input, { aero: headless, windReserve: true });
  await expectSameLaunch(app, out, headless, !seeded);
  return { app, out, input };
}

/** A file case: open in App, fly; fly the importer's own parse headless. */
async function fileCase(bytes: Uint8Array, name: string, aero: AeroState,
  beforeLaunch?: (host: HTMLElement) => Promise<void>, feet = false) {
  prefs(aero);
  if (feet) localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, units: { altitude: 'ft', distance: 'km' } }));
  const host = await mountApp();
  await waitFor(starterStored, 'the starter motor to land');
  await settle(50);
  const markBefore = peekSession()?.savedMark;
  await pick(host, new File([bytes as Uint8Array<ArrayBuffer>], name));
  await waitFor(() => parsed !== null, 'the importer to run');
  const named = structuredClone(parsed!);
  applyDesignNameFallback(named, name);
  await waitFor(() => shownName(host) === named.tree.name && peekSession()?.savedMark !== markBefore,
    'the file to open and be autosaved');
  // The reconcile effect and the rebuild it causes.
  await settle(100);
  const originalImportNote = notes.fileNote;
  await beforeLaunch?.(host);
  const app = await launchInApp(host);
  const imported = structuredClone(parsed!);
  applyDesignNameFallback(imported, name);
  const out = await simulateImported(imported, { aero, windReserve: true });
  // The plan-level proof: the fingerprint App took over its OWN plan.
  expect(importMark(out.plan)).toBe(app.savedMark);
  // The note App showed for the open (spec risk 10, verify-step1 finding 5).
  // Spec risk 10 limits this to files whose motors all resolve from the
  // shipped bundle; on every case here a motor either does (both sides load
  // it) or is in no catalogue at all (F7's sustainer: neither side can load
  // it), so the notes agree except for the browser's retained-panel receipt and
  // the place where the app shows the launch settings. A file whose motor App
  // downloads and the bundle lacks would not belong in this list.
  expect(originalImportNote?.group).toBeDefined();
  const retained = originalImportNote!.group!.lines.filter(line => line.kind === 'I24.launch-retained');
  const expectedNote = { ...originalImportNote!,
    text: headlessNoteText(originalImportNote!.text.split('\n').filter(line => !retained.some(note => note.text === line)).join('\n')),
    group: { ...originalImportNote!.group!,
      lines: originalImportNote!.group!.lines.filter(line => line.kind !== 'I24.launch-retained')
        .map(({ pluggedMotor: _evidence, ...line }) => ({ ...line, text: headlessNoteText(line.text) })) },
  };
  for (const note of retained) expect(out.importNote.text).not.toContain(note.text);
  expect(out.importNote).toStrictEqual(expectedNote);
  await expectSameLaunch(app, out, aero);
  // The bytes door: its own parse, its own presets, its own unit words.
  const viaBytes = await simulateFile(bytes, name, { aero, windReserve: true,
    units: feet ? { ...INITIAL_UNITS, altitude: 'ft', distance: 'km' } : INITIAL_UNITS });
  expect(plain(idFree(viaBytes.run))).toStrictEqual(plain(idFree(app.persistedRun)));
  expect(renumbered(viaBytes.result, positions(viaBytes.state.tree)))
    .toStrictEqual(renumbered(app.out.flight.result, positions(app.args.tree)));
  // A position, not an id: the delay table's mounts and the primary as well.
  expect(renumbered(viaBytes.run.delayResolution?.mounts.map((m) => m.mountId), positions(viaBytes.state.tree)))
    .toStrictEqual(renumbered(app.out.run.delayResolution?.mounts.map((m) => m.mountId), positions(app.args.tree)));
  expect(viaBytes.flight.flownDelayS).toBe(app.out.flight.flownDelayS);
  expect(viaBytes.flight.usedSupersonic).toBe(app.out.flight.usedSupersonic);
  const mine = positions(viaBytes.state.tree);
  const apps = positions(app.args.tree);
  expect(renumbered(viaBytes.build.info, mine)).toStrictEqual(renumbered(app.args.built.info, apps));
  expect(renumbered(viaBytes.build.hardware, mine)).toStrictEqual(renumbered(app.args.built.hardware, apps));
  for (const note of retained) expect(viaBytes.importNote.text).not.toContain(note.text);
  expect(viaBytes.importNote).toStrictEqual(expectedNote);
  expect(viaBytes.padMassNote).toStrictEqual(app.padMassNote);
  return { app, out };
}

const fixture = (name: string) => new Uint8Array(readFileSync(join(FIXTURES, name)));

it.each([false, true])('only probes the opted-in impulse band after showing the main result (%s)', async enabled => {
  prefs(CLASSIC);
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, ...(enabled ? { impulseBand: true } : {}) }));
  const host = await mountApp();
  await waitFor(starterStored, 'the starter motor to land');
  let mainWasVisible = false;
  const probe = vi.spyOn(impulseBand, 'flyImpulseBand').mockImplementation(() => {
    mainWasVisible = host.textContent?.includes('Geometric apogee') === true
      && host.textContent?.includes('Impulse band calculating…') === true && runs() === 1;
    return { percentages: [10], lowerThrustApogeeM: 100, higherThrustApogeeM: 200 };
  });
  try {
    await launch(host);
    await waitFor(() => host.textContent?.includes('A barometric altimeter would read') === true, 'the main report');
    if (enabled) await waitFor(() => probe.mock.calls.length > 0, 'the impulse band');
    await settle(50);
    expect(probe).toHaveBeenCalledTimes(enabled ? 1 : 0);
    expect(mainWasVisible).toBe(enabled);
    expect(host.textContent?.includes('Higher thrust')).toBe(enabled);
    expect(runs()).toBe(1);
    const out = await vi.mocked(flyBuiltDesign).mock.results.at(-1)!.value;
    expect(writtenRuns()[0]?.maxAltitude).toBe(out.run.maxAltitude);
  } finally {
    probe.mockRestore();
  }
}, 60000);

it.each(['new design', 'launch conditions'])('clears the pending impulse band after changing %s', async change => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, impulseBand: true }));
  const host = await mountApp();
  await waitFor(starterStored, 'the starter motor to land');
  const probe = vi.spyOn(impulseBand, 'flyImpulseBand');
  const frame = vi.spyOn(globalThis, 'requestAnimationFrame');
  let paint: FrameRequestCallback | undefined;
  const fly = vi.mocked(flyBuiltDesign);
  const original = fly.getMockImplementation()!;
  fly.mockImplementationOnce(async input => {
    const out = await original(input);
    frame.mockImplementationOnce(callback => { paint = callback; return 0; });
    return { ...out, scanWindReserve: undefined };
  });
  const click = async (label: string) => act(async () => {
    [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === label)!.click();
  });
  try {
    await launch(host);
    await waitFor(() => !!paint && !!host.textContent?.includes('Impulse band calculating…'), 'the pending comparison');
    if (change === 'new design') {
      await click('Design');
      await click('✕ New');
      await click('Discard & start new');
    } else {
      await click('Motors & Configuration');
      const altitude = [...host.querySelectorAll('label')].find(label => label.textContent?.startsWith('Site altitude'))?.control;
      expect(altitude).toBeInstanceOf(HTMLInputElement);
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(altitude, '10');
        altitude!.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    await click('Results');
    const history = [...host.querySelectorAll('.panel')].find(panel => panel.querySelector('h2')?.textContent?.startsWith('Saved simulations'))!;
    await act(async () => [...history.querySelectorAll('button')].find(b => b.textContent === 'Show')!.click());
    await act(async () => host.querySelector<HTMLElement>('.motor-row')!.click());
    expect(host.textContent).toContain('A barometric altimeter would read');
    expect(host.textContent).not.toContain('Impulse band calculating…');
    await act(async () => { paint!(performance.now()); });
    await settle(30);
    expect(probe).not.toHaveBeenCalled();
    expect(runs()).toBe(1);
  } finally {
    probe.mockRestore();
    frame.mockRestore();
  }
}, 60000);

it.each(['complete', 'unavailable', 'partial', 'cp-gap', 'model rebuild', 'new Launch', 'design change', 'unmount', 'csv', 'xlsx', 'bundle', 'delete', 'row absent', 'quota'] as const)(
  'defers reserve diagnostics until after the first result (%s)', async outcome => {
  prefs(CLASSIC);
  const partialStatus = outcome === 'cp-gap' ? 'cp-gap' : outcome === 'partial' ? 'unavailable' : null;
  const failureCase = outcome === 'unavailable' || partialStatus !== null;
  if (failureCase) {
    const tree = defaultTree();
    const ex = parseEng('C6 18 70 5 0.010 0.025 EX\n0 0\n0.1 12\n0.3 6\n1.8 5\n2 0')[0]!;
    const motor: MountMotor = { label: 'Test motor', spec: exToMotorSpec(ex, 5),
      meta: { label: 'Test motor', exMotorId: ex.motorId }, ignition: { event: 'automatic', delay: 0 } };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [motorMounts(tree)[0]!.id!]: motor },
      launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null }, activeConfigId: null, savedConfigs: [],
      savedAt: 1, appVersion: APP_VERSION }));
  }
  const host = await mountApp();
  const status = () => host.querySelector('[role="status"][aria-label="Wind-angle reserve"]');
  const reserveStatus = status();
  await waitFor(starterStored, 'a motor assignment to be stored');
  const frame = vi.spyOn(globalThis, 'requestAnimationFrame');
  const fly = vi.mocked(flyBuiltDesign);
  const original = fly.getMockImplementation()!;
  let paint: FrameRequestCallback | undefined;
  let diagnostics: MockInstance<WindReserveRocket['aeroDiagnostics']> | undefined;
  const scan = vi.fn<WindReserveScan>();
  const download = vi.mocked(downloadBlob);
  download.mockClear();
  const save = vi.mocked(saveFile);
  save.mockClear();
  const click = (label: string) => act(async () => {
    [...host.querySelectorAll('button')].find(b => b.textContent?.trim().includes(label))!.click();
  });
  const csvReserve = (csv: string) => csv.trimEnd().split('\n')[1]!.split(',').slice(-4);
  const xlsxReserve = async (blob: Blob) => {
    const sheet = strFromU8(unzipSync(new Uint8Array(await blob.arrayBuffer()))['xl/worksheets/sheet1.xml']!);
    const xml = new DOMParser().parseFromString(sheet, 'application/xml');
    const headers = [...xml.querySelectorAll('row[r="1"] c')].slice(-4);
    return headers.map(header => xml.querySelector(`c[r="${header.getAttribute('r')!.replace(/1$/, '2')}"]`)?.textContent ?? '');
  };
  const downloadBundle = async () => {
    // This test follows the selected run's pending reserve, not a freshly computed one.
    const consent = host.querySelector<HTMLInputElement>('.bundle-coordinate-choice input')!;
    if (!consent.checked) await act(async () => consent.click());
    await click('Download ZIP');
    const blob = save.mock.lastCall![0] as Blob;
    return unzipSync(new Uint8Array(await blob.arrayBuffer()));
  };
  let resume: FrameRequestCallback | undefined;
  const storage = globalThis.localStorage;
  const historyRows = () => host.querySelectorAll<HTMLTableRowElement>('[aria-label="Saved simulations"] tbody tr');
  let renderedRow: HTMLTableRowElement | undefined;
  fly.mockImplementationOnce(async input => {
    diagnostics = vi.spyOn(input.built.rocket, 'aeroDiagnostics');
    const out = await original(input);
    frame.mockImplementationOnce(callback => { paint = callback; return 0; });
    if (!out.scanWindReserve) return out;
    if (outcome === 'unavailable') scan.mockRejectedValue(new Error('Reserve scan failed'));
    else if (partialStatus) scan.mockResolvedValue({ exitAngleRad: 0.05, marginCal: 1.5,
      zeroAngleRad: null, zeroCrosswindMs: null, zeroStatus: partialStatus,
      ...(partialStatus === 'cp-gap' ? { zeroBracketRad: [0.17, 0.35] } : {}) });
    else scan.mockImplementation(out.scanWindReserve);
    return { ...out, scanWindReserve: scan };
  });
  try {
    await launch(host);
    await waitFor(() => runs() === 1 && (!!paint || scan.mock.calls.length > 0), 'the primary flight and post-result scan scheduling');
    expect(paint).toBeDefined();
    const first = writtenRuns()[0]!;
    expect(first.windAngleReserve).toBeUndefined();
    expect(host.textContent).toContain('A barometric altimeter would read');
    expect(host.textContent).toContain('Computing the wind-angle reserve…');
    if (outcome === 'complete' || failureCase) {
      // Dec21:S3b-b13: the same live region is mounted before the update.
      expect(reserveStatus).not.toBeNull();
      expect(status()).toBe(reserveStatus);
      expect(status()?.textContent).toBe('Calculating the wind-angle reserve');
    }
    expect(diagnostics).not.toHaveBeenCalled();
    if (outcome === 'csv' || outcome === 'xlsx') {
      await click(`Run table (.${outcome})`);
      expect(download).toHaveBeenCalledOnce();
      const blob = download.mock.calls[0]![0];
      expect(outcome === 'csv' ? csvReserve(await blob.text()) : await xlsxReserve(blob)).toEqual(['', '', '', '']);
    } else if (outcome === 'bundle') {
      await click('Export flight-data bundle');
      expect(host.querySelector('[role="dialog"][aria-label="Export flight-data bundle"]')).toBeTruthy();
      const files = await downloadBundle();
      expect(JSON.parse(strFromU8(files['run.json']!))).not.toHaveProperty('windAngleReserve');
      expect(csvReserve(strFromU8(files['run.csv']!))).toEqual(['', '', '', '']);
    } else if (outcome === 'delete' || outcome === 'row absent') {
      const history = [...host.querySelectorAll('.panel')].find(p => p.querySelector('h2')?.textContent?.startsWith('Saved simulations'))!;
      await act(async () => [...history.querySelectorAll('button')].find(b => b.textContent === 'Show')!.click());
      if (outcome === 'delete') {
        await act(async () => history.querySelector<HTMLButtonElement>('button[title="Delete run"]')!.click());
      } else {
        await waitFor(() => !!writtenRuns()[0]?.designFingerprint, 'the fingerprint to save before external deletion');
        expect(historyRows()).toHaveLength(1);
        renderedRow = historyRows()[0]!;
        storage.removeItem(RUNS_KEY);
      }
      expect(writtenRuns()).toEqual([]);
    }
    if (outcome === 'quota') {
      await waitFor(() => !!writtenRuns()[0]?.designFingerprint, 'the fingerprint to save before the quota failure');
      const write = storage.setItem.bind(storage);
      vi.stubGlobal('localStorage', {
        getItem: storage.getItem.bind(storage), removeItem: storage.removeItem.bind(storage),
        setItem: (key: string, value: string) => {
          if (key === RUNS_KEY && value.includes('"windAngleReserve"')) throw new DOMException('quota', 'QuotaExceededError');
          write(key, value);
        },
      });
    }
    if (outcome === 'new Launch' || outcome === 'design change' || outcome === 'unmount') {
      frame.mockImplementationOnce(callback => { resume = callback; return 0; });
      await act(async () => { paint!(performance.now()); });
      await waitFor(() => resume !== undefined, 'the scan to yield between samples');
      expect(diagnostics).toHaveBeenCalledTimes(1);
    }
    if (outcome === 'new Launch') {
      fly.mockImplementationOnce(async input => ({ ...await original(input), scanWindReserve: undefined }));
      await launch(host);
      await waitFor(() => runs() === 2, 'the superseding Launch');
    } else if (outcome === 'model rebuild') {
      const model = host.querySelector<HTMLSelectElement>('[aria-label="Aerodynamics model (this session)"]')!;
      await act(async () => {
        model.value = 'hybrid';
        model.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(model.value).toBe('hybrid');
    } else if (outcome === 'design change') {
      await click('Design');
      await click('✕ New');
      await click('Discard & start new');
    } else if (outcome === 'unmount') {
      await unmountAll();
    }
    await act(async () => { (resume ?? paint)!(performance.now()); });
    if (outcome === 'unavailable') {
      await waitFor(() => status()?.textContent === 'Wind-angle reserve unavailable', 'the failed reserve announcement');
      expect(status()).toBe(reserveStatus);
      expect(writtenRuns()[0]?.windAngleReserve).toBeUndefined();
      expect(host.textContent).not.toContain('Computing the wind-angle reserve…');
    } else if (partialStatus) {
      await waitFor(() => writtenRuns()[0]?.windAngleReserve?.zeroStatus === partialStatus, 'the partial reserve to save');
      expect(status()).toBe(reserveStatus);
      expect(status()?.textContent).toBe('Zero-margin angle unavailable');
      expect(host.textContent).toContain('Wind-angle reserve at guide exit');
      expect(host.textContent).not.toContain('Computing the wind-angle reserve…');
    } else if (outcome !== 'new Launch' && outcome !== 'design change' && outcome !== 'unmount') {
      await waitFor(() => host.textContent?.includes('Wind-angle reserve at guide exit') === true, 'the reserve to display');
      expect(scan).toHaveBeenCalledExactlyOnceWith({ signal: expect.any(AbortSignal), isCurrent: expect.any(Function), yieldToUi: expect.any(Function) });
      expect(diagnostics).toHaveBeenCalled();
      expect(writtenRuns().map(r => r.id)).toEqual(outcome === 'delete' || outcome === 'row absent' ? [] : [first.id]);
      expect(host.textContent).not.toContain('Computing the wind-angle reserve…');
      if (outcome === 'complete') {
        expect(status()).toBe(reserveStatus);
        expect(status()?.textContent).toBe('Wind-angle reserve ready');
      }
      if (outcome === 'quota') {
        expect(writtenRuns()[0]?.windAngleReserve).toBeUndefined();
        expect(host.querySelector('.runs-quota-alert')?.textContent).toContain('Run history is no longer being saved');
        await click('Run table (.csv)');
        expect(download).toHaveBeenCalledOnce();
        expect(csvReserve(await download.mock.calls[0]![0].text())).toEqual(['', '', '', '']);
        vi.stubGlobal('localStorage', storage);
        fly.mockImplementationOnce(async input => ({ ...await original(input), scanWindReserve: undefined }));
        await launch(host);
        await waitFor(() => runs() === 2, 'a successful history save');
        expect(writtenRuns().find(r => r.id === first.id)?.windAngleReserve).toBeUndefined();
        expect(host.querySelector('.runs-quota-alert')?.textContent).not.toContain('Run history is no longer being saved');
      } else if (outcome === 'delete') {
        expect(host.querySelector('.runs-quota-alert')?.textContent).not.toContain('Run history is no longer being saved');
        expect(runHistoryWriteFailure()).toBeNull();
        await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label^="Undo: put back run"]')!.click());
        expect(writtenRuns()[0]).toMatchObject({ id: first.id, windAngleReserve: { marginCal: expect.any(Number) } });
      } else if (outcome === 'row absent') {
        expect(runHistoryWriteFailure()).toBeNull();
        expect(historyRows()).toHaveLength(1);
        expect(historyRows()[0]).toBe(renderedRow);
        const tableCsv = vi.spyOn(await import('./services/simStore.js'), 'runsToCsv');
        onTestFinished(() => { tableCsv.mockRestore(); });
        await click('Run table (.csv)');
        expect(download).toHaveBeenCalledOnce();
        expect(csvReserve(await download.mock.calls[0]![0].text())).toEqual(['', '', '', '']);
        expect(tableCsv).toHaveBeenCalledOnce();
        const [rows] = tableCsv.mock.calls[0]!;
        expect(rows.map(row => row.id)).toEqual([first.id]);
        expect(rows[0]).not.toHaveProperty('windAngleReserve');
      } else {
        expect(writtenRuns()[0]?.windAngleReserve?.marginCal).toEqual(expect.any(Number));
        if (outcome === 'complete') {
          expect(() => fly.mock.lastCall![0].built.rocket.staticInfo()).not.toThrow();
        } else if (outcome === 'model rebuild') {
          expect(() => fly.mock.lastCall![0].built.rocket.staticInfo()).toThrow(/stale engine handle/i);
        }
      }
      if (outcome === 'csv' || outcome === 'xlsx') {
        await click(`Run table (.${outcome})`);
        expect(download).toHaveBeenCalledTimes(2);
        const blob = download.mock.calls[1]![0];
        const expected = runsToTable(writtenRuns(), INITIAL_UNITS).rows[0]!.slice(-4).map(String);
        expect(outcome === 'csv' ? csvReserve(await blob.text()) : await xlsxReserve(blob)).toEqual(expected);
      } else if (outcome === 'bundle') {
        const pendingFiles = await downloadBundle();
        expect(csvReserve(strFromU8(pendingFiles['run.csv']!))).toEqual(['', '', '', '']);
        await click('Close');
        await click('Export flight-data bundle');
        const files = await downloadBundle();
        expect(csvReserve(strFromU8(files['run.csv']!))).toEqual(runsToTable(writtenRuns()).rows[0]!.slice(-4).map(String));
      }
    } else {
      await settle(30);
      expect(diagnostics).toHaveBeenCalledTimes(1);
      expect(writtenRuns().find(r => r.id === first.id)?.windAngleReserve).toBeUndefined();
    }
  } finally {
    if (outcome === 'quota') vi.stubGlobal('localStorage', storage);
    diagnostics?.mockRestore();
    frame.mockRestore();
  }
}, 60000);

function liveRockets(builds: MockInstance<typeof KERNEL_HANDLES.build>): number {
  return builds.mock.results.filter(result => {
    if (result.type !== 'return') return false;
    try { result.value.staticInfo(); return true; } catch { return false; }
  }).length;
}

it('returns kernel rocket handles to baseline after edits during pending reserves', async () => {
  prefs(CLASSIC);
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  findNode(tree, mount)!.name = 'Test motor mount';
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [mount]: await c6() },
    launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null }, savedAt: 1, appVersion: APP_VERSION }));
  const builds = vi.spyOn(KERNEL_HANDLES, 'build');
  const reset = vi.spyOn(KERNEL_HANDLES, 'reset');
  const host = await mountApp(true);
  const frame = vi.spyOn(globalThis, 'requestAnimationFrame');
  const fly = vi.mocked(flyBuiltDesign);
  const original = fly.getMockImplementation()!;
  const heldFrames: FrameRequestCallback[] = [];
  const click = (label: string) => act(async () => {
    [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === label)!.click();
  });
  const launchWithHeldReserve = async (count: number) => {
    fly.mockImplementationOnce(async input => {
      const out = await original(input);
      frame.mockImplementationOnce(callback => { heldFrames.push(callback); return 0; });
      return out;
    });
    await waitFor(() => [...host.querySelectorAll('button')].some(button => button.textContent?.trim() === 'Launch' && !button.disabled), 'Launch enabled');
    await launch(host);
    await waitFor(() => heldFrames.length === count && !!host.textContent?.includes('Computing the wind-angle reserve…'), 'the held reserve');
  };
  try {
    await waitFor(() => [...host.querySelectorAll('button')].some(button => button.textContent?.trim() === 'Launch' && !button.disabled), 'editor ready');
    const baseline = liveRockets(builds);
    expect(baseline).toBe(1);
    for (const [i, ignition] of [null, 'launch', 'automatic'].entries()) {
      await launchWithHeldReserve(i + 1);
      reset.mockClear();
      if (ignition) {
        await click('Motors & Configuration');
        await act(async () => {
          const select = host.querySelector<HTMLSelectElement>(`#ignition-${mount}`)!;
          select.value = ignition;
          select.dispatchEvent(new Event('change', { bubbles: true }));
        });
      } else {
        await click('Design');
        const motorMount = [...host.querySelectorAll<HTMLElement>('.tree-row')]
          .find(row => row.querySelector('.tree-label')?.textContent === 'Test motor mount')!;
        await act(async () => motorMount.click());
        await click('+ Add to Body tube');
        const railButton = [...host.querySelectorAll<HTMLButtonElement>('.add-menu-item')]
          .find(button => button.textContent?.trim().endsWith('Rail button'))!;
        await act(async () => railButton.click());
      }
      expect(reset).not.toHaveBeenCalled();
      expect(liveRockets(builds)).toBe(baseline);
    }
    await launchWithHeldReserve(4);
    const download = vi.mocked(downloadBlobWithOutcome);
    download.mockClear();
    let exportPaint: FrameRequestCallback | undefined;
    frame.mockImplementationOnce(callback => { exportPaint = callback; return 0; });
    await click('⬇ Flight data (.csv)');
    expect(exportPaint).toBeDefined();
    for (const mode of ['hybrid', 'classic', 'hybrid']) {
      await act(async () => {
        const model = host.querySelector<HTMLSelectElement>('[aria-label="Aerodynamics model (this session)"]')!;
        model.value = mode;
        model.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(liveRockets(builds)).toBe(baseline + 1);
    }
    await act(async () => { for (const callback of heldFrames) callback(performance.now()); });
    await waitFor(() => writtenRuns()[3]?.id !== undefined && writtenRuns()[0]?.windAngleReserve != null, 'the final reserve');
    expect(liveRockets(builds)).toBe(baseline + 1);
    await act(async () => { exportPaint!(performance.now()); });
    await waitFor(() => download.mock.calls.length === 1, 'the full flight-data download');
    expect(liveRockets(builds)).toBe(baseline);
  } finally {
    frame.mockRestore();
    builds.mockRestore();
    reset.mockRestore();
  }
}, 60000);

it('releases weighing handles after leaving a saved configuration during a pending reserve', async () => {
  prefs(CLASSIC);
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  const motor = await c6();
  const mountMotors = { [mount]: { ...motor, padMassKg: weighed(tree, mount, motor),
    padMassWeighedWith: padMassSetKey(tree, { [mount]: motor }) } };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors,
    launch: DEFAULT_CONDITIONS, measured: { massKg: 0.1, cgM: null }, savedAt: 1, appVersion: APP_VERSION,
    configLayers: 1, activeConfigId: 'weighed', savedConfigs: [
      { id: 'weighed', name: 'Weighed', isDefault: true, motors: mountMotors },
      { id: 'other', name: 'Other', isDefault: false, motors: { [mount]: motor } },
    ],
  }));
  const builds = vi.spyOn(KERNEL_HANDLES, 'build');
  const host = await mountApp(true);
  const frame = vi.spyOn(globalThis, 'requestAnimationFrame');
  const fly = vi.mocked(flyBuiltDesign);
  const original = fly.getMockImplementation()!;
  let paint: FrameRequestCallback | undefined;
  fly.mockImplementationOnce(async input => {
    const out = await original(input);
    frame.mockImplementationOnce(callback => { paint = callback; return 0; });
    return out;
  });
  try {
    await waitFor(() => [...host.querySelectorAll('button')].some(button => button.textContent?.trim() === 'Launch' && !button.disabled), 'editor ready');
    const baseline = liveRockets(builds);
    expect(baseline).toBe(1);
    await launch(host);
    await waitFor(() => !!paint && !!host.textContent?.includes('Computing the wind-angle reserve…'), 'the held reserve');
    expect(writtenRuns()[0]?.flightConfigId).toBe('weighed');
    await act(async () => {
      [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Motors & Configuration')!.click();
    });
    // Leaving this owner while its reserve is pending weighs the matching stored run.
    const chooser = host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!;
    await act(async () => {
      chooser.value = 'other';
      chooser.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(chooser.value).toBe('other');
    expect(liveRockets(builds)).toBe(baseline);
    await act(async () => { paint!(performance.now()); });
  } finally {
    frame.mockRestore();
    builds.mockRestore();
  }
}, 60000);

it.each([false, true])('passes the finish preference and shows the primary report before comparisons (%s)', async enabled => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, compareFinishes: enabled }));
  const host = await mountApp();
  await waitFor(starterStored, 'the starter motor to land');
  const fly = vi.mocked(flyBuiltDesign);
  const original = fly.getMockImplementation()!;
  let primaryWasVisible = false;
  const comparison = vi.fn(async () => {
    primaryWasVisible = host.textContent?.includes('A barometric altimeter would read') === true && runs() === 1;
    return { smoother: { apogeeM: 100 }, rougher: { apogeeM: 90 } };
  });
  fly.mockImplementationOnce(async input => {
    const out = await original(input);
    return out.compareFinishes ? { ...out, compareFinishes: comparison } : out;
  });
  await launch(host);
  await waitFor(() => host.textContent?.includes('A barometric altimeter would read') === true, 'the primary report');
  expect(fly.mock.calls[0]?.[0].compareFinishes).toBe(enabled);
  if (enabled) await waitFor(() => host.textContent?.includes('Whole-rocket finish comparison') === true, 'the finish comparison');
  await settle(50);
  expect(comparison).toHaveBeenCalledTimes(enabled ? 1 : 0);
  expect(primaryWasVisible).toBe(enabled);
  expect(writtenRuns()).toHaveLength(1);
  expect(writtenRuns()[0]).not.toHaveProperty('finishComparison');
}, 60000);

it('never starts a finish comparison superseded before paint', async () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, compareFinishes: true }));
  const host = await mountApp();
  await waitFor(starterStored, 'the starter motor to land');
  const fly = vi.mocked(flyBuiltDesign);
  const original = fly.getMockImplementation()!;
  const comparison = vi.fn(async () => undefined);
  const frame = vi.spyOn(globalThis, 'requestAnimationFrame');
  let paint: FrameRequestCallback | undefined;
  fly.mockImplementationOnce(async input => {
    const out = await original(input);
    frame.mockImplementationOnce(callback => { paint = callback; return 0; });
    return { ...out, scanWindReserve: undefined, compareFinishes: comparison };
  });
  try {
    await launch(host);
    await waitFor(() => paint !== undefined && runs() === 1, 'the primary result and held paint');
    fly.mockImplementationOnce(async input => ({ ...await original(input), compareFinishes: undefined }));
    await launch(host);
    await waitFor(() => runs() === 2, 'the superseding Launch');
    await act(async () => { paint!(performance.now()); });
    await settle(30);
    expect(comparison).not.toHaveBeenCalled();
  } finally {
    frame.mockRestore();
  }
}, 60000);

it.each([
  ['design change', 'pending'], ['new Launch', 'pending'],
  ['design change', 'shown'], ['new Launch', 'shown'],
] as const)('drops a stale finish comparison after a %s (%s)', async (change, phase) => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, compareFinishes: true }));
  const host = await mountApp();
  await waitFor(starterStored, 'the starter motor to land');
  const fly = vi.mocked(flyBuiltDesign);
  const original = fly.getMockImplementation()!;
  const value = { smoother: { apogeeM: 100 }, rougher: { apogeeM: 90 } };
  let complete: ((result: typeof value) => void) | undefined;
  const comparison = vi.fn((_control?: FinishComparisonControl) => phase === 'shown'
    ? Promise.resolve(value) : new Promise<typeof value>(resolve => { complete = resolve; }));
  fly.mockImplementationOnce(async input => ({ ...await original(input), compareFinishes: comparison }));
  const click = async (label: string) => act(async () => {
    [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === label)!.click();
  });
  await launch(host);
  if (phase === 'shown') {
    await waitFor(() => host.textContent?.includes('Whole-rocket finish comparison') === true, 'the finish comparison to show');
  } else {
    await waitFor(() => complete !== undefined, 'the pending finish comparison');
  }
  const { signal, isCurrent } = comparison.mock.calls[0]![0]!;
  expect(signal!.aborted).toBe(false);
  if (change === 'design change') {
    await click('Design');
    await click('✕ New');
    await click('Discard & start new');
    await click('Results');
  } else {
    fly.mockImplementationOnce(async input => ({ ...await original(input), compareFinishes: undefined }));
    await launch(host);
    await waitFor(() => runs() === 2, 'the new launch');
  }
  if (phase === 'pending') {
    expect(signal!.aborted).toBe(true);
    expect(isCurrent!()).toBe(false);
    await act(async () => { complete!(value); });
  }
  const history = [...host.querySelectorAll('.panel')].find(panel => panel.querySelector('h2')?.textContent?.startsWith('Saved simulations'))!;
  await act(async () => [...history.querySelectorAll('button')].find(b => b.textContent === 'Show')?.click());
  const rows = host.querySelectorAll<HTMLElement>('.motor-row');
  await act(async () => rows[rows.length - 1]!.click());
  expect(host.textContent).toContain('A barometric altimeter would read');
  expect(host.textContent).not.toContain('Whole-rocket finish comparison');
}, 60000);

it('reports a known missing imported exit even when the catalogue nozzle download failed', async () => {
  prefs(CLASSIC);
  const tree = defaultTree();
  const ex = parseEng('C6 18 70 5 0.010 0.025 EX\n0 0\n0.1 12\n0.3 6\n1.8 5\n2 0')[0]!;
  const mm: MountMotor = { label: 'C6-5', spec: exToMotorSpec(ex, 5),
    meta: { label: 'C6-5', exMotorId: ex.motorId }, ignition: { event: 'automatic', delay: 0 } };
  const state: DesignState = { tree, mountMotors: { [motorMounts(tree)[0]!.id!]: mm }, launch: DEFAULT_CONDITIONS,
    measured: { massKg: null, cgM: null }, activeConfigId: null, savedConfigs: [] };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ ...state, savedAt: 1, appVersion: APP_VERSION }));
  const failed = vi.spyOn(nozzleDb, 'nozzleDbFailed').mockReturnValue(true);
  try {
    const host = await mountApp();
    await waitFor(() => [...host.querySelectorAll('button')].some(b => b.textContent?.trim() === 'Launch' && !b.disabled), 'Launch enabled');
    await launch(host);
    await waitFor(() => runs() === 1, 'the imported motor flight');
    expect(writtenRuns()[0]?.flownCurves).toEqual([expect.objectContaining({ source: 'Imported .eng curve', missingPublishedExit: true })]);
    const headless = await simulateDesign(state, { aero: CLASSIC });
    expect(headless.run.flownCurves).toEqual([expect.objectContaining({ source: 'Imported .eng curve', missingPublishedExit: true })]);
  } finally {
    failed.mockRestore();
  }
}, 60000);

it('N032 header apogee and flight announcement follow Altitude with independent horizontal units', async () => {
  prefs(CLASSIC);
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, units: { altitude: 'ft', distance: 'km' } }));
  const host = await mountApp();
  await waitFor(starterStored, 'the starter motor to land');
  await launchInApp(host, 1, app => {
    const height = fmtSi('altitude', 'ft', app.persistedRun.maxAltitude);
    const chip = host.querySelector<HTMLSelectElement>('.vitals-value select[aria-label="Altitude unit"]');
    expect(chip?.value).toBe('ft');
    expect(chip?.parentElement?.textContent).toContain(height);
    const statuses = [...host.querySelectorAll('[role="status"]')].map(el => el.textContent).join(' ');
    expect(statuses).toContain(`Flight complete — apogee ${String(Number((app.persistedRun.maxAltitude / 0.3048).toFixed(1)))} ft (${String(Number(app.persistedRun.maxAltitude.toFixed(1)))} m).`);
    expect(JSON.parse(localStorage.getItem('online-openrocket.prefs.v1')!).units.distance).toBe('km');
  });
}, 60000);

// ---------------------------------------------------------------------------

const c6 = async () => (await loadCatalogueMotor('Estes', 'C6', 5))!;

it.each([
  { control: 'Charts', outcome: 'plots' },
  { control: 'Show charts', outcome: 'plots' },
  { control: 'Show the last saved flight', outcome: 'plots' },
  { control: 'Show the last saved flight', outcome: 'moved focus' },
  { control: 'Show the last saved flight', outcome: 'failed after moving focus' },
])('W4-r44 keeps focus predictable during saved-flight replay from $control ($outcome)', async ({ control, outcome }) => {
  prefs(CLASSIC);
  const tree = defaultTree();
  let motor: MountMotor | null = null;
  for (const row of MOTOR_DB) {
    if (row.diameter > 18 || row.length > 70 || !/^C\d/.test(row.designation)) continue;
    const delay = row.delays?.split(',').map(Number).find(value => value > 0 && Number.isFinite(value));
    if (delay === undefined || !(await bundledSimFiles(row.motorId)).length) continue;
    motor = await loadCatalogueMotor(row.manufacturerAbbrev, row.designation, delay, { fetchSpec: bundledOnlyFetchSpec });
    if (motor) break;
  }
  if (!motor) throw new Error('No bundled small C-class motor for the saved-flight replay fixture');
  const design = { tree, mountMotors: { [motorMounts(tree)[0]!.id!]: motor }, launch: DEFAULT_CONDITIONS,
    measured: { massKg: null, cgM: null }, activeConfigId: null, savedConfigs: [] };
  const { run } = await simulateDesign(design, { aero: CLASSIC });
  localStorage.setItem(SESSION_KEY, JSON.stringify({ ...design, savedAt: 1, appVersion: APP_VERSION }));
  localStorage.setItem(RUNS_KEY, JSON.stringify([run]));
  const host = await mountApp();
  const findButton = (label: string) => [...host.querySelectorAll('button')]
    .find(b => b.textContent?.trim().replace(/^📈 /u, '') === label)!;
  await act(async () => findButton('Results').click());
  await waitFor(() => !!findButton('Show the last saved flight'), 'saved flight available for replay');
  if (control !== 'Show the last saved flight') {
    const history = [...host.querySelectorAll('.panel')].find(p => p.querySelector('h2')?.textContent?.startsWith('Saved simulations'))!;
    await act(async () => [...history.querySelectorAll('button')].find(b => b.textContent === 'Show')!.click());
    if (control === 'Show charts') await act(async () => host.querySelector<HTMLElement>('.motor-row')!.click());
  }
  const source = findButton(control);
  const movedTo = findButton('Design');
  const results = host.querySelector('.results-column');
  const failure = 'Test replay failed';
  const replay = outcome === 'failed after moving focus'
    ? vi.spyOn(flightRunner, 'reflyRun').mockImplementationOnce(() => { throw new Error(failure); }) : null;
  if (replay) onTestFinished(() => replay.mockRestore());
  source.focus();
  act(() => source.click());
  expect(document.activeElement === results).toBe(true);
  if (outcome !== 'plots') movedTo.focus();
  if (replay) {
    await waitFor(() => host.textContent?.includes(failure) === true, 'replay failure');
    expect(host.querySelector('.chart-panel')).toBeNull();
  } else {
    await waitFor(() => !!host.querySelector('.chart-panel'), 'replayed charts');
  }
  if (outcome === 'plots') expect(document.activeElement?.textContent).toBe('Flight plots');
  else expect(document.activeElement === movedTo).toBe(true);
}, 30_000);

it.each([-149.765432, null, undefined])('bundle chart replay and full downloads keep the saved longitude %s after reload and a site edit', async longitudeDeg => {
  // Row 129: chart and full-series replay must retain the recorded flight limit.
  const replay = vi.spyOn(flightRunner, 'reflyRun');
  prefs(CLASSIC);
  const tree = defaultTree();
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree,
    mountMotors: { [motorMounts(tree)[0]!.id!]: await c6() },
    launch: { ...DEFAULT_CONDITIONS, longitudeDeg, maxFlightTimeS: 3600 },
    measured: { massKg: null, cgM: null }, savedAt: 1, appVersion: APP_VERSION }));
  let host = await mountApp();
  await waitFor(() => [...host.querySelectorAll('button')].some(b => b.textContent?.trim() === 'Launch' && !b.disabled), 'Launch enabled');
  await launch(host);
  await waitFor(() => !!writtenRuns()[0]?.designFingerprint, 'saved flight with fingerprint');
  const historyBefore = localStorage.getItem(RUNS_KEY);
  await unmountAll();
  host = await mountApp();
  const click = async (text: string) => act(async () => {
    [...host.querySelectorAll('button')].find(b => b.textContent?.includes(text))!.click();
  });
  await click('Motors & Configuration');
  const longitude = [...host.querySelectorAll('label')].find(l => l.textContent?.startsWith('Longitude'))?.control as HTMLInputElement;
  expect(longitude).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(longitude, '10');
    longitude.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('Results');
  const history = [...host.querySelectorAll('.panel')].find(p => p.querySelector('h2')?.textContent?.startsWith('Saved simulations'))!;
  await act(async () => [...history.querySelectorAll('button')].find(b => b.textContent === 'Show')!.click());
  await act(async () => host.querySelector<HTMLElement>('.motor-row')!.click());
  await click('Show charts');
  await waitFor(() => !!host.querySelector('.chart-panel'), 'replayed charts');
  expect(replay.mock.calls.at(-1)?.[1].simOptions.maxTime).toBe(3600);
  await click('Export flight-data bundle');
  const dialog = host.querySelector('[role=dialog][aria-label="Export flight-data bundle"]')!;
  const comparison = [...dialog.querySelectorAll('p')].find(p => p.textContent?.includes('The design file is the current design'))!;
  expect(comparison.textContent).toContain('Simulation-relevant inputs match the selected run');
  expect(comparison.textContent).toContain("The current design's site longitude differs from the selected run's recorded site");
  expect(comparison.textContent).not.toContain('It matches the selected run');
  // Explaining a site mismatch must not disclose coordinates without consent.
  expect(dialog.textContent).not.toContain('-149.765432');
  await act(async () => dialog.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  vi.mocked(saveFile).mockClear();
  await click('Download ZIP');
  const files = unzipSync(new Uint8Array(await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).arrayBuffer()));
  expect(JSON.parse(strFromU8(files['launch-and-weather.json']!)).launch.longitudeDeg).toBe(longitudeDeg);
  const [header, first] = strFromU8(files['flight-data.csv']!).trim().split('\n');
  const column = header!.split(',').findIndex(h => h.includes('Longitude'));
  expect(column).toBeGreaterThan(-1);
  // Kernel coordinates are converted back to degrees; tolerate roundoff only.
  expect(Number(first!.split(',')[column])).toBeCloseTo(longitudeDeg ?? -80.6, 6);
  expect(JSON.parse(strFromU8(files['manifest.json']!)).changedSince).toEqual([]);
  expect(JSON.parse(strFromU8(files['manifest.json']!))).toMatchObject({
    changedSinceScope: 'simulation-relevant inputs; excludes site longitude and design presentation',
    siteLongitudeComparison: 'different',
  });
  expect(strFromU8(files['design.ork']!)).toContain('<launchlongitude>10</launchlongitude>');
  await act(async () => [...dialog.querySelectorAll('button')].find(b => b.textContent === 'Close')!.click());
  const fullDownload = vi.mocked(downloadBlobWithOutcome);
  fullDownload.mockClear();
  await click('Flight data (.csv)');
  await waitFor(() => fullDownload.mock.calls.length === 1, 'full CSV download');
  expect(replay.mock.calls.at(-1)?.[1].simOptions.maxTime).toBe(3600);
  const fullCsv = await fullDownload.mock.calls[0]![0].text();
  const [fullHeader, fullFirst] = fullCsv.trim().split('\n');
  const fullColumn = fullHeader!.split(',').findIndex(h => h.includes('Longitude'));
  expect(fullColumn).toBeGreaterThan(-1);
  expect.soft(Number(fullFirst!.split(',')[fullColumn])).toBeCloseTo(longitudeDeg ?? -80.6, 6);
  await waitFor(() => ![...host.querySelectorAll('button')].find(b => b.textContent?.includes('Flight data + charts'))!.disabled,
    'full download buttons ready');
  await click('Flight data + charts (.xlsx)');
  await waitFor(() => fullDownload.mock.calls.length === 2, 'full XLSX download');
  const workbook = unzipSync(new Uint8Array(await fullDownload.mock.calls[1]![0].arrayBuffer()));
  const sheet = new DOMParser().parseFromString(strFromU8(workbook['xl/worksheets/sheet1.xml']!), 'application/xml');
  const rows = sheet.querySelectorAll('sheetData row');
  const longitudeHeader = [...rows[0]!.querySelectorAll('c')].find(c => c.textContent?.includes('Longitude'));
  expect(longitudeHeader).toBeDefined();
  const longitudeCell = [...rows[1]!.querySelectorAll('c')].find(c => c.getAttribute('r') === longitudeHeader!.getAttribute('r')!.replace(/1$/, '2'));
  // As with CSV, only degree-conversion roundoff is tolerated.
  expect.soft(Number(longitudeCell?.querySelector('v')?.textContent)).toBeCloseTo(longitudeDeg ?? -80.6, 6);
  expect(localStorage.getItem(RUNS_KEY)).toBe(historyBefore);
}, 60_000);

it('exports the selected saved summary as a local bundle without launching or marking the design saved', async () => {
  prefs(CLASSIC);
  const tree = defaultTree();
  const saved = await simulateDesign({ tree, mountMotors: { [motorMounts(tree)[0]!.id!]: await c6() }, launch: DEFAULT_CONDITIONS,
    measured: { massKg: null, cgM: null }, activeConfigId: null, savedConfigs: [] });
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: {}, launch: DEFAULT_CONDITIONS,
    measured: { massKg: null, cgM: null }, savedAt: 1, appVersion: APP_VERSION }));
  localStorage.setItem(RUNS_KEY, JSON.stringify([{ ...saved.run, id: 'bundle-selected' }]));
  const host = await mountApp();
  await waitFor(() => shownName(host) === tree.name, 'bundle design');
  await act(async () => { [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Results')!.click(); });
  const history = [...host.querySelectorAll('.panel')].find(p => p.querySelector('h2')?.textContent?.startsWith('Saved simulations'))!;
  await act(async () => { [...history.querySelectorAll('button')].find(b => b.textContent === 'Show')!.click(); });
  await act(async () => { host.querySelector<HTMLElement>('.motor-row')!.click(); });
  await waitFor(() => !![...host.querySelectorAll('button')].find(b => b.textContent === 'Export flight-data bundle'), 'bundle entry');
  window.dispatchEvent(new Event('pagehide'));
  const savedBefore = peekSession()?.savedMark;
  const historyBefore = localStorage.getItem(RUNS_KEY);
  vi.mocked(saveFile).mockClear();
  await act(async () => { [...host.querySelectorAll('button')].find(b => b.textContent === 'Export flight-data bundle')!.click(); });
  const dialog = host.querySelector('[role=dialog][aria-label="Export flight-data bundle"]')!;
  expect(dialog).not.toBeNull();
  expect(dialog.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled).toBe(true);
  expect(dialog.textContent).toContain('motors or launch settings');
  await act(async () => dialog.querySelector<HTMLInputElement>('.bundle-coordinate-choice input')!.click());
  await act(async () => { [...dialog.querySelectorAll('button')].find(b => b.textContent === 'Download ZIP')!.click(); });
  const zip = unzipSync(new Uint8Array(await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).arrayBuffer()));
  expect(JSON.parse(strFromU8(zip['run.json']!)).id).toBe('bundle-selected');
  expect(vi.mocked(flyBuiltDesign)).not.toHaveBeenCalled();
  expect(localStorage.getItem(RUNS_KEY)).toBe(historyBefore);
  window.dispatchEvent(new Event('pagehide'));
  expect(peekSession()?.savedMark).toBe(savedBefore);
}, 30000);

it.each(['cosmetic Undo', 'aerodynamic model switch', 'nozzle data settling'])(
  'uses the current bundle replay handle after %s', async change => {
    prefs(CLASSIC);
    const tree = defaultTree();
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, launch: DEFAULT_CONDITIONS,
      mountMotors: { [motorMounts(tree)[0]!.id!]: await c6() }, measured: { massKg: null, cgM: null },
      savedAt: 1, appVersion: APP_VERSION }));
    let revision = 0;
    const listeners = new Set<() => void>();
    if (change === 'nozzle data settling') {
      vi.spyOn(nozzleDb, 'subscribeNozzleDb').mockImplementation(listener => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      });
      vi.spyOn(nozzleDb, 'nozzleDbRevision').mockImplementation(() => revision);
      const lookup = nozzleDb.publishedExitSync;
      vi.spyOn(nozzleDb, 'publishedExitSync').mockImplementation((...args) => revision === 1 ? undefined : lookup(...args));
    }
    const build = vi.spyOn(KERNEL_HANDLES, 'build');
    const replay = vi.spyOn(flightRunner, 'reflyRun');
    const frame = vi.spyOn(globalThis, 'requestAnimationFrame');
    try {
      const host = await mountApp();
      const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === label)!;
      const click = (label: string) => act(async () => button(label).click());
      const dialog = () => host.querySelector('[role=dialog][aria-label="Export flight-data bundle"]');
      const setRevision = (next: number) => act(async () => {
        revision = next;
        for (const listener of listeners) listener();
      });
      await waitFor(() => button('Launch')?.disabled === false, 'Launch enabled');
      await launch(host);
      await waitFor(() => !!writtenRuns()[0]?.windAngleReserve, 'the saved Launch');
      if (change === 'cosmetic Undo') {
        await click('Design');
        const nose = [...host.querySelectorAll('.tree-label')].find(label => label.textContent === 'Nose cone')!;
        await act(async () => nose.closest<HTMLElement>('[role=treeitem]')!.click());
        const name = [...host.querySelectorAll('input')].find(field => field.getAttribute('aria-label') === 'Component name')!;
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Painted nose');
          name.dispatchEvent(new Event('input', { bubbles: true }));
          name.blur();
        });
        expect(host.textContent).toContain('Painted nose');
        await click('Results');
      } else if (change === 'nozzle data settling') {
        await setRevision(1);
        expect(button('Launch').disabled).toBe(true);
      }
      const stale = build.mock.results.at(-1)!.value;
      if (change === 'aerodynamic model switch') {
        let paint: FrameRequestCallback | undefined;
        frame.mockImplementationOnce(callback => { paint = callback; return 0; });
        await click('Export flight-data bundle');
        await waitFor(() => !!paint && !!dialog(), 'scheduled bundle replay');
        await act(async () => {
          prefs(KBF_OFF);
          window.dispatchEvent(new StorageEvent('storage', { key: 'online-openrocket.prefs.v1', storageArea: localStorage }));
        });
        expect(build.mock.results.at(-1)!.value).not.toBe(stale);
        await act(async () => paint!(performance.now()));
      } else {
        let finish!: (value: 'ready') => void;
        const loading = new Promise<'ready'>(resolve => { finish = resolve; });
        const readiness = vi.spyOn(nozzleDb, 'loadNozzleDb').mockReturnValueOnce(loading);
        await click('Export flight-data bundle');
        await waitFor(() => readiness.mock.calls.length > 0, 'bundle waiting on nozzle data');
        expect(dialog()).toBeNull();
        if (change === 'cosmetic Undo') {
          await click('↩ Undo');
        } else {
          await setRevision(2);
          expect(button('Launch').disabled).toBe(false);
        }
        expect(build.mock.results.at(-1)!.value).not.toBe(stale);
        await act(async () => finish('ready'));
      }
      await waitFor(() => dialog()?.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled === false,
        'unchecked bundle ready', 5000);
      const bundleFlights = replay.mock.calls.filter(([, options]) =>
        options.simOptions.launchLatitude === 45 && options.simOptions.launchLongitude === 0);
      expect(bundleFlights).toHaveLength(1);
      expect(bundleFlights[0]![0]).toBe(build.mock.results.at(-1)!.value);
      expect(bundleFlights[0]![1].restore.kbf).toBe(change !== 'aerodynamic model switch');
      expect(dialog()?.textContent).not.toContain('stale engine handle');
      expect(writtenRuns()).toHaveLength(1);
    } finally {
      vi.restoreAllMocks();
    }
  }, 30000);

/** The pad mass that carries 20 g of hardware over `motor` on `tree` with a 100 g Measured dry mass. */
const weighed = (tree: RocketTree, mount: string, motor: Awaited<ReturnType<typeof c6>>) =>
  0.1 + catalogueMotorMass(tree, [[mount, motor]])! + 0.02;

it.each(['history', 'bundle', 'bundle after stamp', 'bundle preparing', 'undo', 'exports after quota failure'])('records Launch while fingerprinting is pending, then updates %s by run id', async target => {
  prefs(CLASSIC);
  const tree = defaultTree();
  const state = { tree, mountMotors: { [motorMounts(tree)[0]!.id!]: await c6() }, launch: DEFAULT_CONDITIONS,
    measured: { massKg: null, cgM: null }, activeConfigId: null, savedConfigs: [] };
  const quota = target === 'exports after quota failure';
  const other = quota ? { ...(await simulateDesign(state)).run, id: 'other-run', rocket: 'Other rocket' } : null;
  localStorage.setItem(SESSION_KEY, JSON.stringify({ ...state, savedAt: 1, appVersion: APP_VERSION }));
  if (other) localStorage.setItem(RUNS_KEY, JSON.stringify([other]));
  const host = await mountApp();
  await waitFor(() => [...host.querySelectorAll('button')].some(b => b.textContent?.trim() === 'Launch' && !b.disabled), 'Launch enabled');
  let finish!: (buffer: ArrayBuffer) => void;
  const ready = new Promise<ArrayBuffer>(resolve => { finish = resolve; });
  const digest = vi.spyOn(crypto.subtle, 'digest').mockReturnValue(ready);
  try {
    await launch(host);
    await waitFor(() => digest.mock.calls.length === 1, 'digest started');
    expect(digest.mock.invocationCallOrder[0]).toBeGreaterThan(vi.mocked(flyBuiltDesign).mock.invocationCallOrder[0]!);
    await waitFor(() => writtenRuns()[0]?.windAngleReserve !== undefined, 'saved reserve while the digest is held');
    expect(writtenRuns()).toHaveLength(quota ? 2 : 1);
    const [run] = writtenRuns();
    expect(run).not.toHaveProperty('designFingerprint');
    window.dispatchEvent(new Event('pagehide'));
    expect(peekSession()?.flownSinceSave).toBe(true);

    const clickBundle = () => act(async () => {
      [...host.querySelectorAll('button')].find(b => b.textContent === 'Export flight-data bundle')!.click();
    });
    const bundle = () => host.querySelector('[role=dialog][aria-label="Export flight-data bundle"]');
    let finishPreparation: (() => void) | undefined;
    if (target === 'bundle preparing') {
      const pending = new Promise<'ready'>(resolve => { finishPreparation = () => resolve('ready'); });
      const readiness = vi.spyOn(nozzleDb, 'loadNozzleDb').mockReturnValueOnce(pending);
      try {
        await clickBundle();
        expect(readiness).toHaveBeenCalledOnce();
        expect(bundle()).toBeNull();
      } finally { readiness.mockRestore(); }
    } else if (target === 'bundle') {
      await clickBundle();
      expect(bundle()).not.toBeNull();
    }
    if (target === 'undo') {
      const history = [...host.querySelectorAll('.panel')].find(p => p.querySelector('h2')?.textContent?.startsWith('Saved simulations'))!;
      await act(async () => [...history.querySelectorAll('button')].find(b => b.textContent === 'Show')!.click());
      await act(async () => history.querySelector<HTMLButtonElement>('button[title="Delete run"]')!.click());
      expect(writtenRuns()).toEqual([]);
    }
    const designFingerprint = 'fp1:' + '02'.repeat(32);
    const storage = localStorage;
    const write = vi.fn((key: string, value: string) => {
      if (key === RUNS_KEY && value.includes(designFingerprint)) throw new DOMException('quota', 'QuotaExceededError');
      storage.setItem(key, value);
    });
    if (quota) vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.getItem(key), setItem: write,
      removeItem: (key: string) => storage.removeItem(key),
    });
    try {
      await act(async () => { finish(new Uint8Array(32).fill(2).buffer); });
    } finally {
      if (quota) vi.stubGlobal('localStorage', storage);
    }
    if (target === 'undo') {
      expect(writtenRuns()).toEqual([]);
      await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label^="Undo: put back run"]')!.click());
    }
    expect(writtenRuns()).toEqual(other ? [run, other] : [{ ...run, designFingerprint }]);
    if (quota) {
      expect(write).toHaveBeenCalledWith(RUNS_KEY, expect.stringContaining(designFingerprint));
      expect(runHistoryWriteFailure()).toBeNull();
    }
    const expectLiveExports = async () => {
      vi.mocked(downloadBlob).mockClear();
      await act(async () => {
        [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Run table (.csv)'))!.click();
      });
      await waitFor(() => vi.mocked(downloadBlob).mock.calls.length === 1, 'live run CSV');
      const downloaded = vi.mocked(downloadBlob).mock.lastCall?.[0];
      expect(await downloaded?.text()).toContain(designFingerprint);
      if (quota) {
        await act(async () => {
          [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Run table (.xlsx)'))!.click();
        });
        await waitFor(() => vi.mocked(downloadBlob).mock.calls.length === 2, 'live run workbook');
        const workbook = vi.mocked(downloadBlob).mock.calls[1]![0];
        const files = unzipSync(new Uint8Array(await workbook.arrayBuffer()));
        expect(strFromU8(files['xl/worksheets/sheet1.xml']!)).toContain(designFingerprint);
      }
    };
    if (target === 'history' || quota) await expectLiveExports();
    if (target === 'bundle after stamp' || quota) await clickBundle();
    if (finishPreparation) await act(async () => finishPreparation?.());
    if (target.startsWith('bundle') || quota) {
      expect(bundle()).not.toBeNull();
      await waitFor(() => !bundle()!.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled, 'bundle replay');
      vi.mocked(saveFile).mockClear();
      await act(async () => {
        [...host.querySelectorAll('button')].find(b => b.textContent === 'Download ZIP')!.click();
      });
      await waitFor(() => vi.mocked(saveFile).mock.calls.length > 0, 'bundle download');
      const zip = vi.mocked(saveFile).mock.calls[0]![0] as Blob;
      const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
      expect(JSON.parse(strFromU8(files['run.json']!))).toMatchObject({ id: run!.id, designFingerprint, sharedAtLatitudeDeg: 45 });
      expect(strFromU8(files['run.csv']!)).toContain(designFingerprint);
    }
    if (other) {
      const history = [...host.querySelectorAll('.panel')].find(p => p.querySelector('h2')?.textContent?.startsWith('Saved simulations'))!;
      const show = [...history.querySelectorAll('button')].find(b => b.textContent === 'Show');
      if (show) await act(async () => show.click());
      const otherRow = [...history.querySelectorAll('tbody tr')].find(row => row.textContent?.includes(other.rocket))!;
      await act(async () => otherRow.querySelector<HTMLButtonElement>('button[title="Delete run"]')!.click());
      expect(writtenRuns()).toEqual([run]);
      await expectLiveExports();

      await waitFor(() => [...host.querySelectorAll('button')].some(b => b.textContent?.trim() === 'Launch' && !b.disabled), 'later Launch enabled');
      digest.mockResolvedValueOnce(new Uint8Array(32).fill(3).buffer);
      await launch(host);
      const nextFingerprint = 'fp1:' + '03'.repeat(32);
      await waitFor(() => writtenRuns()[0]?.designFingerprint === nextFingerprint, 'later Launch fingerprint');
      expect(writtenRuns()).toHaveLength(2);
      expect(writtenRuns()[1]).toEqual(run);
      await expectLiveExports();
    }
  } finally { digest.mockRestore(); }
}, 30000);

it('records the newer catalogue policy in fp1 after Launch flies with the earlier policy', async () => {
  prefs(CLASSIC);
  const tree = defaultTree();
  const motor = withAuto(await c6(), true);
  const row = MOTOR_DB.find(entry => entry.motorId === motor.meta.motorId)!;
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree,
    mountMotors: { [motorMounts(tree)[0]!.id!]: motor }, launch: DEFAULT_CONDITIONS,
    measured: { massKg: null, cgM: null }, savedAt: 1, appVersion: APP_VERSION }));
  const host = await mountApp();
  await waitFor(() => [...host.querySelectorAll('button')].some(b => b.textContent?.trim() === 'Launch' && !b.disabled), 'Launch enabled');
  window.dispatchEvent(new Event('pagehide'));
  const { state } = designStateFromSession(peekSession(), { legacyMaxMotorLengthM: null });
  const initialHash = await flightDesignFingerprint(state);
  const fly = vi.mocked(flyBuiltDesign);
  const real = fly.getMockImplementation()!;
  fly.mockImplementationOnce(async input => {
    const flight = await real(input);
    setCatalogueOverlay({ ...diffCatalogue(MOTOR_DB, MOTOR_DB.map(entry => entry === row ? { ...row, delays: '3' } : entry)),
      baseGenerated: MOTOR_DB_DATE, fetchedAt: '2026-12-12T00:00:00Z', liveCount: MOTOR_DB.length, rejected: [] });
    return flight;
  });
  await launch(host);
  await waitFor(() => !!writtenRuns()[0]?.designFingerprint, 'Launch with deferred fingerprint');
  const [run] = writtenRuns();
  expect(run?.delayResolution?.mounts[0]).toMatchObject({ mode: 'auto', flownDelay: 5 });
  expect(run?.designFingerprint).toMatch(/^fp1:[a-f0-9]{64}$/);
  expect(run?.designFingerprint).toBe(await flightDesignFingerprint(state));
  expect(run?.designFingerprint).not.toBe(initialHash);
}, 30000);

it('persists the Launch flight if the digest rejects', async () => {
  prefs(CLASSIC);
  const tree = defaultTree();
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree,
    mountMotors: { [motorMounts(tree)[0]!.id!]: await c6() }, launch: DEFAULT_CONDITIONS,
    measured: { massKg: null, cgM: null }, savedAt: 1, appVersion: APP_VERSION }));
  const host = await mountApp();
  await waitFor(() => [...host.querySelectorAll('button')].some(b => b.textContent?.trim() === 'Launch' && !b.disabled), 'Launch enabled');
  const digest = vi.spyOn(crypto.subtle, 'digest').mockRejectedValue(new Error('digest failed'));
  try {
    await launch(host);
    await waitFor(() => digest.mock.calls.length === 1, 'digest rejected');
    expect(writtenRuns()).toHaveLength(1);
    expect(writtenRuns()[0]).not.toHaveProperty('designFingerprint');
  } finally { digest.mockRestore(); }
}, 30000);

it('bundle metadata retains the applied weather receipt from Launch in the saved run', async () => {
  prefs(CLASSIC);
  const tree = defaultTree();
  const weather = {
    v: 1, provider: 'open-meteo', endpoint: 'forecast', model: 'best_match',
    place: { label: 'Test site', latitudeDeg: 61.234567, longitudeDeg: -149.765432, method: 'coordinates' },
    grid: { latitudeDeg: 61.2, longitudeDeg: -149.7 }, demElevationM: 100, forAltitudeM: 100,
    timezone: 'America/Anchorage', validUnix: 1700000000, retrievedAt: '2026-10-13T00:00:00Z',
    fetched: { temperatureC: 12, pressureHPa: 1000, windSpeedMs: 4, windGustMs: 7, windFromDeg: 20 },
    applied: { temperatureC: 12 }, before: { temperatureC: null },
  };
  const launchSettings = { ...DEFAULT_CONDITIONS, latitudeDeg: 61.234567, longitudeDeg: -149.765432, temperatureC: 12 };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree,
    mountMotors: { [motorMounts(tree)[0]!.id!]: await c6() }, launch: launchSettings, weather,
    measured: { massKg: null, cgM: null }, savedAt: 1, appVersion: APP_VERSION }));
  const host = await mountApp();
  await waitFor(() => shownName(host) === tree.name, 'weather bundle design');
  await launch(host);
  await waitFor(() => runs() === 1, 'weather receipt saved with run');
  const saved = (JSON.parse(localStorage.getItem(RUNS_KEY)!) as FreshSimRun[])[0]!;
  expect(saved.exportContext?.weather).toEqual(weather);
  expect(saved.exportContext?.launch.latitudeDeg).toBe(61.234567);
  expect(saved.exportContext?.appVersion).toBe(APP_VERSION);
}, 30000);

it.each([
  { batch: true, action: 'Open' }, { batch: true, action: 'Close' }, { batch: false, action: 'Open' },
])('r4-3/r4-4 $action focuses Results and selects desktop predictions for batch=$batch', async ({ batch, action }) => {
  prefs(CLASSIC);
  const tree = defaultTree();
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: {}, launch: DEFAULT_CONDITIONS,
    measured: { massKg: null, cgM: null }, savedAt: 1, appVersion: APP_VERSION,
    activeConfigId: 'current', emptyConfigVersion: 1, configLayers: 1,
    savedConfigs: ['current', 'legacy'].map(id => ({ id, name: id, isDefault: id === 'current', motors: {} })),
    importedDocument: { name: 'Desktop file', storedSimulations: [], desktopPredictions: [
      { name: 'Current config predictions', configId: 'current', data: { maxAltitude: 123 } },
      { name: 'Legacy config predictions', configId: 'legacy', data: { maxAltitude: 987 } },
    ] } }));
  localStorage.setItem('online-openrocket.batch-criteria.v1', JSON.stringify({
    minRodExit: null, minThrustToWeight: null, minApogee: null, maxApogee: null,
  }));
  const run = { id: 'legacy', when: 0, rocket: tree.name, motor: 'E20', manufacturer: 'Acme', motorDiameterMm: 18,
    delayS: 5, maxAltitude: 300, maxVelocity: 60, maxMach: 0.2, maxAcceleration: 120, timeToApogee: 8,
    timeToBurnout: 1.2, timeToRodDeparture: 0.3, rodExitVelocity: 15, thrustToWeightAtRod: 8, launchMass: 0.5,
    rodExitAoa: null, launchCG: null, launchCP: null, launchStaticMarginCal: null, altitudeAtDeployment: null,
    velocityAtDeployment: null, optimumDelayS: 5, batch, flightConfigId: 'legacy', flightConfig: 'legacy',
  } as unknown as FreshSimRun;
  const sweep = vi.spyOn(batchSweep, 'runBatchSweep').mockResolvedValue({ stopped: false, rows: [{
    key: run.id, label: 'E20', combo: false, run,
    entry: { motorId: run.id, manufacturerAbbrev: 'Acme', designation: 'E20' } as never,
  }] });
  try {
    const host = await mountApp();
    await waitFor(() => shownName(host) === tree.name, 'desktop prediction design');
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Motors & Configuration')!.click());
    const opener = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Batch simulate motors'))!;
    await act(async () => { opener.focus(); opener.click(); });
    const dialog = host.querySelector<HTMLElement>('[aria-label="Batch simulate motors"]')!;
    const simulate = dialog.querySelector<HTMLButtonElement>('.launch-btn')!;
    await waitFor(() => !simulate.disabled, 'batch candidates');
    await act(async () => simulate.click());
    await waitFor(() => !!dialog.querySelector('.batch-finished'), 'batch finished');
    await act(async () => {
      const button = [...dialog.querySelectorAll('button')].find(b => action === 'Close' ? b.textContent?.includes('Close') : b.textContent === action)!;
      button.focus(); button.click();
    });
    await waitFor(() => document.activeElement === host.querySelector('.results-column'), 'focus in Results');
    expect(document.activeElement).toBe(host.querySelector('[data-tour="results-panel"]'));
    expect(host.querySelector('[aria-label="Batch simulate motors"]')).toBeNull();
    const panel = host.querySelector('.desktop-predictions')!;
    expect(panel.textContent).toContain(batch ? 'Current config predictions' : 'Legacy config predictions');
    expect(panel.textContent).not.toContain(batch ? 'Legacy config predictions' : 'Current config predictions');
    expect(panel.textContent).toContain(batch ? 'The app (no run shown)' : 'The app (shown run)');
  } finally { sweep.mockRestore(); }
}, 60_000);

it('Dec21:S3c-b13 closes desktop prediction disclosures when opening a different file in Results', async () => {
  const desktopFile = (name: string) => new File([
    `<openrocket version="1.10" creator="OpenRocket 24.12"><rocket><name>${name}</name>
      <subcomponents><stage><name>Stage</name><subcomponents><bodytube><name>Body</name>
      <length>0.3</length><radius>0.025</radius><thickness>0.001</thickness></bodytube>
      </subcomponents></stage></subcomponents></rocket><simulations><simulation status="outdated">
      <name>${name} prediction</name><flightdata maxaltitude="123"/></simulation></simulations></openrocket>`,
  ], `${name}.ork`);
  const host = await mountApp();
  await pick(host, desktopFile('First design'));
  await waitFor(() => shownName(host) === 'First design', 'first desktop design to open');
  await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Results')!.click());
  const prediction = () => host.querySelector<HTMLDetailsElement>('.desktop-predictions details');
  expect(prediction()?.querySelector('summary')?.textContent).toContain('First design prediction');
  prediction()!.open = true;

  await pick(host, desktopFile('Second design'));
  await waitFor(() => prediction()?.querySelector('summary')?.textContent?.includes('Second design prediction') === true,
    'replacement prediction in Results');
  expect(prediction()?.open).toBe(false);
});

it('141/143 opens a saved mixed row in Results and bundles that exact flown loadout', async () => {
  prefs(CLASSIC);
  const tree: RocketTree = { name: 'Bundle cluster', components: [{ type: 'stage', id: 's', children: [
    { type: 'nosecone', id: 'n', length: 0.3, aftRadius: 0.04, thickness: 0.002, shape: 'ogive' },
    { type: 'bodytube', id: 'b', length: 0.9, outerRadius: 0.04, thickness: 0.001, children: [
      { type: 'trapezoidfinset', id: 'f', finCount: 3, rootChord: 0.1, tipChord: 0.05,
        sweep: 0.05, height: 0.06, thickness: 0.003, crossSection: 'rounded' },
      { type: 'innertube', id: 'm', length: 0.35, outerRadius: 0.0095, thickness: 0.0005, motorMount: true, cluster: '4-ring' },
      { type: 'parachute', id: 'p', name: 'Main', diameter: 0.5, deployEvent: 'apogee' },
    ] },
  ] }] };
  // This bundle fixture uses a guide long enough to clear the default rod-exit check.
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: {}, launch: { ...DEFAULT_CONDITIONS, launchRodLengthM: 2 },
    measured: { massKg: null, cgM: null }, savedAt: 1, appVersion: APP_VERSION }));
  localStorage.setItem('online-openrocket.batch-criteria.v1', JSON.stringify({
    minRodExit: null, minThrustToWeight: null, minApogee: null, maxApogee: null, autoDelay: false,
  }));
  const motors = [(await loadCatalogueMotor('Estes', 'B6', 4))!, await c6()];
  const candidates = motors.map((motor, i) => ({
    ...labelMotor(motor.spec.designation, 'Estes', `fixture-bundle-${i}`), diameter: 18,
    delays: String(motor.spec.ejectionDelay),
  }));
  const catalogue = vi.spyOn(catalogueHooks, 'useCatalogue').mockReturnValue(candidates);
  const realSweep = batchSweep.runBatchSweep;
  const sweep = vi.spyOn(batchSweep, 'runBatchSweep').mockImplementation((input, hooks) =>
    realSweep(input, hooks, {
      fetchSpec: async (entry, delay) => ({
        ...motors[candidates.findIndex(row => row.motorId === entry.motorId)]!.spec, ejectionDelay: delay,
      }),
      nozzleFor: async () => null,
    }));
  try {
    const host = await mountApp();
    await waitFor(() => shownName(host) === tree.name, 'mixed batch design');
    const click = async (text: string) => act(async () => {
      [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === text)!.click();
    });
    await click('Motors & Configuration');
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Batch simulate motors'))!.click());
    const dialog = host.querySelector<HTMLElement>('[aria-label="Batch simulate motors"]')!;
    const mixed = [...dialog.querySelectorAll('label')].find(l => l.textContent?.trim() === 'mixed 2+2')!.querySelector('input')!;
    await act(async () => mixed.click());
    const simulate = dialog.querySelector<HTMLButtonElement>('.launch-btn')!;
    await waitFor(() => !simulate.disabled, 'mixed candidates');
    expect(simulate.textContent).toContain('Simulate 3 flights');
    await act(async () => simulate.click());
    await waitFor(() => !!dialog.querySelector('.batch-finished'), 'mixed batch finished');
    const saved = (JSON.parse(localStorage.getItem(RUNS_KEY) ?? '[]') as FreshSimRun[]).find(run => run.motorConfig === 'mixed 2+2');
    expect(saved, dialog.textContent!).toBeDefined();
    const open = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(b =>
      b.textContent === 'Open' && b.closest('tr')!.textContent!.includes(' + '))!;
    expect(open).toBeDefined();
    const label = saved!.motorDisplayName!;
    expect(label).toBeTruthy();
    expect(open.getAttribute('aria-label')).toContain(`Open ${label}`);
    await act(async () => open.click());
    expect(host.querySelector('[aria-label="Batch simulate motors"]')).toBeNull();
    expect(host.querySelector('.workspace-tabs button.active')!.textContent!.trim()).toBe('Results');
    const history = [...host.querySelectorAll('.panel')].find(p => p.querySelector('h2')?.textContent?.startsWith('Saved simulations'))!;
    await act(async () => [...history.querySelectorAll('button')].find(b => b.textContent === 'Show')!.click());
    expect(host.querySelector('.motor-row-picked')!.textContent).toContain(label);
    await click('Export flight-data bundle');
    await waitFor(() => !!host.querySelector('[role="dialog"][aria-label="Export flight-data bundle"]'), 'mixed-run bundle dialog');
    vi.mocked(saveFile).mockClear();
    expect(host.querySelector<HTMLButtonElement>('.flight-bundle button[type=submit]')!.disabled).toBe(true);
    await act(async () => host.querySelector<HTMLInputElement>('.bundle-coordinate-choice input')!.click());
    await click('Download ZIP');
    const zip = unzipSync(new Uint8Array(await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).arrayBuffer()));
    const reportRun = JSON.parse(strFromU8(zip['run.json']!)) as FreshSimRun;
    // Invoke the contents writer for the run App actually handed the bundle dialog.
    const { files } = flightDataBundleContents({ design: { name: tree.name!, tree }, run: reportRun,
      changedSince: null, includeCoordinates: true,
      measurements: { altimeterType: '', apogeeM: null, maxVelocityMs: null, liftoffMassKg: null, notes: '' },
    } as FlightDataBundleInput);
    const bundled = JSON.parse(strFromU8(files['run.json']!)) as FreshSimRun;
    expect(bundled.id).toBe(saved!.id);
    expect(bundled.motorConfig).toBe('mixed 2+2');
    const originalPath = 'mp1:stage[0]/bodytube[0]/innertube[0]';
    expect(bundled.mountPath).toBe(originalPath);
    expect(bundled.designFingerprint).toMatch(/^fp1:[a-f0-9]{64}$/);
    const sweptRuns = JSON.parse(localStorage.getItem(RUNS_KEY) ?? '[]') as FreshSimRun[];
    expect([...new Set(sweptRuns.map(run => run.designFingerprint))]).toEqual([bundled.designFingerprint]);
    expect(bundled.delayResolution!.mounts.map(m => [m.mountPath, m.group, m.motorId, m.count])).toEqual([
      [originalPath, 1, candidates[0]!.motorId, 2],
      [originalPath, 2, candidates[1]!.motorId, 2],
    ]);
    expect(bundled.batchMounts!.map(m => [m.mountPath, m.group, m.count])).toEqual([
      [originalPath, 1, 2], [originalPath, 2, 2],
    ]);
    expect(bundled.motorId).toBe(candidates[0]!.motorId);
    expect(strFromU8(files['run.csv']!)).toContain(bundled.designFingerprint!);
    const identities = new Set(bundled.delayResolution!.mounts.map(m => m.motorIdentity));
    expect(identities.size).toBe(2);
    for (const identity of identities) {
      const motor = candidates.find(m => m.motorId === identity)!;
      expect(bundled.motorSetKey).toContain(`${motor.manufacturerAbbrev}/${motor.designation}`);
    }
    expect(bundled.flightConfigId).toBeUndefined();
    expect(bundled.flightConfig).not.toBe('none');
    expect(strFromU8(files['run.csv']!)).toContain(label);
    expect(bundled.motorDisplayName).toBe(label);
    expect(bundled.motor).toBe(saved!.motor);
  } finally { sweep.mockRestore(); catalogue.mockRestore(); }
}, 60_000);

function bundleWeather() {
  const weather = {
    v: 1, provider: 'open-meteo', endpoint: 'forecast', model: 'best_match',
    place: { label: '61.234567, -149.765432', latitudeDeg: 61.234567, longitudeDeg: -149.765432, method: 'coordinates' },
    grid: { latitudeDeg: 61.2, longitudeDeg: -149.7 }, demElevationM: 100, forAltitudeM: 100,
    timezone: 'America/Anchorage', validUnix: 1700000000, retrievedAt: '2026-10-13T00:00:00Z',
    fetched: { temperatureC: 12, pressureHPa: 1000, windSpeedMs: 4, windGustMs: 7, windFromDeg: 20 },
    applied: { temperatureC: 12, pressureHPa: 1000, windAverage: 4 },
    before: { temperatureC: null, pressureHPa: null, windAverage: 0 },
  };
  const launchSettings = { ...DEFAULT_CONDITIONS, latitudeDeg: 61.234567, longitudeDeg: -149.765432,
    temperatureC: 12, pressureHPa: 1000, windAverage: 4 };
  return { weather, launchSettings };
}

it('exports the matched weather flight bundle without site fields and keeps the saved result intact', async () => {
  prefs(CLASSIC);
  const tree = defaultTree();
  const { weather, launchSettings } = bundleWeather();
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, launch: launchSettings, weather,
    mountMotors: { [motorMounts(tree)[0]!.id!]: await c6() }, measured: { massKg: null, cgM: null },
    savedAt: 1, appVersion: APP_VERSION }));
  const host = await mountApp();
  await waitFor(() => [...host.querySelectorAll('button')].some(b => b.textContent?.trim() === 'Launch' && !b.disabled), 'Launch enabled');
  await launch(host);
  await waitFor(() => !!writtenRuns()[0]?.designFingerprint && !!writtenRuns()[0]?.windAngleReserve, 'saved flight');
  const before = writtenRuns();
  expect(before[0]!.exportContext?.weather).toEqual(weather);
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Export flight-data bundle')!.click());
  const download = () => host.querySelector<HTMLButtonElement>('.flight-bundle button[type=submit]');
  await waitFor(() => download()?.disabled === false, 'weather replay');
  vi.mocked(saveFile).mockClear();
  await act(async () => download()!.click());
  const zip = unzipSync(new Uint8Array(await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).arrayBuffer()));
  const context = JSON.parse(strFromU8(zip['launch-and-weather.json']!));
  expect(context.weather.fetched.windSpeedMs).toBe(4);
  expect(context.weather.place).toBeUndefined();
  expect(context.weather.grid).toBeUndefined();
  expect(context.launch).toMatchObject({ temperatureC: 12, pressureHPa: 1000, windAverage: 4 });
  expect(JSON.parse(strFromU8(zip['manifest.json']!)).weatherCredit.source.href).toBe('https://open-meteo.com/');
  const all = Object.values(zip).map(file => strFromU8(file)).join('\n');
  for (const value of ['61.234567', '-149.765432', String(before[0]!.maxAltitude)]) expect(all.includes(value)).toBe(false);
  expect(writtenRuns()).toEqual(before);
  expect(vi.mocked(flyBuiltDesign)).toHaveBeenCalledOnce();
}, 30_000);

it('bundle metadata retains scalar applied weather through Batch simulate and saved-run export', async () => {
  prefs(CLASSIC);
  // This metadata test deliberately accepts the C6's slow guide departure;
  // the separate Batch verdict tests cover guidance and explicit-minimum rules.
  localStorage.setItem('online-openrocket.batch-criteria.v1', JSON.stringify({ minRodExit: 0, minThrustToWeight: 0 }));
  const tree = defaultTree();
  // Keep this export fixture stable; Batch now rejects the starter's 0.83 cal margin.
  tree.components[0]!.children!.find(n => n.type === 'nosecone')!['overrideMass'] = 0.02;
  const motor = await c6();
  const { weather, launchSettings } = bundleWeather();
  // A swept candidate does not by itself install this motor.
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: {}, launch: launchSettings, weather,
    measured: { massKg: null, cgM: null }, savedAt: 1, appVersion: APP_VERSION }));
  const realSweep = batchSweep.runBatchSweep;
  // One sold variant keeps this wiring test small; the real sweep still expands the row.
  const candidate = { ...labelMotor('C6', 'Estes', 'fixture-weather-c6'), diameter: 18, delays: '5' };
  const sweep = vi.spyOn(batchSweep, 'runBatchSweep').mockImplementation((input, hooks) =>
    realSweep({ ...input, candidates: [candidate] }, hooks,
      { fetchSpec: async (_entry, delay) => ({ ...motor.spec, ejectionDelay: delay }), nozzleFor: async () => null }));
  try {
    const host = await mountApp();
    await waitFor(() => shownName(host) === tree.name, 'batch weather design');
    const click = async (text: string) => act(async () => {
      [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === text)!.click();
    });
    await click('Motors & Configuration');
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Batch simulate motors'))!.click());
    const button = host.querySelector<HTMLButtonElement>('[aria-label="Batch simulate motors"] .launch-btn')!;
    await waitFor(() => !button.disabled, 'batch weather candidates');
    await act(async () => button.click());
    await waitFor(() => !!host.querySelector('[aria-label="Batch simulate motors"] .batch-finished'), 'batch weather finished');
    const flownWeather = (await sweep.mock.results[0]!.value).rows[0]?.run;
    expect(runs(), JSON.stringify({ comments: flownWeather?.comments, warnings: flownWeather?.simWarnings })).toBe(1);
    const saved = (JSON.parse(localStorage.getItem(RUNS_KEY)!) as FreshSimRun[])[0]!;
    expect(saved.batch).toBe(true);
    expect(saved.exportContext?.weather).toEqual(weather);
    expect(saved.exportContext?.launch).toEqual(launchSettings);
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await click('Results');
    const history = [...host.querySelectorAll('.panel')].find(p => p.querySelector('h2')?.textContent?.startsWith('Saved simulations'))!;
    await act(async () => [...history.querySelectorAll('button')].find(b => b.textContent === 'Show')!.click());
    await act(async () => host.querySelector<HTMLElement>('.motor-row')!.click());
    await click('Export flight-data bundle');
    vi.mocked(saveFile).mockClear();
    // The swept motor isn't installed in this design. Only the consented original is available.
    expect(host.querySelector<HTMLButtonElement>('.flight-bundle button[type=submit]')!.disabled).toBe(true);
    expect(host.querySelector('.flight-bundle details')).toBeNull();
    expect(host.querySelector('.flight-bundle')?.textContent).toContain(
      'This is a Batch run. Press Launch and export that run, or include the coordinates.');
    await act(async () => host.querySelector<HTMLInputElement>('.bundle-coordinate-choice input')!.click());
    await click('Download ZIP');
    const zip = unzipSync(new Uint8Array(await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).arrayBuffer()));
    expect(JSON.parse(strFromU8(zip['run.json']!)).id).toBe(saved.id);
    const context = JSON.parse(strFromU8(zip['launch-and-weather.json']!));
    expect(context.weather.fetched.windSpeedMs).toBe(4);
    expect(context.launch).toMatchObject({ temperatureC: 12, pressureHPa: 1000, windAverage: 4 });
    expect(context.launch.latitudeDeg).toBe(launchSettings.latitudeDeg);
    expect(context.weather).toEqual(weather);
    expect(JSON.parse(strFromU8(zip['manifest.json']!)).weatherCredit.source.href).toBe('https://open-meteo.com/');
    expect(vi.mocked(flyBuiltDesign)).not.toHaveBeenCalled();
    expect(runs()).toBe(1);
  } finally {
    sweep.mockRestore();
  }
}, 30_000);

describe('the Launch button and simulateDesign fly a stored design the same', () => {
  it('C1: the starter rocket on a first visit', async () => {
    const { out } = await sessionCase(null, CLASSIC);
    expect(out.run.motor).toBe('C6');
  }, 60000);

  it('C2: a weighed pad mass — the hardware flies', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const m = await c6();
    const { out } = await sessionCase({
      tree, launch: DEFAULT_CONDITIONS, measured: { massKg: 0.1, cgM: null },
      mountMotors: { [mount]: { ...m, padMassKg: weighed(tree, mount, m), padMassWeighedWith: padMassSetKey(tree, { [mount]: m }) } },
    }, CLASSIC);
    expect(out.build.hardware.state).toBe('ok');
  }, 60000);

  /**
   * C3: THE LEGACY PAD MASS THAT MOVES A NUMBER. The sustainer's motor is only
   * an unmatched reference and the booster carries a v0.117 value keyed
   * 'legacy': App's reconcile drops it before any Launch, where a build that
   * skipped it flies the value as hardware under the booster.
   */
  it('C3: a legacy pad mass the file’s primary cannot place — dropped, as App drops it', async () => {
    const base = defaultTree();
    const sustainer = motorMounts(base)[0]!.id!;
    const { tree: staged, newId } = addStage(base);
    const tree = addChild(staged, newId, {
      type: 'bodytube', id: 'boo-bt', name: 'Booster tube', length: 0.1, outerRadius: 0.0124, thickness: 0.0003,
      children: [{ type: 'innertube', id: 'boo-mmt', name: 'Booster MMT', motorMount: true,
        length: 0.07, outerRadius: 0.0095, thickness: 0.0003 } as ComponentNode],
    } as ComponentNode);
    const m = await c6();
    // The reference carries the file's own pad mass as well: the drop strips it
    // there too (padMassReconcile.legacyPadMassWrite's `refs`), and App's
    // write of that is a line of its own in the reconcile effect
    // (verify-step1 finding 4) — compared through `unmatchedRefs`.
    const { app, input, out } = await sessionCase({
      tree, launch: DEFAULT_CONDITIONS, measured: { massKg: 0.1, cgM: null },
      mountMotors: { 'boo-mmt': { ...m, padMassKg: weighed(tree, 'boo-mmt', m), padMassWeighedWith: LEGACY_PAD_MASS_KEY } },
      unmatchedRefs: { [sustainer]: { designation: 'K550', manufacturer: 'AeroTech', diameter: 0.054, length: 0.4, delay: 10, padMassKg: 1.2 } },
    }, CLASSIC);
    // The headless side was handed the value UNSETTLED — else the settle is not tested.
    expect(input.mountMotors['boo-mmt']!.padMassWeighedWith).toBe(LEGACY_PAD_MASS_KEY);
    expect(input.unmatchedRefs![sustainer]!.padMassKg).toBe(1.2);
    expect(app.notice).toContain('could not be placed');
    expect(out.padMassNote?.text).toContain('could not be placed');
    expect('padMassKg' in out.state.mountMotors['boo-mmt']!).toBe(false);
    expect('padMassKg' in app.unmatchedRefs[sustainer]!).toBe(false);
  }, 60000);

  it('C3′: a legacy pad mass that checks out — re-keyed to the set now loaded', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const m = await c6();
    const { input, out } = await sessionCase({
      tree, launch: DEFAULT_CONDITIONS, measured: { massKg: 0.1, cgM: null },
      mountMotors: { [mount]: { ...m, padMassKg: weighed(tree, mount, m), padMassWeighedWith: LEGACY_PAD_MASS_KEY } },
    }, CLASSIC);
    expect(input.mountMotors[mount]!.padMassWeighedWith).toBe(LEGACY_PAD_MASS_KEY);
    expect(out.state.mountMotors[mount]!.padMassWeighedWith).not.toBe(LEGACY_PAD_MASS_KEY);
    expect(out.build.hardware.state).toBe('ok');
  }, 60000);

  it('C3″: a v0.117 session — the pad mass in the Measured box, migrated by the restore', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const m = await c6();
    const { input, out } = await sessionCase({
      tree, launch: DEFAULT_CONDITIONS, measured: { massKg: 0.1, cgM: null, padMassKg: weighed(tree, mount, m) },
      mountMotors: { [mount]: m },
    }, CLASSIC);
    expect(input.mountMotors[mount]!.padMassWeighedWith).toBe(LEGACY_PAD_MASS_KEY);
    expect(out.build.hardware.state).toBe('ok');
  }, 60000);

  it('C4: a pod motor the kernel refused — left out of the flight and the delay vector', async () => {
    const base = defaultTree();
    const body = base.components[0]!.children!.find((n) => n.type === 'bodytube')!;
    const tree = addChild(base, body.id!, {
      type: 'podset', id: 'pods', name: 'Side pods', instanceCount: 2, children: [{
        type: 'bodytube', id: 'pod-bt', name: 'Pod tube', length: 0.1, outerRadius: 0.01, thickness: 0.0005,
        children: [{ type: 'innertube', id: 'pod-mmt', name: 'Pod MMT', motorMount: true,
          length: 0.07, outerRadius: 0.0095, thickness: 0.0003 } as ComponentNode],
      } as ComponentNode],
    } as ComponentNode);
    const core = motorMounts(tree).find((n) => n.id !== 'pod-mmt')!.id!;
    const m = await c6();
    const refused = { ...m,
      spec: { ...m.spec, masses: m.spec.masses.map((x, i, all) => (i === all.length - 1 ? -0.001 : x)) } };
    const { out } = await sessionCase({ tree, launch: DEFAULT_CONDITIONS, mountMotors: { [core]: m, 'pod-mmt': refused } }, CLASSIC);
    expect(out.build.motorFailures).toHaveLength(1);
    expect(out.run.delayResolution?.mounts.map((x) => x.mountId)).toEqual([core]);
  }, 60000);

  it('C5: Auto aero and Auto delay — the probe upgrades it, the delay is re-solved', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const f67 = (await loadCatalogueMotor('AeroTech', 'F67', 6))!;
    const { app, out } = await sessionCase({
      tree, launch: DEFAULT_CONDITIONS, mountMotors: { [mount]: { ...f67, meta: { ...f67.meta, autoDelay: true } } },
    }, AUTO);
    expect(app.upgraded).toBe(true);
    expect(out.run.aeroModel).toBe('auto-supersonic');
    expect(out.run.delayResolution?.probes).toBeGreaterThan(0);
  }, 60000);

  it('C5′: Auto’s SECOND Launch — flown on the supersonic statics the first one switched on', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const f67 = (await loadCatalogueMotor('AeroTech', 'F67', 6))!;
    const { app, out } = await sessionCase({ tree, launch: DEFAULT_CONDITIONS, mountMotors: { [mount]: f67 } }, AUTO,
      { presses: 2, headless: { ...AUTO, autoSupersonic: true } });
    // App flew the second press on the upgraded model — else this is C5 again.
    expect(app.args.derived.effectiveSupersonic).toBe(true);
    expect(out.run.aeroModel).toBe('auto-supersonic');
  }, 90000);

  it('C6: the Supersonic model', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const f67 = (await loadCatalogueMotor('AeroTech', 'F67', 6))!;
    const { app, out } = await sessionCase({ tree, launch: DEFAULT_CONDITIONS, mountMotors: { [mount]: f67 } }, SUPERSONIC);
    expect(app.args.derived.effectiveSupersonic).toBe(true);
    expect(out.run.aeroModel).toBe('supersonic');
  }, 60000);

  it('Hybrid: the Launch button and headless run agree through the Mach band', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const f67 = (await loadCatalogueMotor('AeroTech', 'F67', 6))!;
    const { app, out } = await sessionCase({ tree, launch: DEFAULT_CONDITIONS,
      mountMotors: { [mount]: f67 } }, { ...CLASSIC, aeroMode: 'hybrid' });
    expect(app.args.derived.effectiveSupersonic).toBe(false);
    expect(app.upgraded).toBe(false);
    expect(out.run.aeroModel).toBe('hybrid');
    expect(out.run.rogersKbf).toBe(true);
    expect(out.result.summary.maxMachNumber).toBeGreaterThan(0.9);
  }, 60000);

  /**
   * C7: THE PRIMARY IS NOT THE FIRST MOTOR PICKED (verify-step1 finding 2). A
   * two-stage design whose booster motor is first in record order: the report
   * names the sustainer's motor. Both sides read the primary inside
   * flyBuiltDesign, so the agreement alone cannot see a slip there — the
   * explicit motor names can.
   */
  it('C7: a two-stage design whose booster motor was picked first — the sustainer’s motor is the report’s', async () => {
    const base = defaultTree();
    const sustainer = motorMounts(base)[0]!.id!;
    const { tree: staged, newId } = addStage(base);
    const tree = addChild(staged, newId, {
      type: 'bodytube', id: 'boo-bt', name: 'Booster tube', length: 0.1, outerRadius: 0.0124, thickness: 0.0003,
      children: [{ type: 'innertube', id: 'boo-mmt', name: 'Booster MMT', motorMount: true,
        length: 0.07, outerRadius: 0.0095, thickness: 0.0003 } as ComponentNode],
    } as ComponentNode);
    const b6 = (await loadCatalogueMotor('Estes', 'B6', 0))!;
    const c6m = await c6();
    const { app, out } = await sessionCase({
      tree, launch: DEFAULT_CONDITIONS, mountMotors: { 'boo-mmt': b6, [sustainer]: c6m },
    }, CLASSIC);
    expect(app.args.derived.assigned.map(([id]) => id)).toEqual(['boo-mmt', sustainer]);
    expect(app.out.run.motor).toBe(c6m.spec.designation);
    expect(out.run.motor).toBe(c6m.spec.designation);
    expect(out.run.boosterMotors).toEqual([b6.label]);
  }, 60000);

  it('names a firing clustered mount with a blank restored label in the Launch export', async () => {
    const base = defaultTree();
    const sustainer = motorMounts(base)[0]!.id!;
    const body = base.components[0]!.children!.find(n => n.type === 'bodytube')!;
    const tree = addChild(base, body.id!, {
      type: 'innertube', id: 'blank-mount', motorMount: true, cluster: '4-ring',
      length: 0.07, outerRadius: 0.0095, thickness: 0.0005,
    });
    const motor = testMotor(false, 5);
    const spec = { ...motor.spec, diameter: 0.018, length: 0.065, cgX: 0.0325, masses: [0.025, 0.02, 0.015] };
    const { app } = await sessionCase({
      tree, launch: DEFAULT_CONDITIONS, mountMotors: {
        [sustainer]: { ...motor, spec },
        'blank-mount': { ...motor, spec: { ...spec, ejectionDelay: 0 }, label: ' \u0001 ', meta: { label: ' \u0001 ' } },
      },
    }, CLASSIC);
    expect(app.out.flight.result.events.some(e => e.type === 'IGNITION' && e.motorMountId === 'blank-mount')).toBe(true);
    const { headers, rows } = runsToTable([app.persistedRun]);
    expect(rows[0]![headers.indexOf('Other motors')]).toBe('4× Unknown motor');
  }, 60000);
});

/** A weighed copy of reference.ork whose file motor names the maker of the one that will fly. */
function referenceWith(extra: string): Uint8Array {
  const xml = new TextDecoder().decode(unzipMember(fixture('reference.ork'), '.ork', '.ork'))
    .replace('<manufacturer>custom</manufacturer>', '<manufacturer>Estes</manufacturer>');
  const at = xml.indexOf('<rocket>');
  expect(at).toBeGreaterThan(-1);
  const end = at + '<rocket>'.length;
  return new TextEncoder().encode(`${xml.slice(0, end)}${extra}${xml.slice(end)}`);
}
/** A v0.116-style bare <measuredpadmass> (no configid): opened keyed 'legacy'. */
const referenceWithLegacyPadMass = (kg: number) => referenceWith(`<measuredpadmass>${kg}</measuredpadmass>`);

async function stagedCaseMotor(predicate: (motor: MotorDbEntry) => boolean, stage: string) {
  for (const row of MOTOR_DB) {
    if (row.manufacturerAbbrev === 'AeroTech' && row.type === 'reload' && row.diameter >= 53 && row.diameter <= 54.5
      && delayPolicy(row).soldDelays.some(delay => delay > 0) && predicate(row) && await bundleHasCurve(row.motorId)) return row;
  }
  throw new Error(`The two-stage CDX1 test requires a bundled AeroTech 54 mm reload that fits its ${stage}.`);
}

describe('the Launch button and simulateFile fly an opened file the same', () => {
  // Headless isolation must not change App's own Open/Launch (2026-10-01).
  // Store a real overlay so the mount's restore effect takes the browser path.
  it('F12: App opens and launches with the browser catalogue overlay', async () => {
    const baseline = await simulateFile(fixture('reference.ork'), 'reference.ork');
    const c6 = MOTOR_DB.find((m) => m.manufacturerAbbrev === 'Estes' && m.designation === 'C6')!;
    expect(c6.length).toBe(70);
    localStorage.setItem(OVERLAY_KEY, JSON.stringify({
      ...diffCatalogue(MOTOR_DB, MOTOR_DB.map((m) => m === c6 ? { ...m, length: 71 } : m)),
      baseGenerated: MOTOR_DB_DATE, fetchedAt: '2026-10-01T00:00:00Z', liveCount: MOTOR_DB.length, rejected: [],
    }));
    prefs(CLASSIC);
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await settle(50);
    const markBefore = peekSession()?.savedMark;
    parsed = null;
    await pick(host, new File([fixture('reference.ork') as Uint8Array<ArrayBuffer>], 'reference.ork'));
    await waitFor(() => parsed !== null && shownName(host) === baseline.state.tree.name
      && peekSession()?.savedMark !== markBefore, 'opened reference to be autosaved');
    await settle(100);
    const app = await launchInApp(host);
    const spec = app.args.derived.assigned[0]![1].spec;
    expect(spec.length).toBe(0.071);
    expect(spec.cgX).toBe(0.0355);
    expect(spec).not.toStrictEqual(Object.values(baseline.state.mountMotors)[0]!.spec);
  }, 60000);

  it('F1: a .ork', async () => {
    const { out } = await fileCase(fixture('reference.ork'), 'reference.ork', CLASSIC);
    expect(out.run.motor).toBe('C6');
  }, 60000);

  it('F2: a .ork with two configurations — the active one named on the run', async () => {
    const { out } = await fileCase(fixture('lemiv-motors.ork'), 'lemiv-motors.ork', CLASSIC);
    expect(out.run.flightConfig).toBeDefined();
    expect(out.state.savedConfigs).toHaveLength(2);
  }, 60000);

  it('F3: a .rkt', async () => {
    const { out } = await fileCase(fixture('rocksimTestRocket1.rkt'), 'rocksimTestRocket1.rkt', CLASSIC);
    expect(out.run.motor).toBe('E6');
  }, 60000);

  it('F4: a .CDX1 with two motor mounts', async () => {
    const { out } = await fileCase(fixture('Show-off.CDX1'), 'Show-off.CDX1', CLASSIC);
    // J1: the quarter-A mount does not ignite; name the motor that fired.
    expect(out.run.motor).toBe('A8');
    expect(out.result.events.filter(e => e.type === 'SIM_ABORT')).toEqual([
      expect.objectContaining({ cause: 'DEPLOY_UNDER_THRUST' }),
    ]);
    // RASAero imports the sustainer plugged, but Apogee lists only 2 and 4 s.
    expect(out.run.batchMounts).toContainEqual(expect.objectContaining({
      motor: '1/4A2 (Custom simulation, plugged)', ignition: 'flight-stopped',
    }));
    expect(Object.keys(out.state.mountMotors).length).toBeGreaterThan(1);
  }, 60000);

  const boosterLabel = 'I170G \u2014 Custom (simulation), 0 s';
  it('labels a saved 0 s booster delay as Custom with an owned RMS-54/426 row', () => {
    const row = { ...labelMotor('I170G', 'AeroTech', 'fixture-f5-booster'), type: 'reload', delays: '4,6,8,10' };
    const { spec, ignition } = testMotor(false, 0);
    expect(mountMotorFromDb(row, { ...spec, designation: row.designation }, 0, ignition, {}, [row]).label).toBe(boosterLabel);
  });

  it('Dec21:S5a-g3 names a generic two-stage CDX1 after its file and discloses its booster', async () => {
    const sustainer = await stagedCaseMotor(row => row.length <= 250 && row.totImpulseNs >= 650, 'sustainer');
    const booster = await stagedCaseMotor(row => row.length <= 160 && row.avgThrustN >= 150 && row.totImpulseNs >= 300
      && delayPolicy(row).kind === 'adjustable', 'booster');
    const xml = new TextDecoder().decode(fixture('Complex.Two-Stage.CDX1'))
      .replace(/(?:J90W|J180T) {2}\(AT\)/g, `${sustainer.designation}  (AT)`)
      .replace(/(?:I170G|I215R) {2}\(AT\)/g, `${booster.designation}  (AT)`);
    const { app, out } = await fileCase(new TextEncoder().encode(xml), 'My_Test_Rocket.CDX1', CLASSIC);
    expect(out.run.rocket).toBe('My Test Rocket');
    expect(out.run.motor).toBe(sustainer.designation);
    expect(out.importNote.text).toContain('Applied from simulation 1');
    // The 11 December RMS-54/426 ruling and DLY-r6 make the CDX1's 0 s import a Custom setting.
    const label = `${booster.designation} — Custom (simulation), 0 s`;
    for (const run of [app.out.run, out.run]) {
      expect(run.branches).toEqual([expect.objectContaining({
        name: 'Booster', motorLabel: label, recoveryFitted: false, deployments: [],
      })]);
      expect(run.boosterMotors).toEqual([label]);
      expect(run.comments).toContain('Booster has NO recovery device');
    }
  }, 60000);

  it('F11: a .ork flown with Rogers Kbf off (Extended Barrowman) — stamped as flown', async () => {
    const { app, out } = await fileCase(fixture('reference.ork'), 'reference.ork', KBF_OFF);
    expect(app.out.run.rogersKbf).toBe(false);
    expect(out.run.rogersKbf).toBe(false);
  }, 60000);

  it('F6: a supersonic .CDX1 on Auto aero — upgraded mid-flight', async () => {
    const { app, out } = await fileCase(fixture('Wildman_Mach 2 this one.CDX1'), 'Wildman_Mach 2 this one.CDX1', AUTO);
    expect(app.upgraded).toBe(true);
    expect(out.run.aeroModel).toBe('auto-supersonic');
  }, 60000);

  it('F7: a .CDX1 whose sustainer motor no catalogue has — the reference kept, the booster flown', async () => {
    const xml = new TextDecoder().decode(fixture('Show-off.CDX1'))
      .replace('<SustainerEngine>1/4A2  (AP)</SustainerEngine>', '<SustainerEngine>Z9999  (ZZ)</SustainerEngine>');
    const { out } = await fileCase(new TextEncoder().encode(xml), 'Show-off.CDX1', CLASSIC);
    expect(Object.values(out.state.unmatchedRefs ?? {}).map((r) => r.designation)).toContain('Z9999');
  }, 60000);

  /**
   * F8/F9: A FILE'S LEGACY PAD MASS, OPEN → SETTLE END TO END. A v0.116 .ork
   * carries its pad mass with no configuration id; the open keys it 'legacy',
   * and App's reconcile decides it after the first build. One that checks out
   * is re-keyed and flown; one lighter than the rocket is dropped.
   */
  it('F8: a .ork with a legacy pad mass that checks out — re-keyed and flown', async () => {
    const probe = await simulateFile(referenceWith(''), 'reference.ork');
    const kg = probe.build.info.massEmpty + catalogueMotorMass(probe.state.tree, Object.entries(probe.state.mountMotors))! + 0.005;
    const { out } = await fileCase(referenceWithLegacyPadMass(kg), 'reference.ork', CLASSIC);
    expect(out.plan.snapshot.mountMotors[Object.keys(out.plan.snapshot.mountMotors)[0]!]!.padMassWeighedWith)
      .toBe(LEGACY_PAD_MASS_KEY);
    expect(out.build.hardware.state).toBe('ok');
  }, 60000);

  it('F10: a .ork with a Measured mass and a weighed pad mass — the measured dry mass sets the hardware', async () => {
    const probe = await simulateFile(referenceWith(''), 'reference.ork');
    const dry = probe.build.info.massEmpty * 1.1;
    const kg = dry + catalogueMotorMass(probe.state.tree, Object.entries(probe.state.mountMotors))! + 0.01;
    const { out } = await fileCase(referenceWith(`<measuredmass>${dry}</measuredmass>`
      + `<measuredpadmass configid="${probe.state.activeConfigId}">${kg}</measuredpadmass>`), 'reference.ork', CLASSIC);
    expect(out.state.measured.massKg).toBeCloseTo(dry, 12);
    expect(out.build.hardware).toMatchObject({ state: 'ok', drySource: 'measured' });
  }, 60000);

  it('F9: a .ork with a legacy pad mass lighter than the rocket — dropped', async () => {
    const { app, out } = await fileCase(referenceWithLegacyPadMass(0.001), 'reference.ork', CLASSIC);
    const [record] = Object.values(out.state.mountMotors);
    expect('padMassKg' in record!).toBe(false);
    expect(out.padMassNote?.text).toContain('was not kept');
    expect(app.padMassNote).toStrictEqual(out.padMassNote);
    expect(out.build.hardware.state).not.toBe('ok');
  }, 60000);
});

const corpus = (name: string) => join(CORPUS!, name);

/**
 * Native designs have no importer-seeded ignition defaults. Exercise the actual card and Launch.
 * `own` keeps the card in its default own-setting scope; `others` adds saved configurations.
 */
async function nativeIgnitionCase(staged = false, { own = false, others = () => [], motor = mm => mm }: {
  own?: boolean; others?: (mount: string, mm: MountMotor) => object[]; motor?: (mm: MountMotor) => MountMotor;
} = {}) {
  prefs(CLASSIC);
  const tree = staged ? addStage(defaultTree()).tree : defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  const mm = motor((await loadCatalogueMotor('Estes', 'C6', 5))!);
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [mount]: mm },
    launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null }, configLayers: 1,
    activeConfigId: 'a', detachedOverrides: {}, savedAt: 1, appVersion: APP_VERSION,
    savedConfigs: [{ id: 'a', name: 'Native A', isDefault: true, motors: { [mount]: mm } },
      ...others(mount, mm)] }, (_key, value) => value === Infinity ? 'Infinity' : value));
  const host = await mountApp();
  const click = async (text: string) => act(async () => {
    [...host.querySelectorAll('button')].find(b => b.textContent?.includes(text))!.click();
  });
  await click('Motors & Configuration');
  // CFG-2 (A3): the motor card no longer edits the override implicitly because
  // a configuration is active; these cases choose the override scope first.
  const scopes = [...host.querySelectorAll<HTMLLabelElement>('.mount-card fieldset label')];
  expect(scopes.map(l => l.textContent?.trim())).toEqual([
    "Change the part's own setting — every configuration that uses it", 'Override for “Native A” only']);
  expect(scopes[0]!.querySelector('input')!.checked).toBe(true);
  if (!own) await act(async () => { scopes[1]!.querySelector('input')!.click(); });
  const select = () => host.querySelector<HTMLSelectElement>(`#ignition-${mount}`)!;
  const choose = async (event: string) => act(async () => {
    select().value = event;
    select().dispatchEvent(new Event('change', { bubbles: true }));
  });
  const number = async (selector: string, value: string) => act(async () => {
    const input = host.querySelector<HTMLInputElement>(selector)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });
  const fly = async (event: string, delay: number) => {
    const count = vi.mocked(flyBuiltDesign).mock.calls.length;
    await launch(host);
    await waitFor(() => vi.mocked(flyBuiltDesign).mock.calls.length === count + 1, 'Launch input');
    await act(async () => { await vi.mocked(flyBuiltDesign).mock.results[count]!.value; });
    expect(vi.mocked(flyBuiltDesign).mock.calls[count]![0].derived.assigned[0]![1].ignition)
      .toEqual({ event, delay });
    await click('Motors & Configuration');
  };
  return { host, mount, click, select, choose, number, fly };
}

it('r6 Plugged tooltip describes the recovery assembly and alternate electronic triggers', async () => {
  const { host } = await nativeIgnitionCase(false, { motor: mm => ({
    ...mm, spec: { ...mm.spec, ejectionDelay: Infinity }, meta: { ...mm.meta, autoDelay: false },
  }) });
  const label = [...host.querySelectorAll('label')].find(l => l.textContent?.trim() === 'plugged')!;
  expect(label.querySelector<HTMLInputElement>('input')!.checked).toBe(true);
  expect(label.title).toContain("another motor's charge in the same recovery assembly or it will not deploy");
  expect(label.title).toContain('apogee or altitude electronics');
}, 30000);

it('r5 Auto with a plugged provisional delay does not claim the charge is disabled on the mount card', async () => {
  const { host } = await nativeIgnitionCase(false, { motor: mm => ({
    ...mm, spec: { ...mm.spec, ejectionDelay: Infinity },
    meta: { ...mm.meta, autoDelay: true, availableDelays: [Infinity] },
  }) });
  const box = (name: string) => [...host.querySelectorAll('label')].find(l => l.textContent?.trim() === name)!
    .querySelector<HTMLInputElement>('input')!;
  expect(box('auto (optimal)').checked).toBe(true);
  expect(box('plugged').checked).toBe(false);
  const delay = host.querySelector<HTMLSelectElement>('select[aria-label^="Ejection delay for"]')!;
  expect(delay.selectedOptions[0]?.textContent).toBe('Auto (optimal)');
  // Selecting Plugged explicitly removes the simulated charge and turns Auto off.
  await act(async () => { box('plugged').click(); });
  expect(box('plugged').checked).toBe(true);
  expect(box('auto (optimal)').checked).toBe(false);
  await act(async () => { box('auto (optimal)').click(); });
  expect(box('auto (optimal)').checked).toBe(true);
  expect(box('plugged').checked).toBe(false);
}, 30000);

it('FC-4 fixup native staged ignition save and reopen retain default and override', async () => {
  const { host, click, choose, number } = await nativeIgnitionCase(true);
  await choose('launch');
  await number('[aria-label^="Ignition delay for"]', '2');
  await click('Save As / Export');
  await click('Save .ork');
  await settle(50);
  const xml = await (vi.mocked(saveFile).mock.calls.at(-1)![0] as Blob).text();
  expect(xml).toContain('<ignitionconfiguration');
  const reader = await vi.importActual<typeof import('./services/orkFile.js')>('./services/orkFile.js');
  const reopened = reader.importOrk(xml);
  const id = Object.keys(reopened.tree.ignitionDefaults!)[0]!;
  expect(reopened.tree.ignitionDefaults![id]).toEqual({ event: 'automatic', delay: 0 });
  expect(reopened.configs.find(c => c.id === 'a')!.ignitions![id]).toEqual({ event: 'launch', delay: 2 });
  parsed = null;
  await pick(host, new File([xml], 'native.ork'));
  await waitFor(() => parsed !== null && motorMounts(parsed.tree).map(m => m.id!).every(
    openedId => peekSession()?.tree.ignitionDefaults?.[openedId] !== undefined), 'reopened defaults to be autosaved');
  const openedId = Object.keys(peekSession()!.tree.ignitionDefaults!)[0]!;
  expect(peekSession()!.tree.ignitionDefaults![openedId]).toEqual({ event: 'automatic', delay: 0 });
  expect(peekSession()!.savedConfigs!.find(c => c.id === 'a')!.ignitions![openedId]).toEqual({ event: 'launch', delay: 2 });
  expect(host.textContent).toContain('Ignition: overridden here — Launch + delay (timer), delay 2 s');
}, 30000);

it.each(['auto', 'plugged', 'delay'])('FC-4 fixup native ignition survives %s control and undo redo', async control => {
  const { host, click, choose, number, select, fly } = await nativeIgnitionCase();
  await choose('launch');
  await number('[aria-label^="Ignition delay for"]', '2');
  if (control === 'delay') {
    const picker = host.querySelector<HTMLSelectElement>('select[aria-label^="Ejection delay for"]')!;
    await act(async () => { picker.value = 'custom'; picker.dispatchEvent(new Event('change', { bubbles: true })); });
    await number('[aria-label^="Custom delay (s)"]', '4');
  } else await act(async () => {
    [...host.querySelectorAll('label')].find(l => l.textContent?.trim().startsWith(control))!
      .querySelector<HTMLInputElement>('input')!.click();
  });
  await click('Undo');
  await click('Undo');
  expect(select().value).toBe('automatic');
  await fly('automatic', 0);
  await click('Redo');
  await click('Redo');
  expect(select().value).toBe('launch');
  await fly('launch', 2);
}, 30000);

it('CFG-2 own-scope ignition edit on a native design freezes another configuration\'s own record, in one Undo step', async () => {
  // Review of CFG-2: with no shared ignition default yet, B's own motor record
  // lights differently from A's. An own-setting edit on A's card establishes the
  // default; B must keep flying its record (frozen as an override), A gains none.
  const native = { event: 'launch', delay: 1 };
  const { host, mount, click, choose } = await nativeIgnitionCase(false, { own: true,
    others: (id, mm) => [{ id: 'b', name: 'Native B', isDefault: false, motors: { [id]: { ...mm, ignition: native } } }] });
  await choose('never');
  window.dispatchEvent(new Event('pagehide'));
  const edited = peekSession()!;
  expect(edited.tree.ignitionDefaults![mount]).toEqual({ event: 'never', delay: 0 });
  const [a, b] = edited.savedConfigs!;
  expect(a!.ignitions?.[mount]).toBeUndefined();
  expect(b!.ignitions?.[mount]).toEqual(native);
  expect(resolveFlightState(edited.tree, edited.savedConfigs!, 'b', {}, b!.motors).mountMotors[mount]!.ignition)
    .toEqual(native);
  await click('Undo');
  window.dispatchEvent(new Event('pagehide'));
  const undone = peekSession()!;
  expect(undone.tree.ignitionDefaults?.[mount]).toBeUndefined();
  expect(undone.savedConfigs!.map(c => c.ignitions?.[mount])).toEqual([undefined, undefined]);
  // One step: nothing older is left to undo.
  expect([...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('Undo'))!.disabled).toBe(true);
}, 30000);

it('FC-4 fixup Delete keeps override history in the detached working layer', async () => {
  const { host, click, choose, number, select, fly } = await nativeIgnitionCase();
  await choose('launch');
  await number('[aria-label^="Ignition delay for"]', '2');
  await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label^="Delete Native A"]')!.click(); });
  await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label^="Confirm delete Native A"]')!.click(); });
  expect(host.textContent).toContain('Ignition: overridden here');
  expect(host.textContent).toContain('Override in the working settings only');
  await click('Undo');
  await click('Undo');
  expect(select().value).toBe('automatic');
  await fly('automatic', 0);
  await click('Redo');
  await click('Redo');
  expect(select().value).toBe('launch');
  expect(host.textContent).toContain('Ignition: overridden here');
  expect(host.textContent).toContain('Override in the working settings only');
  await fly('launch', 2);
  window.dispatchEvent(new Event('pagehide'));
  expect(peekSession()!.activeConfigId).toBeNull();
  expect(peekSession()!.savedConfigs).toEqual([]);
}, 30000);

it('FC-4 fixup None preserves history for the saved owner while keeping working overrides clear', async () => {
  const { host, mount, click, choose, number } = await nativeIgnitionCase();
  await choose('launch');
  await number('[aria-label^="Ignition delay for"]', '2');
  await click('Unload');
  for (const action of ['Undo', 'Undo', 'Redo', 'Redo']) await click(action);
  window.dispatchEvent(new Event('pagehide'));
  const redone = peekSession()!;
  expect(redone.activeConfigId).toBeNull();
  expect(redone.mountMotors).toEqual({});
  expect(redone.detachedOverrides).toEqual({});
  expect(redone.savedConfigs![0]!.ignitions![mount]).toEqual({ event: 'launch', delay: 2 });
  expect(host.querySelector(`#ignition-${mount}`)).toBeNull();
  await click('Undo');
  await click('Undo');
  window.dispatchEvent(new Event('pagehide'));
  const undone = peekSession()!;
  expect(undone.savedConfigs![0]!.ignitions?.[mount]).toBeUndefined();
  expect(undone.detachedOverrides).toEqual({});
  expect(undone.mountMotors).toEqual({});
  const loaded = undone.savedConfigs![0]!;
  expect(resolveFlightState(undone.tree, undone.savedConfigs!, 'a', {}, loaded.motors).mountMotors[mount]!.ignition)
    .toEqual({ event: 'automatic', delay: 0 });
}, 30000);

it.skipIf(!CORPUS || !existsSync(corpus('atestani files/LEM-1-2026_2.ork')))('FC-5 LEM banners, expanded notice, Reset kernel input, Undo, Use everywhere and equal edit', async () => {
  prefs(CLASSIC);
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, units: { altitude: 'ft', distance: 'km' } }));
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  await pick(host, new File([readFileSync(corpus('atestani files/LEM-1-2026_2.ork'))], 'LEM-1-2026_2.ork'));
  await waitFor(() => peekSession()?.activeConfigId === '365b8430-de05-45ee-a421-5142de1fd1ae', 'LEM open');
  const click = async (text: string) => act(async () => {
    [...host.querySelectorAll('button')].find(b => b.textContent?.includes(text))!.click();
  });
  const flat = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap(n => [n, ...flat(n.children ?? [])]);
  const chutes = flat(peekSession()!.tree.components).filter(n => n.type === 'parachute');
  const configLabel = savedConfigLabel(peekSession()!.savedConfigs!.find(c => c.id === peekSession()!.activeConfigId)!, peekSession()!.tree);
  expect(chutes).toHaveLength(2);
  const bar = host.querySelector('.notice-bar')!;
  expect(bar.classList.contains('expanded')).toBe(true);
  expect(bar.textContent).toContain('Parachute (×2)');
  for (const chute of chutes) expect(bar.textContent).toContain(chute.name);
  expect(bar.textContent).toContain(`Flight configuration “${configLabel}”`);
  expect(bar.textContent).toContain(`Opened “${configLabel}”`);
  expect(bar.textContent).toContain('Motor ejection charge');
  expect(bar.textContent).toContain('300 ft');
  expect(bar.textContent).toContain('The Recovery section on Motors & Configuration shows both');
  // NOTES-2 (D7 §4): the override note is the open's first line, and Caution.
  const firstLine = bar.querySelector('.notice-group .notice-line')!;
  expect(firstLine.classList.contains('message-caution')).toBe(true);
  expect(firstLine.textContent).toContain('Parachute (×2)');
  await click('Design');
  // CFG-3 (ruling D2a): Design shows both settings read-only; the row on
  // Motors & Configuration edits them.
  for (const [index, chute] of chutes.entries()) {
    const sameNameIndex = chutes.slice(0, index).filter(n => n.name === chute.name).length;
    await act(async () => { [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')].filter(r => r.querySelector('.tree-label')?.textContent === chute.name)[sameNameIndex]!.click(); });
    const block = host.querySelector('[role="group"][aria-label="Deployment"]')!;
    expect(block.textContent).toContain('Own setting: Altitude (descending), 300 ft');
    expect(block.textContent).toContain(`In “${configLabel}”: overridden — Motor ejection charge`);
    expect(host.querySelector('[aria-label^="Deploy altitude"]')).toBeNull();
  }
  const selected = chutes[1]!;
  await click('Motors & Configuration');
  const row = () => host.querySelector<HTMLElement>(`[id="cfg-part-${selected.id!}"]`)!;
  const banner = () => (row().textContent!.includes('This configuration: overridden') ? row() : null);
  expect(banner()?.textContent).toContain('Motor ejection charge');
  expect(row().textContent).toContain('Own setting: Altitude (descending), 300 ft');
  const inRow = async (text: string) => act(async () => {
    [...row().querySelectorAll('button')].find(b => b.textContent?.includes(text))!.click();
  });
  await inRow('Reset to own setting');
  expect(banner()).toBeNull();
  // Launch's captured input is the real kernel build input, not a resolver-only assertion.
  await launch(host);
  await waitFor(() => vi.mocked(flyBuiltDesign).mock.calls.length > 0, 'Reset Launch input');
  await waitFor(() => runs() > 0, 'Reset flight');
  const args = vi.mocked(flyBuiltDesign).mock.calls.at(-1)![0];
  expect(findNode(args.tree, selected.id!)).toMatchObject({ deployEvent: 'altitude', deployAltitude: 91.44 });
  await click('Motors & Configuration');
  await click('↩ Undo');
  expect(banner()).not.toBeNull();
  await inRow('Edit…');
  await inRow('Use the override everywhere');
  expect(banner()).toBeNull();
  await settle(450);
  expect(findNode(peekSession()!.tree, selected.id!)!['deployEvent']).toBe('ejection');
  for (const config of peekSession()!.savedConfigs!) expect(config.deployments?.[selected.id!]).toBeUndefined();
  expect(peekSession()!.detachedOverrides?.deployments?.[selected.id!]).toBeUndefined();
  await click('↩ Undo');
  expect(banner()).not.toBeNull();
  expect(row().textContent).toContain('Own setting: Altitude (descending), 300 ft');
  const altitude = row().querySelector<HTMLInputElement>('input[aria-label$=" deploy altitude (ft)"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(altitude, '300');
    altitude.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const event = row().querySelector<HTMLSelectElement>('select')!;
  await act(async () => { event.value = 'altitude'; event.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(banner()).toBeNull();
  await settle(450);
  expect(peekSession()!.savedConfigs!.find(c => c.id === peekSession()!.activeConfigId)!.deployments?.[selected.id!]).toBeUndefined();
}, 60000);

it.skipIf(!CORPUS || !existsSync(corpus('atestani files/LEM-1-2026_2.ork')))('FC-4 LEM file: panels show 300 ft; Launch and file API fly ejection; Save keeps both layers', async () => {
  const bytes = new Uint8Array(readFileSync(corpus('atestani files/LEM-1-2026_2.ork')));
  let xml = '';
  const { app, out } = await fileCase(bytes, 'LEM-1-2026_2.ork', CLASSIC, async host => {
    const defaults = peekSession()!.tree;
    const flat = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap(n => [n, ...flat(n.children ?? [])]);
    const chutes = flat(defaults.components).filter(n => n.type === 'parachute');
    expect(chutes).toHaveLength(2);
    for (const [index, chute] of chutes.entries()) {
      expect(chute).toMatchObject({ deployEvent: 'altitude', deployAltitude: 91.44 });
      const rows = [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')];
      const sameNameIndex = chutes.slice(0, index).filter(n => n.name === chute.name).length;
      const row = rows.filter(r => r.querySelector('.tree-label')?.textContent === chute.name)[sameNameIndex]!;
      await act(async () => { row.click(); });
      // CFG-3 (ruling D2a): Design shows the own setting read-only. The tester's
      // file is SI internally; this panel's current distance unit is ft.
      expect(host.querySelector('input[aria-label^="Deploy altitude"]')).toBeNull();
      expect(host.querySelector('[role="group"][aria-label="Deployment"]')!.textContent)
        .toContain('Own setting: Altitude (descending), 300 ft');
    }
    const click = async (text: string) => act(async () => {
      [...host.querySelectorAll('button')].find(b => b.textContent?.includes(text))!.click();
    });
    await click('Save As / Export');
    await click('Save .ork');
    await settle(50);
    xml = await (vi.mocked(saveFile).mock.calls.at(-1)![0] as Blob).text();
  }, true);
  const flat = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap(n => [n, ...flat(n.children ?? [])]);
  expect(flat(app.args.tree.components).filter(n => n.type === 'parachute').map(n => n['deployEvent']))
    .toEqual(['ejection', 'ejection']);
  const events = out.result.events;
  const charge = events.find(e => e.type === 'EJECTION_CHARGE')!;
  const deployed = events.filter(e => e.type === 'RECOVERY_DEVICE_DEPLOYMENT');
  expect(charge).toBeDefined();
  expect(deployed.length).toBeGreaterThan(0);
  // The zero-delay overrides deploy with the motor charge, within one event step.
  for (const event of deployed) expect(Math.abs(event.time - charge.time)).toBeLessThan(0.05);
  const reader = await vi.importActual<typeof import('./services/orkFile.js')>('./services/orkFile.js');
  const reopened = reader.importOrk(xml);
  expect(flat(reopened.tree.components).filter(n => n.type === 'parachute').map(n => n['deployAltitude']))
    .toEqual([91.44, 91.44]);
  expect(Object.values(reopened.configs.find(c => c.id === '365b8430-de05-45ee-a421-5142de1fd1ae')!.deployments!))
    .toEqual([{ deployEvent: 'ejection', deployAltitude: 200, deployDelay: 0 }, { deployEvent: 'ejection', deployAltitude: 200, deployDelay: 0 }]);
}, 60000);
describe('the Launch button and simulateFile fly a real design the same (local corpus)', () => {
  it.skipIf(!CORPUS || !existsSync(corpus('LEM-M2B.ork')))('K1: LEM-M2B.ork, seven configurations', async () => {
    const { out } = await fileCase(new Uint8Array(readFileSync(corpus('LEM-M2B.ork'))), 'LEM-M2B.ork', CLASSIC);
    expect(out.run.flightConfig).toBeDefined();
  }, 60000);

  it.skipIf(!CORPUS || !existsSync(corpus('4in WM Extreme.rkt')))('K2: 4in WM Extreme.rkt, another simulation re-picked', async () => {
    await fileCase(new Uint8Array(readFileSync(corpus('4in WM Extreme.rkt'))), '4in WM Extreme.rkt', CLASSIC);
  }, 60000);

  it.skipIf(!CORPUS || !existsSync(corpus('WM_4_Extreme.CDX1')))('K3: WM_4_Extreme.CDX1, a RASAero export', async () => {
    await fileCase(new Uint8Array(readFileSync(corpus('WM_4_Extreme.CDX1'))), 'WM_4_Extreme.CDX1', CLASSIC);
  }, 60000);

  it.skipIf(!CORPUS || !existsSync(corpus('WM_4_Extreme.ork')))('K4: WM_4_Extreme.ork on Auto aero', async () => {
    const { app } = await fileCase(new Uint8Array(readFileSync(corpus('WM_4_Extreme.ork'))), 'WM_4_Extreme.ork', AUTO);
    expect(app.upgraded).toBe(true);
  }, 60000);
});


it.skipIf(!CORPUS || !existsSync(corpus('atestani files/LEM-1-2026_2.ork')))('LW real LEM import warns below every launch site and Show focuses its parachute row on Motors & Configuration', async () => {
  prefs(CLASSIC);
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, units: { altitude: 'ft', distance: 'km' } }));
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  const click = async (text: string) => act(async () => {
    [...host.querySelectorAll('button')].find(b => b.textContent?.includes(text))!.click();
  });
  const assertWarnings = (expected: number, present: boolean) => {
    const launches = [...host.querySelectorAll<HTMLButtonElement>('button.launch-btn')];
    expect(launches).toHaveLength(expected);
    for (const launch of launches) {
      const id = launch.getAttribute('aria-describedby');
      if (!present) {
        expect(id).toBeNull();
        expect(launch.nextElementSibling?.classList.contains('launch-override-warning')).not.toBe(true);
        continue;
      }
      expect(id).toBeTruthy();
      const description = document.getElementById(id!)!;
      expect(description).not.toBeNull();
      expect(launch.nextElementSibling).toBe(description.closest('.launch-override-warning'));
      expect(description.parentElement?.classList.contains('launch-override-callout')).toBe(true);
      expect(description.textContent).toContain('[4× F67-9C]');
      expect(description.textContent).toContain('2 parachutes');
      expect(description.textContent).toContain('Motor ejection charge');
      expect(description.textContent).toContain('300 ft');
      expect(description.textContent).not.toContain('(Parachute and Parachute)');
      expect(description.textContent).not.toContain('stored altitude');
      expect(description.textContent).not.toContain('delay 0 s');
      if (launch.classList.contains('vitals-launch')) {
        const warning = description.closest('.launch-override-warning')!;
        expect(warning.parentElement?.classList.contains('vitals-strip')).toBe(true);
        expect(warning.querySelector('.launch-override-short')?.textContent).toBe('Flight configuration “[4× F67-9C]” overrides 2 parachutes — they deploy at Motor ejection charge.');
      }
    }
  };
  // All three ordinary Launch sites inherit no warning with default inputs.
  assertWarnings(1, false);
  await click('Motors & Configuration');
  assertWarnings(2, false);
  await click('Fly');
  assertWarnings(1, false);
  await click('Design');
  await pick(host, new File([readFileSync(corpus('atestani files/LEM-1-2026_2.ork'))], 'LEM-1-2026_2.ork'));
  await waitFor(() => peekSession()?.activeConfigId === '365b8430-de05-45ee-a421-5142de1fd1ae', 'LEM open');
  await click('Design');
  assertWarnings(1, true);
  const compact = host.querySelector('#launch-override-vitals')!;
  expect(compact.classList.contains('sr-only')).toBe(true);
  await click('Results');
  assertWarnings(1, true);
  await click('Motors & Configuration');
  assertWarnings(2, true);
  await click('Batch simulate motors');
  await waitFor(() => !!host.querySelector('#launch-override-batch'), 'Batch warning');
  assertWarnings(3, true);
  // CFG-2: Show lands on the first overridden parachute's row and focuses its Edit… button.
  const flat = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap(n => [n, ...flat(n.children ?? [])]);
  const firstChute = flat(peekSession()!.tree.components).find(n => n.type === 'parachute')!;
  const expectShown = () => {
    const row = host.querySelector(`[id="cfg-part-${firstChute.id!}"]`)!;
    expect(row).not.toBeNull();
    expect(document.activeElement).toBe(row.querySelector('.config-part-actions button'));
    expect(document.activeElement?.textContent).toBe('Edit…');
    expect(row.textContent).toContain('This configuration: overridden — Motor ejection charge');
    expect(host.querySelector('.motors-layout')).not.toBeNull();
  };
  await act(async () => host.querySelector<HTMLButtonElement>('#launch-override-batch')!.parentElement!.querySelector('button')!.click());
  expect(host.querySelector('#launch-override-batch')).toBeNull();
  expectShown();
  await click('Fly');
  assertWarnings(1, true);
  await act(async () => host.querySelector<HTMLButtonElement>('#launch-override-fly')!.parentElement!.querySelector('button')!.click());
  expectShown();
}, 60000);

it.skipIf(!CORPUS || !existsSync(corpus('atestani files/LEM-1-2026_2.ork')))('CFG-2 LEM rows show both chutes overridden; one bulk reset flies both at 300 ft and undoes in one step', async () => {
  prefs(CLASSIC);
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, units: { altitude: 'ft', distance: 'km' } }));
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  await pick(host, new File([readFileSync(corpus('atestani files/LEM-1-2026_2.ork'))], 'LEM-1-2026_2.ork'));
  await waitFor(() => peekSession()?.activeConfigId === '365b8430-de05-45ee-a421-5142de1fd1ae', 'LEM open');
  const click = async (text: string) => act(async () => {
    [...host.querySelectorAll('button')].find(b => b.textContent?.includes(text))!.click();
  });
  const flat = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap(n => [n, ...flat(n.children ?? [])]);
  const chutes = flat(peekSession()!.tree.components).filter(n => n.type === 'parachute');
  expect(chutes).toHaveLength(2);
  await click('Motors & Configuration');
  const row = (id: string) => host.querySelector(`[id="cfg-part-${id}"]`)!;
  const bulk = 'Reset all recovery overrides in this configuration';
  for (const chute of chutes) {
    expect(row(chute.id!).textContent).toContain('Own setting: Altitude (descending), 300 ft');
    expect(row(chute.id!).textContent).toContain('This configuration: overridden — Motor ejection charge');
  }
  await click(bulk);
  for (const chute of chutes) {
    expect(row(chute.id!).textContent).toContain('This configuration: uses own setting');
    expect(row(chute.id!).textContent).not.toContain('Reset to own setting');
  }
  expect([...host.querySelectorAll('button')].some(b => b.textContent === bulk)).toBe(false);
  expect(host.querySelector('.config-panel')!.textContent).not.toContain('parachute');
  await settle(450);
  const state = peekSession()!;
  const active = state.savedConfigs!.find(c => c.id === state.activeConfigId)!;
  for (const chute of chutes) expect(active.deployments?.[chute.id!]).toBeUndefined();
  // The real kernel input, not only the resolver: both deploy at 91.44 m (300 ft).
  await launch(host);
  await waitFor(() => vi.mocked(flyBuiltDesign).mock.calls.length > 0, 'bulk-reset Launch input');
  await waitFor(() => runs() > 0, 'bulk-reset flight');
  const args = vi.mocked(flyBuiltDesign).mock.calls.at(-1)![0];
  for (const chute of chutes) expect(findNode(args.tree, chute.id!)).toMatchObject({ deployEvent: 'altitude', deployAltitude: 91.44 });
  await click('Motors & Configuration');
  const undo = () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('↩ Undo'))!;
  expect(undo().disabled).toBe(false);
  await click('↩ Undo');
  for (const chute of chutes) expect(row(chute.id!).textContent).toContain('This configuration: overridden — Motor ejection charge');
  // The reset was the only step since the file opened: one Undo took all of it back.
  expect(undo().disabled).toBe(true);
}, 60000);

it.each([
  { reduced: false, loaded: true, pristine: true },
  { reduced: true, loaded: true, pristine: true },
  { reduced: false, loaded: false, pristine: true },
  { reduced: false, loaded: true, pristine: false },
  { reduced: true, loaded: false, pristine: false },
])('RES-1 Fly Change scrolls the primary mount card and focuses its motor control (reduced motion $reduced, motor loaded $loaded, starter rocket $pristine)', async ({ reduced, loaded, pristine }) => {
  prefs(CLASSIC);
  const tree = pristine ? defaultTree() : { ...defaultTree(), name: 'Not the starter' };
  const mount = motorMounts(tree)[0]!.id!;
  const mm = (await loadCatalogueMotor('Estes', 'C6', 5))!;
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: loaded ? { [mount]: mm } : {},
    launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null }, savedAt: 1,
    appVersion: APP_VERSION, configLayers: 1, activeConfigId: null, savedConfigs: [] }));
  const matchMedia = window.matchMedia.bind(window);
  const media = vi.spyOn(window, 'matchMedia').mockImplementation(query => {
    const result = matchMedia(query);
    if (query === '(prefers-reduced-motion: reduce)') Object.defineProperty(result, 'matches', { value: reduced });
    return result;
  });
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
  try {
    const host = await mountApp();
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Fly')!.click());
    const chooser = host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!;
    expect(chooser.selectedOptions[0]!.textContent).toBe(loaded ? 'Working settings (not saved)' : 'None (no motors)');
    scroll.mockClear();
    await act(async () => host.querySelector<HTMLButtonElement>('.fly-motor')!.click());
    const card = document.getElementById(`cfg-mount-${mount}`)!;
    expect(card).not.toBeNull();
    expect(scroll.mock.contexts.at(-1)).toBe(card);
    expect(scroll).toHaveBeenCalledWith({ block: 'center', behavior: reduced ? 'instant' : 'smooth' });
    // The EXACT control that changes the motor: Quick picks on the starter
    // rocket, the Browse button otherwise — never Remove, never the length box.
    const focused = document.activeElement as HTMLElement;
    expect(focused.id).toBe(`cfg-mount-${mount}-motor`);
    expect(card.contains(focused)).toBe(true);
    if (pristine) {
      expect(focused.tagName).toBe('SELECT');
      expect(card.querySelector(`label[for="cfg-mount-${mount}-motor"]`)?.textContent).toBe('Quick picks');
    } else {
      expect(focused.tagName).toBe('BUTTON');
      expect(focused.textContent).toContain('Browse motors');
    }
    const remove = card.querySelector('button[aria-label^="Remove "]');
    expect(remove !== null).toBe(loaded);
    expect(focused).not.toBe(remove);
  } finally {
    scroll.mockRestore();
    media.mockRestore();
  }
}, 30_000);

it.each([false, true])('LW4 ignition Show scrolls the affected card and focuses Ignition (reduced motion %s)', async reduced => {
  prefs(CLASSIC);
  const original = defaultTree();
  const firstMount = motorMounts(original)[0]!;
  const mount = 'second-mount';
  const body = original.components[0]!.children!.find(n => n.type === 'bodytube')!;
  const tree = addChild(original, body.id!, { ...firstMount, id: mount, name: 'Second motor mount' });
  const mm = (await loadCatalogueMotor('Estes', 'C6', 5))!;
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree: { ...tree, ignitionDefaults: { [mount]: mm.ignition } },
    mountMotors: { [firstMount.id!]: mm, [mount]: mm }, launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null },
    savedAt: 1, appVersion: APP_VERSION, configLayers: 1, activeConfigId: null, savedConfigs: [],
    detachedOverrides: { ignitions: { [mount]: { event: 'never', delay: 0 } } } }));
  const matchMedia = window.matchMedia.bind(window);
  const media = vi.spyOn(window, 'matchMedia').mockImplementation(query => {
    const result = matchMedia(query);
    if (query === '(prefers-reduced-motion: reduce)') Object.defineProperty(result, 'matches', { value: reduced });
    return result;
  });
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
  try {
    const host = await mountApp();
    await waitFor(() => !!host.querySelector('#launch-override-vitals'), 'ignition warning');
    // First opens the tab; second works while already on Motors & Configuration.
    for (let i = 0; i < 2; i++) {
      scroll.mockClear();
      const show = host.querySelector('#launch-override-vitals')!.parentElement!.querySelector<HTMLButtonElement>('button')!;
      show.focus();
      await act(async () => show.click());
      const ignition = host.querySelector<HTMLSelectElement>(`[id="ignition-${mount}"]`)!;
      expect(document.activeElement).toBe(ignition);
      expect(ignition.value).toBe('never');
      expect(scroll).toHaveBeenCalledWith({ block: 'center', behavior: reduced ? 'instant' : 'smooth' });
      expect(scroll.mock.contexts.at(-1)).toBe(ignition.closest('.mount-card'));
    }
  } finally {
    scroll.mockRestore();
    media.mockRestore();
  }
}, 30000);

it('LW ignition Show reaches the motor editor; Batch includes candidate ignition', async () => {
  prefs(CLASSIC);
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  const mm = (await loadCatalogueMotor('Estes', 'C6', 5))!;
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree: { ...tree, ignitionDefaults: { [mount]: mm.ignition } },
    mountMotors: { [mount]: mm }, launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null },
    savedAt: 1, appVersion: APP_VERSION, configLayers: 1, activeConfigId: null, savedConfigs: [],
    detachedOverrides: { ignitions: { [mount]: { event: 'never', delay: 0 } } } }));
  const host = await mountApp();
  await waitFor(() => !!host.querySelector('#launch-override-vitals'), 'ignition warning');
  expect(host.querySelector('#launch-override-vitals')!.textContent).toContain('detached working settings');
  expect(host.querySelector('#launch-override-vitals')!.textContent).toContain('it does not ignite');
  await act(async () => host.querySelector('#launch-override-vitals')!.parentElement!.querySelector<HTMLButtonElement>('button')!.click());
  expect(host.querySelector<HTMLSelectElement>(`[id="ignition-${mount}"]`)?.value).toBe('never');
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Batch simulate motors'))!.click());
  await waitFor(() => !!host.querySelector('[aria-label="Batch simulate motors"]'), 'Batch dialog');
  expect(host.querySelector('#launch-override-batch')?.textContent).toContain('it does not ignite');
  const batchLaunch = host.querySelector('[aria-label="Batch simulate motors"] .launch-btn')!;
  expect(batchLaunch.getAttribute('aria-describedby')).toBe('launch-override-batch');
}, 30000);

it.each([false, true])('J23-N dual-deploy agrees with headless before/after Motors (visited %s)', async visited => {
  const data = new Uint8Array(readFileSync(join(repoRoot(), 'packages/app/src/data/examples/dual-deploy.ork')));
  const result = await fileCase(data, 'dual-deploy.ork', CLASSIC, async host => {
    if (visited) await act(async () => [...host.querySelectorAll('button')]
      .find(b => b.textContent?.trim() === 'Motors & Configuration')!.click());
    await settle(100);
    window.dispatchEvent(new Event('pagehide'));
    const stored = peekSession()!;
    expect(stored.tree.components.every(s => s['nozzleExitDiameter'] === undefined)).toBe(true);
    const saved = exportOrk({ name: stored.tree.name ?? 'dual-deploy', tree: stored.tree });
    const xml = saved;
    expect(xml).not.toContain('<nozzleexitdiameter>');
    if (visited) expect(host.querySelector('[data-nozzle="published"]')?.textContent).toContain('Automatic:');
  });
  expect(result.out.run.nozzleStages).toHaveLength(1);
  expect(result.out.state.tree.components.every(s => s['nozzleExitDiameter'] === undefined)).toBe(true);
}, 60000);
