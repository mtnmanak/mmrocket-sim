// @vitest-environment happy-dom
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlightResult } from '@online-openrocket/engine';
import { FlightCharts } from './FlightCharts.js';
import { PrefsProvider, usePrefs } from '../prefs/PrefsContext.js';
import * as saving from '../services/saveFile.js';
import { LEGACY_RUN_MATCH_UNCHECKED } from '../services/simReport.js';

/**
 * The raw flight-data downloads live beside the plots they produce.
 *
 * They used to sit in the launch report's header, and a THIRD button sat above
 * the charts writing a 12-column subset under the name `flight-data.csv` —
 * so the file that sounded canonical was the poorest export on the page, and
 * the two good ones vanished exactly when a user went looking for them (they
 * were gated on an in-memory result that selecting a saved run destroyed).
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// happy-dom has no canvas, and uPlot draws into one on a rAF tick — an
// unhandled "Cannot read properties of null (reading 'clearRect')" that fails
// the file long after the assertions passed. Same no-op 2D context
// DragPanel.test.tsx uses: these tests are about labels and filenames, never
// about pixels.
const ctx2d = new Proxy({}, {
  get: (_t, prop) => (prop === 'measureText' ? () => ({ width: 0 }) : () => undefined),
});
HTMLCanvasElement.prototype.getContext = (() => ctx2d) as unknown as HTMLCanvasElement['getContext'];
class NoPath { moveTo() {} lineTo() {} closePath() {} rect() {} arc() {} addPath() {} }
(globalThis as unknown as { Path2D: unknown }).Path2D ??= NoPath;

let host: HTMLDivElement;
let root: Root;

/** A minimal flight with two populated series, enough for one panel. */
function fakeResult(): FlightResult {
  const time = [0, 0.5, 1];
  return {
    summary: {
      maxAltitude: 100, maxVelocity: 40, maxAcceleration: 90, maxMachNumber: 0.12,
      timeToApogee: 1, flightTime: 3, groundHitVelocity: 4, launchRodVelocity: 15,
      deploymentVelocity: 4, optimumDelay: 1,
    },
    series: { time, altitude: [0, 30, 100], velocity: [0, 35, 40] },
    events: [],
  } as unknown as FlightResult;
}

const mount = (onFullSeries?: () => Promise<FlightResult>, staleReason?: string | readonly string[] | null,
  result: FlightResult = fakeResult()) => act(() => root.render(
  <PrefsProvider>
    <FlightCharts flightName="Big Dog 4in · C6 (Estes)" result={result} onFullSeries={onFullSeries} designName="Big Dog 4in"
      staleReason={staleReason} />
  </PrefsProvider>,
));

const buttons = () => Array.from(host.querySelectorAll('button'));

it('J6 clears flight-owned errors and ignores an old flight’s pending rejection', async () => {
  let reject!: (e: Error) => void;
  mount(() => new Promise((_resolve, no) => { reject = no; }));
  await act(async () => labelled('⬇ Flight data (.csv)')!.click());
  mount(() => Promise.resolve(fakeResult()));
  await act(async () => reject(new Error('old flight failed')));
  expect(host.textContent).not.toContain('old flight failed');
  mount(() => Promise.reject(new Error('current flight failed')));
  await act(async () => labelled('⬇ Flight data (.csv)')!.click());
  expect(host.textContent).toContain('current flight failed');
  mount(() => Promise.resolve(fakeResult()));
  expect(host.textContent).not.toContain('current flight failed');
});
const labelled = (text: string) =>
  buttons().find((b) => (b.textContent ?? '').includes(text)) as HTMLButtonElement | undefined;

it.each(['Flight data (.csv)', 'Flight data + charts (.xlsx)'])('W4-r24 keeps focus in Flight plots while %s re-flies', async label => {
  let fail!: (error: Error) => void;
  mount(() => new Promise((_resolve, reject) => { fail = reject; }));
  const action = labelled(label)!;
  action.focus();
  act(() => action.click());
  expect(action.disabled).toBe(true);
  expect(document.activeElement).toBe(host.querySelector('h2'));
  await act(async () => fail(new Error('Test re-flight stopped')));
  expect(action.disabled).toBe(false);
});

