// @vitest-environment happy-dom
import { flushTestAutosave } from './appTestAutosave.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { App } from './App.js';
import { DEFAULT_CONDITIONS } from './components/LaunchPanel.js';
import { PrefsProvider } from './prefs/PrefsContext.js';
import { flyLaunch } from './services/flightRunner.js';
import { loadCatalogueMotor } from './services/motorMatch.js';
import { addStage, defaultTree, motorMounts } from './tree/treeModel.js';
import { APP_VERSION } from './version.js';
import { sessionDebugLog } from './services/sessionDebugLog.js';
import type { SimRun } from './services/simReport.js';

/**
 * App-level accessibility from the 2026-09-22 audit (rows 443, 444, 445, 453,
 * 455), read off the App as it renders (row 477). appA11y.test.ts held these
 * as presence guards over App.tsx's text — they caught the wiring being
 * deleted or renamed, never a regression in what it does. Here the landmarks,
 * names and states are read from the DOM, and the one behaviour — what Launch
 * does with focus and the announcement, for a flight that lands, one that
 * repeats it and one that fails — is driven. Row 462, the stats drawer's two
 * halves, is App.render.test.tsx's; the notices' live regions are
 * NoticeBar.test.tsx's.
 *
 * The harness is App.render.test.tsx's: the real TeaVM kernel, the bundled
 * starter motor, fetch stubbed to fail as offline. The flight runner is passed
 * straight through with a handle, so one case can make a flight throw.
 */
vi.mock('./services/flightRunner.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/flightRunner.js')>();
  return { ...real, flyLaunch: vi.fn(real.flyLaunch) };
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

/** The whole app on a first visit, once the starter motor has landed and been autosaved. */
async function mountApp(): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  mounted.push({ root, host });
  await act(async () => { root.render(<PrefsProvider><App /></PrefsProvider>); });
  await waitFor(() => {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw !== null && Object.keys((JSON.parse(raw) as { mountMotors?: object }).mountMotors ?? {}).length > 0;
  }, 'the starter motor to be autosaved');
  return host;
}

/** A workspace tab, pressed. */
async function openTab(host: HTMLElement, name: 'Fly' | 'Design' | 'Motors & Configuration' | 'Results'): Promise<void> {
  const b = [...host.querySelectorAll<HTMLButtonElement>('.workspace-tabs button')]
    .find((x) => x.textContent?.trim() === name);
  if (!b) throw new Error(`no tab "${name}"`);
  await act(async () => { b.click(); });
}

/** Launch pressed, and the flight it records saved as the `n`th. */
async function launch(host: HTMLElement, n = 1): Promise<void> {
  await act(async () => {
    [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Launch')!.click();
  });
  await waitFor(() => (JSON.parse(localStorage.getItem(RUNS_KEY) ?? '[]') as unknown[]).length >= n,
    `flight ${n} to be saved`);
  await settle(0);
  expect(sessionDebugLog.text()).toContain('launch-start');
  expect(sessionDebugLog.text()).toContain('launch-complete');
}

/** The polite region that says a flight is done (the notices have their own). */
const flightRegion = () => document.querySelector('.sr-only[role="status"][aria-live="polite"]:not(.notice-announce)');

it('S2-5: the stability strip names its verdict and band without speaking the glyph', async () => {
  const host = await mountApp();
  const item = [...host.querySelectorAll('.vitals-item')]
    .find((el) => el.querySelector('.vitals-label')?.textContent === 'Stability')!;
  expect(item.querySelector('.sr-only')?.textContent).toMatch(/stable.*stable band 1–3 cal/);
  expect(item.querySelector('[aria-hidden="true"]')).not.toBeNull();
}, 30_000);

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('online-openrocket.workspace.v1', 'design');
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true }));
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline (test)'); }));
  vi.mocked(flyLaunch).mockClear();
});

afterEach(async () => {
  for (const { root, host } of mounted) {
    await act(async () => { root.unmount(); });
    host.remove();
  }
  mounted = [];
  flushTestAutosave();
  vi.unstubAllGlobals();
});

