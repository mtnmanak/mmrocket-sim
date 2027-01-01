// @vitest-environment happy-dom
import { flushTestAutosave } from './appTestAutosave.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, StrictMode } from 'react';
import type { Window as HappyWindow } from 'happy-dom';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { createRoot, type Root } from 'react-dom/client';
import { App } from './App.js';
import { DEFAULT_CONDITIONS } from './components/LaunchPanel.js';
import { PrefsProvider } from './prefs/PrefsContext.js';
import { testMotor, testResolution } from './services/autoDelay.testSupport.js';
import { autosavedDesignFile } from './services/autosaveBackup.js';
import { padMassSetKey } from './services/configSync.js';
import { flyLaunch, reflyRun } from './services/flightRunner.js';
import { catalogueMotorMass } from './services/hardwareMass.js';
import { MOTOR_DB, setCatalogueOverlay } from './services/motorDb.js';
import { discardCatalogueOverlay } from './services/catalogueOverlay.js';
import { CURVE_IMPULSE_POLICY } from './services/curveImpulsePolicy.mjs';
import { coastFromSim } from './services/flightLog/coastFromSim.js';
import type { LogAnswer, LogRequest } from './services/realFlightLog.js';
import * as realFlightStore from './services/realFlightStore.js';
import { applyCatalogueCurveChoice, type RepairedMotorSpec } from './services/thrustcurve.js';
import { loadCatalogueMotor } from './services/motorMatch.js';
import * as nozzleDb from './services/nozzleDb.js';
import * as flownNozzles from './services/flownNozzles.js';
import { importOrk } from './services/orkFile.js';
import * as orkFiles from './services/orkFile.js';
import * as saveFiles from './services/saveFile.js';
import * as swUpdate from './services/swUpdate.js';
import * as workspace from './hooks/useWorkspaceTab.js';
import type { SessionState } from './services/session.js';
import { PHYSICS_REVISION, type SimRun } from './services/simReport.js';
import type { FlightTree, MountMotor } from './model/design.js';
import { addChild, addStage, defaultTree, findNode, FLIGHT_NOZZLE_WEIGHT, motorMounts, updateNode, type FlightNozzleNode } from './tree/treeModel.js';
import { APP_VERSION } from './version.js';

/**
 * LAUNCH AND RE-FLY STATE, rendered (audit 2026-09-30, Step 2): what App hands
 * the flight runner when it flies and re-flies a design, and what it does with
 * what comes back. services/flightRunner.test.ts flies the protocol itself;
 * this is App's half — the build's refusals passed on, the gates on its
 * buttons, and which design a flight's results land on.
 *
 * The harness is App.render.test.tsx's: the real TeaVM kernel, the bundled
 * catalogue and curves, fetch stubbed to fail as offline. The flight runner's
 * two entry points are passed straight through with a handle, so a test can
 * count the re-flies and hold a Launch at its await; the flight-plots block
 * and the run table are passed through with their props kept, so a test can
 * call what App hands them the way any other caller could.
 */
vi.mock('./services/flightRunner.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/flightRunner.js')>();
  return { ...real, flyLaunch: vi.fn(real.flyLaunch), reflyRun: vi.fn(real.reflyRun) };
});
type ChartsProps = Parameters<typeof import('./components/FlightCharts.js').FlightCharts>[0];
let charts: ChartsProps | null = null;
vi.mock('./components/FlightCharts.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./components/FlightCharts.js')>();
  return {
    ...real,
    FlightCharts: (p: ChartsProps) => {
      charts = p;
      return <real.FlightCharts {...p} />;
    },
  };
});
type HistoryProps = Parameters<typeof import('./components/SimResults.js').SimHistory>[0];
let history: HistoryProps | null = null;
vi.mock('./components/SimResults.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./components/SimResults.js')>();
  return {
    ...real,
    SimHistory: (p: HistoryProps) => {
      history = p;
      return <real.SimHistory {...p} />;
    },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// happy-dom has no canvas, and a Launch lands on the Results tab's uPlot
// charts (the same stand-in App.session.test.tsx uses).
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

// 60 s, not 8 or 20: these waits cover real-kernel flights, which take 1-2 s locally but ran past 8 s on a loaded CI
// shard (v0.239: the pod-motor re-fly test timed out on its FIRST save in two of four CI runs, never locally) and past
// 20 s in the v0.240 API deploy run 49177558817 (21.1 s; the whole test takes 1.9 s locally under Node 22).
// A wait that is met early costs nothing; the per-test timeouts still bound a real hang.
async function waitFor(pred: () => boolean, what: string, timeoutMs = 60_000): Promise<void> {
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
  // pagehide first: it is what flushes the debounced autosave on a real close.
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

const hasButton = (host: ParentNode, text: string): boolean =>
  [...host.querySelectorAll('button')].some((b) => b.textContent?.includes(text));

/** How many runs Saved simulations holds. */
const runs = (): number => (JSON.parse(localStorage.getItem(RUNS_KEY) ?? '[]') as unknown[]).length;

const syntheticFlightMotor = (): MountMotor => {
  const motor = testMotor(false, 5);
  return { ...motor, spec: { ...motor.spec, diameter: 0.018, length: 0.07, cgX: 0.035,
    times: [0, 0.1, 1, 1.5], thrusts: [0, 12, 5, 0], masses: [0.022, 0.02, 0.016, 0.012] } };
};

/** The vitals strip's Launch button, pressed. */
async function launch(host: HTMLElement): Promise<void> {
  await act(async () => {
    [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Launch')!.click();
  });
}

/** CI-FLAKE-2 (14 Dec 2026): Launch is disabled while the configuration loads (App canLaunch); on a loaded CI shard
 * a click can land before that, does nothing, and the save never comes. Click only once Launch is enabled, and say
 * what the button showed if it never is. */
async function launchWhenReady(host: HTMLElement): Promise<void> {
  const find = () => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Launch');
  await waitFor(() => !!find() && !find()!.disabled,
    `Launch to be enabled (found: ${!!find()}, disabled: ${find()?.disabled}; notice: ${document.querySelector('.notice-bar')?.textContent ?? 'none'})`);
  await launch(host);
}

/** The Saved simulations panel, opened. */
async function openHistory(host: HTMLElement): Promise<HTMLElement> {
  const panel = [...host.querySelectorAll('h2')]
    .find((h) => h.textContent?.startsWith('Saved simulations'))!.parentElement!;
  if (hasButton(panel, 'Show')) await act(async () => { button(panel, 'Show').click(); });
  return panel;
}

/**
 * The input named `words…`: by its aria-label, or — a Launch conditions box,
 * named by its visible label alone — through the label's real association
 * (`label.control`), the label's own words read without the unit chip.
 */
function input(host: HTMLElement, words: string): HTMLInputElement {
  const own = (l: HTMLLabelElement) => {
    const c = l.cloneNode(true) as HTMLLabelElement;
    c.querySelectorAll('select').forEach((x) => x.remove());
    return (c.textContent ?? '').replace(/\s+/g, ' ').trim();
  };
  const el = [...host.querySelectorAll('input')].find((i) => i.getAttribute('aria-label')?.startsWith(words))
    ?? [...host.querySelectorAll('label')].find((l) => own(l).startsWith(words))?.control;
  if (!(el instanceof HTMLInputElement)) throw new Error(`no input "${words}"`);
  return el;
}

/** Native setter + input event — how React sees a real keystroke. */
async function type(el: HTMLInputElement | HTMLTextAreaElement, text: string): Promise<void> {
  await act(async () => {
    const prototype = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** A workspace tab, pressed. */
async function openTab(host: HTMLElement, name: 'Design' | 'Motors & Configuration' | 'Results' | 'Fly'): Promise<void> {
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

/** `file` chosen in the header's Open… picker, as a user choosing it does. */
async function pick(host: HTMLElement, file: File): Promise<void> {
  const picker = input(host, 'Open a design file');
  Object.defineProperty(picker, 'files', { configurable: true, value: [file] });
  await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
}

function storedSession(): SessionState | null {
  const raw = localStorage.getItem(SESSION_KEY);
  return raw ? JSON.parse(raw) as SessionState : null;
}

/** The starter motor has landed and been autosaved: a first visit is settled. */
const starterStored = () => Object.keys(storedSession()?.mountMotors ?? {}).length > 0;

/** The rocket's name as the vitals strip shows it, on every tab. */
const shownName = (host: HTMLElement) => host.querySelector('.vitals-item-name .vitals-value')?.textContent;

const hasHeading = (host: HTMLElement, start: string): boolean =>
  [...host.querySelectorAll('h2')].some((h) => h.textContent?.startsWith(start));

/**
 * The next Launch, held between its click and its flight — the window the
 * auto-delay solver's yields leave open, for as long as a test needs it. `land`
 * lets it fly. `upgrade` has it cross Mach 0.9 on the way, as an Auto-aero
 * design does: the runner's own upgrade is flown in flightRunner.test.ts, and
 * what matters here is what App does with the callback, which the runner
 * calls only after its last await. `fail` has it throw instead, as a flight
 * the solver refuses does.
 */
function holdLaunch({ upgrade = false, fail, maxMachNumber, stopped }: {
  upgrade?: boolean; fail?: string; maxMachNumber?: number; stopped?: 'abort' | 'time limit';
} = {}): {
  land: () => Promise<void>;
} {
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const real = vi.mocked(flyLaunch).getMockImplementation()!;
  vi.mocked(flyLaunch).mockImplementationOnce(async (rocket, launchInput) => {
    await gate;
    if (fail !== undefined) throw new Error(fail);
    let flight = await real(rocket, launchInput);
    if (maxMachNumber !== undefined) {
      flight = { ...flight, result: { ...flight.result, summary: { ...flight.result.summary, maxMachNumber } } };
    }
    if (stopped) {
      const events = flight.result.events.filter(event => event.type !== 'GROUND_HIT');
      if (stopped === 'abort') events.push({ type: 'SIM_ABORT', time: 0, cause: 'NO_LIFTOFF' });
      flight = { ...flight, result: { ...flight.result, events } };
    }
    if (!upgrade) return flight;
    launchInput.onSupersonicUpgrade();
    return { ...flight, usedSupersonic: true };
  });
  return { land: () => act(async () => { open(); }) };
}

beforeEach(() => {
  // Download tests can leave Happy DOM at a blob URL, which cannot resolve a worker script path.
  (window as unknown as HappyWindow).happyDOM.setURL('http://localhost:3000/');
  charts = null;
  history = null;
  vi.mocked(flyLaunch).mockClear();
  vi.mocked(reflyRun).mockClear();
  localStorage.clear();
  // Start on the Design tab with the tour off, as a returning desktop user would.
  localStorage.setItem('online-openrocket.workspace.v1', 'design');
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true }));
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline (test)'); }));
});

afterEach(async () => {
  await unmountAll();
  flushTestAutosave();
  setCatalogueOverlay(null);
  vi.unstubAllGlobals();
});

/** The starter rocket with a two-pod set on its body tube, the pods' mount `pod-mmt`. */
const podTree = (t: RocketTree): RocketTree => {
  const body = t.components[0]!.children!.find((n) => n.type === 'bodytube')!;
  return addChild(t, body.id!, {
    type: 'podset', id: 'pods', name: 'Side pods', instanceCount: 2, children: [{
      type: 'bodytube', id: 'pod-bt', name: 'Pod tube', length: 0.1, outerRadius: 0.01, thickness: 0.0005,
      children: [{
        type: 'innertube', id: 'pod-mmt', name: 'Pod MMT', motorMount: true,
        length: 0.07, outerRadius: 0.0095, thickness: 0.0003,
      } as ComponentNode],
    } as ComponentNode],
  } as ComponentNode);
};

/**
 * A MOTOR THE BUILD REFUSED IS LEFT OUT OF EVERY RE-FLY, AS IT WAS OUT OF THE
 * LAUNCH (audit 2026-09-30). Launch stores the delay vector for the mounts it
 * flew; App checked it against every assigned mount and passed the re-fly no
 * refusals, so on a design whose pod motor the kernel refused, "Show charts"
 * was hidden for every run and the flight-data download refused with "Saved
 * mount delays are incomplete" — and a fresh Launch could not clear either.
 * The refusal here is the kernel's own (a curve ending below zero mass), not an
 * unknown ignition event, which the flight runner can see for itself: only the
 * build knows about this one, so only App can pass it on.
 */
describe('a design whose pod motor the kernel refused', () => {
  it('still re-flies its runs: the flight-data download, and Show charts on a stored run', async () => {
    const created = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    const revoked = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    try {
      const tree = podTree(defaultTree());
      const core = motorMounts(tree).find((m) => m.id !== 'pod-mmt')!.id!;
      const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
      const refused = {
        ...c6,
        spec: { ...c6.spec, masses: c6.spec.masses.map((m, i, all) => (i === all.length - 1 ? -0.001 : m)) },
      };
      localStorage.setItem(SESSION_KEY, JSON.stringify({
        tree, mountMotors: { [core]: c6, 'pod-mmt': refused },
        launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
      }));
      const host = await mountApp();
      await settle(50);
      // The build refused the pod's motor, and says so — else nothing below is tested.
      expect(document.querySelector('.notice-bar')?.textContent).toContain('ends at a negative mass');

      await launchWhenReady(host);
      await waitFor(() => runs() === 1, 'the flight to be saved');
      await settle(0);
      // 1. The flight-data download re-flies the flight on screen.
      await act(async () => { button(host, '⬇ Flight data (.csv)').click(); });
      await waitFor(() => created.mock.calls.length > 0
        || (document.body.textContent ?? '').includes('Saved mount delays'), 'the flight data to download');
      expect(document.body.textContent).not.toContain('Saved mount delays');
      expect(created).toHaveBeenCalled();

      // 2. A second flight, so the first is a stored run with no plots in memory:
      // its 📈 Charts is offered, and re-flies it.
      await launchWhenReady(host);
      await waitFor(() => runs() === 2, 'the second flight to be saved');
      await settle(0);
      await openHistory(host);
      expect(hasButton(host, '📈 Charts'), 'Show charts is offered on the stored run').toBe(true);
      const chartsButton = button(host, '📈 Charts');
      chartsButton.focus();
      // Enter on a native button dispatches a click with detail 0.
      await act(async () => { chartsButton.click(); });
      // Every button of a re-fly in progress reads ⏳ — wait until none does.
      await waitFor(() => !hasButton(host, '⏳'), 'the re-fly to finish');
      expect(document.body.textContent).not.toContain('Saved mount delays');
      // Its series are in memory now: the button has gone, and the plots are drawn.
      expect(hasButton(host, '📈 Charts')).toBe(false);
      const heading = [...host.querySelectorAll('h2')].find((h) => h.textContent === 'Flight plots');
      expect(heading).toBeDefined();
      expect(document.activeElement).toBe(heading);
    } finally {
      created.mockRestore();
      revoked.mockRestore();
    }
  }, 180_000); // three real-kernel flights: room for a slow CI shard (v0.239, v0.240)
});

/**
 * AN AUTO MOTOR BESIDE ONE THE KERNEL REFUSED (verifier's review of audit
 * 2026-09-30, Step 2): the same root cause as the re-fly above, where a flight's
 * Auto delays are read back. Launch stores the delay vector of the mounts it
 * flew, the core alone here, and that vector was checked against every
 * ASSIGNED mount, a length that can never match while the pods' motor is
 * refused. Pressing Launch again could not change that.
 */
describe('an Auto motor beside a pod motor the kernel refused', () => {
  /**
   * podTree with the core's Estes C6-5 on Auto delay and the pods' C6 on a
   * curve the kernel refuses (its last mass below zero), mounted and flown
   * once. Returns the delay the core's Auto flew, from the stored run.
   */
  async function flownWithRefusedPodMotor(): Promise<{ host: HTMLElement; flownS: number }> {
    const tree = podTree(defaultTree());
    const core = motorMounts(tree).find((m) => m.id !== 'pod-mmt')!.id!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const refused = {
      ...c6,
      spec: { ...c6.spec, masses: c6.spec.masses.map((m, i, all) => (i === all.length - 1 ? -0.001 : m)) },
    };
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree, mountMotors: { [core]: { ...c6, meta: { ...c6.meta, autoDelay: true } }, 'pod-mmt': refused },
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
    }));
    const host = await mountApp();
    await settle(50);
    expect(document.querySelector('.notice-bar')?.textContent).toContain('ends at a negative mass');
    await launch(host);
    await waitFor(() => runs() === 1, 'the flight to be saved');
    await settle(50);
    // The case itself: a vector of the core alone, its Auto delay settled.
    const [run] = JSON.parse(localStorage.getItem(RUNS_KEY)!) as SimRun[];
    expect(run!.delayResolution!.mounts.map((m) => [m.mountId, m.mode])).toEqual([[core, 'auto']]);
    return { host, flownS: run!.delayResolution!.mounts[0]!.flownDelay as number };
  }

  it('its card says the flight just flown is current, not a previous one', async () => {
    const { host, flownS } = await flownWithRefusedPodMotor();
    await openTab(host, 'Motors & Configuration');
    const card = [...host.querySelectorAll('.mount-card p.field-hint')]
      .map((p) => p.textContent ?? '').find(t => t.includes('nearest delay sold'));
    expect(card).toMatch(new RegExp(`^Optimum [\\d.]+ s; nearest delay sold: ${flownS} s`));
  }, 30000);

  /**
   * A Save writes the delay Auto flew, not the motor's provisional 5 s, and so
   * does not ask for the Launch that has just happened. A .rkt and a share
   * link read the same delays (orkFlightData.flownAutoDelays).
   */
  it('Save .ork keeps the delay its Auto flew, and asks for no other Launch', async () => {
    const created = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    const revoked = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    try {
      const { host, flownS } = await flownWithRefusedPodMotor();
      await act(async () => { button(host, 'Save As / Export').click(); });
      await act(async () => { button(host.querySelector('.file-menu')!, 'Save .ork').click(); });
      await waitFor(() => (document.body.textContent ?? '').includes('is on Auto (optimal) delay'), 'the save line');
      const said = document.body.textContent ?? '';
      expect(said).toContain(`it is saved at ${flownS} s, the delay it flies on Auto`);
      expect(said).not.toContain('Launch, then save');
    } finally {
      created.mockRestore();
      revoked.mockRestore();
    }
  }, 30000);

  /**
   * AUTO-DELAY (board, 2026-10-11): the same flight, read once its
   * configuration is no longer the active one. App builds only the active
   * configuration, so another one's build refusals were unknown and its
   * stored run went unread: switch to a second configuration and Save .ork
   * wrote the first one's Auto mount at its provisional 5 s under "Launch,
   * then save", which no Launch of the second configuration could answer.
   * The run now records the mounts its build refused.
   */
  it('Save .ork keeps that delay after switching to another configuration', async () => {
    const created = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    const revoked = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    try {
      const tree = podTree(defaultTree());
      const core = motorMounts(tree).find((m) => m.id !== 'pod-mmt')!.id!;
      const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
      const refused = {
        ...c6,
        spec: { ...c6.spec, masses: c6.spec.masses.map((m, i, all) => (i === all.length - 1 ? -0.001 : m)) },
      };
      const motorsA = { [core]: { ...c6, meta: { ...c6.meta, autoDelay: true } }, 'pod-mmt': refused };
      localStorage.setItem(SESSION_KEY, JSON.stringify({
        tree, mountMotors: motorsA, launch: DEFAULT_CONDITIONS,
        savedConfigs: [
          { id: 'A', name: 'Auto', isDefault: true, motors: motorsA },
          { id: 'B', name: 'Fixed', isDefault: false, motors: { [core]: c6 } },
        ], activeConfigId: 'A', appVersion: APP_VERSION, savedAt: Date.now(),
      }));
      const host = await mountApp();
      await settle(50);
      await launch(host);
      await waitFor(() => runs() === 1, 'the flight to be saved');
      await settle(50);
      const [run] = JSON.parse(localStorage.getItem(RUNS_KEY)!) as SimRun[];
      expect(run!.delayResolution!.mounts.map((m) => [m.mountId, m.mode])).toEqual([[core, 'auto']]);
      expect(run!.refusedMountIds).toEqual(['pod-mmt']);
      const flownS = run!.delayResolution!.mounts[0]!.flownDelay as number;
      expect(flownS).not.toBe(5);
      await openTab(host, 'Motors & Configuration');
      await openConfigOverview(host);
      await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label^="Apply Fixed"]')!.click(); });
      await settle(50);
      window.dispatchEvent(new Event('pagehide'));
      expect(storedSession()?.activeConfigId ?? null).toBe('B');
      await act(async () => { button(host, 'Save As / Export').click(); });
      await act(async () => { button(host.querySelector('.file-menu')!, 'Save .ork').click(); });
      await waitFor(() => (document.body.textContent ?? '').includes('is on Auto (optimal) delay'), 'the save line');
      const said = document.body.textContent ?? '';
      expect(said).toContain(`it is saved at ${flownS} s, the delay it flies on Auto`);
      expect(said).not.toContain('Launch, then save');
    } finally {
      created.mockRestore();
      revoked.mockRestore();
    }
  }, 30000);
});