it.each(['Flight data (.csv)', 'Flight data + charts (.xlsx)'])('O1 keeps the %s fallback with the design that requested it', async label => {
  let finish!: (result: FlightResult) => void;
  const recording = new Promise<FlightResult>(resolve => { finish = resolve; });
  let generation = 0;
  const earlier = vi.fn();
  let notice = 'Replacement import notice';
  const unsubscribe = saving.onExportDownloadFallback(() => {
    const owner = generation;
    return message => { if (generation === owner) notice = message; else earlier(message); };
  });
  const picker = vi.fn(async () => ({
    name: 'chosen', createWritable: async () => { throw new Error('disk full'); },
  }));
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('showSaveFilePicker', picker);
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    mount(() => recording);
    act(() => labelled(label)!.click());
    expect(picker).not.toHaveBeenCalled();
    generation++;
    mount(undefined);
    await act(async () => finish(fakeResult()));
    expect(download).toHaveBeenCalledOnce();
    expect(earlier).toHaveBeenCalledWith(expect.stringContaining('disk full'));
    expect(notice).toBe('Replacement import notice');
  } finally {
    unsubscribe();
    vi.unstubAllGlobals();
  }
});

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe('FlightCharts — the Flight plots block', () => {
  it.each(['Edit layout', 'Remove layout', 'New layout'])('Dec21:S3d-b7 handles external deletion with focus on %s', label => {
    const key = 'online-openrocket.prefs.v1';
    localStorage.setItem(key, JSON.stringify({ flightExportLayoutId: 'ascent', flightExportLayouts: [
      { id: 'ascent', name: 'Ascent', columns: [{ key: 'altitude', unit: 'm' }], events: {} },
    ] }));
    mount(() => Promise.resolve(fakeResult()));
    const chooser = host.querySelector<HTMLSelectElement>('[aria-label="Export layout"]')!;
    expect(chooser.value).toBe('ascent');
    const action = labelled(label)!;
    act(() => action.focus());
    act(() => { action.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null })); });
    expect(document.activeElement).toBe(action);
    act(() => {
      const newValue = JSON.stringify({ flightExportLayouts: [] });
      localStorage.setItem(key, newValue);
      window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea: localStorage }));
    });
    expect(chooser.value).toBe('');
    expect(labelled('Edit layout')).toBeUndefined();
    expect(labelled('Remove layout')).toBeUndefined();
    expect(document.activeElement).toBe(label === 'New layout' ? action : chooser);
  });

  it('S3b-g9 / S3c-13 returns focus to Export layout after removing the selected layout', () => {
    const recipe = { columns: [{ key: 'altitude', unit: 'm' }], events: {} };
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({
      flightExportLayoutId: 'ascent',
      flightExportLayouts: [{ id: 'ascent', name: 'Ascent', ...recipe }, { id: 'descent', name: 'Descent', ...recipe }],
    }));
    try {
      mount(() => Promise.resolve(fakeResult()));
      const select = host.querySelector<HTMLSelectElement>('[aria-label="Export layout"]')!;
      expect(select.value).toBe('ascent');
      const valueOnFocus = vi.fn(() => select.value);
      select.addEventListener('focus', valueOnFocus);
      const remove = labelled('Remove layout')!;
      act(() => remove.focus());
      expect(document.activeElement).toBe(remove);
      act(() => remove.click());
      expect([...select.options].map(o => o.value)).toEqual(['', 'descent']);
      expect(remove.isConnected).toBe(false);
      expect(select.value).toBe('');
      expect(document.activeElement).toBe(select);
      expect(valueOnFocus).toHaveReturnedWith('');
    } finally { localStorage.clear(); }
  });

  it('S3c-b10 distinguishes restored layouts with the same name by columns, units and event bounds', () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ flightExportLayouts: [
      { id: 'meters', name: 'Ascent', columns: [{ key: 'altitude', unit: 'm' }], events: {} },
      { id: 'feet', name: 'Ascent', columns: [{ key: 'altitude', unit: 'ft' }], events: { to: 'APOGEE' } },
    ] }));
    try {
      mount(() => Promise.resolve(fakeResult()));
      const options = [...host.querySelector<HTMLSelectElement>('[aria-label="Export layout"]')!.options];
      expect(options.find(o => o.value === 'meters')?.textContent).toBe('Ascent — Altitude (m) · Full flight');
      expect(options.find(o => o.value === 'feet')?.textContent).toBe('Ascent — Altitude (ft) · Start to Apogee');
    } finally { localStorage.clear(); }
  });

  it('S3c-b10 distinguishes a saved Full export and numbers identical saved recipes', () => {
    const recipe = { columns: [{ key: 'altitude', unit: 'm' }], events: {} };
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ flightExportLayouts: [
      { id: 'reserved', name: 'Full export', ...recipe },
      { id: 'ascent-first', name: 'Ascent', ...recipe },
      { id: 'ascent-second', name: 'Ascent', ...recipe },
    ] }));
    try {
      mount(() => Promise.resolve(fakeResult()));
      const options = [...host.querySelector<HTMLSelectElement>('[aria-label="Export layout"]')!.options];
      expect(options.map(o => [o.value, o.textContent])).toEqual([
        ['', 'Full export'],
        ['reserved', 'Full export — Altitude (m) · Full flight'],
        ['ascent-first', 'Ascent — Altitude (m) · Full flight'],
        ['ascent-second', 'Ascent — Altitude (m) · Full flight (2)'],
      ]);
    } finally { localStorage.clear(); }
  });

  it('S3c-b10 includes the angle suffix in q·α layout units', () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ flightExportLayouts: [
      { id: 'pascals', name: 'Flight load', columns: [{ key: 'qAlpha', unit: 'Pa' }], events: {} },
      { id: 'psi', name: 'Flight load', columns: [{ key: 'qAlpha', unit: 'psi' }], events: {} },
    ] }));
    try {
      mount(() => Promise.resolve(fakeResult()));
      const options = [...host.querySelector<HTMLSelectElement>('[aria-label="Export layout"]')!.options];
      expect(options.find(o => o.value === 'pascals')?.textContent).toBe('Flight load — q·α (Pa·rad) · Full flight');
      expect(options.find(o => o.value === 'psi')?.textContent).toBe('Flight load — q·α (psi·rad) · Full flight');
    } finally { localStorage.clear(); }
  });

  it('N038 saves a named export layout, uses it for downloads, and restores full export in one click', async () => {
    localStorage.clear();
    const blobs: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { blobs.push(blob as Blob); return 'blob:x'; });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    mount(() => Promise.resolve(fakeResult()));
    act(() => labelled('New layout')!.click());
    const name = host.querySelector<HTMLInputElement>('input[aria-label="Layout name"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Altitude only');
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => labelled('Clear columns')!.click());
    act(() => host.querySelector<HTMLInputElement>('input[aria-label="Export Altitude"]')!.click());
    const units = host.querySelector<HTMLSelectElement>('select[aria-label="Altitude unit"]')!;
    act(() => { units.value = 'ft'; units.dispatchEvent(new Event('change', { bubbles: true })); });
    act(() => labelled('Save layout')!.click());
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Export layout"]')!.selectedOptions[0]!.textContent).toBe('Altitude only');
    const emphasize = host.querySelector<HTMLButtonElement>('[aria-label="Emphasize Velocity"]')!;
    expect(emphasize).not.toBeNull();
    await act(async () => emphasize.click());
    expect(emphasize.getAttribute('aria-pressed')).toBe('true');
    expect(emphasize.querySelector<HTMLElement>('.series-emphasis-mark')!.style.visibility).toBe('visible');
    expect(host.textContent).toContain('Downloads use layout “Altitude only” for all flight branches.');
    expect(host.textContent).not.toContain('Downloads include every recorded series and all flight branches.');
    await act(async () => labelled('⬇ Flight data (.csv)')!.click());
    const csv = await blobs[0]!.text();
    expect(csv).toContain('Altitude (ft)\n0\n');
    expect(csv).not.toContain('Time (s)');
    expect(JSON.parse(localStorage.getItem('online-openrocket.prefs.v1')!).flightExportLayouts).toHaveLength(1);
    act(() => labelled('Full export')!.click());
    expect(emphasize.getAttribute('aria-pressed')).toBe('true');
    expect(host.textContent).toContain('Downloads include every recorded series and all flight branches.');
    await act(async () => labelled('⬇ Flight data (.csv)')!.click());
    expect(await blobs[1]!.text()).toContain('Time (s),Altitude (m),Velocity (m/s)');
    localStorage.clear();
  });
  it('has a heading, so the block is named rather than floating', () => {
    mount(() => Promise.resolve(fakeResult()));
    expect(host.querySelector('h2')?.textContent).toBe('Flight plots');
    expect(host.querySelector('.flight-identity')?.textContent).toBe('Big Dog 4in · C6 (Estes)');
  });

  it('captions the pair with what the files actually contain', () => {
    mount(() => Promise.resolve(fakeResult()));
    expect(host.querySelector('.download-caption')?.textContent)
      .toBe('Download this flight, every timestep:');
  });

  it('names its data, with the format as the parenthetical', () => {
    mount(() => Promise.resolve(fakeResult()));
    expect(labelled('⬇ Flight data (.csv)')).toBeTruthy();
    expect(labelled('⬇ Flight data + charts (.xlsx)')).toBeTruthy();
  });

  it('the 12-column subset button is gone — it was a lossless subset of the CSV', () => {
    mount(() => Promise.resolve(fakeResult()));
    // The old chip-bar button was labelled exactly "⬇ CSV".
    expect(buttons().some((b) => (b.textContent ?? '').trim() === '⬇ CSV')).toBe(false);
  });

  it('offers no downloads at all when nothing here can produce them', () => {
    mount(undefined);
    expect(labelled('⬇ Flight data (.csv)')).toBeUndefined();
    expect(host.querySelector('.download-caption')).toBeNull();
    // The plots themselves still render.
    expect(host.querySelector('h2')?.textContent).toBe('Flight plots');
    expect(host.querySelector('.flight-identity')?.textContent).toBe('Big Dog 4in · C6 (Estes)');
  });

  it('stamps the design name into both filenames', async () => {
    const full = vi.fn(() => Promise.resolve(fakeResult()));
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const saved: string[] = [];
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) {
      saved.push(this.download);
    };
    try {
      mount(full);
      await act(async () => { labelled('⬇ Flight data (.csv)')!.click(); });
      await act(async () => { labelled('⬇ Flight data + charts (.xlsx)')!.click(); });
    } finally {
      HTMLAnchorElement.prototype.click = origClick;
    }
    expect(full).toHaveBeenCalledTimes(2);
    // A bare `flight-data.csv` says nothing about which rocket produced it,
    // and the old pair collided by base name with the deleted subset export.
    expect(saved).toEqual([expect.stringMatching(/^Big_Dog_4in-flight-data-\d{4}-\d\d-\d\d_\d{4}\.csv$/), expect.stringMatching(/^Big_Dog_4in-flight-data-\d{4}-\d\d-\d\d_\d{4}\.xlsx$/)]);
  });

  it('re-flying is stated, and a failure is shown rather than swallowed', async () => {
    const full = vi.fn(() => Promise.reject(new Error('kernel said no')));
    mount(full);
    await act(async () => { labelled('⬇ Flight data (.csv)')!.click(); });
    expect(host.textContent).toContain('Flight-data export failed: kernel said no');
  });

  /**
   * These two files are produced by RE-FLYING the design as it stands, so
   * while something has changed under the shown flight the file they write
   * describes a different rocket from the plots above them — with the plots'
   * own design name on it. The 📈 Charts button already refused in that
   * state; these did not (his 18 Sep item 43, shipped 2026-09-21).
   *
   * The reachable route is the MEASURED AIRFRAME MASS: it changes the
   * hardware the weighed pad mass implies without touching the design, and it
   * is not in the dependency list of the effect that clears the flight.
   * Editing the design, the motors, the launch conditions — or the pad mass
   * itself — clears the flight outright, so there is no button left to press.
   */
  describe('the downloads refuse while the shown flight is stale', () => {
    it('disables both, and says why in text rather than only in a tooltip', () => {
      mount(vi.fn(), 'the weighed pad mass');
      expect(labelled('⬇ Flight data (.csv)')!.disabled).toBe(true);
      expect(labelled('⬇ Flight data + charts (.xlsx)')!.disabled).toBe(true);
      // A browser shows no tooltip on a disabled button, so the reason has to
      // be on the page.
      expect(host.textContent)
        .toContain('Not available — the weighed pad mass changed since this flight');
      expect(host.textContent).toContain('Press Launch to fly the current design');
    });

    it('points the buttons at that explanation for a screen reader', () => {
      mount(vi.fn(), 'the weighed pad mass');
      const csv = labelled('⬇ Flight data (.csv)')!;
      expect(csv.getAttribute('aria-describedby')).toBe('flight-data-stale');
      expect(host.querySelector('#flight-data-stale')!.getAttribute('role')).toBe('status');
    });

    it('S7a-12 names known changes alongside the older-run uncertainty in both download titles', () => {
      const titles = () => ['\u2b07 Flight data (.csv)', '\u2b07 Flight data + charts (.xlsx)'].map(label => {
        const button = labelled(label)!;
        expect(button.disabled).toBe(true);
        return button.title;
      });
      mount(vi.fn(), [LEGACY_RUN_MATCH_UNCHECKED, 'the launch conditions']);
      expect(titles()).toEqual(Array(2).fill('Unavailable: the launch conditions changed since this flight was flown; the match with the current design and motors cannot be checked for this older run. Press Launch to fly the current design, then export.'));
      mount(vi.fn(), [LEGACY_RUN_MATCH_UNCHECKED]);
      expect(titles()).toEqual(Array(2).fill('The app cannot check the design match for this older run. Press Launch to fly the current design, then export.'));
    });

    it('leaves them alone, and the caption unchanged, when nothing has changed', () => {
      mount(vi.fn(), null);
      expect(labelled('⬇ Flight data (.csv)')!.disabled).toBe(false);
      expect(host.textContent).toContain('Download this flight, every timestep');
      expect(host.querySelector('#flight-data-stale')!.getAttribute('role')).toBe('status');
      expect(labelled('⬇ Flight data (.csv)')!.getAttribute('aria-describedby')).toBeNull();
    });

    it('does not fire the re-fly when a disabled button is clicked', () => {
      const full = vi.fn(() => Promise.resolve(fakeResult()));
      mount(full, 'the weighed pad mass');
      labelled('⬇ Flight data (.csv)')!.click();
      expect(full).not.toHaveBeenCalled();
    });
  });

  /**
   * A LAUNCH FLIES ON THE SAME ENGINE (audit 2026-09-30). The downloads re-fly
   * the shown flight on the design's handle, and a Launch on auto delay yields
   * between its probes: a re-fly fired then handed the handle back on the
   * current model, and the rest of the Launch flew Classic under an
   * auto-supersonic stamp. So while one runs they wait, and say why.
   */
  describe('the downloads wait while a flight is running', () => {
    const running = (full: () => Promise<FlightResult>, staleReason: string | null = null) => act(() => root.render(
      <PrefsProvider>
        <FlightCharts flightName="Big Dog 4in · C6 (Estes)" result={fakeResult()} onFullSeries={full} designName="Big Dog 4in"
          staleReason={staleReason} flightRunning />
      </PrefsProvider>,
    ));

    it('disables both, says why in text, and a click fires no re-fly', () => {
      const full = vi.fn(() => Promise.resolve(fakeResult()));
      running(full);
      expect(labelled('⬇ Flight data (.csv)')!.disabled).toBe(true);
      expect(labelled('⬇ Flight data + charts (.xlsx)')!.disabled).toBe(true);
      expect(host.querySelector('#flight-data-stale')?.textContent).toBe('Not available while a flight is running.');
      expect(labelled('⬇ Flight data (.csv)')!.getAttribute('aria-describedby')).toBe('flight-data-stale');
      labelled('⬇ Flight data (.csv)')!.click();
      expect(full).not.toHaveBeenCalled();
    });

    it('a stale flight still says it is stale: that outlasts the flight', () => {
      running(vi.fn(), 'the weighed pad mass');
      expect(host.textContent).toContain('Not available — the weighed pad mass changed since this flight');
    });
  });
});

