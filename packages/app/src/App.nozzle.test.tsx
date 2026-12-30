// @vitest-environment happy-dom
import { flushTestAutosave } from './appTestAutosave.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ComponentProps } from 'react';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { App } from './App.js';
import { HISTORY_COALESCE_MS } from './hooks/useTreeHistory.js';
import { DEFAULT_CONDITIONS } from './components/LaunchPanel.js';
import type { MountMotor } from './model/design.js';
import { PrefsProvider } from './prefs/PrefsContext.js';
import { fmtSi } from './prefs/units.js';
import { loadCatalogueMotor } from './services/motorMatch.js';
import { MOTOR_DB } from './services/motorDb.js';
import { defaultDelay } from './services/thrustcurve.js';
import { exportOrk, importOrk } from './services/orkFile.js';
import { autosavedDesignFile } from './services/autosaveBackup.js';
import { designFingerprint } from './services/dirtyState.js';
import { decodeShareFragment } from './services/shareLink.js';
import { exportCdx1 } from './services/rasaeroFile.js';
import type { SaveOutcome } from './services/saveFile.js';
import { saveFile } from './services/saveFile.js';
import type { SessionState } from './services/session.js';
import * as sessionService from './services/session.js';
import { PHYSICS_REVISION, runMatchesDesign, type SimRun } from './services/simReport.js';
import { loadNozzleDb, nozzleForMotorId, publishedExitSync, resetNozzleDbCache } from './services/nozzleDb.js';
import { buildDesign } from './services/buildDesign.js';
import { flightDesignFingerprint } from './services/designFingerprint.js';
import * as batchSweep from './services/batchSweep.js';
import { reflyRun } from './services/flightRunner.js';
import type { MotorPicker } from './components/MotorPicker.js';
import type { DragPanel } from './components/DragPanel.js';
import type { FlightCharts } from './components/FlightCharts.js';
import type { SimHistory } from './components/SimResults.js';
import type { BatchSimulate } from './components/BatchSimulate.js';
import { addChild, addStage, defaultTree, findNode, findParent, motorMounts } from './tree/treeModel.js';
import { APP_VERSION } from './version.js';
import { addExMotors, deleteExMotor, exToMotorSpec, parseEng } from './services/exMotors.js';
import { nozzleData } from './services/nozzleData.js';
import { engineTree } from './tree/treeModel.js';

/**
 * WHAT App HANDS THE NOZZLE RULES (audit 2026-09-22, row 477). Each rule is a
 * unit tested by behaviour where it lives — the follow hook's seed and
 * `restoring` (useNozzleFollow.test.tsx, nozzleWiring.test.ts), the report's
 * pressure-thrust sentence and the stored-run stamp (simReport.test.ts), the
 * .ork flight-data guard (orkFlightData.test.ts) — and each needs App to hand
 * it the right thing. nozzleWiring.test.ts held those hand-offs as string
 * matches over App.tsx; here App is mounted and each is driven to what the
 * user sees: the nozzle field, the launch report, "Show the last saved
 * flight" and what Save .ork writes.
 *
 * The harness is App.render.test.tsx's (the real TeaVM kernel, the bundled
 * catalogue, fetch stubbed to fail as offline), with the file writer stubbed so
 * no download happens and the .ork writer passed through to read what a Save
 * wrote.
 */
vi.mock('./services/saveFile.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/saveFile.js')>();
  return {
    ...real,
    saveFile: vi.fn(async (_data: BlobPart, o: { suggestedName: string }): Promise<SaveOutcome> =>
      ({ kind: 'downloaded', name: o.suggestedName })),
  };
});
vi.mock('./services/orkFile.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/orkFile.js')>();
  return { ...real, exportOrk: vi.fn(real.exportOrk) };
});
vi.mock('./services/rasaeroFile.js', async importOriginal => {
  const real = await importOriginal<typeof import('./services/rasaeroFile.js')>();
  return { ...real, exportCdx1: vi.fn(real.exportCdx1) };
});

// Capture the real component callbacks to test their own refusal boundaries,
// including a stale caller that bypasses the disabled/absent button.
let pickerProps: ComponentProps<typeof MotorPicker>;
const pickersByMount = new Map<string, ComponentProps<typeof MotorPicker>>();
let batchProps: ComponentProps<typeof BatchSimulate>;
vi.mock('./components/BatchSimulate.js', async importOriginal => {
  const real = await importOriginal<typeof import('./components/BatchSimulate.js')>();
  return { ...real, BatchSimulate: (props: ComponentProps<typeof BatchSimulate>) => {
    batchProps = props;
    return createElement(real.BatchSimulate, props);
  } };
});
vi.mock('./components/MotorPicker.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./components/MotorPicker.js')>();
  return { ...real, MotorPicker: (props: ComponentProps<typeof MotorPicker>) => {
    pickerProps = props;
    if (props.primaryControlId) pickersByMount.set(props.primaryControlId, props);
    return createElement(real.MotorPicker, props);
  } };
});
let chartProps: ComponentProps<typeof FlightCharts>;
let historyProps: ComponentProps<typeof SimHistory>;
let dragProps: ComponentProps<typeof DragPanel> | undefined;
vi.mock('./components/DragPanel.js', async importOriginal => {
  const real = await importOriginal<typeof import('./components/DragPanel.js')>();
  return { ...real, DragPanel: (props: ComponentProps<typeof DragPanel>) => {
    dragProps = props;
    return createElement(real.DragPanel, props);
  } };
});
vi.mock('./components/FlightCharts.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./components/FlightCharts.js')>();
  return { ...real, FlightCharts: (props: ComponentProps<typeof FlightCharts>) => {
    chartProps = props;
    return createElement(real.FlightCharts, props);
  } };
});
vi.mock('./components/SimResults.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./components/SimResults.js')>();
  return { ...real, SimHistory: (props: ComponentProps<typeof SimHistory>) => {
    historyProps = props;
    return createElement(real.SimHistory, props);
  } };
});
vi.mock('./services/buildDesign.js', async importOriginal => {
  const real = await importOriginal<typeof import('./services/buildDesign.js')>();
  return { ...real, buildDesign: vi.fn(real.buildDesign) };
});
vi.mock('./services/designFingerprint.js', async importOriginal => {
  const real = await importOriginal<typeof import('./services/designFingerprint.js')>();
  return { ...real, flightDesignFingerprint: vi.fn(real.flightDesignFingerprint) };
});
vi.mock('./services/flightRunner.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/flightRunner.js')>();
  return { ...real, reflyRun: vi.fn(real.reflyRun) };
});

vi.mock('./services/nozzleDb.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/nozzleDb.js')>();
  return { ...real, nozzleForMotorId: vi.fn(real.nozzleForMotorId), loadNozzleDb: vi.fn(real.loadNozzleDb),
    publishedExitSync: vi.fn(real.publishedExitSync) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// happy-dom has no canvas (the same stand-in App.session.test.tsx uses).
const ctx2d = new Proxy({}, {
  get: (_t, prop) => (prop === 'measureText' ? () => ({ width: 0 }) : () => undefined),
});
HTMLCanvasElement.prototype.getContext = (() => ctx2d) as unknown as HTMLCanvasElement['getContext'];
class NoPath { moveTo() {} lineTo() {} closePath() {} rect() {} arc() {} addPath() {} }
(globalThis as unknown as { Path2D: unknown }).Path2D ??= NoPath;

const here = dirname(fileURLToPath(import.meta.url));
const SESSION_KEY = 'online-openrocket.session.v1';
const RUNS_KEY = 'online-openrocket.sim-runs.v1';

let mounted: { root: Root; host: HTMLElement }[] = [];

async function settle(ms = 0): Promise<void> {
  await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
}

async function waitFor(pred: () => boolean, what: string, timeoutMs = 8000): Promise<void> {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await settle(50);
  }
}

async function mountApp(): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  mounted.push({ root, host });
  await act(async () => { root.render(<PrefsProvider><App /></PrefsProvider>); });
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

function button(host: ParentNode, text: string): HTMLButtonElement {
  const b = [...host.querySelectorAll('button')].find((x) => x.textContent?.includes(text));
  if (!b) throw new Error(`no button "${text}"`);
  return b;
}

async function fileAction(host: HTMLElement, label: string): Promise<void> {
  await act(async () => button(host, 'Save As / Export').click());
  await act(async () => button(host.querySelector('.file-menu')!, label).click());
}

function input(host: HTMLElement, ariaLabelStart: string): HTMLInputElement {
  const el = [...host.querySelectorAll('input')]
    .find((i) => i.getAttribute('aria-label')?.startsWith(ariaLabelStart));
  if (!el) throw new Error(`no input "${ariaLabelStart}"`);
  return el;
}