/**
 * THE CRASH FILE WRITES AN AUTO MOUNT AT THE DELAY IT FLEW (audit 2026-09-30,
 * item 23). The crash-recovery download builds its .ork from the stored
 * session alone (services/autosaveBackup.ts), and it wrote the provisional
 * delay: the runs that say what Auto flies are judged against the build and
 * the model, and a crash leaves neither. So App stores what a Save would write
 * with the autosave, and the crash file writes that.
 */
describe('the crash-recovery file, after an Auto flight', () => {
  it('writes the Auto mount at the delay it flew, as Save .ork does', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const provisional = 0;
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree, appVersion: APP_VERSION, savedAt: Date.now(), launch: DEFAULT_CONDITIONS,
      mountMotors: { [mount]: { ...c6, spec: { ...c6.spec, ejectionDelay: provisional }, meta: { ...c6.meta, autoDelay: true } } },
    }));
    const host = await mountApp();
    await settle(600);
    // Before any flight there is nothing to store, and nothing is stored.
    expect(storedSession()).not.toHaveProperty('flownAutoDelays');
    await launch(host);
    await waitFor(() => runs() === 1, 'the flight to be saved');
    const [run] = JSON.parse(localStorage.getItem(RUNS_KEY)!) as SimRun[];
    const flownS = run!.delayResolution!.mounts[0]!.flownDelay as number;
    // Else the file at its provisional delay would pass.
    expect(flownS).not.toBe(provisional);
    await settle(600); // the autosave's debounce
    expect(storedSession()?.flownAutoDelays).toEqual({ '': { [mount]: flownS } });
    const back = importOrk(autosavedDesignFile()!.data);
    expect(back.motors[motorMounts(back.tree)[0]!.id!]?.delay).toBe(flownS);
  }, 30000);
});

/**
 * A RE-FLY WAITS FOR A LAUNCH (audit 2026-09-30). "Show charts" and the
 * flight-data download re-fly on the same engine handle a Launch is flying,
 * and an auto-delay Launch yields between up to eight probes, so the UI is
 * live mid-solve. Neither checked: a re-fly's `finally` hands the handle back
 * on the CURRENT model, so on an Auto design the probe had upgraded, the rest
 * of the Launch — probes and final flight — flew Classic under an
 * auto-supersonic stamp, a wrong apogee saved under the wrong label. Here the
 * Launch is held at its await and every way in is tried: the buttons, and the
 * two paths themselves, called the way any other caller could call them.
 */
describe('Show charts and the flight-data download, while a Launch holds the engine', () => {
  it('wait: their buttons say so, the paths refuse, and both work once it has landed', async () => {
    const created = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    const revoked = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    try {
      const host = await mountApp();
      await waitFor(starterStored, 'the starter motor to be autosaved');
      // Two flights: the second's plots are on screen, the first is a stored run.
      await launch(host);
      await waitFor(() => runs() === 1, 'the first flight to be saved');
      await launch(host);
      await waitFor(() => runs() === 2, 'the second flight to be saved');
      await settle(0);
      await openHistory(host);

      const { land } = holdLaunch();
      await launch(host);
      await settle(50); // past the Launch's paint: in flight, and held there
      expect(vi.mocked(flyLaunch)).toHaveBeenCalledTimes(3);
      // The buttons wait, and the download says why.
      expect(button(host, '⬇ Flight data (.csv)').disabled, 'the download').toBe(true);
      expect(host.querySelector('#flight-data-stale')?.textContent).toBe('Not available while a flight is running.');
      expect(button(host, '📈 Charts').disabled, 'the stored run’s Show charts').toBe(true);
      // Behind them, the two paths refuse whoever calls them.
      await expect(charts!.onFullSeries!()).rejects.toThrow('a flight is running');
      const stored = history!.runs.find((r) => history!.canShowCharts!(r))!;
      await act(async () => { history!.onShowCharts!(stored); });
      await settle(50);
      expect(vi.mocked(reflyRun), 'nothing re-flew on the Launch’s handle').not.toHaveBeenCalled();

      const realFlight = host.querySelector<HTMLElement>('.real-flight')!;
      await act(async () => button(realFlight, 'Add a real flight').click());
      const speed = [...realFlight.querySelectorAll('label')].find(el => el.textContent?.startsWith('Top speed'))!.querySelector('input')!;
      await type(speed, '25');
      expect(realFlight.textContent).toContain('A simulation is running. Coast drag is available after it finishes.');
      expect(button(realFlight, 'Save real flight').disabled).toBe(true);
      expect(vi.mocked(reflyRun), 'real flight lets the active Launch finish').not.toHaveBeenCalled();
      await act(async () => button(realFlight, 'Cancel').click());

      // Landed: both work again.
      await land();
      await waitFor(() => runs() === 3, 'the held flight to be saved');
      await settle(0);
      expect(button(host, '📈 Charts').disabled).toBe(false);
      await act(async () => { button(host, '⬇ Flight data (.csv)').click(); });
      await waitFor(() => created.mock.calls.length > 0, 'the flight data to download');
      expect(vi.mocked(reflyRun)).toHaveBeenCalledTimes(1);
    } finally {
      created.mockRestore();
      revoked.mockRestore();
    }
  }, 30000);

  it('W4-r44 leaves focus on body when saved-flight replay fails after Results is blurred', async () => {
    let host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await launch(host);
    await waitFor(() => runs() === 1, 'the flight to be saved');
    await unmountAll();
    host = await mountApp();
    await openTab(host, 'Results');
    await waitFor(() => hasButton(host, '📈 Show the last saved flight'), 'the saved flight to be available');
    const action = button(host, '📈 Show the last saved flight');
    const results = host.querySelector<HTMLElement>('main.results-column')!;
    vi.mocked(reflyRun).mockImplementationOnce(() => { throw new Error('Test saved replay failed'); });
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementationOnce(cb => frames.push(cb));
    action.focus();
    try {
      act(() => action.click());
      expect(document.activeElement).toBe(results);
      expect(reflyRun).not.toHaveBeenCalled();
      expect(frames).toHaveLength(1);
      results.blur();
      expect(document.activeElement).toBe(document.body);
      await act(async () => frames[0]!(0));
    } finally {
      raf.mockRestore();
    }
    await waitFor(() => (host.textContent ?? '').includes('Test saved replay failed'), 'the replay error');
    expect(reflyRun).toHaveBeenCalledOnce();
    expect(hasHeading(host, 'Flight plots')).toBe(false);
    expect(document.activeElement).toBe(document.body);
  }, 30000);

  it('and so do the Results panels’ own Show-charts buttons', async () => {
    let host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await launch(host);
    await waitFor(() => runs() === 1, 'the flight to be saved');
    await settle(0);
    // A reload: the run is stored, nothing is in memory, and the empty panel offers it.
    await unmountAll();
    host = await mountApp();
    await settle(50);
    await openTab(host, 'Results');
    expect(button(host, '📈 Show the last saved flight').disabled).toBe(false);

    const { land } = holdLaunch();
    await launch(host);
    await settle(50);
    expect(button(host, '📈 Show the last saved flight').disabled, 'the empty panel’s').toBe(true);
    // The stored run opened mid-flight: its own panel's button waits as well.
    await openHistory(host);
    await act(async () => { host.querySelector<HTMLElement>('tr.motor-row')!.click(); });
    expect(button(host, '📈 Show charts').disabled, 'the stored run’s panel’s').toBe(true);
    await land();
    await waitFor(() => runs() === 2, 'the held flight to be saved');
    await settle(0);
    expect(vi.mocked(reflyRun)).not.toHaveBeenCalled();
  }, 30000);
});

it('replays a Current run for Real flight with its recorded settings and leaves run history byte-identical', async () => {
  const host = await mountApp();
  await waitFor(starterStored, 'the starter motor to be autosaved');
  await launch(host);
  await waitFor(() => runs() === 1, 'the selected flight to be saved');
  await openTab(host, 'Results');
  const panel = host.querySelector<HTMLElement>('.real-flight')!;
  const run = history!.runs[0]!;
  const before = localStorage.getItem('online-openrocket.sim-runs.v1');
  await act(async () => button(panel, 'Add a real flight').click());
  const speed = [...panel.querySelectorAll('label')].find(el => el.textContent?.startsWith('Top speed'))!.querySelector('input')!;
  await type(speed, '25');
  await waitFor(() => vi.mocked(reflyRun).mock.calls.length === 1 && !button(panel, 'Save real flight').disabled, 'the comparison replay');
  const [, input] = vi.mocked(reflyRun).mock.calls[0]!;
  expect(input.delayS).toBe(run.delayS);
  expect(input.fly).toEqual(input.restore);
  expect(input.motorIdentityVerified).toBe(true);
  await act(async () => button(panel, 'Save real flight').click());
  expect(panel.querySelector('article')).toBeTruthy();
  expect(history!.selectedId).toBe(run.id);
  expect(localStorage.getItem('online-openrocket.sim-runs.v1')).toBe(before);
}, 30000);

