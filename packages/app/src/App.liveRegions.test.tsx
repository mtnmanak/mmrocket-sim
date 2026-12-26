// @vitest-environment happy-dom
import { flushTestAutosave } from './appTestAutosave.js';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ComponentNode } from '@online-openrocket/engine';
import { App } from './App.js';
import { PrefsProvider } from './prefs/PrefsContext.js';
import type { TreeHistory } from './hooks/useTreeHistory.js';
import { flyLaunch } from './services/flightRunner.js';
import { MACH_AUTO_THRESHOLD } from './services/machProbe.js';
import { addChild, makeNode, updateNode } from './tree/treeModel.js';
import { DEFAULT_CONDITIONS } from './components/LaunchPanel.js';
import { discardSession, flushSession, saveSessionDebounced, sessionConflicted, sessionSaveFailing } from './services/session.js';
import { unreadableBackupKey } from './services/storeBackup.js';

/**
 * The App's live regions exist, empty, before their first message (audit
 * 2026-09-22: "a region inserted with its text already in place is announced
 * unreliably, so the containers exist before their first message"). Each case
 * finds the region, drives the app into the state that fills it, and checks
 * the SAME element now holds the message. jsdom cannot show whether a screen
 * reader speaks; this is the DOM contract only.
 */
let history: TreeHistory;
vi.mock('./hooks/useTreeHistory.js', async importOriginal => {
  const real = await importOriginal<typeof import('./hooks/useTreeHistory.js')>();
  return { ...real, useTreeHistory: (...args: Parameters<typeof real.useTreeHistory>) => {
    history = real.useTreeHistory(...args);
    return history;
  } };
});
// Design notes appended here are added to every build's warningTexts; while
// failBuild is set, every build fails with BUILD_FAILURE instead.
let extraNotes: string[] = [];
let failBuild = false;
const BUILD_FAILURE = 'Live-region test build failure.';
vi.mock('./services/buildDesign.js', async original => {
  const real = await original<typeof import('./services/buildDesign.js')>();
  return { ...real, buildDesign: vi.fn((...args: Parameters<typeof real.buildDesign>) => {
    if (failBuild) return { error: BUILD_FAILURE };
    const result = real.buildDesign(...args);
    if (!('error' in result)) result.info.warningTexts.push(...extraNotes);
    return result;
  }) };
});
vi.mock('./services/flightRunner.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/flightRunner.js')>();
  return { ...real, flyLaunch: vi.fn(real.flyLaunch) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ctx2d = new Proxy({}, { get: (_t, prop) => prop === 'measureText' ? () => ({ width: 0 }) : () => undefined });
HTMLCanvasElement.prototype.getContext = (() => ctx2d) as unknown as HTMLCanvasElement['getContext'];
class NoPath { moveTo() {} lineTo() {} closePath() {} rect() {} arc() {} addPath() {} }
(globalThis as unknown as { Path2D: unknown }).Path2D ??= NoPath;

const SESSION_KEY = 'online-openrocket.session.v1';
const PREFS_KEY = 'online-openrocket.prefs.v1';
const RUNS_KEY = 'online-openrocket.sim-runs.v1';
let host: HTMLDivElement;
let root: Root;

async function settle(ms = 0): Promise<void> {
  await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
}
async function waitFor(pred: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await settle(25);
  }
}
const starterStored = () => {
  const raw = localStorage.getItem(SESSION_KEY);
  return raw !== null && Object.keys((JSON.parse(raw) as { mountMotors?: object }).mountMotors ?? {}).length > 0;
};
async function mountApp(): Promise<void> {
  await act(async () => root.render(<PrefsProvider><App /></PrefsProvider>));
  await waitFor(starterStored, 'the starter motor to be autosaved');
}
/** A rename: an edit that rebuilds the design and schedules an autosave. */
async function edit(name: string): Promise<void> {
  await act(async () => history.setTree({ ...history.tree, name }));
}
/** A geometry edit, so the design is built again (a rename alone is not). */
async function reshape(): Promise<void> {
  const tube = (function find(nodes: ComponentNode[]): ComponentNode | null {
    for (const n of nodes) {
      if (n.type === 'bodytube') return n;
      const inner = find(n.children ?? []);
      if (inner) return inner;
    }
    return null;
  })(history.tree.components)!;
  await act(async () => history.setTree(updateNode(history.tree, tube.id!, { length: (tube['length'] as number) * 1.01 })));
}
function button(text: string): HTMLButtonElement {
  const b = [...host.querySelectorAll('button')].find((x) => x.textContent?.trim() === text);
  if (!b) throw new Error(`no button "${text}"`);
  return b;
}
async function openTab(name: 'Design' | 'Results'): Promise<void> {
  const b = [...host.querySelectorAll<HTMLButtonElement>('.workspace-tabs button')]
    .find((x) => x.textContent?.trim() === name)!;
  await act(async () => { b.click(); });
}
/** Every way a storage write can be refused, for keys matching `refuse`. Returns the undo. */
function refuseWrites(refuse: (key: string) => boolean): () => void {
  const own = localStorage.setItem;
  Object.defineProperty(localStorage, 'setItem', { configurable: true, value: (key: string, value: string) => {
    if (refuse(key)) throw new DOMException('full', 'QuotaExceededError');
    return own.call(localStorage, key, value);
  } });
  const restore = () => { Object.defineProperty(localStorage, 'setItem', { configurable: true, value: own }); };
  onTestFinished(restore);
  return restore;
}
/** The live region, asserted present with its role and empty. */
function emptyRegion(selector: string, role: 'alert' | 'status' = 'alert'): Element {
  const region = host.querySelector(selector);
  expect(region, selector).not.toBeNull();
  expect(region!.getAttribute('role')).toBe(role);
  expect(region!.textContent).toBe('');
  return region!;
}