/** Native setter + input event — how React sees a real keystroke. */
async function type(el: HTMLInputElement, text: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** Native setter + change event, for a <select>. */
async function choose(el: HTMLSelectElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

/** A workspace tab, pressed. */
async function openTab(host: HTMLElement, name: 'Design' | 'Motors & Configuration' | 'Results'): Promise<void> {
  const b = [...host.querySelectorAll<HTMLButtonElement>('.workspace-tabs button')]
    .find((x) => x.textContent?.trim() === name);
  if (!b) throw new Error(`no tab "${name}"`);
  await act(async () => { b.click(); });
}

const openConfigOverview = (host: HTMLElement) => act(async () => {
  const details = host.querySelector<HTMLDetailsElement>('.config-overview')!;
  details.open = true;
  details.dispatchEvent(new Event('toggle'));
});

const shownName = (host: HTMLElement) => host.querySelector('.vitals-item-name .vitals-value')?.textContent;
const storedSession = (): SessionState => JSON.parse(localStorage.getItem(SESSION_KEY)!) as SessionState;
const storedRuns = () => JSON.parse(localStorage.getItem(RUNS_KEY) ?? '[]') as SimRun[];

it.each([0.008, undefined])('J23N r5 same-id EX reimport preserves typed 12 mm from %s', async exitDiameterM => {
  const ex = { ...parseEng('G100 18 70 5 0.01 0.025 Home\n0 0\n0.1 100\n1 0\n')[0]!, exitDiameterM };
  addExMotors([ex]);
  const tree = withNozzle(defaultTree(), 0.012);
  const mount = motorMounts(tree)[0]!.id!;
  const motor: MountMotor = { spec: exToMotorSpec(ex, 5), label: 'G100', meta: { label: 'G100', exMotorId: ex.motorId },
    ignition: { event: 'automatic', delay: 0 } };
  seedSession(tree, { [mount]: motor });
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  await act(async () => { addExMotors([{ ...ex, exitDiameterM: 0.009 }]); });
  await settle(20);
  expect(input(host, 'Nozzle exit diameter for Sustainer').value).toBe('12');
  expect(host.textContent).not.toContain('Cleared —');
  await launch(host);
  expect(vi.mocked(buildDesign).mock.calls.at(-1)![0].tree.components[0]!.nozzleExitDiameter).toBe(0.012);
  window.dispatchEvent(new Event('pagehide'));
  expect(storedSession().tree.components[0]!.nozzleExitDiameter).toBe(0.012);
}, 30000);

it('S13a-9-2 and S7e-1 keep the typed exit through re-import and clear it on explicit same-ID load', async () => {
  const ex = parseEng('G100 18 70 5 0.01 0.025 Home\n0 0\n0.1 100\n1 0\n')[0]!;
  addExMotors([ex]);
  const tree = withNozzle(defaultTree(), 0.012);
  const mount = motorMounts(tree)[0]!.id!;
  const meta = { label: 'G100', exMotorId: ex.motorId };
  seedSession(tree, { [mount]: { spec: exToMotorSpec(ex, 5), label: 'G100', meta, ignition: { event: 'automatic', delay: 0 } } });
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  const replacement = { ...ex, length: 85 };
  await act(async () => { addExMotors([replacement]); });
  expect(input(host, 'Nozzle exit diameter for Sustainer').value).toBe('12');
  await act(async () => { button(host, 'Replace with library definition').click(); });
  const load = button(host, 'Load motor');
  expect(load.disabled).toBe(false);
  await act(async () => { load.click(); });
  await waitFor(() => input(host, 'Nozzle exit diameter for Sustainer').value === '', 'cleared typed exit');
  expect(host.textContent).toContain('Cleared');
}, 30_000);

it('S3a-b1 automatic EX uses the mounted exit after re-import and deletion', async () => {
  const ex = { ...parseEng('G100 18 70 5 0.01 0.025 Home\n0 0\n0.1 100\n1 0\n')[0]!, exitDiameterM: 0.008 };
  addExMotors([ex]);
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  seedSession(tree, { [mount]: { spec: exToMotorSpec(ex, 5), label: 'G100', meta: { label: 'G100', exMotorId: ex.motorId }, ignition: { event: 'automatic', delay: 0 } } });
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  await act(async () => { addExMotors([{ ...ex, exitDiameterM: 0.009 }]); });
  await settle(20);
  expect(host.querySelector('[data-nozzle="published"]')?.textContent).toContain('8 mm');
  expect(vi.mocked(buildDesign).mock.calls.at(-1)![0].tree.components[0]!.nozzleExitDiameter).toBe(0.008);
  await act(async () => { deleteExMotor(ex.motorId); });
  await settle(20);
  expect(host.querySelector('[data-nozzle="published"]')?.textContent).toContain('8 mm');
  expect(vi.mocked(buildDesign).mock.calls.at(-1)![0].tree.components[0]!.nozzleExitDiameter).toBe(0.008);
  await act(async () => button(host, 'Batch simulate motors').click());
  await waitFor(() => !!host.querySelector('[aria-label="Batch simulate motors"]'), 'Batch');
  expect(batchProps.tree.components[0]!.nozzleExitDiameter).toBeUndefined();
  expect(batchProps).not.toHaveProperty('nozzleFor');
}, 30000);

it.each(['0.289', '0.290'])('J23-EX saves, restores and shares a v%s mounted definition while the replacement is in the library', async appVersion => {
  vi.mocked(saveFile).mockClear();
  const ex = { ...parseEng('G100 18 70 5 0.01 0.025 Home\n0 0\n0.1 100\n1 0\n')[0]!, exitDiameterM: 0.008 };
  const replacement = { ...ex, length: 80, totalWeightG: 30, exitDiameterM: 0.009 };
  addExMotors([ex]);
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  seedSession(tree, { [mount]: { spec: exToMotorSpec(ex, 5), label: 'G100',
    meta: { label: 'G100', exMotorId: ex.motorId }, ignition: { event: 'automatic', delay: 0 } } }, { appVersion });
  let host = await mountApp();
  await launch(host);
  const [saved] = storedRuns();
  await act(async () => { addExMotors([replacement]); });
  const writeText = vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined);
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const check = (xml: string) => {
    const reopened = importOrk(xml);
    const [archived] = reopened.embeddedExMotors ?? [];
    expect(archived, reopened.notes.join('\n')).toMatchObject({
      length: ex.length, totalWeightG: ex.totalWeightG, exitDiameterM: ex.exitDiameterM, samples: ex.samples,
    });
  };
  try {
    await fileAction(host, 'Save .ork');
    await waitFor(() => vi.mocked(saveFile).mock.calls.some(([, opts]) => opts.suggestedName.endsWith('.ork')), 'saved ORK');
    const [data] = vi.mocked(saveFile).mock.calls.findLast(([, opts]) => opts.suggestedName.endsWith('.ork'))!;
    check(await (data as Blob).text());
    check(autosavedDesignFile()!.data);
    await unmountAll();
    host = await mountApp();
    await openTab(host, 'Results');
    expect(runMatchesDesign(saved!, historyProps.provenance!, { includeSeriesRevisions: false })).toBe(true);
    await openTab(host, 'Motors & Configuration');
    expect(host.querySelector('[data-nozzle="published"]')?.textContent).toContain('8 mm');
    expect(button(host, 'Replace with library definition')).toBeDefined();
    await fileAction(host, 'Copy share link');
    await waitFor(() => writeText.mock.calls.length === 1, 'copied link');
    check(await decodeShareFragment(new URL(writeText.mock.calls[0]![0]).hash));
  } finally {
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
}, 30000);

it('J23N r3 CDX1 loss preview names an automatic booster nozzle whose EX engine cannot export', async () => {
  const ex = { ...parseEng('G100 18 70 5 0.01 0.025 Home\n0 0\n0.1 100\n1 0\n')[0]!, exitDiameterM: 0.008 };
  addExMotors([ex]);
  const tree = defaultTree();
  tree.components.push({ type: 'stage', id: 'booster', name: 'EX Booster', children: [
    { type: 'bodytube', id: 'booster-mount', length: 0.4, outerRadius: 0.02, thickness: 0.001, motorMount: true },
  ] });
  const motor: MountMotor = { spec: exToMotorSpec(ex, 5), label: 'G100', meta: { label: 'G100', exMotorId: ex.motorId },
    ignition: { event: 'automatic', delay: 0 } };
  seedSession(tree, { 'booster-mount': motor });
  const host = await mountApp();
  await act(async () => button(host, 'Save As / Export').click());
  await act(async () => button(host.querySelector('.file-menu')!, 'Save .CDX1').click());
  await waitFor(() => host.textContent!.includes('Save .CDX1 anyway'), 'CDX1 loss preview');
  // J23N r7: a blank booster gets ONE line, the reopen-OFF note; 'not kept' is for a typed exit.
  expect(host.textContent).toContain('EX Booster: .CDX1 writes 0 (OFF) for this stage because it has no exported engine, so any automatic exit is lost and the stage reopens with nozzle effects off.');
  expect(host.textContent).not.toContain('Booster nozzle “EX Booster” is not kept');
});

/** Launch pressed, and the flight it records saved. */
async function launch(host: HTMLElement): Promise<void> {
  const before = storedRuns().length;
  await act(async () => {
    [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Launch')!.click();
  });
  await waitFor(() => storedRuns().length > before, 'the flight to be saved');
  await settle(0);
}

/** `t` with a nozzle exit of `m` metres on stage `stage` (0 = the sustainer). */
const withNozzle = (t: RocketTree, m: number, stage = 0): RocketTree => ({
  ...t,
  components: t.components.map((st, i) => (i === stage ? { ...st, nozzleExitDiameter: m } as ComponentNode : st)),
});

/** A stored session holding `tree` with `motors` on it, written as the autosave writes one. */
function seedSession(tree: RocketTree, motors: Record<string, MountMotor>, over: object = {}): void {
  localStorage.setItem(SESSION_KEY, JSON.stringify({
    tree, mountMotors: motors, launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(), ...over,
  }));
}

const c6 = async () => (await loadCatalogueMotor('Estes', 'C6', 5))!;

const nozzleTestMotor = (motorId: string, label: string): MountMotor => ({
  label,
  spec: exToMotorSpec(parseEng('Test18 18 70 5 0.01 0.025 Home\n0 0\n0.1 100\n1 0\n')[0]!, 5),
  meta: { label, motorId },
  ignition: { event: 'automatic', delay: 0 },
});

beforeEach(() => {
  localStorage.clear();
  pickersByMount.clear();
  dragProps = undefined;
  localStorage.setItem('online-openrocket.workspace.v1', 'design');
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true }));
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline (test)'); }));
  vi.mocked(exportOrk).mockClear();
  vi.mocked(exportCdx1).mockClear();
  vi.mocked(reflyRun).mockClear();
  vi.mocked(flightDesignFingerprint).mockClear();
});

afterEach(async () => {
  await unmountAll();
  flushTestAutosave();
  vi.unstubAllGlobals();
});

it.each(['unmatched', 'mounted', 'mismatch'] as const)('OR2611-EXIT-1 loads through the browser over a %s motor', async source => {
  const ex = parseEng('J33N 18 70 5 0.01 0.025 AeroTech\n0 0\n0.1 100\n1 0\n')[0]!;
  const maker = source === 'mismatch' ? 'Kuhns' : 'AT';
  addExMotors([{ ...ex, realManufacturer: maker }]);
  const tree = defaultTree();
  const id = motorMounts(tree)[0]!.id!;
  const ref = { designation: ex.designation, manufacturer: ex.realManufacturer, diameter: 0.018, length: 0.07,
    delay: 5, statedNozzleExitM: 0.00734, ...(source === 'mismatch' ? { padMassKg: 0.15 } : {}) };
  if (source === 'mounted') {
    const fileMotor = { ...ex, source: 'rse' as const, origin: 'design-file' as const, motorId: 'ex:file-fixture' };
    seedSession(tree, { [id]: { label: ex.designation, spec: exToMotorSpec(fileMotor, 5),
      meta: { label: ex.designation, manufacturer: 'EX', exMotorId: fileMotor.motorId, motorId: fileMotor.motorId,
        statedNozzleExitM: ref.statedNozzleExitM }, ignition: { event: 'automatic', delay: 0 } } });
  } else {
    seedSession(tree, {}, { unmatchedRefs: { [id]: ref } });
  }
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  await act(async () => button(host, 'Browse motors / import EX').click());
  const browser = host.querySelector<HTMLElement>('[aria-label="Motor database"]')!;
  expect(browser).not.toBeNull();
  await type(input(browser, 'Search motor designation'), ex.designation);
  const motorRow = () => [...browser.querySelectorAll<HTMLTableRowElement>('tbody tr')]
    .find(row => row.cells[0]?.textContent === ex.designation && row.cells[1]?.textContent === `${maker} (EX)`);
  await waitFor(() => !!motorRow(), 'the hand-loaded motor in the browser');
  await act(async () => motorRow()!.click());
  await act(async () => button(browser, 'Load motor').click());
  await waitFor(() => !host.querySelector('[aria-label="Motor database"]'), 'the motor browser to close');
  const shownExit = host.querySelector('[data-nozzle="published"]');
  if (source === 'mismatch') {
    expect(shownExit).toBeNull();
    const caution = host.querySelector('[aria-label="Notices"] .notice-item.notice-warn .notice-text')?.textContent;
    expect(caution).toContain('The file states a nozzle exit of 7.34 mm (0.289 in) for the AeroTech J33N.');
    expect(caution).toContain('Re-weigh with Kuhns J33N');
  } else {
    const automatic = shownExit?.textContent ?? '';
    expect(automatic).toContain('7.34 mm');
    expect(automatic).toContain('stated in the design file');
  }
}, 30000);

it('round 2 #6 uses each destination exit when loading the same motor into other mounts', async () => {
  const ex = parseEng('J33N 18 70 5 0.01 0.025 AeroTech\n0 0\n0.1 100\n1 0\n')[0]!;
  addExMotors([ex]);
  const base = defaultTree();
  const source = motorMounts(base)[0]!;
  const parent = findParent(base, source.id!);
  if (!parent || parent === 'stage') throw new Error('Expected a body tube around the fixture mount');
  const tree = addChild(addChild(base, parent.id!, { ...source, id: 'other-exit', name: 'Other exit' }),
    parent.id!, { ...source, id: 'empty-mount', name: 'Empty mount' });
  const ref = { designation: ex.designation, manufacturer: ex.realManufacturer, diameter: 0.018, length: 0.07, delay: 5 };
  seedSession(tree, {}, { unmatchedRefs: {
    [source.id!]: { ...ref, statedNozzleExitM: 0.00734 },
    'other-exit': { ...ref, statedNozzleExitM: 0.009 },
  } });
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  await act(async () => button(host, 'Browse motors / import EX').click());
  const browser = host.querySelector<HTMLElement>('[aria-label="Motor database"]')!;
  await type(input(browser, 'Search motor designation'), ex.designation);
  const row = () => [...browser.querySelectorAll<HTMLTableRowElement>('tbody tr')].find(r => r.textContent?.includes(ex.designation));
  await waitFor(() => !!row(), 'the library motor');
  await act(async () => row()!.click());
  await act(async () => button(browser, 'Load motor').click());
  await waitFor(() => [...host.querySelectorAll('button')].some(b => b.textContent?.startsWith('Load into ')), 'the bulk load offer');
  const load = [...host.querySelectorAll('button')].find(b => b.textContent?.startsWith('Load into '))!;
  const save = vi.spyOn(sessionService, 'saveSessionDebounced');
  try {
    await act(async () => load.click());
    await waitFor(() => save.mock.calls.some(([state]) => !!state.mountMotors?.['empty-mount']), 'autosave with all three motors');
    const motors = save.mock.calls.find(([state]) => state.mountMotors?.['empty-mount'])![0].mountMotors!;
    expect(motors[source.id!]?.meta.statedNozzleExitM).toBe(0.00734);
    expect(motors['other-exit']?.meta.statedNozzleExitM).toBe(0.009);
    expect(motors['empty-mount']?.meta.statedNozzleExitM).toBeUndefined();
  } finally {
    save.mockRestore();
  }
});

it('round 4 tells every mount’s unused exit when one motor is loaded into several mounts', async () => {
  const ex = parseEng('J33N 18 70 5 0.01 0.025 Kuhns\n0 0\n0.1 100\n1 0\n')[0]!;
  addExMotors([ex]);
  const base = defaultTree();
  const source = motorMounts(base)[0]!;
  const parent = findParent(base, source.id!);
  if (!parent || parent === 'stage') throw new Error('Expected a body tube around the fixture mount');
  const tree = addChild(addChild(base, parent.id!, { ...source, id: 'mount-b', name: 'Mount B' }),
    parent.id!, { ...source, id: 'mount-c', name: 'Mount C' });
  const ref = { designation: ex.designation, manufacturer: 'AeroTech', diameter: 0.018, length: 0.07, delay: 5 };
  seedSession(tree, {}, { unmatchedRefs: {
    'mount-b': { ...ref, statedNozzleExitM: 0.00734 }, 'mount-c': { ...ref, statedNozzleExitM: 0.009 },
  } });
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  await act(async () => button(host, 'Browse motors / import EX').click());
  const browser = host.querySelector<HTMLElement>('[aria-label="Motor database"]')!;
  await type(input(browser, 'Search motor designation'), ex.designation);
  const row = () => [...browser.querySelectorAll<HTMLTableRowElement>('tbody tr')].find(r => r.textContent?.includes(ex.designation));
  await waitFor(() => !!row(), 'the library motor');
  await act(async () => row()!.click());
  await act(async () => button(browser, 'Load motor').click());
  const offer = () => [...host.querySelectorAll('button')].find(b => b.textContent?.startsWith('Load into '));
  await waitFor(() => !!offer(), 'the bulk load offer');
  await act(async () => offer()!.click());
  await waitFor(() => /Mount B[^]*7\.34 mm[^]*Mount C[^]*9 mm/.test(document.body.textContent ?? ''), 'a caution for each mount');
});