describe('S5-1 workspace drafts', () => {
  const panel = (host: HTMLElement) => host.querySelector<HTMLElement>('.real-flight')!;
  const notes = (host: HTMLElement) => panel(host).querySelector<HTMLTextAreaElement>('form textarea');
  const revision = (host: HTMLElement) => host.querySelector<HTMLTextAreaElement>('[aria-label="Revision note"]')!;
  const plot = (host: HTMLElement) => host.querySelector<HTMLInputElement>('.saved-flight-plots input')!;
  const layout = (host: HTMLElement) => host.querySelector<HTMLInputElement>('[aria-label="Layout name"]');
  const click = (host: ParentNode, name: string) => act(async () => { button(host, name).focus(); button(host, name).click(); });
  const start = async (name = 'Draft rocket', strict = false) => {
    let tree = { ...defaultTree(), name };
    if (name === 'Ordinary two') {
      const body = tree.components[0]!.children!.find(part => part.type === 'bodytube')!;
      tree = { ...updateNode(tree, body.id!, { length: 0.34 }), name };
    }
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [motorMounts(tree)[0]!.id!]: syntheticFlightMotor() },
      launch: DEFAULT_CONDITIONS, curveImpulsePolicyVersion: CURVE_IMPULSE_POLICY, appVersion: APP_VERSION }));
    vi.stubGlobal('indexedDB', undefined);
    return mountApp(strict);
  };
  const fly = async (host: HTMLElement, count: number) => {
    await launchWhenReady(host);
    await waitFor(() => runs() === count && !!plot(host), `the charts for flight ${count}`);
  };

  const newDesign = async (host: HTMLElement) => {
    await click(host, 'New');
    const dialog = host.querySelector('[role="dialog"][aria-label="Start a new design"]');
    if (dialog) await click(dialog, 'Discard & start new');
  };
  const historyStep = (host: HTMLElement, action: 'undo' | 'redo') => act(async () => {
    host.querySelector<HTMLButtonElement>(`[data-history-button="${action}"]`)!.click();
  });

  it('keeps a new draft across tabs and Undo without rendering App during typing or moving focus on return', async () => {
    const renders = vi.spyOn(workspace, 'useWorkspaceTab');
    try {
      const host = await start();
      await fly(host, 1);
      await waitFor(() => !!(JSON.parse(localStorage.getItem(RUNS_KEY) ?? '[]') as SimRun[])[0]?.designFingerprint,
        'the saved run fingerprint');
      const historyBytes = localStorage.getItem(RUNS_KEY);
      await click(panel(host), 'Add a real flight');
      expect(document.activeElement).toBe(input(panel(host), 'Date'));
      const count = renders.mock.calls.length;
      expect(count).toBeGreaterThan(0);
      await type(notes(host)!, 'T');
      await type(notes(host)!, 'Two');
      await type(notes(host)!, 'Two lines');
      expect(renders).toHaveBeenCalledTimes(count);
      const altimeter = panel(host).querySelector<HTMLSelectElement>('form select')!;
      await act(async () => { altimeter.value = 'GPS'; altimeter.dispatchEvent(new Event('change', { bubbles: true })); });
      vi.stubGlobal('Worker', class { postMessage() {} terminate() {} });
      await act(async () => {
        const picker = panel(host).querySelector<HTMLInputElement>('form input[type=file]')!;
        Object.defineProperty(picker, 'files', { value: [new File(['high'], 'high.csv'), new File(['low'], 'low.csv')] });
        picker.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await type(input(panel(host), 'Liftoff weight'), '480');
      await openTab(host, 'Design');
      await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Name to undo');
      await act(async () => host.querySelector<HTMLButtonElement>('[data-history-button="undo"]')!.click());
      expect(shownName(host)).toBe('Draft rocket');
      await click(host.querySelector('.workspace-tabs')!, 'Results');
      expect(notes(host)?.value).toBe('Two lines');
      expect(panel(host).querySelector<HTMLSelectElement>('form select')?.value).toBe('GPS');
      expect(input(panel(host), 'Liftoff weight').value).toBe('480');
      expect(panel(host).querySelector('form ul')?.textContent).toBe('high.csvlow.csv');
      expect(document.activeElement).toBe(button(host.querySelector('.workspace-tabs')!, 'Results'));
      expect(localStorage.getItem(RUNS_KEY)).toBe(historyBytes);
      window.dispatchEvent(new Event('pagehide'));
      expect(localStorage.getItem(SESSION_KEY)).not.toContain('Two lines');
    } finally { renders.mockRestore(); }
  }, 30000);

  it.each(['another selection', 'Launch'])('keeps a new draft on its original run across %s, and clears it after Save and Cancel', async change => {
    const host = await start();
    await fly(host, 1);
    if (change === 'another selection') await fly(host, 2);
    const original = history!.selectedId!;
    await openHistory(host);
    const select = async (id: string) => act(async () => {
      const index = history!.runs.findIndex(run => run.id === id);
      host.querySelectorAll<HTMLElement>('tr.motor-row')[index]!.click();
    });
    await click(panel(host), 'Add a real flight');
    await type(notes(host)!, 'For the second run');
    await type(input(panel(host), 'Apogee'), '125');
    if (change === 'Launch') await fly(host, 2);
    else await select(history!.runs.find(run => run.id !== original)!.id);
    expect(history!.selectedId).not.toBe(original);
    expect(notes(host)).toBeNull();
    expect(button(panel(host), 'Add a real flight').disabled).toBe(true);
    expect(panel(host).textContent).toContain('Return to that simulation to finish it.');
    await click(panel(host), 'Return to draft simulation');
    expect(history!.selectedId).toBe(original);
    expect(notes(host)?.value).toBe('For the second run');
    expect(input(panel(host), 'Apogee').value).toBe('125');
    await waitFor(() => !button(panel(host), 'Save real flight').disabled, 'the comparison replay to finish');
    await click(panel(host), 'Save real flight');
    expect(notes(host)).toBeNull();
    expect(document.activeElement).toBe(button(panel(host), 'Add a real flight'));
    expect(panel(host).querySelector('article')?.textContent).toContain('For the second run');
    await select(history!.runs.find(run => run.id !== original)!.id);
    expect(panel(host).querySelector('article')).toBeNull();
    await click(panel(host), 'Add a real flight');
    await type(notes(host)!, 'Discard this');
    await click(panel(host), 'Cancel');
    expect(notes(host)).toBeNull();
    await click(panel(host), 'Add a real flight');
    expect(notes(host)?.value).toBe('');
  }, 30000);

  it('v0.298 r3 releases Add and Edit when leaving an untouched real-flight draft', async () => {
    const host = await start();
    await fly(host, 1);
    await click(panel(host), 'Add a real flight');
    await type(input(panel(host), 'Apogee'), '125');
    await waitFor(() => !button(panel(host), 'Save real flight').disabled, 'the comparison replay');
    await click(panel(host), 'Save real flight');
    await fly(host, 2);
    await openHistory(host);
    await click(panel(host), 'Add a real flight');
    const other = history!.runs.findIndex(run => run.id !== history!.selectedId);
    await act(async () => host.querySelectorAll<HTMLElement>('tr.motor-row')[other]!.click());
    expect(notes(host)).toBeNull();
    expect(button(panel(host), 'Add a real flight').disabled).toBe(false);
    expect(button(panel(host), 'Edit').disabled).toBe(false);
    await click(panel(host), 'Add a real flight');
    expect(notes(host)?.value).toBe('');
  }, 30000);

  it('keeps Edit across tabs and drops a deleted flight draft even if the record is restored before returning', async () => {
    const factory = vi.spyOn(realFlightStore, 'createRealFlightStore');
    try {
      const host = await start();
      const store = factory.mock.results[0]!.value as realFlightStore.RealFlightStore;
      await fly(host, 1);
      await click(panel(host), 'Add a real flight');
      await type(input(panel(host), 'Apogee'), '125');
      await waitFor(() => !button(panel(host), 'Save real flight').disabled, 'the comparison replay to finish');
      await click(panel(host), 'Save real flight');
      await click(panel(host), 'Edit');
      await type(notes(host)!, 'Edit draft');
      await openTab(host, 'Design');
      await openTab(host, 'Results');
      expect(notes(host)?.value).toBe('Edit draft');
      await openTab(host, 'Design');
      const [record] = store.getSnapshot().records;
      await act(async () => { await store.remove(record!.id); await store.import([record!]); });
      await openTab(host, 'Results');
      expect(notes(host)).toBeNull();
      expect(panel(host).querySelector('[role="status"]')?.textContent).toContain('The edit draft was closed.');
      await click(panel(host), 'Edit');
      expect(notes(host)?.value).toBe('');
      await type(notes(host)!, 'Saved edit');
      await click(panel(host), 'Save real flight');
      expect(store.getSnapshot().records[0]?.notes).toBe('Saved edit');
      expect(document.activeElement).toBe(button(panel(host), 'Edit'));
      await click(panel(host), 'Edit');
      await act(async () => { await store.remove(record!.id); });
      expect(notes(host)).toBeNull();
      expect(document.activeElement).toBe(panel(host).querySelector('h2'));
    } finally { factory.mockRestore(); }
  }, 30000);

  it('keeps a revision draft across tabs, clears it on Add and does not bring it back with Undo', async () => {
    const host = await start();
    const disclosure = () => host.querySelector<HTMLDetailsElement>('.design-notes')!;
    await act(async () => { disclosure().querySelector('summary')!.click(); });
    await type(revision(host), 'Revision draft');
    await openTab(host, 'Results');
    await openTab(host, 'Design');
    expect(disclosure().open).toBe(true);
    expect(revision(host).value).toBe('Revision draft');
    await click(host, 'Add revision');
    expect(revision(host).value).toBe('');
    expect(host.querySelector('.design-revision-log')?.textContent).toContain('Revision draft');
    await act(async () => host.querySelector<HTMLButtonElement>('[data-history-button="undo"]')!.click());
    expect(host.querySelector('.design-revision-log')).toBeNull();
    expect(revision(host).value).toBe('');
  });

  it('clears revision text typed on each side of a document change through Undo and Redo', async () => {
    const host = await start();
    await newDesign(host);
    await type(revision(host), 'Draft for the new design');
    await historyStep(host, 'undo');
    expect(shownName(host)).toBe('Draft rocket');
    expect.soft(revision(host).value).toBe('');
    await type(revision(host), 'Draft for the restored design');
    await historyStep(host, 'redo');
    expect(shownName(host)).not.toBe('Draft rocket');
    expect(revision(host).value).toBe('');
  });

  it('clears real-flight text typed on each side of a document change through Undo and Redo', async () => {
    const host = await start();
    await fly(host, 1);
    await openTab(host, 'Design');
    await newDesign(host);
    const backToRun = async () => {
      await openTab(host, 'Results');
      await openHistory(host);
      await act(async () => host.querySelector<HTMLElement>('tr.motor-row')!.click());
    };
    await backToRun();
    await click(panel(host), 'Add a real flight');
    await type(notes(host)!, 'Flight draft in the new design');
    await openTab(host, 'Design');
    await historyStep(host, 'undo');
    expect(shownName(host)).toBe('Draft rocket');
    await backToRun();
    expect.soft(notes(host)).toBeNull();
    if (!notes(host)) await click(panel(host), 'Add a real flight');
    await type(notes(host)!, 'Flight draft in the restored design');
    await openTab(host, 'Design');
    await historyStep(host, 'redo');
    expect(shownName(host)).not.toBe('Draft rocket');
    await backToRun();
    expect(notes(host)).toBeNull();
  }, 30000);

  it('can save a new real-flight draft after its original simulation is deleted', async () => {
    const factory = vi.spyOn(realFlightStore, 'createRealFlightStore');
    try {
      const host = await start();
      const store = factory.mock.results[0]!.value as realFlightStore.RealFlightStore;
      await fly(host, 1);
      const original = history!.runs.find(run => run.id === history!.selectedId)!;
      await click(panel(host), 'Add a real flight');
      await type(notes(host)!, 'Flight from the deleted simulation');
      await fly(host, 2);
      const other = history!.selectedId;
      await openHistory(host);
      const row = host.querySelectorAll('tr.motor-row')[history!.runs.findIndex(run => run.id === original.id)]!;
      await act(async () => row.querySelector<HTMLButtonElement>('[aria-label^="Delete run"]')!.click());
      expect(history!.selectedId).toBe(other);
      expect(runs()).toBe(1);
      expect(panel(host).textContent).toContain('Its simulation is no longer in Saved simulations.');
      expect(notes(host)?.value).toBe('Flight from the deleted simulation');
      await type(input(panel(host), 'Apogee'), '125');
      await click(panel(host), 'Save real flight');
      expect(notes(host)).toBeNull();
      expect(store.getSnapshot().records).toMatchObject([{ runId: original.id, notes: 'Flight from the deleted simulation',
        simulated: { apogeeM: original.maxAltitude, groundSpeedMs: original.maxVelocity } }]);
      expect(panel(host).querySelector('[aria-label="Real flights without their simulation"] article')).toBeTruthy();
    } finally { factory.mockRestore(); }
  }, 30000);

  it('reuses a completed real-flight comparison when returning to Results', async () => {
    const host = await start();
    await fly(host, 1);
    await waitFor(() => !!(JSON.parse(localStorage.getItem(RUNS_KEY) ?? '[]') as SimRun[])[0]?.designFingerprint,
      'the saved run fingerprint');
    const replay = vi.mocked(reflyRun);
    const before = replay.mock.calls.length;
    await click(panel(host), 'Add a real flight');
    await type(input(panel(host), 'Apogee'), '125');
    await waitFor(() => !button(panel(host), 'Save real flight').disabled, 'the comparison replay to finish');
    expect(replay).toHaveBeenCalledTimes(before + 1);
    await openTab(host, 'Design');
    await openTab(host, 'Results');
    expect.soft(button(panel(host), 'Save real flight').disabled).toBe(false);
    await waitFor(() => !button(panel(host), 'Save real flight').disabled, 'the comparison to be ready');
    expect(replay).toHaveBeenCalledTimes(before + 1);
  }, 30000);

  it('terminates the log worker when Results unmounts and ignores a reply from that worker', async () => {
    const workers: LogWorker[] = [];
    class LogWorker {
      constructor(url: URL) {
        if (url.pathname.endsWith('/realFlightLog.worker.ts')) workers.push(this);
      }
      onmessage?: (event: MessageEvent<LogAnswer>) => void;
      postMessage = vi.fn<(request: LogRequest) => void>();
      terminate = vi.fn();
    }
    const host = await start();
    await fly(host, 1);
    vi.stubGlobal('Worker', LogWorker);
    await click(panel(host), 'Add a real flight');
    await act(async () => {
      const picker = panel(host).querySelector<HTMLInputElement>('form input[type=file]')!;
      Object.defineProperty(picker, 'files', { value: [new File(['high'], 'high.csv'), new File(['low'], 'low.csv')] });
      picker.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await waitFor(() => !!workers[0]?.postMessage.mock.calls.length, 'the first log request', 5000);
    const first = workers[0]!;
    const [{ id }] = first.postMessage.mock.calls[0]!;
    await openTab(host, 'Design');
    expect(first.terminate).toHaveBeenCalledOnce();
    await act(async () => first.onmessage?.(new MessageEvent('message', { data: { id, error: 'Late log answer' } })));
    await openTab(host, 'Results');
    expect(panel(host).textContent).not.toContain('Late log answer');
    await waitFor(() => !!workers[1]?.postMessage.mock.calls.length, 'the replacement log request', 5000);
  }, 30000);

  it('keeps a Plot name when both Results and the charts for its run unmount', async () => {
    const host = await start();
    await fly(host, 1);
    await fly(host, 2);
    const original = history!.selectedId!;
    await type(plot(host), ' Descent plot ');
    await openTab(host, 'Design');
    await openTab(host, 'Results');
    expect(plot(host).value).toBe(' Descent plot ');
    await openHistory(host);
    const select = async (id: string) => act(async () => {
      host.querySelectorAll<HTMLElement>('tr.motor-row')[history!.runs.findIndex(run => run.id === id)]!.click();
    });
    await select(history!.runs.find(run => run.id !== original)!.id);
    expect(plot(host)).toBeNull();
    await select(original);
    expect(plot(host).value).toBe(' Descent plot ');
    await click(host, 'Save current plots');
    expect(plot(host).value).toBe('Descent plot');
    expect(host.querySelector('.saved-flight-plots select option:last-child')?.textContent).toBe('Descent plot');
  }, 30000);

  it('suspends the layout dialog outside Results, restores its fields and closes it on Escape', async () => {
    const host = await start('Draft rocket', true);
    await fly(host, 1);
    await click(host, 'New layout');
    await type(layout(host)!, 'Ascent columns');
    const startEvent = () => layout(host)!.closest('[role="dialog"]')!.querySelector<HTMLSelectElement>('select')!;
    const event = startEvent().options[1]!.value;
    await act(async () => { startEvent().value = event; startEvent().dispatchEvent(new Event('change', { bubbles: true })); });
    layout(host)!.focus();
    // Programmatic workspace changes can occur behind the modal, e.g. from a flight action.
    await openTab(host, 'Design');
    expect.soft(layout(host)).toBeNull();
    expect.soft(document.activeElement).toBe(button(host.querySelector('.workspace-tabs')!, 'Design'));
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await openTab(host, 'Results');
    expect(layout(host)?.value).toBe('Ascent columns');
    expect(startEvent().value).toBe(event);
    expect(layout(host)!.closest('[role="dialog"]')!.contains(document.activeElement)).toBe(true);
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(layout(host)).toBeNull();
    expect(document.activeElement?.textContent).toBe('Flight plots');
    await click(host, 'New layout');
    expect(layout(host)?.value).toBe('');
    await type(layout(host)!, 'Saved columns');
    await click(layout(host)!.closest('[role="dialog"]')!, 'Save layout');
    expect(layout(host)).toBeNull();
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Export layout"]')?.selectedOptions[0]?.textContent).toBe('Saved columns');
  }, 30000);

  it.each(['real flight', 'revision', 'plot name', 'export layout'] as const)(
    'v0.298 r3 asks before reloading with an unfinished %s', async source => {
      const update = vi.spyOn(swUpdate, 'useSwUpdate').mockReturnValue({ kind: 'ready', applying: false, reloadRequired: true });
      const apply = vi.spyOn(swUpdate, 'applyUpdate').mockResolvedValue(undefined);
      const save = vi.spyOn(saveFiles, 'saveFile').mockImplementation(async (_data, opts) => ({ kind: 'downloaded', name: opts.suggestedName }));
      try {
        const host = await start();
        if (source !== 'revision') await fly(host, 1);
        await click(host, 'Save As / Export');
        await click(host, 'Save .ork');
        await waitFor(() => host.textContent?.includes('No unsaved changes') ?? false, 'the saved design');
        const pressReload = () => act(async () => host.querySelector<HTMLButtonElement>('.version-update')!.click());
        if (source === 'revision') {
          await act(async () => host.querySelector<HTMLElement>('.design-notes summary')!.click());
          await type(revision(host), 'Pending revision');
        } else {
          if (source === 'real flight') {
            await click(panel(host), 'Add a real flight');
            await pressReload();
            expect(apply).toHaveBeenCalledOnce();
            await type(notes(host)!, 'Pending real flight');
            expect(apply.mock.calls[0]![0]!()).toBe(false);
            apply.mockClear();
            await openTab(host, 'Design');
          } else if (source === 'plot name') {
            await type(plot(host), 'Pending plot');
          } else {
            await click(host, 'New layout');
            await type(layout(host)!, 'Pending layout');
            await openTab(host, 'Design');
          }
        }
        await pressReload();
        expect(host.querySelector('.reload-confirmation')?.textContent).toContain('Reloading will discard your unfinished text.');
        expect(apply).not.toHaveBeenCalled();
        await click(host, 'Apply update and reload anyway');
        expect(apply).toHaveBeenCalledOnce();
        expect(apply.mock.calls[0]![0]!()).toBe(true);
      } finally { save.mockRestore(); apply.mockRestore(); update.mockRestore(); }
    }, 30000);

  it('keeps the fin alignment jig clearance when the Design tab closes', async () => {
    const host = await start();
    const selectFins = async () => act(async () => {
      [...host.querySelectorAll<HTMLElement>('.tree-row')].find(row => row.textContent?.includes('Trapezoidal fins'))!.click();
    });
    await selectFins();
    const clearance = () => input(host, 'Slot clearance');
    const initial = clearance().value;
    await act(async () => clearance().focus());
    await type(clearance(), '0.5');
    await click(host.querySelector('.workspace-tabs')!, 'Results');
    await click(host.querySelector('.workspace-tabs')!, 'Design');
    expect(clearance().value).not.toBe(initial);
    expect(Number(clearance().value)).toBeCloseTo(0.5);
    await click(host, 'New');
    const dialog = host.querySelector('[role="dialog"][aria-label="Start a new design"]');
    if (dialog) await click(dialog, 'Discard & start new');
    await act(async () => host.querySelector<HTMLButtonElement>('[data-history-button="undo"]')!.click());
    await selectFins();
    expect(clearance().value).toBe(initial);
  });

  it.each(['open', 'new'])('clears document drafts on %s even when Undo or run selection can reach earlier work', async action => {
    const host = await start();
    await fly(host, 1);
    const run = history!.selectedId;
    await click(panel(host), 'Add a real flight');
    await type(notes(host)!, 'Earlier rocket flight');
    await type(plot(host), 'Earlier rocket plots');
    const plotDraft = charts?.plotNameDraft;
    expect(plotDraft?.getSnapshot()?.name).toBe('Earlier rocket plots');
    await openTab(host, 'Design');
    await type(revision(host), 'Earlier rocket revision');
    if (action === 'open') {
      const data = orkFiles.exportOrk({ name: 'Another rocket', tree: defaultTree(), newId: () => '735e04fe-66f8-4e7f-83b4-1ea70c5fa365' });
      await pick(host, new File([data], 'Another rocket.ork'));
    } else {
      await click(host, 'New');
    }
    const dialog = host.querySelector(`[role="dialog"][aria-label="${action === 'open' ? 'Unsaved changes' : 'Start a new design'}"]`);
    if (dialog) await click(dialog, action === 'open' ? 'Open without saving' : 'Discard & start new');
    await waitFor(() => shownName(host) !== 'Draft rocket', 'the replacement rocket');
    expect(revision(host).value).toBe('');
    expect(plotDraft?.getSnapshot()).toBeUndefined();
    if (action === 'new') {
      await act(async () => host.querySelector<HTMLButtonElement>('[data-history-button="undo"]')!.click());
      expect(shownName(host)).toBe('Draft rocket');
      expect(revision(host).value).toBe('');
    }
    await openTab(host, 'Results');
    await openHistory(host);
    await act(async () => host.querySelector<HTMLElement>('tr.motor-row')!.click());
    expect(history!.selectedId).toBe(run);
    expect(notes(host)).toBeNull();
  }, 30000);

  it('does not close a new document draft when an earlier Save finishes', async () => {
    const factory = vi.spyOn(realFlightStore, 'createRealFlightStore');
    let finishSave!: () => void;
    const pending = new Promise<void>(resolve => { finishSave = resolve; });
    try {
      const host = await start();
      const store = factory.mock.results[0]!.value as realFlightStore.RealFlightStore;
      const save = vi.spyOn(store, 'save').mockImplementationOnce(async () => {
        await pending;
        return '';
      });
      await fly(host, 1);
      await fly(host, 2);
      await openHistory(host);
      await click(panel(host), 'Add a real flight');
      await type(input(panel(host), 'Apogee'), '125');
      await waitFor(() => !button(panel(host), 'Save real flight').disabled, 'the comparison replay to finish');
      await click(panel(host), 'Save real flight');
      expect(save).toHaveBeenCalledOnce();
      const other = history!.runs.findIndex(run => run.id !== history!.selectedId);
      await act(async () => host.querySelectorAll<HTMLElement>('tr.motor-row')[other]!.click());
      expect(button(panel(host), 'Cancel draft').disabled).toBe(true);
      const focus = vi.spyOn(HTMLInputElement.prototype, 'focus');
      try {
        await click(panel(host), 'Return to draft simulation');
        const date = input(panel(host), 'Date');
        expect(date.closest('fieldset')?.disabled).toBe(true);
        expect.soft(focus.mock.contexts).not.toContain(date);
        expect.soft(document.activeElement).toBe(panel(host).querySelector('h2'));
      } finally { focus.mockRestore(); }
      await openTab(host, 'Design');
      await click(host, 'New');
      const dialog = host.querySelector('[role="dialog"][aria-label="Start a new design"]');
      if (dialog) await click(dialog, 'Discard & start new');
      await openTab(host, 'Results');
      await openHistory(host);
      await act(async () => host.querySelector<HTMLElement>('tr.motor-row')!.click());
      await click(panel(host), 'Add a real flight');
      await type(notes(host)!, 'New document draft');
      await act(async () => { finishSave(); await pending; });
      expect(notes(host)?.value).toBe('New document draft');
    } finally {
      await act(async () => { finishSave(); await pending; });
      factory.mockRestore();
    }
  }, 30000);

  it.each(['Ordinary one', 'Ordinary two'])('writes identical .ork bytes while a revision draft is present for %s', async name => {
    const writeOrk = orkFiles.exportOrk;
    const writer = vi.spyOn(orkFiles, 'exportOrk').mockImplementation(input => {
      let nextId = 100;
      return writeOrk(input.forFingerprint ? input : { ...input, newId: () =>
        `735e04fe-66f8-4e7f-83b4-${String(++nextId).padStart(12, '0')}` });
    });
    let nextId = 0;
    const uuid = vi.spyOn(crypto, 'randomUUID').mockImplementation(() =>
      `735e04fe-66f8-4e7f-83b4-${String(++nextId).padStart(12, '0')}`);
    const save = vi.spyOn(saveFiles, 'saveFile').mockImplementation(async (_data, opts) => ({ kind: 'downloaded', name: opts.suggestedName }));
    try {
      const host = await start(name);
      const write = async () => {
        await click(host, 'Save As / Export');
        await click(host, 'Save .ork');
        await waitFor(() => !!save.mock.calls.length, 'the .ork file to be written');
        const data = save.mock.calls.pop()![0] as Blob;
        return new Uint8Array(await data.arrayBuffer());
      };
      const before = await write();
      await type(revision(host), 'Uncommitted rocket note');
      expect(host.textContent).toContain('No unsaved changes');
      expect(await write()).toEqual(before);
    } finally { save.mockRestore(); uuid.mockRestore(); writer.mockRestore(); }
  });
});

describe('Real flight thrust-curve provenance', () => {
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  const file = syntheticFlightMotor();
  const motorId = 'real-flight-curve-fixture';
  const listedNs = 10;

  function seedMotor(spec: RepairedMotorSpec, curveImpulsePolicyVersion?: number) {
    const motor = { ...file, spec, meta: { ...file.meta, motorId } };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [mount]: motor },
      launch: DEFAULT_CONDITIONS, curveImpulsePolicyVersion, appVersion: curveImpulsePolicyVersion ? APP_VERSION : '0.286' }));
  }

  async function mountWithStore() {
    const factory = vi.spyOn(realFlightStore, 'createRealFlightStore');
    try {
      const host = await mountApp();
      const store = factory.mock.results[0]!.value as ReturnType<typeof realFlightStore.createRealFlightStore>;
      return { host, store };
    } finally {
      factory.mockRestore();
    }
  }

  it.each(['scaled', 'as filed'])('replays and freezes the saved %s curve', async choice => {
    const asFiled = choice === 'as filed';
    const spec = applyCatalogueCurveChoice(file.spec, motorId, listedNs, asFiled);
    expect(spec.thrusts).toEqual(asFiled ? file.spec.thrusts : file.spec.thrusts.map(value => value * spec.curveScale!.factor));
    seedMotor(spec, CURVE_IMPULSE_POLICY);
    const { host, store } = await mountWithStore();
    await launchWhenReady(host);
    await waitFor(() => runs() === 1, 'the flight to be saved');
    await openTab(host, 'Results');
    const panel = host.querySelector<HTMLElement>('.real-flight')!;
    const run = history!.runs[0]!;
    expect(run.flownCurves?.[0]?.curveScale).toEqual(spec.curveScale);
    await act(async () => button(panel, 'Add a real flight').click());
    await type(input(panel, 'Top speed'), '25');
    await waitFor(() => vi.mocked(reflyRun).mock.calls.length === 1 && !button(panel, 'Save real flight').disabled,
      'the comparison replay');
    const [, replayInput] = vi.mocked(reflyRun).mock.calls[0]!;
    const replayed = vi.mocked(reflyRun).mock.results[0]!.value;
    const launched = await vi.mocked(flyLaunch).mock.results[0]!.value;
    expect(replayInput.assigned[0]![1].spec.thrusts).toEqual(spec.thrusts);
    expect(replayed.summary.maxAltitude).toBeCloseTo(launched.result.summary.maxAltitude, 6);
    expect(replayed.summary.maxVelocity).toBeCloseTo(launched.result.summary.maxVelocity, 6);
    await act(async () => button(panel, 'Save real flight').click());
    const saved = store.getSnapshot().records[0]!;
    const coast = coastFromSim(replayed);
    expect(saved.simulated).toMatchObject({ apogeeM: run.maxAltitude, groundSpeedMs: run.maxVelocity,
      replayPhysicsRevision: PHYSICS_REVISION });
    expect(saved.simulated.airSpeedMs).toBe(coast.topSpeed?.ms ?? run.maxAirspeedMs ?? null);
    expect(coast.bins.length).toBeGreaterThan(0);
    expect(saved.simulated.bins.map(bin => bin.mach)).toEqual(coast.bins.map(bin => bin.mach));
    for (const [index, bin] of coast.bins.entries()) {
      expect(saved.simulated.bins[index]!.cdaPerMassM2Kg * saved.simulated.burnoutKg!).toBeCloseTo(bin.cdaM2, 10);
    }
    expect(runs()).toBe(1);
  }, 30000);

  it('gives the motor reason and keeps a v0.286 run\'s saved readings when its curve now scales', async () => {
    const fileSpec = { ...file.spec, catalogueImpulseNs: listedNs };
    seedMotor(fileSpec, CURVE_IMPULSE_POLICY);
    const first = await mountApp();
    await launchWhenReady(first);
    await waitFor(() => runs() === 1, 'the as-filed run to be saved');
    expect(vi.mocked(flyLaunch).mock.calls[0]![1].assigned[0]![1].spec.thrusts).toEqual(fileSpec.thrusts);
    await unmountAll();
    const [run] = JSON.parse(localStorage.getItem(RUNS_KEY)!) as [SimRun];
    localStorage.setItem(RUNS_KEY, JSON.stringify([{ ...run, appVersion: '0.286' }]));
    seedMotor(fileSpec);
    const { host, store } = await mountWithStore();
    await openTab(host, 'Results');
    await openHistory(host);
    await act(async () => history!.onSelect!(history!.runs[0]!));
    const panel = host.querySelector<HTMLElement>('.real-flight')!;
    await act(async () => button(panel, 'Add a real flight').click());
    await type(input(panel, 'Top speed'), '25');
    expect(panel.textContent).toContain('This simulation is Changed (the motor changed since this flight).');
    expect(vi.mocked(reflyRun)).not.toHaveBeenCalled();
    await act(async () => button(panel, 'Save real flight').click());
    expect(store.getSnapshot().records[0]?.simulated).toMatchObject({
      apogeeM: run.maxAltitude, groundSpeedMs: run.maxVelocity, bins: [], replayPhysicsRevision: null,
      dragReason: expect.stringContaining('the motor changed since this flight'),
    });
    expect(runs()).toBe(1);
  }, 30000);
});