beforeEach(() => {
  extraNotes = [];
  failBuild = false;
  localStorage.clear();
  localStorage.setItem('online-openrocket.workspace.v1', 'design');
  localStorage.setItem(PREFS_KEY, JSON.stringify({ tourOff: true }));
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline (test)'); }));
  vi.mocked(flyLaunch).mockClear();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  flushTestAutosave();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('App header banners — regions mounted before their message', () => {
  it('autosave paused: its region is there, empty, when autosave is not paused', async () => {
    // autosavePaused is only ever true from the first render (a refused
    // restore), so no mid-session transition exists to drive. The region's
    // presence is what this can check.
    await mountApp();
    emptyRegion('.autosave-paused-alert');
  }, 30_000);

  it('autosave can\'t write: the alert lands in the region that was already there', async () => {
    await mountApp();
    const region = emptyRegion('.autosave-failing-alert');
    refuseWrites(key => key === SESSION_KEY);
    await edit('Unsaved storage failure');
    await waitFor(() => !!host.querySelector('.autosave-warn.message-danger'), 'the autosave banner');
    expect(host.querySelector('.autosave-failing-alert')).toBe(region);
    expect(region.textContent).toContain('Autosave can\'t write (storage full or blocked)');
    // The message keeps its own classes; the region carries none of them.
    expect(region.querySelector('.autosave-warn.file-note-error')).not.toBeNull();
    expect(region.classList.contains('autosave-warn')).toBe(false);
  }, 30_000);

  it('another tab\'s write: the conflict lands in the region that was already there', async () => {
    await mountApp();
    await settle(600);
    const region = emptyRegion('.session-conflict-alert');
    const other = JSON.parse(localStorage.getItem(SESSION_KEY)!) as { tree: object };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ ...other, stamp: 'othertab',
      tree: { ...other.tree, name: 'The other tab\'s rocket' } }));
    await edit('This tab\'s rocket');
    await waitFor(() => (host.textContent ?? '').includes('changed in another tab'), 'the conflict banner');
    expect(host.querySelector('.session-conflict-alert')).toBe(region);
    expect(region.textContent).toContain('This design was changed in another tab.');
    expect(region.querySelector('.autosave-warn.message-caution')).not.toBeNull();
  }, 30_000);

  it('preferences not kept: the alert lands in the region that was already there', async () => {
    await mountApp();
    const region = emptyRegion('.prefs-failing-alert');
    refuseWrites(key => key === PREFS_KEY);
    await act(async () => { host.querySelector<HTMLButtonElement>('.screen-mode-switch [aria-label="Daylight"]')!.click(); });
    await waitFor(() => (host.textContent ?? '').includes('isn\'t keeping your preferences'), 'the preferences banner');
    expect(host.querySelector('.prefs-failing-alert')).toBe(region);
    expect(region.textContent).toContain('This browser isn\'t keeping your preferences');
    expect(region.querySelector('.autosave-warn.file-note-warn')).not.toBeNull();
  }, 30_000);
});