it.each([0.009, 0])('OR2611-EXIT-1 flies the stage override %s over the file motor exit', async exit => {
  const ex = { ...parseEng('X77 18 70 5 0.01 0.025 Fixture\n0 0\n0.1 100\n1 0\n')[0]!,
    source: 'rse' as const, origin: 'design-file' as const, motorId: 'ex:file-fixture' };
  const tree = withNozzle(defaultTree(), exit);
  const id = motorMounts(tree)[0]!.id!;
  seedSession(tree, { [id]: { label: ex.designation, spec: exToMotorSpec(ex, 5),
    meta: { label: ex.designation, manufacturer: 'EX', exMotorId: ex.motorId, motorId: ex.motorId, statedNozzleExitM: 0.00734 },
    ignition: { event: 'automatic', delay: 0 } } });
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  expect(Number(input(host, 'Nozzle exit diameter for Sustainer').value)).toBe(exit * 1000);
  await launch(host);
  expect(vi.mocked(buildDesign).mock.calls.at(-1)![0].tree.components[0]!.nozzleExitDiameter).toBe(exit);
  expect(storedRuns().at(-1)!.nozzleStages ?? []).toEqual(exit === 0 ? [] : [tree.components[0]!.name]);
}, 30000);

it.each(['single', 'serial', 'parallel'] as const)('Dec21:S3b-b1 and S3b-b2 pass the %s stage layout to Drag analysis', async layout => {
  let tree = defaultTree();
  const booster: ComponentNode = { type: 'bodytube', id: 'drag-booster', length: 0.2,
    outerRadius: 0.02, thickness: 0.001 };
  if (layout === 'serial') {
    const staged = addStage(tree);
    tree = addChild(staged.tree, staged.newId, booster);
  }
  if (layout === 'parallel') {
    const core = tree.components[0]!.children!.find(n => n.type === 'bodytube')!;
    core.children = [...(core.children ?? []), {
      type: 'parallelstage', id: 'drag-strap', name: 'Strap-on', instanceCount: 2,
      separationEvent: 'never', children: [booster],
    }];
  }
  seedSession(tree, {});
  await mountApp();
  await waitFor(() => !!dragProps, 'Drag analysis to receive the design');
  expect(dragProps?.multiStage).toBe(layout !== 'single');
});

describe('strap-on nozzle controls in App', () => {
  it('shows an automatic clustered strap-on, keeps the design blank, and restores OFF', async () => {
    const t = defaultTree();
    const mount = motorMounts(t)[0]!;
    const body = t.components[0]!.children!.find((n) => n.type === 'bodytube')!;
    body.children = [...(body.children ?? []), {
      type: 'parallelstage', id: 'nozzle-boost', name: 'Nozzle boosters', instanceCount: 3,
      separationEvent: 'never', children: [{
        type: 'bodytube', id: 'nozzle-booster-body', length: 0.2, outerRadius: 0.02, thickness: 0.001,
        children: [{ type: 'innertube', id: 'nozzle-mount', motorMount: true,
          length: 0.1, outerRadius: 0.005, thickness: 0.0005, cluster: '4-ring' }],
      }],
    }];
    const d13 = (await loadCatalogueMotor('AeroTech', 'D13', 10))!;
    expect(d13).toBeTruthy();
    seedSession(t, { [mount.id!]: await c6(), 'nozzle-mount': d13 });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await waitFor(() => !!host.querySelector('[data-nozzle="published"]'), 'strap-on automatic provenance');
    const published = (await nozzleForMotorId(d13.meta.motorId))!.exitDiameterM;
    expect(input(host, 'Nozzle exit diameter for Nozzle boosters').value).toBe('');
    expect(Number(input(host, 'Nozzle exit diameter for Nozzle boosters').placeholder)).toBeCloseTo(2 * published * 1000, 2);
    expect(host.textContent).toContain('Exit areas summed over the 4 motors in one strap-on.');
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession().tree.components[0]!['nozzleExitDiameter']).toBeUndefined();
    expect(findNode(storedSession().tree, 'nozzle-boost')!['nozzleExitDiameter']).toBeUndefined();
    await type(input(host, 'Nozzle exit diameter for Nozzle boosters'), '0');
    await settle(50);
    window.dispatchEvent(new Event('pagehide'));
    expect(findNode(storedSession().tree, 'nozzle-boost')!['nozzleExitDiameter']).toBe(0);
    await unmountAll();
    const restored = await mountApp();
    await openTab(restored, 'Motors & Configuration');
    await settle(50);
    expect(input(restored, 'Nozzle exit diameter for Nozzle boosters').value).toBe('0');
    expect(restored.querySelector('[data-nozzle="off"]')).not.toBeNull();
  }, 30000);
});

/**
 * CFG-3 review, finding 4: a stage with no motor mount lists its nozzle field
 * only while it carries a value, so the value can be cleared. The field
 * commits a blank draft as "no value" at once, and that unlisted the stage:
 * the field unmounted under the cursor and focus fell to the page, so the
 * value could not be retyped. It stays while it is being typed in.
 */
describe('the nozzle field of a stage with no motor mount', () => {
  it('stays, focused, while its value is cleared and retyped; it goes once left blank', async () => {
    const t = defaultTree();
    t.components = [...t.components, {
      type: 'stage', id: 'bare-stage', name: 'Bare booster', nozzleExitDiameter: 0.03,
      children: [{ type: 'bodytube', id: 'bare-body', length: 0.2, outerRadius: 0.0125, thickness: 0.0005 }],
    } as ComponentNode];
    seedSession(t, { [motorMounts(t)[0]!.id!]: await c6() });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await settle(50);
    const field = () => host.querySelector<HTMLInputElement>('#cfg-nozzle-bare-stage');
    expect(Number(field()!.value)).toBeCloseTo(30, 2);
    await act(async () => { field()!.focus(); });
    await type(field()!, '');
    await settle(50);
    expect(field()).not.toBeNull();
    expect(document.activeElement).toBe(field());
    window.dispatchEvent(new Event('pagehide'));
    expect(findNode(storedSession().tree, 'bare-stage')!['nozzleExitDiameter']).toBeUndefined();
    await type(field()!, '25');
    await settle(50);
    window.dispatchEvent(new Event('pagehide'));
    expect(findNode(storedSession().tree, 'bare-stage')!['nozzleExitDiameter']).toBeCloseTo(0.025, 6);
    // Cleared and left: the stage has nothing to show any more.
    await type(field()!, '');
    await act(async () => { field()!.blur(); });
    await settle(50);
    expect(field()).toBeNull();
  }, 30000);
});

/**
 * A CONFIGURATION SWITCH KEEPS THE NOZZLE THE CONFIGURATION STATES (audit
 * 2026-09-22, row 279). Measured by the audit on ThreeCarbYen-2018.CDX1:
 * switching to sim-2 deleted its stated 25.40 mm sustainer exit under a false
 * note ("was for M745…"), and Save then dropped it — the follow hook had never
 * seen the new loadout and took the switch for a motor swap. App hands the
 * switch the hook's seed; nozzleWiring.test.ts has the switch and the hook
 * together, and held App's hand-off as a string match.
 */
describe('a flight-configuration switch in App', () => {
  it('keeps the sustainer exit the configuration states, with no "was for" note', async () => {
    const host = await mountApp();
    await waitFor(() => Object.keys(JSON.parse(localStorage.getItem(SESSION_KEY) ?? '{}').mountMotors ?? {}).length > 0,
      'the starter motor to be autosaved');
    const picker = input(host, 'Open a design file');
    const file = new File([readFileSync(join(here, 'services/__fixtures__/ThreeCarbYen-2018.CDX1'), 'utf8')],
      'ThreeCarbYen-2018.CDX1');
    Object.defineProperty(picker, 'files', { configurable: true, value: [file] });
    await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
    await waitFor(() => shownName(host) === 'ThreeCarbYen-2018', 'the file to open');
    await openTab(host, 'Motors & Configuration');
    const exit = (stage: string) => Number(input(host, `Nozzle exit diameter for ${stage} (`).value);
    // sim-1 as opened: 1.000 in on the sustainer, 1.750 in on the first booster.
    expect(exit('Sustainer')).toBeCloseTo(25.4, 2);
    expect(exit('Booster')).toBeCloseTo(44.45, 2);
    await openConfigOverview(host);
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label^="Apply [M1401-P, N1560-P, N5800"]')!.click();
    });
    await settle(50); // the follow hook's lookups
    // sim-2 states 1.000 in and 2.500 in, and the switch keeps both…
    expect(exit('Sustainer')).toBeCloseTo(25.4, 2);
    expect(exit('Booster')).toBeCloseTo(63.5, 2);
    // …without the "Cleared — … was for M745-P" note a motor swap earns.
    expect(host.querySelector('[data-nozzle="cleared"]')).toBeNull();
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession().tree.components[0]!['nozzleExitDiameter']).toBeCloseTo(0.0254, 6);
  }, 30000);
});