it('O1 reports the pending flight CSV in the earlier export note after Open', async () => {
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [mount]: syntheticFlightMotor() },
    launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
  const host = await mountApp();
  await launch(host);
  await waitFor(() => !!charts?.onFullSeries, 'the flight plots');
  vi.mocked(reflyRun).mockReturnValueOnce(charts!.result);
  const picker = vi.fn(async () => ({
    name: 'old-flight.csv', createWritable: async () => { throw new Error('disk full'); },
  }));
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('showSaveFilePicker', picker);
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const frames: FrameRequestCallback[] = [];
  const raf = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(cb => frames.push(cb));
  try {
    act(() => button(host, '⬇ Flight data (.csv)').click());
    expect(frames.length).toBeGreaterThan(0);
    expect(picker).not.toHaveBeenCalled();
    raf.mockRestore();
    await pick(host, new File([
      '<openrocket version="1.99"><rocket><name>Replacement</name><subcomponents><stage><subcomponents>'
      + '<bodytube><length>0.5</length><radius>0.016</radius></bodytube>'
      + '</subcomponents></stage></subcomponents></rocket></openrocket>',
    ], 'Replacement.ork'));
    if (hasButton(document.body, 'Open without saving')) {
      await act(async () => button(document.body, 'Open without saving').click());
    }
    const notices = () => host.querySelector('[aria-label="Notices"]')?.textContent;
    await waitFor(() => shownName(host) === 'Replacement', 'the replacement design to open');
    expect(notices()).toContain('format 1.99');
    const replacementNotice = notices();
    await act(async () => { for (const frame of frames.splice(0)) frame(0); });
    await waitFor(() => download.mock.calls.length > 0, 'the browser download');
    expect(host.querySelector('.earlier-save-note')?.textContent).toMatch(/An earlier export finished:.*disk full/);
    expect(notices()).toBe(replacementNotice);
  } finally {
    raf.mockRestore();
    download.mockRestore();
  }
}, 30_000);

