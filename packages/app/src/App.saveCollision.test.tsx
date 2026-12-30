// @vitest-environment happy-dom
import { flushTestAutosave } from './appTestAutosave.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { App } from './App.js';
import { PrefsProvider } from './prefs/PrefsContext.js';
import * as files from './services/saveFile.js';
import * as recentDesigns from './services/recentDesigns.js';
import * as schematicExport from './services/schematicExport.js';
import * as orkFile from './services/orkFile.js';
import * as simulateDesign from './services/simulateDesign.js';

vi.mock('./services/recentDesigns.js', () => ({
  rememberRecentDesign: vi.fn(async (): Promise<string | null> => null),
  listRecentDesigns: vi.fn(async (): Promise<recentDesigns.RecentDesign[]> => []),
  recentDesignFile: vi.fn(), clearRecentDesigns: vi.fn(async () => {}),
}));

/**
 * A FILE THE APP WRITES OVER THE ONE THE DESIGN WAS SAVED TO (audit, v0.194
 * closure check). Every writer reaches the REAL saveFile here: the Save-As
 * picker is stubbed with fake handles whose `isSameEntry` compares a path, as
 * saveFile.test.ts does, so a second pick of "Rocket.ork" is the same file to
 * saveFile and App alike. One case holds raster encoding before it reaches
 * the real save path. App.save.test.tsx mocks saveFile module-wide and cannot see this.
 * Each case saves the design, overwrites that file from another writer and
 * reads the header and ✕ New's guard the way a user meets them.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// happy-dom has no canvas, and a Launch lands on the Results tab's charts.
const ctx2d = new Proxy({}, {
  get: (_t, prop) => (prop === 'measureText' ? () => ({ width: 0 }) : () => undefined),
});
HTMLCanvasElement.prototype.getContext = (() => ctx2d) as unknown as HTMLCanvasElement['getContext'];
HTMLCanvasElement.prototype.toBlob = function toBlob(cb: BlobCallback) { cb(new Blob(['png'], { type: 'image/png' })); };
class NoPath { moveTo() {} lineTo() {} closePath() {} rect() {} arc() {} addPath() {} }
(globalThis as unknown as { Path2D: unknown }).Path2D ??= NoPath;

const here = dirname(fileURLToPath(import.meta.url));
const SESSION_KEY = 'online-openrocket.session.v1';
const RUNS_KEY = 'online-openrocket.sim-runs.v1';
const fixture = (name: string) => readFileSync(join(here, 'services', '__fixtures__', name), 'utf8');

type PickerWin = Window & { showSaveFilePicker?: unknown };

/** Paths in this test's own folder, so no two cases share a picked file. */
let folder = 0;
/** The path the next Save-As dialog returns ('cancel' presses Cancel), and what each path was last written with. */
let nextPick: string = 'Rocket.ork';
let written: Map<string, BlobPart>;
/** close() of the next write to one of these paths waits for its release. */
let holds: Map<string, Promise<void>>;

function pickNext(name: string): void {
  nextPick = name === 'cancel' ? 'cancel' : `${folder}/${name}`;
  written.delete(nextPick);
}
function hold(name: string): () => void {
  let release!: () => void;
  holds.set(`${folder}/${name}`, new Promise(r => { release = r; }));
  return release;
}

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

const starterStored = () => {
  const raw = localStorage.getItem(SESSION_KEY);
  return raw ? Object.keys((JSON.parse(raw) as { mountMotors?: object }).mountMotors ?? {}).length > 0 : false;
};

function button(host: ParentNode, text: string): HTMLButtonElement {
  const b = [...host.querySelectorAll('button')].find((x) => x.textContent?.includes(text));
  if (!b) throw new Error(`no button "${text}"`);
  return b;
}

const status = (host: HTMLElement) => host.querySelector('[aria-label="Design save status"]')?.textContent;
const shownName = (host: HTMLElement) => host.querySelector('.vitals-item-name .vitals-value')?.textContent;

async function openTab(host: HTMLElement, name: 'Design' | 'Fly' | 'Motors & Configuration' | 'Results'): Promise<void> {
  const b = [...host.querySelectorAll<HTMLButtonElement>('.workspace-tabs button')]
    .find((x) => x.textContent?.trim() === name);
  if (!b) throw new Error(`no tab "${name}"`);
  await act(async () => { b.click(); });
}