/**
 * Audit 2026-09-22, row 463: each plot was a bare canvas — a screen reader got
 * the heading and the legend's series name, never the curve, and nothing said
 * the CSV beside it holds the same data.
 */
describe('FlightCharts — each chart is named, in words', () => {
  const canvases = () => [...host.querySelectorAll('canvas')].filter((c) => c.getAttribute('role') === 'img');

  it('names every plotted curve with its shape and points at the CSV', () => {
    mount(() => Promise.resolve(fakeResult()));
    const named = canvases().map((c) => c.getAttribute('aria-label') ?? '');
    const altitude = named.find((n) => n.startsWith('Altitude'));
    expect(altitude, named.join(' | ')).toBeDefined();
    expect(altitude).toMatch(/^Altitude \(\w+\) over time — Big Dog 4in · C6 \(Estes\), 0 s to 1 s\./);
    expect(altitude).toContain('The Flight data (.csv) download above holds every timestep.');
    expect(named.some((n) => n.startsWith('Velocity'))).toBe(true);
  });

  it('does not point at a download that is not offered', () => {
    mount(undefined);
    const named = canvases().map((c) => c.getAttribute('aria-label') ?? '');
    expect(named.length).toBeGreaterThan(0);
    for (const n of named) expect(n).not.toContain('.csv');
  });
});