it('O2 preserves the import notice when a closed Feedback menu forwards a fallback', async () => {
  const host = await mountApp();
  await pick(host, new File([
    '<openrocket version="1.99"><rocket><name>Imported</name><subcomponents><stage><subcomponents>'
    + '<bodytube><length>0.5</length><radius>0.016</radius></bodytube>'
    + '</subcomponents></stage></subcomponents></rocket></openrocket>',
  ], 'Imported.ork'));
  await waitFor(() => shownName(host) === 'Imported', 'the imported design to open');
  const notices = () => host.querySelector('[aria-label="Notices"]');
  const importGroup = notices()?.querySelector('.notice-group');
  expect(notices()?.textContent).toContain('format 1.99');
  expect(importGroup).toBeTruthy();
  const importNotice = notices()?.textContent;

  let fail!: (error: Error) => void;
  const write = vi.fn(() => new Promise<void>((_resolve, reject) => { fail = reject; }));
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('showSaveFilePicker', vi.fn(async () => ({
    name: 'debug.txt', createWritable: async () => ({ write, close: async () => {} }),
  })));
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    await act(async () => button(host, 'Feedback').click());
    await act(async () => button(host, 'Download session debug log').click());
    expect(write).toHaveBeenCalledOnce();
    await act(async () => button(host, 'Feedback').click());
    expect(hasButton(host, 'Download session debug log')).toBe(false);
    await act(async () => fail(new Error('disk full')));
    expect(download).toHaveBeenCalledOnce();
    expect(notices()?.textContent).toBe(importNotice);
    expect(notices()?.querySelector('.notice-group')).toBe(importGroup);
    expect(host.querySelector('.export-download-note')?.textContent).toMatch(/disk full.*mmrocket-sim-session-debug\.txt/);
  } finally {
    download.mockRestore();
  }
});

const fixture = (name: string) => readFileSync(join(here, 'services', '__fixtures__', name), 'utf8');
/** rocksimTestRocket1.rkt opens as “FooBar Test”, with no launch conditions of its own. */
const RKT = 'rocksimTestRocket1.rkt';
const RKT_NAME = 'FooBar Test';

/**
 * WHAT A LAUNCH COMPUTED LANDS ONLY ON THE DESIGN IT FLEW (audit 2026-09-30).
 * Every write after the flight's last await — the Auto aero upgrade, the run on
 * screen, the measured cost the time-step caution quotes, the flown-since-save
 * flag, the spoken "Flight complete" — used to land on whatever was on screen
 * by then. Open a file mid-solve and the opened design showed "M+", flew its
 * next flights supersonic, and asked to be saved for a flight it never flew.
 *
 * Each way the design can change while a Launch awaits is taken here, with the
 * Launch held and set to cross Mach 0.9 on an Auto design. Undo and Redo are
 * not among them: they refuse while a flight holds the engine (App.save.test).
 * An edit to the SAME design counts as a change, the physics reset effect's own
 * rule: the effect has already cleared the shown flight, the upgrade and the
 * cost for the edited design. Either way the flight itself is kept in Saved
 * simulations, stamped with the design it flew — where selecting it shows what
 * changed since — so a Launch press never vanishes.
 *
 * The Rail button row is the one change that moves the airframe ALONE: the
 * Open, New, Unload and wind rows move the motors or the conditions as well,
 * so without it a Launch that compared only those two would pass the whole
 * table.
 *
 * The Measured mass row moves none of the three. On a design with a weighed
 * pad mass the typed dry mass changes the hardware the kernel flies (pad − dry
 * − catalogue motor, services/hardwareMass.ts) while the tree, the motor
 * records and the conditions stay put, and the reset effect, keyed on those,
 * keeps a flight shown over that edit and marks it stale, as it does a model
 * switch. Only the Launch's own comparison keeps this flight off the changed
 * design (the v0.145 release-note claim check found it landing there).
 *
 * `cost`: whether the time-step caution prices a flight in seconds afterwards.
 * Where the design and its motors are still the ones that flew (a wind typed —
 * not a Measured mass, whose hardware is part of the motors' key), the stored
 * run answers for it in place of the dropped write (storedSimCost).
 */
describe('what a Launch computed lands only on the design it flew', () => {
  it.each(['abort', 'time limit'] as const)('S3b-5 announces a stopped flight after %s', async stopped => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor');
    let previous: Element | null = null;
    for (const count of [1, 2]) {
      const flight = holdLaunch({ stopped });
      await launch(host);
      await flight.land();
      const spoken = host.querySelector('[aria-label="Launch outcome"]');
      await waitFor(() => runs() === count && !!spoken?.firstElementChild && spoken.firstElementChild !== previous,
        'the stopped flight and its announcement');
      expect(spoken?.textContent).toBe('The flight stopped early. The results are incomplete.');
      expect(spoken?.firstElementChild).not.toBe(previous);
      previous = spoken!.firstElementChild;
    }
  }, 30000);

  type Change = (host: HTMLElement) => Promise<void>;
  /** What a row stores before the app mounts, where the starter alone cannot take its path. */
  type Seed = () => Promise<void>;
  /**
   * The starter rocket stored with a WEIGHED PAD MASS on its C6 and a Measured
   * mass of 100 g, as the autosave writes them: 20 g of hardware, keyed to the
   * motor set it was weighed with, so the build applies it.
   */
  const weighedStarter: Seed = async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree,
      mountMotors: {
        [mount]: {
          ...c6,
          padMassKg: 0.1 + catalogueMotorMass(tree, [[mount, c6]])! + 0.02,
          padMassWeighedWith: padMassSetKey(tree, { [mount]: c6 }),
        },
      },
      measured: { massKg: 0.1, cgM: null },
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
    }));
  };
  /** The line under the primary motor's Weighed pad mass field: what the weighing carries. */
  const padMassLine = (host: HTMLElement): string =>
    host.querySelector('[id^="pad-mass-"][id$="-line"]')?.textContent ?? '';
  const paths: [string, Change, boolean, Seed?][] = [
    ['nothing: the control', async () => {}, true],
    ['Open… a file', async (host) => {
      await pick(host, new File([fixture(RKT)], RKT));
      await act(async () => { button(document.body, 'Open without saving').click(); });
      await waitFor(() => shownName(host) === RKT_NAME, 'the file to open');
      // An open sets the file's own time step — none here, so the default
      // (importApply.importedLaunch). The fine one again, so the caution is up.
      await openTab(host, 'Motors & Configuration');
      await type(input(host, 'Time step'), '0.025');
    }, false],
    ['✕ New', async (host) => {
      await openTab(host, 'Design');
      await act(async () => { button(host, '✕ New').click(); });
      await act(async () => { button(document.body, 'Discard & start new').click(); });
      await waitFor(() => shownName(host) === 'New Rocket', 'the new design');
      // As with Open, New resets file-owned simulation controls. Re-select
      // the fine step to exercise the measured-cost warning on this design.
      await openTab(host, 'Motors & Configuration');
      await type(input(host, 'Time step'), '0.025');
    }, false],
    ['⏏ Unload', async (host) => {
      await act(async () => { button(host, '⏏ Unload').click(); });
    }, false],
    ['a Rail button added on Design: the same motors and conditions, another airframe', async (host) => {
      await openTab(host, 'Design');
      const tube = [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')]
        .find((r) => r.querySelector('.tree-label')?.textContent === 'Body tube')!;
      await act(async () => { tube.click(); });
      await act(async () => { button(host, '+ Add to Body tube').click(); });
      const item = [...host.querySelectorAll<HTMLButtonElement>('.add-menu-item')]
        .find((b) => b.textContent?.includes('Rail button'))!;
      await act(async () => { item.click(); });
      await waitFor(() => [...host.querySelectorAll('[role="treeitem"] .tree-label')]
        .some((l) => l.textContent?.includes('Rail button')), 'the Rail button to be added');
    }, false],
    ['a wind typed on Motors & Configuration', async (host) => {
      await openTab(host, 'Motors & Configuration');
      await type(input(host, 'Wind avg'), '8');
    }, true],
    ['a Measured mass typed on Design over a weighed pad mass: the same design, motors and conditions, other hardware',
      async (host) => {
        await openTab(host, 'Motors & Configuration');
        expect(padMassLine(host), 'the hardware the held flight flies').toMatch(/^⚠ Caution: 20 g \(0\.705 oz\) carried as hardware/);
        await openTab(host, 'Design');
        await type(input(host, 'Measured mass of the airframe'), '90');
        await openTab(host, 'Motors & Configuration');
        expect(padMassLine(host), 'the hardware the design flies now').toMatch(/^⚠ Caution: 30 g \(1\.06 oz\) carried as hardware/);
      }, false, weighedStarter],
  ];

  it.each(paths)('%s, while the flight is held', async (_what, change, cost, seed) => {
    const landed = change === paths[0]![1]; // only the control's design still stands
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, aeroModel: 'auto' }));
    await seed?.();
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    // A step finer than the default, so the caution is up and can quote seconds.
    await openTab(host, 'Motors & Configuration');
    await type(input(host, 'Time step'), '0.025');
    const { land } = holdLaunch({ upgrade: true });
    await launch(host);
    await settle(50);
    await change(host);
    await land();
    await waitFor(() => runs() === 1, 'the flight to be saved');
    await settle(50);

    // The flight is kept either way, as a run of the design that flew.
    expect(runs()).toBe(1);
    expect(host.querySelector('.vitals-aero') !== null, 'the Auto aero upgrade ("M+")').toBe(landed);
    expect(document.body.textContent?.includes('Flight complete — apogee'), 'the spoken result').toBe(landed);
    await openTab(host, 'Results');
    expect(hasHeading(host, 'Launch report'), 'the run on screen').toBe(landed);
    await openTab(host, 'Motors & Configuration');
    const caution = host.querySelector('.field-caution')?.textContent ?? '';
    expect(caution, 'the time-step caution is up').toContain('0.025 s is finer than');
    expect(caution.includes('per flight instead of'), 'the measured cost').toBe(cost);
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()?.flownSinceSave ?? false, 'flown since save').toBe(landed);
  }, 30000);

  it.each([
    { activeConfigId: 'A', autoDelay: true, upgrade: false, selectSupersonic: false, unsaved: true },
    { activeConfigId: 'A', autoDelay: false, upgrade: false, selectSupersonic: false, unsaved: true },
    { activeConfigId: null, autoDelay: true, upgrade: false, selectSupersonic: false, unsaved: true },
    { activeConfigId: null, autoDelay: false, upgrade: false, selectSupersonic: false, unsaved: false },
    { activeConfigId: null, autoDelay: true, upgrade: true, selectSupersonic: true, unsaved: true },
    { activeConfigId: 'A', autoDelay: true, upgrade: true, selectSupersonic: false, unsaved: false },
    { activeConfigId: null, autoDelay: true, upgrade: true, selectSupersonic: true, unsaved: true, reloadAfterSave: true },
  ])('S7e-b3 restores config $activeConfigId, Auto delay $autoDelay, upgrade $upgrade, Supersonic selected $selectSupersonic, reload $reloadAfterSave', async ({
    activeConfigId, autoDelay, upgrade, selectSupersonic, unsaved, reloadAfterSave,
  }) => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const motor = syntheticFlightMotor();
    const provisional = 0;
    const motors = { [mount]: { ...motor, spec: { ...motor.spec, ejectionDelay: provisional }, meta: { ...motor.meta, autoDelay } } };
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree, mountMotors: motors, launch: DEFAULT_CONDITIONS,
      ...(activeConfigId ? { configLayers: 1, savedConfigs: [{ id: activeConfigId, name: 'Auto', isDefault: true, motors }], activeConfigId } : {}),
      appVersion: APP_VERSION, savedAt: Date.now(),
    }));
    if (upgrade) localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, aeroModel: 'auto' }));
    let host = await mountApp();
    const status = () => host.querySelector('[aria-label="Design save status"]')?.textContent;
    const save = async () => {
      const created = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
      const revoked = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
      try {
        await act(async () => { button(host, 'Save As / Export').click(); });
        await act(async () => { button(host.querySelector('.file-menu')!, 'Save .ork').click(); });
        await waitFor(() => created.mock.calls.length > 0 && status() === 'No unsaved changes', 'the saved motor settings');
        return created.mock.calls[0]![0] as Blob;
      } finally {
        created.mockRestore();
        revoked.mockRestore();
      }
    };
    await save();
    const { land } = holdLaunch({ upgrade });
    await launch(host);
    await waitFor(() => vi.mocked(flyLaunch).mock.calls.length > 0, 'the held Launch');
    await paths[4]![1](host); // Use the same rail-button edit as the held-flight matrix.
    await land();
    await waitFor(() => runs() === 1 && !hasButton(host, 'Simulating…'), 'the completed flight');
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()?.flownSinceSave ?? false).toBe(false);
    expect(storedSession()?.flownAutoDelays?.[activeConfigId ?? '']).toBeUndefined();
    if (selectSupersonic) {
      const choice = host.querySelector<HTMLSelectElement>('.vitals-aero-select')!;
      await act(async () => { choice.value = 'supersonic'; choice.dispatchEvent(new Event('change', { bubbles: true })); });
    }
    await act(async () => { button(host, '↩ Undo').click(); });
    expect([...host.querySelectorAll('[role="treeitem"] .tree-label')].some(el => el.textContent === 'Rail button')).toBe(false);
    const [run] = JSON.parse(localStorage.getItem(RUNS_KEY)!) as SimRun[];
    expect(run!.flightConfigId).toBe(activeConfigId ?? undefined);
    if (upgrade) expect(run!.aeroModel).toBe('auto-supersonic');
    const flownS = run!.delayResolution!.mounts[0]!.flownDelay;
    window.dispatchEvent(new Event('pagehide'));
    if (autoDelay) expect(flownS).not.toBe(provisional);
    expect(storedSession()?.flownAutoDelays?.[activeConfigId ?? '']?.[mount]).toBe(autoDelay && unsaved ? flownS : undefined);
    expect(status()).toBe(unsaved ? 'Unsaved changes' : 'No unsaved changes');
    expect(storedSession()?.flownSinceSave ?? false).toBe(unsaved);
    if (selectSupersonic) {
      const saved = importOrk(new Uint8Array(await (await save()).arrayBuffer()));
      expect(saved.motors[motorMounts(saved.tree)[0]!.id!]?.delay).toBe(flownS);
      if (reloadAfterSave) {
        window.dispatchEvent(new Event('pagehide'));
        await unmountAll();
        localStorage.removeItem(RUNS_KEY);
        host = await mountApp();
        const choice = host.querySelector<HTMLSelectElement>('.vitals-aero-select')!;
        await act(async () => { choice.value = 'supersonic'; choice.dispatchEvent(new Event('change', { bubbles: true })); });
        expect(status()).toBe('No unsaved changes');
      }
      const repeat = holdLaunch();
      await launch(host);
      await waitFor(() => vi.mocked(flyLaunch).mock.calls.length === 2, 'the repeat Launch');
      await paths[4]![1](host);
      await repeat.land();
      await waitFor(() => runs() === (reloadAfterSave ? 1 : 2) && !hasButton(host, 'Simulating…'), 'the repeated flight');
      const [second] = JSON.parse(localStorage.getItem(RUNS_KEY)!) as SimRun[];
      expect(second!.delayResolution!.mounts[0]!.flownDelay).toBe(flownS);
      await act(async () => { button(host, '↩ Undo').click(); });
      expect(status()).toBe('No unsaved changes');
    }
  }, 30000);

  /**
   * A flight that fails, likewise: its error is the launched design's, and the
   * reset effect clears an error with the design that threw it — so it does
   * not come back over the one that replaced it.
   */
  it.each([
    ['with nothing done meanwhile (the control)', false],
    ['after ✕ New was pressed while it was held', true],
  ])('a flight that fails, %s', async (_what, replaced) => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    const { land } = holdLaunch({ fail: 'the solver gave up (test)' });
    await launch(host);
    await settle(50);
    if (replaced) {
      await openTab(host, 'Design');
      await act(async () => { button(host, '✕ New').click(); }); // an untouched starter: no question
      await waitFor(() => shownName(host) === 'New Rocket', 'the new design');
    }
    await land();
    await waitFor(() => !hasButton(host, 'Simulating…'), 'the flight to end');
    await settle(50);
    expect(document.body.textContent?.includes('the solver gave up (test)'), 'the error').toBe(!replaced);
  }, 30000);
});