/**
 * ✕ New asks "Start a new design?" only over work no file on disk has; the
 * question is cancelled. With nothing to lose ✕ New goes straight through.
 */
async function guarded(host: HTMLElement): Promise<boolean> {
  await openTab(host, 'Design');
  await act(async () => { button(host, '✕ New').click(); });
  if (!(host.textContent ?? '').includes('Start a new design?')) return false;
  const modal = [...document.querySelectorAll('.modal-actions')]
    .find((m) => m.textContent?.includes('Discard & start new'))!;
  await act(async () => { button(modal, 'Cancel').click(); });
  return true;
}

/** An entry of the header's Save As / Export menu, pressed, through any loss dialog. */
async function saveAs(host: HTMLElement, entry: string): Promise<void> {
  await act(async () => { button(host, 'Save As / Export').click(); });
  await act(async () => { button(host.querySelector('.file-menu')!, entry).click(); });
  const anyway = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.includes(' anyway'));
  if (anyway) await act(async () => { anyway.click(); });
}

/** Save .ork to `name` through the picker; the design then reads as saved. */
async function saveOrkTo(host: HTMLElement, name: string): Promise<void> {
  pickNext(name);
  const before = written.size;
  await saveAs(host, 'Save .ork');
  await waitFor(() => written.has(`${folder}/${name}`) && written.size >= before, `Save .ork to ${name}`);
  await waitFor(() => status(host) === 'No unsaved changes', 'the saved status');
}

async function pick(host: HTMLElement, file: File): Promise<void> {
  const picker = [...host.querySelectorAll('input')]
    .find((i) => i.getAttribute('aria-label')?.startsWith('Open a design file'))!;
  Object.defineProperty(picker, 'files', { configurable: true, value: [file] });
  await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
}

/** Launch, and wait for the flight to land on the Results tab. */
async function fly(host: HTMLElement): Promise<void> {
  await act(async () => { button(host, 'Launch').click(); });
  await waitFor(() => (JSON.parse(localStorage.getItem(RUNS_KEY) ?? '[]') as unknown[]).length === 1, 'the flight', 30000);
  await settle(50);
}

/** Wait until `path` has been written and the write's completion has reached React. */
async function writtenTo(name: string): Promise<BlobPart> {
  await waitFor(() => written.has(`${folder}/${name}`), `a write to ${name}`);
  await settle(20);
  return written.get(`${folder}/${name}`)!;
}

beforeEach(() => {
  folder++;
  written = new Map();
  holds = new Map();
  localStorage.clear();
  localStorage.setItem('online-openrocket.workspace.v1', 'design');
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true }));
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline (test)'); }));
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
  (window as PickerWin).showSaveFilePicker = vi.fn(async () => {
    const path = nextPick;
    if (path === 'cancel') throw new DOMException('The user aborted a request.', 'AbortError');
    return {
      name: path.slice(path.lastIndexOf('/') + 1), path,
      isSameEntry: async (other: { path?: string }) => other.path === path,
      createWritable: async () => {
        let data: BlobPart | undefined;
        // A hold applies to the next write to its path only.
        const gate = holds.get(path);
        holds.delete(path);
        return {
          write: async (d: BlobPart) => { data = d; },
          close: async () => { await gate; written.set(path, data!); },
        };
      },
    };
  });
});

afterEach(async () => {
  await unmountAll();
  flushTestAutosave();
  delete (window as PickerWin).showSaveFilePicker;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const blobText = async (data: BlobPart) => data instanceof Blob ? data.text() : String(data);

/** Opened from the Preferences dialog; its Export CSV is a plain downloadBlob, and needs no flight. */
async function exportMyMaterials(host: HTMLElement, name: string): Promise<void> {
  await act(async () => { button(host, 'Preferences').click(); });
  await act(async () => { button(document.body, 'My materials…').click(); });
  pickNext(name);
  await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label="Export CSV of My materials"]')!.click(); });
}

/** A design App pauses autosave over: more expanded instances than the app keeps (App.instances.test.tsx). */
function excessiveTree(): RocketTree {
  let body: ComponentNode = { type: 'bodytube', id: 'deep' };
  for (let i = 0; i < 4; i++) body = { type: 'bodytube', children: [
    { type: 'podset', instanceCount: 32, children: [body] },
  ] };
  return { name: 'Oversized design', components: [{ type: 'stage', children: [body] }] };
}

async function pausedAutosave(): Promise<HTMLElement> {
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree: excessiveTree(), savedAt: Date.now() }));
  const host = await mountApp();
  await settle(650);
  await waitFor(() => (host.textContent ?? '').includes('Download the autosaved design'), 'the paused-autosave bar');
  return host;
}