describe('Dec21:A0922:34 nozzle ownership on configurations without snapshots', () => {
  const field = (host: HTMLElement) => input(host, 'Nozzle exit diameter for Sustainer');
  const chooser = (host: HTMLElement) => host.querySelector<HTMLSelectElement>('.config-bar select[aria-label="Flight configuration"]')!;
  const status = (host: HTMLElement) => host.querySelector('[aria-label="Design save status"]')?.textContent;
  const readSession = () => {
    window.dispatchEvent(new Event('pagehide'));
    return storedSession();
  };
  const select = async (host: HTMLElement, id: string) => {
    await waitFor(() => !chooser(host).disabled, 'configuration chooser');
    await choose(chooser(host), id);
    await waitFor(() => !chooser(host).disabled && chooser(host).value === id, 'configuration applied');
  };
  const open = async (host: HTMLElement, xml: string, name: string, filename = `${name}.ork`) => {
    const picker = input(host, 'Open a design file');
    Object.defineProperty(picker, 'files', { configurable: true, value: [new File([xml], filename)] });
    await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
    const discard = [...host.querySelectorAll('button')].find(b => b.textContent === 'Open without saving');
    if (discard) await act(async () => discard.click());
    await waitFor(() => shownName(host) === name, 'design opened');
    await openTab(host, 'Motors & Configuration');
    await waitFor(() => !chooser(host).disabled, 'configuration chooser');
  };
  const load = async ({ published = false, sameMotor = false, noMotorOnB = false, statedExit, strapOn = false }: {
    published?: boolean; sameMotor?: boolean; noMotorOnB?: boolean; statedExit?: number; strapOn?: boolean;
  } = {}) => {
    await loadNozzleDb();
    const curves = JSON.parse(readFileSync(join(here, 'data/motorCurves.json'), 'utf8')) as { curves: Record<string, unknown[]> };
    const candidates = MOTOR_DB.filter(m => m.diameter === 18 && m.length <= 72 && m.avgThrustN >= 5
      && curves.curves[m.motorId]?.length && Number.isFinite(defaultDelay(m)));
    const a = candidates.find(m => publishedExitSync(m.motorId) == null)!;
    const b = sameMotor ? a : candidates.find(m => m !== a && (publishedExitSync(m.motorId) != null) === published)!;
    const tree = statedExit === undefined ? defaultTree() : withNozzle(defaultTree(), statedExit);
    const mainMount = motorMounts(tree)[0]!.id!;
    if (strapOn) {
      const body = tree.components[0]!.children!.find(n => n.type === 'bodytube')!;
      (body.children ??= []).push({ type: 'parallelstage', id: 'strap-on', name: 'Strap-on', instanceCount: 2, children: [
        { type: 'bodytube', id: 'strap-body', length: 0.2, outerRadius: 0.02, thickness: 0.001, children: [
          { type: 'innertube', id: 'strap-mount', motorMount: true, length: 0.1, outerRadius: 0.01, thickness: 0.0005 },
        ] },
      ] });
    }
    const record = (m: typeof a) => ({ designation: m.designation, manufacturer: m.manufacturerAbbrev,
      diameter: m.diameter / 1000, length: m.length / 1000, delay: defaultDelay(m)! });
    const motors = (m: typeof a) => strapOn
      ? { [mainMount]: record(a), 'strap-mount': record(m) }
      : { [mainMount]: record(m) };
    const name = 'Two saved motor sets';
    const xml = exportOrk({ name, tree, motors: motors(a), activeConfigId: 'A',
      configs: [{ id: 'A', name: 'A', isDefault: true, motors: motors(a) },
        { id: 'B', name: 'B', isDefault: false, motors: noMotorOnB ? {} : motors(b) }] });
    // Use an empty working motor set while the fixture opens.
    seedSession(defaultTree(), {}, { activeConfigId: null });
    const host = await mountApp();
    await open(host, xml, name);
    return { host, publishedM: publishedExitSync(b.motorId), stage: readSession().tree.components[0]!.id! };
  };

  const lastSavedOrk = () => vi.mocked(exportOrk).mock.results.filter((_, i) =>
    !vi.mocked(exportOrk).mock.calls[i]![0].forFingerprint).at(-1)!.value as string;

  const replaceSustainerMotor = async (host: HTMLElement, replacement?: MountMotor) => {
    const previous = readSession();
    const stage = previous.tree.components[0]!;
    const mount = motorMounts({ components: [stage] }).find(m => previous.mountMotors?.[m.id!])!;
    const old = previous.mountMotors![mount.id!]!;
    // The .CDX1 fixture already provides another motor of the right size on B.
    const other = replacement ?? previous.savedConfigs!.find(c => c.id !== previous.activeConfigId)!.motors[mount.id!]!;
    expect(other.spec.designation).not.toBe(old.spec.designation);
    await act(async () => pickersByMount.get(`cfg-mount-${mount.id!}-motor`)!.onSelect(other.label, other.spec, other.meta));
    await waitFor(() => !chooser(host).disabled && readSession().mountMotors?.[mount.id!]?.spec.designation === other.spec.designation,
      'the new motor and nozzle lookup');
    return { mountId: mount.id!, old: old.spec.designation, replacement: other.spec.designation };
  };

  it.each(['.ork', '.rkt', '.CDX1 blank', '.CDX1 stated'])('Round 2 keeps the old exit through New with a replacement motor from %s', async format => {
    const replacement = (await loadCatalogueMotor('Estes', 'A8', 3))!;
    let host: HTMLElement;
    if (format === '.ork') {
      // OFF carries over on the motor change. The old row must keep that zero,
      // even when more than one keystroke replaces it with a different value.
      ({ host } = await load({ statedExit: 0 }));
    } else {
      seedSession(defaultTree(), {}, { activeConfigId: null });
      host = await mountApp();
      if (format === '.rkt') {
        const motor = await c6();
        const xml = `<RockSimDocument><DesignInformation><RocketDesign><Name>RockSim nozzle</Name><StageCount>1</StageCount>
          <Stage3Parts><BodyTube><Name>Mount</Name><SerialNo>1</SerialNo><OD>22</OD><ID>18</ID><Len>300</Len>
          <IsMotorMount>1</IsMotorMount></BodyTube></Stage3Parts></RocketDesign></DesignInformation>
          <SimulationResultsList><SimulationResults><SimulationName>A</SimulationName><Stage3Engines><EngineSet>
          <EngineCode>${motor.spec.designation}</EngineCode><EngineMfg>${motor.meta.manufacturer}</EngineMfg><MountSerialNo>1</MountSerialNo>
          <EjectionDelay>${motor.spec.ejectionDelay}</EjectionDelay></EngineSet></Stage3Engines></SimulationResults></SimulationResultsList></RockSimDocument>`;
        await open(host, xml, 'RockSim nozzle', 'RockSim nozzle.rkt');
      } else {
        const xml = readFileSync(join(here, 'services/__fixtures__/Complex.Two-Stage.CDX1'), 'utf8')
          .replace(/<(Sustainer|Booster[12])Nozzle(?:Diameter)?>0<\/\1Nozzle(?:Diameter)?>/g, '')
          .replace('</SustainerEngine>', `</SustainerEngine>${format === '.CDX1 stated' ? '<SustainerNozzleDiameter>0.5</SustainerNozzleDiameter>' : ''}`);
        await open(host, xml, 'Complex.Two-Stage', 'Complex.Two-Stage.CDX1');
      }
    }
    const initial = readSession();
    const a = initial.activeConfigId!;
    const stage = initial.tree.components[0]!.id!;
    const original = initial.savedConfigs!.find(c => c.id === a)!;
    const oldExit = format === '.ork' ? 0 : original.nozzles?.[stage] ?? null;
    if (format === '.CDX1 stated') expect(oldExit).toBeCloseTo(0.0127, 6);
    const motor = await replaceSustainerMotor(host, format.startsWith('.CDX1') ? undefined : replacement);
    const before = field(host).value;
    await act(async () => field(host).focus());
    await type(field(host), '1');
    await type(field(host), '18');
    await act(async () => field(host).blur());
    expect(status(host)).toBe('Unsaved changes');
    await act(async () => button(host, '↩ Undo').click());
    expect(field(host).value).toBe(before);
    expect(readSession().savedConfigs!.find(c => c.id === a)!.nozzles).toEqual(original.nozzles);
    expect(status(host)).toBe('Unsaved changes'); // the replacement motor is still loaded
    await act(async () => button(host, 'Redo').click());
    expect(field(host).value).toBe('18');
    expect(status(host)).toBe('Unsaved changes');
    await act(async () => button(host.querySelector('.config-panel')!, 'New from loaded motors').click());
    const created = chooser(host).value;
    expect(created).not.toBe(a);
    const rows = readSession().savedConfigs!;
    const savedExit = rows.find(c => c.id === a)!.nozzles?.[stage];
    if (oldExit === null) expect.soft(savedExit).toBeNull();
    else expect.soft(savedExit).toBeCloseTo(oldExit, 12);
    expect(rows.find(c => c.id === created)!.nozzles?.[stage]).toBeCloseTo(0.018, 12);
    expect(rows.find(c => c.id === created)!.motors[motor.mountId]!.spec.designation).toBe(motor.replacement);
    await select(host, a);
    expect(readSession().mountMotors![motor.mountId]!.spec.designation).toBe(motor.old);
    if (oldExit === null) expect(field(host).value).toBe('');
    else expect(Number(field(host).value)).toBeCloseTo(oldExit * 1000, 2);
  }, 30000);

  it.each([false, true])('Round 2 keeps an exit typed for A when making New (replacement = %s)', async swap => {
    const { host, stage } = await load();
    await type(field(host), '12');
    await act(async () => button(host, '↩ Undo').click());
    expect(status(host)).toBe('No unsaved changes');
    await act(async () => button(host, 'Redo').click());
    expect(status(host)).toBe('Unsaved changes');
    if (swap) await replaceSustainerMotor(host);
    await act(async () => button(host.querySelector('.config-panel')!, 'New from loaded motors').click());
    const rows = readSession().savedConfigs!;
    expect(rows.find(c => c.id === 'A')!.nozzles?.[stage]).toBe(0.012);
    expect(rows.find(c => c.id === chooser(host).value)!.nozzles?.[stage]).toBe(swap ? null : 0.012);
    await select(host, 'A');
    expect(field(host).value).toBe('12');
  }, 30000);

  it('Round 2 still syncs a replacement motor and its typed exit together when switching', async () => {
    const { host, stage } = await load();
    const motor = await replaceSustainerMotor(host);
    await type(field(host), '18');
    await select(host, 'B');
    const a = readSession().savedConfigs!.find(c => c.id === 'A')!;
    expect(a.motors[motor.mountId]!.spec.designation).toBe(motor.replacement);
    expect(a.nozzles?.[stage]).toBeCloseTo(0.018, 12);
    await select(host, 'A');
    expect(field(host).value).toBe('18');
  }, 30000);

  it('Round 2 autosaves the pending working motor separately from the saved exit', async () => {
    const { host, stage } = await load();
    await type(field(host), '12');
    const next = (await loadCatalogueMotor('Estes', 'A8', 3))!;
    const initial = readSession();
    const mount = Object.keys(initial.mountMotors!)[0]!;
    expect(initial.mountMotors![mount]!.spec.designation).not.toBe(next.spec.designation);
    const lookup = vi.mocked(nozzleForMotorId);
    const actual = lookup.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    lookup.mockImplementation(async (...args) => {
      await gate;
      return actual(...args);
    });
    try {
      await act(async () => pickersByMount.get(`cfg-mount-${mount}-motor`)!.onSelect(next.label, next.spec, next.meta));
      expect(chooser(host).disabled).toBe(true);
      const pending = readSession();
      expect(pending.mountMotors![mount]!.spec.designation).toBe(next.spec.designation);
      expect(pending.tree.components[0]!['nozzleExitDiameter']).toBeUndefined();
      expect(pending.savedConfigs!.find(c => c.id === 'A')!.nozzles?.[stage]).toBe(0.012);
      const backup = importOrk(autosavedDesignFile()!.data, { configId: 'A' });
      expect(Object.values(backup.motors)[0]!.designation).toBe(next.spec.designation);
      expect(backup.tree.components[0]!['nozzleExitDiameter']).toBeUndefined();
    } finally {
      lookup.mockImplementation(actual);
      await act(async () => { release(); await gate; });
    }
  }, 30000);

  it.each(['12', ' ', 'x'])('Round 2 leaves a shared stage clean after typing %j and clearing it', async draft => {
    const { host } = await load();
    await act(async () => field(host).focus());
    await type(field(host), draft);
    await type(field(host), '');
    await act(async () => field(host).blur());
    expect(field(host).value).toBe('');
    expect(readSession().savedConfigs!.find(c => c.id === 'A')!.nozzles).toBeUndefined();
    expect(status(host)).toBe('No unsaved changes');
  }, 30000);

  it.each(['B', ''])('keeps an exit that an older file states on the stage only, through %j and back', async other => {
    const { host, stage } = await load({ statedExit: 0.012 });
    expect(field(host).value).toBe('12');
    expect(status(host)).toBe('No unsaved changes');
    await select(host, other);
    expect(field(host).value).toBe('');
    await select(host, 'A');
    expect(field(host).value).toBe('12');
    expect(readSession().savedConfigs!.find(c => c.id === 'A')!.nozzles).toEqual({ [stage]: 0.012 });
    expect(status(host)).toBe('No unsaved changes');
  }, 30000);

  it('gives the old motor its stated exit back after a replacement motor went to New', async () => {
    const { host } = await load({ statedExit: 0.012 });
    await replaceSustainerMotor(host);
    await type(field(host), '9');
    await act(async () => button(host.querySelector('.config-panel')!, 'New from loaded motors').click());
    await select(host, 'A');
    expect(field(host).value).toBe('12');
  }, 30000);

  it('stays clean when a typed exit is cleared, brought back by Undo and cleared again', async () => {
    const { host } = await load();
    const enter = async (value: string) => {
      await act(async () => field(host).focus());
      await type(field(host), value);
      await act(async () => field(host).blur());
    };
    await enter('12');
    await settle(HISTORY_COALESCE_MS + 100); // two Undo steps
    await enter('');
    await act(async () => button(host, '↩ Undo').click());
    expect(field(host).value).toBe('12');
    await enter('');
    expect(readSession().savedConfigs!.find(c => c.id === 'A')!.nozzles).toBeUndefined();
    expect(status(host)).toBe('No unsaved changes');
  }, 30000);

  it.each(['9', ' ', 'x'])('keeps an automatic exit that was there before typing %j and clearing it', async draft => {
    const tree = defaultTree();
    const stage = tree.components[0]!.id!;
    seedSession(tree, { [motorMounts(tree)[0]!.id!]: await c6() }, { activeConfigId: null });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const addNew = async () => { await act(async () => button(host.querySelector('.config-panel')!, 'New from loaded motors').click()); return chooser(host).value; };
    const first = await addNew();
    const exits = () => readSession().savedConfigs!.find(c => c.id === first)!.nozzles;
    expect(exits()).toEqual({ [stage]: null });
    await act(async () => field(host).focus());
    await type(field(host), draft);
    await type(field(host), '');
    await act(async () => field(host).blur());
    expect(exits()).toEqual({ [stage]: null });
    // Another configuration with the same motor cannot lend it an exit.
    await addNew();
    await type(field(host), '7');
    await select(host, first);
    expect(field(host).value).toBe('');
  }, 30000);

  it('Round 2 saves a positive exit typed under None even if A owns that number', async () => {
    const { host, stage } = await load();
    await type(field(host), '9');
    await select(host, 'B');
    await type(field(host), '7');
    await type(field(host), ''); // explicit automatic, since A owns the stage
    expect(readSession().savedConfigs!.find(c => c.id === 'B')!.nozzles?.[stage]).toBeNull();
    await select(host, '');
    await type(field(host), '9');
    await fileAction(host, 'Save .ork');
    const saved = importOrk(lastSavedOrk());
    expect(saved.configs).toHaveLength(3);
    expect(saved.tree.components[0]!['nozzleExitDiameter']).toBeCloseTo(0.009, 12);
  }, 30000);

  it.each(['same motor', 'other motor', 'no motor'])('saves an unowned row under None as choosing it after None shows it (%s)', async mode => {
    const { host } = await load({ sameMotor: mode === 'same motor', noMotorOnB: mode === 'no motor' });
    await type(field(host), '12');
    await select(host, 'B');
    const expected = mode === 'same motor' ? 0.012 : undefined;
    expect(field(host).value).toBe(expected === undefined ? '' : '12');
    await select(host, 'A');
    await select(host, '');
    await fileAction(host, 'Save .ork');
    const reopened = importOrk(lastSavedOrk(), { configId: 'B' });
    expect(reopened.configs.map(c => c.id)).toEqual(['A', 'B']);
    await select(host, 'B');
    expect(field(host).value).toBe('');
    expect(reopened.tree.components[0]!['nozzleExitDiameter']).toBeUndefined();
  }, 30000);

  it('Round 2 keeps the saved exit when Undo after None restores the earlier tree', async () => {
    const { host } = await load();
    await type(field(host), '12');
    await select(host, '');
    await act(async () => button(host, '↩ Undo').click());
    await select(host, 'A');
    expect(field(host).value).toBe('12');
  }, 30000);

  it.each([true, false])('keeps the typed exit on A with a published exit on B = %s', async published => {
    const { host, publishedM, stage } = await load({ published });
    await type(field(host), '44.5');
    await select(host, 'B');
    expect(field(host).value).toBe('');
    expect(field(host).placeholder).toBe(publishedM == null ? 'automatic' : fmtSi('motorDimensions', 'mm', publishedM));
    expect(!!host.querySelector('[data-nozzle="cleared"]')).toBe(!published);
    expect(readSession().savedConfigs!.find(c => c.id === 'B')!.nozzles).toBeUndefined();
    await launch(host);
    expect(storedRuns().at(-1)!.nozzleStages ?? []).toEqual(published ? ['Sustainer'] : []);
    await openTab(host, 'Motors & Configuration');
    await select(host, 'A');
    expect(field(host).value).toBe('44.5');
    expect(readSession().savedConfigs!.find(c => c.id === 'A')!.nozzles).toEqual({ [stage]: 0.0445 });
  }, 30000);

  it('returns to the strap-on exit independently of the sustainer', async () => {
    const { host, stage } = await load({ strapOn: true });
    const booster = () => input(host, 'Nozzle exit diameter for Strap-on');
    await type(booster(), '12');
    await select(host, 'B');
    expect(booster().value).toBe('');
    await select(host, 'A');
    expect(booster().value).toBe('12');
    expect(field(host).value).toBe('');
    const saved = readSession();
    const nozzleMap = saved.savedConfigs!.find(c => c.id === 'A')!.nozzles!;
    expect(Object.values(nozzleMap)).toEqual([0.012]);
    expect(Object.hasOwn(nozzleMap, stage)).toBe(false);
  }, 30000);

  it.each([{ typed: '44.5', sameMotor: true }, { typed: '0', sameMotor: false }])(
    'still shows $typed on B (same motor = $sameMotor) without giving B an entry', async ({ typed, sameMotor }) => {
      const { host, stage } = await load({ sameMotor });
      await type(field(host), typed);
      await select(host, 'B');
      expect(field(host).value).toBe(typed);
      expect(host.querySelector('[data-nozzle="cleared"]')).toBeNull();
      await select(host, 'A');
      expect(field(host).value).toBe(typed);
      expect(readSession().savedConfigs!.map(c => c.nozzles)).toEqual([{ [stage]: Number(typed) / 1000 }, undefined]);
    }, 30000);

  it('keeps A through None, autosave/reload, share, and save/reopen without writing an extra empty configuration', async () => {
    let { host, stage } = await load();
    await type(field(host), '44.5');
    await select(host, '');
    await select(host, 'A');
    expect.soft(field(host).value).toBe('44.5');
    await select(host, '');
    const check = (xml: string) => {
      const back = importOrk(xml, { configId: 'A' });
      expect(back.configs.map(c => c.id)).toEqual(['A', 'B']);
      expect.soft(back.tree.components[0]!.nozzleExitDiameter).toBe(0.0445);
    };
    const lastXml = () => vi.mocked(exportOrk).mock.results.filter((_, i) =>
      !vi.mocked(exportOrk).mock.calls[i]![0].forFingerprint).at(-1)!.value as string;
    await fileAction(host, 'Save .ork');
    check(lastXml());
    check(autosavedDesignFile()!.data);
    await unmountAll();
    host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await select(host, 'A');
    expect.soft(field(host).value).toBe('44.5');
    expect.soft(readSession().savedConfigs!.find(c => c.id === 'A')!.nozzles).toEqual({ [stage]: 0.0445 });
    const writeText = vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined);
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      await fileAction(host, 'Copy share link');
      await waitFor(() => writeText.mock.calls.length === 1, 'copied link');
      check(await decodeShareFragment(new URL(writeText.mock.calls[0]![0]).hash));
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
    await fileAction(host, 'Save .ork');
    check(lastXml());
    await open(host, lastXml().replace('<name>Two saved motor sets</name>', '<name>Reopened motor sets</name>'), 'Reopened motor sets');
    expect(field(host).value).toBe('44.5');
    await select(host, 'B');
    await select(host, 'A');
    expect(field(host).value).toBe('44.5');
  }, 30000);

  it.each(['New from loaded motors', 'Duplicate'] as const)(
    'keeps the nozzle in %s after switching to another motor', async action => {
      // New acquires a stated stage exit with no saved owner. Duplicate copies
      // the exit the user just entered on A.
      const { host, stage } = await load(action === 'Duplicate' ? {} : { statedExit: 0 });
      const typed = action === 'Duplicate' ? '44.5' : '0';
      if (action === 'Duplicate') await type(field(host), typed);
      await act(async () => button(host.querySelector('.config-panel')!, action).click());
      const id = chooser(host).value;
      expect(id).not.toBe('A');
      expect.soft(readSession().savedConfigs!.find(c => c.id === id)!.nozzles).toEqual({ [stage]: Number(typed) / 1000 });
      await select(host, 'B');
      if (action === 'New from loaded motors') {
        await type(field(host), '');
        expect(field(host).value).toBe('');
      }
      await select(host, id);
      expect(field(host).value).toBe(typed);
    }, 30000);

  it('restores the tree and the original mark on Undo, then saves the exit again on Redo', async () => {
    const { host, stage } = await load();
    const initial = readSession();
    const mark = initial.savedMark;
    const blankOwned = initial.savedConfigs!.map(c => c.id === 'A' ? { ...c, nozzles: { [stage]: null } } : c);
    const snapshot = { ...initial, mountMotors: initial.mountMotors ?? {}, savedConfigs: initial.savedConfigs!,
      activeConfigId: 'A', measured: initial.measured ?? { massKg: null, cgM: null } };
    expect(designFingerprint({ ...snapshot, savedConfigs: blankOwned })).not.toBe(designFingerprint(snapshot));
    expect(status(host)).toBe('No unsaved changes');
    await act(async () => { field(host).focus(); field(host).blur(); });
    expect(readSession().savedConfigs!.find(c => c.id === 'A')!.nozzles).toBeUndefined();
    expect(status(host)).toBe('No unsaved changes');
    await type(field(host), '44.5');
    expect(status(host)).toBe('Unsaved changes');
    await act(async () => button(host, '↩ Undo').click());
    expect(field(host).value).toBe('');
    expect(status(host)).toBe('No unsaved changes');
    expect(readSession().savedMark).toBe(mark);
    await act(async () => button(host, 'Redo').click());
    expect(field(host).value).toBe('44.5');
    expect.soft(readSession().savedConfigs!.find(c => c.id === 'A')!.nozzles).toEqual({ [stage]: 0.0445 });
    await act(async () => button(host, '↩ Undo').click());
    await select(host, 'B');
    await select(host, 'A');
    expect(field(host).value).toBe('');
    expect(status(host)).toBe('No unsaved changes');
  }, 30000);

  it('owns a retyped automatic value and keeps ownership in step with a refused or emptied draft', async () => {
    const { host, publishedM, stage } = await load({ published: true });
    await select(host, 'B');
    const edit = field(host);
    await act(async () => edit.focus());
    await type(edit, String(publishedM! * 1000));
    await act(async () => edit.blur());
    const exit = readSession().tree.components[0]!.nozzleExitDiameter as number;
    expect(exit).toBeCloseTo(publishedM!, 12);
    expect.soft(readSession().savedConfigs!.find(c => c.id === 'B')!.nozzles).toEqual({ [stage]: exit });
    await act(async () => edit.focus());
    await type(edit, '44.5');
    await type(edit, '44.5999999mm9');
    await act(async () => edit.blur());
    expect(Number(edit.value)).toBeCloseTo(exit * 1000, 2);
    expect.soft(readSession().savedConfigs!.find(c => c.id === 'B')!.nozzles).toEqual({ [stage]: exit });
    await type(edit, '');
    expect(readSession().tree.components[0]!.nozzleExitDiameter).toBeUndefined();
    expect(readSession().savedConfigs!.find(c => c.id === 'B')!.nozzles).toBeUndefined();
  }, 30000);
});

