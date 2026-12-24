// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NozzleField } from './NozzleField.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { nozzleForMotorId, resetNozzleDbCache } from '../services/nozzleDb.js';
import { setReloadHold } from '../services/swUpdate.js';

/**
 * THE NOZZLE DATA COULD NOT BE DOWNLOADED (audit 2026-09-30). `nozzles.json` is
 * a lazy chunk of its own (services/nozzleDb.ts), so it can fail where the rest
 * of the page did not: offline before the service worker had cached it, or in a
 * tab older than the deploy that replaced it. The field's lookup had no catch,
 * so the rejection went nowhere — main.tsx's handler paints only into an EMPTY
 * root — and the field waited for an answer that never came: no fill, no
 * disagreement, no provenance line, and nothing to say why.
 *
 * The chunk fails here the way the network fails it, through nozzleDb's own
 * import and with Chrome's words, thrown where nozzleDb reads the module's
 * default export (vitest wraps a factory's own throw in a message of its own;
 * App.lazyDialogs.test.tsx does the same). `data.fail` lets a later look-up
 * succeed. In Chrome that look-up comes only after the reload the note offers:
 * the browser keeps a failed chunk for the life of the page (nozzleDb.ts says
 * what was measured), and this mock re-reads `default` where Chrome would not
 * fetch again. So the recovery case proves that nozzleDb keeps no failure of
 * its OWN, not that a page heals itself once the connection is back.
 */