const RKT = 'rocksimTestRocket1.rkt';

describe('a write the app did not make as the design save, over the saved design file, dirties it', () => {
  it.each([false, true])('H1 late native close restores its own snapshot mark (edited=%s)', async edited => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const release = hold('Draft.ork');
    pickNext('Draft.ork');
    await saveAs(host, 'Save .ork');
    if (edited) await act(async () => {
      const input = host.querySelector<HTMLInputElement>('#rocket-name')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Newer design');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await saveOrkTo(host, 'Backup.ork');
    pickNext('Draft.ork');
    await saveAs(host, 'Save .rkt');
    await writtenTo('Draft.ork');
    await act(async () => release());
    await settle(50);
    expect(status(host)).toBe(edited ? 'Unsaved changes' : 'No unsaved changes');
  }, 30000);
  it('Export flight-data bundle (ZIP) over the saved .ork', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await fly(host);
    await saveOrkTo(host, 'Rocket.ork');
    await openTab(host, 'Results');
    await act(async () => { button(host, 'Export flight-data bundle').click(); });
    await waitFor(() => !button(document.body, 'Download ZIP').disabled, 'bundle replay');
    pickNext('Rocket.ork');
    await act(async () => { button(document.body, 'Download ZIP').click(); });
    const data = await writtenTo('Rocket.ork');
    expect((data as Blob).type).toBe('application/zip');
    await waitFor(() => status(host) === 'Unsaved changes', 'Unsaved changes');
    // New still protects the overwritten design, after the bundle closes.
    const bundle = host.querySelector('[aria-label="Export flight-data bundle"]')!;
    const focused = document.activeElement;
    await openTab(host, 'Design');
    await act(async () => { button(host, '✕ New').click(); });
    expect(host.querySelectorAll('[role="dialog"][aria-modal="true"]')).toHaveLength(1);
    expect(host.querySelector('[aria-label="Start a new design"]')).toBeNull();
    expect(document.activeElement).toBe(focused);
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(bundle.isConnected).toBe(false);
    await waitFor(() => !!host.querySelector('[aria-label="Start a new design"]'), 'deferred New guard');
    const question = host.querySelector('[aria-label="Start a new design"]')!;
    expect(question.contains(document.activeElement)).toBe(true);
    await act(async () => { button(question, 'Cancel').click(); });
    expect(status(host)).toBe('Unsaved changes');
  }, 30000);

  it('Save image (PNG) over the saved .ork', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await fly(host);
    await saveOrkTo(host, 'Rocket.ork');
    await openTab(host, 'Results');
    pickNext('Rocket.ork');
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label^="Save image:"]')!.click(); });
    const data = await writtenTo('Rocket.ork');
    expect((data as Blob).type).toBe('image/png');
    await waitFor(() => status(host) === 'Unsaved changes', 'Unsaved changes');
    expect(await guarded(host)).toBe(true);
  }, 30000);

  it('a downloadBlob CSV (Flight data, through fileName.ts) over the saved .ork', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await fly(host);
    await saveOrkTo(host, 'Rocket.ork');
    await openTab(host, 'Results');
    pickNext('Rocket.ork');
    await act(async () => { button(host, '⬇ Flight data (.csv)').click(); });
    const data = await writtenTo('Rocket.ork');
    expect((data as Blob).type).toContain('text/csv');
    await waitFor(() => status(host) === 'Unsaved changes', 'Unsaved changes');
    expect(await guarded(host)).toBe(true);
  }, 30000);

  it('a downloadBlob CSV (My materials) over the saved .ork', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await saveOrkTo(host, 'Rocket.ork');
    await exportMyMaterials(host, 'Rocket.ork');
    const data = await writtenTo('Rocket.ork');
    expect((data as Blob).type).toContain('text/csv');
    await act(async () => { button(document.body, 'Close').click(); });
    await waitFor(() => status(host) === 'Unsaved changes', 'Unsaved changes');
    expect(await guarded(host)).toBe(true);
  }, 30000);

  it('Download session debug log (feedback panel) over the saved .ork', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await saveOrkTo(host, 'Rocket.ork');
    await act(async () => { button(host, 'Feedback').click(); });
    pickNext('Rocket.ork');
    await act(async () => { button(host, 'Download session debug log').click(); });
    expect(await blobText(await writtenTo('Rocket.ork'))).not.toContain('<openrocket');
    await waitFor(() => status(host) === 'Unsaved changes', 'Unsaved changes');
    expect(await guarded(host)).toBe(true);
  }, 30000);

  it('the fatal-error bar\'s debug-log save (main.tsx\'s saveFile call) over the saved .ork', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await saveOrkTo(host, 'Rocket.ork');
    pickNext('Rocket.ork');
    // main.tsx's own options, verbatim: it adds nothing for the save to be heard.
    await act(async () => {
      await files.saveFile('debug log', {
        suggestedName: 'mmrocket-sim-session-debug.txt', mime: 'text/plain;charset=utf-8',
        extensions: ['.txt'], description: 'Session debug log',
      });
    });
    expect(await blobText(await writtenTo('Rocket.ork'))).toBe('debug log');
    expect(status(host)).toBe('Unsaved changes');
    expect(await guarded(host)).toBe(true);
  }, 30000);

  it('Download the autosaved design, while autosave is paused, over the saved .ork', async () => {
    const host = await pausedAutosave();
    await saveOrkTo(host, 'Rocket.ork');
    pickNext('Rocket.ork');
    await act(async () => { button(host, 'Download the autosaved design').click(); });
    expect(await blobText(await writtenTo('Rocket.ork'))).toContain('Oversized design');
    await waitFor(() => status(host) === 'Unsaved changes', 'Unsaved changes');
    expect(await guarded(host)).toBe(true);
  }, 30000);

  it('an autosaved-design write finishing after an Open whose own Save .ork chose the same file', async () => {
    const host = await pausedAutosave();
    const release = hold('Rocket.ork');
    pickNext('Rocket.ork');
    await act(async () => { button(host, 'Download the autosaved design').click(); });
    await pick(host, new File([fixture(RKT)], 'Replacement.rkt'));
    const discard = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Open without saving'));
    if (discard) await act(async () => { discard.click(); });
    await waitFor(() => !!host.querySelector('[aria-label="Replace the autosaved design"]'), 'the preservation question');
    await act(async () => { button(host.querySelector('[aria-label="Replace the autosaved design"]')!, 'Continue').click(); });
    await waitFor(() => shownName(host) === 'FooBar Test', 'the opened design');
    await saveOrkTo(host, 'Rocket.ork');
    expect(await blobText(written.get(`${folder}/Rocket.ork`)!)).toContain('FooBar Test');
    pickNext('Rocket.ork');
    await act(async () => { release(); });
    expect(await blobText(await writtenTo('Rocket.ork'))).toContain('Oversized design');
    await waitFor(() => status(host) === 'Unsaved changes', 'Unsaved changes');
    expect(await guarded(host)).toBe(true);
  }, 30000);

  it('replaces a .rkt design file\'s "Saved as .rkt" status when a foreign write overwrites it', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    pickNext('Rocket.rkt');
    await saveAs(host, 'Save .rkt');
    await writtenTo('Rocket.rkt');
    await waitFor(() => status(host)?.startsWith('Saved as .rkt') === true, 'the lossy status');
    await exportMyMaterials(host, 'Rocket.rkt');
    expect((await writtenTo('Rocket.rkt') as Blob).type).toContain('text/csv');
    await act(async () => { button(document.body, 'Close').click(); });
    await waitFor(() => status(host) === 'Unsaved changes', 'Unsaved changes');
    expect(await guarded(host)).toBe(true);
  }, 30000);

  it('a foreign write over the .rkt design file while an earlier Save .ork is still held', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await saveOrkTo(host, 'Backup.ork');
    pickNext('Rocket.rkt');
    await saveAs(host, 'Save .rkt');
    await writtenTo('Rocket.rkt');
    await waitFor(() => status(host)?.startsWith('Saved as .rkt') === true, 'the lossy status');
    await exportMyMaterials(host, 'Rocket.rkt');
    expect((await writtenTo('Rocket.rkt') as Blob).type).toContain('text/csv');
    await act(async () => { button(document.body, 'Close').click(); });
    // The header names Rocket.rkt, which now holds a CSV: it must not read as saved.
    await waitFor(() => status(host) === 'Unsaved changes', 'Unsaved changes');
    expect(await guarded(host)).toBe(true);
  }, 30000);

  it('Export .csv — component data over a .rkt design file', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    pickNext('Rocket.rkt');
    await saveAs(host, 'Save .rkt');
    await writtenTo('Rocket.rkt');
    await waitFor(() => status(host)?.startsWith('Saved as .rkt') === true, 'the lossy status');
    pickNext('Rocket.rkt');
    await saveAs(host, 'Export .csv — component data');
    expect((await writtenTo('Rocket.rkt') as Blob).type).toContain('text/csv');
    await waitFor(() => status(host) === 'Unsaved changes', 'Unsaved changes');
    expect(await guarded(host)).toBe(true);
  }, 30000);
});