/**
 * UNDO AFTER A MOTOR CHANGE (audit 2026-09-22, from review). The undo stack
 * holds the tree alone, so a state recorded before the motor changed carries
 * that motor's exit; App hands every tree coming off the stack to the follow
 * hook (`onRestore` → `restoring`) before it is written, and the hook makes
 * the same decision on it the motor change made. useNozzleFollow.test.tsx has
 * the hook with and without that hand-off; nozzleWiring.test.ts held App's
 * as a regex. Here: rename, unload the C6 (its 5 mm exit is cleared — the
 * motor it belonged to has gone), then Undo the rename.
 */
describe('Undo after a motor is unloaded', () => {
  // audit 2026-10-11, S3c-1: automatic fills must neither add history nor erase Redo.
  it('undoes a rename after a published nozzle auto-fill and preserves Redo', async () => {
    seedSession(defaultTree(), {});
    const host = await mountApp();
    await settle(50);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Renamed');
    await openTab(host, 'Motors & Configuration');
    const d13 = (await loadCatalogueMotor('AeroTech', 'D13', 10))!;
    await act(async () => { pickerProps.onSelect(d13.label, d13.spec, d13.meta); });
    await waitFor(() => !!host.querySelector('[data-nozzle="published"]'), 'automatic nozzle provenance');
    expect(input(host, 'Nozzle exit diameter for Sustainer').value).toBe('');
    await act(async () => { button(host, '↩ Undo').click(); });
    await settle(50);
    expect(shownName(host)).toBe('My Rocket');
    expect(button(host, '↩ Undo').disabled).toBe(true);
    expect(button(host, 'Redo').disabled).toBe(false);
    await openTab(host, 'Design');
    await openTab(host, 'Motors & Configuration');
    await settle(50);
    expect(button(host, 'Redo').disabled).toBe(false);
    await act(async () => { button(host, 'Redo').click(); });
    await settle(50);
    expect(shownName(host)).toBe('Renamed');
  }, 30000);

  it('S2-6: both Undo controls explain the open-file motor-answer exception', async () => {
    seedSession(defaultTree(), {});
    const host = await mountApp();
    const controls = [...host.querySelectorAll('button')].filter(b => b.textContent?.includes('↩ Undo'));
    expect(controls).toHaveLength(2);
    for (const control of controls) {
      expect(control.title).toContain('open-file motor question');
      expect(control.title).toContain('restores the motors');
      expect(control.title).toContain("a motor's thrust-curve choice");
    }
  }, 30000);

  it('takes the rename back and leaves the unloaded motor’s exit cleared', async () => {
    const tree = withNozzle(defaultTree(), 0.005);
    const mount = motorMounts(tree)[0]!;
    const motor = await c6();
    seedSession(tree, { [mount.id!]: motor });
    const host = await mountApp();
    await settle(50);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Renamed');
    await openTab(host, 'Motors & Configuration');
    const exit = () => input(host, 'Nozzle exit diameter for Sustainer').value;
    expect(Number(exit())).toBeCloseTo(5, 2);
    await act(async () => {
      host.querySelector<HTMLButtonElement>(`button[aria-label="Remove ${motor.label} from ${mount.name}"]`)!.click();
    });
    await settle(50);
    expect(exit()).toBe('');
    expect(host.querySelector('[data-nozzle="cleared"]')?.textContent).toContain(`was for ${motor.label}`);
    await act(async () => { button(host, '↩ Undo').click(); });
    await settle(50);
    expect(shownName(host)).toBe('My Rocket'); // the rename came off…
    expect(exit()).toBe('');                   // …and the 5 mm did not come back with it
    window.dispatchEvent(new Event('pagehide'));
    expect('nozzleExitDiameter' in storedSession().tree.components[0]!).toBe(false);
  }, 30000);
});

describe.each(['rocket name', 'design notes'] as const)('Dec21:S7e-b1 after two %s edits', field => {
  it.each(['Undo', 'Redo'] as const)('%s restores the edit and launches with the replacement motor’s automatic exit', async direction => {
    const tree = defaultTree();
    seedSession(tree, { [motorMounts(tree)[0]!.id!]: await c6() });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const exit = () => input(host, 'Nozzle exit diameter for Sustainer');
    await type(exit(), '12');
    expect(Number(exit().value)).toBe(12);

    await openTab(host, 'Design');
    const editField = () => host.querySelector<HTMLInputElement>(field === 'rocket name' ? '#rocket-name' : '.design-notes input[id$="-designer"]')!;
    const edited = editField();
    if (field === 'design notes') host.querySelector<HTMLDetailsElement>('.design-notes')!.open = true;
    let time = performance.now();
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => time);
    try {
      time += HISTORY_COALESCE_MS + 1;
      await type(edited, 'First edit');
      time += HISTORY_COALESCE_MS + 1;
      await type(edited, 'Second edit');
    } finally {
      clock.mockRestore();
    }
    if (direction === 'Redo') {
      await act(async () => { button(host, '↩ Undo').click(); });
      expect(edited.value).toBe('First edit');
    }

    await openTab(host, 'Motors & Configuration');
    const replacement = (await loadCatalogueMotor('AeroTech', 'D13', 10))!;
    const published = (await nozzleForMotorId(replacement.meta.motorId))!.exitDiameterM;
    await act(async () => { pickerProps.onSelect(replacement.label, replacement.spec, replacement.meta); });
    await waitFor(() => exit().value === '', 'the motor swap to clear the typed exit');
    await act(async () => { button(host, direction === 'Undo' ? '↩ Undo' : 'Redo').click(); });
    await openTab(host, 'Design');
    expect(editField().value).toBe(direction === 'Undo' ? 'First edit' : 'Second edit');
    await openTab(host, 'Motors & Configuration');
    expect(exit().value).toBe('');
    expect(host.querySelector('[data-nozzle="published"]')).not.toBeNull();
    await launch(host);
    expect(vi.mocked(buildDesign).mock.calls.at(-1)![0].tree.components[0]!.nozzleExitDiameter).toBe(published);
  }, 30000);
});