const data = vi.hoisted(() => ({ fail: true }));
vi.mock('../data/nozzles.json', async (importOriginal) => {
  const real = await importOriginal<{ default: unknown }>();
  return {
    get default(): unknown {
      if (data.fail) {
        throw new TypeError('Failed to fetch dynamically imported module: '
          + 'https://example.test/assets/nozzles-x.js');
      }
      return real.default;
    },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// D13-10W: nozzle 01000-1, exit 0.188 in = 4.775 mm (NozzleField.test.tsx's motor).
const D13 = '5f4294d20002310000000021';
let D13_EXIT_M: number;

let host: HTMLDivElement;
let root: Root;
let committed: (number | null)[];

// Read the successful shipped lookup before the failure cases, so the expected
// exit follows the data. Each case resets the map and enables the failure seam.
beforeAll(async () => {
  data.fail = false;
  D13_EXIT_M = (await nozzleForMotorId(D13))!.exitDiameterM;
  data.fail = true;
});

beforeEach(() => {
  setReloadHold(() => false);
  // Every case starts with nothing loaded: a map an earlier case loaded would
  // answer this case's look-up without reading `data.fail` at all.
  resetNozzleDbCache();
  data.fail = true;
  committed = [];
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  // The field reports the failure on the console for a bug report; keep the run quiet.
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const render = (over: {
  exitDiameterM?: number | null;
  motors?: { motorId: string; count: number; label?: string; statedNozzleExitM?: number }[];
  clearedFor?: { previousLabel: string; previousM: number } | null;
  nozzleFor?: typeof nozzleForMotorId;
} = {}) => {
  act(() => {
    root.render(
      <PrefsProvider>
        <NozzleField
          stageName="Sustainer"
          exitDiameterM={over.exitDiameterM ?? null}
          motors={over.motors ?? [{ motorId: D13, count: 1 }]}
          motorLabel="D13-10"
          clearedFor={over.clearedFor ?? null}
          nozzleFor={over.nozzleFor}
          onCommit={(m) => { committed.push(m); }}
        />
      </PrefsProvider>,
    );
  });
};

/**
 * Poll inside act() against a WALL-CLOCK budget, not a tick count
 * (NozzleField.test.tsx's flush says why a fixed count is a race). Under the
 * test's own 5 s, so a miss names what it was waiting for.
 */
async function waitFor(pred: () => boolean, what: string, timeoutMs = 3000): Promise<void> {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  }
}

const note = () => host.querySelector('[data-nozzle="unavailable"]');
const text = () => host.textContent ?? '';

describe('NozzleField — the nozzle data could not be loaded', () => {
  it('V211-1 keeps a held design when its data fallback offers reload', async () => {
    const reload = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload } as Location);
    setReloadHold(() => true);
    render();
    await waitFor(() => note() !== null, 'the could-not-load note');
    act(() => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Reload'))!.click());
    expect(reload).not.toHaveBeenCalled();
    expect(note()!.textContent).toContain('shared autosave');
  });
  it('says so and offers the reload, instead of waiting for a figure that never comes', async () => {
    render({ exitDiameterM: null });
    await waitFor(() => note() !== null, 'the could-not-load note');
    expect(note()!.textContent).toMatch(/nozzle data could not be loaded/);
    expect(note()!.textContent).toContain('so the app cannot look up a published exit for this motor');
    expect(note()!.textContent).toContain('Save this tab’s design as an .ork file before reloading');
    expect(note()!.closest('.message-caution')).not.toBeNull();
    // Blank is not "automatic" while nothing can fill it: say what blank does.
    expect(note()!.textContent).toMatch(/pressure-thrust term and the power-on base-drag reduction are both off/);
    const reload = [...host.querySelectorAll('button')].find((b) => /Reload the page/.test(b.textContent ?? ''));
    expect(reload, 'the reload button').toBeTruthy();
    expect(committed).toEqual([]);
  });

  it.each([
    { exitDiameterM: null, motorId: '' }, { exitDiameterM: null, motorId: 'ex:missing' },
    { exitDiameterM: 0.015, motorId: '' }, { exitDiameterM: 0.015, motorId: 'ex:missing' },
  ])('O5 handles a mixed loadout with exit $exitDiameterM and missing exit for "$motorId"', async ({ exitDiameterM, motorId }) => {
    const missing = vi.fn(async (id: string | undefined) => {
      if (id === 'catalogue-fixture') throw new Error('catalogue offline');
      return null;
    });
    await act(async () => render({
      exitDiameterM,
      motors: [{ motorId: 'catalogue-fixture', count: 1 }, { motorId, count: 1 }],
      clearedFor: { previousLabel: 'Prior motor', previousM: 0.012 }, nozzleFor: missing,
    }));
    expect(missing).toHaveBeenCalledWith('catalogue-fixture');
    expect(host.querySelector('[data-nozzle="missing-exit"]')).toBeNull();
    // A blank field still says why it is blank and what blank means.
    if (exitDiameterM === null) expect(host.querySelector('[data-nozzle="cleared"]')?.textContent)
      .toMatch(/A usable exit diameter is missing for at least one loaded motor.*both off for this stage/);
    expect(text()).not.toContain('could not be loaded');
    expect(committed).toEqual([]);
  });

  it('Dec21:S13a-17-1 names a settled miss alongside a known exit and a failed lookup', async () => {
    const lookup = vi.fn(async (id: string | undefined) => {
      if (id === 'catalogue-fixture') throw new Error('catalogue offline');
      return null;
    });
    await act(async () => render({
      motors: [
        { motorId: '', count: 1, statedNozzleExitM: 0.01 },
        { motorId: 'catalogue-fixture', count: 1, label: 'Unchecked motor' },
        { motorId: 'ex:missing', count: 1, label: 'Local motor' },
      ],
      nozzleFor: lookup,
    }));
    const missing = host.querySelector('[data-nozzle="missing-exit"]');
    expect(missing?.textContent).toContain('No usable exit diameter for Local motor.');
    expect(committed).toEqual([]);
  });

  // SECOND ON PURPOSE. This is the one case that LOADS the data, and nozzleDb
  // keeps a loaded map for as long as its module lives, which is the whole
  // file. Every case after this one needs the look-up to fail, so they fail in
  // the default order if the map is ever carried from one case to the next —
  // the order dependence a shuffled run found (2026-10-01), when this case ran
  // last and hid it.
  it('J23N r6 hides a cleared caution when a later nozzleForMotorId lookup succeeds', async () => {
    const clearedFor = { previousLabel: 'Prior motor', previousM: 0.012 };
    render({ exitDiameterM: null, clearedFor });
    await waitFor(() => note() !== null, 'the could-not-load note');
    data.fail = false;
    // A new loadout looks again (four of the same motor: twice one exit).
    render({ exitDiameterM: null, motors: [{ motorId: D13, count: 4 }], clearedFor });
    await waitFor(() => host.querySelector('[data-nozzle="published"]') !== null, 'automatic provenance');
    expect(committed).toEqual([]);
    expect(Number(host.querySelector('input')!.placeholder)).toBeCloseTo(2 * D13_EXIT_M * 1000, 2);
    expect(note()).toBeNull();
    expect(host.querySelector('[data-nozzle="cleared"]')).toBeNull();
    expect(host.querySelector('.message-caution')).toBeNull();
    expect(text()).not.toContain('No usable exit diameter');
    expect(text()).not.toMatch(/could not be loaded/);
  });

  it('does not claim the blank switches anything off when the field holds a value', async () => {
    render({ exitDiameterM: 0.0102 });
    await waitFor(() => note() !== null, 'the could-not-load note');
    expect(note()!.textContent).not.toMatch(/both off/);
    expect(host.querySelector('.message-caution')).toBeNull();
    // Nor is the value called a disagreement: there is nothing to disagree with.
    expect(host.querySelector('[data-nozzle="disagrees"]')).toBeNull();
  });

  it('says nothing about it on a stage switched off, where nothing is filled or checked', async () => {
    render({ exitDiameterM: 0 });
    // Let the look-up settle: a second render with a value proves it has.
    render({ exitDiameterM: 0.0102 });
    await waitFor(() => note() !== null, 'the look-up to settle');
    render({ exitDiameterM: 0 });
    expect(note()).toBeNull();
    expect(host.querySelector('[data-nozzle="off"]')).not.toBeNull();
  });

  it('does not tell a cleared stage its new motor publishes nothing when the data did not load', async () => {
    // useNozzleFollow clears the previous motor's exit when the new motor's
    // figure cannot be loaded. "No usable exit diameter" would then be
    // false: the figure may exist, it could not be looked up.
    render({ exitDiameterM: null, clearedFor: { previousLabel: 'J350W', previousM: 0.012 } });
    await waitFor(() => note() !== null, 'the could-not-load note');
    expect(host.querySelector('[data-nozzle="cleared"]')?.textContent).toMatch(/was for J350W/);
    expect(text()).not.toContain('No usable exit diameter');
  });
});