it('S1d-b8 preserves the new import notice when the old run-table write falls back', async () => {
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  await fly(host);
  await saveOrkTo(host, 'Rocket.ork');
  await openTab(host, 'Results');
  let finish!: () => void;
  const writing = new Promise<void>(resolve => { finish = resolve; });
  const close = vi.fn(async () => { await writing; throw new Error('disk full'); });
  (window as PickerWin).showSaveFilePicker = vi.fn(async () => ({
    name: 'runs.xlsx', createWritable: async () => ({ write: async () => {}, close }),
  }));
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const history = [...host.querySelectorAll('h2')].find(h => h.textContent?.startsWith('Saved simulations'))!.parentElement!;
  const show = [...history.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Show');
  if (show) await act(async () => { show.click(); });
  let importNotice: string | null | undefined;
  try {
    await act(async () => { button(host, 'Run table (.xlsx)').click(); });
    await waitFor(() => close.mock.calls.length === 1, 'the held workbook write');
    await openTab(host, 'Design');
    await pick(host, new File([fixture(RKT)], 'Replacement.rkt'));
    await waitFor(() => shownName(host) === 'FooBar Test', 'the opened replacement');
    importNotice = host.querySelector('.notice-bar')?.textContent;
    expect(importNotice).toContain('states its launch site');
  } finally {
    await act(async () => { finish(); });
  }
  expect(download).toHaveBeenCalledOnce();
  expect(host.querySelector('.notice-bar')?.textContent).toBe(importNotice);
  expect(host.querySelector('.earlier-save-note')?.textContent).toMatch(/disk full.*browser's downloads.*\.xlsx/);
}, 30000);

it('S1d-b8 r3 preserves the new import notice when the old schematic is still encoding', async () => {
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  await saveOrkTo(host, 'Rocket.ork');
  let finish!: (blob: Blob) => void;
  const encode = vi.spyOn(schematicExport, 'svgToImage').mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const close = vi.fn(async () => { throw new Error('disk full'); });
  const picker = vi.fn(async () => ({
    name: 'old.png', createWritable: async () => ({ write: async () => {}, close }),
  }));
  (window as PickerWin).showSaveFilePicker = picker;
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  await act(async () => { button(host, 'Image').click(); });
  await act(async () => { host.querySelector<HTMLButtonElement>('button[title$="px wide"]')!.click(); });
  await waitFor(() => encode.mock.calls.length === 1, 'the held schematic encode');
  expect(picker).not.toHaveBeenCalled();
  let importNotice: string | null | undefined;
  try {
    await pick(host, new File([fixture(RKT)], 'Replacement.rkt'));
    await waitFor(() => shownName(host) === 'FooBar Test', 'the opened replacement');
    importNotice = host.querySelector('.notice-bar')?.textContent;
    expect(importNotice).toContain('states its launch site');
  } finally {
    await act(async () => { finish(new Blob(['png'], { type: 'image/png' })); });
  }
  expect(download).toHaveBeenCalledOnce();
  expect(host.querySelector('.notice-bar')?.textContent).toBe(importNotice);
  expect(host.querySelector('.earlier-save-note')?.textContent).toMatch(/disk full.*browser's downloads.*\.png/);
}, 30000);

it.each(['offscreen', 'below', 'sliver', 'covered', 'wheel', 'visible', 'clamped', 'already visible'])('BL-5 reveals the start of Results when needed (%s)', async scenario => {
  if (scenario === 'covered') localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, stickyWorkspaceBar: true }));
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  let scrollY = 0;
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => scrollY);
  const results = () => host.querySelector('.results-column');
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.matches('.workspace-bar, .vitals-strip')) return new DOMRect(0, 0, 360, 40);
    if (this !== results()) return new DOMRect();
    const top = scenario === 'below' ? window.innerHeight + 10 : scenario === 'sliver' ? window.innerHeight * 0.9 : scenario === 'covered' ? 20
      : scenario === 'visible' || scenario === 'already visible' && scrollY === 0 ? 100 : -150;
    return new DOMRect(0, top, 360, 600);
  });
  const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
  const flyBuiltDesign = simulateDesign.flyBuiltDesign;
  vi.spyOn(simulateDesign, 'flyBuiltDesign').mockImplementation((...args) => {
    if (scenario === 'wheel') window.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 }));
    if (scenario === 'clamped' || scenario === 'already visible') scrollY = 100;
    return flyBuiltDesign(...args);
  });
  if (scenario === 'already visible') await openTab(host, 'Results');
  else await openTab(host, scenario === 'offscreen' ? 'Fly' : 'Motors & Configuration');
  await fly(host);
  expect(results()).toBe(document.activeElement);
  const calls = scroll.mock.calls.filter((_, index) => scroll.mock.contexts[index] === results());
  expect(calls).toEqual(['offscreen', 'below', 'sliver', 'covered', 'clamped'].includes(scenario) ? [[{ block: 'start' }]] : []);
}, 30000);