describe('FlightCharts — a refused download is not promised', () => {
  it('drops the CSV sentence while the design has moved under the flight', () => {
    // One result and one callback, so only the stale reason changes between renders.
    const result = fakeResult();
    const full = () => Promise.resolve(result);
    const show = (staleReason: string | null) => act(() => root.render(
      <PrefsProvider>
        <FlightCharts flightName="Big Dog 4in · C6 (Estes)" result={result} onFullSeries={full} designName="Big Dog 4in" staleReason={staleReason} />
      </PrefsProvider>,
    ));
    show('the weighed pad mass');
    const named = [...host.querySelectorAll('canvas[role="img"]')].map((c) => c.getAttribute('aria-label') ?? '');
    expect(named.length).toBeGreaterThan(0);
    for (const n of named) expect(n).not.toContain('.csv');
    // And back, on the same canvases — re-worded, not rebuilt.
    const before = host.querySelector('canvas[role="img"]');
    show(null);
    expect(host.querySelector('canvas[role="img"]')?.getAttribute('aria-label')).toContain('Flight data (.csv)');
    expect(host.querySelector('canvas[role="img"]')).toBe(before);
  });
});

it('constructs all comparisons with real uPlot options (canvas calls stubbed)', async () => {
  const flight = fakeResult();
  flight.series.acceleration = [1, 2, 3];
  flight.series['Vz'] = [0, 20, -4];
  flight.series.stability = [2, 2, 2];
  flight.series.cpLocation = [1, 1, 1];
  flight.series.cgLocation = [0.8, 0.8, 0.8];
  flight.series.altitude = [0, 100, 30];
  flight.series.Px = [0, 20, 10];
  flight.series.Py = [0, 10, 30];
  await act(async () => { root.render(<PrefsProvider><FlightCharts flightName="Big Dog 4in · C6 (Estes)" result={flight} /></PrefsProvider>); });
  const chooser = host.querySelector('.comparison-controls select') as HTMLSelectElement;
  for (const option of [...chooser.options].slice(1)) {
    await act(async () => {
      chooser.value = option.value; chooser.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    const panel = host.querySelector('.comparison-panel')!;
    expect(panel.querySelector('canvas[role="img"]')?.getAttribute('aria-label')).toContain(option.textContent);
    // Custom time/X plots can have one Y curve; the named comparisons have two or more.
    expect(panel.querySelectorAll('.u-series').length).toBeGreaterThanOrEqual(option.value === 'custom' ? 2 : 3);
  }
});

it.each([false, true])('S3b-3: StrictMode clears export busy after rejection=%s', async (reject) => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:strict');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const full = vi.fn(() => reject ? Promise.reject(new Error('export failed')) : Promise.resolve(fakeResult()));
  await act(async () => root.render(<StrictMode><PrefsProvider>
    <FlightCharts flightName="Big Dog 4in · C6 (Estes)" result={fakeResult()} onFullSeries={full} designName="Strict bird" />
  </PrefsProvider></StrictMode>));
  const csv = labelled('Flight data (.csv)')!;
  const region = host.querySelector('.flight-export-alert');
  expect(region?.getAttribute('role')).toBe('alert');
  expect(region!.textContent).toBe('');
  await act(async () => { csv.click(); });
  expect(full).toHaveBeenCalledOnce();
  expect(csv.disabled).toBe(false);
  if (reject) {
    // Live-region sweep (audit 2026-09-22): the failure lands in the region
    // that was there, empty, before the export.
    expect(region).not.toBeNull();
    expect(host.querySelector('.flight-export-alert')).toBe(region);
    expect(host.textContent).toContain('export failed');
    expect(host.querySelector('.flight-export-alert[role="alert"] > .message-danger')?.textContent).toContain('export failed');
  } else expect(host.querySelector('.message-danger')).toBeNull();
});

it('S3b-2: retains plots for unrelated preferences, rebuilds for units', () => {
  const result = fakeResult();
  function Probe() {
    const { editPrefs } = usePrefs();
    return <>
      <button id="metric-pref" onClick={() => editPrefs(latest => ({ ...latest, stabilityUnit: latest.stabilityUnit === 'cal' ? 'pct' : 'cal' }))}>Metric</button>
      <button id="unit-pref" onClick={() => editPrefs(latest => ({ ...latest, units: { ...latest.units, altitude: latest.units.altitude === 'm' ? 'ft' : 'm' } }))}>Unit</button>
      <FlightCharts result={result} flightName="Preference test" />
    </>;
  }
  act(() => root.render(<PrefsProvider><Probe /></PrefsProvider>));
  const canvas = host.querySelector('canvas');
  expect(canvas).not.toBeNull();
  act(() => { host.querySelector<HTMLButtonElement>('#metric-pref')!.click(); });
  expect(host.querySelector('canvas')).toBe(canvas);
  act(() => { host.querySelector<HTMLButtonElement>('#metric-pref')!.click(); });
  expect(host.querySelector('canvas')).toBe(canvas);
  act(() => { host.querySelector<HTMLButtonElement>('#unit-pref')!.click(); });
  expect(host.querySelector('canvas')).not.toBe(canvas);
});

it('the plot-series alert is sr-only while empty, and the same region shows the error', async () => {
  // In the Custom row's flex gap, so the empty region must be out of the flow.
  await act(async () => { mount(() => Promise.reject(new Error('Re-fly refused (test).'))); });
  const chooser = [...host.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'custom'))!;
  await act(async () => { chooser.value = 'custom'; chooser.dispatchEvent(new Event('change', { bubbles: true })); });
  const region = host.querySelector('.plot-series-alert')!;
  expect(region.getAttribute('role')).toBe('alert');
  expect(region.classList.contains('sr-only')).toBe(true);
  expect(region.textContent).toBe('');
  await act(async () => { labelled('Load all plot series')!.click(); });
  expect(host.querySelector('.plot-series-alert')).toBe(region);
  expect(region.classList.contains('sr-only')).toBe(false);
  expect(region.textContent).toBe('Plot series could not be loaded: Re-fly refused (test).');
});