/**
 * A flag already true on App's FIRST render (owner ruling, row 113 (b)): the
 * region must mount empty and take its message in a later commit. A
 * MutationObserver on the host from before the first render tells the two
 * apart: a message inserted with its region arrives inside the region's own
 * insertion, and no record has the region as its target. No screen reader runs
 * here; this is the DOM contract only.
 */
describe('App header banners — a message due on the first render arrives after it', () => {
  const held = { tree: { name: 'Held back', components: [] }, mountMotors: {}, launch: DEFAULT_CONDITIONS };
  async function mountObserved(): Promise<MutationRecord[]> {
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((list) => { records.push(...list); });
    observer.observe(host, { childList: true, subtree: true });
    await act(async () => root.render(<PrefsProvider><App /></PrefsProvider>));
    records.push(...observer.takeRecords());
    observer.disconnect();
    return records;
  }
  /** The region was in the page, and the message then went into it. */
  function insertedLater(records: MutationRecord[], selector: string, message: string): void {
    const region = host.querySelector(selector)!;
    const note = region.querySelector(message);
    expect(note, message).not.toBeNull();
    expect(records.some((r) => r.target === region && [...r.addedNodes].includes(note!))).toBe(true);
    expect(host.querySelector(selector)).toBe(region);
  }

  it('autosave can\'t write: the banner is inserted into its region after the first render', async () => {
    const restore = refuseWrites(key => key === SESSION_KEY);
    saveSessionDebounced(held);
    flushSession();
    expect(sessionSaveFailing()).toBe(true);
    const records = await mountObserved();
    insertedLater(records, '.autosave-failing-alert', '.autosave-warn.message-danger');
    expect(host.querySelector('.autosave-failing-alert')!.textContent).toContain('Autosave can\'t write');
    // A write that sticks clears the module's flag for the tests after this one.
    restore();
    flushSession();
    expect(sessionSaveFailing()).toBe(false);
  }, 30_000);

  it('another tab\'s write: the conflict is inserted into its region after the first render', async () => {
    onTestFinished(() => { discardSession(); });
    saveSessionDebounced(held);
    flushSession();
    const ours = JSON.parse(localStorage.getItem(SESSION_KEY)!) as object;
    localStorage.setItem(SESSION_KEY, JSON.stringify({ ...ours, stamp: 'othertab' }));
    saveSessionDebounced({ ...held, tree: { ...held.tree, name: 'This tab\'s rocket' } });
    flushSession();
    expect(sessionConflicted()).toBe(true);
    const records = await mountObserved();
    insertedLater(records, '.session-conflict-alert', '.autosave-warn.message-caution');
    expect(host.querySelector('.session-conflict-alert')!.textContent).toContain('This design was changed in another tab.');
  }, 30_000);
});