it('BL-6 leaves the empty export status silent', async () => {
  const host = await mountApp();
  expect(host.querySelector('.export-download-note')?.textContent).toBe('');
});

it('A1108:44 marks an incomplete copy dirty when it becomes the named file', async () => {
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  await saveOrkTo(host, 'Original.ork');
  const exportOrk = orkFile.exportOrk;
  vi.spyOn(orkFile, 'exportOrk').mockImplementation(data => {
    if (!data.onOmittedMotor) return exportOrk(data);
    data.onOmittedMotor();
    return exportOrk({ ...data, motors: {} });
  });
  pickNext('Incomplete.ork');
  await saveAs(host, 'Save .ork');
  await writtenTo('Incomplete.ork');
  expect(host.textContent).toContain('Incomplete.ork');
  expect(status(host)).toBe('Unsaved changes');
}, 30000);

it('A1108:44 keeps a newer complete download saved after an earlier incomplete write', async () => {
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  const exportOrk = orkFile.exportOrk;
  let omit = true;
  vi.spyOn(orkFile, 'exportOrk').mockImplementation(data => {
    if (!data.onOmittedMotor || !omit) return exportOrk(data);
    data.onOmittedMotor();
    return exportOrk({ ...data, motors: {} });
  });
  const release = hold('Incomplete.ork');
  pickNext('Incomplete.ork');
  const firstPicker = (window as PickerWin).showSaveFilePicker as ReturnType<typeof vi.fn>;
  await saveAs(host, 'Save .ork');
  await waitFor(() => firstPicker.mock.calls.length === 1, 'the incomplete save picker');
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  omit = false;
  (window as PickerWin).showSaveFilePicker = vi.fn(async () => { throw new Error('Chosen folder unavailable'); });
  try {
    await saveAs(host, 'Save .ork');
    await waitFor(() => download.mock.calls.length === 1, 'the complete download');
    expect(status(host)).toBe('No unsaved changes');
  } finally {
    await act(async () => release());
  }
  await writtenTo('Incomplete.ork');
  expect(status(host)).toBe('No unsaved changes');
  expect(await guarded(host)).toBe(false);
}, 30000);

