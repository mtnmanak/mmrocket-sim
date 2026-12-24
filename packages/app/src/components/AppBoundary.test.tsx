// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppBoundary } from './AppBoundary.js';
import { defaultTree } from '../tree/treeModel.js';
import { DEFAULT_CONDITIONS } from './LaunchPanel.js';
import { discardSession, saveSessionDebounced, watchOtherTabs } from '../services/session.js';
import { saveFile } from '../services/saveFile.js';
import * as fileSaving from '../services/saveFile.js';
import { sessionDebugLog } from '../services/sessionDebugLog.js';
import * as autosaveBackup from '../services/autosaveBackup.js';

/**
 * THE ROOT BOUNDARY (audit 2026-09-22). A throw while rendering used to take
 * the whole app down, and a data-dependent one crash-looped every reload with
 * no way out but clearing the site's data — runs and imported motors with it.
 */
vi.mock('../services/saveFile.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/saveFile.js')>()),
  saveFile: vi.fn(async () => ({ kind: 'downloaded', name: 'x' })),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SESSION = 'online-openrocket.session.v1';
const RUNS = 'online-openrocket.sim-runs.v1';
const EX = 'online-openrocket.ex-motors.v1';
const TAB = 'online-openrocket.workspace.v1';

let host: HTMLDivElement;
let root: Root;
let reloads: number;

const Boom = () => { throw new Error('Cannot read properties of undefined (reading maxMach)'); };

const button = (text: string) =>
  [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text)) as HTMLButtonElement;

function renderCrashed() {
  // React logs the caught error itself; a PASSING test should not print a stack.
  vi.spyOn(console, 'error').mockImplementation(() => {});
  act(() => root.render(<AppBoundary onReload={() => { reloads += 1; }}><Boom /></AppBoundary>));
}
it('updates its established recovery outcome region', async () => {
  renderCrashed();
  const status = host.querySelector('[role="status"]');
  expect(status).not.toBeNull();
  expect(status!.textContent).toBe('');
  expect(status!.classList.contains('sr-only')).toBe(true);
  await act(async () => { button('Download the autosaved design').click(); });
  expect(host.querySelector('[role="status"]')).toBe(status);
  expect(status!.textContent).not.toBe('');
  expect(status!.classList.contains('sr-only')).toBe(false);
});