it.each([
  ['Flight data (.csv)', 'The browser started the CSV download.'],
  ['Flight data + charts (.xlsx)', 'The browser started the XLSX download.'],
])('announces progress and success for %s', async (label, complete) => {
  let resolve!: (result: FlightResult) => void;
  mount(() => new Promise(done => { resolve = done; }));
  const comparison = [...host.querySelectorAll('select')].find(el => [...el.options].some(o => o.value === 'custom'))!;
  act(() => { comparison.value = 'custom'; comparison.dispatchEvent(new Event('change', { bubbles: true })); });
  const regions = [...host.querySelectorAll('[role="status"]')];
  const button = labelled(label)!;
  act(() => { button.focus(); button.click(); });
  const status = regions.find(el => el.textContent?.startsWith('Re-flying'));
  expect(status?.isConnected).toBe(true);
  expect(document.activeElement).toBe(host.querySelector('h2'));
  await act(async () => resolve(fakeResult()));
  expect(status?.textContent).toBe(complete);
});

it.each(['Sustainer', 'Booster'])('announces added Custom axis choices for the %s and reports when a second re-flight adds none', async branch => {
  let resolve!: (result: FlightResult) => void;
  const original = fakeResult();
  if (branch === 'Booster') original.branches = [
    { ...original, name: 'Sustainer' }, { ...fakeResult(), name: 'Booster' },
  ];
  mount(() => new Promise(done => { resolve = done; }), null, original);
  const comparison = [...host.querySelectorAll('select')].find(el => [...el.options].some(o => o.value === 'custom'))!;
  act(() => {
    if (branch === 'Booster') {
      const select = [...host.querySelectorAll('select')].find(el => el.labels?.[0]?.textContent?.startsWith('Flight branch'))!;
      select.value = '1'; select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    comparison.value = 'custom'; comparison.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const axes = ['X', 'Y'].map(axis => host.querySelector<HTMLSelectElement>(`select[aria-label="Custom ${axis} axis"]`)!);
  const hasMach = (axis: HTMLSelectElement) => [...axis.options].some(option => option.value === 'mach');
  expect(axes.map(hasMach)).toEqual([false, false]);
  const button = labelled('Load all plot series')!;
  act(() => { button.focus(); button.click(); });
  const status = [...host.querySelectorAll('[role="status"]')].find(el => el.textContent === 'Re-flying…')!;
  expect(document.activeElement).toBe(host.querySelector('h2'));
  const full = { ...original, series: { ...original.series },
    branches: original.branches?.map(recording => ({ ...recording, series: { ...recording.series } })) };
  const series = branch === 'Booster' ? full.branches![1]!.series : full.series;
  series.mach = [0, 0.1, 0.12];
  await act(async () => resolve(full));
  expect(axes.map(hasMach)).toEqual([true, true]);
  expect(status.textContent).toBe('More series are available in Custom X axis and Custom Y axis.');
  act(() => button.click());
  await act(async () => resolve(full));
  expect(status.textContent).toBe('No additional series are available for this branch.');
});

it.each([
  [{ kind: 'saved', name: 'flight.csv' }, 'CSV file saved.'],
  [{ kind: 'cancelled' }, ''],
  [{ kind: 'downloaded', name: 'flight.csv', fellBack: 'Check Downloads.' }, ''],
] as const)('announces the actual Flight data save outcome: %j', async (outcome, text) => {
  vi.spyOn(saving, 'downloadBlobWithOutcome').mockResolvedValue(outcome);
  let resolve!: (result: FlightResult) => void;
  mount(() => new Promise(done => { resolve = done; }));
  const regions = [...host.querySelectorAll('[role="status"]')];
  act(() => { labelled('Flight data (.csv)')!.click(); });
  const status = regions.find(el => el.textContent === 'Re-flying…');
  expect(status).toBeDefined();
  await act(async () => resolve(fakeResult()));
  expect(status?.textContent).toBe(text);
});