it.each(['component export', 'share link'])('S2-b3/S2-b4 queues an earlier %s behind a save warning', async action => {
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  const componentName = 'Components.xlsx';
  let releaseClipboard!: () => void;
  const clipboard = vi.fn(() => new Promise<void>(resolve => { releaseClipboard = resolve; }));
  const oldClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: clipboard } });
  const releaseWrite = hold(componentName);
  const picker = (window as PickerWin).showSaveFilePicker as ReturnType<typeof vi.fn>;
  if (action === 'component export') {
    pickNext(componentName);
    await saveAs(host, 'Export .xlsx');
    await waitFor(() => picker.mock.calls.length === 1, 'component picker');
  } else {
    await saveAs(host, 'Copy share link');
    await waitFor(() => clipboard.mock.calls.length === 1, 'clipboard write');
  }
  picker.mockResolvedValueOnce({ name: 'Rejected.ork', path: `${folder}/Rejected.ork`,
    createWritable: async () => { throw new Error('Chosen folder unavailable'); } });
  const fallback = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    await saveAs(host, 'Save .ork');
    const note = () => host.querySelector('.notice-bar')?.textContent;
    await waitFor(() => !!note()?.includes('Chosen folder unavailable'), 'newer save warning');
    const warning = note();
    if (action === 'component export') {
      await act(async () => releaseWrite());
      await writtenTo(componentName);
    } else await act(async () => releaseClipboard());
    expect(fallback).toHaveBeenCalledOnce();
    expect(note()).toBe(warning);
    expect(host.querySelector('.earlier-save-note')?.textContent)
      .toContain(action === 'component export' ? componentName : 'Share link copied');
  } finally {
    releaseWrite();
    releaseClipboard?.();
    if (oldClipboard) Object.defineProperty(navigator, 'clipboard', oldClipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
}, 30000);