beforeEach(() => {
  localStorage.clear();
  reloads = 0;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  saveSessionDebounced({ tree: { ...defaultTree(), name: 'Crash Test' }, mountMotors: {}, launch: DEFAULT_CONDITIONS });
  vi.runAllTimers();
  localStorage.setItem(RUNS, '[{"id":"r1"}]');
  localStorage.setItem(EX, '[{"motorId":"ex1"}]');
  localStorage.setItem(TAB, 'results');
  vi.mocked(saveFile).mockClear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  // The session module's conflict state outlives a test; this tab lets go.
  discardSession();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('AppBoundary', () => {
  it('Dec21:S1d-6 describes the JSON fallback as recovery data', async () => {
    localStorage.setItem(SESSION, JSON.stringify({ tree: null, warningAckDesignId: 'local' }));
    renderCrashed();
    await act(async () => { button('Download the autosaved design').click(); });
    const receipt = host.querySelector('[role="status"]')?.textContent;
    expect(receipt).toContain('recovery JSON');
    expect(receipt).toContain('warning acknowledgements may be omitted');
  });

  it('Dec21:S11-b3 keeps the autosave and workspace while a recovery write is pending', async () => {
    renderCrashed();
    vi.mocked(saveFile).mockRejectedValueOnce(new Error('blocked object URL'));
    await act(async () => button('Download the autosaved design').click());
    const status = () => host.querySelector('[role="status"]')?.textContent;
    expect(status()).toContain('Recovery download failed: blocked object URL');
    let finish!: () => void;
    const saving = vi.spyOn(fileSaving, 'isSavingFile').mockReturnValue(true);
    let finishSave!: () => void;
    vi.spyOn(fileSaving, 'afterFileSaves').mockReturnValue(new Promise(resolve => { finishSave = resolve; }));
    vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => {
      finish = () => { saving.mockReturnValue(false); finishSave(); resolve({ kind: 'cancelled' }); };
    }));
    act(() => { button('Start fresh').click(); });
    await act(async () => { button('Download first').click(); });
    try {
      act(() => { button('Delete the autosave').click(); });
      expect(reloads).toBe(0);
      expect(localStorage.getItem(SESSION)).not.toBeNull();
      expect(localStorage.getItem(TAB)).toBe('results');
      expect(status()).toContain('Wait for the save to finish before reloading.');
      expect(status()).toContain('Recovery download failed: blocked object URL');
    } finally { await act(async () => finish()); }
    expect(status()).not.toContain('Wait for the save to finish');
    expect(status()).toContain('Recovery download failed: blocked object URL');
    act(() => { button('Delete the autosave').click(); });
    expect(reloads).toBe(1);
  });

  it('r3 keeps a failed recovery download local without claiming a backup exists', async () => {
    renderCrashed();
    vi.mocked(saveFile).mockRejectedValueOnce(new Error('blocked object URL'));
    await act(async () => button('Download the autosaved design').click());
    expect(host.textContent).toContain('Recovery download failed: blocked object URL');
    expect(host.textContent).not.toContain('Downloaded as');
  });
  it('M2 shows recovery export cautions after the download', async () => {
    const file = autosaveBackup.autosavedDesignFile()!;
    vi.spyOn(autosaveBackup, 'autosavedDesignFile').mockReturnValue({ ...file,
      notes: ['Auto (optimal) delay reopens fixed at its provisional 0 s.', 'Writer caution'],
    });
    renderCrashed();
    await act(async () => { button('Download the autosaved design').click(); });
    expect(host.querySelector('[role="status"]')!.textContent).toContain('reopens fixed at its provisional 0 s');
    expect(host.querySelector('[role="status"]')!.textContent).toContain('Writer caution');
    expect((host.querySelector('[role="status"]') as HTMLElement).style.whiteSpace).toBe('pre-line');
  });
  it('gives recovery instructions for a backup that exceeds the component limit', async () => {
    const file = autosaveBackup.autosavedDesignFile()!;
    const overLimit = { ...file, reopenable: false, notes: ['This design exceeds the app’s expanded component limit.'] };
    vi.spyOn(autosaveBackup, 'autosavedDesignFile').mockReturnValue(overLimit);
    renderCrashed();
    await act(async () => { button('Download the autosaved design').click(); });
    const receipt = host.querySelector('[role="status"]')!.textContent;
    expect(receipt).toContain('expanded component limit');
    expect(receipt).not.toContain('Open it with Open…');
  });
  it('C-H3 records caught rendering errors and offers a debug log beside recovery actions', async () => {
    renderCrashed();
    expect(sessionDebugLog.text()).toContain('app-error: Error: Cannot read properties of undefined (property omitted)');
    const log = button('Download session debug log');
    log.focus();
    await act(async () => { log.click(); });
    expect(document.activeElement?.id).toBe(log.getAttribute('aria-describedby'));
    expect(vi.mocked(saveFile).mock.calls.at(-1)?.[1].suggestedName).toBe('mmrocket-sim-session-debug.txt');
  });
  it('W4-r44 hands focus between Start fresh and Cancel', () => {
    renderCrashed();
    const start = button('Start fresh');
    start.focus();
    act(() => start.click());
    const cancel = button('Cancel');
    expect(document.activeElement).toBe(cancel);
    act(() => cancel.click());
    expect(document.activeElement).toBe(button('Start fresh'));
  });
  it('fills actual reset loss, then keeps a downloaded backup receipt and reset quiet', async () => {
    renderCrashed();
    expect(host.querySelectorAll('.message-danger')).toHaveLength(1);
    act(() => { button('Start fresh').click(); });
    expect(host.querySelectorAll('.message-danger')).toHaveLength(2);
    await act(async () => { button('Download the autosaved design').click(); });
    expect(host.querySelectorAll('.message-danger')).toHaveLength(1);
    expect(host.querySelector('[role="status"]')!.closest('.message-danger')).toBeNull();
  });
  it('puts Download beside the destructive reset only while the reset would lose something (D7 §5, X09)', async () => {
    renderCrashed();
    act(() => { button('Start fresh').click(); });
    const first = button('Download first');
    expect(first).toBeTruthy();
    // Adjacent to the destructive action, after the loss block.
    expect(first.previousElementSibling?.classList.contains('message-danger')).toBe(true);
    expect(first.nextElementSibling?.textContent).toContain('start fresh');
    first.focus();
    await act(async () => { first.click(); });
    expect(vi.mocked(saveFile)).toHaveBeenCalled();
    // Downloaded: nothing unprotected remains, so neither the fill nor the extra button.
    expect(button('Download first')).toBeUndefined();
    expect(document.activeElement).toBe(button('Download the autosaved design'));
  });
  it('keeps and downloads the latest design when storage refuses the write after a crash', async () => {
    const storage = localStorage;
    saveSessionDebounced({ tree: { ...defaultTree(), name: 'Latest B' }, mountMotors: {}, launch: DEFAULT_CONDITIONS });
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.getItem(key),
      setItem: () => { throw new Error('quota'); },
      get length() { return 0; },
    });
    try {
      renderCrashed();
      act(() => { vi.runAllTimers(); });
      expect(host.querySelector('[role="alert"] p')!.textContent).toContain('latest write could not be stored');
      const leaving = () => {
        const e = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(e);
        return e.defaultPrevented;
      };
      expect(leaving()).toBe(true);
      await act(async () => { button('Download the autosaved design').click(); });
      expect(String(vi.mocked(saveFile).mock.calls[0]![0])).toContain('<name>Latest B</name>');
      expect(leaving()).toBe(false);
    } finally { vi.unstubAllGlobals(); }
  });

  it('renders its children untouched when nothing throws', () => {
    act(() => root.render(<AppBoundary><p>the app</p></AppBoundary>));
    expect(host.textContent).toBe('the app');
  });

  it('a throwing child renders the recovery panel, with the error, instead of a blank page', () => {
    renderCrashed();
    const panel = host.querySelector('[role="alert"]')!;
    expect(panel.textContent).toContain('Something went wrong');
    expect(panel.textContent).toContain('reading maxMach');
    expect(button('Download the autosaved design')).toBeTruthy();
    expect(button('Start fresh')).toBeTruthy();
  });

  it('V211-1 does not promise this design is saved after another tab normally replaces the slot', () => {
    const mine = JSON.parse(localStorage.getItem(SESSION)!) as Record<string, unknown>;
    localStorage.setItem(SESSION, JSON.stringify({ ...mine, stamp: 'normal-other-write',
      tree: { ...defaultTree(), name: 'Other tab design' } }));
    renderCrashed();
    const lead = host.querySelector('[role="alert"] p')!.textContent!;
    expect(lead).not.toContain('Your design is still in');
    expect(lead).toContain('check that it is the design you want to keep');
  });

  it('"Download" hands over the autosaved design as an .ork', async () => {
    renderCrashed();
    await act(async () => { button('Download the autosaved design').click(); });
    expect(saveFile).toHaveBeenCalledTimes(1);
    const [data, opts] = vi.mocked(saveFile).mock.calls[0]!;
    expect(opts.suggestedName).toBe('Crash_Test-autosave.ork');
    expect(opts.extensions).toEqual(['.ork']);
    expect(String(data)).toContain('<name>Crash Test</name>');
    expect(host.textContent).toContain('Open it with Open…');
  });

  it('"Start fresh" asks first, then clears only the design and the remembered tab', () => {
    renderCrashed();
    act(() => { button('Start fresh').click(); });
    expect(reloads).toBe(0);
    expect(localStorage.getItem(SESSION)).not.toBeNull();
    // A write the crashed app left in the debounce must not land after the clear.
    saveSessionDebounced({ tree: { ...defaultTree(), name: 'Pending' }, mountMotors: {}, launch: DEFAULT_CONDITIONS });
    act(() => { button('Delete the autosave and start fresh').click(); });
    vi.runAllTimers();
    expect(reloads).toBe(1);
    expect(localStorage.getItem(SESSION)).toBeNull();
    expect(localStorage.getItem(TAB)).toBeNull();
    // Everything that is the only copy of something else is kept.
    expect(localStorage.getItem(RUNS)).toBe('[{"id":"r1"}]');
    expect(localStorage.getItem(EX)).toBe('[{"motorId":"ex1"}]');
  });

  it('"Start fresh" leaves ANOTHER tab’s autosave alone, and says so first (from review)', () => {
    // Another tab wrote its design into the slot since this one last did.
    const mine = JSON.parse(localStorage.getItem(SESSION)!) as Record<string, unknown>;
    const theirs = JSON.stringify({ ...mine, stamp: 'othertab', tree: { ...defaultTree(), name: 'Other Tab' } });
    localStorage.setItem(SESSION, theirs);
    renderCrashed();
    act(() => { button('Start fresh').click(); });
    expect(host.textContent).toContain('holds a design from another tab');
    act(() => { button('Discard this tab').click(); });
    expect(reloads).toBe(1);
    expect(localStorage.getItem(SESSION)).toBe(theirs);
    expect(localStorage.getItem(TAB)).toBeNull();
  });

  it('Cancel keeps the autosave', () => {
    renderCrashed();
    act(() => { button('Start fresh').click(); });
    act(() => { button('Cancel').click(); });
    expect(reloads).toBe(0);
    expect(localStorage.getItem(SESSION)).not.toBeNull();
  });
});

