// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { DragSweep, OrkRocket } from '@online-openrocket/engine';
import { PrefsProvider, usePrefs } from '../prefs/PrefsContext.js';
import { INITIAL_UNITS, IMPERIAL_UNITS, LOCALE_DECIMAL_COMMA } from '../prefs/units.js';
import { DRAG_SWEEP_IDLE_MS, DragPanel } from './DragPanel.js';
import * as saveFile from '../services/saveFile.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// happy-dom has no canvas, and uPlot draws into one on a rAF tick — an
// unhandled "Cannot read properties of null (reading 'clearRect')" that fails
// the file long after the assertions passed. A no-op 2D context is enough:
// these tests are about the OPTIONS the panel computes, never about pixels.
const ctx2d = new Proxy({}, {
  get: (_t, prop) => (prop === 'measureText' ? () => ({ width: 0 }) : () => undefined),
});
HTMLCanvasElement.prototype.getContext = (() => ctx2d) as unknown as HTMLCanvasElement['getContext'];
class NoPath { moveTo() {} lineTo() {} closePath() {} rect() {} arc() {} addPath() {} }
(globalThis as unknown as { Path2D: unknown }).Path2D ??= NoPath;
const realError = console.error.bind(console);

/**
 * The panel's CONDITIONS control (sweep altitude / imported Mach-Alt table).
 * The regression that matters most here is the negative one: with the control
 * left alone the kernel must be called exactly as it was before the control
 * existed — no `machAlt` key at all. Sea level in the kernel is
 * FlightConditions' own default (101325 Pa at 293.15 K); ISA sea level is
 * 288.15 K, and passing `[[0, 0]]` instead of nothing moves CD by up to
 * 0.0017 on the ARCAS fixture. "Nothing" is therefore not a formality.
 */

const machs = [0.5, 1, 1.5, 2, 2.5, 3];
const flat = (v: number) => machs.map(() => v);

function stubSweep(): DragSweep {
  return {
    machs,
    hasNozzle: false,
    cp: flat(0.5),
    cna: flat(12),
    powerOff: { total: flat(0.4), friction: flat(0.1), pressure: flat(0.2), base: flat(0.1) },
    powerOn: { total: flat(0.35), friction: flat(0.1), pressure: flat(0.2), base: flat(0.05) },
    components: [{ name: 'Nose cone', cd: flat(0.1) }],
  } as DragSweep;
}

/** Records every options object the panel hands the kernel. */
function stubRocket(calls: unknown[]): OrkRocket {
  return {
    dragSweep: (opts: unknown) => { calls.push(opts); return stubSweep(); },
    staticInfo: () => ({ length: 1.2 }),
  } as unknown as OrkRocket;
}

const decimalLocale = vi.hoisted(() => ({ override: undefined as boolean | undefined }));
vi.mock('../prefs/units.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../prefs/units.js')>();
  return {
    ...real,
    readDecimal: (value: string, decimalComma = decimalLocale.override) => real.readDecimal(value, decimalComma),
  };
});