it('Dec21:S7e-b1 Undo to a renamed rocket clears the old exit and names its motor when the new one has no known exit', async () => {
  const tree = defaultTree();
  const old = await c6();
  seedSession(tree, { [motorMounts(tree)[0]!.id!]: old });
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  const exit = () => input(host, 'Nozzle exit diameter for Sustainer');
  await type(exit(), '12');
  await openTab(host, 'Design');
  let time = performance.now();
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => time);
  try {
    for (const name of ['First edit', 'Second edit']) {
      time += HISTORY_COALESCE_MS + 1;
      await type(host.querySelector<HTMLInputElement>('#rocket-name')!, name);
    }
  } finally {
    clock.mockRestore();
  }
  await openTab(host, 'Motors & Configuration');
  let row: (typeof MOTOR_DB)[number] | undefined;
  for (const m of MOTOR_DB) {
    if (m.manufacturerAbbrev === 'Estes' && m.diameter === 18 && m.motorId !== old.meta.motorId && !(await nozzleForMotorId(m.motorId))) { row = m; break; }
  }
  const unknown = (await loadCatalogueMotor(row!.manufacturerAbbrev, row!.designation, defaultDelay(row!) ?? 0))!;
  await act(async () => { pickerProps.onSelect(unknown.label, unknown.spec, unknown.meta); });
  await waitFor(() => exit().value === '', 'the motor swap to clear the typed exit');
  await act(async () => { button(host, '↩ Undo').click(); });
  const cleared = () => host.querySelector('[data-nozzle="cleared"] strong')?.textContent;
  await waitFor(() => cleared() !== undefined, 'the note on the cleared exit');
  expect(exit().value).toBe('');
  expect(cleared()).toMatch(/^Cleared — the 12 mm .*here was for /);
  expect(cleared()).toContain(old.label);
}, 30000);

/**
 * THE LAUNCH REPORT NAMES THE STAGES THAT FLEW A NOZZLE (2026-09-08). The
 * sentence is simReport's, tested there; App hands it the names — of the
 * stages that carry a nozzle AND flew a motor (the kernel's own gate is
 * `getThrust(t) > 0`, so a nozzle on an empty stage bought nothing), and
 * never gated on the aero model, which the report decides from the run's own
 * stamps. nozzleWiring.test.ts held both as string matches over App.tsx.
 */
describe('the launch report on a design with a nozzle', () => {
  it('names the stage that flew a motor, not the empty one above it', async () => {
    // Two stages, a nozzle on each; the C6 on the BOOSTER's mount, the sustainer's mount empty.
    const { tree: staged, newId } = addStage(defaultTree());
    const tree = withNozzle(withNozzle(addChild(staged, newId, {
      type: 'bodytube', id: 'booster-bt', name: 'Booster tube', length: 0.2, outerRadius: 0.0125,
      thickness: 0.0003, children: [{
        type: 'innertube', id: 'booster-mmt', name: 'Booster mount', motorMount: true,
        length: 0.07, outerRadius: 0.0095, thickness: 0.0003,
      } as ComponentNode],
    } as ComponentNode), 0.005, 0), 0.005, 1);
    seedSession(tree, { 'booster-mmt': await c6() });
    const host = await mountApp();
    await settle(50);
    await launch(host);
    const said = /Thrust was corrected for ambient pressure: (.*?) carr(?:y|ies) a nozzle exit diameter/
      .exec(host.textContent ?? '');
    expect(said?.[1]).toBe(tree.components[1]!.name);
    expect(storedRuns()[0]!.nozzleStages).toEqual([tree.components[1]!.name]);
  }, 30000);

  /**
   * Flown on Classic Extended Barrowman — where the term is off — the run still
   * carries the names, so switching back to Rogers Kbf says only that the MODEL
   * differs. Names gated on the model would leave the run unstamped, and the
   * report would add that the motor thrust model changed since: two answers to
   * one question.
   */
  it('stamps the run on every model, so a model switch is not reported as a thrust-model change', async () => {
    const tree = withNozzle(defaultTree(), 0.005);
    seedSession(tree, { [motorMounts(tree)[0]!.id!]: await c6() });
    const host = await mountApp();
    await settle(50);
    const aero = host.querySelector<HTMLSelectElement>('select[aria-label="Aerodynamics model (this session)"]')!;
    await choose(aero, 'eb');
    await launch(host);
    expect(host.textContent).not.toContain('Thrust was corrected for ambient pressure'); // the term is off
    expect(storedRuns()[0]!.nozzleStages).toEqual([tree.components[0]!.name]);
    await choose(aero, 'kbf');
    expect(host.textContent).toContain('These numbers were flown on Classic Extended Barrowman');
    expect(host.textContent).not.toContain('the motor thrust model');
  }, 30000);
});

/**
 * THE STORED-RUN GUARD (2026-09-08, review). A run flown before v0.119 has no
 * pressure-thrust stamp, and none of the three keys that match a run to the
 * design hashes the kernel, so on a design that spends the term such a run
 * used to count as "matches the design as it stands" — re-flown up to +29.7 %
 * higher, and written into a .ork as the configuration's result. The rules are
 * simReport's and orkFlightData's, tested there; App tells both whether the
 * design HAS a nozzle (`hasNozzle`), which nozzleWiring.test.ts held as string
 * matches over App.tsx and orkFlightData.ts. Here a real flight is stored, then
 * stripped of its stamp the way an older build wrote it.
 */
describe('a stored run from before the pressure-thrust term, on a design with a nozzle', () => {
  it('is not offered to redraw, and Save .ork writes no flight data for it', async () => {
    const tree = withNozzle(defaultTree(), 0.005);
    // In a flight configuration, as an opened .ork is: a .ork carries a
    // configuration's flight, and a flight flown with none has none to go under.
    const motors = { [motorMounts(tree)[0]!.id!]: await c6() };
    seedSession(tree, motors, {
      savedConfigs: [{ id: 'A', name: 'A', isDefault: true, motors }], activeConfigId: 'A',
    });
    let host = await mountApp();
    await settle(50);
    await launch(host);
    expect(storedRuns()[0]!.nozzleStages).toEqual([tree.components[0]!.name]);
    await unmountAll();

    /** After a reload: whether Results offers the saved flight, and what Save .ork writes. */
    const afterReload = async () => {
      host = await mountApp();
      await settle(50);
      await openTab(host, 'Results');
      const offered = (host.textContent ?? '').includes('📈 Show the last saved flight');
      vi.mocked(exportOrk).mockClear();
      await act(async () => { button(host, 'Save As / Export').click(); });
      await act(async () => { button(host.querySelector('.file-menu')!, 'Save .ork').click(); });
      await settle(0);
      const flightData = vi.mocked(exportOrk).mock.calls.filter(c => !c[0].forFingerprint).at(-1)![0].flightData ?? {};
      await unmountAll();
      return { offered, flightData: Object.keys(flightData).length };
    };
    // The control: stamped, it matches — offered, and written.
    expect(await afterReload()).toEqual({ offered: true, flightData: 1 });
    // The same flight as a build before v0.119 stored it.
    localStorage.setItem(RUNS_KEY, JSON.stringify(storedRuns().map(({ nozzleStages: _n, ...r }) => r)));
    expect(await afterReload()).toEqual({ offered: false, flightData: 0 });
  }, 30000);
});