describe('motor relabeling preserves flight state', () => {
  async function renameC6(): Promise<void> {
    const before = MOTOR_DB.find(m => m.manufacturerAbbrev === 'Estes' && m.designation === 'C6')!;
    await act(async () => { setCatalogueOverlay({ baseGenerated: '', fetchedAt: '', liveCount: 1, added: [],
      changed: [{ motorId: before.motorId, before, after: { ...before, designation: 'C6-UPDATED' }, fields: ['designation'] }],
      removed: [], rejected: [] }); });
  }

  it('keeps the shown flight, inspected summary, cache and measured cost on install and discard', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor');
    await openTab(host, 'Motors & Configuration');
    await type(input(host, 'Time step'), '0.025');
    await launch(host);
    await waitFor(() => runs() === 1, 'the first flight');
    await launch(host);
    await waitFor(() => runs() === 2, 'the second flight');
    await openHistory(host);
    const [latest, earlier] = history!.runs;
    const latestResult = charts!.result;
    await act(async () => { history!.onShowCharts!(earlier!); });
    await waitFor(() => !!history!.hasChartsFor?.(earlier!), 'the cached re-flight');
    const earlierResult = charts!.result;
    const reflights = vi.mocked(reflyRun).mock.calls.length;
    expect(reflights).toBeGreaterThan(0);
    for (const change of [renameC6, async () => { await act(async () => { discardCatalogueOverlay(); }); }]) {
      await act(async () => { history!.onSelect!(latest!); });
      expect(charts!.result).toBe(latestResult);
      await change();
      expect(hasHeading(host, 'Launch report')).toBe(true);
      expect(hasHeading(host, 'Flight plots')).toBe(true);
      expect(history!.selectedId).toBe(latest!.id);
      expect(charts!.result).toBe(latestResult);
      expect(history!.hasChartsFor?.(latest!)).toBe(true);
      expect(history!.hasChartsFor?.(earlier!)).toBe(true);
      await act(async () => { history!.onSelect!(earlier!); });
      expect(charts!.result).toBe(earlierResult);
      expect(vi.mocked(reflyRun).mock.calls.length).toBe(reflights);
    }
    const imported = { ...earlier!, id: 'imported-summary', importedSummary: true };
    await act(async () => { history!.onSelect!(imported); });
    for (const change of [renameC6, async () => { await act(async () => { discardCatalogueOverlay(); }); }]) {
      await change();
      expect(history!.selectedId).toBe(imported.id);
      expect(hasHeading(host, 'Launch report')).toBe(true);
      expect(hasHeading(host, 'Flight plots')).toBe(false);
    }
    // Remove the stored-cost fallback so only lastSimCost can price this flight.
    await act(async () => { history!.onRunsChange([]); });
    await openTab(host, 'Motors & Configuration');
    const caution = host.querySelector('.field-caution')!.textContent;
    expect(caution).toContain('per flight instead of');
    await renameC6();
    expect(host.querySelector('.vitals-motor-label')?.textContent).toBe('C6-UPDATED-5');
    expect(host.querySelector('.field-caution')!.textContent).toBe(caution);
    await act(async () => { discardCatalogueOverlay(); });
    expect(host.querySelector('.vitals-motor-label')?.textContent).toBe('C6-5');
    expect(host.querySelector('.field-caution')!.textContent).toBe(caution);
  }, 30000);

  it.each(['install', 'discard'] as const)('accepts a held Launch across overlay %s', async (change) => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor');
    if (change === 'discard') await renameC6();
    const { land } = holdLaunch();
    await launch(host);
    await waitFor(() => vi.mocked(flyLaunch).mock.calls.length === 1, 'the held Launch');
    try {
      if (change === 'install') await renameC6();
      else await act(async () => { discardCatalogueOverlay(); });
    } finally { await land(); }
    await waitFor(() => runs() === 1, 'the flight to be saved');
    expect(hasHeading(host, 'Launch report')).toBe(true);
    expect(hasHeading(host, 'Flight plots')).toBe(true);
    expect(document.body.textContent).toContain('Flight complete — apogee');
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()?.flownSinceSave).toBe(true);
  }, 30000);

  it('keeps the simulation error on a relabel, and clears it on a delay edit', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor');
    const { land } = holdLaunch({ fail: 'round-six solver failure' });
    await launch(host);
    await waitFor(() => vi.mocked(flyLaunch).mock.calls.length === 1, 'the held Launch');
    await land();
    await waitFor(() => !hasButton(host, 'Simulating…'), 'the failed Launch');
    expect(host.querySelector('.notice-bar')?.textContent).toContain('round-six solver failure');
    await renameC6();
    expect(host.querySelector('.notice-bar')?.textContent).toContain('round-six solver failure');
    await act(async () => { discardCatalogueOverlay(); });
    expect(host.querySelector('.notice-bar')?.textContent).toContain('round-six solver failure');
    await editDelay(host);
    expect(host.querySelector('.notice-bar')?.textContent ?? '').not.toContain('round-six solver failure');
  }, 30000);

  async function editDelay(host: HTMLElement): Promise<void> {
    await openTab(host, 'Motors & Configuration');
    const picker = host.querySelector<HTMLSelectElement>('select[aria-label^="Ejection delay for"]');
    if (picker) {
      await act(async () => { picker.value = '7'; picker.dispatchEvent(new Event('change', { bubbles: true })); });
    } else {
      const field = input(host, 'Ejection delay for');
      await act(async () => { field.focus(); });
      await type(field, '7');
      await act(async () => { field.blur(); });
    }
  }

  const changes = ['delay', 'auto', 'plugged', 'motor', 'mount', 'unload', 'curve', 'ignition', 'pad mass'] as const;
  async function seedChange(change: typeof changes[number]): Promise<void> {
    const tree = podTree(defaultTree());
    const mount = motorMounts(tree).find(m => m.id !== 'pod-mmt')!.id!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    let next: Record<string, MountMotor> = { [mount]: c6 };
    if (change === 'auto') next = { [mount]: { ...c6, meta: { ...c6.meta, autoDelay: true } } };
    if (change === 'plugged') next = { [mount]: { ...c6, spec: { ...c6.spec, ejectionDelay: Infinity } } };
    if (change === 'motor') next = { [mount]: (await loadCatalogueMotor('Estes', 'B6', 4))! };
    if (change === 'mount') next = { 'pod-mmt': c6 };
    if (change === 'unload') next = {};
    if (change === 'curve') next = { [mount]: { ...c6, spec: { ...c6.spec, thrusts: c6.spec.thrusts.map(n => n * 1.01) } } };
    if (change === 'ignition') next = { [mount]: { ...c6, ignition: { ...c6.ignition, delay: 0.1 } } };
    if (change === 'pad mass') next = { [mount]: { ...c6,
      padMassKg: 0.1 + catalogueMotorMass(tree, [[mount, c6]])! + 0.02,
      padMassWeighedWith: padMassSetKey(tree, { [mount]: c6 }),
    } };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [mount]: c6 },
      measured: { massKg: 0.1, cgM: null }, launch: { ...DEFAULT_CONDITIONS, timeStepS: 0.025 },
      savedConfigs: [
        { id: 'original', name: 'Original', isDefault: true, motors: { [mount]: c6 } },
        { id: 'changed', name: 'Changed', isDefault: false, motors: next },
      ], activeConfigId: 'original', appVersion: APP_VERSION, savedAt: Date.now(),
    }, (_key, value: unknown) => value === Infinity ? 'Infinity' : value));
  }

  async function changeMotor(host: HTMLElement, change: typeof changes[number]): Promise<void> {
    if (change === 'delay') return editDelay(host);
    await openTab(host, 'Motors & Configuration');
    await openConfigOverview(host);
    const apply = host.querySelector<HTMLButtonElement>('[aria-label^="Apply Changed"]')!;
    await act(async () => { apply.click(); });
  }

  it('W3D merge review: every Launch control waits while a Show charts re-flight is held', async () => {
    await seedChange(changes[0]);
    const host = await mountApp();
    await launch(host);
    await waitFor(() => runs() === 1, 'the reference flight');
    await openHistory(host);
    const run = history!.runs[0]!;
    // Hold the re-flight in its "let the busy state paint" frame: reflyRun
    // itself is synchronous, so that frame is the window a Launch can land in.
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { frames.push(cb); return frames.length; });
    try {
      await act(async () => { history!.onShowCharts!(run); });
      expect(history!.reflyingId, 'the held re-flight').toBe(run.id);
      expect(host.querySelector<HTMLButtonElement>('.vitals-launch')!.disabled, 'vitals Launch').toBe(true);
      await openTab(host, 'Motors & Configuration');
      const panel = host.querySelector<HTMLButtonElement>('.launch-panel .launch-btn, .launch-btn:not(.vitals-launch)')!;
      expect(panel.disabled, 'Launch Conditions Launch').toBe(true);
      await openTab(host, 'Fly');
      expect(host.querySelector<HTMLButtonElement>('.fly-launch')!.disabled, 'Fly Launch').toBe(true);
    } finally {
      raf.mockRestore();
    }
    await act(async () => { for (const cb of frames.splice(0)) cb(performance.now()); });
    await waitFor(() => !host.querySelector<HTMLButtonElement>('.fly-launch')!.disabled, 'the re-flight to finish');
  }, 30000);

  it.each(changes)('still clears completed flight state for a real %s change', async (change) => {
    await seedChange(change);
    const host = await mountApp();
    await launch(host);
    await waitFor(() => runs() === 1, 'the reference flight');
    await openHistory(host);
    const run = history!.runs[0]!;
    expect(hasHeading(host, 'Launch report')).toBe(true);
    expect(history!.hasChartsFor?.(run)).toBe(true);
    await act(async () => { history!.onShowCharts!(run); });
    await waitFor(() => vi.mocked(reflyRun).mock.calls.length > 0 && !history!.reflyingId, 'the cached re-flight');
    await act(async () => { history!.onSelect!({ ...run, id: 'imported-summary', importedSummary: true }); });
    expect(history!.selectedId).toBe('imported-summary');
    // No stored cost can mask a missing lastSimCost reset.
    await act(async () => { history!.onRunsChange([]); });
    await changeMotor(host, change);
    expect(host.querySelector('.field-caution')?.textContent).not.toContain('per flight instead of');
    await openTab(host, 'Results');
    expect(hasHeading(host, 'Launch report')).toBe(false);
    expect(hasHeading(host, 'Flight plots')).toBe(false);
    expect(history!.selectedId).toBeNull();
    expect(history!.hasChartsFor?.(run)).toBe(false);
  }, 30000);

  it('S7b-b2 r3 uses recorded openings from a matching flight for recovery sizing', async () => {
    const starter = defaultTree();
    const mount = motorMounts(starter)[0]!;
    const body = starter.components[0]!.children!.find(n => n.type === 'bodytube')!;
    const chute = body.children!.find(n => n.type === 'parachute')!;
    const withMain = updateNode(starter, chute.id!, { deployEvent: 'altitude', deployAltitude: 15, diameter: 0.35 });
    const tree = addChild(withMain, body.id!, { ...chute, id: 'higher', name: 'Higher chute',
      deployEvent: 'altitude', deployAltitude: 30, diameter: 0.15 });
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [mount.id!]: syntheticFlightMotor() },
      launch: { ...DEFAULT_CONDITIONS, timeStepS: 0.025 }, savedAt: Date.now(), appVersion: APP_VERSION }));
    const host = await mountApp();
    await openTab(host, 'Design');
    const sizing = () => host.querySelector('.recovery-sizing')?.textContent;
    await waitFor(() => sizing()?.includes('there is no matching apogee for this recovery group') === true, 'the no-apogee note');
    await launch(host);
    await waitFor(() => runs() === 1, 'the recovery flight');
    await openHistory(host);
    expect(history!.runs[0]!.maxAltitude).toBeGreaterThan(30);
    expect(history!.runs[0]!.deployments).toContainEqual(expect.objectContaining({ sourceId: 'higher', isLanding: false }));
    await openTab(host, 'Design');
    expect(sizing()).toContain('opened earlier in the matching flight (Higher chute)');
    await openTab(host, 'Results');
    await openHistory(host);
    await act(async () => { history!.onRunsChange([{ ...history!.runs[0]!, designKey: 'old-design' }]); });
    await openTab(host, 'Design');
    expect(sizing()).toContain('there is no matching apogee for this recovery group');
  }, 30000);

  it.each(['sizing', 'Auto delay', 'Save summary'] as const)('S13a-9-4 keeps recorded %s current for a matching two-mount v0.217 flight', async surface => {
    // Pure Classic: in every other model a v0.217 flight now predates the body-base law (C17,
    // v0.244) and is stale for that alone. This test is about the event-ordering revision.
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, aeroModel: 'classic', rogersKbf: false }));
    const starter = defaultTree();
    const upper = motorMounts(starter)[0]!;
    const body = starter.components[0]!.children!.find(n => n.type === 'bodytube')!;
    const chute = body.children!.find(n => n.type === 'parachute')!;
    const withMain = updateNode(starter, chute.id!, { deployEvent: 'altitude', deployAltitude: 15, diameter: 0.35 });
    const withHigher = addChild(withMain, body.id!, { ...chute, id: 'historical-higher', name: 'Higher chute',
      deployEvent: 'apogee', diameter: 0.15 }); // no long fall before it: the tumble gate (v0.284) cannot reach the run
    const booster = addStage(withHigher);
    const tree = addChild(booster.tree, booster.newId, { type: 'bodytube', id: 'historical-booster-body',
      name: 'Booster body', length: 0.08, outerRadius: 0.0125, thickness: 0.0003, children: [
        { ...upper, id: 'historical-booster-mount', children: [], name: 'Booster mount', length: 0.08 },
      ] });
    const motor = syntheticFlightMotor();
    // Both mounts light at launch: a sustainer lit later would fall under the
    // delayed-thrust-knot revision, and this flight must stay current.
    const motors = {
      [upper.id!]: { ...motor, ignition: { event: 'launch' as const, delay: 0 }, meta: { ...motor.meta, autoDelay: true } },
      'historical-booster-mount': motor,
    };
    const configId = 'historical-two-mounts';
    const config = surface === 'Save summary'
      ? { configLayers: 1, activeConfigId: configId, savedConfigs: [{ id: configId, name: 'Two mounts', isDefault: true, motors }] }
      : {};
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: motors,
      ...config, launch: DEFAULT_CONDITIONS, savedAt: Date.now(), appVersion: APP_VERSION }));
    let host = await mountApp();
    await waitFor(() => !host.querySelector<HTMLButtonElement>('.vitals-launch')!.disabled, 'Launch to be ready');
    await launch(host);
    await waitFor(() => runs() === 1, 'the two-mount flight');
    await openHistory(host);
    const current = history!.runs[0]!;
    expect(current.delayResolution?.mounts).toHaveLength(2);
    expect(current.deployments).toContainEqual(expect.objectContaining({ sourceId: 'historical-higher', isLanding: false }));
    await unmountAll();
    const historical = { ...current, completeMotorCount: undefined, physicsRevision: 'geopotential-isa-v7',
      exportContext: { ...current.exportContext!, appVersion: '0.217' },
      // A booster that tumbled would make the run predate the tumble gate as well (v0.284).
      branches: current.branches?.map(b => ({ ...b, tumbles: false })) };
    localStorage.setItem(RUNS_KEY, JSON.stringify([historical]));
    host = await mountApp();
    if (surface === 'sizing') {
      await openTab(host, 'Design');
      expect(host.querySelector('.recovery-sizing')?.textContent).toContain('opened earlier in the matching flight (Higher chute)');
    } else if (surface === 'Auto delay') {
      await openTab(host, 'Motors & Configuration');
      const text = [...host.querySelectorAll('.mount-card p.field-hint')].map(p => p.textContent).find(t => t?.includes('Auto flew'));
      expect(text).toMatch(/^Auto flew/);
    } else {
      const created = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
      await act(async () => { button(host, 'Save As / Export').click(); });
      await act(async () => { button(host.querySelector('.file-menu')!, 'Save .ork').click(); });
      await waitFor(() => created.mock.calls.length > 0, 'ordinary .ork save');
      const saved = importOrk(new Uint8Array(await (created.mock.calls[0]![0] as Blob).arrayBuffer()));
      expect(saved.storedSimulations ?? []).toContainEqual(expect.objectContaining({ configId, status: 'uptodate',
        data: expect.objectContaining({ runId: historical.id }) }));
      await openHistory(host);
      const run = history!.runs.find(r => r.id === historical.id)!;
      expect(history!.canShowCharts!(current)).toBe(true);
      expect(history!.canShowCharts!(run)).toBe(false);
      await act(async () => { history!.onShowCharts!(run); });
      expect(reflyRun).not.toHaveBeenCalled();
      const plotPlaceholder = () => host.querySelector('.placeholder.empty-state')?.textContent;
      await act(async () => { history!.onSelect!(run); });
      expect(plotPlaceholder()).toContain('Plots cannot be redrawn because the app now orders simultaneous events differently from the version that flew this run.');
      await act(async () => { history!.onSelect!({ ...run, id: 'changed-conditions', conditionsKey: 'different-conditions' }); });
      expect(plotPlaceholder()).toContain('This run no longer matches the design, so its plots cannot be redrawn for it.');
      await act(async () => { history!.onSelect!({ ...run, id: 'unknown-motor-count', batchMounts: undefined }); });
      expect(plotPlaceholder()).toContain('This run no longer matches the design, so its plots cannot be redrawn for it.');
    }
  }, 30000);

  it('S7b-g2 clears live Results when an equal typed exit changes the unlit mount share', async () => {
    const starter = defaultTree();
    const lit = motorMounts(starter)[0]!;
    const body = starter.components[0]!.children!.find(n => n.type === 'bodytube')!;
    const cluster = updateNode(starter, lit.id!, { cluster: '4-ring' });
    const tree = addChild(cluster, body.id!, { ...lit, id: 'unlit-mount', name: 'Unlit mount' });
    const motor = syntheticFlightMotor();
    const exit = vi.spyOn(nozzleDb, 'publishedExitSync').mockReturnValue(0.01);
    const resolveNozzles = vi.spyOn(flownNozzles, 'withFlownNozzles');
    const resolved = () => resolveNozzles.mock.results.at(-1)!.value.tree as RocketTree;
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, aeroModel: 'classic', rogersKbf: true }));
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: {
      [lit.id!]: motor, 'unlit-mount': { ...motor, ignition: { event: 'never', delay: 0 } },
    }, launch: { ...DEFAULT_CONDITIONS, timeStepS: 0.025 }, savedAt: Date.now(), appVersion: APP_VERSION }));
    try {
      const host = await mountApp();
      await launch(host);
      await waitFor(() => runs() === 1, 'the automatic-nozzle flight');
      expect(hasHeading(host, 'Launch report')).toBe(true);
      await openHistory(host);
      expect(history!.runs[0]!.nozzleStages).toEqual(['Sustainer']);
      const automatic = resolved();
      await openTab(host, 'Motors & Configuration');
      const field = input(host, 'Nozzle exit diameter for');
      expect(field.getAttribute('aria-label')).toContain('(mm)');
      await act(async () => { field.focus(); });
      await type(field, '20');
      await act(async () => { field.blur(); });
      const typed = resolved();
      expect([automatic, typed].map(t => t.components[0]!['nozzleExitDiameter'])).toEqual([0.02, 0.02]);
      const weights = [automatic, typed].map(t => (findNode(t, 'unlit-mount') as FlightNozzleNode)[FLIGHT_NOZZLE_WEIGHT]);
      expect(weights[0]).toBe(0);
      expect(weights[1]).toBeGreaterThan(0);
      await openTab(host, 'Results');
      expect(hasHeading(host, 'Launch report')).toBe(false);
      expect(hasHeading(host, 'Flight plots')).toBe(false);
    } finally {
      resolveNozzles.mockRestore();
      exit.mockRestore();
    }
  }, 30000);

  it.each(changes)('rejects a held Launch result after a real %s change', async (change) => {
    await seedChange(change);
    const host = await mountApp();
    const { land } = holdLaunch();
    await launch(host);
    await waitFor(() => vi.mocked(flyLaunch).mock.calls.length === 1, 'the held Launch');
    try { await changeMotor(host, change); } finally { await land(); }
    await waitFor(() => runs() === 1, 'the flight to be saved');
    await openTab(host, 'Results');
    expect(hasHeading(host, 'Launch report')).toBe(false);
    expect(hasHeading(host, 'Flight plots')).toBe(false);
    expect(document.body.textContent).not.toContain('Flight complete — apogee');
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()?.flownSinceSave ?? false).toBe(false);
  }, 30000);
});