describe('what does not dirty the saved design', () => {
  it('a write to a different file', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await saveOrkTo(host, 'Rocket.ork');
    await exportMyMaterials(host, 'my-materials.csv');
    await writtenTo('my-materials.csv');
    await act(async () => { button(document.body, 'Close').click(); });
    expect(status(host)).toBe('No unsaved changes');
    expect(await guarded(host)).toBe(false);
  }, 30000);

  it('a cancelled Save-As dialog', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await saveOrkTo(host, 'Rocket.ork');
    await exportMyMaterials(host, 'cancel');
    await settle(50);
    await act(async () => { button(document.body, 'Close').click(); });
    expect(status(host)).toBe('No unsaved changes');
    expect(await guarded(host)).toBe(false);
  }, 30000);

  it('a write to the chosen file that failed and fell back to a download', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await saveOrkTo(host, 'Rocket.ork');
    const real = (window as PickerWin).showSaveFilePicker as () => Promise<{ createWritable: () => Promise<object> }>;
    (window as PickerWin).showSaveFilePicker = async () => ({ ...await real(),
      createWritable: async () => ({ write: async () => { throw new Error('Disk full'); }, close: async () => {} }) });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await exportMyMaterials(host, 'Rocket.ork');
    await waitFor(() => click.mock.calls.length === 1, 'the fallback download');
    await settle(20);
    await act(async () => { button(document.body, 'Close').click(); });
    expect(status(host)).toBe('No unsaved changes');
    expect(await guarded(host)).toBe(false);
  }, 30000);

  it('a plain download, with no Save-As dialog (Firefox, Safari)', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await saveOrkTo(host, 'Rocket.ork');
    delete (window as PickerWin).showSaveFilePicker;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await exportMyMaterials(host, 'Rocket.ork');
    await waitFor(() => click.mock.calls.length === 1, 'the download');
    await settle(20);
    await act(async () => { button(document.body, 'Close').click(); });
    expect(status(host)).toBe('No unsaved changes');
    expect(await guarded(host)).toBe(false);
  }, 30000);

  it('a write that finishes after App has unmounted: App no longer listens', async () => {
    let live = 0;
    const subscribe = files.onCompletedSave;
    vi.spyOn(files, 'onCompletedSave').mockImplementation(listener => {
      live++;
      const off = subscribe(listener);
      return () => { live--; off(); };
    });
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    expect(live).toBe(1);
    await saveOrkTo(host, 'Rocket.ork');
    const release = hold('Rocket.ork');
    pickNext('Rocket.ork');
    const late = files.saveFile('late', { suggestedName: 'x.txt', mime: 'text/plain', extensions: ['.txt'], description: 'File' });
    await unmountAll();
    expect(live).toBe(0);
    release();
    await expect(late).resolves.toMatchObject({ kind: 'saved' });
  }, 30000);

  it('App\'s own Save .ork re-saved to the same file stays clean', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await saveOrkTo(host, 'Rocket.ork');
    await saveOrkTo(host, 'Rocket.ork');
    expect(status(host)).toBe('No unsaved changes');
    expect(await guarded(host)).toBe(false);
  }, 30000);

  it('App\'s own Save .rkt re-saved to its own file keeps its "Saved as .rkt" status', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    for (let i = 0; i < 2; i++) {
      pickNext('Rocket.rkt');
      await saveAs(host, 'Save .rkt');
      await writtenTo('Rocket.rkt');
    }
    await waitFor(() => status(host)?.startsWith('Saved as .rkt') === true, 'the lossy status');
    expect(await guarded(host)).toBe(false);
  }, 30000);
});