describe('K9/K15 upgrade with an unchanged design, motor and conditions', () => {
  it.each(['launchlug', 'railbutton', 'transition'] as const)(
    '%s: preserves the old report, refuses replay/export, and a new Launch restores them', async (type) => {
      const tree = defaultTree();
      const stage = tree.components[0]!;
      const body = stage.children!.find((n) => n.type === 'bodytube')!;
      if (type === 'transition') {
        stage.children!.push({ type, id: 'shoulder', name: 'Shouldered transition',
          length: 0.02, foreRadius: 0.012, aftRadius: 0.01, thickness: 0.001,
          aftShoulderLength: 0.02, aftShoulderRadius: 0.009,
          aftShoulderThickness: 0.001, aftShoulderCapped: true } as ComponentNode);
      } else {
        body.children!.push({ type, id: 'guide', name: 'Forward guide', length: 0.02,
          outerRadius: 0.002, thickness: 0.0003,
          position: { method: 'top', offset: 0.01 } } as ComponentNode);
      }
      const m = await c6();
      m.meta.autoDelay = true;
      // A deliberately different provisional delay makes reuse of a stale optimum observable.
      m.spec.ejectionDelay = 9;
      const motors = { [motorMounts(tree)[0]!.id!]: m };
      seedSession(tree, motors, {
        savedConfigs: [{ id: 'A', name: 'A', isDefault: true, motors }], activeConfigId: 'A',
      });
      let host = await mountApp();
      await settle(50);
      await launch(host);
      const fresh = storedRuns()[0]!;
      expect(fresh.physicsRevision).toBe(PHYSICS_REVISION);
      expect(fresh.delayS).toBe(fresh.recommendedDelayS);
      expect(fresh.delayS).not.toBe(9);
      await unmountAll();

      const save = async () => {
        vi.mocked(exportOrk).mockClear();
        await act(async () => { button(host, 'Save As / Export').click(); });
        await act(async () => { button(host.querySelector('.file-menu')!, 'Save .ork').click(); });
        await settle();
        return vi.mocked(exportOrk).mock.calls.filter(c => !c[0].forFingerprint).at(-1)![0];
      };
      host = await mountApp();
      await settle(50);
      await openTab(host, 'Results');
      expect(host.textContent).toContain('Show the last saved flight');
      await act(async () => { button(host, 'Show the last saved flight').click(); });
      await waitFor(() => vi.mocked(reflyRun).mock.calls.length > 0, 'saved flight replay');
      await settle(50);
      expect(storedRuns()).toEqual([fresh]);
      const series = await chartProps.onFullSeries!();
      expect(series.summary.maxAltitude).toBeCloseTo(fresh.maxAltitude, 5);
      // Exercise the download callback itself against missing provenance, even
      // if a caller retained it while a historical report replaced the shown run.
      const shown = historyProps.runs[0]!;
      delete shown.physicsRevision;
      const calls = vi.mocked(reflyRun).mock.calls.length;
      // Assert only the refusal text: a failed guard returns thousands of
      // time-series samples, which Vitest would otherwise dump in its diff.
      const refusal = await chartProps.onFullSeries!().then(() => null,
        (error: unknown) => error instanceof Error ? error.message : String(error));
      expect(refusal).toContain('press Launch');
      expect(vi.mocked(reflyRun).mock.calls).toHaveLength(calls);
      shown.physicsRevision = PHYSICS_REVISION;
      expect(Object.keys((await save()).flightData ?? {})).toEqual(['A']);
      await unmountAll();

      // Recreate a pre-release payload: identical input keys, different historical
      // output. Those numbers must survive, never acquire today's charts or optimum.
      const { physicsRevision: _revision, commentTypes: _types, ...unstamped } = fresh;
      const old = { ...unstamped, maxAltitude: 123, delayS: 8, recommendedDelayS: 8,
        safeLiftoffSpeed: false, comments: 'Historical safety report' };
      localStorage.setItem(RUNS_KEY, JSON.stringify([old]));
      host = await mountApp();
      await settle(50);
      await openTab(host, 'Results');
      expect(host.textContent).not.toContain('Show the last saved flight');
      expect(host.textContent).not.toContain('Show charts');
      vi.mocked(reflyRun).mockClear();
      await act(async () => { historyProps.onShowCharts!(old as SimRun); });
      await settle(50);
      expect(vi.mocked(reflyRun).mock.calls.length).toBe(0);
      await act(async () => {
        [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Show')!.click();
      });
      const row = host.querySelector<HTMLTableRowElement>('.sim-history .motor-row')
        ?? host.querySelector<HTMLTableRowElement>('tr.motor-row');
      expect(row).not.toBeNull();
      await act(async () => { row!.click(); });
      expect(host.textContent).toContain('the launch-guide and transition-shoulder physics');
      expect(host.textContent).toContain('Historical safety report');
      expect(host.textContent).toContain('Launch');
      expect(host.textContent).not.toContain('Show charts');
      const exported = await save();
      expect(exported.flightData).toEqual({});
      expect(Object.values(exported.motors ?? {})[0]!.delay).toBe(9);
      expect(storedRuns()).toEqual([old]);

      await launch(host);
      const newRun = storedRuns()[0]!;
      expect(newRun.id).not.toBe(old.id);
      expect(newRun.physicsRevision).toBe(PHYSICS_REVISION);
      expect(newRun.designKey).toBe(old.designKey);
      expect(newRun.motorSetKey).toBe(old.motorSetKey);
      expect(newRun.conditionsKey).toBe(old.conditionsKey);
      expect(newRun.maxAltitude).not.toBe(old.maxAltitude);
      expect(newRun.delayS).toBe(newRun.recommendedDelayS);
      expect(storedRuns()[1]).toEqual(old);
      expect(Object.keys((await save()).flightData ?? {})).toEqual(['A']);
    }, 30000,
  );
});

it('S2-b1 blocks Launch and Batch while a motor swap waits for its nozzle lookup', async () => {
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!;
  seedSession(tree, { [mount.id!]: await c6() });
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  await type(input(host, 'Nozzle exit diameter for Sustainer'), '5');
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  vi.mocked(nozzleForMotorId).mockImplementation(async () => { await gate; return null; });
  const sweep = vi.spyOn(batchSweep, 'runBatchSweep').mockResolvedValue({ stopped: false, rows: [] });
  try {
    const a8 = (await loadCatalogueMotor('Estes', 'A8', 3))!;
    await act(async () => { pickerProps.beginSelection?.(a8.label); });
    await act(async () => button(host, 'Batch simulate motors').click());
    await waitFor(() => !!host.querySelector('[aria-label="Batch simulate motors"]'), 'Batch during motor selection');
    const batch = host.querySelector<HTMLElement>('[aria-label="Batch simulate motors"]')!;
    const simulate = button(batch, 'Simulate');
    expect(simulate.disabled).toBe(true);
    expect(batch.textContent).toContain('Wait for the selected motor to finish loading before starting Batch.');
    await act(async () => simulate.click());
    expect(sweep).not.toHaveBeenCalled();

    await act(async () => { pickerProps.onSelect(a8.label, a8.spec, a8.meta); });
    await waitFor(() => host.textContent?.includes(a8.label) === true, 'the motor swap');
    const launchButton = host.querySelector<HTMLButtonElement>('.vitals-launch')!;
    expect(launchButton.disabled).toBe(true);
    await act(async () => { launchButton.click(); });
    expect(storedRuns()).toHaveLength(0);
    expect(simulate.disabled).toBe(true);
    expect(batch.textContent).toContain('Wait for the nozzle to update for the new motor before starting Batch.');
    await act(async () => simulate.click());
    expect(sweep).not.toHaveBeenCalled();
    expect(launchButton.disabled).toBe(true);
    await act(async () => { release(); await gate; });
    await waitFor(() => !host.querySelector<HTMLButtonElement>('.vitals-launch')!.disabled, 'the nozzle decision');
    expect(simulate.disabled).toBe(false);
    await act(async () => simulate.click());
    expect(sweep).toHaveBeenCalledOnce();
    expect(await sweep.mock.calls[0]![1].designFingerprint).toMatch(/^fp1:[a-f0-9]{64}$/);
    expect(sweep.mock.calls[0]![0].tree.components[0]!.nozzleExitDiameter).toBeUndefined();
    expect(input(host, 'Nozzle exit diameter for Sustainer').value).toBe('');
  } finally {
    release();
    sweep.mockRestore();
    vi.mocked(nozzleForMotorId).mockRestore();
  }
}, 30000);

it.each([false, true])('keeps a positive exit committed during a delayed motor swap (same value %s)', async sameValue => {
  const tree = withNozzle(defaultTree(), 0.012);
  const mount = motorMounts(tree)[0]!;
  const original = nozzleTestMotor('original-test', 'Original');
  const replacement = nozzleTestMotor('replacement-test', 'Replacement');
  seedSession(tree, { [mount.id!]: original });
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  const exit = () => input(host, 'Nozzle exit diameter for Sustainer');
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const lookup = vi.mocked(nozzleForMotorId);
  const originalLookup = lookup.getMockImplementation()!;
  lookup.mockImplementation(async (...args) => {
    if (args[0] !== replacement.meta.motorId) return originalLookup(...args);
    await gate;
    return null;
  });
  try {
    await act(async () => { pickerProps.onSelect(replacement.label, replacement.spec, replacement.meta); });
    const launchButton = host.querySelector<HTMLButtonElement>('.vitals-launch')!;
    expect(launchButton.disabled).toBe(true);
    await type(exit(), sameValue ? '12.0' : '18');
    await act(async () => { release(); await gate; });
    await waitFor(() => !launchButton.disabled, 'the nozzle decision');
    expect(Number(exit().value)).toBe(sameValue ? 12 : 18);
    expect(host.querySelector('[data-nozzle="cleared"]')).toBeNull();

    const undo = button(host, '↩ Undo');
    expect(undo.disabled).toBe(false);
    await act(async () => { undo.click(); });
    await waitFor(() => exit().value === '', 'Undo to clear the previous motor’s exit');
    await act(async () => { button(host, 'Redo').click(); });
    await waitFor(() => Number(exit().value) === (sameValue ? 12 : 18), 'Redo to restore the re-entered exit');
  } finally {
    release();
    lookup.mockImplementation(originalLookup);
  }
}, 30000);

it('reports a replaced Never motor as installed when clearing its typed exit', async () => {
  const tree = withNozzle(defaultTree(), 0.012);
  const mount = motorMounts(tree)[0]!;
  const original = nozzleTestMotor('original-test', 'Original');
  const replacement = nozzleTestMotor('replacement-test', 'Replacement');
  seedSession(tree, { [mount.id!]: original });
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  const ignition = [...host.querySelectorAll('label')].find(label => label.textContent === 'Ignition')!.control as HTMLSelectElement;
  await choose(ignition, 'never');
  expect(ignition.value).toBe('never');
  expect(Number(input(host, 'Nozzle exit diameter for Sustainer').value)).toBe(12);
  await act(async () => { pickerProps.onSelect(replacement.label, replacement.spec, replacement.meta); });
  const cleared = () => host.querySelector('[data-nozzle="cleared"]');
  await waitFor(() => cleared() !== null, 'the cleared exit notice');
  expect(cleared()?.textContent).toContain('No motor is set to fire in this stage');
  expect(cleared()?.textContent).not.toContain('No motor is loaded');
}, 30000);

it('J23-N changing a typed exit to a published motor leaves automatic blank and flies it', async () => {
  const tree = withNozzle(defaultTree(), 0.005);
  const mount = motorMounts(tree)[0]!.id!;
  seedSession(tree, { [mount]: await c6() });
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  const motor = (await loadCatalogueMotor('AeroTech', 'D13', 10))!;
  await act(async () => { pickerProps.onSelect(motor.label, motor.spec, motor.meta); });
  await waitFor(() => input(host, 'Nozzle exit diameter for Sustainer').value === ''
    && !host.querySelector<HTMLButtonElement>('.vitals-launch')!.disabled, 'automatic nozzle after motor change');
  await act(async () => host.querySelector<HTMLButtonElement>('.vitals-launch')!.click());
  await waitFor(() => storedRuns().length === 1, 'flight');
  expect(storedRuns()[0]!.nozzleStages).toEqual([tree.components[0]!.name]);
  const published = (await nozzleForMotorId(motor.meta.motorId))!.exitDiameterM;
  expect(vi.mocked(buildDesign).mock.calls.at(-1)![0].tree.components[0]!.nozzleExitDiameter).toBe(published);
  window.dispatchEvent(new Event('pagehide'));
  expect(storedSession().tree.components[0]!['nozzleExitDiameter']).toBeUndefined();
}, 30000);

it('J23-N blank different-motor CDX1 configurations each fly their own published exit', async () => {
  const host = await mountApp();
  await waitFor(() => Object.keys(storedSession()?.mountMotors ?? {}).length > 0, 'starter');
  const picker = input(host, 'Open a design file');
  Object.defineProperty(picker, 'files', { configurable: true, value: [new File([
    // This regression needs genuinely absent fields; the fixture's stated zeros
    // now mean OFF under Eric's r3 ruling.
    readFileSync(join(here, 'services/__fixtures__/Complex.Two-Stage.CDX1'), 'utf8')
      .replace(/<(Sustainer|Booster[12])Nozzle(?:Diameter)?>0<\/\1Nozzle(?:Diameter)?>/g, ''),
  ], 'Complex.Two-Stage.CDX1')] });
  await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
  await waitFor(() => shownName(host) === 'Complex.Two-Stage', 'CDX1 open');
  await openTab(host, 'Motors & Configuration');
  window.dispatchEvent(new Event('pagehide'));
  const configs = storedSession().savedConfigs!;
  expect(configs).toHaveLength(2);
  const exits: number[] = [];
  for (const cfg of configs) {
    await openTab(host, 'Motors & Configuration');
    window.dispatchEvent(new Event('pagehide'));
    if (storedSession().activeConfigId !== cfg.id) {
      // A previous typed exit must be deleted by the incoming null snapshot.
      await type(input(host, 'Nozzle exit diameter for Sustainer'), '7');
      const label = Object.values(cfg.motors)[0]!.label;
      await openConfigOverview(host);
      const apply = [...host.querySelectorAll<HTMLButtonElement>('button[aria-label^="Apply "]')]
        .find(b => b.getAttribute('aria-label')!.includes(label))!;
      await act(async () => apply.click());
    }
    await waitFor(() => !host.querySelector<HTMLButtonElement>('.vitals-launch')!.disabled, 'configuration ready');
    expect(input(host, 'Nozzle exit diameter for Sustainer').value).toBe('');
    const mm = Object.values(cfg.motors)[0]!;
    const published = (await nozzleForMotorId(mm.meta.motorId))!.exitDiameterM;
    exits.push(published);
    expect(input(host, 'Nozzle exit diameter for Sustainer').placeholder).toBe(fmtSi('motorDimensions', 'mm', published));
    const before = storedRuns().length;
    await act(async () => host.querySelector<HTMLButtonElement>('.vitals-launch')!.click());
    await waitFor(() => storedRuns().length === before + 1, 'configuration flight');
    expect(storedRuns().at(-1)!.nozzleStages).toContain('Sustainer');
    expect(vi.mocked(buildDesign).mock.calls.at(-1)![0].tree.components[0]!.nozzleExitDiameter).toBe(published);
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession().tree.components[0]!['nozzleExitDiameter']).toBeUndefined();
  }
  expect(exits[0]).not.toBe(exits[1]);
}, 60000);

it('S5-1 autosaves edits with only an orphaned motor after the nozzle lookup settles', async () => {
  resetNozzleDbCache();
  const curves = JSON.parse(readFileSync(join(here, 'data/motorCurves.json'), 'utf8')) as { curves: Record<string, unknown[]> };
  const row = MOTOR_DB.find(m => curves.curves[m.motorId]?.length && Number.isFinite(defaultDelay(m)))!;
  const motor = (await loadCatalogueMotor(row.manufacturerAbbrev, row.designation, defaultDelay(row) ?? 0))!;
  const tree = defaultTree();
  for (const mount of motorMounts(tree)) mount['motorMount'] = false;
  seedSession(tree, { 'deleted-mount': motor });
  const save = vi.spyOn(sessionService, 'saveSessionDebounced');
  try {
    const host = await mountApp();
    expect(motorMounts(storedSession().tree)).toHaveLength(0);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Orphan edit');
    await waitFor(() => save.mock.calls.some(([state]) => state.tree.name === 'Orphan edit'), 'edited autosave', 1500);
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession().tree.name).toBe('Orphan edit');
    expect(storedSession().mountMotors!['deleted-mount']).toEqual(motor);
  } finally { save.mockRestore(); }
}, 30_000);

it('J23-N Launch waits for the nozzle database on a first blank motor load', async () => {
  resetNozzleDbCache();
  const real = await vi.importActual<typeof import('./services/nozzleDb.js')>('./services/nozzleDb.js');
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  vi.mocked(loadNozzleDb).mockImplementation(async () => { await gate; return real.loadNozzleDb(); });
  const tree = defaultTree();
  const motor = (await loadCatalogueMotor('AeroTech', 'D13', 10))!;
  seedSession(tree, { [motorMounts(tree)[0]!.id!]: motor });
  const host = await mountApp();
  try {
    expect(publishedExitSync(motor.meta.motorId!)).toBeUndefined();
    expect(host.querySelector<HTMLButtonElement>('.vitals-launch')!.disabled).toBe(true);
    await act(async () => host.querySelector<HTMLButtonElement>('.vitals-launch')!.click());
    expect(storedRuns()).toHaveLength(0);
    await act(async () => { release(); await gate; });
    await waitFor(() => !host.querySelector<HTMLButtonElement>('.vitals-launch')!.disabled, 'nozzle database ready');
  } finally { release(); vi.mocked(loadNozzleDb).mockImplementation(real.loadNozzleDb); }
}, 30000);