/**
 * A CRASH DURING A MULTI-TAB CONFLICT (seam review of audit 2026-09-22). While
 * another tab owns the autosave, this tab's changes are held in memory only
 * (services/session.ts), and App's leave-page prompt — the one guard on them —
 * unmounted with App when it threw. The panel then said the design "is still
 * in this browser's autosave" while the slot held the other tab's, and closing
 * the tab lost this one's work without a word.
 */
describe('AppBoundary — this tab’s changes held back by another tab', () => {
  /** Another tab takes the slot, then this tab edits: the edit is held, not written. */
  const holdAnEdit = () => {
    const mine = JSON.parse(localStorage.getItem(SESSION)!) as Record<string, unknown>;
    localStorage.setItem(SESSION, JSON.stringify({ ...mine, stamp: 'othertab', tree: { ...defaultTree(), name: 'Other Tab' } }));
    saveSessionDebounced({ tree: { ...defaultTree(), name: 'Crash Test, edited' }, mountMotors: {}, launch: DEFAULT_CONDITIONS });
    vi.runAllTimers();
  };
  const leaving = () => {
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  };

  it('keeps asking before the page is left, and says the autosave does not hold this design', () => {
    holdAnEdit();
    renderCrashed();
    const lead = host.querySelector('[role="alert"] p')!.textContent!;
    expect(lead).toContain('another tab holds the autosave');
    expect(lead).not.toContain('latest write could not be stored');
    expect(lead).not.toContain('still in this browser');
    expect(lead).toContain('not in this browser’s autosave');
    expect(leaving()).toBe(true);
  });

  it('lets the page go once this tab’s design has been downloaded', async () => {
    holdAnEdit();
    renderCrashed();
    await act(async () => { button('Download the autosaved design').click(); });
    expect(String(vi.mocked(saveFile).mock.calls[0]![0])).toContain('<name>Crash Test, edited</name>');
    expect(leaving()).toBe(false);
  });

  it('does not ask when the autosave holds this tab’s design, as it usually does', () => {
    renderCrashed();
    expect(host.querySelector('[role="alert"] p')!.textContent).toContain('Download the autosave');
    expect(leaving()).toBe(false);
  });

  it('asks, and says so, when another tab takes the autosave over after the crash', () => {
    const stop = watchOtherTabs();
    try {
      renderCrashed();
      expect(leaving()).toBe(false);
      // Another tab's "Keep this tab's design" writes over this tab's own, naming it.
      // (`over` sits right after the stamp, where session.ts writes and reads it.)
      const { stamp, ...rest } = JSON.parse(localStorage.getItem(SESSION)!) as { stamp: string };
      const theirs = JSON.stringify({ stamp: 'othertab', over: stamp, ...rest, tree: { ...defaultTree(), name: 'Other Tab' } });
      localStorage.setItem(SESSION, theirs);
      act(() => { window.dispatchEvent(new StorageEvent('storage', { key: SESSION, newValue: theirs })); });
      expect(host.querySelector('[role="alert"] p')!.textContent).toContain('not in this browser’s autosave');
      expect(leaving()).toBe(true);
    } finally {
      stop();
    }
  });
});