describe('DragPanel — sweep conditions', () => {
  let host: HTMLDivElement;
  let root: Root;
  let calls: unknown[];

  beforeEach(() => {
    localStorage.clear();
    calls = [];
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    // uPlot finishes drawing on a microtask AFTER mount and calls back into
    // React state (the chart's zoom reporter), which React reports as "not
    // wrapped in act(...)" — a dozen stack dumps per run in a suite that never
    // asserts on pixels. ONLY that message is swallowed.
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      if (typeof args[0] === 'string' && args[0].includes('not wrapped in act')) return;
      realError(...args);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    localStorage.clear();
    decimalLocale.override = undefined;
    vi.restoreAllMocks();
  });

  const mount = (fileMachAlt?: [number, number][], designName = 'Test rocket') => act(() => root.render(
    <PrefsProvider>
      <DragPanel rocket={stubRocket(calls)} designName={designName} fileMachAlt={fileMachAlt} />
    </PrefsProvider>,
  ));
  const openPanel = () => act(() => {
    (host.querySelector('button[aria-expanded]') as HTMLButtonElement).click();
  });
  it('r3 reports a drag-table download failure locally and permits retry', async () => {
    mount(); openPanel();
    const download = vi.spyOn(saveFile, 'downloadBlob').mockImplementationOnce(() => { throw new Error('blocked download'); }).mockImplementation(async () => {});
    const button = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('⬇ Drag table (.csv)'))!;
    await act(async () => button.click());
    expect(host.textContent).toContain('Drag-table export failed: blocked download');
    await act(async () => button.click());
    expect(host.textContent).not.toContain('Drag-table export failed');
    expect(download).toHaveBeenCalledTimes(2);
  });
  it('S3b-g8 ignores failed drag exports from a previous design', async () => {
    mount(); openPanel();
    let rejectDownload!: (e: Error) => void;
    vi.spyOn(saveFile, 'downloadBlob').mockImplementationOnce(() => new Promise<void>((_, reject) => { rejectDownload = reject; }));
    act(() => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Drag table (.csv)'))!.click());
    mount(undefined, 'Another design');
    await act(async () => rejectDownload(new Error('old design download failed')));
    expect(host.textContent).not.toContain('old design download failed');
  });
  it('S3b-g7 clears a failed export on collapse and ignores late failures across reopen', async () => {
    mount(); openPanel();
    let rejectDownload!: (error: Error) => void;
    vi.spyOn(saveFile, 'downloadBlob')
      .mockRejectedValueOnce(new Error('previous export failed'))
      .mockImplementationOnce(() => new Promise<void>((_, reject) => { rejectDownload = reject; }));
    const csv = () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Drag table (.csv)'))!;
    await act(async () => csv().click());
    expect(host.textContent).toContain('previous export failed');
    openPanel(); openPanel();
    expect(host.textContent).not.toContain('previous export failed');
    act(() => csv().click());
    openPanel(); openPanel();
    await act(async () => rejectDownload(new Error('late export failed')));
    expect(host.textContent).not.toContain('late export failed');
  });
  const condSelect = () => host.querySelector('select[aria-label="Sweep conditions"]') as HTMLSelectElement;
  const altInput = () => host.querySelector('input[aria-label^="Sweep altitude"]') as HTMLInputElement | null;
  const setSelect = (el: HTMLSelectElement, value: string) => act(() => {
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  /** React tracks the last value it wrote; go through the native setter or the
   *  synthetic onChange never fires (same helper as PreferencesDialog.test). */
  const type = (el: HTMLInputElement, value: string) => act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const caption = () => Array.from(host.querySelectorAll('p'))
    .map((p) => p.textContent ?? '').find((t) => t.startsWith('Conditions:')) ?? '';

  it('r5 keeps a typed sweep altitude displayable after changing units', () => {
    mount(); openPanel(); setSelect(condSelect(), 'altitude');
    type(altInput()!, '1e308');
    const stored = JSON.parse(localStorage.getItem('online-openrocket.prefs.v1')!);
    expect(Number.isFinite((stored.dragAnalysis?.altM ?? 0) / 0.3048)).toBe(true);
  });

  it('r5 bounds a persisted sweep altitude before displaying feet', () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { altitude: 'ft' },
      dragAnalysis: { conditions: 'altitude', altM: 1e308 } }));
    mount(); openPanel();
    expect(altInput()!.value).not.toMatch(/—|Infinity|NaN/);
    expect(Number.isFinite(Number(altInput()!.value))).toBe(true);
  });

  // The default preferences leave KBF on, and an effective KBF uses the
  // corrected (geopotential) ISA, so the ceiling here is 86 km; the plain
  // Classic 84.5 km ceiling is covered by the S3b-2 and 84600 m cases.
  it.each([
    [INITIAL_UNITS, '1013.25 mbar (29.921 inHg)', '20 °C (68 °F)', '86000 m (282152 ft)'],
    [{ ...IMPERIAL_UNITS, pressure: 'inHg' }, '29.921 inHg (1013.25 mbar)', '68 °F (20 °C)', '282152 ft (86000 m)'],
  ] as const)('R12 pairs atmosphere conditions in the selected units (%j)', async (units, pressure, temperature, ceiling) => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units }));
    mount([[0, 0], [2, 100000]]); openPanel();
    expect(caption()).toContain(pressure);
    expect(caption()).toContain(temperature);
    setSelect(condSelect(), 'file');
    expect(caption()).toContain(`above ${ceiling} are held at that layer`);
    const { csv } = await exportCsv();
    expect(csv).toContain('above 86 km are held at that layer');
  });

  it.each(['navigation', 'reload', 'blocked storage'])('N015: retains analysis inputs after %s and recomputes for the current rocket', (leaving) => {
    if (leaving === 'blocked storage') {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    }
    mount();
    openPanel();
    setSelect(host.querySelector('select')!, '2');
    setSelect(condSelect(), 'altitude');
    type(altInput()!, '1200');
    const button = (label: string) => Array.from(host.querySelectorAll('button')).find((b) => b.textContent === label)!;
    act(() => button('By type').click());
    act(() => button('mm from nose').click());

    if (leaving === 'reload') {
      act(() => root.unmount());
      root = createRoot(host);
    } else {
      // Results unmounts its panels but leaves the app's preference provider alive.
      act(() => root.render(<PrefsProvider><div>Design</div></PrefsProvider>));
    }
    calls = [];
    mount(); // a new rocket handle: no previous computed results can be reused
    expect(calls).toEqual([]); // the panel still starts collapsed
    openPanel();
    expect((host.querySelector('select') as HTMLSelectElement).value).toBe('2');
    expect(condSelect().value).toBe('altitude');
    expect(altInput()!.value).toBe('1200');
    expect(button('By type').getAttribute('aria-pressed')).toBe('true');
    expect(button('mm from nose').getAttribute('aria-pressed')).toBe('true');
    expect(calls).toEqual([{ machMax: 2, machAlt: [[0, 1200], [100, 1200]] }]);
    if (leaving !== 'blocked storage') {
      // Only input settings, with SI altitude; no results or component ids.
      expect(JSON.parse(localStorage.getItem('online-openrocket.prefs.v1')!).dragAnalysis)
        .toEqual({ machMax: 2, conditions: 'altitude', altM: 1200, mode: 'type', cpView: 'unit' });
    }
  });

  it('N015: restores file conditions only while a table is available and clamps restored Mach for Barrowman', () => {
    const table: [number, number][] = [[0, 100], [5, 2000]];
    act(() => root.render(<PrefsProvider><DragPanel rocket={stubRocket(calls)} supersonicModel fileMachAlt={table} /></PrefsProvider>));
    openPanel();
    setSelect(host.querySelector('select')!, '25');
    setSelect(condSelect(), 'file');
    act(() => root.render(<PrefsProvider><div>Design</div></PrefsProvider>));
    calls = [];
    mount(table);
    openPanel();
    expect(condSelect().value).toBe('file');
    expect(calls).toEqual([{ machMax: 5, machAlt: table }]);

    act(() => root.unmount());
    root = createRoot(host);
    calls = [];
    mount(); // reload does not retain the imported table
    openPanel();
    expect(condSelect().value).toBe('sealevel');
    expect(calls).toEqual([{ machMax: 5 }]);
  });

  it.each(['altitude', 'file'])('S3b-2: discloses the Classic ISA ceiling in the %s caption and CSV', async (mode) => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ rogersKbf: false }));
    mount([[0, 0], [2, 100000]]);
    openPanel();
    setSelect(condSelect(), mode);
    if (mode === 'altitude') type(altInput()!, '100000');
    expect(caption()).toContain('above 84500 m (277231 ft) are held at that layer');
    const { csv } = await exportCsv();
    expect(csv).toContain('above 84.5 km are held at that layer');
  });

  it.each(['kbf', 'supersonic', 'hybrid'] as const)('uses the corrected ISA ceiling for %s in the chart and CSV', async (model) => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ rogersKbf: model === 'kbf' }));
    act(() => root.render(<PrefsProvider><DragPanel rocket={stubRocket(calls)}
      supersonicModel={model === 'supersonic'} hybridModel={model === 'hybrid'} /></PrefsProvider>));
    openPanel();
    setSelect(condSelect(), 'altitude');
    type(altInput()!, '85000');
    expect(caption()).not.toContain('held at that layer');
    expect((await exportCsv()).csv).not.toContain('held at that layer');
    type(altInput()!, '87000');
    expect(caption()).toContain('above 86000 m (282152 ft) are held at that layer');
    expect((await exportCsv()).csv).toContain('above 86 km are held at that layer');
  });

  it.each(['altitude', 'file'])('discloses the Classic truncated-cache ceiling at 84600 m in %s mode', async mode => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ rogersKbf: false }));
    mount([[0, 0], [2, 84600]]);
    openPanel();
    setSelect(condSelect(), mode);
    if (mode === 'altitude') type(altInput()!, '84600');
    expect(caption()).toContain('above 84500 m (277231 ft) are held at that layer');
    expect((await exportCsv()).csv).toContain('above 84.5 km are held at that layer');
  });

  it('sweeps with no machAlt key at all until the user asks for one', () => {
    mount();
    openPanel();
    expect(calls.length).toBeGreaterThan(0);
    for (const opts of calls) {
      expect(Object.keys(opts as object)).toEqual(['machMax']);
    }
    expect(caption()).toContain('sea level (1013.25 mbar (29.921 inHg); 20 °C (68 °F)');
  });

  it('offers the file Mach-Alt table only when the design carries one', () => {
    mount();
    openPanel();
    expect(Array.from(condSelect().options).map((o) => o.value)).toEqual(['sealevel', 'altitude']);

    act(() => root.unmount());
    root = createRoot(host);
    calls = [];
    mount([[0, 0], [0.9, 7620], [5, 19202.4]]);
    openPanel();
    expect(Array.from(condSelect().options).map((o) => o.value))
      .toEqual(['sealevel', 'altitude', 'file']);
    // Offered, NOT applied: the default curve is unchanged by the import.
    expect(Object.keys(calls[calls.length - 1] as object)).toEqual(['machMax']);
    expect(caption()).toMatch(/Mach-Alt table/); // the nudge to switch
  });

  it('passes the file table through verbatim when chosen', () => {
    const table: [number, number][] = [[0, 0], [0.9, 7620], [5, 19202.4]];
    mount(table);
    openPanel();
    setSelect(condSelect(), 'file');
    const opts = calls[calls.length - 1] as { machMax: number; machAlt: [number, number][] };
    expect(opts.machAlt).toEqual(table);
    expect(caption()).toContain('file Mach-Alt table — 3 points from Mach 0 to 5 (0 m (0 ft)–19202.4 m (63000 ft) ISA)');
    expect(caption()).toMatch(/Reynolds number is matched/);
  });

  /** Click "Drag table (.csv)"; the saved filename and the file's text. */
  const exportCsv = async (): Promise<{ saved: string; csv: string }> => {
    const blobs: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b: Blob | MediaSource) => {
      blobs.push(b as Blob);
      return 'blob:conditions-test';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    // Match the label exactly — it also pins it. Every download button on the
    // Results tab now names its DATA, with the format as the parenthetical;
    // three different datasets used to be labelled "⬇ CSV".
    const csvBtn = Array.from(host.querySelectorAll('button'))
      .find((b) => (b.textContent ?? '').includes('Drag table (.csv)')) as HTMLButtonElement;
    expect(csvBtn).toBeTruthy();
    let saved = '';
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) {
      saved = this.download;
    };
    try {
      act(() => { csvBtn.click(); });
    } finally {
      HTMLAnchorElement.prototype.click = origClick;
    }
    expect(blobs.length).toBe(1);
    return { saved, csv: await blobs[0]!.text() };
  };

  it.each([
    { multiStage: true, hasNozzle: true },
    { multiStage: true, hasNozzle: false },
    { multiStage: false, hasNozzle: true },
  ])('Dec21:S3b-b1 qualifies power-on on screen for $multiStage/$hasNozzle', ({ multiStage, hasNozzle }) => {
    const rocket = stubRocket(calls);
    vi.spyOn(rocket, 'dragSweep').mockReturnValue({ ...stubSweep(), hasNozzle });
    act(() => root.render(<PrefsProvider><DragPanel rocket={rocket} open multiStage={multiStage} /></PrefsProvider>));
    const note = 'Power-on assumes every motor is burning.';
    expect(host.textContent?.split(note).length).toBe(multiStage && hasNozzle ? 2 : 1);
  });

  it.each([
    { curves: 'equal', factor: 1, hasNozzle: true, shown: true },
    { curves: 'different', factor: 0.9, hasNozzle: true, shown: false },
    { curves: 'without an exit', factor: 1, hasNozzle: false, shown: false },
  ])('Dec21:S13a-10-3 says why the two curves are the same, only when they are ($curves)', ({ factor, hasNozzle, shown }) => {
    const rocket = stubRocket(calls);
    const sweep = stubSweep();
    vi.spyOn(rocket, 'dragSweep').mockReturnValue({ ...sweep, hasNozzle,
      powerOn: { ...sweep.powerOn, total: sweep.powerOff.total.map(cd => cd * factor) } });
    act(() => root.render(<PrefsProvider><DragPanel rocket={rocket} open /></PrefsProvider>));
    expect(host.textContent?.includes('The two curves are the same here')).toBe(shown);
    expect(host.textContent).not.toContain('to see a distinct power-on curve');
  });

  it('Dec21:S3b-b2 adds the same assumption to the CSV without changing its table', async () => {
    const rocket = stubRocket(calls);
    vi.spyOn(rocket, 'dragSweep').mockReturnValue({ ...stubSweep(), hasNozzle: true });
    const render = (multiStage: boolean) => {
      act(() => root.render(<PrefsProvider><DragPanel rocket={rocket} open multiStage={multiStage} /></PrefsProvider>));
    };
    render(false);
    const single = (await exportCsv()).csv;
    render(true);
    const multi = (await exportCsv()).csv;
    const disclosure = '# Power-on assumes every motor is burning.\n';
    expect(multi).toContain(disclosure);
    expect(multi.replace(disclosure, '')).toBe(single);
  });

  it('S3b-b8 qualifies the power-on curve and CSV for a single-stage cluster', async () => {
    const rocket = stubRocket(calls);
    vi.spyOn(rocket, 'dragSweep').mockReturnValue({ ...stubSweep(), hasNozzle: true });
    act(() => root.render(<PrefsProvider><DragPanel rocket={rocket} open multipleMotors /></PrefsProvider>));
    expect(host.textContent).toContain('Power-on assumes every motor is burning.');
    expect((await exportCsv()).csv).toContain('# Power-on assumes every motor is burning.\n');
  });

  it('Dec21:S3b-b2 says nothing in the CSV of a multistage design without a nozzle exit', async () => {
    const rocket = stubRocket(calls);
    vi.spyOn(rocket, 'dragSweep').mockReturnValue({ ...stubSweep(), hasNozzle: false });
    act(() => root.render(<PrefsProvider><DragPanel rocket={rocket} open multiStage /></PrefsProvider>));
    expect((await exportCsv()).csv).not.toContain('Power-on assumes');
  });

  it('describes the same sampling conditions while retaining the established CSV format', async () => {
    mount([[0, 0], [0.9, 7620], [5, 19202.4]]);
    openPanel();
    setSelect(condSelect(), 'file');
    const { saved, csv } = await exportCsv();
    // The design name is stamped into the filename: the code comment above
    // exportCsv records a bare drag-analysis.csv being posted to a forum under
    // the wrong model's name.
    expect(saved).toMatch(/^Test_rocket-drag-table-\d{4}-\d\d-\d\d_\d{4}\.csv$/);
    const line = csv.split('\n').find((l) => l.startsWith('# conditions:'))!;
    // The CSV keeps its established units and ASCII typography; the screen
    // adds counterparts for the same physical sampling conditions.
    expect(caption()).toContain('file Mach-Alt table — 3 points from Mach 0 to 5 (0 m (0 ft)–19202.4 m (63000 ft) ISA)');
    expect(line).toBe('# conditions: file Mach-Alt table - 3 points from Mach 0 to 5 (0-19202 m ISA)');
    // Commas would read as extra cells in a naive parser — the header block is
    // deliberately comma-free even though the table below it is not.
    expect(line).not.toContain(',');
  });

  it('writes an ASCII header block that opens clean in Excel, and one line per field', async () => {
    // No BOM, by design (the leading # block is parsed by other tools), so
    // Excel reads the file as ANSI: the sea-level line's "20 °C — the kernel
    // default" opened as "20 Â°C â€” the kernel default" (audit 2026-09-22).
    mount(undefined, 'Big “Bertha”\nMk 2, rev B');
    openPanel();
    const { csv } = await exportCsv();
    expect(csv.charCodeAt(0)).not.toBe(0xFEFF);
    const lines = csv.split('\n');
    const header = lines.slice(0, lines.findIndex((l) => l.startsWith('mach,')) + 1);
    expect(header).toHaveLength(5);
    for (const l of header) expect(l).toMatch(/^[\x20-\x7e]*$/);
    expect(header[1]).toBe('# design: Big "Bertha" Mk 2; rev B');
    expect(header[3]).toBe('# conditions: sea level (101325 Pa; 20 degC - the kernel default)');
    // ...while the chart caption on screen keeps the real typography.
    expect(caption()).toContain('20 °C (68 °F) — the kernel default');
  });

  it('Dec21:BX-14 identifies a spaces-only design as Rocket in the drag CSV', async () => {
    mount(undefined, '   ');
    openPanel();
    const { csv, saved } = await exportCsv();
    expect(saved).toMatch(/^Rocket-drag-table-\d{4}-\d\d-\d\d_\d{4}\.csv$/);
    expect(csv.split('\n')[1]).toBe('# design: Rocket');
  });

  it('turns a typed altitude into a constant-altitude table, and blank back into sea level', () => {
    mount();
    openPanel();
    setSelect(condSelect(), 'altitude');
    // Empty box is still the default sweep — nothing typed, nothing changed.
    expect(Object.keys(calls[calls.length - 1] as object)).toEqual(['machMax']);

    const input = altInput()!;
    type(input, '3048'); // metres: the app's default distance unit
    const opts = calls[calls.length - 1] as { machAlt: [number, number][] };
    expect(opts.machAlt[0]![1]).toBeCloseTo(3048, 6);
    // Both rows share the altitude, so every Mach in the sweep sees it.
    expect(opts.machAlt[1]![1]).toBeCloseTo(3048, 6);
    expect(opts.machAlt[1]![0]).toBeGreaterThan(25); // above any selectable machMax
    expect(caption()).toMatch(/ISA at 3048 m/);

    type(input, '');
    expect(Object.keys(calls[calls.length - 1] as object)).toEqual(['machMax']);
  });

  /**
   * Audit 2026-09-22: the bare box read "10,000" as NaN and swept at SEA LEVEL
   * while still showing 10,000; only the caption under the chart said so. It
   * is a NumField now, so a draft it cannot read is marked at the input.
   */
  it('marks "10,000" invalid at the box instead of silently sweeping at sea level', () => {
    mount();
    openPanel();
    setSelect(condSelect(), 'altitude');
    const input = altInput()!;
    act(() => input.focus());
    type(input, '10,000');
    if (!LOCALE_DECIMAL_COMMA) {
      expect(input.getAttribute('aria-invalid')).toBe('true');
      // Nothing was committed, so the sweep is honestly still the default one,
      // and leaving the box shows the blank it is flying rather than 10,000.
      expect(Object.keys(calls[calls.length - 1] as object)).toEqual(['machMax']);
      act(() => input.blur());
      expect(input.value).toBe('');
    }
  });

  it('converts a typed altitude from the display unit', () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { altitude: 'ft', distance: 'km' } }));
    mount();
    openPanel();
    setSelect(condSelect(), 'altitude');
    type(altInput()!, '10000');
    const opts = calls[calls.length - 1] as { machAlt: [number, number][] };
    expect(opts.machAlt[0]![1]).toBeCloseTo(3048, 6);
  });

  /**
   * Audit 2026-09-22, Performance: the Max Mach range was clamped by an effect,
   * one render late. App rebuilds the rocket when the aero model changes, so
   * switching the supersonic model off at Mach 25 swept the new Barrowman
   * handle to Mach 25 first — the costliest sweep there is, on a model the
   * menu does not even offer it for — and then again to 5.
   */
  it('switching the supersonic model off at Mach 25 sweeps once, to Mach 5', () => {
    // A new handle per render, as App's buildResult hands one over per model.
    const render = (supersonicModel: boolean) => act(() => root.render(
      <PrefsProvider>
        <DragPanel rocket={stubRocket(calls)} supersonicModel={supersonicModel} />
      </PrefsProvider>,
    ));
    const machsSince = (n: number) => calls.slice(n).map((o) => (o as { machMax: number }).machMax);
    render(true);
    openPanel();
    const machSel = host.querySelector('select') as HTMLSelectElement; // Max Mach, the first control
    setSelect(machSel, '25');
    expect(machsSince(calls.length - 1)).toEqual([25]);
    let before = calls.length;
    render(false);
    expect(machsSince(before)).toEqual([5]);
    expect(machSel.value).toBe('5');
    // Dec21:S3b-b7: the supersonic range returns to the stored Mach 25. A model switch is
    // swept at once, without the design-edit idle delay, and only once: the
    // idle timer (DRAG_SWEEP_IDLE_MS) adds no second sweep.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      before = calls.length;
      render(true);
      expect(machsSince(before)).toEqual([25]);
      act(() => { vi.advanceTimersByTime(DRAG_SWEEP_IDLE_MS); });
      expect(machsSince(before)).toEqual([25]);
      expect(machSel.value).toBe('25');
    } finally {
      vi.useRealTimers();
    }
  });

  it('Dec21:S3b-b7 applies a cross-tab Mach choice locally without writing back from a collapsed panel', () => {
    mount();
    const key = 'online-openrocket.prefs.v1';
    const incoming = JSON.stringify({ dragAnalysis: { machMax: 25, conditions: 'file' } });
    localStorage.setItem(key, incoming);
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key, storageArea: localStorage, newValue: incoming })); });
    expect(localStorage.getItem(key)).toBe(incoming);
    openPanel();
    const mach = host.querySelector('select')!;
    expect(mach.value).toBe('5');
    expect(condSelect().value).toBe('sealevel');
    expect(calls.at(-1)).toEqual({ machMax: 5 });
    expect(localStorage.getItem(key)).toBe(incoming);
    setSelect(mach, '3');
    expect(JSON.parse(localStorage.getItem(key)!).dragAnalysis.machMax).toBe(3);
    expect(JSON.parse(localStorage.getItem(key)!).dragAnalysis.conditions).toBe('file');
  });

  it('S3b-9 switches to the current model sweep immediately at the same Mach ceiling', () => {
    const render = (supersonicModel: boolean, log: unknown[]) => act(() => root.render(
      <PrefsProvider><DragPanel rocket={stubRocket(log)} supersonicModel={supersonicModel} /></PrefsProvider>,
    ));
    render(true, calls); openPanel();
    setSelect(host.querySelector('select')!, '3');
    const classic: unknown[] = [];
    render(false, classic);
    expect(classic).toEqual([{ machMax: 3 }]);
    expect(host.querySelector('[aria-busy="true"]')).toBeNull();
    expect(host.textContent).toContain('Barrowman: body CP frozen above Mach 1');
  });

  /**
   * CFG-3 review, finding 1: on Design every edit rebuilds the rocket, and
   * each keystroke paid a whole synchronous sweep (~160 ms to Mach 5, up to
   * 540 ms to Mach 25 on LEM-IV). A burst of edits now sweeps once, after the
   * rocket stops changing, and a remount with the same rocket (a return to
   * Design) sweeps nothing.
   */
  describe("edits to an open panel's rocket", () => {
    const renderWith = (rocket: OrkRocket, multiStage = false) => act(() => root.render(
      <PrefsProvider><DragPanel rocket={rocket} open multiStage={multiStage} onOpenChange={() => {}} /></PrefsProvider>,
    ));
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
    afterEach(() => { vi.useRealTimers(); });

    it('several quick edits sweep once, on the last rocket, after they stop', () => {
      const first = stubRocket(calls);
      renderWith(first);
      expect(calls).toHaveLength(1);
      const own: unknown[][] = [];
      let last = first;
      for (let i = 0; i < 5; i++) {
        const mine: unknown[] = [];
        own.push(mine);
        last = stubRocket(mine);
        renderWith(last);
        act(() => { vi.advanceTimersByTime(DRAG_SWEEP_IDLE_MS / 3); });
      }
      expect(calls).toHaveLength(1);
      expect(own.flat()).toEqual([]);
      act(() => { vi.advanceTimersByTime(DRAG_SWEEP_IDLE_MS); });
      // Only the last edit's rocket was swept, once, with the options it
      // always got: the numbers are the kernel's own.
      expect(own.slice(0, 4).flat()).toEqual([]);
      expect(own[4]).toEqual([calls[0]]);
      expect(calls).toHaveLength(1);
    });

    it('a CSV cannot be saved from the last design while an edit waits', () => {
      renderWith(stubRocket(calls));
      const csv = () => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('Drag table'))!;
      expect(csv().disabled).toBe(false);
      renderWith(stubRocket([]));
      expect(csv().disabled).toBe(true);
      act(() => { vi.advanceTimersByTime(DRAG_SWEEP_IDLE_MS); });
      expect(csv().disabled).toBe(false);
    });

    it('Dec21:S3b-b1 keeps the caption with the displayed power-on curve while stages change', () => {
      const nozzledRocket = () => {
        const rocket = stubRocket([]);
        vi.spyOn(rocket, 'dragSweep').mockReturnValue({ ...stubSweep(), hasNozzle: true });
        return rocket;
      };
      const caption = 'Power-on assumes every motor is burning.';
      renderWith(nozzledRocket(), true);
      expect(host.textContent).toContain(caption);
      renderWith(nozzledRocket(), false);
      expect.soft(host.textContent).toContain(caption);
      act(() => { vi.advanceTimersByTime(DRAG_SWEEP_IDLE_MS); });
      expect(host.textContent).not.toContain(caption);
      renderWith(nozzledRocket(), true);
      expect(host.textContent).not.toContain(caption);
      act(() => { vi.advanceTimersByTime(DRAG_SWEEP_IDLE_MS); });
      expect(host.textContent).toContain(caption);
    });

    it('a return to Design with the same rocket sweeps nothing', () => {
      const rocket = stubRocket(calls);
      renderWith(rocket);
      expect(calls).toHaveLength(1);
      act(() => root.render(<PrefsProvider><div>Motors</div></PrefsProvider>));
      renderWith(rocket);
      expect(calls).toHaveLength(1);
    });
  });

  it('puts the model limitation in the chart titles, under the footnotes’ own conditions (D7 §5, R27)', () => {
    const titles = () => [...host.querySelectorAll('.chart-panel-head h3')].map((h) => h.textContent ?? '');
    const render = (props: { supersonicModel?: boolean; hybridModel?: boolean; effectiveKbf?: boolean }) => act(() => root.render(
      <PrefsProvider><DragPanel rocket={stubRocket(calls)} {...props} /></PrefsProvider>));
    render({ supersonicModel: true });
    openPanel();
    expect(titles().filter((t) => /Barrowman|Hybrid/.test(t))).toEqual([]);
    render({ supersonicModel: false });
    expect(titles()[0]).toContain('Drag coefficient vs Mach — Barrowman estimate above Mach 1.5, approximate');
    expect(titles()[1]).toContain('Normal force slope (CNα) vs Mach — Barrowman: body normal-force slope is Mach-independent; fins vary with Mach');
    expect(titles()[2]).toContain('— Barrowman: body CP frozen above Mach 1');
    const fastHint = 'CP can be too far forward and show too little stability margin';
    const mach = () => host.querySelector<HTMLSelectElement>('select')!;
    for (const effectiveKbf of [false, true]) {
      render({ supersonicModel: false, effectiveKbf });
      setSelect(mach(), '2');
      expect(titles()[2]).not.toContain(fastHint);
      setSelect(mach(), '3');
      expect(titles()[2]).toContain(fastHint);
    }
    render({ supersonicModel: true });
    expect(titles()[2]).not.toContain(fastHint);
    render({ supersonicModel: true, hybridModel: true });
    expect(titles()[2]).not.toContain(fastHint);
    expect(titles()[0]).toContain('— Hybrid (experimental): flight accuracy not established');
    expect(titles()[1]).toContain('— Hybrid (experimental): flight accuracy not established');
    expect(titles()[2]).toContain('— Hybrid (experimental): flight accuracy not established');
  });

  /**
   * Audit 2026-09-22, Performance: every keystroke NumField could read was a
   * new atmosphere and a whole synchronous sweep in render — typing "10000" at
   * Mach 25 swept at 1, 10, 100, 1000 and 10000 ft, ~1.5 s of a frozen page
   * on LEM-IV. What is typed now waits for the box to let go.
   */
  describe('a typed altitude sweeps once, when the box lets go', () => {
    const typeFocused = (drafts: string[]) => {
      const input = altInput()!;
      act(() => input.focus());
      for (const d of drafts) type(input, d);
      return input;
    };
    const lastAlt = () => (calls[calls.length - 1] as { machAlt?: [number, number][] }).machAlt?.[0]?.[1];

    beforeEach(() => {
      localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { altitude: 'ft', distance: 'km' } }));
    });

    it('five keystrokes are no sweep; the blur is one, at the whole number', () => {
      mount();
      openPanel();
      setSelect(condSelect(), 'altitude');
      const before = calls.length;
      const input = typeFocused(['1', '10', '100', '1000', '10000']);
      expect(calls.length).toBe(before);
      // The chart has not moved, and neither has the caption that names its air.
      expect(caption()).toMatch(/sea level/);
      act(() => input.blur());
      expect(calls.length).toBe(before + 1);
      expect(lastAlt()).toBeCloseTo(3048, 6);
      expect(caption()).toMatch(/ISA at 10000 ft/);
    });

    it.each([
      { draft: '1x', start: '' }, { draft: '10,000', start: '' },
      { draft: '1x', start: '500' }, { draft: '10,000', start: '500' },
    ])('Dec21:S3b-5 discards the last valid prefix of $draft on Tab from "$start" ft', ({ draft, start }) => {
      decimalLocale.override = false;
      mount();
      openPanel();
      setSelect(condSelect(), 'altitude');
      if (start) {
        const initial = typeFocused([start]);
        act(() => initial.blur());
        expect(lastAlt()).toBeCloseTo(152.4, 6);
      }
      const before = calls.length;
      const input = altInput()!;
      act(() => input.focus());
      for (const [index, key] of [...draft].entries()) {
        act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
        type(input, draft.slice(0, index + 1));
        act(() => { input.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true })); });
      }
      expect(input.value).toBe(draft);
      expect(input.getAttribute('aria-invalid')).toBe('true');
      expect(calls.length).toBe(before);
      act(() => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
        // happy-dom does not implement Tab's default focus navigation.
        host.querySelector<HTMLButtonElement>('button[aria-expanded]')!.focus();
      });
      expect(document.activeElement).not.toBe(input);
      expect(input.value).toBe(start);
      expect(calls.length).toBe(before);
      expect(caption()).toContain(start ? 'ISA at 500 ft' : 'sea level');
    });

    it.each(['km', 'mi'])('refuses a conversion overflow in %s without sweeping on blur', (unit) => {
      localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { distance: unit } }));
      mount();
      openPanel();
      setSelect(condSelect(), 'altitude');
      type(altInput()!, '2');
      const previous = lastAlt();
      const before = calls.length;
      const input = typeFocused(['1e306']);
      expect(input.getAttribute('aria-invalid')).toBe('true');
      expect(input.className).toBe('num-invalid');
      expect(calls.length).toBe(before);
      act(() => input.blur());
      expect(calls.length).toBe(before);
      expect(lastAlt()).toBe(previous);
      expect(input.value).toBe('2');
      typeFocused(['3']);
      expect(input.hasAttribute('aria-invalid')).toBe(false);
      act(() => input.blur());
      expect(calls.length).toBe(before + 1);
      expect(lastAlt()).toBeGreaterThan(previous!);
      typeFocused(['']);
      act(() => input.blur());
      expect(lastAlt()).toBeUndefined();
    });

    it('Enter lets go of the box, and sweeps', () => {
      mount();
      openPanel();
      setSelect(condSelect(), 'altitude');
      const before = calls.length;
      const input = typeFocused(['5', '50', '500']);
      act(() => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      expect(calls.length).toBe(before + 1);
      expect(lastAlt()).toBeCloseTo(152.4, 6);
    });

    it('clearing a typed altitude back to blank sweeps sea level once, on blur', () => {
      mount();
      openPanel();
      setSelect(condSelect(), 'altitude');
      type(altInput()!, '10000'); // unfocused: a direct commit
      expect(lastAlt()).toBeCloseTo(3048, 6);
      const before = calls.length;
      const input = typeFocused(['1000', '100', '10', '1', '']);
      expect(calls.length).toBe(before);
      act(() => input.blur());
      expect(calls.length).toBe(before + 1);
      expect(Object.keys(calls[calls.length - 1] as object)).toEqual(['machMax']);
    });

    it('a spinner click never focuses the box, so it sweeps at once', () => {
      mount();
      openPanel();
      setSelect(condSelect(), 'altitude');
      const before = calls.length;
      const up = altInput()!.closest('.numfield')!.querySelector('button[aria-label="Increment"]') as HTMLButtonElement;
      act(() => up.click());
      expect(calls.length).toBe(before + 1);
      // One step of the box's own ladder from blank = 0 ft.
      expect(lastAlt()).toBeGreaterThan(0);
    });

    /**
     * Review of the fix: the box held every commit made while it had focus,
     * and NumField keeps focus through a spinner click (its mousedown is
     * prevented) and steps on ArrowUp/ArrowDown. So a box the user had
     * clicked into stepped to 600 ft while the chart and its caption stayed
     * at sea level until blur. A step is one deliberate altitude, not a
     * keystroke on the way to one: it sweeps at once, focused or not.
     */
    describe('a step is not typing', () => {
      /** The altitude the caption says the chart is at, in the box's unit. */
      const captionFt = () => Number(/ISA at ([\d.]+) ft/.exec(caption())?.[1]);
      const arrowUp = (input: HTMLInputElement) => act(() => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      });

      it('a spinner click or an arrow key on the FOCUSED box sweeps at once', () => {
        mount();
        openPanel();
        setSelect(condSelect(), 'altitude');
        const input = typeFocused([]);
        const up = input.closest('.numfield')!.querySelector('button[aria-label="Increment"]') as HTMLButtonElement;
        let before = calls.length;
        act(() => up.click());
        expect(document.activeElement).toBe(input);
        expect(calls.length).toBe(before + 1);
        const oneStep = lastAlt()!;
        expect(oneStep).toBeGreaterThan(0);
        // The box, the swept altitude and the caption agree while focus stays.
        expect(captionFt()).toBeCloseTo(Number(input.value), 6);
        before = calls.length;
        arrowUp(input);
        expect(calls.length).toBe(before + 1);
        expect(lastAlt()).toBeCloseTo(2 * oneStep, 6);
        expect(captionFt()).toBeCloseTo(Number(input.value), 6);
        // Nothing was held back for the blur to sweep a second time.
        before = calls.length;
        act(() => input.blur());
        expect(calls.length).toBe(before);
      });

      it('a step after typing sweeps once, from the typed number, and nothing is left for the blur', () => {
        mount();
        openPanel();
        setSelect(condSelect(), 'altitude');
        const before = calls.length;
        const input = typeFocused(['1', '10', '100', '1000']);
        expect(calls.length).toBe(before);
        arrowUp(input);
        // ONE sweep, at 1000 ft plus a step — not 1000 ft first.
        expect(calls.length).toBe(before + 1);
        expect(lastAlt()).toBeGreaterThan(304.8 + 1e-6);
        expect(Number(input.value)).toBeGreaterThan(1000);
        expect(captionFt()).toBeCloseTo(Number(input.value), 6);
        act(() => input.blur());
        expect(calls.length).toBe(before + 1);
      });

      it('typing after a step is held again until the box lets go', () => {
        mount();
        openPanel();
        setSelect(condSelect(), 'altitude');
        const input = typeFocused([]);
        arrowUp(input);
        const before = calls.length;
        type(input, '5000');
        expect(calls.length).toBe(before);
        act(() => input.blur());
        expect(calls.length).toBe(before + 1);
        expect(lastAlt()).toBeCloseTo(1524, 6);
      });
    });

    it('leaving the box without typing sweeps nothing', () => {
      mount();
      openPanel();
      setSelect(condSelect(), 'altitude');
      const before = calls.length;
      const input = typeFocused([]);
      act(() => input.blur());
      expect(calls.length).toBe(before);
    });
  });

  /**
   * Review of the audit fix: the bare input had its own `width: 76`, and the
   * NumField that replaced it sat in a 96 px wrapper that nothing made it
   * fill — outside a `.field` no rule sizes a NumField's input, so it drew at
   * the browser's default ~159 px with the spinner on its digits. There is no
   * layout in this suite, so this pins the two halves that decide it: the box
   * is inside the sizing wrapper, and the sheet sizes an input there.
   */
  it('the altitude box fills its wrapper instead of the default input width', () => {
    mount();
    openPanel();
    setSelect(condSelect(), 'altitude');
    const wrap = altInput()!.closest('.inline-numfield') as HTMLElement | null;
    expect(wrap).not.toBeNull();
    expect(wrap!.style.width).toBe('96px');
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../styles.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = /\.inline-numfield\s+\.numfield\s+input\s*\{([^}]*)\}/.exec(css);
    expect(rule, 'no .inline-numfield .numfield input rule').not.toBeNull();
    expect(rule![1]).toMatch(/(?:^|[;\s])width:\s*100%/);
    expect(rule![1]).toMatch(/(?:^|[;\s])box-sizing:\s*border-box/);
  });
});