/**
 * THE TIME-STEP CAUTION PRICES A DESIGN FROM ITS OWN FLIGHTS (audit 2026-09-30).
 * With no flight this session it falls back to a stored run — which it found
 * by rocket NAME, and ✕ New names every design "New Rocket": fly a big one at
 * twelve seconds a flight, ✕ New, build a small one, and the caution quoted the
 * old flight's cost, the "roughly 64 s per flight" the reset effect beside
 * lastSimCost exists to prevent. Matched now on the design and its motors.
 */
describe('the time-step caution’s measured cost', () => {
  /** The caution on Motors & Configuration: up (asserted), and whether it quotes seconds. */
  async function quotesSeconds(host: HTMLElement): Promise<boolean> {
    await openTab(host, 'Motors & Configuration');
    const caution = host.querySelector('.field-caution')?.textContent ?? '';
    expect(caution, 'the time-step caution is up').toContain('0.025 s is finer than');
    return caution.includes('per flight instead of');
  }

  /** The starter, named `name`, flown once at a fine step. */
  async function flownAtFineStep(name: string): Promise<HTMLElement> {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, name);
    await openTab(host, 'Motors & Configuration');
    await type(input(host, 'Time step'), '0.025');
    await launch(host);
    await waitFor(() => runs() === 1, 'the flight to be saved');
    await settle(50);
    expect(await quotesSeconds(host), 'this session’s own flight').toBe(true);
    return host;
  }

  it('is not another design’s that happens to share its name', async () => {
    const host = await flownAtFineStep('New Rocket');
    await openTab(host, 'Design');
    await act(async () => { button(host, '✕ New').click(); });
    await act(async () => { button(document.body, 'Discard & start new').click(); });
    await waitFor(() => shownName(host) === 'New Rocket', 'the new design');
    // New resets the old file's time step; choose a fine step on this new
    // design before checking that the previous design's cost is not quoted.
    await openTab(host, 'Motors & Configuration');
    await type(input(host, 'Time step'), '0.025');
    expect(await quotesSeconds(host)).toBe(false);
  }, 30000);

  it('is the stored flight of the same design and motors after a reload', async () => {
    await flownAtFineStep('Fine step');
    await unmountAll();
    const host = await mountApp();
    await settle(50);
    expect(await quotesSeconds(host)).toBe(true);
  }, 30000);
});

describe('R7 Batch identity-independent replay', () => {
  it('FC-4: Auto-delay, charts re-fly and full series retain the effective deployment and ignition', async () => {
    const base = defaultTree();
    const chute = base.components[0]!.children!.find(n => n.type === 'bodytube')!.children!.find(n => n.type === 'parachute')!.id!;
    const mount = motorMounts(base)[0]!.id!;
    const tree: FlightTree = { ...updateNode(base, chute, { deployEvent: 'altitude', deployAltitude: 91.44, deployDelay: 0 }),
      ignitionDefaults: { [mount]: { event: 'automatic', delay: 0 } } };
    const original = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const motor = { ...original, meta: { ...original.meta, autoDelay: true } };
    const deployment = { deployEvent: 'ejection', deployAltitude: 200, deployDelay: 1 };
    const ignition = { event: 'launch', delay: 0.4 } as const;
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [mount]: motor },
      savedConfigs: [{ id: 'layered', name: 'Layered', isDefault: true, motors: { [mount]: motor },
        deployments: { [chute]: deployment }, ignitions: { [mount]: ignition } }], activeConfigId: 'layered',
      configLayers: 1, detachedOverrides: {}, launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
    let host = await mountApp();
    await launch(host);
    await waitFor(() => runs() === 1, 'the layered Auto flight');
    const launchArgs = vi.mocked(flyLaunch).mock.calls[0]![1];
    const launched: Awaited<ReturnType<typeof flyLaunch>> = await vi.mocked(flyLaunch).mock.results[0]!.value;
    expect(launched.delayResolution.probes).toBeGreaterThan(0);
    expect(launchArgs.assigned[0]![1].ignition).toEqual(ignition);
    const charge = launched.result.events.find(e => e.type === 'EJECTION_CHARGE')!;
    const deployed = launched.result.events.find(e => e.type === 'RECOVERY_DEVICE_DEPLOYMENT')!;
    expect(Math.abs(deployed.time - charge.time - 1)).toBeLessThan(0.05);
    await unmountAll();
    const stored = JSON.parse(localStorage.getItem(SESSION_KEY)!) as SessionState;
    expect(findNode(stored.tree, chute)).toMatchObject({ deployEvent: 'altitude', deployAltitude: 91.44 });
    host = await mountApp();
    await openTab(host, 'Results');
    await openHistory(host);
    const run = history!.runs[0]!;
    expect(history!.canShowCharts!(run)).toBe(true);
    await act(async () => { history!.onShowCharts!(run); });
    await waitFor(() => !!charts?.onFullSeries && !history!.reflyingId, 'layered charts');
    const full = await act(async () => charts!.onFullSeries!());
    expect(full.events).toEqual(launched.result.events);
    expect(vi.mocked(reflyRun)).toHaveBeenCalledTimes(2);
  }, 30000);
  it.each([
    { autoDelay: false, target: false }, { autoDelay: true, target: false },
    { autoDelay: false, target: true }, { autoDelay: true, target: true },
  ])('recovers charts and downloads full series for Auto=$autoDelay target=$target, then rejects a toggle', async ({ autoDelay, target }) => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const original = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const motor = { ...original, spec: { ...original.spec, designation: target ? 'C6' : 'E22' },
      meta: { label: target ? 'C6' : 'E22', manufacturer: target ? 'Estes' : 'Acme', autoDelay } };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [mount]: motor },
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
    let host = await mountApp();
    await launch(host);
    await waitFor(() => (JSON.parse(localStorage.getItem(RUNS_KEY) ?? '[]') as SimRun[])[0]?.designFingerprint !== undefined,
      'the reference flight fingerprint');
    await unmountAll();
    const saved: SimRun[] = JSON.parse(localStorage.getItem(RUNS_KEY)!);
    saved[0]!.delayResolution!.mounts[0]!.motorIdentity = target ? original.meta.motorId! : '/E22';
    localStorage.setItem(RUNS_KEY, JSON.stringify(saved));
    const before = localStorage.getItem(RUNS_KEY);
    host = await mountApp();
    await settle(50);
    await openTab(host, 'Motors & Configuration');
    if (autoDelay) {
      const card = [...host.querySelectorAll('.mount-card p.field-hint')].find(p => /Auto flew|nearest delay sold/.test(p.textContent ?? ''));
      expect(card?.textContent).toMatch(/^(?:Auto flew|Optimum [\d.]+ s; nearest delay sold)/);
    }
    await openTab(host, 'Results');
    await openHistory(host);
    const run = history!.runs[0]!;
    expect(history!.canShowCharts!(run)).toBe(true);
    await act(async () => { history!.onShowCharts!(run); });
    await waitFor(() => !!charts?.onFullSeries && !history!.reflyingId, 'the recovered charts');
    expect(button(host, '⬇ Flight data (.csv)').disabled).toBe(false);
    const full = await act(async () => charts!.onFullSeries!());
    expect(full.series.time.length).toBeGreaterThan(1);
    expect(vi.mocked(reflyRun)).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem(RUNS_KEY)).toBe(before);
    await openTab(host, 'Motors & Configuration');
    if (autoDelay) {
      const wind = input(host, 'Wind avg');
      const originalWind = wind.value;
      await type(wind, '8');
      expect(host.textContent).toMatch(/Previous flight: (?:Auto flew|Optimum [\d.]+ s; nearest delay sold)/);
      await type(wind, originalWind);
    }
    const label = [...host.querySelectorAll('label')].find(el => el.textContent?.trim() === 'auto (optimal)')!;
    await act(async () => { label.querySelector('input')!.click(); });
    await openTab(host, 'Results');
    await openHistory(host);
    expect(history!.canShowCharts!(run)).toBe(false);
    expect(hasHeading(host, 'Flight plots')).toBe(false);
    expect(hasButton(host, '⬇ Flight data (.csv)')).toBe(false);
    await act(async () => { history!.onShowCharts!(run); });
    expect(vi.mocked(reflyRun)).toHaveBeenCalledTimes(2);
  }, 30000);
});