describe('App design notes — one region per tier, mounted with the design', () => {
  // Danger and caution interrupt; an information note waits its turn (owner
  // ruling, row 113 (a)).
  it.each([
    ['danger', '[Warning.NO_RECOVERY_DEVICE]', 'message-danger', 'alert'],
    ['caution', '[Warning.ZERO_AREA_FIN]', 'message-caution', 'alert'],
    ['information', 'A live-region test note.', 'file-note', 'status'],
  ] as const)('the first %s note lands in its tier\'s region', async (tier, text, cls, role) => {
    await mountApp();
    const notes = host.querySelector('#design-notes');
    expect(notes, '#design-notes').not.toBeNull();
    const region = emptyRegion(`#design-notes > .design-notes-${tier}`, role);
    extraNotes = [text];
    await reshape();
    await waitFor(() => (region.textContent ?? '') !== '', `the ${tier} note`);
    expect(host.querySelector('#design-notes')).toBe(notes);
    expect(host.querySelector(`#design-notes > .design-notes-${tier}`)).toBe(region);
    expect(region.querySelector(`.${cls}`)).not.toBeNull();
    // Tiers stay in their order: danger, caution, information, then rail fit.
    expect([...notes!.children].map(c => c.className))
      .toEqual(['design-notes-danger', 'design-notes-caution', 'design-notes-information', 'rail-fit-alert']);
  }, 30_000);

  it('an empty #design-notes is there with no box of its own', async () => {
    await mountApp();
    const notes = host.querySelector<HTMLElement>('#design-notes')!;
    expect(notes.textContent).toBe('');
    expect(notes.getAttribute('class')).toBeNull();
    expect(notes.getAttribute('style')).toBeNull();
    for (const region of notes.children) {
      expect(region.getAttribute('style')).toBeNull();
      expect(region.children).toHaveLength(0);
    }
  }, 30_000);

  it('a build error keeps the regions mounted, and the notes after it land in the same ones', async () => {
    // `built` is null while the design fails to build. #design-notes sat under
    // `{built && …}`, so fixing the edit re-mounted all four regions with
    // their notes already inside.
    await mountApp();
    const notes = host.querySelector('#design-notes');
    const regions = [...notes!.children];
    expect(regions).toHaveLength(4);
    failBuild = true;
    await reshape();
    await waitFor(() => (host.textContent ?? '').includes(BUILD_FAILURE), 'the build error');
    expect(host.querySelector('#design-notes')).toBe(notes);
    expect([...notes!.children]).toEqual(regions);
    for (const region of regions) expect(region.textContent).toBe('');
    failBuild = false;
    extraNotes = ['[Warning.NO_RECOVERY_DEVICE]', '[Warning.ZERO_AREA_FIN]', 'A live-region test note.'];
    await reshape();
    await waitFor(() => regions.slice(0, 3).every((r) => (r.textContent ?? '') !== ''), 'the notes');
    expect(host.querySelector('#design-notes')).toBe(notes);
    expect([...notes!.children].filter(child => !child.matches('.notes-controls'))).toEqual(regions);
    expect(regions[0]!.querySelector('.message-danger')).not.toBeNull();
    expect(regions[1]!.querySelector('.message-caution')).not.toBeNull();
    expect(regions[2]!.querySelector('.file-note')).not.toBeNull();
  }, 30_000);

  it('the first rail-fit finding lands in the region that was already there', async () => {
    await mountApp();
    // Polite: a fit finding changes no flight number (owner ruling, row 113 (a)).
    const region = emptyRegion('#design-notes > .rail-fit-alert', 'status');
    const withFins = (nodes: ComponentNode[]): ComponentNode | null => {
      for (const n of nodes) {
        if ((n.children ?? []).some((k) => (k.type as string).endsWith('finset'))) return n;
        const inner = withFins(n.children ?? []);
        if (inner) return inner;
      }
      return null;
    };
    const tube = withFins(history.tree.components)!;
    const fins = tube.children!.find((k) => (k.type as string).endsWith('finset'))!;
    const rail = { ...makeNode('railbutton'), id: 'rb-live', name: 'Fwd button',
      angleOffset: (fins['rotation'] as number | undefined) ?? 0 } as ComponentNode;
    await act(async () => history.setTree(addChild(history.tree, tube.id!, rail)));
    await waitFor(() => (region.textContent ?? '') !== '', 'the rail-fit finding');
    expect(host.querySelector('#design-notes > .rail-fit-alert')).toBe(region);
    expect(region.querySelector('.rail-fit-findings')?.textContent).toMatch(/^Rail fit on the pad/);
  }, 30_000);
});