it.each([false, true])('Dec21:S1b-b1 saves airfoil figures after the nozzle database loads (additive stage override: %s)', async additive => {
  resetNozzleDbCache();
  const real = await vi.importActual<typeof import('./services/nozzleDb.js')>('./services/nozzleDb.js');
  const nozzleLoader = nozzleData.load;
  const { default: nozzles } = await nozzleLoader();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const loader = vi.spyOn(nozzleData, 'load').mockImplementation(async () => { await gate; return nozzleLoader(); });
  let resumeSave!: () => void;
  const saveGate = new Promise<void>(resolve => { resumeSave = resolve; });
  vi.mocked(loadNozzleDb).mockImplementation(async () => {
    const db = await real.loadNozzleDb();
    await saveGate;
    return db;
  });
  vi.mocked(saveFile).mockClear();
  const tree = defaultTree();
  const stage = tree.components[0]!;
  const body = stage.children!.find(n => n.type === 'bodytube')!;
  body.children!.find(n => n.type === 'trapezoidfinset')!.crossSection = 'airfoil';
  if (additive) Object.assign(stage, { overrideMass: 0.1, overrideSubcomponentsMass: false });
  const curves = JSON.parse(readFileSync(join(here, 'data/motorCurves.json'), 'utf8')) as { curves: Record<string, unknown[]> };
  const dbMotor = MOTOR_DB.find(m => m.manufacturerAbbrev === 'AeroTech' && m.diameter === 18
    && Number.isFinite(defaultDelay(m)) && curves.curves[m.motorId]?.length
    && nozzles.motors.some(n => n.motorId === m.motorId && Number(n.exitDiameterM) > 0))!;
  const motor = (await loadCatalogueMotor(dbMotor.manufacturerAbbrev, dbMotor.designation, defaultDelay(dbMotor) ?? 0))!;
  seedSession(tree, { [motorMounts(tree)[0]!.id!]: motor });
  try {
    const host = await mountApp();
    expect(real.publishedExitSync(dbMotor.motorId)).toBeUndefined();
    await act(async () => button(host, 'Save As / Export').click());
    const before = vi.mocked(buildDesign).mock.results.at(-1)!.value;
    const lookupCount = vi.mocked(loadNozzleDb).mock.calls.length;
    await act(async () => button(host.querySelector('.file-menu')!, 'Save .rkt').click());
    expect(vi.mocked(loadNozzleDb).mock.calls.length).toBeGreaterThan(lookupCount);
    expect(saveFile).not.toHaveBeenCalled();
    await act(async () => { release(); await real.loadNozzleDb(); });
    expect(before).toHaveProperty('rocket');
    if ('rocket' in before) expect(() => before.rocket.componentInfo(body.id!)).toThrow();
    await act(async () => resumeSave());
    await waitFor(() => host.textContent!.includes('Save .rkt anyway') || host.textContent!.includes('Save .ork instead'), 'RockSim save preview');
    await act(async () => button(host, 'Save .rkt anyway').click());
    const [blob, options] = vi.mocked(saveFile).mock.lastCall!;
    expect(options.suggestedName).toMatch(/\.rkt$/);
    const xml = await (blob as Blob).text();
    const fins = xml.match(/<FinSet>[\s\S]*?<\/FinSet>/)?.[0] ?? '';
    expect(Number(fins.match(/<CalcMass>([^<]+)/)?.[1])).toBeGreaterThan(0);
    expect(Number(fins.match(/<CalcCG>([^<]+)/)?.[1])).toBeGreaterThan(0);
    if (additive) expect(Number(xml.match(/<Stage3Mass>([^<]+)/)?.[1])).toBeGreaterThan(100);
  } finally { release(); resumeSave(); loader.mockRestore(); vi.mocked(loadNozzleDb).mockImplementation(real.loadNozzleDb); }
}, 30000);

it('Dec21:S1b-b1 writes the rename made while Save .rkt waits for nozzle data', async () => {
  resetNozzleDbCache();
  const real = await vi.importActual<typeof import('./services/nozzleDb.js')>('./services/nozzleDb.js');
  let resumeSave!: () => void;
  const saveGate = new Promise<void>(resolve => { resumeSave = resolve; });
  vi.mocked(loadNozzleDb).mockImplementation(async () => { await saveGate; return real.loadNozzleDb(); });
  vi.mocked(saveFile).mockClear();
  const tree: RocketTree = { name: 'Before save', components: [{ type: 'stage', id: 'stage', children: [
    { type: 'bodytube', id: 'mount', motorMount: true, length: 0.3, outerRadius: 0.012, thickness: 0.001 },
  ] }] };
  seedSession(tree, { mount: await c6() });
  try {
    const host = await mountApp();
    await act(async () => button(host, 'Save As / Export').click());
    const lookups = vi.mocked(loadNozzleDb).mock.calls.length;
    await act(async () => button(host.querySelector('.file-menu')!, 'Save .rkt').click());
    expect(vi.mocked(loadNozzleDb).mock.calls.length).toBeGreaterThan(lookups);
    expect(saveFile).not.toHaveBeenCalled();
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Renamed during save');
    expect(host.querySelector('.design-save-status')?.textContent).toBe('Unsaved changes');
    await act(async () => { resumeSave(); await real.loadNozzleDb(); });
    expect(host.querySelector('[role="dialog"]')?.textContent).toBeUndefined();
    expect(saveFile).toHaveBeenCalledOnce();
    const [blob, options] = vi.mocked(saveFile).mock.lastCall!;
    expect.soft(options.suggestedName).toBe('Renamed_during_save.rkt');
    expect.soft(await (blob as Blob).text()).toContain('<Name>Renamed during save</Name>');
    expect.soft(host.querySelector('.design-file-name')?.getAttribute('title')).toMatch(/^Downloaded as Renamed_during_save\.rkt\./);
    expect(host.querySelector('.design-save-status')?.textContent).toMatch(/^Saved as \.rkt/);
  } finally {
    resumeSave();
    vi.mocked(loadNozzleDb).mockImplementation(real.loadNozzleDb);
  }
}, 30000);

it('Dec21:S1b-b1 rechecks pending nozzle follow after Save .CDX1 starts waiting', async () => {
  resetNozzleDbCache();
  const real = await vi.importActual<typeof import('./services/nozzleDb.js')>('./services/nozzleDb.js');
  let resumeSave!: () => void;
  const saveGate = new Promise<void>(resolve => { resumeSave = resolve; });
  vi.mocked(loadNozzleDb).mockImplementation(async () => { await saveGate; return real.loadNozzleDb(); });
  let finishFollow!: () => void;
  const followGate = new Promise<void>(resolve => { finishFollow = resolve; });
  vi.mocked(nozzleForMotorId).mockImplementation(async () => { await followGate; return null; });
  vi.mocked(saveFile).mockClear();
  const tree = defaultTree();
  const original = await c6();
  const replacement = (await loadCatalogueMotor('Estes', 'A8', 3))!;
  seedSession(tree, { [motorMounts(tree)[0]!.id!]: original });
  try {
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await act(async () => button(host, 'Save As / Export').click());
    const save = button(host.querySelector('.file-menu')!, 'Save .CDX1');
    expect(save.disabled).toBe(false);
    const lookups = vi.mocked(loadNozzleDb).mock.calls.length;
    await act(async () => save.click());
    expect(vi.mocked(loadNozzleDb).mock.calls.length).toBeGreaterThan(lookups);
    await type(input(host, 'Nozzle exit diameter for Sustainer'), '5');
    await act(async () => { pickerProps.onSelect(replacement.label, replacement.spec, replacement.meta); });
    await act(async () => button(host, 'Save As / Export').click());
    expect(button(host.querySelector('.file-menu')!, 'Save .CDX1').disabled).toBe(true);
    await act(async () => { resumeSave(); await real.loadNozzleDb(); });
    expect.soft(host.textContent).toContain('Wait for the nozzle to update for the new motor before saving or sharing');
    expect.soft(host.textContent).not.toContain('Save .CDX1 anyway');
    expect(saveFile).not.toHaveBeenCalled();
  } finally {
    resumeSave();
    await act(async () => finishFollow());
    vi.mocked(loadNozzleDb).mockImplementation(real.loadNozzleDb);
    vi.mocked(nozzleForMotorId).mockImplementation(real.nozzleForMotorId);
  }
}, 30000);

it('KS2 r3 Launch waits for typed mixed-motor shares and reports a failed lookup', async () => {
  resetNozzleDbCache();
  const real = await vi.importActual<typeof import('./services/nozzleDb.js')>('./services/nozzleDb.js');
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  vi.mocked(loadNozzleDb).mockImplementation(async () => { await gate; return real.loadNozzleDb(); });
  const loader = vi.spyOn(nozzleData, 'load').mockRejectedValue(new Error('offline chunk'));
  const tree = withNozzle(defaultTree(), 0.003);
  const mount = motorMounts(tree)[0]!;
  const body = tree.components[0]!.children!.find(n => n.type === 'bodytube')!;
  const motor = await c6();
  seedSession(addChild(tree, body.id!, { ...mount, id: 'second' }), {
    [mount.id!]: motor,
    second: { ...motor, meta: { ...motor.meta, motorId: 'other' }, ignition: { event: 'launch', delay: 1 } },
  });
  const host = await mountApp();
  try {
    expect(host.querySelector<HTMLButtonElement>('.vitals-launch')!.disabled).toBe(true);
    expect(storedRuns()).toHaveLength(0);
    expect(flightDesignFingerprint).not.toHaveBeenCalled();
    await act(async () => { release(); await gate; });
    await waitFor(() => !host.querySelector<HTMLButtonElement>('.vitals-launch')!.disabled, 'typed shares lookup settled');
    await launch(host);
    expect(storedRuns()[0]!.comments).toContain('divided equally per motor copy');
    expect(storedRuns()[0]!.comments).toContain('thrust and power-on drag');
  } finally {
    release(); loader.mockRestore(); vi.mocked(loadNozzleDb).mockImplementation(real.loadNozzleDb);
  }
}, 30000);

it('KS2 r3 App rebuilds typed shares after a refused motor without a published exit', async () => {
  const tree = withNozzle(defaultTree(), 0.003);
  const mount = motorMounts(tree)[0]!;
  const body = tree.components[0]!.children!.find(n => n.type === 'bodytube')!;
  const design = addChild(addChild(tree, body.id!, { ...mount, id: 'second' }), body.id!, { ...mount, id: 'bad' });
  const motor = await c6();
  seedSession(design, {
    [mount.id!]: { ...motor, meta: { ...motor.meta, motorId: 'first' } },
    second: { ...motor, meta: { ...motor.meta, motorId: 'second' }, ignition: { event: 'launch', delay: 1 } },
    bad: { ...motor, meta: { ...motor.meta, motorId: 'bad' },
      spec: { ...motor.spec, masses: motor.spec.masses.map((x, i, all) => i === all.length - 1 ? -0.001 : x) } },
  });
  const previousLookup = vi.mocked(publishedExitSync).getMockImplementation()!;
  vi.mocked(publishedExitSync).mockImplementation(id => id === 'bad' ? null : id === 'first' ? 0.01 : 0.02);
  try {
    const host = await mountApp();
    await waitFor(() => !host.querySelector<HTMLButtonElement>('.vitals-launch')!.disabled, 'accepted typed flight');
    const builtTree = vi.mocked(buildDesign).mock.calls.at(-1)![0].tree;
    expect(motorMounts(engineTree(builtTree)).map(n => n['nozzleExitWeight']))
      .toEqual([0.01 ** 2, 0.02 ** 2, undefined]);
    await launch(host);
    expect(storedRuns()).toHaveLength(1);
    await waitFor(() => !!storedRuns()[0]?.designFingerprint, 'stored fingerprint');
    expect(vi.mocked(flightDesignFingerprint).mock.calls[0]?.[2]).toEqual(['bad']);
  } finally { vi.mocked(publishedExitSync).mockImplementation(previousLookup); }
}, 30000);

it('J23-N visiting Motors keeps Batch mirror skipping available for automatic exits', async () => {
  const tree = defaultTree();
  const original = motorMounts(tree)[0]!;
  const body = tree.components[0]!.children!.find(n => n.type === 'bodytube')!;
  body.outerRadius = 0.05;
  body.children!.find(n => n.type === 'trapezoidfinset')!.finCount = 4;
  body.children!.find(n => n.type === 'parachute')!.deployEvent = 'apogee';
  body.children = [...body.children!.filter(n => n.id !== original.id), ...Array.from({ length: 4 }, (_, i) => ({
    ...original, id: `ring-${i}`, name: `Ring ${i + 1}`, cluster: 'single',
    radialPosition: 0.025, radialDirection: i * Math.PI / 2,
  }))];
  const motor = (await loadCatalogueMotor('AeroTech', 'D13', 10))!;
  seedSession(tree, Object.fromEntries(motorMounts(tree).map(m => [m.id!, motor])));
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  await waitFor(() => !!host.querySelector('[data-nozzle="published"]'), 'automatic exit');
  expect(input(host, 'Nozzle exit diameter for Sustainer').value).toBe('');
  await act(async () => button(host, 'Batch simulate motors').click());
  await waitFor(() => !!host.querySelector('[aria-label="Batch simulate motors"]'), 'Batch');
  expect(batchProps.tree.components[0]!['nozzleExitDiameter']).toBeUndefined();
  const check = (text: string) => [...host.querySelectorAll('label')]
    .find(l => l.textContent?.includes(text))!.querySelector<HTMLInputElement>('input')!;
  if (!check('Use all 4 matching mounts').checked) {
    await act(async () => check('Use all 4 matching mounts').click());
  }
  await act(async () => check('mixed 2+2').click());
  expect(check('Skip mirror arrangements').disabled).toBe(false);
}, 30000);

it('J23-N CDX1 writes the flown automatic exit while the design stays blank', async () => {
  const tree = defaultTree();
  const motor = (await loadCatalogueMotor('AeroTech', 'D13', 10))!;
  seedSession(tree, { [motorMounts(tree)[0]!.id!]: motor });
  const host = await mountApp();
  await waitFor(() => !host.querySelector<HTMLButtonElement>('.vitals-launch')!.disabled, 'nozzle ready');
  await act(async () => button(host, 'Save As / Export').click());
  await act(async () => button(host, 'Save .CDX1').click());
  // The first .CDX1 save loads RASAero's motor names before the dialog comes up (CDX1-NAMES-1).
  const confirm = () => [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Save .CDX1 anyway');
  await waitFor(() => confirm() !== undefined, 'CDX1 loss preview');
  await act(async () => confirm()!.click());
  await waitFor(() => vi.mocked(exportCdx1).mock.calls.some(([arg]) => !arg.dryRun), 'CDX1 writer');
  const args = vi.mocked(exportCdx1).mock.calls.find(([arg]) => !arg.dryRun)![0];
  expect(args.tree.components[0]!['nozzleExitDiameter']).toBeCloseTo((await nozzleForMotorId(motor.meta.motorId))!.exitDiameterM, 12);
  window.dispatchEvent(new Event('pagehide'));
  expect(storedSession().tree.components[0]!['nozzleExitDiameter']).toBeUndefined();
}, 30000);