/**
 * Audit 2026-09-22, row 463: the three drag charts' ↺ and ⤢ buttons shared one
 * name ("Reset chart view", "Expand chart") across all three, and the charts
 * were unnamed canvases that never said the Drag table (.csv) holds the same
 * numbers.
 */
describe('DragPanel — charts a screen reader can tell apart', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      if (typeof args[0] === 'string' && args[0].includes('not wrapped in act')) return;
      realError(...args);
    });
    act(() => root.render(
      <PrefsProvider>
        <DragPanel rocket={stubRocket([])} designName="Test rocket" />
      </PrefsProvider>,
    ));
    act(() => { (host.querySelector('button[aria-expanded]') as HTMLButtonElement).click(); });
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('names each chart button for its own chart', () => {
    const names = [...host.querySelectorAll('.chart-head-btns button')].map((b) => b.getAttribute('aria-label'));
    expect(names).toEqual([
      'Reset the drag coefficient chart view', 'Expand the drag coefficient chart',
      'Reset the normal force slope chart view', 'Expand the normal force slope chart',
      'Reset the center of pressure chart view', 'Expand the center of pressure chart',
      'Reset the drag breakdown chart view', 'Expand the drag breakdown chart',
    ]);
  });

  it('names each chart canvas with its curves and the CSV that holds them', () => {
    const named = [...host.querySelectorAll('canvas[role="img"]')].map((c) => c.getAttribute('aria-label') ?? '');
    expect(named).toHaveLength(4);
    expect(named[0]).toMatch(/^Drag coefficient vs Mach, Mach 0\.5 to Mach 3\. /);
    expect(named[0]).toContain('0.4 at Mach 0.5');
    expect(named[1]).toMatch(/^Normal force slope \(CNα\) vs Mach/);
    expect(named[1]).toContain('CNα (per radian)');
    expect(named[2]).toMatch(/^Center of pressure vs Mach/);
    expect(named[3]).toMatch(/^Drag breakdown \(power-off\) vs Mach/);
    expect(named[3]).toContain('Nose cone');
    for (const n of named) expect(n).toContain('The Drag table (.csv) download above holds the same numbers.');
  });
});