/**
 * THE AUTO-DELAY CARD QUOTES ONLY THIS DESIGN'S FLIGHTS (audit 2026-09-30).
 * With no flight of the design as it stands, the card under an Auto motor falls
 * back to an earlier flight's Auto delay for its mount, found by mount id — and
 * the run list is global, while mount ids are counter values every load mints
 * afresh. So another design's run under the same id put "Previous flight: Auto
 * flew 7 s · ballistic optimum 7.0 s · <that design's branch>" under this motor.
 */
describe('the Auto-delay card under a motor', () => {
  it.each([false, true])('R7: the launch report stops matching after toggling Auto from %s at the same delay', async (autoDelay) => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 7))!;
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree, mountMotors: { [mount]: { ...c6, meta: { ...c6.meta, autoDelay } } },
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
    }));
    const host = await mountApp();
    await launch(host);
    await waitFor(() => runs() === 1, 'the flight to be saved');
    expect(host.querySelector('.simdet-when')?.textContent).toContain('matches the design as it stands');
    await openTab(host, 'Motors & Configuration');
    const delay = host.querySelector<HTMLSelectElement>('select[aria-label^="Ejection delay for"]')!;
    expect(delay.value).toBe(autoDelay ? 'auto' : '7');
    const label = [...host.querySelectorAll('label')].find((el) => el.textContent?.trim() === 'auto (optimal)')!;
    await act(async () => { label.querySelector('input')!.click(); });
    expect(delay.value).toBe(autoDelay ? '7' : 'auto');
    await openTab(host, 'Results');
    await openHistory(host);
    await act(async () => { history!.onSelect!(history!.runs[0]!); });
    expect(host.querySelector('.simdet-when')?.textContent).toContain('the motor delay policy changed since');
    expect(host.querySelector('.simdet-when')?.textContent).not.toContain('matches the design as it stands');
  }, 30000);

  it('quotes no other design’s flight, even one stored under the same mount id', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    localStorage.setItem(RUNS_KEY, JSON.stringify([{
      id: 'another-design', when: Date.now() - 60_000, rocket: 'Another rocket', motor: 'C6-5',
      delayS: 7, execMs: 100,
      designKey: 'another-design', motorSetKey: 'another-motors', conditionsKey: 'another-conditions',
      delayResolution: testResolution([[mount, testMotor(true)]], [7]),
    }]));
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree, mountMotors: { [mount]: { ...c6, meta: { ...c6.meta, autoDelay: true } } },
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
    }));
    const host = await mountApp();
    await settle(50);
    await openTab(host, 'Motors & Configuration');
    const card = () => [...host.querySelectorAll('.mount-card p.field-hint')]
      .map((p) => p.textContent ?? '').find(t => /Auto delay|nearest delay sold/.test(t));
    expect(card()).toBe('Auto delay not yet calculated.');

    // The control: this design's own flight is quoted, and still quoted, as a
    // previous flight, once the conditions move on from it.
    await launch(host);
    await waitFor(() => runs() === 2, 'the flight to be saved');
    await settle(50);
    await openTab(host, 'Motors & Configuration');
    expect(card()).toMatch(/^Optimum [\d.]+ s; nearest delay sold: \d+ s/);
    await type(input(host, 'Wind avg'), '8');
    expect(card()).toMatch(/^Previous flight: Optimum [\d.]+ s; nearest delay sold: \d+ s/);
  }, 30000);
});


it.each(['evidence identity', 'motor-set key', 'motor-data key'] as const)(
  'Auto-delay Previous flight accepts a legacy run using its %s', async (identityEvidence) => {
  let host = await mountApp();
  await waitFor(starterStored, 'the starter motor');
  await launch(host);
  await waitFor(() => runs() === 1, 'the reference flight');
  await unmountAll();
  const saved = JSON.parse(localStorage.getItem(RUNS_KEY)!) as SimRun[];
  const run = saved[0]!;
  const session = storedSession()!;
  const mount = motorMounts(session.tree)[0]!.id!;
  if (identityEvidence !== 'motor-data key') delete run.motorDataKey;
  delete run.motorDataKeys;
  delete run.positionKeys;
  const autoMotor = { ...session.mountMotors![mount]!, meta: { ...session.mountMotors![mount]!.meta, autoDelay: true } };
  run.delayResolution = testResolution([[mount, autoMotor]], [7]);
  if (identityEvidence !== 'motor-set key') run.motorSetKey = 'another set';
  if (identityEvidence !== 'evidence identity') run.delayResolution.mounts[0]!.motorIdentity = 'legacy spelling';
  localStorage.setItem(RUNS_KEY, JSON.stringify(saved));
  const mm = session.mountMotors![mount]!;
  mm.meta = { ...mm.meta, autoDelay: true };
  session.launch = { ...session.launch!, windAverage: 8 };
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  host = await mountApp();
  await settle(50);
  await openTab(host, 'Motors & Configuration');
  const card = [...host.querySelectorAll('.mount-card p.field-hint')]
    .map((p) => p.textContent ?? '').find((t) => /Auto (delay|flew)/.test(t));
  expect(card).toMatch(/^Previous flight: Auto flew 7 s/);
}, 30000);

it.each(['motorIdentity', 'motorDataKey', 'motorDataKeys'] as const)(
  'Auto-delay Previous flight ignores a batch candidate with a different %s', async (key) => {
    let host = await mountApp();
    await waitFor(starterStored, 'the starter motor');
    await launch(host);
    await waitFor(() => runs() === 1, 'the reference flight');
    await unmountAll();
    const saved = JSON.parse(localStorage.getItem(RUNS_KEY)!) as SimRun[];
    const run = saved[0]!;
    const session = storedSession()!;
    const mount = motorMounts(session.tree)[0]!.id!;
    // Single-candidate batches need not carry motorConfig. Same geometry and
    // mount id still cannot make another candidate this loaded motor's flight.
    delete run.motorConfig;
    const autoMotor = { ...session.mountMotors![mount]!, meta: { ...session.mountMotors![mount]!.meta, autoDelay: true } };
    run.conditionsKey = 'previous conditions';
    run.delayResolution = testResolution([[mount, autoMotor]], [7]);
    if (key === 'motorIdentity') {
      // Without fingerprints, the historical fallback still needs the evidence identity.
      delete run.motorDataKey;
      delete run.motorDataKeys;
      delete run.positionKeys;
      run.motorSetKey = 'another batch candidate set';
      run.delayResolution.mounts[0]!.motorIdentity = 'another batch candidate';
    }
    else if (key === 'motorDataKeys') run.motorDataKeys = { [mount]: 'another curve' };
    else {
      delete run.motorDataKeys; // A saved run before per-mount curve fingerprints.
      delete run.positionKeys;
      run.motorDataKey = 'another curve';
    }
    localStorage.setItem(RUNS_KEY, JSON.stringify(saved));
    const mm = session.mountMotors![mount]!;
    mm.meta = { ...mm.meta, autoDelay: true };
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    host = await mountApp();
    await settle(50);
    await openTab(host, 'Motors & Configuration');
    const card = [...host.querySelectorAll('.mount-card p.field-hint')]
      .map((p) => p.textContent ?? '').find((t) => /Auto (delay|flew)/.test(t));
    expect(card).toBe('Auto delay not yet calculated.');
  }, 30000,
);


it.each(['pad mass', 'other motor', 'other delay'] as const)(
  'Auto-delay Previous flight survives a changed %s', async (change) => {
    const tree = podTree(defaultTree());
    const mount = motorMounts(tree)[0]!.id!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree, mountMotors: { [mount]: { ...c6, meta: { ...c6.meta, autoDelay: true } }, 'pod-mmt': c6 },
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
    }));
    let host = await mountApp();
    await settle(50);
    await launch(host);
    await waitFor(() => runs() === 1, 'the reference flight');
    await unmountAll();
    const saved = JSON.parse(localStorage.getItem(RUNS_KEY)!) as SimRun[];
    const run = saved[0]!;
    const session = storedSession()!;
    const mm = session.mountMotors![mount]!;
    expect(run.motorDataKeys?.[mount]).toBeDefined();
    const record = run.delayResolution!.mounts.find((d) => d.mountId === mount)!;
    expect(record.mode).toBe('auto');
    if (change === 'pad mass') {
      expect(run.launchMass).not.toBeNull();
      mm.padMassKg = run.launchMass! + 0.01;
      mm.padMassWeighedWith = padMassSetKey(session.tree, session.mountMotors!);
    } else if (change === 'other motor') {
      session.mountMotors!['pod-mmt'] = (await loadCatalogueMotor('Estes', 'B6', 4))!;
    } else {
      const other = session.mountMotors!['pod-mmt']!;
      other.spec = { ...other.spec, ejectionDelay: 7 };
    }
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    host = await mountApp();
    await settle(50);
    await openTab(host, 'Motors & Configuration');
    const card = [...host.querySelectorAll('.mount-card p.field-hint')]
      .map((p) => p.textContent ?? '').find(t => t.includes('nearest delay sold'));
    expect(card).toMatch(new RegExp(`^Previous flight: Optimum [\\d.]+ s; nearest delay sold: ${record.flownDelay} s`));
  }, 30000,
);


it.each(['supersonic', 'hybrid'] as const)('keeps the flown %s model on a retained fast flight after selecting Classic', async model => {
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  const choice = host.querySelector<HTMLSelectElement>('.vitals-aero-select')!;
  await act(async () => { choice.value = model; choice.dispatchEvent(new Event('change', { bubbles: true })); });
  const real = vi.mocked(flyLaunch).getMockImplementation()!;
  vi.mocked(flyLaunch).mockImplementationOnce(async (...args) => {
    const flight = await real(...args);
    return { ...flight, result: { ...flight.result, summary: { ...flight.result.summary, maxMachNumber: 1.2 } } };
  });
  await launch(host);
  await waitFor(() => !!charts?.result, 'flight results');
  await act(async () => { choice.value = 'eb'; choice.dispatchEvent(new Event('change', { bubbles: true })); });
  await openTab(host, 'Results');
  expect(host.textContent).toContain('flown on');
  expect(hasButton(host, 'Try Auto & re-fly')).toBe(false);
  expect(host.textContent).not.toContain('Flight reaches Mach 1.20 on');
  expect(host.textContent).not.toContain('approximate past Mach');
}, 30000);

it('names Rogers Kbf in the launch report and Results alert after selecting Classic for the next flight', async () => {
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  const choice = host.querySelector<HTMLSelectElement>('.vitals-aero-select')!;
  await act(async () => { choice.value = 'kbf'; choice.dispatchEvent(new Event('change', { bubbles: true })); });
  const real = vi.mocked(flyLaunch).getMockImplementation()!;
  vi.mocked(flyLaunch).mockImplementationOnce(async (...args) => {
    const flight = await real(...args);
    return { ...flight, result: { ...flight.result, summary: { ...flight.result.summary, maxMachNumber: 1.2 } } };
  });
  await launch(host);
  await waitFor(() => !!charts?.result, 'flight results');
  await act(async () => { choice.value = 'eb'; choice.dispatchEvent(new Event('change', { bubbles: true })); });
  await openTab(host, 'Results');
  expect([...host.querySelectorAll('.flight-notes .simdet-comments')].map(note => note.textContent))
    .toContainEqual(expect.stringContaining('Flight reaches Mach 1.20 on the Rogers Modified Barrowman (Kbf) model'));
  const alert = host.querySelector('[role="alert"].mach-warn-alert')?.textContent;
  expect(alert).toContain('Mach 1.20 on the Rogers Modified Barrowman (Kbf) model');
  expect(alert).toContain('The Supersonic model is available. Switching to it changes the model for the entire flight, '
    + 'including the subsonic portions, so expect stability and apogee to shift.');
}, 30000);

it('S7e-6 leaves Classic selected during another Launch and re-flies once ready', async () => {
  const real = vi.mocked(flyLaunch).getMockImplementation()!;
  vi.mocked(flyLaunch).mockImplementationOnce(async (...args) => {
    const flight = await real(...args);
    return { ...flight, result: { ...flight.result, summary: { ...flight.result.summary, maxMachNumber: 1.2 } } };
  });
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  await launch(host);
  const relaunch = () => button(host, 'Try Auto & re-fly');
  await waitFor(() => hasButton(host, 'Try Auto & re-fly'), 'the fast Classic flight');
  const classic = host.querySelector<HTMLSelectElement>('.vitals-aero-select')!.value;
  const { land } = holdLaunch({ maxMachNumber: 1.2 });
  await launch(host);
  await waitFor(() => vi.mocked(flyLaunch).mock.calls.length === 2, 'the repeat Launch');
  try {
    expect(relaunch().disabled).toBe(true);
    expect(relaunch().title).toMatch(/flight.*running/i);
    await act(async () => { relaunch().click(); });
    expect(host.querySelector<HTMLSelectElement>('.vitals-aero-select')!.value).toBe(classic);
  } finally {
    await land();
  }
  await waitFor(() => runs() === 2, 'the repeat run to finish');
  await waitFor(() => !relaunch().disabled, 'the re-flight to become available');
  expect(relaunch().disabled).toBe(false);
  const before = vi.mocked(flyLaunch).mock.calls.length;
  await act(async () => { relaunch().click(); });
  await waitFor(() => vi.mocked(flyLaunch).mock.calls.length === before + 1, 'the requested Auto launch');
  expect(host.querySelector<HTMLSelectElement>('.vitals-aero-select')!.value).toBe('auto');
  await waitFor(() => runs() === 3, 'the Auto flight to finish');
}, 30000);

it.each([true, false])('LW relaunch latch describes active overrides only when present (%s)', async hasOverride => {
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree: { ...tree, ignitionDefaults: { [mount]: motor.ignition } },
    mountMotors: { [mount]: motor }, launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null },
    savedAt: 1, appVersion: APP_VERSION, configLayers: 1, activeConfigId: null, savedConfigs: [],
    detachedOverrides: hasOverride ? { ignitions: { [mount]: { event: 'launch', delay: 0.1 } } } : {} }));
  // Only the Mach threshold is synthesized: the real runner still flies the design.
  // This tests the warning on App's conditional relaunch control, not supersonic physics.
  const real = vi.mocked(flyLaunch).getMockImplementation()!;
  vi.mocked(flyLaunch).mockImplementationOnce(async (...args) => {
    const flight = await real(...args);
    return { ...flight, result: { ...flight.result, summary: { ...flight.result.summary, maxMachNumber: 1.2 } } };
  });
  const host = await mountApp();
  await waitFor(() => !button(host, 'Launch').disabled, 'ready to launch');
  await launch(host);
  await waitFor(() => hasButton(host, 'Try Auto & re-fly'), 'relaunch control');
  const relaunch = button(host, 'Try Auto & re-fly');
  if (hasOverride) {
    const description = document.getElementById(relaunch.getAttribute('aria-describedby')!)!;
    expect(description.textContent).toContain('detached working settings');
    expect(description.textContent).toContain('delay 0.1 s');
    expect(relaunch.nextElementSibling).toBe(description.parentElement);
    expect(description.parentElement?.classList.contains('launch-override-callout')).toBe(true);
    await act(async () => description.parentElement!.querySelector<HTMLButtonElement>('button')!.click());
    expect(host.querySelector<HTMLSelectElement>(`[id="ignition-${mount}"]`)?.value).toBe('launch');
  } else {
    expect(relaunch.getAttribute('aria-describedby')).toBeNull();
    expect(host.querySelector('.launch-override-warning')).toBeNull();
  }
}, 30000);