describe('App results column — regions toggled to sr-only while empty', () => {
  it('S2-9 reports the recorded Auto model separately from the final peak Mach', async () => {
    await mountApp();
    const aero = host.querySelector<HTMLSelectElement>('.vitals-aero-select')!;
    await act(async () => { aero.value = 'auto'; aero.dispatchEvent(new Event('change', { bubbles: true })); });
    const real = vi.mocked(flyLaunch).getMockImplementation()!;
    vi.mocked(flyLaunch).mockImplementationOnce(async (...args) => {
      const flight = await real(...args);
      args[1].onSupersonicUpgrade();
      return { ...flight, usedSupersonic: true, result: { ...flight.result,
        summary: { ...flight.result.summary, maxMachNumber: 0.902 } } };
    });
    await act(async () => { button('Launch').click(); });
    await waitFor(() => host.textContent!.includes('Auto aero'), 'the Auto aero banner');
    const banner = [...host.querySelectorAll('.file-note')].find(note => note.textContent?.includes('Auto aero'))!;
    expect(banner.textContent).toContain('This flight used the supersonic model. The final peak was Mach 0.90.');
    const indicator = host.querySelector('[aria-label="Auto aero is using the supersonic model"]');
    expect(indicator?.getAttribute('title')).toBe('Auto aero selected the supersonic model. Stability, drag analysis and flights use that model.');
  }, 30_000);

  it.each([
    { choice: 'eb', peak: MACH_AUTO_THRESHOLD + 0.3, model: 'Classic Extended Barrowman', fast: false },
    { choice: 'eb', peak: 2, model: 'Classic Extended Barrowman', fast: false },
    { choice: 'eb', peak: 2.01, model: 'Classic Extended Barrowman', fast: true },
    { choice: 'kbf', peak: 2.01, model: 'Rogers Modified Barrowman (Kbf)', fast: true },
  ])('the Mach $peak warning for $choice lands in the region that was already there', async ({ choice, peak, model, fast }) => {
    await mountApp();
    const aero = host.querySelector<HTMLSelectElement>('.vitals-aero-select')!;
    await act(async () => { aero.value = choice; aero.dispatchEvent(new Event('change', { bubbles: true })); });
    const real = vi.mocked(flyLaunch).getMockImplementation()!;
    vi.mocked(flyLaunch).mockImplementationOnce(async (...args) => {
      const flight = await real(...args);
      return { ...flight, result: { ...flight.result,
        summary: { ...flight.result.summary, maxMachNumber: peak } } };
    });
    await openTab('Results');
    const region = emptyRegion('.results-column > .mach-warn-alert');
    // In the column's flex gap, so it is out of the flow while empty.
    expect(region.classList.contains('sr-only')).toBe(true);
    await act(async () => { button('Launch').click(); });
    await waitFor(() => (region.textContent ?? '').includes(`on the ${model} model`), 'the Mach warning');
    const text = region.textContent!;
    const transonic = text.indexOf('Near Mach 1 it can show too much stability margin');
    const mach2 = text.indexOf('Above about Mach 2');
    expect(text).toContain('approximate past ~Mach 0.9');
    expect(transonic).toBeGreaterThanOrEqual(0);
    if (fast) {
      expect(mach2).toBeGreaterThan(transonic);
      expect(text).toContain('four of the five configurations measured');
      expect(text).toContain('Measured rockets also tend to lose stability margin');
    } else {
      expect(mach2).toBe(-1);
    }
    expect(text).toContain('entire flight');
    expect(region.querySelector('button')?.textContent).toContain('Try Auto & re-fly (this session)');
    expect(host.querySelector('.results-column > .mach-warn-alert')).toBe(region);
    expect(region.classList.contains('sr-only')).toBe(false);
    expect(region.querySelector('.file-note.file-note-warn')).not.toBeNull();
  }, 30_000);

  it('a run that could not be saved: the warning lands in the region that was already there', async () => {
    await mountApp();
    await openTab('Results');
    const region = emptyRegion('.results-column > .runs-quota-alert');
    expect(region.classList.contains('sr-only')).toBe(true);
    refuseWrites(key => key === RUNS_KEY);
    await act(async () => { button('Launch').click(); });
    await waitFor(() => (region.textContent ?? '').includes('could not be'), 'the run-history warning');
    expect(host.querySelector('.results-column > .runs-quota-alert')).toBe(region);
    expect(region.classList.contains('sr-only')).toBe(false);
    expect(region.querySelector('.file-note.message-danger')).not.toBeNull();
  }, 30_000);

  it('S1d-3 keeps a dismissed backup acknowledged across flights and reload until it makes another backup', async () => {
    const backup = unreadableBackupKey(RUNS_KEY);
    localStorage.setItem(backup, '[old damaged history');
    await mountApp();
    await openTab('Results');
    const alert = () => host.querySelector('.results-column > .runs-quota-alert')!;
    const caution = () => alert().querySelector('.message-caution');
    expect(caution()?.textContent).toContain('A copy was kept');
    const dismiss = caution()!.querySelector('button')!;
    dismiss.focus();
    await act(async () => dismiss.click());
    expect(caution()).toBeNull();
    expect(document.activeElement === host.querySelector('.results-column')).toBe(true);

    const fly = async (expectedRuns: number) => {
      await act(async () => button('Launch').click());
      await waitFor(() => {
        const raw = localStorage.getItem(RUNS_KEY);
        return !!raw?.startsWith('[{') && JSON.parse(raw).length === expectedRuns;
      }, 'the new run to be saved');
    };
    await fly(1);
    expect(caution()).toBeNull();
    window.dispatchEvent(new Event('pagehide'));
    await act(async () => root.unmount());
    root = createRoot(host);
    await mountApp();
    await openTab('Results');
    expect(caution()).toBeNull();
    expect(localStorage.getItem(backup)).toBe('[old damaged history');

    localStorage.setItem(RUNS_KEY, '{new damaged history');
    await fly(1);
    expect(caution()?.textContent).toContain('A copy was kept');
    expect(localStorage.getItem(`${backup}.2`)).toBe('{new damaged history');
  }, 30_000);

  it('S1d-3 shows a danger alert when a write fails with an old backup present', async () => {
    localStorage.setItem(unreadableBackupKey(RUNS_KEY), '[old damaged history');
    await mountApp();
    await openTab('Results');
    const alert = host.querySelector('.results-column > .runs-quota-alert')!;
    expect(alert.querySelector('.message-caution')).not.toBeNull();
    refuseWrites(key => key === RUNS_KEY);
    await act(async () => button('Launch').click());
    await waitFor(() => /could not (?:be saved|save your latest changes)/.test(alert.textContent!), 'the run-history write failure');
    expect(alert.querySelector('.message-danger')?.textContent).toContain('browser storage is full or blocked');
    const dismiss = alert.querySelector<HTMLButtonElement>('.message-danger button')!;
    dismiss.focus();
    await act(async () => dismiss.click());
    expect(dismiss.isConnected).toBe(false);
    expect(document.activeElement === host.querySelector('.results-column')).toBe(true);
  }, 30_000);

  it('W3-r4 reports occupied recovery slots and preserves the unreadable history', async () => {
    const backup = unreadableBackupKey(RUNS_KEY);
    for (const [suffix, raw] of [['', 'one'], ['.2', 'two'], ['.3', 'three']] as const) {
      localStorage.setItem(backup + suffix, raw);
    }
    localStorage.setItem(RUNS_KEY, '{damaged history');
    await mountApp();
    await openTab('Results');
    const alert = host.querySelector('.results-column > .runs-quota-alert')!;
    await act(async () => button('Launch').click());
    await waitFor(() => !!alert.querySelector('.message-danger'), 'the refused write');
    expect(alert.querySelector('.message-danger')?.textContent).toContain('all three run history recovery slots');
    expect(localStorage.getItem(RUNS_KEY)).toBe('{damaged history');
  }, 30_000);

  it('S1d-3 reports both retained histories when the backup succeeds and the primary write fails', async () => {
    const corrupt = '[unreadable history';
    localStorage.setItem(RUNS_KEY, corrupt);
    await mountApp();
    await openTab('Results');
    const alert = host.querySelector('.results-column > .runs-quota-alert')!;
    const caution = () => alert.querySelector('.message-caution')?.textContent;
    expect(caution()).toContain('The original data is still in browser storage');
    expect(caution()).not.toContain('A copy was kept');
    refuseWrites(key => key === RUNS_KEY);
    await act(async () => button('Launch').click());
    await waitFor(() => !!alert.querySelector('.message-danger'), 'the run-history write failure');
    expect(localStorage.getItem(unreadableBackupKey(RUNS_KEY))).toBe(corrupt);
    expect(localStorage.getItem(RUNS_KEY)).toBe(corrupt);
    expect(caution()).toContain('The original data is still in browser storage');
    expect(caution()).toContain('A copy was kept');
    expect(caution()).not.toContain('The table shows the new history');
  }, 30_000);
});