describe('DragPanel chart rebuilds', () => {
  function ChartPreferences() {
    const { editPrefs } = usePrefs();
    return <>
      <button onClick={() => editPrefs(latest => ({ ...latest, daylight: !latest.daylight }))}>Toggle test Daylight</button>
      <button onClick={() => editPrefs(latest => ({ ...latest, theme: latest.theme === 'dark' ? 'light' : 'dark' }))}>Toggle test theme</button>
    </>;
  }

  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      if (typeof args[0] === 'string' && args[0].includes('not wrapped in act')) return;
      realError(...args);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('preserves a chart zoom window across size, Daylight and theme changes and resets when the Mach extent changes', async () => {
    const dynamicRocket = {
      dragSweep: (opts?: { machMax?: number }) => {
        const s = stubSweep();
        const n = s.machs.filter((m) => m <= (opts?.machMax ?? 3)).length;
        return {
          ...s,
          hasNozzle: true,
          machs: s.machs.slice(0, n),
          cp: s.cp.slice(0, n),
          cna: s.cna.slice(0, n),
          powerOff: {
            total: s.powerOff.total.slice(0, n),
            friction: s.powerOff.friction.slice(0, n),
            pressure: s.powerOff.pressure.slice(0, n),
            base: s.powerOff.base.slice(0, n),
          },
          powerOn: {
            total: s.powerOn.total.slice(0, n),
            friction: s.powerOn.friction.slice(0, n),
            pressure: s.powerOn.pressure.slice(0, n),
            base: s.powerOn.base.slice(0, n),
          },
          components: s.components.map((c) => ({ ...c, cd: c.cd.slice(0, n) })),
        } as DragSweep;
      },
      staticInfo: () => ({ length: 1.2 }),
    } as unknown as OrkRocket;
    act(() => root.render(
      <PrefsProvider>
        <ChartPreferences />
        <DragPanel rocket={dynamicRocket} designName="Test rocket" />
      </PrefsProvider>,
    ));
    act(() => { (host.querySelector('button[aria-expanded]') as HTMLButtonElement).click(); });
    await act(async () => {});
    const resetBtn = () => host.querySelector('button[aria-label="Reset the drag coefficient chart view"]') as HTMLButtonElement;
    const expandBtn = () => host.querySelector('button[aria-label="Expand the drag coefficient chart"]') as HTMLButtonElement;
    expect(resetBtn().disabled).toBe(true);

    const over = host.querySelector('.u-over') as HTMLElement;
    await act(async () => {
      const ev = new WheelEvent('wheel', { deltaY: -100, cancelable: true });
      Object.defineProperty(ev, 'clientX', { value: 100 });
      over.dispatchEvent(ev);
    });
    expect(resetBtn().disabled).toBe(false);
    const powerOn = () => [...host.querySelectorAll<HTMLButtonElement>('.chart-series-controls button')]
      .find(button => button.textContent === 'CD power-on')!;
    act(() => powerOn().click());
    expect(powerOn().getAttribute('aria-pressed')).toBe('false');

    await act(async () => {
      expandBtn().click();
    });
    expect(resetBtn().disabled).toBe(false);
    expect(powerOn().getAttribute('aria-pressed')).toBe('false');

    await act(async () => {
      (host.querySelector('button[aria-label="Restore the drag coefficient chart size"]') as HTMLButtonElement).click();
    });
    expect(resetBtn().disabled).toBe(false);

    for (const label of ['Toggle test Daylight', 'Toggle test Daylight', 'Toggle test theme']) {
      await act(async () => {
        [...host.querySelectorAll('button')].find((b) => b.textContent === label)!.click();
      });
      expect(resetBtn().disabled).toBe(false);
    }

    const machSelect = host.querySelector('select') as HTMLSelectElement;
    await act(async () => {
      machSelect.value = '2';
      machSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(resetBtn().disabled).toBe(true);
  });

  it.each([
    [INITIAL_UNITS, '20 °C (68 °F)', '700 mm (27.559 in)', '500 g (1.1 lb)'],
    [IMPERIAL_UNITS, '68 °F (20 °C)', '27.559 in (700 mm)', '17.6 oz (500 g)'],
  ] as const)('R12 pairs roll-plane sampling quantities without recomputing for sweep-only changes (%j)', (units, temperature, cg, mass) => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units }));
    const staticInfoSpy = vi.fn(() => ({ length: 1.2, cg: 0.7, mass: 0.5, refDiameter: 0.05 }));
    const aeroDiagnosticsSpy = vi.fn(() => ({
      cp: [0.85, 0, 0, 10] as [number, number, number, number],
      worstCP: [0.85, 0, 0, 10] as [number, number, number, number],
      cpByTheta: Array.from({ length: 360 }, () => [0.85, 0, 0, 10] as [number, number, number, number]),
    }));
    const customRocket = {
      dragSweep: () => stubSweep(),
      staticInfo: staticInfoSpy,
      aeroDiagnostics: aeroDiagnosticsSpy,
    } as unknown as OrkRocket;

    act(() => root.render(
      <PrefsProvider>
        <DragPanel rocket={customRocket} designName="Test rocket" />
      </PrefsProvider>,
    ));
    act(() => { (host.querySelector('button[aria-expanded]') as HTMLButtonElement).click(); });
    const rollToggle = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Show CP vs roll-plane angle'))!;
    act(() => { rollToggle.click(); });

    expect(host.textContent).toContain(`Air: sea level at ${temperature}`);
    expect(host.textContent).toContain(`Launch CG: ${cg} from nose`);
    expect(host.textContent).toContain(`launch mass: ${mass}`);

    expect(staticInfoSpy).toHaveBeenCalledTimes(1);
    expect(aeroDiagnosticsSpy).toHaveBeenCalledTimes(1);

    const maxMach = host.querySelector('select') as HTMLSelectElement;
    act(() => {
      maxMach.value = '2';
      maxMach.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(aeroDiagnosticsSpy).toHaveBeenLastCalledWith(0.3, expect.any(Number));

    expect(staticInfoSpy).toHaveBeenCalledTimes(1);
    expect(aeroDiagnosticsSpy).toHaveBeenCalledTimes(1);
  });
});