describe('App — accessibility, as rendered', () => {
  it.each(['header', 'design'] as const)('W4-r24 keeps Undo and Redo connected at history endpoints (%s)', async location => {
    const host = await mountApp();
    const edits = host.querySelector<HTMLInputElement>('#rocket-name')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(edits, 'Focus test');
      edits.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const candidates = (label: RegExp) => [...host.querySelectorAll('button')].filter(b => label.test(b.title));
    const i = location === 'header' ? 0 : 1;
    const undo = candidates(/^Undo the last/)[i]!;
    const redo = candidates(/^(Redo the change|Redo \()/)[i]!;
    expect(undo.disabled).toBe(false);
    undo.focus();
    await act(async () => undo.click());
    expect(undo.disabled).toBe(true);
    expect(document.activeElement === redo).toBe(true);
    await act(async () => redo.click());
    expect(redo.disabled).toBe(true);
    expect(document.activeElement === undo).toBe(true);
  });

  it.each(['all motors', 'one motor', 'session aero'] as const)('W4-r24 restores focus after clearing %s', async action => {
    const host = await mountApp();
    const aero = host.querySelector<HTMLSelectElement>('.vitals-aero-select')!;
    if (action === 'session aero') {
      await act(async () => { aero.value = 'eb'; aero.dispatchEvent(new Event('change', { bubbles: true })); });
    }
    if (action === 'one motor') await openTab(host, 'Motors & Configuration');
    const selector = {
      'all motors': '.vitals-unload',
      'one motor': '[title="Remove this motor"]',
      'session aero': '.vitals-aero-revert',
    }[action];
    const button = host.querySelector<HTMLButtonElement>(selector)!;
    const target = action === 'all motors' ? host.querySelector('[data-tour="motors-tab"]')
      : action === 'one motor' ? host.querySelector('[id^="cfg-mount-"][id$="-motor"]') : aero;
    expect(target).not.toBeNull();
    button.focus();
    await act(async () => button.click());
    expect(button.isConnected).toBe(false);
    expect(document.activeElement === target).toBe(true);
  });

  it.each(['reorder', 'delete'] as const)('C-A9 keeps a revision draft through stage %s and undo, then resets it on design replacement', async edit => {
    const tree = addStage(defaultTree()).tree;
    const mount = motorMounts(tree)[0]!.id!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree, mountMotors: { [mount]: c6 }, launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
    }));
    const host = await mountApp();
    const panel = () => host.querySelector<HTMLDetailsElement>('.design-notes')!;
    const draft = () => panel().querySelector<HTMLTextAreaElement>('[aria-label="Revision note"]')!;
    const date = () => panel().querySelector<HTMLInputElement>('input[type="date"]')!;
    const initialDate = date().value;
    const enter = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    const click = async (selector: string) => {
      const button = host.querySelector<HTMLButtonElement>(selector)!;
      expect(button).not.toBeNull();
      await act(async () => { button.click(); });
    };
    const stageRows = () => [...host.querySelectorAll<HTMLElement>('.tree-row')]
      .filter(row => row.querySelector('.tree-badge')?.textContent === 'stage');
    const stageNames = () => stageRows().map(row => row.querySelector('.tree-label')!.textContent);
    const originalNames = stageNames();
    await act(async () => { panel().open = true; });
    await enter(draft(), 'Measured fin alignment before editing stages');
    await enter(date(), '2024-02-29');
    await act(async () => { stageRows()[0]!.click(); });
    await click(edit === 'reorder' ? '.tree-actions [title="Move down"]' : '.tree-actions [title="Delete"]');
    expect(stageNames()).toEqual(edit === 'reorder' ? [...originalNames].reverse() : originalNames.slice(1));
    const retained = () => {
      expect(draft().value).toBe('Measured fin alignment before editing stages');
      expect(date().value).toBe('2024-02-29');
      expect(panel().open).toBe(true);
    };
    retained();
    await click('button[title^="Undo the last design-tree change"]');
    expect(stageNames()).toEqual(originalNames);
    retained();
    if (edit === 'reorder') {
      const input = host.querySelector<HTMLInputElement>('input[type="file"][accept*=".ork"]')!;
      const desktop = '<openrocket version="1.10"><rocket><name>Replacement</name><subcomponents>'
        + '<stage><name>Replacement stage</name><subcomponents><bodytube><name>Body</name>'
        + '<length>0.3</length><radius>0.02</radius></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>';
      Object.defineProperty(input, 'files', { configurable: true, value: [new File([desktop], 'Replacement.ork')] });
      await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
      const discard = host.querySelector<HTMLButtonElement>('.modal-danger');
      if (discard) await act(async () => { discard.click(); });
      await waitFor(() => host.querySelector<HTMLInputElement>('#rocket-name')?.value === 'Replacement', 'the replacement design to open');
    } else {
      await click('button[title="Clear all components and start from scratch"]');
      const discard = host.querySelector<HTMLButtonElement>('.modal-danger');
      if (discard) await act(async () => { discard.click(); });
      expect(stageNames()).toHaveLength(1);
    }
    expect(draft().value).toBe('');
    expect(date().value).toBe(initialDate);
    expect(panel().open).toBe(false);
  }, 30000);

  it('C-H3 keeps diagnostic privacy copy beside Feedback and captures a refused design import', async () => {
    const host = await mountApp();
    const feedback = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Feedback')!;
    await act(async () => { feedback.click(); });
    const group = host.querySelector('[aria-label="Feedback"]')!;
    const download = [...group.querySelectorAll('button')].find(b => b.textContent === 'Download session debug log')!;
    expect(download).toBeDefined();
    expect(document.getElementById(download.getAttribute('aria-describedby')!)?.textContent).toContain('No design');
    const input = host.querySelector<HTMLInputElement>('input[type="file"][accept*=".ork"]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['<private/>'], 'Private-design.ork')] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await waitFor(() => sessionDebugLog.text().includes('import-failed'), 'a failed import in the debug log');
    expect(sessionDebugLog.text()).toContain('Not a .ork file (root must be <openrocket>)');
    expect(sessionDebugLog.text()).not.toContain('Private-design');
    expect(sessionDebugLog.text()).not.toContain('<private/>');
  }, 30000);
  it('keeps HIGH warning announcements even when an unknown event has Information styling', async () => {
    const real = await vi.importActual<typeof import('./services/flightRunner.js')>('./services/flightRunner.js');
    vi.mocked(flyLaunch).mockImplementationOnce(async (...args) => {
      const out = await real.flyLaunch(...args);
      return { ...out, result: { ...out.result, warnings: [
        { key: 'UNMAPPED_EVENT', message: 'An unmapped recorded event', priority: 'HIGH' as const },
      ] } };
    });
    const host = await mountApp();
    // The flight-warnings region is the only assertive sr-only alert: the
    // always-mounted message regions (sr-only while empty) carry no aria-live.
    const warningsRegion = '.sr-only[role="alert"][aria-live="assertive"]:not(.notice-announce)';
    expect(host.querySelectorAll(warningsRegion)).toHaveLength(1);
    const region = host.querySelector(warningsRegion)!;
    expect(region.textContent).toBe('');
    await launch(host);
    expect(host.querySelectorAll(warningsRegion)).toHaveLength(1);
    expect(host.querySelector(warningsRegion)).toBe(region);
    expect(region.textContent).toContain('An unmapped recorded event');
    const visible = [...host.querySelectorAll('.flight-notes p')].find(p => p.textContent?.includes('An unmapped recorded event'))!;
    expect(visible).toBeDefined();
    expect(visible.closest('.message-tier')).toBeNull();
  }, 30000);

  /**
   * Row 445: no tablist without the tab pattern. The workspace switch is a
   * <nav> of buttons marking the current one with aria-current="page", and
   * the drawing view is a group of toggle buttons (aria-pressed) — a
   * role="tab" promises arrow-key movement and panels nothing here provides.
   */
  it('row 445: the workspace is a nav that marks the current tab, the view switch a group of toggles — no tab roles', async () => {
    const host = await mountApp();
    const nav = host.querySelector('nav.workspace-tabs')!;
    expect(nav.getAttribute('aria-label')).toBe('Workspace');
    const current = () => [...nav.querySelectorAll('[aria-current]')]
      .map((b) => `${b.textContent?.trim()}=${b.getAttribute('aria-current')}`);
    expect(current()).toEqual(['Design=page']);
    for (const tab of ['Fly', 'Motors & Configuration', 'Results', 'Design'] as const) {
      await openTab(host, tab);
      expect(current(), tab).toEqual([`${tab}=page`]);
      expect(document.querySelectorAll('[role="tab"], [role="tablist"], [role="tabpanel"]'), tab).toHaveLength(0);
    }
    const view = host.querySelector('.view-toggle')!;
    expect([view.getAttribute('role'), view.getAttribute('aria-label')]).toEqual(['group', 'Drawing view']);
    const pressed = () => [...view.querySelectorAll('button')]
      .map((b) => `${b.textContent?.trim()}=${b.getAttribute('aria-pressed')}`);
    expect(pressed()).toEqual(['2D=true', '3D=false', 'Aft=false']);
    await act(async () => { [...view.querySelectorAll('button')].find((b) => b.textContent === 'Aft')!.click(); });
    expect(pressed()).toEqual(['2D=false', '3D=false', 'Aft=true']);
  }, 30000);

  /**
   * Rows 453 and 455: the Rocket name box is named by its label, a motor's ✕
   * says which motor it removes and from where (it announced "multiplication
   * x"), and Motors & Configuration is a <main> landmark as the other workspaces are.
   */
  it('rows 453 and 455: the name box and the motor ✕ have names; Motors & Configuration is a <main>', async () => {
    const host = await mountApp();
    const box = host.querySelector<HTMLInputElement>('#rocket-name')!;
    expect(host.querySelector('label[for="rocket-name"]')?.textContent).toBe('Rocket name');
    expect(box.value).toBe('My Rocket');
    await openTab(host, 'Motors & Configuration');
    expect(host.querySelector('.motors-layout')?.tagName).toBe('MAIN');
    const remove = [...host.querySelectorAll('button[title="Remove this motor"]')];
    const mount = host.querySelector('.mount-card-title')!.firstChild!.textContent;
    expect(remove.map((b) => b.getAttribute('aria-label'))).toEqual([`Remove C6-5 from ${mount}`]);
  }, 30000);

  /**
   * Row 443: the pressed Launch button unmounts (Motors, Fly) or disables (the
   * vitals strip) as the tab switches to Results, so focus is PUT on the
   * Results <main> — focusable by script, not by Tab — and the finished flight
   * is announced in a polite region that was already mounted, so its first
   * message is heard.
   */
  it('row 443: Launch lands focus on the Results <main> and says the flight is done', async () => {
    const host = await mountApp();
    const region = flightRegion();
    expect(region, 'mounted before any flight').not.toBeNull();
    expect(region!.textContent).toBe('');
    await openTab(host, 'Motors & Configuration');
    await launch(host);
    const main = host.querySelector<HTMLElement>('.results-column')!;
    expect(main.tagName).toBe('MAIN');
    expect(main.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(main);
    expect(region!.textContent).toMatch(/^Flight complete — apogee \d+(\.\d+)? m \(\d+(\.\d+)? ft\)\.$/);
    expect(region!.isConnected).toBe(true);

    // The same design flown again says the same words, and must be heard
    // again: a screen reader reads what is ADDED to a polite region, and the
    // same text left in the same node is no change at all. Each flight's
    // announcement is a new node (keyed per flight in App) — a second flight
    // with the same apogee was silent without it (AUDIT row 477, review).
    const said = region!.textContent;
    const added: string[] = [];
    const note = (ms: MutationRecord[]) => {
      for (const m of ms) for (const n of m.addedNodes) added.push(n.textContent ?? '');
    };
    const watch = new MutationObserver(note);
    watch.observe(region!, { childList: true, subtree: true, characterData: true });
    await openTab(host, 'Motors & Configuration');
    await launch(host, 2);
    note(watch.takeRecords());
    watch.disconnect();
    expect(region!.textContent, 'the second flight reached the same apogee').toBe(said);
    expect(added).toContain(said);
  }, 30000);

  /**
   * Row 443 again, for a flight that fails: focus moves BEFORE the flight, so
   * it is on the Results <main> whatever the flight does — the Launch button
   * pressed is gone either way. Moved only on success, a failed Launch left
   * focus on <body> (AUDIT row 477, review). Nothing is announced as done.
   */
  it('row 443: a Launch whose flight fails still lands focus on the Results <main>', async () => {
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    vi.mocked(flyLaunch).mockImplementationOnce(() => { throw new Error('the flight failed (test)'); });
    await act(async () => {
      [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Launch')!.click();
    });
    await waitFor(() => (host.textContent ?? '').includes('the flight failed (test)'), 'the failure to be shown');
    expect(vi.mocked(flyLaunch)).toHaveBeenCalledTimes(1);
    const main = host.querySelector<HTMLElement>('.results-column')!;
    expect(document.activeElement).toBe(main);
    expect(flightRegion()!.textContent).toBe('');
    expect(JSON.parse(localStorage.getItem(RUNS_KEY) ?? '[]')).toEqual([]);
  }, 30000);

  /**
   * Row 444: the vitals apogee's ⚠ is aria-hidden, so what it means is said in
   * words beside it — the same sentence the tooltip carries, so the two cannot
   * differ. A screen reader heard a stale apogee as current.
   */
  it('Dec21:S2-7 discloses the date and unknown design match of an older saved flight on Design and Fly', async () => {
    const when = new Date(2020, 3, 2, 10).getTime();
    const date = new Date(when).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    const clock = new Date(when).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    localStorage.setItem(RUNS_KEY, JSON.stringify([{ id: 'old-batch', batch: true, when, rocket: 'Old batch',
      motor: 'C6', maxAltitude: 122, maxVelocity: 25 }]));
    const host = await mountApp();
    await openTab(host, 'Results');
    const history = [...host.querySelectorAll('h2')].find(h => h.textContent?.startsWith('Saved simulations'))!.closest('.panel')!;
    await act(async () => history.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click());
    const row = history.querySelector<HTMLElement>('tr.motor-row')!;
    await act(async () => { row.click(); });
    await openTab(host, 'Design');
    const apogee = host.querySelector<HTMLElement>('.vitals-item-apogee')!;
    expect(apogee.title).toContain(`Apogee of the saved flight on ${date} at ${clock}. Design match unknown.`);
    expect(apogee.querySelector('.vitals-stale')?.textContent).toContain('design match unknown');
    await openTab(host, 'Fly');
    expect(host.querySelector('.fly-stale')?.textContent).toContain(`Saved flight on ${date} at ${clock}. Design match unknown.`);
  }, 30000);

  it('Dec21:S2-7 dates a matched saved run, an aero mismatch and a launch-conditions mismatch', async () => {
    await launch(await mountApp());
    const [run] = JSON.parse(localStorage.getItem(RUNS_KEY)!) as SimRun[];
    const { root, host: originalHost } = mounted.pop()!;
    await act(async () => root.unmount());
    originalHost.remove();

    const when = new Date();
    when.setHours(6, 41, 0, 0);
    const older = new Date(2020, 3, 2, 10);
    localStorage.setItem(RUNS_KEY, JSON.stringify([{ ...run, when: +when, rocket: 'Matched history' },
      { ...run, id: 'changed-launch', rocket: 'Changed conditions', when: +older, conditionsKey: 'different conditions' },
      { ...run, id: 'stopped', rocket: 'Stopped flight', when: +older, mainFlightEvents: { apogee: false, landing: false } }]));
    const host = await mountApp();
    await openTab(host, 'Results');
    const history = [...host.querySelectorAll('h2')].find(h => h.textContent?.startsWith('Saved simulations'))!.closest('.panel')!;
    await act(async () => history.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click());
    const selectRun = async (name: string) => act(async () => [...history.querySelectorAll<HTMLElement>('tr.motor-row')]
      .find(row => row.firstElementChild?.textContent === name)!.click());
    const title = () => host.querySelector<HTMLElement>('.vitals-item-apogee')?.title;
    await selectRun('Matched history');
    const saved = `Apogee of the saved flight today at ${when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
    expect(title()).toBe(saved);
    const aero = host.querySelector<HTMLSelectElement>('select[aria-label="Aerodynamics model (this session)"]')!;
    const previous = aero.value;
    const changeAero = (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(aero, value);
      aero.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await changeAero('eb');
    expect(title()).toContain(`${saved}, which was flown on Rogers Modified Barrowman (Kbf)`);
    await changeAero(previous);
    await selectRun('Changed conditions');
    const date = older.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    const clock = older.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    expect(title()).toContain(`Apogee of the flight on ${date} at ${clock} — the launch conditions changed since`);
    // A flight that stopped on its way up has no apogee to name.
    await selectRun('Stopped flight');
    expect(title()).toBe(`Highest recorded altitude of the saved flight on ${date} at ${clock}`);
    expect(host.querySelector('.vitals-item-apogee .vitals-label')?.textContent).toBe('Highest recorded');
  }, 30000);

  it('row 444: a stale apogee carries its reason in words, the same words as its tooltip', async () => {
    const host = await mountApp();
    await launch(host);
    const apogee = () => [...host.querySelectorAll<HTMLElement>('.vitals-item')]
      .find((i) => i.querySelector('.vitals-label')?.textContent === 'Apogee')!;
    expect(apogee().querySelector('.vitals-stale')).toBeNull(); // current: nothing to say
    expect(apogee().title).toBe('Apogee of the most recent flight');
    const regions = new Set(host.querySelectorAll('[role="status"]'));
    for (const region of host.querySelectorAll('.results-column > [role="status"]')) expect(region.className).toBe('sr-only');
    // The model switched after the flight: the number stays, and belongs to the other model.
    const aero = host.querySelector<HTMLSelectElement>('select[aria-label="Aerodynamics model (this session)"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(aero, 'eb');
      aero.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const why = apogee().title;
    expect(why).toBe('Apogee of the most recent flight, which was flown on Rogers Modified Barrowman (Kbf)'
      + '. That is not the model now selected. Press Launch to re-fly it.');
    expect(apogee().querySelector('.vitals-stale')?.getAttribute('aria-hidden')).toBe('true');
    const stale = host.querySelector('.result-freshness')!;
    expect(regions.has(stale.closest('[role="status"]')!)).toBe(true);
    // D7 §5, R04: the provenance is in words WITH the number, not only a glyph.
    expect(apogee().querySelector('.vitals-value')?.textContent).toMatch(/⚠ previous flight/);
    expect(apogee().querySelector('.vitals-value .sr-only')?.textContent).toBe(` — warning: ${why}`);
  }, 30000);

  /**
   * Audit 2026-09-30: a staged design's motor card put a bare "Ignition"
   * label beside a select its own aria-label named "Ignition event" — the
   * label tied to nothing, and a name that was not the one on screen. The
   * label names the select now: what is heard is what is shown.
   */
  it('a staged motor card’s Ignition label names its select, and the select has no second name', async () => {
    const tree = addStage(defaultTree()).tree;
    const mount = motorMounts(tree)[0]!.id!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree, mountMotors: { [mount]: c6 }, launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
    }));
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const label = [...host.querySelectorAll<HTMLLabelElement>('.mount-card label')]
      .find((l) => l.textContent === 'Ignition');
    expect(label, 'a staged design shows the Ignition field').toBeTruthy();
    const select = label!.control as HTMLSelectElement | null;
    expect(select?.tagName).toBe('SELECT');
    expect(select!.hasAttribute('aria-label')).toBe(false);
    // ITS select: the one that sets when this motor lights.
    expect([...select!.options].map((o) => o.value))
      .toEqual(['automatic', 'burnout', 'launch', 'ejectioncharge', 'never']);
  }, 30000);

  /**
   * Audit 2026-09-30, the class of the Ignition label: a motor card's title
   * was a <label> that labelled nothing, and "Ejection delay (s)" sat beside
   * its box tied to nothing, so clicking the words did nothing. The title is
   * the card's text now, and every label in the card reaches its control. The
   * delay box keeps its own name, which says which mount, as Max motor
   * length's does.
   */
  it('no label in a motor card labels nothing, and the delay’s words reach the delay box', async () => {
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const card = host.querySelector<HTMLElement>('.mount-card')!;
    const labels = [...card.querySelectorAll('label')];
    for (const l of labels) expect(l.control, `"${l.textContent}" labels nothing`).not.toBeNull();
    const delay = labels.find((l) => l.textContent?.startsWith('Ejection delay (s)'));
    expect(delay, 'a loaded motor shows its delay field').toBeTruthy();
    const box = delay!.control;
    expect(box?.tagName).toBe('SELECT');
    const mount = card.querySelector('.mount-card-title')!.firstChild!.textContent;
    expect(box!.getAttribute('aria-label')).toBe(`Ejection delay for ${mount}`);
    const select = box as HTMLSelectElement;
    expect([...select.options].map(option => option.text)).toContain('C6-5');
    await act(async () => { select.value = 'custom'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(card.querySelector(`input[aria-label="Custom delay (s) for ${mount}"]`)).not.toBeNull();
  }, 30000);

  /**
   * The header's two disclosure popups close on a click-away backdrop, and on
   * Escape for the keyboard (useMenuPopup). The backdrop is a pointer-only
   * click target, so it is presentational and says so, as every dialog's
   * overlay does (audit 2026-09-30) — and both ways out still close each.
   */
  it('the Save As and Feedback backdrops are presentational, and click-away and Escape still close each popup', async () => {
    const host = await mountApp();
    for (const name of ['Save As / Export', 'Feedback']) {
      const trigger = [...host.querySelectorAll<HTMLButtonElement>('.file-menu-wrap > button')]
        .find((b) => b.textContent?.includes(name))!;
      const popup = () => host.querySelector(`.file-menu[aria-label="${name}"]`);
      await act(async () => { trigger.click(); });
      const backdrop = trigger.parentElement!.querySelector<HTMLElement>('.file-menu-backdrop')!;
      expect(backdrop.getAttribute('role'), name).toBe('presentation');
      await act(async () => { backdrop.click(); });
      expect(popup(), `${name}: the click-away`).toBeNull();
      await act(async () => { trigger.click(); });
      expect(popup(), name).not.toBeNull();
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      expect(popup(), `${name}: Escape`).toBeNull();
    }
  }, 30000);
});
