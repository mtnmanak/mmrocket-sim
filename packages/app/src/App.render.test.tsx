// @vitest-environment happy-dom
import { flushTestAutosave } from './appTestAutosave.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { OrkRocket, type ComponentNode, type RocketTree } from '@online-openrocket/engine';
import { createRoot, type Root } from 'react-dom/client';
import { App } from './App.js';
import * as mountAngle from './tree/mountAngle.js';
import { testMotor, testResolution } from './services/autoDelay.testSupport.js';
import { delayMountsOf } from './services/autoDelaySolver.js';
import { catalogueSuffixPair, labelMotor, listedCustomDmsMotor } from './services/motorLabels.testSupport.js';
import { DEFAULT_CONDITIONS, hasLaunchGuides, rodLengthHelp } from './components/LaunchPanel.js';
import { FixedMotorDelayPicker } from './components/FixedMotorDelayPicker.js';
import * as dragPanel from './components/DragPanel.js';
import { PrefsProvider } from './prefs/PrefsContext.js';
import { INITIAL_UNITS, noticeQuantity } from './prefs/units.js';
import { findAllowance, solePinnedStage } from './services/buildAllowance.js';
import * as buildAllowance from './services/buildAllowance.js';
import { buildDesign, KERNEL_HANDLES } from './services/buildDesign.js';
import { padMassSetKey } from './services/configSync.js';
import { flyBuiltDesign } from './services/simulateDesign.js';
import { catalogueMotorMass } from './services/hardwareMass.js';
import { classLabel, MOTOR_DB, MOTOR_DB_DATE, setCatalogueOverlay } from './services/motorDb.js';
import { discardCatalogueOverlay } from './services/catalogueOverlay.js';
import { designFingerprint } from './services/dirtyState.js';
import { getExMotor, loadExMotors } from './services/exMotors.js';
import { motorTooltip } from './services/motorLabels.js';
import { loadCatalogueMotor } from './services/motorMatch.js';
import * as motorMatch from './services/motorMatch.js';
import { nozzleOversize } from './services/nozzleCheck.js';
import { peekSession } from './services/session.js';
import { resolveFlightState } from './services/flightState.js';
import * as flightState from './services/flightState.js';
import { commentsOf, designMatchKeyOf, runMatchesDesign, type SimRun } from './services/simReport.js';
import { flightExportInput } from './services/exportAssembly.js';
import * as simStore from './services/simStore.js';
import { addChild, addStage, defaultTree, fairingDeliveredCd, fairingFrontalArea, findNode, findParent, hasIgnitionSourceStage, hasParallelStage, makeNode, motorMounts, nozzleStages, stageIndexOf, suppressingAncestor, updateNode } from './tree/treeModel.js';
import { solidContextFor } from './tree/solidContext.js';
import { couplerRingFitNote } from './components/ringFit.js';
import { savedConfigLabel } from './model/design.js';
import { zeroDelayRecoveryAdvice } from './services/flightAdvisories.js';
import type { MountMotor } from './model/design.js';
import { APP_VERSION } from './version.js';
import { designPrintHtml } from './services/designPrintReport.js';
import { openPrintDocument } from './services/printDocument.js';
import { MotorPicker } from './components/MotorPicker.js';
import { publishedExitSync } from './services/nozzleDb.js';
import * as nozzleDb from './services/nozzleDb.js';
import * as formatLoss from './services/formatLoss.js';

vi.mock('./components/MotorPicker.js', async importOriginal => {
  const real = await importOriginal<typeof import('./components/MotorPicker.js')>();
  return { MotorPicker: vi.fn(real.MotorPicker) };
});
vi.mock('./services/nozzleDb.js', async importOriginal => {
  const real = await importOriginal<typeof import('./services/nozzleDb.js')>();
  return { ...real, publishedExitSync: vi.fn(real.publishedExitSync) };
});

vi.mock('./services/designPrintReport.js', async importOriginal => {
  const real = await importOriginal<typeof import('./services/designPrintReport.js')>();
  return { ...real, designPrintHtml: vi.fn(real.designPrintHtml) };
});
vi.mock('./services/printDocument.js', async importOriginal => {
  const real = await importOriginal<typeof import('./services/printDocument.js')>();
  return { ...real, openPrintDocument: vi.fn() };
});

/**
 * App, rendered — for what App itself decides: which of its memos a keystroke
 * re-runs, and what its layout and gates put on screen. The behavioural
 * replacements for the regexes statsDrawerDefault.test.ts, panelHeadWrap.test.ts
 * and noticeBarPhoneLift.test.ts used to run over App.tsx's text, and for some
 * of those in nozzleWiring.test.ts, primaryMount.test.ts, BatchSimulate.test.tsx
 * and appA11y.test.ts (audit 2026-09-22, row 477). The rest of those, and
 * savedMarkSites.test.ts's, are App.a11y, App.save and App.nozzle.test.tsx.
 * The same harness as App.session.test.tsx: the real TeaVM kernel, the bundled
 * starter motor, fetch stubbed to fail as offline.
 *
 * The five spies below pass straight through to the real functions. Each is
 * called, on the Design tab, by exactly ONE of App's memos — which is what
 * lets a count of its calls stand for "that memo re-ran".
 */
vi.mock('./services/exportAssembly.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/exportAssembly.js')>();
  return { ...real, flightExportInput: vi.fn(real.flightExportInput) };
});
vi.mock('./tree/treeModel.js', async importOriginal => {
  const real = await importOriginal<typeof import('./tree/treeModel.js')>();
  return { ...real, mountMotorCount: vi.fn(real.mountMotorCount), findNode: vi.fn(real.findNode),
    findParent: vi.fn(real.findParent), stageIndexOf: vi.fn(real.stageIndexOf), autoDelayBox: vi.fn(real.autoDelayBox),
    fairingFrontalArea: vi.fn(real.fairingFrontalArea), fairingDeliveredCd: vi.fn(real.fairingDeliveredCd),
    suppressingAncestor: vi.fn(real.suppressingAncestor),
    motorMounts: vi.fn(real.motorMounts), nozzleStages: vi.fn(real.nozzleStages),
    hasIgnitionSourceStage: vi.fn(real.hasIgnitionSourceStage), hasParallelStage: vi.fn(real.hasParallelStage) };
});
vi.mock('./tree/solidContext.js', async importOriginal => {
  const real = await importOriginal<typeof import('./tree/solidContext.js')>();
  return { ...real, solidContextFor: vi.fn(real.solidContextFor) };
});
vi.mock('./components/ringFit.js', async importOriginal => {
  const real = await importOriginal<typeof import('./components/ringFit.js')>();
  return { ...real, couplerRingFitNote: vi.fn(real.couplerRingFitNote) };
});
vi.mock('./components/LaunchPanel.js', async importOriginal => {
  const real = await importOriginal<typeof import('./components/LaunchPanel.js')>();
  return { ...real, hasLaunchGuides: vi.fn(real.hasLaunchGuides) };
});
vi.mock('./services/flightAdvisories.js', async importOriginal => {
  const real = await importOriginal<typeof import('./services/flightAdvisories.js')>();
  return { ...real, zeroDelayRecoveryAdvice: vi.fn(real.zeroDelayRecoveryAdvice) };
});
import { autoDelayBox, mountMotorCount } from './tree/treeModel.js';
vi.mock('./services/buildAllowance.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/buildAllowance.js')>();
  return {
    ...real,
    findAllowance: vi.fn(real.findAllowance),
    solePinnedStage: vi.fn(real.solePinnedStage),
  };
});
vi.mock('./services/buildDesign.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/buildDesign.js')>();
  return { ...real, buildDesign: vi.fn(real.buildDesign) };
});
vi.mock('./services/autoDelaySolver.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/autoDelaySolver.js')>();
  return { ...real, delayMountsOf: vi.fn(real.delayMountsOf) };
});
vi.mock('./services/simulateDesign.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/simulateDesign.js')>();
  return { ...real, flyBuiltDesign: vi.fn(real.flyBuiltDesign) };
});
vi.mock('./services/nozzleCheck.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/nozzleCheck.js')>();
  return { ...real, nozzleOversize: vi.fn(real.nozzleOversize) };
});
vi.mock('./services/simReport.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/simReport.js')>();
  return { ...real, designMatchKeyOf: vi.fn(real.designMatchKeyOf) };
});
vi.mock('./services/motorDb.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/motorDb.js')>();
  return { ...real, classLabel: vi.fn(real.classLabel) };
});
vi.mock('./services/motorLabels.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/motorLabels.js')>();
  return { ...real, motorTooltip: vi.fn(real.motorTooltip) };
});
vi.mock('./services/exMotors.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/exMotors.js')>();
  return { ...real, getExMotor: vi.fn(real.getExMotor), loadExMotors: vi.fn(real.loadExMotors) };
});
/**
 * The hero canvas's schematic, passed through with its props kept, so a test
 * can see what App hands it (the chip headroom) and call back what it reports
 * (its natural height). Only the Design tab's hero draws with `fillHeight`.
 */
type SchematicProps = Parameters<typeof import('./components/TreeSchematic.js').TreeSchematic>[0];
let heroSchematic: SchematicProps | null = null;
let latestSchematic: SchematicProps | null = null;
vi.mock('./components/TreeSchematic.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./components/TreeSchematic.js')>();
  return {
    ...real,
    TreeSchematic: (p: SchematicProps) => {
      latestSchematic = p;
      if (p.fillHeight) heroSchematic = p;
      return <real.TreeSchematic {...p} />;
    },
  };
});
type RunDetailsProps = Parameters<typeof import('./components/SimResults.js').SimRunDetails>[0];
let runDetails: RunDetailsProps | null = null;
vi.mock('./components/SimResults.js', async importOriginal => {
  const real = await importOriginal<typeof import('./components/SimResults.js')>();
  return { ...real, SimRunDetails: (p: RunDetailsProps) => {
    runDetails = p;
    return <real.SimRunDetails {...p} />;
  } };
});
/**
 * The batch dialog, passed through the same way, so a test can read what App
 * hands it (the loaded motors' nozzle-database ids).
 */
type BatchProps = Parameters<typeof import('./components/BatchSimulate.js').BatchSimulate>[0];
let batchDialog: BatchProps | null = null;
vi.mock('./components/BatchSimulate.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./components/BatchSimulate.js')>();
  return {
    ...real,
    BatchSimulate: (p: BatchProps) => {
      batchDialog = p;
      return <real.BatchSimulate {...p} />;
    },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// happy-dom has no canvas; the Results tab draws uPlot charts. Nothing here is
// about pixels (the same stand-in App.session.test.tsx uses).
const ctx2d = new Proxy({}, {
  get: (_t, prop) => (prop === 'measureText' ? () => ({ width: 0 }) : () => undefined),
});
HTMLCanvasElement.prototype.getContext = (() => ctx2d) as unknown as HTMLCanvasElement['getContext'];
class NoPath { moveTo() {} lineTo() {} closePath() {} rect() {} arc() {} addPath() {} }
(globalThis as unknown as { Path2D: unknown }).Path2D ??= NoPath;

const SESSION_KEY = 'online-openrocket.session.v1';

/**
 * A window `w` px wide, as matchMedia answers for it — min/max-width queries
 * evaluated, everything else (the colour scheme) false, listeners accepted.
 * Undone by afterEach's unstubAllGlobals.
 */
function viewport(w: number): void {
  vi.stubGlobal('matchMedia', (q: string) => {
    const min = /\(min-width:\s*(\d+)px\)/.exec(q);
    const max = /\(max-width:\s*(\d+)px\)/.exec(q);
    return {
      matches: min ? w >= Number(min[1]) : max ? w <= Number(max[1]) : false,
      media: q,
      addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
    } as unknown as MediaQueryList;
  });
}

let mounted: { root: Root; host: HTMLElement }[] = [];

async function settle(ms = 0): Promise<void> {
  await act(async () => {
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(Math.max(250, ms));
    else await new Promise((r) => setTimeout(r, ms));
  });
}

async function waitFor(pred: () => boolean, what: string, timeoutMs = 8000): Promise<void> {
  // Under fake timers Date.now() is the fake clock, which settle() advances by
  // 250 ms per poll; real async work (catalogue fetch, digests) can then lose
  // the race on a loaded CI runner (deploy run 43812272864). Give up only when
  // BOTH clocks have run out; performance is not in vite.config.ts's toFake.
  const t0 = Date.now();
  const r0 = performance.now();
  while (!pred()) {
    if (Date.now() - t0 > timeoutMs && performance.now() - r0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await settle(50);
  }
}

async function mountApp(content = <App />): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  mounted.push({ root, host });
  await act(async () => { root.render(<PrefsProvider>{content}</PrefsProvider>); });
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

function button(host: HTMLElement, text: string): HTMLButtonElement {
  const b = [...host.querySelectorAll('button')].find((x) => x.textContent?.includes(text));
  if (!b) throw new Error(`no button "${text}"`);
  return b;
}

/** Native setter + input event — how React sees a real keystroke. */
async function type(el: HTMLInputElement, text: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** The starter motor has landed and been autosaved: the app is settled. */
const starterStored = (): boolean => {
  const raw = localStorage.getItem(SESSION_KEY);
  return raw !== null && Object.keys((JSON.parse(raw) as { mountMotors?: object }).mountMotors ?? {}).length > 0;
};

beforeEach(() => {
  heroSchematic = null;
  latestSchematic = null;
  runDetails = null;
  batchDialog = null;
  localStorage.clear();
  setCatalogueOverlay(null);
  localStorage.setItem('online-openrocket.workspace.v1', 'design');
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true }));
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline (test)'); }));
});

it('THM places the screen-mode radios before Preferences and applies every mode', async () => {
  const host = await mountApp();
  const group = host.querySelector<HTMLElement>('.app-header-row [role="radiogroup"]')!;
  expect(group).not.toBeNull();
  expect(group.dataset.tour).toBe('screen-mode');
  expect(group.nextElementSibling?.getAttribute('title')).toBe('Preferences');
  expect(host.querySelector('.hc-toggle')).toBeNull();
  const screen = host.querySelector<HTMLElement>('.viz-root')!;
  for (const [mode, theme, contrast] of [['Light', 'light', null], ['Daylight', 'light', 'high'], ['Dark', 'dark', null]]) {
    await act(async () => group.querySelector<HTMLButtonElement>(`[aria-label="${mode}"]`)!.click());
    expect(screen.dataset.theme).toBe(theme);
    expect(screen.getAttribute('data-contrast')).toBe(contrast);
  }
});

it('N009 marks only schematic stages as 2D as the viewer and tab change', async () => {
  const host = await mountApp();
  const stage = () => host.querySelector<HTMLElement>('.hero-stage')!;
  expect(stage().dataset.view).toBe('2d');
  await act(async () => { button(host, 'Aft').click(); });
  expect(stage().dataset.view).toBe('aft');
  await act(async () => { button(host, '2D').click(); });
  expect(stage().dataset.view).toBe('2d');
  await act(async () => { button(host, 'Motors & Configuration').click(); });
  expect(host.querySelector<HTMLElement>('.motors-schematic .rocket-stage')!.dataset.view).toBe('2d');
  const motorStages = host.querySelectorAll<HTMLElement>('.motors-schematic .rocket-stage');
  expect(motorStages).toHaveLength(2);
  expect(motorStages[1]!.dataset.view).toBeUndefined();
});

afterEach(async () => {
  await unmountAll();
  flushTestAutosave();
  discardCatalogueOverlay();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each([false, true])('row 140: the summary and unchanged Workspace nav share one band (sticky %s), with tabs alone on Fly', async enabled => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, stickyWorkspaceBar: enabled }));
  const host = await mountApp();
  const band = host.querySelector('.workspace-bar')!;
  expect(band).not.toBeNull();
  expect(band.classList.contains('workspace-bar-sticky')).toBe(enabled);
  expect(band.querySelector('.vitals-strip')).not.toBeNull();
  const nav = band.querySelector('nav[aria-label="Workspace"]')!;
  expect(band.querySelector('.vitals-strip')!.nextElementSibling).toBe(nav);
  await act(async () => { button(host, 'Fly').click(); });
  expect(band.querySelector('.vitals-strip')).toBeNull();
  expect(band.children).toHaveLength(1);
  expect(band.firstElementChild).toBe(nav);
}, 60_000);

/**
 * THE HEADER LOCKUP (brand v1, CHECKLIST step 5). The file follows the theme
 * attribute .viz-root carries, so Daylight on top of a stored DARK theme must
 * load the -on-light lockup (Daylight maps to data-theme="light"); the h1's
 * name is "MMRocket Sim" whichever layout CSS shows — the wide image's alt,
 * or, below 480 px, the square mark (alt="") with the name as live text.
 */
describe('the header lockup', () => {
  it.each([
    ['dark', { theme: 'dark' }, 'dark', 'on-dark'],
    ['dark + Daylight', { theme: 'dark', daylight: true }, 'light', 'on-light'],
    ['light', { theme: 'light' }, 'light', 'on-light'],
  ] as const)('%s loads the header lockup for its theme attribute', async (_name, prefs, attr, file) => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, themeExplicit: true, ...prefs }));
    const host = await mountApp();
    expect(host.querySelector('.viz-root')!.getAttribute('data-theme')).toBe(attr);
    const h1 = host.querySelector('.app-header-brand h1')!;
    const wide = h1.querySelector<HTMLImageElement>('img.mmr-lockup-wide')!;
    expect(wide.getAttribute('src')).toMatch(new RegExp(`brand/marks/mmrocket-sim-header-${file}\\.svg$`));
    expect(wide.getAttribute('alt')).toBe('MMRocket Sim');
    const narrow = h1.querySelector('.mmr-lockup-narrow')!;
    expect(narrow.querySelector('img')!.getAttribute('alt')).toBe('');
    expect(narrow.querySelector('img')!.getAttribute('src')).toMatch(/brand\/marks\/mmrocket-sim-square\.svg$/);
    expect(narrow.querySelector('.mmr-lockup-name')!.textContent).toBe('MMRocket Sim');
  });

  it('CSS shows exactly one of the two layouts, so the h1 has one name', () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'styles.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toMatch(/\n\.mmr-lockup-narrow\s*\{\s*display:\s*none;/);
    expect(css).toMatch(/@media \(max-width: 480px\)\s*\{\s*\.mmr-lockup-wide\s*\{\s*display:\s*none;\s*\}\s*\.mmr-lockup-narrow\s*\{\s*display:\s*inline-flex;/);
  });

  it('CSS keeps the hidden labels of a wide table inside its scroll box, so the page itself never scrolls sideways', () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'styles.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    // .sr-only is position: absolute, so the box that scrolls has to be the one it is placed against.
    expect(/\n\.sr-only\s*\{([^}]*)\}/.exec(css)?.[1]).toMatch(/position:\s*absolute/);
    expect(/\n\.motor-table-wrap\s*\{([^}]*)\}/.exec(css)?.[1]).toMatch(/position:\s*relative/);
  });
});

it.each([360, 1200])('C-B20 hiding is session-only and leaves build and launch inputs unchanged at %i px', async width => {
  viewport(width);
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, daylight: width === 360 }));
  const host = await mountApp();
  expect(host.querySelector('.viz-root')?.getAttribute('data-contrast')).toBe(width === 360 ? 'high' : null);
  await waitFor(starterStored, 'starter autosave');
  await settle(500);
  const sessionBefore = peekSession()!;
  const launch = () => host.querySelector<HTMLButtonElement>('.vitals-launch')!;
  await waitFor(() => launch()?.disabled === false, 'launch ready');
  const fliesBefore = vi.mocked(flyBuiltDesign).mock.calls.length;
  await act(async () => { launch().click(); });
  await waitFor(() => vi.mocked(flyBuiltDesign).mock.calls.length > fliesBefore, 'first launch input');
  await waitFor(() => host.textContent!.includes('Launch report'), 'first flight finished');
  const first = vi.mocked(flyBuiltDesign).mock.calls.at(-1)![0];
  await openTab(host, 'Design');
  const buildCount = vi.mocked(buildDesign).mock.calls.length;
  const buildInput = vi.mocked(buildDesign).mock.calls.at(-1)![0];
  const stageRow = host.querySelectorAll<HTMLElement>('.tree-box [role="treeitem"]')[1]!;
  const hide = stageRow.querySelector<HTMLButtonElement>('.tree-visibility')!;
  expect(hide).not.toBeNull();
  await act(async () => { hide.focus(); hide.click(); });
  expect(vi.mocked(buildDesign).mock.calls.length).toBe(buildCount);
  expect(hide.getAttribute('aria-pressed')).toBe('true');
  expect(document.activeElement).toBe(hide);
  expect(host.querySelectorAll('.tree-schematic [aria-label^="Select "]')).toHaveLength(0);
  await act(async () => { button(host, 'Aft').click(); });
  expect(host.querySelectorAll('.aft-svg circle, .aft-svg polygon, .aft-svg path')).toHaveLength(0);
  await openTab(host, 'Motors & Configuration');
  expect(host.querySelectorAll('.tree-schematic [aria-label^="Select "]')).toHaveLength(0);
  expect(host.querySelectorAll('.aft-svg circle, .aft-svg polygon, .aft-svg path')).toHaveLength(0);
  await openTab(host, 'Design');
  await settle(500);
  expect(vi.mocked(buildDesign).mock.calls.length).toBe(buildCount);
  expect(vi.mocked(buildDesign).mock.calls.at(-1)![0]).toBe(buildInput);
  expect(peekSession()!.tree).toEqual(sessionBefore.tree);
  expect(peekSession()!.mountMotors).toEqual(sessionBefore.mountMotors);
  expect(peekSession()!.launch).toEqual(sessionBefore.launch);
  const count = vi.mocked(flyBuiltDesign).mock.calls.length;
  await act(async () => { launch().click(); });
  await waitFor(() => vi.mocked(flyBuiltDesign).mock.calls.length > count, 'hidden flight input');
  await waitFor(() => host.textContent!.includes('Launch report'), 'hidden flight finished');
  const hidden = vi.mocked(flyBuiltDesign).mock.calls.at(-1)![0];
  for (const key of ['tree', 'derived', 'launch', 'aero', 'working', 'flightOverrides', 'provenance'] as const) {
    expect(hidden[key], key).toEqual(first[key]);
  }
  expect(hidden.built).toBe(first.built);
  await openTab(host, 'Design');
  await act(async () => { button(host, 'Show all').click(); });
  await act(async () => { button(host, '2D').click(); });
  expect(host.querySelectorAll('.tree-schematic [aria-label^="Select "]').length).toBeGreaterThan(0);
  await act(async () => { host.querySelector<HTMLButtonElement>('.tree-visibility')!.click(); });
  await unmountAll();
  const reloaded = await mountApp();
  expect(reloaded.querySelector<HTMLButtonElement>('.tree-visibility')!.getAttribute('aria-pressed')).toBe('false');
}, 30_000);

it.each([360, 1200])('shows file-owned desktop predictions on Results at %i px without requiring an app flight', async width => {
  viewport(width);
  localStorage.setItem('online-openrocket.workspace.v1', 'results');
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree: defaultTree(), launch: DEFAULT_CONDITIONS,
    savedConfigs: [{ id: 'desktop-config', name: 'Imported', isDefault: true, motors: {} }],
    activeConfigId: 'desktop-config', emptyConfigVersion: 1, configLayers: 1,
    importedDocument: { name: 'Desktop file', storedSimulations: [], desktopPredictions: [
      { name: 'Desktop flight', configId: 'desktop-config', sourceVersion: '24.12', data: { maxAltitude: 123 } },
      { name: 'Different configuration', configId: 'other', data: { maxAltitude: 987 } },
    ] }, savedAt: Date.now() }));
  const host = await mountApp();
  const panel = host.querySelector('.desktop-predictions')!;
  expect(panel).not.toBeNull();
  expect(panel.textContent).toContain('Desktop OpenRocket 24.12');
  expect(panel.textContent).not.toContain('Different configuration');
  expect(panel.querySelector('tbody tr td:last-child')?.textContent).toBe('—');
  await act(async () => {
    const summary = panel.querySelector('summary')!;
    summary.focus();
    summary.click();
  });
  expect(document.activeElement).toBe(panel.querySelector('summary'));
  expect(panel.querySelector('details')?.open).toBe(true);
});

describe('A30-6 structural walks on unrelated renders', () => {
  it('r2 defers Motors-only walks during Design edits and refreshes them when Motors opens', async () => {
    const { mount } = await seedStarterSession();
    // App's stage-list memo passes a components-only subtree. Export/autosave
    // callers legitimately walk the full tree after a Design edit.
    const counts = () => [vi.mocked(nozzleStages).mock.calls.filter(([t]) => Object.keys(t).length === 1).length,
      vi.mocked(hasLaunchGuides).mock.calls.length, vi.mocked(zeroDelayRecoveryAdvice).mock.calls.length];
    const initial = counts();
    const host = await mountApp();
    const before = counts();
    expect(before[0]).toBe(initial[0]);
    const some = Array.prototype.some;
    let radialScans = 0;
    const scan = vi.spyOn(Array.prototype, 'some').mockImplementation(function (this: unknown[], predicate, thisArg) {
      if (String(predicate).includes('hasRadial')) radialScans++;
      return some.call(this, predicate, thisArg);
    });
    try {
      await act(async () => heroSchematic!.onPatchNode!(mount, { cluster: '3-ring' }));
      expect.soft(counts()).toEqual(before);
      expect.soft(radialScans).toBe(0);
      await openTab(host, 'Motors & Configuration');
      expect(counts()[0]).toBeGreaterThan(before[0]!);
      expect(host.querySelector('.motors-schematic')!.textContent).toContain('cluster / pod layout');
    } finally { scan.mockRestore(); }
  }, 30000);

  it.each(['centeringring', 'fairing'] as const)('r3 reuses selected Design %s tree walks and ring-fit advice over two roll events', async type => {
    const { tree } = await seedStarterSession();
    const ring = makeNode(type);
    const body = tree.components[0]!.children!.find(n => n.type === 'bodytube')!;
    await seedStarterSession({ edit: () => addChild(tree, body.id!, ring) });
    const host = await mountApp();
    await act(async () => heroSchematic!.onSelect!(ring.id!));
    await settle(50);
    const counts = () => [findNode, findParent, stageIndexOf, couplerRingFitNote].map(fn => vi.mocked(fn).mock.calls.length);
    const before = counts();
    before.forEach(n => expect(n).toBeGreaterThan(0));
    // Export spies on findParent miss calls internal to treeModel. Observe
    // each walk's public entry point, including fabrication and suppression.
    const panelCounts = () => [solidContextFor, fairingFrontalArea, fairingDeliveredCd, suppressingAncestor]
      .map(fn => vi.mocked(fn).mock.calls.length);
    const panelBefore = panelCounts();
    if (type === 'centeringring') expect(panelBefore[0]).toBeGreaterThan(0);
    expect(panelBefore[3]).toBeGreaterThan(0);
    if (type === 'fairing') {
      expect(panelBefore[1]).toBeGreaterThan(0);
      expect(panelBefore[2]).toBeGreaterThan(0);
    }
    for (const angle of [30, 60]) {
      await act(async () => heroSchematic!.onRoll!(angle));
      expect(heroSchematic!.roll).toBe(angle);
    }
    expect.soft(counts()).toEqual(before);
    expect(panelCounts()).toEqual(panelBefore);
    await act(async () => heroSchematic!.onPatchNode!(ring.id!, { name: 'Renamed ring' }));
    expect(counts().every((n, i) => n > before[i]!)).toBe(true);
    if (type === 'centeringring') expect(panelCounts()[0]).toBeGreaterThan(panelBefore[0]!);
    expect(panelCounts()[3]).toBeGreaterThan(panelBefore[3]!);
    if (type === 'fairing') {
      expect(panelCounts()[1]).toBeGreaterThan(panelBefore[1]!);
      expect(panelCounts()[2]).toBeGreaterThan(panelBefore[2]!);
    }
    expect(host.querySelector<HTMLInputElement>('.design-props input')!.value).toBe('Renamed ring');
  }, 30000);

  it('r4 refreshes an unchanged selected ring when only its parent bore and length change', async () => {
    const ring: ComponentNode = { ...makeNode('centeringring'), length: 0.003,
      position: { method: 'top', offset: 0.1 } };
    delete ring['outerRadius'];
    const { tree } = await seedStarterSession();
    const body = tree.components[0]!.children!.find(n => n.type === 'bodytube')!;
    await seedStarterSession({ edit: () => updateNode(tree, body.id!,
      { outerRadius: 0.03, thickness: 0.001, length: 0.4, children: [...body.children ?? [], ring] }) });
    const host = await mountApp();
    await act(async () => heroSchematic!.onSelect!(ring.id!));
    const selected = findNode(heroSchematic!.tree, ring.id!)!;
    const panel = () => host.querySelector('.design-props')!;
    const offset = () => panel().querySelector<HTMLInputElement>('input[type="range"][aria-label="Position offset"]')!;
    expect(panel().textContent).not.toContain('The parent has no bore at this position');
    const oldMax = offset().max;
    await act(async () => heroSchematic!.onPatchNode!(body.id!, { thickness: 0.03, length: 0.8 }));
    expect(findNode(heroSchematic!.tree, ring.id!)).toBe(selected);
    expect(panel().textContent).toContain('The parent has no bore at this position');
    expect(Number(offset().max)).toBeCloseTo(2 * Number(oldMax), 8);
    await act(async () => heroSchematic!.onPatchNode!(body.id!, { thickness: 0.001, length: 0.4 }));
    expect(findNode(heroSchematic!.tree, ring.id!)).toBe(selected);
    expect(panel().textContent).not.toContain('The parent has no bore at this position');
    expect(offset().max).toBe(oldMax);
  }, 30000);

  it('r4 refreshes coupler-fit advice for an unchanged selected ring after parent-only edits', async () => {
    const ring: ComponentNode = { ...makeNode('centeringring'), length: 0.003, innerRadius: 0.01,
      position: { method: 'top', offset: 0.1 } };
    delete ring['outerRadius'];
    const coupler: ComponentNode = { ...makeNode('tubecoupler'), length: 0.3,
      position: { method: 'top', offset: 0 }, children: [{ ...makeNode('innertube'),
        length: 0.3, outerRadius: 0.0101, position: { method: 'top', offset: 0 } }] };
    const { tree } = await seedStarterSession();
    const body = tree.components[0]!.children!.find(n => n.type === 'bodytube')!;
    await seedStarterSession({ edit: () => updateNode(tree, body.id!,
      { outerRadius: 0.03, thickness: 0.001, length: 0.4, children: [ring, coupler] }) });
    const host = await mountApp();
    await act(async () => heroSchematic!.onSelect!(ring.id!));
    const selected = findNode(heroSchematic!.tree, ring.id!)!;
    const panel = () => host.querySelector('.design-props')!;
    const note = 'The tube cannot pass through the stated hole.';
    expect(panel().textContent).toContain(note);
    // Close the parent's bore, making the stated ring hole unusable, then reopen it.
    for (const [thickness, warns] of [[0.03, false], [0.001, true]] as const) {
      await act(async () => heroSchematic!.onPatchNode!(body.id!, { thickness }));
      expect(findNode(heroSchematic!.tree, ring.id!)).toBe(selected);
      expect(panel().textContent!.includes(note)).toBe(warns);
    }
  }, 30000);

  it('r4 refreshes unchanged selected fairing area, tube size, Cd and blocker after parent-only edits', async () => {
    const fairing = makeNode('fairing');
    const { tree } = await seedStarterSession();
    const body = tree.components[0]!.children!.find(n => n.type === 'bodytube')!;
    await seedStarterSession({ edit: () => updateNode(tree, body.id!,
      { outerRadius: 0.03, thickness: 0.001, children: [...body.children ?? [], fairing] }) });
    const host = await mountApp();
    await act(async () => heroSchematic!.onSelect!(fairing.id!));
    const selected = findNode(heroSchematic!.tree, fairing.id!)!;
    const stats = () => [...host.querySelectorAll('.design-props .comp-stats')]
      .find(el => el.textContent!.includes('frontal'))!.textContent!;
    const before = stats();
    const beforeArea = noticeQuantity('area', fairingFrontalArea(heroSchematic!.tree, selected), INITIAL_UNITS);
    const beforeCd = fairingDeliveredCd(heroSchematic!.tree, selected).toFixed(5);
    expect(before).toContain(`${beforeArea} frontal`);
    expect(before).toContain(`+${beforeCd}`);
    expect(before).not.toContain('None of it is reaching the flight right now');
    await act(async () => heroSchematic!.onPatchNode!(body.id!,
      { outerRadius: 0.06, overrideCD: 0.5, overrideSubcomponentsCD: true }));
    expect(findNode(heroSchematic!.tree, fairing.id!)).toBe(selected);
    const area = noticeQuantity('area', fairingFrontalArea(heroSchematic!.tree, selected), INITIAL_UNITS);
    const cd = fairingDeliveredCd(heroSchematic!.tree, selected).toFixed(5);
    expect(area).not.toBe(beforeArea);
    expect(cd).not.toBe(beforeCd);
    expect(stats()).toContain(`${area} frontal`);
    expect(stats()).toContain(`+${cd}`);
    expect(stats()).toContain(`over a ${noticeQuantity('length', 0.12, INITIAL_UNITS)} tube`);
    expect(stats()).toContain('None of it is reaching the flight right now');
    await act(async () => heroSchematic!.onPatchNode!(body.id!,
      { outerRadius: 0.03, overrideCD: undefined, overrideSubcomponentsCD: false }));
    expect(findNode(heroSchematic!.tree, fairing.id!)).toBe(selected);
    expect(stats()).toBe(before);
  }, 30000);

  it('r3 refreshes Motors launch-guide controls and rod help when components change', async () => {
    const { tree } = await seedStarterSession();
    const body = tree.components[0]!.children!.find(n => n.type === 'bodytube')!;
    // Keep the starting tree guide-free regardless of the starter contents.
    const withoutGuides = (nodes: ComponentNode[]): ComponentNode[] => nodes
      .filter(n => n.type !== 'launchlug' && n.type !== 'railbutton')
      .map(n => ({ ...n, children: withoutGuides(n.children ?? []) }));
    const guideFree = { ...tree, components: withoutGuides(tree.components) };
    await seedStarterSession({ edit: () => guideFree });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const help = () => [...host.querySelectorAll('[title]')].map(el => el.getAttribute('title'));
    expect(host.querySelector('.launch-guide-toggle')).toBeNull();
    expect(help()).toContain(rodLengthHelp(false));
    const children = findNode(guideFree, body.id!)!.children!;
    await act(async () => latestSchematic!.onPatchNode!(body.id!, { children: [...children, makeNode('launchlug')] }));
    expect(host.querySelector('.launch-guide-toggle')).not.toBeNull();
    expect(help()).toContain(rodLengthHelp(true));
    expect(help()).not.toContain(rodLengthHelp(false));
    await act(async () => latestSchematic!.onPatchNode!(body.id!, { children }));
    expect(host.querySelector('.launch-guide-toggle')).toBeNull();
    expect(help()).toContain(rodLengthHelp(false));
    expect(help()).not.toContain(rodLengthHelp(true));
  }, 30000);

  it('r2 refreshes an unnamed active configuration label when Design changes mount copies', async () => {
    const { tree, mount, c6 } = await seedStarterSession();
    const chute = makeNode('parachute');
    const body = tree.components[0]!.children!.find(n => n.type === 'bodytube')!;
    const config = { id: 'unnamed', name: null, isDefault: true, motors: { [mount]: c6 },
      deployments: { [chute.id!]: { deployEvent: 'launch', deployAltitude: 200, deployDelay: 0 } } };
    await seedStarterSession({ edit: () => addChild(tree, body.id!, chute),
      over: { savedConfigs: [config], activeConfigId: config.id, configLayers: 1 } });
    const host = await mountApp();
    await act(async () => heroSchematic!.onSelect!(chute.id!));
    const label = () => host.querySelector('.design-props .design-flight-setting')!.textContent!;
    expect(label()).toContain(savedConfigLabel(config, heroSchematic!.tree));
    const oldLabel = savedConfigLabel(config, heroSchematic!.tree);
    await act(async () => heroSchematic!.onPatchNode!(mount, { cluster: '3-ring' }));
    const newLabel = savedConfigLabel(config, heroSchematic!.tree);
    expect(newLabel).not.toBe(oldLabel);
    expect(label()).toContain(newLabel);
    expect(label()).not.toContain(oldLabel);
  }, 30000);

  const walks = () => ({
    nodes: vi.mocked(findNode).mock.calls.length,
    nozzles: vi.mocked(nozzleStages).mock.calls.length,
    mounts: vi.mocked(motorMounts).mock.calls.length,
    ignition: vi.mocked(hasIgnitionSourceStage).mock.calls.length,
    recovery: vi.mocked(zeroDelayRecoveryAdvice).mock.calls.length,
    guides: vi.mocked(hasLaunchGuides).mock.calls.length,
    copies: vi.mocked(mountMotorCount).mock.calls.length,
    parallel: vi.mocked(hasParallelStage).mock.calls.length,
  });

  it.each([false, true])('reuses nozzle lists and radial-layout scans across Motors roll changes (saved configuration %s)', async saved => {
    const { mount, c6 } = await seedStarterSession({ edit: t => podTree(t) });
    const session = JSON.parse(localStorage.getItem(SESSION_KEY)!);
    session.mountMotors[mount] = { ...c6, spec: { ...c6.spec, ejectionDelay: 0 } };
    if (saved) {
      session.savedConfigs = [{ id: 'roll-config', name: null, isDefault: true, motors: session.mountMotors }];
      session.activeConfigId = 'roll-config';
    }
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await settle(50);
    const before = walks();
    for (const n of Object.values(before)) expect(n).toBeGreaterThan(0);
    // Observe the local recursive predicate without replacing its answer.
    const some = Array.prototype.some;
    let radialScans = 0;
    const scan = vi.spyOn(Array.prototype, 'some').mockImplementation(function (this: unknown[], predicate, thisArg) {
      if (String(predicate).includes('hasRadial')) radialScans++;
      return some.call(this, predicate, thisArg);
    });
    try {
      for (const angle of [30, 60]) {
        await act(async () => latestSchematic!.onRoll!(angle));
        expect(latestSchematic!.roll).toBe(angle);
      }
      expect.soft(walks()).toEqual(before);
      expect.soft(radialScans).toBe(0);
    } finally { scan.mockRestore(); }
    expect(host.querySelector('.motors-schematic')!.textContent).toContain('cluster / pod layout');
    // A new components array must refresh both the lists and the caption.
    await act(async () => latestSchematic!.onPatchNode!(latestSchematic!.tree.components[0]!.id!,
      { children: defaultTree().components[0]!.children }));
    expect(walks().nozzles).toBeGreaterThan(before.nozzles);
    expect(host.querySelector('.motors-schematic')!.textContent).toContain('fin count and clocking');
  }, 30000);

  it('reuses refused-motor names on roll changes and refreshes renamed mounts', async () => {
    const { mount } = await seedStarterSession();
    const originalBuild = (await vi.importActual<typeof import('./services/buildDesign.js')>('./services/buildDesign.js')).buildDesign;
    vi.mocked(buildDesign).mockImplementation((...args) => {
      const built = originalBuild(...args);
      return { ...built, motorFailures: [{ mountId: mount, text: 'Kernel refused this motor (test)' }] };
    });
    try {
      const host = await mountApp();
      expect(heroSchematic!.exportData!.omittedMotors).toHaveLength(1);
      await openTab(host, 'Motors & Configuration');
      await settle(50);
      const before = walks().nodes;
      for (const angle of [30, 60]) await act(async () => latestSchematic!.onRoll!(angle));
      expect(walks().nodes).toBe(before);
      await act(async () => latestSchematic!.onPatchNode!(mount, { name: 'Renamed refused mount' }));
      await openTab(host, 'Design');
      expect(heroSchematic!.exportData!.omittedMotors).toEqual(['Renamed refused mount']);
    } finally { vi.mocked(buildDesign).mockImplementation(originalBuild); }
  }, 30000);

  it('does not walk the tree when a deferred fingerprint lands while Save As is open', async () => {
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    await seedStarterSession({ edit: t => podTree(t), motor: { ...c6, meta: { ...c6.meta, autoDelay: true } } });
    const host = await mountApp();
    let finish!: (buffer: ArrayBuffer) => void;
    const pending = new Promise<ArrayBuffer>(resolve => { finish = resolve; });
    const digest = vi.spyOn(crypto.subtle, 'digest').mockReturnValue(pending);
    try {
      await act(async () => host.querySelector<HTMLButtonElement>('.vitals-launch')!.click());
      await waitFor(() => digest.mock.calls.length > 0, 'fingerprint pending');
      await openTab(host, 'Results');
      expect(runDetails!.run.delayResolution?.mounts[0]?.mode).toBe('auto');
      const order = runDetails!.mountOrder;
      const before = walks();
      await act(async () => {
        button(host, 'Save As / Export').click();
        finish(new Uint8Array(32).fill(3).buffer);
      });
      expect(runDetails!.run.designFingerprint).toBe('fp1:' + '03'.repeat(32));
      expect(runDetails!.mountOrder).toBe(order);
      expect(walks()).toEqual(before);
    } finally {
      digest.mockRestore();
    }
  }, 30000);

  it('does not restart the native RockSim loss preview when the Launch fingerprint lands', async () => {
    const name = 'rocksimTestRocket1.rkt';
    const path = join(dirname(fileURLToPath(import.meta.url)), 'services', '__fixtures__', name);
    const file = new File([new Uint8Array(readFileSync(path))], name);
    const host = await mountApp();
    const input = host.querySelector<HTMLInputElement>('input[type=file][accept=".ork,.rkt,.CDX1"]')!;
    const preview = vi.spyOn(formatLoss, 'checkFormatLossOf');
    let finish!: (buffer: ArrayBuffer) => void;
    const pending = new Promise<ArrayBuffer>(resolve => { finish = resolve; });
    const digest = vi.spyOn(crypto.subtle, 'digest').mockReturnValue(pending);
    try {
      await waitFor(starterStored, 'starter saved');
      await act(async () => {
        Object.defineProperty(input, 'files', { configurable: true, value: [file] });
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const launch = host.querySelector<HTMLButtonElement>('.vitals-launch')!;
      await waitFor(() => preview.mock.calls.some(([format]) => format === 'rkt') && !launch.disabled, 'open RockSim preview and Launch');
      const beforeLaunch = preview.mock.calls.length;
      await act(async () => launch.click());
      await waitFor(() => digest.mock.calls.length === 1 && preview.mock.calls.length > beforeLaunch, 'pending fingerprint after the post-flight preview');
      await openTab(host, 'Results');
      const before = walks();
      const previews = preview.mock.calls.length;
      await act(async () => finish(new Uint8Array(32).fill(3).buffer));
      expect(runDetails!.run.designFingerprint).toBe('fp1:' + '03'.repeat(32));
      await settle(600);
      expect(preview.mock.calls).toHaveLength(previews);
      expect(walks()).toEqual(before);
    } finally {
      preview.mockRestore();
      digest.mockRestore();
    }
  }, 30000);

  it('reuses mount order on unrelated Results renders, with and without series', async () => {
    const { tree } = await seedStarterSession({ edit: t => podTree(t) });
    const expectedOrder = motorMounts(tree).map(m => m.id!);
    const host = await mountApp();
    await act(async () => host.querySelector<HTMLButtonElement>('.vitals-launch')!.click());
    await waitFor(() => host.textContent!.includes('Launch report'), 'launch report');
    for (const reload of [false, true]) {
      let current = host;
      if (reload) {
        const run = runDetails!.run;
        await unmountAll();
        runDetails = null;
        const load = vi.spyOn(simStore, 'loadRuns').mockReturnValueOnce([run]);
        try { current = await mountApp(); } finally { load.mockRestore(); }
      }
      await openTab(current, 'Results');
      if (reload) {
        const history = [...current.querySelectorAll('h2')].find(h => h.textContent?.startsWith('Saved simulations'))!.closest<HTMLElement>('.panel')!;
        await act(async () => button(history, 'Show').click());
        await act(async () => history.querySelector<HTMLTableRowElement>('tr.motor-row')!.click());
      }
      expect(runDetails!.hasSeries ?? false).toBe(!reload);
      expect(runDetails!.mountOrder).toEqual(expectedOrder);
      const order = runDetails!.mountOrder;
      const before = walks().mounts;
      await act(async () => button(current, 'Save As / Export').click());
      expect(walks().mounts).toBe(before);
      expect(runDetails!.mountOrder).toBe(order);
    }
  }, 30000);
});

/**
 * THE ROCKET NAME IS NOT PHYSICS (audit 2026-09-22, row 513). The name field
 * does `setTree({ ...tree, name })` on every keystroke — a fresh `tree` around
 * the SAME components array — so a memo keyed on the whole tree re-ran per
 * character for a field that cannot change its answer. f5a4993 narrowed four
 * of the nine the 8 September audit named; these are the other five (the
 * allowance lookup, the pin check beside it, the notice list, the mount-size
 * chips and the provenance key — whose new identity also re-ran the saved-run
 * matching behind it). Those five, and only those: a few other memos still key
 * on the whole tree (`stageMotorLoadout`, the two primary-mount lookups,
 * `quickPicksOffered` — the last reads the name) and are not claimed here.
 */
describe('a keystroke in the Rocket name re-runs none of the five memos row 513 narrowed', () => {
  const spies = () => ({
    allowance: vi.mocked(findAllowance).mock.calls.length,
    pinCheck: vi.mocked(solePinnedStage).mock.calls.length,
    notices: vi.mocked(nozzleOversize).mock.calls.length,
    provenance: vi.mocked(designMatchKeyOf).mock.calls.length,
    mountSizes: vi.mocked(classLabel).mock.calls.length,
  });

  it.each(['single', 'double'])('S2-1/S3b-b8 reuses the assigned-copy count for Drag analysis (%s)', async cluster => {
    await seedStarterSession({ edit: tree => updateNode(tree, motorMounts(tree)[0]!.id!, { cluster }) });
    const drag = vi.spyOn(dragPanel, 'DragPanel');
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await settle(50);
    expect(drag.mock.lastCall?.[0].multipleMotors).toBe(cluster === 'double');
    const before = vi.mocked(mountMotorCount).mock.calls.length;
    expect(before).toBeGreaterThan(0);
    await act(async () => button(host, 'Save As / Export').click());
    expect(vi.mocked(mountMotorCount).mock.calls.length).toBe(before);
    await act(async () => button(host, 'Save As / Export').click());
    expect(vi.mocked(mountMotorCount).mock.calls.length).toBe(before);
  }, 30000);

  it('reuses flight export assembly for name and notes edits with 500 stored runs', async () => {
    await seedStarterSession();
    const runs = Array.from({ length: 500 }, (_, i) => ({ id: `old-${i}`, flightConfigId: 'A', designKey: 'old', motorDataKeys: {} } as unknown as SimRun));
    vi.spyOn(simStore, 'loadRuns').mockReturnValueOnce(runs);
    const host = await mountApp(); await settle(50);
    const count = vi.mocked(flightExportInput).mock.calls.length;
    expect(count).toBeGreaterThan(0);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Renamed');
    const notes = host.querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(notes, 'Flight notes');
      notes.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(vi.mocked(flightExportInput).mock.calls.length).toBe(count);
  }, 30000);

  it('renames on screen, and runs each of them again only when the design itself changes', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await settle(50);
    const before = spies();
    // Each spy stands for a memo that DID run at mount — else a zero proves nothing.
    for (const [memo, n] of Object.entries(before)) expect(n, memo).toBeGreaterThan(0);

    const name = host.querySelector<HTMLInputElement>('#rocket-name')!;
    await type(name, 'Renamed rocket');
    await type(name, 'Renamed rocket 2');
    await settle(50);
    // The rename reached the screen — the app re-rendered around it…
    expect(host.querySelector('.vitals-item-name .vitals-value')?.textContent).toBe('Renamed rocket 2');
    // …and none of the five memos ran for it.
    expect(spies()).toEqual(before);

    // The control: new components run every one of them again. ✕ New, then
    // Undo — the empty design has no mount for the size chips to size, and the
    // undone starter rocket does.
    await act(async () => { button(host, '✕ New').click(); });
    await act(async () => { button(host, 'Discard & start new').click(); });
    await settle(50);
    await act(async () => { button(host, '↩ Undo').click(); });
    await settle(50);
    expect(host.querySelector('.mount-size-chip')).not.toBeNull(); // the starter's mount is back
    const after = spies();
    for (const memo of Object.keys(before) as (keyof typeof before)[]) {
      expect(after[memo], memo).toBeGreaterThan(before[memo]);
    }
  }, 30000);
});

/** The notice bar App renders into (NoticeBar's own element). */
const noticeBar = (): HTMLElement | null => document.querySelector<HTMLElement>('.notice-bar');

describe('flight configuration panel visibility', () => {
  it.each([[0, false], [0, true], [1, false], [2, true]] as const)(
    '%i configurations, loaded motor %s: first full-width row including empty state', async (count, hasMotor) => {
      const tree = defaultTree();
      const mount = motorMounts(tree)[0]!.id!;
      const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
      localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, launch: DEFAULT_CONDITIONS,
        mountMotors: hasMotor ? { [mount]: c6 } : {}, activeConfigId: null,
        // Named: a lone unnamed motorless configuration is a v0.159 phantom
        // that restore drops (sessionRestore), which is not what this pins.
        savedConfigs: Array.from({ length: count }, (_, i) => ({ id: String(i), name: `Config ${i}`, isDefault: false, motors: {} })),
        appVersion: APP_VERSION, savedAt: Date.now() }));
      const host = await mountApp();
      await act(async () => { button(host, 'Motors & Configuration').click(); });
      const panel = host.querySelector('.config-panel');
      expect(panel).not.toBeNull();
      expect(panel!.parentElement!.firstElementChild).toBe(panel);
    }, 30000);
});

/**
 * A stored session holding the starter rocket (`edit` applied to it) with the
 * supplied motor or the starter C6-5 on its mount, written as the autosave
 * writes one. `over` can replace the loadout or any other session field.
 */
async function seedStarterSession(
  { edit = (t) => t, over = {}, motor }: {
    edit?: (t: RocketTree) => RocketTree;
    over?: Record<string, unknown> & { mountMotors?: Record<string, MountMotor> };
    motor?: MountMotor;
  } = {},
): Promise<{ tree: RocketTree; mount: string; c6: MountMotor }> {
  const tree = edit(defaultTree());
  const mount = motorMounts(tree)[0]!.id!;
  const c6 = motor ?? over.mountMotors?.[mount] ?? (over.mountMotors
    ? displayFixtureMotor()
    : (await loadCatalogueMotor('Estes', 'C6', 5))!);
  localStorage.setItem(SESSION_KEY, JSON.stringify({
    tree,
    mountMotors: { [mount]: c6 },
    launch: DEFAULT_CONDITIONS,
    appVersion: APP_VERSION,
    savedAt: Date.now(),
    ...over,
  }));
  return { tree, mount, c6 };
}

function displayFixtureMotor(auto = false): MountMotor {
  const motor = testMotor(auto, 5);
  return {
    ...motor,
    meta: { ...motor.meta, motorId: 'fixture-display', manufacturer: 'Fixture' },
    spec: { ...motor.spec, diameter: 0.018, length: 0.07, cgX: 0.035,
      times: [0, 0.1, 1], thrusts: [0, 12, 0], masses: [0.024, 0.021, 0.014] },
  };
}

/**
 * THE STALE-AUTOSAVE NOTICE IS ADVISORY, AND SAYS SO BY STAYING QUIET. It fires
 * for every returning user after every release (the stored appVersion is not
 * this build's), so at `warn` the bar opened itself on most loads — and on a
 * phone that bar covered the tab bar. noticeBarPhoneLift.test.ts held this as
 * a regex over App.tsx; here it is what App actually puts on the bar.
 */
describe('a design restored from an older build', () => {
  it.each(['constructor', 'toString', 'valueOf', '__proto__'])('renders and prints an empty mount with prototype id %s', async id => {
    const seed = await seedStarterSession();
    await seedStarterSession({ edit: () => updateNode(seed.tree, seed.mount, { id }), over: { mountMotors: {} } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    expect(host.querySelector('#cfg-mount-' + id + '-motor')).not.toBeNull();
    await act(async () => { button(host, 'Save As / Export').click(); });
    const print = [...host.querySelectorAll<HTMLButtonElement>('.file-menu button')].find(b => b.textContent?.includes('Print design'))!;
    const printedBefore = vi.mocked(openPrintDocument).mock.calls.length;
    await act(async () => { print.click(); });
    expect(vi.mocked(designPrintHtml).mock.calls.at(-1)![0].motorFailures).toEqual([]);
    expect(vi.mocked(openPrintDocument)).toHaveBeenCalledTimes(printedBefore + 1);
    expect(vi.mocked(openPrintDocument).mock.calls.at(-1)?.[0]).toContain('<!doctype html>');
  });
  it('is named on the notice bar as information, and the bar stays shut for it', async () => {
    await seedStarterSession({ over: { appVersion: '0.001' } });
    await mountApp();
    await settle(50);
    const bar = noticeBar();
    expect(bar?.textContent).toContain('This design was restored from autosave and was read in by an earlier build');
    expect(bar?.className).toContain('notice-info');
    expect(bar?.className).not.toContain('expanded');
  }, 30000);
});

/**
 * A NOZZLE EXIT WIDER THAN THE MOTOR IT COMES OUT OF (2026-09-08). The check and
 * its sentence are services/nozzleCheck.ts's and the notice is
 * services/notices.ts's, each tested there; this is App handing them the design
 * on screen and the motors actually loaded — the wiring nozzleWiring.test.ts
 * held as regexes over App.tsx until the list had a unit of its own.
 */
describe('a nozzle exit wider than the loaded motor', () => {
  it('is a warning on the bar, in the user\'s unit, with no ×', async () => {
    await seedStarterSession({
      edit: (t) => ({
        ...t,
        components: t.components.map((st) => ({ ...st, nozzleExitDiameter: 0.05 }) as ComponentNode),
      }),
    });
    await mountApp();
    await settle(50);
    const bar = noticeBar();
    expect(bar?.className).toContain('expanded');
    const item = [...(bar?.querySelectorAll('.notice-item') ?? [])]
      .find((li) => li.textContent?.includes('the nozzle exit diameter is'));
    expect(item?.textContent).toContain('the nozzle exit diameter is 50 mm (1.969 in), wider than the 18 mm (0.709 in) casing');
    expect(item?.className).toContain('notice-warn');
    expect(item?.querySelector('.notice-dismiss')).toBeNull();
  }, 30000);

  /**
   * The list is a memo, and the motor dimension unit is one of its keys: without it
   * the bar keeps printing millimetres to someone who has just switched to
   * inches. nozzleWiring.test.ts held that key as a string match on the memo's
   * dependency list; this is the switch made where a user makes it (a unit
   * chip on Motors & Configuration) and the bar read back.
   */
  it('follows motor dimensions independently of rocket dimensions when switched', async () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { length: 'in', motorDimensions: 'mm' } }));
    await seedStarterSession({
      edit: (t) => ({
        ...t,
        components: t.components.map((st) => ({ ...st, nozzleExitDiameter: 0.05 }) as ComponentNode),
      }),
    });
    const host = await mountApp();
    await settle(50);
    const initial = [...(noticeBar()?.querySelectorAll('.notice-item') ?? [])]
      .find((li) => li.textContent?.includes('the nozzle exit diameter is'));
    expect(initial?.textContent).toContain('the nozzle exit diameter is 50 mm (1.969 in), wider than the 18 mm (0.709 in) casing');
    await openTab(host, 'Motors & Configuration');
    const unit = host.querySelector<HTMLSelectElement>('select[aria-label="Motor dimensions unit"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(unit, 'in');
      unit.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const item = [...(noticeBar()?.querySelectorAll('.notice-item') ?? [])]
      .find((li) => li.textContent?.includes('the nozzle exit diameter is'));
    expect(item?.textContent).toContain('the nozzle exit diameter is 1.969 in (50 mm), wider than the 0.709 in (18 mm) casing');
  }, 30000);
});

/**
 * PIN THE STAGE, BUT ONLY WHEN THERE IS ONE TO PIN (v0.074). A weighed rocket
 * whose stage carries a whole-contents mass override cannot take a Build
 * allowance — the override swallows it — so the Measured box offers to pin that
 * stage to the scale instead. The measured figures are whole-airframe and the
 * overrides per-stage, so the offer is made only when exactly one stage is
 * pinned: with two, nothing says which should absorb the difference, and the
 * box says so rather than guess. The session is the starter rocket with its
 * stage(s) pinned and the box holding a weighing 20 g over the pinned mass at
 * the computed CG, which puts the solved ballast inside the pinned sustainer.
 */
describe('a weighed rocket whose stage stands in for its own mass', () => {
  it('permits an allowance when the covering CG already matches the solved station', async () => {
    const probe = defaultTree();
    Object.assign(probe.components[0]!, { overrideCGX: 0.3, overrideSubcomponentsCG: true });
    const builtBefore = buildDesign({ tree: probe, assigned: [], kbf: true, supersonic: false,
      measuredDryMassKg: null, primaryMountId: null, currentSetKey: '' }, KERNEL_HANDLES);
    if ('error' in builtBefore) throw new Error(builtBefore.error);
    const measuredMass = builtBefore.info.massEmpty + 0.02;
    await seedStarterSession({ edit: () => probe, over: { measured: { massKg: measuredMass, cgM: 0.3 }, mountMotors: {} } });
    const host = await mountApp();
    await settle(50);
    const add = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => /Add.*Build allowance/.test(b.textContent ?? ''));
    expect(add).toBeDefined();
    await act(async () => { add!.click(); });
    window.dispatchEvent(new Event('pagehide'));
    expect(findAllowance(peekSession()!.tree)).not.toBeNull();
    const built = buildDesign({ tree: peekSession()!.tree, assigned: [], kbf: true, supersonic: false,
      measuredDryMassKg: null, primaryMountId: null, currentSetKey: '' }, KERNEL_HANDLES);
    if ('error' in built) throw new Error(built.error);
    expect(built.info.massEmpty).toBeCloseTo(measuredMass, 10);
    expect(built.info.cgEmpty).toBeCloseTo(0.3, 10);
  });
  it.each(['stage', 'body'])('blocks an allowance under a CG-only %s override', async owner => {
    const probe = defaultTree();
    const node = owner === 'stage' ? probe.components[0]!
      : probe.components[0]!.children!.find(n => n.type === 'bodytube')!;
    node.name = 'Pinned CG'; node['overrideCGX'] = 0.1; node['overrideSubcomponentsCG'] = true;
    const mount = motorMounts(probe)[0]!.id!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const built = buildDesign({ tree: probe, assigned: [[mount, c6]], kbf: true, supersonic: false,
      measuredDryMassKg: null, primaryMountId: mount, currentSetKey: '' }, KERNEL_HANDLES);
    if ('error' in built) throw new Error(built.error);
    const massKg = built.info.massEmpty + 0.02;
    await seedStarterSession({ edit: () => probe, over: { measured: { massKg,
      cgM: (built.info.massEmpty * built.info.cgEmpty + 0.02 * 0.2) / massKg } } });
    const host = await mountApp();
    await settle(50);
    expect(host.textContent).toContain('Pinned CG');
    expect(host.textContent).toContain('CG override');
    expect(host.textContent).toContain('would not move the CG');
    expect([...host.querySelectorAll('button')].some(b => /Add.*Build allowance/.test(b.textContent ?? ''))).toBe(false);
  }, 30000);
  async function pinnedSession(twoStages: boolean): Promise<string> {
    const pin = (st: ComponentNode) =>
      ({ ...st, overrideSubcomponentsMass: true, overrideMass: 0.1 }) as ComponentNode;
    const staged = (t: RocketTree): RocketTree => {
      if (!twoStages) return t;
      const { tree, newId } = addStage(t);
      return addChild(tree, newId, {
        type: 'bodytube', id: 'booster-bt', name: 'Booster tube', length: 0.2, outerRadius: 0.0125,
        thickness: 0.0003,
      } as ComponentNode);
    };
    const probe = ((t: RocketTree) => ({ ...t, components: t.components.map(pin) }))(staged(defaultTree()));
    const mount = motorMounts(probe)[0]!.id!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const built = buildDesign({
      tree: probe, assigned: [[mount, c6]], kbf: true, supersonic: false,
      measuredDryMassKg: null, primaryMountId: mount, currentSetKey: '',
    }, KERNEL_HANDLES);
    if ('error' in built) throw new Error(built.error);
    await seedStarterSession({
      edit: () => probe,
      over: { measured: { massKg: built.info.massEmpty + 0.02, cgM: built.info.cgEmpty } },
    });
    return probe.components[0]!.name!;
  }

  it('offers to pin the one pinned stage to the measured figures', async () => {
    const sustainer = await pinnedSession(false);
    const host = await mountApp();
    await settle(50);
    expect(host.textContent).toContain('stands in for the mass of everything inside it');
    expect(button(host, `Pin “${sustainer}” to my measured mass & CG`)).toBeTruthy();
  }, 30000);

  it('S7b-g2 clears the unresolved launch mark when pinning a measured dry airframe', async () => {
    const sustainer = await pinnedSession(false);
    const saved = JSON.parse(localStorage.getItem(SESSION_KEY)!);
    saved.tree.components[0].overrideIncludesMotor = 'M787';
    localStorage.setItem(SESSION_KEY, JSON.stringify(saved));
    const host = await mountApp();
    await settle(50);
    await act(async () => { button(host, `Pin “${sustainer}” to my measured mass & CG`).click(); });
    window.dispatchEvent(new Event('pagehide'));
    expect(peekSession()!.tree.components[0]!.overrideIncludesMotor).toBeUndefined();
    expect(peekSession()!.tree.components[0]!.overrideMass).toBeCloseTo(saved.measured.massKg, 9);
  }, 30000);

  it('HF2 pins only the bounded restored measured mass', async () => {
    await pinnedSession(false);
    const saved = JSON.parse(localStorage.getItem(SESSION_KEY)!);
    saved.measured.massKg = 1e100;
    saved.measured.cgM = 2000;
    // Isolate the pin write from the solver's separate reachable-ballast gate.
    const solver = vi.spyOn(buildAllowance, 'solveBallast').mockReturnValue({ kind: 'ok', massKg: 0.02, stationM: 0.3 });
    localStorage.setItem(SESSION_KEY, JSON.stringify(saved));
    const host = await mountApp();
    await settle(50);
    await act(async () => { [...host.querySelectorAll('button')].find(b => b.textContent?.startsWith('Pin '))!.click(); });
    window.dispatchEvent(new Event('pagehide'));
    expect(peekSession()!.tree.components[0]!.overrideMass).toBe(1e15);
    expect(peekSession()!.tree.components[0]!.overrideCGX).toBe(1000);
    solver.mockRestore();
  }, 30000);

  it('offers nothing when two stages are pinned, and says why', async () => {
    await pinnedSession(true);
    const host = await mountApp();
    await settle(50);
    expect(host.textContent).toContain('stands in for the mass of everything inside it');
    expect(host.textContent).toContain('this mass override does not cover the whole airframe');
    expect([...host.querySelectorAll('button')].some((b) => b.textContent?.startsWith('Pin “'))).toBe(false);
  }, 30000);
});

/**
 * A PAD MASS CARRIED IN FROM v0.116/v0.117 (the Measured box's third key, before
 * it moved onto the motor's record) is decided after the first build: placed
 * under the motor it was weighed with when the arithmetic accepts it, dropped
 * with the value and the motor named when it refuses. The session is written
 * the way those builds wrote it — the starter rocket, the catalogue C6-5 on its
 * mount, and `measured.padMassKg`.
 */
describe('a v0.117 session\'s weighed pad mass', () => {
  async function legacySession(padOverKg: (dryKg: number, motorKg: number) => number): Promise<string> {
    const probe = defaultTree();
    const mount = motorMounts(probe)[0]!.id!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    // The rocket the kernel flies with no pad mass: what the arithmetic
    // subtracts the pad weight from.
    const bare = buildDesign({
      tree: probe, assigned: [[mount, c6]], kbf: true, supersonic: false,
      measuredDryMassKg: null, primaryMountId: mount, currentSetKey: '',
    }, KERNEL_HANDLES);
    if ('error' in bare) throw new Error(bare.error);
    const motorKg = catalogueMotorMass(probe, [[mount, c6]])!;
    const padMassKg = padOverKg(bare.info.massEmpty, motorKg);
    return (await seedStarterSession({ over: { measured: { massKg: null, cgM: null, padMassKg } } })).mount;
  }

  const storedRecord = (mount: string) => (JSON.parse(localStorage.getItem(SESSION_KEY)!) as {
    mountMotors: Record<string, { padMassKg?: number; padMassWeighedWith?: string }>;
  }).mountMotors[mount]!;

  it('S7b-7 r2 shows the built loaded mass in the pad receipt, including derived hardware', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const fixture = testMotor(false, 5);
    const motor = { ...fixture, spec: { ...fixture.spec, diameter: 0.018, length: 0.07, cgX: 0.035 } };
    const bare = buildDesign({
      tree, assigned: [[mount, motor]], kbf: true, supersonic: false,
      measuredDryMassKg: null, primaryMountId: mount, currentSetKey: '',
    }, KERNEL_HANDLES);
    if ('error' in bare) throw new Error(bare.error);
    const measuredKg = bare.info.massEmpty + 0.06;
    const hardwareKg = 0.02;
    const padMassKg = measuredKg + catalogueMotorMass(tree, [[mount, motor]])! + hardwareKg;
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree,
      mountMotors: { [mount]: { ...motor, padMassKg, padMassWeighedWith: padMassSetKey(tree, { [mount]: motor }) } },
      measured: { massKg: measuredKg, cgM: null },
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
    }));
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const flown = noticeQuantity('mass', bare.info.mass + hardwareKg, INITIAL_UNITS, { against: padMassKg });
    expect(host.querySelector(`#pad-mass-${mount}-line`)?.textContent).toContain(`The next Launch uses ${flown} on the pad.`);
  }, 30_000);

  it.each([
    ['0123456789abcdef01234567', 'unknown motor'],
    ['ex:missing-round2', 'experimental motor (no longer in your library)'],
  ])('Round 2 describes a stale weighing identity %s without presenting its id as a motor name', async (identity, expected) => {
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const tree = defaultTree();
    const id = motorMounts(tree)[0]!.id!;
    await seedStarterSession({ edit: () => tree, over: { mountMotors: {
      [id]: { ...c6, padMassKg: 0.25, padMassWeighedWith: JSON.stringify([[id, identity, 1]]) },
    } } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    expect(host.textContent).toContain(`weighed with ${expected}`);
    expect(host.textContent).not.toContain(`weighed with ${identity} on`);
  }, 30_000);

  it('Dec21:S5a-g3 distinguishes shipped suffix weighed evidence from the current base motor', async () => {
    if (!catalogueSuffixPair) throw new Error('Weighed motor evidence requires a shipped same-maker base and suffix pair.');
    const [base, suffixed] = catalogueSuffixPair;
    const mm = testMotor(false, 5);
    const tree = defaultTree();
    const id = motorMounts(tree)[0]!.id!;
    findNode(tree, id)!.name = 'Booster MMT';
    const current = { ...mm, spec: { ...mm.spec, designation: base.designation },
      meta: { ...mm.meta, manufacturer: base.manufacturerAbbrev, motorId: base.motorId } };
    await seedStarterSession({ edit: () => tree, over: { mountMotors: {
      [id]: { ...current, padMassKg: 0.25, padMassWeighedWith: JSON.stringify([[id, `${suffixed.manufacturerAbbrev}/${suffixed.designation}`, 1]]) },
    } } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    expect(host.textContent).toContain(`weighed with ${suffixed.designation} on Booster MMT, which now has ${base.designation}`);
  }, 30_000);

  it('is placed under the motor it was weighed with, re-keyed to the set, and the bar says where', async () => {
    const mount = await legacySession((dry, motor) => dry + motor + 0.005);
    await mountApp();
    await settle(600);
    window.dispatchEvent(new Event('pagehide'));
    const rec = storedRecord(mount);
    expect(rec.padMassKg).toBeGreaterThan(0);
    expect(rec.padMassWeighedWith).not.toBe('legacy');
    expect(rec.padMassWeighedWith).toContain('C6');
    const bar = noticeBar();
    expect(bar?.textContent).toContain(
      'The weighed pad mass you entered in the Measured mass & CG box');
    expect(bar?.className).toContain('notice-info');
  }, 30000);

  it('is dropped, value and motor named, when it is lighter than the rocket and that motor', async () => {
    const mount = await legacySession(() => 0.001);
    await mountApp();
    await settle(600);
    window.dispatchEvent(new Event('pagehide'));
    const rec = storedRecord(mount);
    expect('padMassKg' in rec).toBe(false);
    expect('padMassWeighedWith' in rec).toBe(false);
    const bar = noticeBar();
    // A warning opens the bar, so the whole sentence is on screen.
    expect(bar?.className).toContain('expanded');
    expect(bar?.textContent).toContain('was not kept: it is lighter than the dry rocket plus the catalogue C6-5,');
  }, 30000);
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
 * A WEIGHING SAVED ON A POD'S RECORD MOVES TO THE CORE'S, AND SAYS SO (audit
 * 2026-09-22, row 356). A session saved with a pod motor picked before the
 * core's has its pad mass on the record that has just stopped being primary;
 * the restore moves it (treeModel.padMassOntoRankedPrimary) and the notice bar
 * says where, so the value is not seen to jump cards unexplained.
 * primaryMount.test.ts checked App's half as a regex for the ref it read.
 */
describe('a session\'s pad mass saved under a pod picked first', () => {
  it('is moved onto the core motor\'s record, and the bar names both mounts', async () => {
    const probe = podTree(defaultTree());
    const core = motorMounts(probe).find((m) => m.id !== 'pod-mmt')!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    await seedStarterSession({
      edit: () => probe,
      over: {
        // The pod's record FIRST: the tie-break that named it primary before row 356.
        mountMotors: { 'pod-mmt': { ...c6, padMassKg: 0.25, padMassWeighedWith: 'weighed-set' }, [core.id!]: c6 },
      },
    });
    await mountApp();
    await settle(50);
    expect(noticeBar()?.textContent).toContain(
      `now sits under C6-5 on ${core.name}, not under C6-5 on Pod MMT:`);
    window.dispatchEvent(new Event('pagehide'));
    const stored = (JSON.parse(localStorage.getItem(SESSION_KEY)!) as {
      mountMotors: Record<string, { padMassKg?: number }>;
    }).mountMotors;
    expect(stored[core.id!]?.padMassKg).toBe(0.25);
    expect('padMassKg' in stored['pod-mmt']!).toBe(false);
  }, 30000);

  /**
   * And in every stored flight configuration, or applying one saved with the
   * pod picked first would orphan the weighing again (App's savedConfigs
   * restore). primaryMount.test.ts held both of App's calls as string matches.
   * Here only configuration B — not the one on screen — carries it on the pod.
   */
  it('is moved in a flight configuration that is not the active one, too', async () => {
    const probe = podTree(defaultTree());
    const core = motorMounts(probe).find((m) => m.id !== 'pod-mmt')!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const weighed = { ...c6, padMassKg: 0.25, padMassWeighedWith: 'weighed-set' };
    const onCore = { 'pod-mmt': c6, [core.id!]: weighed };
    await seedStarterSession({
      edit: () => probe,
      over: {
        mountMotors: onCore,
        savedConfigs: [
          { id: 'A', name: 'A', isDefault: true, motors: onCore },
          // The pod's record first, as above.
          { id: 'B', name: 'B', isDefault: false, motors: { 'pod-mmt': weighed, [core.id!]: c6 } },
        ],
        activeConfigId: 'A',
      },
    });
    await mountApp();
    await settle(50);
    window.dispatchEvent(new Event('pagehide'));
    const b = (JSON.parse(localStorage.getItem(SESSION_KEY)!) as {
      savedConfigs: { id: string; motors: Record<string, { padMassKg?: number }> }[];
    }).savedConfigs.find((c) => c.id === 'B')!;
    expect(b.motors[core.id!]?.padMassKg).toBe(0.25);
    expect('padMassKg' in b.motors['pod-mmt']!).toBe(false);
  }, 30000);
});

it('Dec21:S3b-b3 restores the motor pad mass and its original weighed-with key after a refused draft', async () => {
  const padMassKg = 0.234567890123456;
  const padMassWeighedWith = 'original-weighed-set';
  const { mount } = await seedStarterSession({ motor: { ...displayFixtureMotor(), padMassKg, padMassWeighedWith } });
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  const field = host.querySelector<HTMLInputElement>(`input[id="pad-mass-${mount}"]`)!;
  await act(async () => field.focus());
  await type(field, '0');
  window.dispatchEvent(new Event('pagehide'));
  expect(peekSession()!.mountMotors![mount]!.padMassKg).toBeUndefined();
  await type(field, '-');
  await act(async () => field.blur());
  window.dispatchEvent(new Event('pagehide'));
  expect(peekSession()!.mountMotors![mount]).toMatchObject({ padMassKg, padMassWeighedWith });
});

/**
 * THE AUTO DELAY BOX IS ON EVERY MOUNT'S CARD (v0.144). Each mount's Auto
 * delay is its own carrier branch's (autoDelaySolver), so every loaded mount's
 * card shows the working "auto (optimal)" box (treeModel.autoDelayBox, tested
 * in primaryMount.test.ts). From audit 2026-09-22 row 356 until then,
 * flightRunner wrote the rounded optimum onto the primary mount alone, so the
 * working box was that card's, and any other card whose motor carried the flag
 * got a box saying it applied to the top motor only. primaryMount.test.ts held
 * App's call as a string match.
 */
it('identifies a clustered motor with a blank restored label in All stats', async () => {
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!;
  mount['cluster'] = '4-ring';
  const motor = testMotor(false, 5);
  motor.label = ' ';
  motor.meta.label = ' ';
  motor.spec = { ...motor.spec, diameter: 0.018, length: 0.07, cgX: 0.035 };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [mount.id!]: motor },
    launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
  const host = await mountApp();
  await waitFor(() => !!host.querySelector('.stats-drawer, .stats-drawer-chip'), 'All stats');
  const chip = host.querySelector<HTMLButtonElement>('.stats-drawer-chip');
  if (chip) act(() => chip.click());
  expect(host.querySelector('.stats-drawer')?.textContent).toContain('4× Unknown motor');
});

it('S13a-12-1 explains the +3 on a single four-motor mount in the Flight tooltip', async () => {
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!;
  mount['cluster'] = '4-ring';
  const motor = testMotor(false, 5);
  motor.spec = { ...motor.spec, diameter: 0.018, length: 0.07, cgX: 0.035 };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [mount.id!]: motor },
    launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
  const host = await mountApp();
  const flight = host.querySelector('.vitals-item-flight')!;
  expect(flight.querySelector('.vitals-motor-count')?.textContent?.trim()).toBe('+3');
  expect(flight.getAttribute('title')).toContain(`×4 ${motor.spec.designation}`);
  await openTab(host, 'Fly');
  const flyMotor = host.querySelector('.fly-motor')!;
  expect(flyMotor.querySelector('.fly-motor-name')?.textContent).toContain('+3');
  expect(flyMotor.getAttribute('title')).toBe(flight.getAttribute('title'));
});

describe('the Auto delay box on a motor card', () => {
  it.each(['never', 'burnout', 'ejectioncharge'] as const)('S3a-3 shows the provisional setting after launching with %s', async event => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const other = 'unlit-outboard';
    const node = findNode(tree, mount)!;
    const parent = tree.components[0]!.children!.find(n => n.children?.some(c => c.id === mount))!;
    parent.children!.push({ ...node, id: other, name: 'Unlit outboard' });
    const motor = testMotor(false, 5);
    const lit = { ...motor, spec: { ...motor.spec, diameter: 0.018, length: 0.07, cgX: 0.035 } };
    const unlit = { ...lit, meta: { ...lit.meta, autoDelay: true }, ignition: { event, delay: 0 } };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [mount]: lit, [other]: unlit },
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
    const host = await mountApp();
    await act(async () => { button(host, 'Launch').click(); });
    await waitFor(() => host.textContent!.includes('Launch report'), 'flight with the unlit mount');
    const flown = simStore.loadRuns()[0]!;
    expect(flown.delayResolution?.mounts.find(m => m.mountId === other)?.mode).toBe('manual');
    expect(runMatchesDesign(flown, vi.mocked(designMatchKeyOf).mock.results.at(-1)!.value)).toBe(true);
    await openTab(host, 'Motors & Configuration');
    const card = host.querySelector('#cfg-mount-' + other + '-motor')!.closest('.mount-card');
    expect(card?.textContent).toContain('Auto is inactive because this motor cannot ignite. The provisional delay is 5 s.');
    expect(card?.textContent).not.toContain('Auto delay not yet calculated');
  }, 30000);

  it.each(['constructor', 'toString', '__proto__'])('does not invent a cleared nozzle or previous delay for restored ID %s', async id => {
    const base = defaultTree();
    const mount = motorMounts(base)[0]!;
    const tree = updateNode(base, mount.id!, { id });
    tree.components[0]!.id = id + '-stage';
    const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const auto = { ...motor, meta: { ...motor.meta, autoDelay: true } };
    await seedStarterSession({ edit: () => tree, over: { mountMotors: { [id]: auto } } });
    await mountApp();
    const key = vi.mocked(designMatchKeyOf).mock.results.at(-1)!.value;
    await unmountAll();
    const run = { id: 'unflown-mount', designKey: key.designKey, motorDataKeys: {},
      delayResolution: testResolution([[id, auto]], [5]) } as unknown as SimRun;
    const load = vi.spyOn(simStore, 'loadRuns').mockReturnValueOnce([run]);
    try {
      const host = await mountApp();
      await openTab(host, 'Motors & Configuration');
      expect(host.querySelector('.mount-card')!.textContent).not.toContain('Previous flight: Auto flew');
      expect(host.querySelector('[data-nozzle="cleared"]')).toBeNull();
    } finally { load.mockRestore(); }
  }, 30000);

  it.each(['constructor', 'toString', '__proto__'])('does not invent a cleared nozzle for restored stage %s', async id => {
    const tree = defaultTree(); tree.components[0]!.id = id;
    await seedStarterSession({ edit: () => tree });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    expect(host.querySelector('[data-nozzle="cleared"]')).toBeNull();
  }, 30000);

  it('announces stale Results in an established freshness region', async () => {
    await seedStarterSession();
    const host = await mountApp();
    await act(async () => { host.querySelector<HTMLButtonElement>('.vitals-launch')!.click(); });
    await waitFor(() => host.textContent!.includes('Launch report'), 'launch report');
    await openTab(host, 'Results');
    const before = [...host.querySelectorAll('[role="status"]')];
    const hiddenBefore = new Map(before.map(region => [region, region.classList.contains('sr-only')]));
    const aero = host.querySelector<HTMLSelectElement>('[aria-label="Aerodynamics model (this session)"]')!;
    await act(async () => { aero.value = 'supersonic'; aero.dispatchEvent(new Event('change', { bubbles: true })); });
    const model = [...host.querySelectorAll('.file-note-warn')].find(n => n.textContent?.includes('model now selected'));
    const region = model!.closest('[role="status"]')!;
    expect(hiddenBefore.get(region)).toBe(true);
    expect(region.classList.contains('sr-only')).toBe(false);
    expect(model).toBeDefined();
    expect(before).toContain(model!.closest('[role="status"]'));
  }, 30000);
  it('renders the motor card with null motorDataKeys even when load validation is bypassed', async () => {
    await seedStarterSession();
    await mountApp();
    const key = vi.mocked(designMatchKeyOf).mock.results.at(-1)!.value;
    await unmountAll();
    // Same design, but no current motor-set stamp: exercise the previous-flight fallback.
    const run = { id: 'corrupt-map', designKey: key.designKey, motorDataKeys: null } as unknown as SimRun;
    const load = vi.spyOn(simStore, 'loadRuns').mockReturnValueOnce([run]);
    try {
      const host = await mountApp();
      await openTab(host, 'Motors & Configuration');
      const card = host.querySelector('.mount-card');
      expect(card).not.toBeNull();
      expect(card!.textContent).toContain('C6');
      expect(card!.querySelector('select[aria-label^="Ejection delay"]')).not.toBeNull();
    } finally {
      load.mockRestore();
    }
  }, 30000);

  it('is "auto (optimal)" on the core\'s card and "auto (optimal)" on the pods\'', async () => {
    const probe = podTree(defaultTree());
    const core = motorMounts(probe).find((m) => m.id !== 'pod-mmt')!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const auto = { ...c6, meta: { ...c6.meta, autoDelay: true } };
    await seedStarterSession({ edit: () => probe, over: { mountMotors: { 'pod-mmt': auto, [core.id!]: auto } } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await settle(50);
    const box = (mountName: string) => [...host.querySelectorAll('.mount-card')]
      .find((c) => c.querySelector('.mount-card-title')?.firstChild?.textContent === mountName)
      ?.querySelector('input[type="checkbox"]:checked')?.parentElement?.textContent?.trim();
    // The ticked box on each card — "plugged" is the other checkbox, unticked here.
    expect(box(core.name!)).toBe('auto (optimal)');
    expect(box('Pod MMT')).toBe('auto (optimal)');
  }, 30000);
});

/**
 * THE MOTOR CARD'S DELAY WRITERS (audit 2026-09-30, item 20). Typing a delay,
 * the plugged box and the auto box each rewrite three things on the mount's
 * motor — its delay, its Auto flag and its label, whose "(auto delay)" the
 * pad-mass line and the batch note read — and no test drove any of them: the
 * case above only reads which box is ticked. Driven here as a user does, and
 * read back from the autosave, which is what a reload restores. Each writer's
 * rules are services/mountDelayEdits.test.ts's.
 */
describe('the delay writers on a motor card', () => {
  it('Auto on, a typed delay, plugged, unplugged, then Auto on and off again', async () => {
    const { mount, c6 } = await seedStarterSession();
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await settle(50);
    const card = host.querySelector<HTMLElement>('.mount-card')!;
    const tick = (text: string) => act(async () => {
      [...card.querySelectorAll('label')].find((l) => l.textContent?.trim() === text)!
        .querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    });
    /** The mount's motor as the autosave holds it: delay, Auto flag, label. */
    const stored = () => {
      window.dispatchEvent(new Event('pagehide')); // closes the debounce
      const mm = peekSession()!.mountMotors![mount]!;
      return [mm.spec.ejectionDelay, mm.meta.autoDelay === true, mm.label];
    };
    expect(stored()).toEqual([5, false, 'C6-5']);
    await tick('auto (optimal)');
    expect(stored()).toEqual([5, true, 'C6 (auto delay)']);
    // A typed delay overrides Auto.
    const delay = card.querySelector<HTMLSelectElement>('select[aria-label^="Ejection delay"]')!;
    await act(async () => { delay.value = 'custom'; delay.dispatchEvent(new Event('change', { bubbles: true })); });
    await type(card.querySelector<HTMLInputElement>('input[aria-label^="Custom delay (s)"]')!, '3');
    expect(stored()).toEqual([3, false, 'C6-3']);
    await tick('plugged');
    expect(stored()).toEqual([Infinity, false, 'C6 (Custom simulation, plugged)']);
    // Unplugged: the longest delay the motor is sold with, not the 3 s it had.
    const longest = Math.max(...(c6.meta.availableDelays ?? []).filter(Number.isFinite));
    expect(longest).toBeGreaterThan(3);
    await tick('plugged');
    expect(stored()).toEqual([longest, false, `C6-${longest}`]);
    await tick('auto (optimal)');
    expect(stored()).toEqual([longest, true, 'C6 (auto delay)']);
    await tick('auto (optimal)');
    expect(stored()).toEqual([longest, false, `C6-${longest}`]);
  }, 30000);
});

/**
 * A MOTOR CARD'S DELAY BOXES NAME THEIR MOUNT AS THE CARD DOES (audit
 * 2026-09-30). The ejection- and ignition-delay boxes were named
 * `${m.name ?? m.id}`: on a mount with no name a screen reader heard its
 * internal id ("c4"), and on one with no id either it heard "undefined". A
 * nested part arrives with neither from a stored session or a share link
 * written without them: normalizeTree mints ids for stages only. Its motor
 * then sits under the key App itself reads it by, mountMotors[m.id!], which is
 * "undefined" (the seed below stores it there the same way). The card's
 * heading, its ✕ and its Max motor length box already said "Motor mount".
 */
describe('the delay boxes on a motor card', () => {
  it.each([true, false])('shows a checked factory-plugged motor safely with legacy Auto=%s', async autoDelay => {
    const tree = defaultTree();
    const id = motorMounts(tree)[0]!.id!;
    const { spec, ignition } = testMotor(true, 8);
    const row = { ...labelMotor('E6-RCT', 'AeroTech', 'plugged-card-fixture'), delays: '4,6,8,P' };
    const motor = motorMatch.mountMotorFromDb(row, { ...spec, designation: row.designation }, 8, ignition,
      { autoDelay, availableDelays: [4, 6, 8] });
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [id]: motor },
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const card = host.querySelector<HTMLElement>(`#cfg-mount-${id}`)!;
    const picker = card.querySelector<HTMLSelectElement>(`select#ejection-delay-${id}`)!;
    expect(Array.from(picker.options, option => option.value)).toEqual(autoDelay ? ['Infinity'] : ['Infinity', 'custom']);
    expect(picker.value).toBe(autoDelay ? 'Infinity' : 'custom');
    if (!autoDelay) expect(picker.selectedOptions[0]).toMatchObject({ text: 'Custom (simulation), 8 s', disabled: true });
    expect(card.querySelector(`input#ejection-delay-${id}, input[aria-label^="Custom delay (s)"]`)).toBeNull();
    const plugged = [...card.querySelectorAll('label')].find(label => label.textContent?.trim() === 'plugged')!;
    expect(plugged.querySelector('input')).toMatchObject({ checked: autoDelay, disabled: autoDelay });
  });

  it('labels a non-finite factory-plugged delay as Unknown delay', async () => {
    const host = await mountApp(<FixedMotorDelayPicker id="bad-delay" name="Motor mount" delay={NaN} autoDelay={false}
      choices={[{ delay: Infinity, label: 'E6-RCT' }]} allowCustom={false} onDelay={vi.fn()} />);
    expect(host.querySelector('select')?.selectedOptions[0]).toMatchObject({ text: 'Unknown delay', disabled: true });
    expect(host.querySelector('input')).toBeNull();
  });

  it('lets a G80T Custom edit continue past a named delay and shows plugged without an editor', async () => {
    const tree = defaultTree();
    const id = motorMounts(tree)[0]!.id!;
    const { spec, ignition } = testMotor(true, 14);
    const row = { ...labelMotor('G80T', 'AeroTech', 'g80t-card-fixture'), delays: '6,7,8,9,10,11,12,13,14' };
    const motor = motorMatch.mountMotorFromDb(row, { ...spec, designation: row.designation }, 14, ignition, { autoDelay: true });
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [id]: motor },
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const card = host.querySelector<HTMLElement>(`#cfg-mount-${id}`)!;
    const picker = card.querySelector<HTMLSelectElement>(`select#ejection-delay-${id}`)!;
    const editor = () => card.querySelector<HTMLInputElement>('input[aria-label^="Custom delay (s)"]');
    await act(async () => { picker.value = 'custom'; picker.dispatchEvent(new Event('change', { bubbles: true })); });
    const field = editor()!;
    await act(async () => { field.focus(); });
    for (const prefix of ['9', '9.', '9.5']) {
      await type(field, prefix);
      expect(editor()).toBe(field);
      expect(field.value).toBe(prefix);
    }
    await act(async () => { field.blur(); });
    expect(picker.value).toBe('custom');
    expect(editor()?.value).toBe('9.5');
    window.dispatchEvent(new Event('pagehide'));
    expect(peekSession()!.mountMotors![id]!.spec.ejectionDelay).toBe(9.5);

    const plugged = [...card.querySelectorAll('label')].find(label => label.textContent?.trim() === 'plugged')!
      .querySelector<HTMLInputElement>('input')!;
    await act(async () => { plugged.click(); });
    expect(plugged.checked).toBe(true);
    expect(picker.selectedOptions[0]?.text).toBe('Plugged — no ejection charge');
    expect(editor()).toBeNull();
  });

  it.each([
    { named: true, auto: true }, { named: true, auto: false }, { named: false, auto: false },
  ])('Dec21:S3b-b2/b3 restores refused delay and retires the notice (named $named, Auto $auto)', async ({ named, auto }) => {
    const tree = defaultTree();
    const id = motorMounts(tree)[0]!.id!;
    const { spec, ignition } = testMotor(auto, 6);
    const row = named
      ? { ...labelMotor('G80T', 'AeroTech', 'g80t-refused-delay'), delays: '6,7,8,9,10,11,12,13,14' }
      : listedCustomDmsMotor;
    const motor = motorMatch.mountMotorFromDb(row, { ...spec, designation: row.designation }, 6, ignition, { autoDelay: auto });
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [id]: motor },
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const card = host.querySelector<HTMLElement>(`#cfg-mount-${id}`)!;
    const picker = card.querySelector<HTMLSelectElement>(`select#ejection-delay-${id}`);
    const choose = (value: string) => act(async () => {
      picker!.value = value;
      picker!.dispatchEvent(new Event('change', { bubbles: true }));
    });
    if (named && !auto) await choose('6');
    if (named) await choose('custom');
    const field = card.querySelector<HTMLInputElement>(named
      ? '[aria-label^="Custom delay (s)"]' : '[aria-label^="Ejection delay for"]')!;
    const step = (label: string) => act(async () => field.closest('.numfield')!
      .querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click());
    if (!named) { await step('Increment'); await step('Decrement'); }
    await act(async () => field.focus());
    await type(field, '7');
    window.dispatchEvent(new Event('pagehide'));
    expect(peekSession()!.mountMotors![id]!.spec.ejectionDelay).toBe(7);
    await type(field, '75');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    const notice = card.querySelector(`[id="ejection-delay-refused-${id}"][role="status"]`)!;
    expect(notice.textContent).toBe('');
    await act(async () => field.blur());
    window.dispatchEvent(new Event('pagehide'));
    const saved = peekSession()!.mountMotors![id]!;
    expect(saved.spec.ejectionDelay).toBe(6);
    expect(saved.meta.autoDelay).toBe(auto);
    expect(saved.label).toBe(motor.label);
    expect(saved.meta.label).toBe(motor.meta.label);
    expect(notice.textContent).toContain('The previous setting was restored.');
    if (named) expect(picker?.value).toBe(auto ? 'auto' : '6');
    else expect(field.value).toBe('6');
    if (named) await choose('10');
    else await step('Increment');
    expect(notice.textContent).toBe('');
    if (named) await choose('6');
    else await step('Decrement');
    window.dispatchEvent(new Event('pagehide'));
    expect(peekSession()!.mountMotors![id]!.spec.ejectionDelay).toBe(6);
    expect(notice.textContent).toBe('');
  });

  it('Dec21:S1e-b3 filters historical out-of-range prescribed delays on the mount card', async () => {
    const tree = defaultTree();
    const id = motorMounts(tree)[0]!.id!;
    const { spec, ignition } = testMotor(false, 5);
    const row = listedCustomDmsMotor;
    const motor = motorMatch.mountMotorFromDb(row, { ...spec, designation: row.designation }, 5, ignition,
      { availableDelays: [5, 7, 13] });
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [id]: motor },
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const card = host.querySelector<HTMLElement>(`#cfg-mount-${id}`)!;
    expect(card.querySelector(`label[for="ejection-delay-${id}"]`)?.textContent).toContain('prescribed: 7, 13');
    expect(card.querySelector<HTMLInputElement>(`input#ejection-delay-${id}`)?.value).toBe('5');
    expect(card.textContent).toContain('Custom (simulation)');
  });

  it('shows only the documented J615ST-20A steps as prescribed on the mount', async () => {
    const tree = defaultTree();
    const id = motorMounts(tree)[0]!.id!;
    const { spec, ignition } = testMotor(false, 13);
    const row = { ...labelMotor('J615ST-20A', 'AeroTech', 'stepped-card-fixture'), type: 'reload', delays: '4,8,12,20' };
    const motor = motorMatch.mountMotorFromDb(row, { ...spec, designation: row.designation }, 13, ignition);
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [id]: motor },
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const card = host.querySelector<HTMLElement>(`#cfg-mount-${id}`)!;
    const field = card.querySelector<HTMLInputElement>(`input#ejection-delay-${id}`)!;
    const hints = () => [...card.querySelectorAll('.field-hint')].map(hint => hint.textContent);
    expect(card.querySelector(`label[for="ejection-delay-${id}"]`)?.textContent).toContain('prescribed: 12, 14, 16, 18, 20');
    expect(hints()).toEqual(expect.arrayContaining(['Allowed delays: 12, 14, 16, 18, 20 s', 'Custom (simulation)']));
    expect(card.querySelector('input[aria-label="Weighed pad mass with this motor (J615ST)"]')).not.toBeNull();
    await type(field, '14');
    expect(hints()).not.toContain('Custom (simulation)');
  });

  it('labels restored and newly typed out-of-range delays on the mount card', async () => {
    const tree = defaultTree();
    const id = motorMounts(tree)[0]!.id!;
    const { spec, ignition } = testMotor(false, 3);
    const row = { ...labelMotor('H128W', 'AeroTech', 'adjustable-card-fixture'), type: 'reload' as const, delays: '4,6,8,10' };
    const motor = motorMatch.mountMotorFromDb(row, { ...spec, designation: row.designation, diameter: 0.018 }, 3, ignition);
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [id]: motor },
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const card = host.querySelector<HTMLElement>(`#cfg-mount-${id}`)!;
    const field = card.querySelector<HTMLInputElement>(`#ejection-delay-${id}`)!;
    const hint = () => [...card.querySelectorAll('.field-hint')].map(n => n.textContent);
    expect(field.value).toBe('3');
    expect(hint()).toContain('Custom (simulation)');
    expect(card.querySelector('input[aria-label="Weighed pad mass with this motor (H128W)"]')).not.toBeNull();
    await type(field, '8');
    expect(hint()).not.toContain('Custom (simulation)');
    await type(field, '15');
    expect(field.value).toBe('15');
    expect(hint()).toContain('Custom (simulation)');
  });

  /** A two-stage design, so the ignition box shows, whose mount has lost `drop`. */
  const bareMount = (...drop: ('name' | 'id')[]) => (t: RocketTree): RocketTree => {
    const staged = structuredClone(addStage(t).tree);
    const mount = motorMounts(staged)[0]! as Record<string, unknown>;
    for (const key of drop) delete mount[key];
    return staged;
  };
  const delayLabels = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('.mount-card :is(input, select)[aria-label]')]
    .map((i) => i.getAttribute('aria-label')!).filter((l) => / delay for /.test(l));

  for (const drop of [['name'], ['name', 'id']] as const) {
    it(`name a mount with no ${drop.join(' and no ')} "Motor mount", never an id or "undefined"`, async () => {
      await seedStarterSession({ edit: bareMount(...drop) });
      const host = await mountApp();
      await openTab(host, 'Motors & Configuration');
      await settle(50);
      expect(delayLabels(host)).toEqual(['Ejection delay for Motor mount', 'Ignition delay for Motor mount']);
    }, 30000);
  }
});

/**
 * THE LAUNCH REPORT NAMES A MOUNT AS ITS CARD DOES (review of the audit
 * 2026-09-30 fixes). The report's per-mount ejection-delay table, and the
 * "Auto delay did not settle for …" refusal, name each mount from the map App
 * hands flyLaunch, and that map fell back to the internal id (`m.name ??
 * m.id!`): on a mount with no name the card said "Motor mount" while the
 * report flown from it said "c4". A mount has no name when a desktop file's
 * part has an empty or absent <name> (orkFile names a node only from a
 * non-empty one), or when a stored session or share link was written without
 * it, as seeded here.
 */
describe('the ejection-delay table in the launch report', () => {
  it('names a mount with no name "Motor mount", as its card does, never by its internal id', async () => {
    const { mount } = await seedStarterSession({
      edit: (t) => {
        const bare = structuredClone(t);
        delete (motorMounts(bare)[0]! as Record<string, unknown>)['name'];
        return bare;
      },
    });
    expect(mount).toMatch(/^c\d+$/); // the internal id the row used to read
    const host = await mountApp();
    const launch = () => host.querySelector<HTMLButtonElement>('.vitals-launch');
    await waitFor(() => launch()?.disabled === false, 'Launch to be ready');
    await act(async () => { launch()!.click(); });
    const rowHeads = () => [...host.querySelectorAll('section[aria-label="Per-mount ejection delays"] tbody th[scope="row"]')]
      .map((th) => th.textContent);
    await waitFor(() => rowHeads().length > 0, 'the per-mount delay table');
    expect(rowHeads()).toEqual(['Motor mount']);
  }, 30000);
});

/**
 * AN EMPTIED MOUNT NAME (board Tier 2, v0.148). Clearing a mount's Name box
 * stores '' — a name, to `??` — so the card heading, its ✕, its delay boxes
 * and the launch report's delays table all went blank where a mount with no
 * name at all reads "Motor mount". A name of spaces is as blank.
 */
describe('a mount whose name was emptied', () => {
  for (const blank of ['', '   ']) {
    it(`is "Motor mount" on its card, its delay boxes and the delays table (name ${JSON.stringify(blank)})`, async () => {
      await seedStarterSession({
        edit: (t) => {
          const staged = structuredClone(addStage(t).tree);
          (motorMounts(staged)[0]! as Record<string, unknown>)['name'] = blank;
          return staged;
        },
      });
      const host = await mountApp();
      await openTab(host, 'Motors & Configuration');
      await settle(50);
      const title = host.querySelector('.mount-card .mount-card-title')!;
      expect(title.firstChild?.textContent).toBe('Motor mount');
      const labels = [...host.querySelectorAll<HTMLElement>('.mount-card [aria-label]')].map((e) => e.getAttribute('aria-label')!);
      expect(labels.filter((l) => / delay for /.test(l))).toEqual(['Ejection delay for Motor mount', 'Ignition delay for Motor mount']);
      expect(labels.some((l) => /^Remove .+ from Motor mount$/.test(l))).toBe(true);
      const launch = () => host.querySelector<HTMLButtonElement>('.vitals-launch');
      await waitFor(() => launch()?.disabled === false, 'Launch to be ready');
      await act(async () => { launch()!.click(); });
      const rowHeads = () => [...host.querySelectorAll('section[aria-label="Per-mount ejection delays"] tbody th[scope="row"]')]
        .map((th) => th.textContent);
      await waitFor(() => rowHeads().length > 0, 'the per-mount delay table');
      expect(rowHeads()).toEqual(['Motor mount']);
    }, 30000);
  }
});

/**
 * THE HERO CANVAS SIZES TO THE DRAWING (v0.076, v0.092). The schematic reports
 * its natural height and App's stage asks for that plus the stats chip's
 * headroom plus the open drawer, and publishes the drawer's height on its own
 * so the CSS ceiling can grow by it. statsDrawerDefault.test.ts held App's
 * half of this as three regexes over App.tsx (the callback's name, the
 * variable's template, the headroom prop); the arithmetic is
 * hooks/useHeroDrawer.test.tsx's, and this is App doing the wiring.
 */
describe('the Design tab\'s hero canvas', () => {
  const stage = (host: HTMLElement) => host.querySelector<HTMLElement>('.hero-stage')!;

  it('sizes the stage from what the schematic reports, with the chip\'s headroom and the drawer\'s', async () => {
    viewport(1200);
    const host = await mountApp();
    await waitFor(() => heroSchematic !== null && host.querySelector('.stats-drawer') !== null,
      'the hero schematic and the open drawer');
    // Spend the chip's headroom above the rocket (HERO_CHIP_RESERVE).
    expect(heroSchematic!.topReserve).toBe(140);
    // The schematic has already reported once, on its own.
    expect(stage(host).style.getPropertyValue('--hero-natural')).toMatch(/^\d+px$/);
    await act(async () => { heroSchematic!.onNaturalHeight!(400); });
    // happy-dom lays nothing out, so the open drawer measures 0 + the 20px gap.
    expect(stage(host).style.getPropertyValue('--drawer-clearance')).toBe('20px');
    expect(stage(host).style.getPropertyValue('--hero-natural')).toBe(`${400 + 140 + 20}px`);
  }, 30000);

  it('in ⟳90° draws along the height axis: no headroom to reserve, and the pure CSS clamp', async () => {
    viewport(1200);
    const host = await mountApp();
    await waitFor(() => heroSchematic !== null, 'the hero schematic');
    await act(async () => { button(host, '⟳ 90°').click(); });
    expect(heroSchematic!.vertical).toBe(true);
    expect(heroSchematic!.topReserve).toBe(0);
    expect(stage(host).getAttribute('data-vert')).toBe('on');
    expect(stage(host).style.getPropertyValue('--hero-natural')).toBe('');
  }, 30000);
});

/**
 * "ALL STATS" OPENS ON A DESKTOP AND STAYS SHUT ON ANYTHING NARROWER (the
 * owner, 2026-08-23). statsDrawerDefault.test.ts held App's half of this as a
 * regex for the 981px literal in the drawer's initializer — which stayed green
 * through v0.136, when the short-canvas rule began opening the drawer on every
 * narrow window's Design tab (hooks/useHeroDrawer.ts has the mechanism).
 */
describe('the All-stats drawer on a first look at the Design tab', () => {
  it.each([true, false])('S3c-b2 / S7a-12 identifies the recorded flight beside its historical loads (position keys: %s)', async positioned => {
    viewport(1200);
    await seedStarterSession();
    const historical = {
      id: 'historical-loads', when: Date.now(), rocket: 'Different rocket', motor: 'Recorded motor', manufacturer: 'Test',
      designKey: 'different-design', motorSetKey: 'different-loadout', maxAltitude: 100, maxVelocity: 25, maxMach: 0.1,
      ...(positioned ? { positionKeys: { designKey: 'different design by position', motorSetKey: 'different motors', motorDataKey: 'different curves' } } : {}),
      loads: { maxQ: { value: 2000, time: 2, altitude: 100, mach: 0.1, aoa: 0.01 }, maxQAlpha: null },
      comments: '', simWarnings: [], deployments: [],
    } as unknown as SimRun;
    const load = vi.spyOn(simStore, 'loadRuns').mockReturnValueOnce([historical]);
    const host = await mountApp();
    load.mockRestore();
    await openTab(host, 'Results');
    const history = [...host.querySelectorAll('h2')].find(h => h.textContent?.startsWith('Saved simulations'))!.closest<HTMLElement>('.panel')!;
    await act(async () => button(history, 'Show').click());
    await act(async () => history.querySelector<HTMLTableRowElement>('tr.motor-row')!.click());
    await openTab(host, 'Design');
    const drawer = host.querySelector('.stats-drawer')!;
    expect(drawer.textContent).toContain('Max dynamic pressure (max Q)');
    expect(drawer.textContent).toContain('Different rocket');
    expect(drawer.textContent).toContain('Recorded motor');
    if (positioned) {
      expect(drawer.textContent).toContain('the design');
      expect(drawer.textContent).toContain('the motor');
    } else {
      expect(drawer.textContent).toContain('the match with the current design and motors cannot be checked for this older run');
    }
  }, 30000);

  it('is open on a desktop', async () => {
    viewport(1200);
    const host = await mountApp();
    await waitFor(() => host.querySelector('.stats-drawer') !== null, 'the drawer');
    expect(host.querySelector('.stats-drawer-chip')).toBeNull();
  }, 30000);

  /**
   * AUDIT ROW 462: each half of the disclosure says its state, and a press
   * hands focus to the half that replaces it — they are different buttons,
   * so the one pressed unmounts and focus fell to <body>, with neither
   * aria-expanded ever heard changing. appA11y.test.ts held the wiring as
   * regexes over App.tsx; useFocusHandoff.test.tsx has the mechanism.
   */
  it('says whether it is open, on both halves, and a press hands focus across', async () => {
    viewport(1200);
    const host = await mountApp();
    await waitFor(() => host.querySelector('.stats-drawer') !== null, 'the drawer');
    const collapse = button(host, '▾ Collapse');
    expect(collapse.getAttribute('aria-expanded')).toBe('true');
    await act(async () => { collapse.click(); });
    const chip = button(host, '▤ All stats');
    expect(chip.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(chip);
    await act(async () => { chip.click(); });
    expect(document.activeElement).toBe(button(host, '▾ Collapse'));
  }, 30000);

  /**
   * 950 px is in the band the board's Tier 1 row 22 (2026-09-18) called dead:
   * `.hero-view` is positioned only from 981 px, so the lift that keeps the
   * drawing clear of an overlaid drawer cannot act between 901 and 980 px.
   * Since v0.136 nothing there needs it — below 981 px the drawer is a block
   * AFTER the stage, never over the drawing — which is what this pins.
   */
  it.each([800, 950])('is shut at %i px, and the chip opens it as a block under the canvas', async (w) => {
    viewport(w);
    const host = await mountApp();
    await waitFor(() => host.querySelector('.stats-drawer-chip') !== null, 'the All-stats chip');
    await settle(50);
    expect(host.querySelector('.stats-drawer')).toBeNull();
    // And the chip still opens it — as a block under the canvas at this width.
    await act(async () => { button(host, '▤ All stats').click(); });
    expect(host.querySelector('.stats-drawer')?.className).toContain('stats-drawer-flow');
    expect(host.querySelector('.hero-stage .stats-drawer'), 'the drawer is over the drawing').toBeNull();
    expect(host.querySelector<HTMLElement>('.hero-view')!.style.bottom).toBe('');
  }, 30000);
});

/**
 * A PHONE OPENS ON FLY (S4, batch 08-21c), and the rule for it is 767px — not
 * the hero canvas's 981px, or a phone inherits the desktop drawer.
 * statsDrawerDefault.test.ts held the literal as a regex over App.tsx; the
 * breakpoint itself is hooks/useWorkspaceTab.test.tsx's.
 */
describe('the workspace a first load lands on', () => {
  const current = (host: HTMLElement) =>
    host.querySelector('.workspace-tabs [aria-current="page"]')?.textContent?.trim();

  it('is Fly on a phone', async () => {
    localStorage.removeItem('online-openrocket.workspace.v1');
    viewport(400);
    const host = await mountApp();
    expect(current(host)).toMatch(/Fly/);
  }, 30000);

  it('THM offers screen mode first on the phone home tab, then moves to Design', async () => {
    localStorage.removeItem('online-openrocket.workspace.v1');
    localStorage.setItem('online-openrocket.prefs.v1', '{}');
    viewport(390);
    const host = await mountApp();
    expect(current(host)).toMatch(/Fly/);
    expect(host.querySelector('.tour-card')?.getAttribute('aria-label')).toBe('Tour step 1 of 7: Light or dark?');
    expect(host.querySelector('.app-header-row [data-tour="screen-mode"]')).not.toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('.tour-card [aria-label="Light"]')!.click());
    expect(host.querySelector<HTMLElement>('.viz-root')!.dataset.theme).toBe('light');
    expect(host.querySelector('.app-header-row [aria-label="Light"]')?.getAttribute('aria-checked')).toBe('true');
    expect(host.querySelectorAll('[data-tour="screen-mode"]')).toHaveLength(1);
    expect(current(host)).toMatch(/Fly/);
    expect(host.querySelector('.tour-next')?.textContent).toContain('1 of 7');
    await act(async () => host.querySelector<HTMLButtonElement>('.tour-next')!.click());
    expect(current(host)).toMatch(/Design/);
    expect(host.querySelector('.tour-title')?.textContent).toBe('Build here');
  }, 30000);

  it('is Design on anything wider', async () => {
    localStorage.removeItem('online-openrocket.workspace.v1');
    viewport(800);
    const host = await mountApp();
    expect(current(host)).toMatch(/Design/);
  }, 30000);
});

/** A workspace tab, pressed. */
async function openTab(host: HTMLElement, name: 'Fly' | 'Design' | 'Motors & Configuration' | 'Results'): Promise<void> {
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

/**
 * BATCH SIMULATE SAYS WHY IT IS OFF, AND ASKS FOR A MOUNT, NOT A MOTOR. Owner
 * reports 2026-09-01b: first *"when I click the button, nothing happens"* — it
 * was disabled, his design being staged, and a disabled button gives no click
 * feedback; then, once the reason was on screen, *"it says this rocket has no
 * motor mount, but the rocket clearly has a 75mm motor mount"* — the gate read
 * the ASSIGNED motors, so a mount with nothing loaded had "no mount", and the
 * feature that exists to FIND a motor was unavailable on exactly the designs it
 * is for. statsDrawerDefault.test.ts held both as regexes over App.tsx.
 */
describe('FC-5 configuration editors', () => {
  it.each([1440, 390])('row 142: clustered mount ignition rows stay inside the Motors panel at %i px', async width => {
    viewport(width);
    const tree = structuredClone(defaultTree());
    const original = motorMounts(tree)[0]!;
    const parent = tree.components[0]!.children!.find(node => node.children?.some(child => child.id === original.id))!;
    parent.children!.push({ ...original, id: 'row142-other', name: 'Cluster mount', cluster: '3-ring' });
    const { c6 } = await seedStarterSession({ edit: () => tree });
    const motors = { [original.id!]: c6, 'row142-other': c6 };
    await seedStarterSession({ edit: () => tree, over: {
      mountMotors: motors, configLayers: 1, activeConfigId: 'row142',
      savedConfigs: [{ id: 'row142', name: 'Cluster flight', isDefault: true, motors,
        ignitions: { 'row142-other': { event: 'launch', delay: 2 } } }],
    } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const card = host.querySelector('#cfg-mount-row142-other')!;
    const editor = card.querySelector('.mount-ignition-field')!;
    expect(editor).not.toBeNull();
    expect([...editor.children].map(child => child.tagName)).toEqual(['LABEL', 'P', 'FIELDSET', 'BUTTON', 'DIV']);
    expect(editor.querySelector('p')?.textContent).toContain('Ignition: overridden here');
    expect(editor.querySelector('legend')?.textContent).toBe('Ignition changes apply to');
    expect(editor.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.parentElement?.textContent)
      .toContain('Override for “Cluster flight” only');
    const panel = card.closest('.panel')!;
    expect(panel.querySelector('h2')?.textContent).toBe('Motors');
    expect([...host.querySelectorAll('.motors-layout > .panel')].some(candidate =>
      candidate !== panel && candidate.textContent?.includes('Launch conditions'))).toBe(true);
    expect(host.querySelectorAll('.mount-card .mount-ignition-field')).toHaveLength(2);
  }, 60_000);

  // CFG-3 (ruling D2a): deployment and separation overrides are edited on
  // Motors & Configuration's part rows; these tests drove the retired Design
  // banner and now drive the row that replaced it.
  const partRow = (host: HTMLElement, id: string) => host.querySelector<HTMLElement>(`[id="cfg-part-${id}"]`)!;
  const openPartEditor = async (host: HTMLElement, id: string) => {
    await openTab(host, 'Motors & Configuration');
    const row = partRow(host, id);
    await act(async () => { [...row.querySelectorAll('button')].find(b => b.textContent === 'Edit…')!.click(); });
    return row;
  };
  const partField = (row: HTMLElement, field: 'altitude' | 'delay') =>
    row.querySelector<HTMLInputElement>(`input[aria-label$=" ${field} (${field === 'altitude' ? 'm' : 's'})"]`)!;
  it.each([false, true])('fixup3: establishing native ignition defaults preserves other configurations and detached values in one step (prototype id %s)', async prototype => {
    const seeded = await seedStarterSession();
    const mount = prototype ? 'constructor' : seeded.mount;
    const tree = prototype ? { ...updateNode(seeded.tree, seeded.mount, { id: mount }), ignitionDefaults: {} } : seeded.tree;
    const c6 = seeded.c6;
    const composite = (await loadCatalogueMotor('AeroTech', 'D21', 4))!;
    expect(composite).toBeTruthy();
    const b = { ...composite, ignition: { event: 'burnout', delay: 1 } } as MountMotor;
    await seedStarterSession({ edit: () => tree, over: { configLayers: 1, activeConfigId: 'a',
      detachedOverrides: { ignitions: { [mount]: { event: 'launch', delay: 4 } } },
      savedConfigs: [
        { id: 'a', name: 'A', isDefault: true, motors: { [mount]: c6 }, ignitions: {} },
        { id: 'b', name: 'B', isDefault: false, motors: { [mount]: b }, ignitions: {} },
      ] } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const select = host.querySelector<HTMLSelectElement>(`#ignition-${mount}`)!;
    await act(async () => { select.value = 'never'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    window.dispatchEvent(new Event('pagehide'));
    const edited = peekSession()!;
    expect(Object.hasOwn(edited.tree.ignitionDefaults ?? {}, mount)).toBe(true);
    expect(edited.tree.ignitionDefaults?.[mount]).toEqual({ event: 'never', delay: 0 });
    expect(Object.hasOwn(edited.savedConfigs![0]!.ignitions ?? {}, mount)).toBe(false);
    const savedB = edited.savedConfigs![1]!;
    expect(resolveFlightState(edited.tree, edited.savedConfigs!, 'b', edited.detachedOverrides!, savedB.motors)
      .mountMotors[mount]!.ignition).toEqual({ event: 'burnout', delay: 1 });
    expect(resolveFlightState(edited.tree, edited.savedConfigs!, null, edited.detachedOverrides!, { [mount]: c6 })
      .mountMotors[mount]!.ignition).toEqual({ event: 'launch', delay: 4 });
    await act(async () => { button(host, 'Undo').click(); });
    window.dispatchEvent(new Event('pagehide'));
    const undone = peekSession()!;
    expect(Object.hasOwn(undone.tree.ignitionDefaults ?? {}, mount)).toBe(false);
    expect(undone.savedConfigs!.map(c => c.ignitions)).toEqual([{}, {}]);
    expect(undone.detachedOverrides?.ignitions?.[mount]).toEqual({ event: 'launch', delay: 4 });
    expect(button(host, 'Undo').disabled).toBe(true);
  }, 30000);

  it('fixup3: None prevents detached recovery resurrection across Undo and Redo', async () => {
    const { tree, mount, c6 } = await seedStarterSession();
    const chute = tree.components[0]!.children!.flatMap(n => [n, ...(n.children ?? [])]).find(n => n.type === 'parachute')!;
    await seedStarterSession({ edit: () => updateNode(tree, chute.id!, { deployEvent: 'altitude', deployAltitude: 91.44, deployDelay: 0 }),
      over: { configLayers: 1, activeConfigId: 'a', detachedOverrides: {}, savedConfigs: [{
        id: 'a', name: 'A', isDefault: true, motors: { [mount]: c6 },
        deployments: { [chute.id!]: { deployEvent: 'ejection', deployAltitude: 200, deployDelay: 0 } },
      }] } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label^="Delete A"]')!.click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label^="Confirm delete A"]')!.click(); });
    const field = partField(await openPartEditor(host, chute.id!), 'delay');
    await act(async () => { field.focus(); });
    await type(field, '2');
    await act(async () => { field.blur(); });
    await act(async () => { button(host, 'Unload').click(); });
    expect(button(host, 'Undo').disabled).toBe(false);
    for (const action of ['Undo', 'Redo', 'Undo']) {
      await act(async () => { button(host, action).click(); });
      window.dispatchEvent(new Event('pagehide'));
      const state = peekSession()!;
      expect(state.detachedOverrides).toEqual({});
      expect(state.mountMotors).toEqual({});
      // The same resolver used when a motor is loaded must still fly defaults.
      const loaded = resolveFlightState(state.tree, state.savedConfigs!, null, state.detachedOverrides!, { [mount]: c6 });
      expect(findNode(loaded.tree, chute.id!)).toMatchObject({ deployEvent: 'altitude', deployAltitude: 91.44, deployDelay: 0 });
    }
    await openTab(host, 'Motors & Configuration');
    await act(async () => { button(host, 'Browse motors').click(); });
    await type(host.querySelector<HTMLInputElement>('[aria-label="Search motor designation"]')!, 'C6');
    await act(async () => { [...host.querySelectorAll<HTMLTableRowElement>('.motor-browser tbody tr')]
      .find(row => row.cells[0]?.textContent?.trim() === 'C6' && row.cells[1]?.textContent === 'Estes')!.click(); });
    await act(async () => { button(host, 'Load motor').click(); });
    await waitFor(() => !!host.querySelector('[aria-label^="Ignition delay for"]'), 'loaded motor after None');
    window.dispatchEvent(new Event('pagehide'));
    const reloaded = peekSession()!;
    expect(reloaded.detachedOverrides).toEqual({});
    const flown = resolveFlightState(reloaded.tree, reloaded.savedConfigs!, reloaded.activeConfigId!, reloaded.detachedOverrides!, reloaded.mountMotors!);
    expect(findNode(flown.tree, chute.id!)).toMatchObject({ deployEvent: 'altitude', deployAltitude: 91.44, deployDelay: 0 });
  }, 30000);

  it.each([
    ['ignition', 'delay'], ['recovery', 'delay'], ['recovery', 'altitude'],
    ['separation', 'delay'], ['separation', 'altitude'],
  ] as const)('fixup3: Escape cancels %s %s numeric edits without changing history', async (kind, fieldName) => {
    const { tree, mount, c6 } = await seedStarterSession();
    const chute = tree.components[0]!.children!.flatMap(n => [n, ...(n.children ?? [])]).find(n => n.type === 'parachute')!;
    // A lower stage: the top stage never separates, so it has no row (CFG-2).
    const staged = kind === 'separation' ? addStage(tree).tree : tree;
    const target = kind === 'separation' ? staged.components[1]! : chute;
    await seedStarterSession({ edit: () => ({ ...staged, ignitionDefaults: { [mount]: { event: 'automatic', delay: 0 } } }),
      over: { configLayers: 1, activeConfigId: 'a', detachedOverrides: {}, savedConfigs: [{
        id: 'a', name: 'A', isDefault: true, motors: { [mount]: c6 },
        ignitions: { [mount]: { event: 'launch', delay: 1 } },
        deployments: { [chute.id!]: { deployEvent: 'ejection', deployAltitude: 1, deployDelay: 1 } },
        separations: { [target.id!]: { separationEvent: 'ejection', separationAltitude: 1, separationDelay: 1 } },
      }] } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const field = kind === 'ignition'
      ? host.querySelector<HTMLInputElement>('[aria-label^="Ignition delay for"]')!
      : partField(await openPartEditor(host, target.id!), fieldName);
    const read = () => { window.dispatchEvent(new Event('pagehide')); return peekSession()!; };
    const before = read();
    await act(async () => { field.focus(); });
    await type(field, '9');
    await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(field.value).toBe('1');
    expect(document.activeElement).not.toBe(field);
    expect(read().savedConfigs).toEqual(before.savedConfigs);
    expect(button(host, 'Undo').disabled).toBe(true);
    expect(button(host, 'Redo').disabled).toBe(true);
    // Cancellation must retain a pre-existing redo branch as well.
    await act(async () => { field.focus(); });
    await type(field, '3');
    await act(async () => { field.blur(); });
    await act(async () => { button(host, 'Undo').click(); });
    await act(async () => { field.focus(); });
    await type(field, '8');
    await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(button(host, 'Undo').disabled).toBe(true);
    expect(button(host, 'Redo').disabled).toBe(false);
    await act(async () => { button(host, 'Redo').click(); });
    expect(field.value).toBe('3');
  }, 30000);

  it.each(['detached', 'saved'] as const)('FC-5 gesture: %s ignition keeps its owner through an equal prefix and coalesces history', async owner => {
    const { tree, mount, c6 } = await seedStarterSession();
    const ignitions = { [mount]: { event: 'launch', delay: 1 } };
    await seedStarterSession({ edit: () => ({ ...tree, ignitionDefaults: { [mount]: { event: 'launch', delay: 0 } } }),
      over: { configLayers: 1, activeConfigId: owner === 'saved' ? 'a' : null,
        detachedOverrides: owner === 'detached' ? { ignitions } : {},
        savedConfigs: [{ id: 'a', name: 'A', isDefault: true, motors: { [mount]: c6 },
          ...(owner === 'saved' ? { ignitions } : {}) },
        { id: 'b', name: 'Inherits', isDefault: false, motors: { [mount]: c6 } }] } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const field = host.querySelector<HTMLInputElement>('[aria-label^="Ignition delay for"]')!;
    const read = () => {
      window.dispatchEvent(new Event('pagehide'));
      const state = peekSession()!;
      return { state, tuple: (owner === 'saved' ? state.savedConfigs![0] : state.detachedOverrides)?.ignitions?.[mount] };
    };
    await act(async () => { field.focus(); });
    for (const prefix of ['0', '0.', '0.5']) {
      await type(field, prefix);
      expect(read().tuple, `override survives ${prefix}`).toEqual({ event: 'launch', delay: Number(prefix) });
      expect(document.activeElement).toBe(field);
    }
    await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(read().state.tree.ignitionDefaults?.[mount]).toEqual({ event: 'launch', delay: 0 });
    expect(read().state.savedConfigs![1]!.ignitions?.[mount]).toBeUndefined();
    await act(async () => { button(host, 'Undo').click(); });
    expect(read().tuple).toEqual({ event: 'launch', delay: 1 });
    await act(async () => { button(host, 'Redo').click(); });
    expect(read().tuple).toEqual({ event: 'launch', delay: 0.5 });
    // A second gesture is separate even when it immediately follows the first.
    await act(async () => { field.focus(); });
    for (const prefix of ['1', '10']) await type(field, prefix);
    await act(async () => { field.blur(); });
    await act(async () => { button(host, 'Undo').click(); });
    expect(read().tuple).toEqual({ event: 'launch', delay: 0.5 });
    await act(async () => { button(host, 'Redo').click(); });
    expect(read().tuple).toEqual({ event: 'launch', delay: 10 });
    await act(async () => { field.focus(); });
    await type(field, '0');
    expect(read().tuple).toEqual({ event: 'launch', delay: 0 });
    await act(async () => { field.blur(); });
    expect(read().tuple).toBeUndefined();
    await act(async () => { button(host, 'Undo').click(); });
    expect(read().tuple).toEqual({ event: 'launch', delay: 10 });
  }, 30000);

  it('FC-5 gesture: an unfocused ignition spinner starts a separate step after an editor unmount', async () => {
    const { tree, mount, c6 } = await seedStarterSession();
    await seedStarterSession({ edit: () => tree, over: { configLayers: 1, activeConfigId: 'a', detachedOverrides: {},
      savedConfigs: [{ id: 'a', name: 'A', isDefault: true, motors: { [mount]: c6 },
        ignitions: { [mount]: { event: 'launch', delay: 1 } } }] } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const field = host.querySelector<HTMLInputElement>('[aria-label^="Ignition delay for"]')!;
    await act(async () => { field.focus(); });
    for (const prefix of ['1', '10']) await type(field, prefix);
    // Removing a focused input does not emit React's onBlur. The next card
    // must not reuse that field's history transaction for its spinner.
    await openTab(host, 'Design');
    await openTab(host, 'Motors & Configuration');
    const next = host.querySelector<HTMLInputElement>('[aria-label^="Ignition delay for"]')!;
    await act(async () => { next.parentElement!.querySelector<HTMLButtonElement>('[aria-label="Increment"]')!.click(); });
    expect(next.value).toBe('10.5');
    await act(async () => { button(host, 'Undo').click(); });
    expect(next.value).toBe('10');
    await act(async () => { next.focus(); });
    await type(next, 'invalid');
    await act(async () => { next.blur(); });
    expect(next.value).toBe('10');
    await act(async () => { button(host, 'Undo').click(); });
    expect(next.value).toBe('1');
  }, 30000);

  it.each([
    ['parachute', 'altitude'], ['parachute', 'delay'], ['streamer', 'altitude'],
    ['streamer', 'delay'], ['stage', 'altitude'], ['stage', 'delay'],
  ] as const)('FC-5 gesture: %s %s retains the focused editor and one undo step', async (kind, fieldName) => {
    const seeded = await seedStarterSession();
    const { mount, c6 } = seeded;
    // A lower stage: the top stage never separates, so it has no row (CFG-2).
    const tree = kind === 'stage' ? addStage(seeded.tree).tree : seeded.tree;
    const node = kind === 'stage' ? tree.components[1]!
      : tree.components[0]!.children!.flatMap(n => [n, ...(n.children ?? [])]).find(n => n.type === 'parachute')!;
    const defaults = kind === 'stage'
      ? { separationEvent: 'altitudedescending', separationAltitude: 1, separationDelay: 1 }
      : { deployEvent: 'altitude', deployAltitude: 1, deployDelay: 1 };
    const tuple = kind === 'stage'
      ? { ...defaults, [fieldName === 'altitude' ? 'separationAltitude' : 'separationDelay']: 2 }
      : { ...defaults, [fieldName === 'altitude' ? 'deployAltitude' : 'deployDelay']: 2 };
    await seedStarterSession({ edit: () => updateNode(tree, node.id!, { ...defaults, name: 'Gesture part', type: kind }),
      over: { configLayers: 1, activeConfigId: 'a', detachedOverrides: {}, savedConfigs: [{
        id: 'a', name: 'A', isDefault: true, motors: { [mount]: c6 },
        [kind === 'stage' ? 'separations' : 'deployments']: { [node.id!]: tuple },
      }] } });
    const host = await mountApp();
    const row = await openPartEditor(host, node.id!);
    const banner = () => (partRow(host, node.id!).textContent!.includes('overridden') ? partRow(host, node.id!) : null);
    const field = partField(row, fieldName);
    await act(async () => { field.focus(); });
    for (const prefix of ['1', '10', '100']) {
      await type(field, prefix);
      expect(banner(), `banner survives ${prefix}`).not.toBeNull();
      expect(document.activeElement).toBe(field);
      expect(field.isConnected).toBe(true);
      expect(field.value).toBe(prefix);
    }
    await act(async () => { field.blur(); });
    await act(async () => { button(host, 'Undo').click(); });
    expect(field.value).toBe('2');
    await act(async () => { button(host, 'Redo').click(); });
    expect(field.value).toBe('100');
    await act(async () => { field.focus(); });
    await type(field, '1');
    expect(banner()).not.toBeNull();
    await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(banner()).toBeNull();
    await act(async () => { button(host, 'Undo').click(); });
    expect(banner()).not.toBeNull();
    expect(partField(partRow(host, node.id!), fieldName).value).toBe('100');
  }, 30000);

  it('CFG-1 resets all families in one undo step, keeps other owners/defaults and supports detached reset', async () => {
    const { tree, mount, c6 } = await seedStarterSession();
    const staged = addStage(tree).tree;
    const chute = tree.components[0]!.children!.flatMap(n => [n, ...(n.children ?? [])]).find(n => n.type === 'parachute')!;
    const maps = {
      deployments: { [chute.id!]: { deployEvent: 'altitude', deployAltitude: 91.44, deployDelay: 2 } },
      separations: { [staged.components[1]!.id!]: { separationEvent: 'launch', separationDelay: 3, separationAltitude: 100 } },
      ignitions: { [mount]: { event: 'launch' as const, delay: 4 } },
    };
    await seedStarterSession({ edit: () => staged, over: { configLayers: 1, activeConfigId: 'a', detachedOverrides: {},
      savedConfigs: ['a', 'b'].map(id => ({ id, name: id, isDefault: id === 'a', motors: { [mount]: c6 }, ...maps })) } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    expect(host.querySelector('.motors-layout')!.firstElementChild!.classList.contains('config-panel')).toBe(true);
    const chooser = host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!;
    const reset = async (scope: string) => {
      await act(async () => button(host, `Reset every override ${scope}`).click());
      expect(document.activeElement?.textContent).toBe('Cancel');
      await act(async () => button(host, 'Confirm reset every override').click());
      await settle(450);
    };
    await settle(450);
    const before = structuredClone(peekSession()!);
    await reset('in this configuration');
    expect(peekSession()!.savedConfigs![0]).toMatchObject({ deployments: {}, separations: {}, ignitions: {} });
    expect(peekSession()!.savedConfigs![1]).toEqual(before.savedConfigs![1]);
    expect(peekSession()!.tree).toEqual(before.tree);
    expect(peekSession()!.mountMotors).toEqual(before.mountMotors);
    expect(peekSession()!.launch).toEqual(before.launch);
    await act(async () => button(host, 'Undo').click()); await settle(450);
    expect(peekSession()!.savedConfigs![0]).toMatchObject(maps);
    await act(async () => button(host, 'Redo').click()); await settle(450);
    expect(peekSession()!.savedConfigs![0]).toMatchObject({ deployments: {}, separations: {}, ignitions: {} });
    await act(async () => { chooser.value = 'b'; chooser.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Delete b — configuration 2"]')!.click());
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Confirm delete b — configuration 2"]')!.click());
    expect(chooser.selectedOptions[0]!.textContent).toBe('Working settings (not saved)');
    await reset('in the working settings'); expect(peekSession()!.detachedOverrides).toEqual({ deployments: {}, separations: {}, ignitions: {} });
    await act(async () => button(host, 'Undo').click()); await settle(450);
    expect(peekSession()!.detachedOverrides).toEqual(maps);
  }, 30000);

  it('CFG-1 Duplicate activates an independent copy of current edits and keeps launch conditions', async () => {
    const { tree, mount, c6 } = await seedStarterSession();
    await seedStarterSession({ edit: () => tree, over: { configLayers: 1, activeConfigId: 'a', detachedOverrides: {},
      savedConfigs: [{ id: 'a', name: 'Club', isDefault: true, motors: { [mount]: c6 },
        ignitions: { [mount]: { event: 'launch', delay: 2 } } }] } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const ignition = host.querySelector<HTMLSelectElement>(`#ignition-${mount}`)!;
    await act(async () => { ignition.value = 'never'; ignition.dispatchEvent(new Event('change', { bubbles: true })); });
    await settle(450);
    const before = structuredClone(peekSession()!);
    await act(async () => button(host, 'Duplicate').click()); await settle(450);
    const after = peekSession()!;
    expect(after.savedConfigs).toHaveLength(2);
    const copy = after.savedConfigs![1]!;
    expect(copy.id).not.toBe('a'); expect(after.activeConfigId).toBe(copy.id);
    expect(copy).toMatchObject({ name: 'Club copy', isDefault: false, motors: before.mountMotors,
      ignitions: before.savedConfigs![0]!.ignitions });
    expect(after.tree).toEqual(before.tree); expect(after.launch).toEqual(before.launch);
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!.value).toBe(copy.id);
    await act(async () => { ignition.value = 'launch'; ignition.dispatchEvent(new Event('change', { bubbles: true })); });
    await settle(450);
    expect(peekSession()!.savedConfigs![0]!.ignitions![mount]!.event).toBe('never');
    expect(peekSession()!.savedConfigs![1]!.ignitions![mount]!.event).toBe('launch');
  }, 30000);

  it('CFG-1 table part cells apply once and focus stable recovery, stage and motor destinations', async () => {
    const { tree, mount, c6 } = await seedStarterSession();
    const staged = addStage(tree).tree;
    await seedStarterSession({ edit: () => staged, over: { configLayers: 1, activeConfigId: 'a', detachedOverrides: {},
      savedConfigs: ['a', 'b'].map(id => ({ id, name: id, isDefault: id === 'a', motors: { [mount]: c6 } })) } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await openConfigOverview(host);
    for (const family of ['Motor · ignition', 'Recovery', 'Separation']) {
      const headers = [...host.querySelectorAll('.config-table thead th')];
      const index = headers.findIndex(th => th.textContent?.includes(family));
      const cell = host.querySelectorAll('.config-table tbody tr')[1]!.children[index]!;
      await act(async () => cell.querySelector<HTMLButtonElement>('button')!.click());
      expect(host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!.value).toBe('b');
      expect(document.activeElement?.id).toMatch(family === 'Motor · ignition' ? /^cfg-mount-/ : /^cfg-part-/);
    }
  }, 30000);

  it('no override banners or counts appear for inheriting recovery, stage and ignition', async () => {
    const { tree, mount, c6 } = await seedStarterSession();
    await seedStarterSession({ edit: () => tree, over: { configLayers: 1, activeConfigId: 'plain', detachedOverrides: {},
      savedConfigs: [{ id: 'plain', name: 'Plain', isDefault: true, motors: { [mount]: c6 } }] } });
    const host = await mountApp();
    await openTab(host, 'Design');
    const rows = [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    // CFG-3: Design's read-only blocks carry no override line for inheriting parts.
    for (const [label, block] of [['Parachute', 'Deployment'], [tree.components[0]!.name, 'Separation']] as const) {
      await act(async () => { rows.find(r => r.querySelector('.tree-label')?.textContent === label)!.click(); });
      const shown = host.querySelector(`[role="group"][aria-label="${block}"]`);
      expect(shown, block).not.toBeNull();
      expect(shown!.textContent).not.toContain('overridden');
    }
    await openTab(host, 'Motors & Configuration');
    // CFG-2 wording: status text, not colour alone.
    expect(host.textContent).toContain("Ignition: uses the mount's own setting — Automatic");
    expect(host.textContent).not.toContain('overridden here');
    expect(host.textContent).not.toContain('This configuration: overridden');
    await openConfigOverview(host);
    // The active configuration's row navigates only (review of b9-int, finding 2): its cells.
    const activeCells = [...host.querySelectorAll('.config-table tbody tr[aria-current="true"] td button')];
    expect(activeCells.length).toBeGreaterThan(0);
    for (const cell of activeCells) {
      expect(cell.getAttribute('aria-label')).toContain('Plain, the active configuration');
      expect(cell.getAttribute('aria-describedby')).toBeNull();
    }
  }, 30000);

  it('stage separation Reset and Use everywhere are single undo steps, including detached entries', async () => {
    const { tree, mount, c6 } = await seedStarterSession();
    const staged = addStage(tree).tree;
    const stage = staged.components[1]!;
    const tuple = { separationEvent: 'altitudedescending', separationDelay: 2, separationAltitude: 91.44 };
    await seedStarterSession({ edit: () => updateNode(staged, stage.id!, { name: 'Booster', separationEvent: 'ejection', separationDelay: 0, separationAltitude: 200 }),
      over: { configLayers: 1, activeConfigId: 'a', detachedOverrides: { separations: { [stage.id!]: tuple } },
        savedConfigs: ['a', 'b'].map(id => ({ id, name: id, isDefault: id === 'a', motors: { [mount]: c6 }, separations: { [stage.id!]: tuple } })) } });
    const host = await mountApp();
    await openTab(host, 'Design');
    await act(async () => { [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')].find(r => r.querySelector('.tree-label')?.textContent === 'Booster')!.click(); });
    // CFG-3 (ruling D2a): Design shows it read-only and links to the one editor.
    const block = host.querySelector<HTMLElement>('[role="group"][aria-label="Separation"]')!;
    expect(block.textContent).toContain("Own setting: This stage's ejection charge");
    expect(block.textContent).toContain('In “a”: overridden — Altitude (descending), 91.44 m (300 ft), delay 2 s');
    expect(host.querySelector('[aria-label^="Separation altitude"], [aria-label^="Separate at"]')).toBeNull();
    await act(async () => { button(block, 'Set on Motors & Configuration ▸').click(); });
    expect(document.activeElement?.textContent).toBe('Edit…');
    expect(document.activeElement?.closest('.config-part-row')?.id).toBe(`cfg-part-${stage.id!}`);
    const row = () => host.querySelector<HTMLElement>(`[id="cfg-part-${stage.id!}"]`)!;
    const banner = () => (row().textContent!.includes('This configuration: overridden') ? row() : null);
    await act(async () => { button(row(), 'Edit…').click(); });
    await type(row().querySelector<HTMLInputElement>('input[aria-label$=" altitude (m)"]')!, '100');
    expect(banner()?.textContent).toContain('Altitude (descending), 100 m');
    await act(async () => { button(host, '↩ Undo').click(); });
    expect(banner()?.textContent).toContain('Altitude (descending), 91.44 m');
    await act(async () => { button(row(), 'Reset to own setting').click(); });
    expect(banner()).toBeNull();
    await settle(450);
    expect(peekSession()!.savedConfigs![0]!.separations?.[stage.id!]).toBeUndefined();
    await act(async () => { button(host, '↩ Undo').click(); });
    expect(banner()).not.toBeNull();
    const adopt = vi.spyOn(flightState, 'useOverrideEverywhere');
    await act(async () => { button(row(), 'Use the override everywhere').click(); });
    expect(adopt).toHaveBeenCalledWith(stage.id, tuple, [
      { [stage.id!]: tuple }, { [stage.id!]: tuple }, { [stage.id!]: tuple },
    ]);
    await settle(450);
    expect(findNode(peekSession()!.tree, stage.id!)).toMatchObject(tuple);
    for (const config of peekSession()!.savedConfigs!) expect(config.separations?.[stage.id!]).toBeUndefined();
    expect(peekSession()!.detachedOverrides?.separations?.[stage.id!]).toBeUndefined();
    expect(banner()).toBeNull();
    await act(async () => { button(host, '↩ Undo').click(); });
    expect(banner()).not.toBeNull();
    expect(row().textContent).toContain("Own setting: This stage's ejection charge");
  }, 30000);

  it('a detached streamer override stays visible; editing the default leaves what flies alone; reset and redo work', async () => {
    const { tree, mount, c6 } = await seedStarterSession();
    const chute = tree.components[0]!.children!.flatMap(n => [n, ...(n.children ?? [])]).find(n => n.type === 'parachute')!;
    await seedStarterSession({ edit: () => updateNode(tree, chute.id!, { type: 'streamer', name: 'Ribbon', deployEvent: 'altitude', deployAltitude: 91.44 }),
      over: { configLayers: 1, activeConfigId: null, savedConfigs: [], mountMotors: { [mount]: c6 },
        detachedOverrides: { deployments: { [chute.id!]: { deployEvent: 'apogee', deployAltitude: 200, deployDelay: 1 } } } } });
    const host = await mountApp();
    // CFG-3: Design names the working settings' override read-only.
    await openTab(host, 'Design');
    await act(async () => { [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')].find(r => r.querySelector('.tree-label')?.textContent === 'Ribbon')!.click(); });
    expect(host.querySelector('[role="group"][aria-label="Deployment"]')!.textContent)
      .toContain('In the working settings: overridden — Apogee, delay 1 s');
    const row = await openPartEditor(host, chute.id!);
    const banner = () => (partRow(host, chute.id!).textContent!.includes('The working settings: overridden') ? partRow(host, chute.id!) : null);
    expect(banner()?.textContent).toContain('overridden — Apogee, delay 1 s');
    // Own-setting scope: the default changes, what flies does not.
    const scope = (text: string) => [...partRow(host, chute.id!).querySelectorAll('fieldset label')]
      .find(l => l.textContent?.includes(text))!.querySelector('input')!;
    await act(async () => { scope("part's own setting").click(); });
    const select = row.querySelector<HTMLSelectElement>('select')!;
    await act(async () => { select.value = 'launch'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(banner()?.textContent).toContain('overridden — Apogee');
    expect(partRow(host, chute.id!).textContent).toContain('Own setting: Launch');
    await act(async () => { scope('working settings only').click(); });
    await type(partField(partRow(host, chute.id!), 'delay'), '2');
    expect(banner()?.textContent).toContain('delay 2 s');
    await act(async () => { button(host, '↩ Undo').click(); });
    expect(banner()?.textContent).toContain('delay 1 s');
    await act(async () => { button(partRow(host, chute.id!), 'Reset to own setting').click(); });
    expect(banner()).toBeNull();
    await act(async () => { button(host, '↩ Undo').click(); });
    expect(banner()).not.toBeNull();
    await act(async () => { button(host, '↪ Redo').click(); });
    expect(banner()).toBeNull();
    await settle(450);
    expect(peekSession()!.detachedOverrides?.deployments?.[chute.id!]).toBeUndefined();
  }, 30000);

  it('labels ignition overrides, Reset to own setting inherits the default, and unconfigured edits change the default', async () => {
    const { tree, mount, c6 } = await seedStarterSession();
    await seedStarterSession({ edit: () => ({ ...tree, ignitionDefaults: { [mount]: { event: 'automatic', delay: 0 } } }),
      over: { configLayers: 1, detachedOverrides: {}, activeConfigId: 'a', savedConfigs: [
        { id: 'a', name: 'Layered', isDefault: true, motors: { [mount]: c6 }, ignitions: { [mount]: { event: 'launch', delay: 2 } } },
      ] } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    expect(host.textContent).toContain('Ignition: overridden here — Launch + delay (timer), delay 2 s; own setting: Automatic');
    expect(host.querySelector('.config-panel')!.textContent).toContain('overrides motor mount');
    await act(async () => { button(host, 'Reset to own setting').click(); });
    expect(host.textContent).toContain("Ignition: uses the mount's own setting");
    expect(host.textContent).not.toContain('1 override: ignition');
    await settle(450);
    expect(peekSession()!.savedConfigs![0]!.ignitions?.[mount]).toBeUndefined();
    await act(async () => { button(host, '↩ Undo').click(); });
    expect(host.textContent).toContain('Ignition: overridden here');
    await unmountAll();
    await seedStarterSession({ edit: () => tree, over: { configLayers: 1, activeConfigId: null, savedConfigs: [], detachedOverrides: {} } });
    const plain = await mountApp();
    await openTab(plain, 'Motors & Configuration');
    // No configuration and no working overrides: only the own setting exists, so no scope radios.
    expect(plain.querySelector('.mount-card fieldset')).toBeNull();
    const select = plain.querySelector<HTMLSelectElement>(`#ignition-${mount}`)!;
    await act(async () => { select.value = 'launch'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await settle(450);
    expect(peekSession()!.tree.ignitionDefaults?.[mount]).toEqual({ event: 'launch', delay: 0 });
    expect(peekSession()!.detachedOverrides).toEqual({});
    expect(plain.querySelector('[aria-label="Recovery override"]')).toBeNull();
    expect(plain.querySelector('[aria-label="Stage separation override"]')).toBeNull();
  }, 30000);
});

/**
 * CFG-2 (CFG-SPEC A2/A3): Recovery and Stages rows and the motor card's
 * ignition edit an EXPLICIT scope — the part's own setting, or the active
 * owner's override — and the Launch warning's Show lands on the row.
 */
describe('CFG-2 scoped recovery, stage and ignition editors', () => {
  const read = () => { window.dispatchEvent(new Event('pagehide')); return peekSession()!; };
  const chuteOf = (tree: RocketTree) => tree.components[0]!.children!.flatMap(n => [n, ...(n.children ?? [])]).find(n => n.type === 'parachute')!;
  const choose = async (select: HTMLSelectElement, value: string) =>
    act(async () => { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })); });
  const radio = (scope: Element, text: string) =>
    [...scope.querySelectorAll('fieldset label')].find(l => l.textContent?.includes(text))!.querySelector<HTMLInputElement>('input')!;
  const OWN = "Change the part's own setting — every configuration that uses it";

  it('a recovery row defaults to the override scope, and each scope edits only its own layer; an equal override disappears; Reset is one step', async () => {
    const { tree, mount, c6 } = await seedStarterSession();
    const chute = chuteOf(tree);
    const override = { deployEvent: 'ejection', deployAltitude: 200, deployDelay: 0 };
    await seedStarterSession({ edit: () => updateNode(tree, chute.id!, { deployEvent: 'altitude', deployAltitude: 91.44, deployDelay: 0 }),
      over: { configLayers: 1, activeConfigId: 'a', detachedOverrides: {}, savedConfigs: ['a', 'b'].map(id => ({
        id, name: id.toUpperCase(), isDefault: id === 'a', motors: { [mount]: c6 }, deployments: { [chute.id!]: override } })) } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const row = host.querySelector<HTMLElement>(`[id="cfg-part-${chute.id!}"]`)!;
    expect(row.textContent).toContain('Own setting: Altitude (descending), 91.44 m');
    expect(row.textContent).toContain('This configuration: overridden — Motor ejection charge');
    expect(row.querySelector('fieldset')).toBeNull();
    await act(async () => { button(row, 'Edit…').click(); });
    expect(row.querySelector('fieldset legend')!.textContent).toBe('Apply changes to');
    expect([...row.querySelectorAll('fieldset label')].map(l => l.textContent?.trim())).toEqual([OWN, 'Override for “A” only']);
    expect(radio(row, 'Override for').checked).toBe(true);
    const event = () => row.querySelector<HTMLSelectElement>('.config-part-editor select')!;
    expect(event().value).toBe('ejection');
    // Own setting: the tree default changes; neither configuration's override moves.
    await act(async () => { radio(row, OWN).click(); });
    expect(event().value).toBe('altitude');
    await choose(event(), 'apogee');
    let state = read();
    expect(findNode(state.tree, chute.id!)!['deployEvent']).toBe('apogee');
    for (const config of state.savedConfigs!) expect(config.deployments![chute.id!]).toEqual(override);
    expect(row.textContent).toContain('Own setting: Apogee');
    await act(async () => { button(host, '↩ Undo').click(); });
    expect(findNode(read().tree, chute.id!)!['deployEvent']).toBe('altitude');
    // Override: only the active configuration's layer changes.
    await act(async () => { radio(row, 'Override for').click(); });
    await choose(event(), 'launch');
    state = read();
    expect(state.savedConfigs![0]!.deployments![chute.id!]).toEqual({ ...override, deployEvent: 'launch' });
    expect(state.savedConfigs![1]!.deployments![chute.id!]).toEqual(override);
    expect(findNode(state.tree, chute.id!)).toMatchObject({ deployEvent: 'altitude', deployAltitude: 91.44, deployDelay: 0 });
    expect(row.textContent).toContain('This configuration: overridden — Launch');
    expect(button(row, 'Use the override everywhere')).toBeTruthy();
    // Typing the override back to the own setting removes it when the gesture ends.
    await choose(event(), 'altitude');
    const altitude = row.querySelector<HTMLInputElement>('[aria-label="Parachute deploy altitude (m)"]')!;
    await act(async () => { altitude.focus(); });
    for (const prefix of ['9', '91', '91.4', '91.44']) await type(altitude, prefix);
    expect(read().savedConfigs![0]!.deployments![chute.id!]).toEqual({ deployEvent: 'altitude', deployAltitude: 91.44, deployDelay: 0 });
    await act(async () => { altitude.blur(); });
    expect(read().savedConfigs![0]!.deployments![chute.id!]).toBeUndefined();
    expect(row.textContent).toContain('This configuration: uses own setting');
    expect([...row.querySelectorAll('button')].some(b => b.textContent === 'Use the override everywhere')).toBe(false);
    // The typed gesture was one step: Undo restores the override as it was before typing.
    await act(async () => { button(host, '↩ Undo').click(); });
    expect(read().savedConfigs![0]!.deployments![chute.id!]).toEqual({ ...override, deployEvent: 'altitude' });
    // Keyboard: the Reset button goes with the override; focus stays in the row, on Edit… (review of CFG-2).
    const reset = button(row, 'Reset to own setting');
    await act(async () => { reset.focus(); reset.click(); });
    expect(document.activeElement).toBe(button(row, 'Edit…'));
    expect([...row.querySelectorAll('button')].some(b => b.textContent === 'Reset to own setting')).toBe(false);
    state = read();
    expect(state.savedConfigs![0]!.deployments![chute.id!]).toBeUndefined();
    expect(state.savedConfigs![1]!.deployments![chute.id!]).toEqual(override);
    await act(async () => { button(host, '↩ Undo').click(); });
    expect(read().savedConfigs![0]!.deployments![chute.id!]).toEqual({ ...override, deployEvent: 'altitude' });
  }, 60_000);

  it('a stage row edits its own separation without touching overrides, Escape cancels, and the top stage has no row', async () => {
    const { tree, mount, c6 } = await seedStarterSession();
    const staged = addStage(tree).tree;
    const [top, booster] = staged.components as [ComponentNode, ComponentNode];
    const sep = { separationEvent: 'launch', separationDelay: 3, separationAltitude: 200 };
    await seedStarterSession({ edit: () => staged, over: { configLayers: 1, activeConfigId: 'a', detachedOverrides: {},
      savedConfigs: [{ id: 'a', name: 'A', isDefault: true, motors: { [mount]: c6 }, separations: { [booster.id!]: sep } }] } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    expect(host.querySelector(`[id="cfg-part-${top.id!}"]`)).toBeNull();
    const row = host.querySelector<HTMLElement>(`[id="cfg-part-${booster.id!}"]`)!;
    expect(row.closest('section')!.getAttribute('aria-label')).toBe('Stages');
    expect(host.querySelector(`[id="cfg-part-${chuteOf(staged).id!}"] strong`)!.textContent).toBe('Parachute (in Sustainer)');
    expect(row.textContent).toContain('This configuration: overridden — Launch, delay 3 s');
    await act(async () => { button(row, 'Edit…').click(); });
    await act(async () => { radio(row, OWN).click(); });
    const delay = row.querySelector<HTMLInputElement>('[aria-label="Booster separation delay (s)"]')!;
    await act(async () => { delay.focus(); });
    await type(delay, '4');
    expect(findNode(read().tree, booster.id!)!['separationDelay']).toBe(4);
    await act(async () => { delay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(findNode(read().tree, booster.id!)!['separationDelay'] ?? 0).toBe(0);
    expect(button(host, 'Undo').disabled).toBe(true);
    await act(async () => { delay.focus(); });
    await type(delay, '2');
    await act(async () => { delay.blur(); });
    const state = read();
    expect(findNode(state.tree, booster.id!)!['separationDelay']).toBe(2);
    expect(state.savedConfigs![0]!.separations![booster.id!]).toEqual(sep);
  }, 60_000);

  it('section resets clear one family of the active configuration in ONE undo step each', async () => {
    const { tree, mount, c6 } = await seedStarterSession();
    const staged = addStage(tree).tree;
    const booster = staged.components[1]!;
    const chute = chuteOf(staged);
    const maps = {
      deployments: { [chute.id!]: { deployEvent: 'apogee', deployAltitude: 200, deployDelay: 1 } },
      separations: { [booster.id!]: { separationEvent: 'launch', separationDelay: 3, separationAltitude: 200 } },
      ignitions: { [mount]: { event: 'launch' as const, delay: 2 } },
    };
    await seedStarterSession({ edit: () => staged, over: { configLayers: 1, activeConfigId: 'a', detachedOverrides: {},
      savedConfigs: ['a', 'b'].map(id => ({ id, name: id, isDefault: id === 'a', motors: { [mount]: c6 }, ...maps })) } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await settle(450);
    expect(button(host, 'Undo').disabled).toBe(true);
    const recovery = 'Reset all recovery overrides in this configuration';
    const stage = 'Reset all stage overrides in this configuration';
    const has = (text: string) => [...host.querySelectorAll('button')].some(b => b.textContent === text);
    // Keyboard: each section reset removes its own button; focus lands on that section's heading.
    const heading = (label: string) => host.querySelector<HTMLElement>(`section[aria-label="${label}"] h3`)!;
    const recoveryReset = button(host, recovery);
    await act(async () => { recoveryReset.focus(); recoveryReset.click(); });
    expect(document.activeElement).toBe(heading('Recovery'));
    let state = read();
    expect(state.savedConfigs![0]).toMatchObject({ deployments: {}, separations: maps.separations, ignitions: maps.ignitions });
    expect(state.savedConfigs![1]).toMatchObject(maps);
    expect(has(recovery)).toBe(false);
    const stageReset = button(host, stage);
    await act(async () => { stageReset.focus(); stageReset.click(); });
    expect(document.activeElement).toBe(heading('Stages'));
    state = read();
    expect(state.savedConfigs![0]).toMatchObject({ deployments: {}, separations: {}, ignitions: maps.ignitions });
    expect(has(stage)).toBe(false);
    await act(async () => { button(host, '↩ Undo').click(); });
    expect(read().savedConfigs![0]).toMatchObject({ deployments: {}, separations: maps.separations });
    await act(async () => { button(host, '↩ Undo').click(); });
    expect(read().savedConfigs![0]).toMatchObject(maps);
    expect(button(host, 'Undo').disabled).toBe(true);
    expect(has(recovery) && has(stage)).toBe(true);
  }, 60_000);

  it('Dec21:S7f-b4 the motor card knows that a design without a lower stage never supplies its burnout', async () => {
    const { tree, mount } = await seedStarterSession();
    await seedStarterSession({ edit: () => ({ ...tree, ignitionDefaults: { [mount]: { event: 'burnout', delay: 2 } } }),
      over: { configLayers: 1 } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const text = host.querySelector(`[id="cfg-mount-${mount}"]`)!.textContent!;
    expect(text.slice(text.indexOf('Ignition:'))).toMatch(/^Ignition: uses the mount's own setting — Does not ignite because no lower stage supplies/);
  });

  it('ignition: the scope pair shows only with an owner, defaults to own unless overridden, and each scope edits only its layer', async () => {
    const { tree, mount, c6 } = await seedStarterSession();
    await seedStarterSession({ edit: () => ({ ...tree, ignitionDefaults: { [mount]: { event: 'automatic', delay: 0 } } }),
      over: { configLayers: 1, activeConfigId: 'a', detachedOverrides: {}, savedConfigs: [
        { id: 'a', name: 'A', isDefault: true, motors: { [mount]: c6 } },
        { id: 'b', name: 'B', isDefault: false, motors: { [mount]: c6 }, ignitions: { [mount]: { event: 'launch', delay: 3 } } },
      ] } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const card = () => host.querySelector(`[id="cfg-mount-${mount}"]`)!;
    expect(card().querySelector('fieldset legend')!.textContent).toBe('Ignition changes apply to');
    expect(radio(card(), OWN).checked).toBe(true);
    const select = () => card().querySelector<HTMLSelectElement>(`[id="ignition-${mount}"]`)!;
    await choose(select(), 'never');
    let state = read();
    expect(state.tree.ignitionDefaults![mount]).toEqual({ event: 'never', delay: 0 });
    expect(state.savedConfigs![0]!.ignitions?.[mount]).toBeUndefined();
    expect(state.savedConfigs![1]!.ignitions![mount]).toEqual({ event: 'launch', delay: 3 });
    expect(card().textContent).toContain("Ignition: uses the mount's own setting — Never");
    await act(async () => { radio(card(), 'Override for “A” only').click(); });
    await choose(select(), 'launch');
    state = read();
    expect(state.savedConfigs![0]!.ignitions![mount]).toEqual({ event: 'launch', delay: 0 });
    expect(state.tree.ignitionDefaults![mount]).toEqual({ event: 'never', delay: 0 });
    expect(card().textContent).toContain('Ignition: overridden here — Launch + delay (timer); own setting: Never');
    // Switching to a configuration that overrides opens in the override scope.
    const chooser = host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!;
    await choose(chooser, 'b');
    expect(radio(card(), 'Override for “B” only').checked).toBe(true);
    expect(select().value).toBe('launch');
    // Keyboard: the card's Reset goes with the override; focus moves to the ignition select.
    const cardReset = button(card() as HTMLElement, 'Reset to own setting');
    await act(async () => { cardReset.focus(); cardReset.click(); });
    expect(read().savedConfigs!.find(c => c.id === 'b')!.ignitions?.[mount]).toBeUndefined();
    expect(select().value).toBe('never');
    expect(document.activeElement).toBe(select());
  }, 60_000);

  // Review of CFG-2 (medium): after Delete the working settings own the
  // overrides while saved configurations remain, whether or not they still
  // hold one. An override edited back to the own setting must not turn the
  // user's chosen override scope into an own-setting edit.
  const deleteA = async (host: HTMLElement) => {
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label^="Delete A"]')!.click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label^="Confirm delete A"]')!.click(); });
  };

  it('after Delete, an ignition override edited back to the own setting keeps the working-settings scope', async () => {
    const { tree, mount, c6 } = await seedStarterSession();
    const own = { event: 'automatic' as const, delay: 0 };
    await seedStarterSession({ edit: () => ({ ...tree, ignitionDefaults: { [mount]: own } }),
      over: { configLayers: 1, activeConfigId: 'a', detachedOverrides: {}, savedConfigs: [
        { id: 'a', name: 'A', isDefault: true, motors: { [mount]: c6 }, ignitions: { [mount]: { event: 'launch', delay: 0 } } },
        { id: 'b', name: 'B', isDefault: false, motors: { [mount]: c6 } },
      ] } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await deleteA(host);
    const card = () => host.querySelector(`[id="cfg-mount-${mount}"]`)!;
    const select = () => card().querySelector<HTMLSelectElement>(`[id="ignition-${mount}"]`)!;
    const WORKING = 'Override in the working settings only';
    expect(radio(card(), WORKING).checked).toBe(true);
    expect(select().value).toBe('launch');
    await choose(select(), 'automatic');
    expect(read().detachedOverrides?.ignitions?.[mount]).toBeUndefined();
    await choose(select(), 'never');
    const state = read();
    expect(state.detachedOverrides!.ignitions![mount]).toEqual({ event: 'never', delay: 0 });
    expect(state.tree.ignitionDefaults![mount]).toEqual(own);
    expect(state.savedConfigs!.map(c => [c.id, c.ignitions?.[mount]])).toEqual([['b', undefined]]);
    expect(radio(card(), WORKING).checked).toBe(true);
  }, 60_000);

  it('after Delete, a recovery override edited back to the own setting keeps the working-settings scope', async () => {
    const { tree, mount, c6 } = await seedStarterSession();
    const chute = chuteOf(tree);
    const own = { deployEvent: 'ejection', deployAltitude: 200, deployDelay: 0 };
    await seedStarterSession({ edit: () => updateNode(tree, chute.id!, own),
      over: { configLayers: 1, activeConfigId: 'a', detachedOverrides: {}, savedConfigs: [
        { id: 'a', name: 'A', isDefault: true, motors: { [mount]: c6 }, deployments: { [chute.id!]: { ...own, deployEvent: 'apogee' } } },
        { id: 'b', name: 'B', isDefault: false, motors: { [mount]: c6 } },
      ] } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await deleteA(host);
    const row = host.querySelector<HTMLElement>(`[id="cfg-part-${chute.id!}"]`)!;
    expect(row.textContent).toContain('The working settings: overridden — Apogee');
    await act(async () => { button(row, 'Edit…').click(); });
    const WORKING = 'Override in the working settings only';
    expect(radio(row, WORKING).checked).toBe(true);
    const event = () => row.querySelector<HTMLSelectElement>('.config-part-editor select')!;
    expect(event().value).toBe('apogee');
    await choose(event(), 'ejection');
    expect(read().detachedOverrides?.deployments?.[chute.id!]).toBeUndefined();
    await choose(event(), 'launch');
    const state = read();
    expect(state.detachedOverrides!.deployments![chute.id!]).toEqual({ ...own, deployEvent: 'launch' });
    expect(findNode(state.tree, chute.id!)).toMatchObject(own);
    expect(state.savedConfigs!.map(c => [c.id, c.deployments?.[chute.id!]])).toEqual([['b', undefined]]);
    expect(radio(row, WORKING).checked).toBe(true);
  }, 60_000);

  it('ignition: the override scope a card opens in is pinned at the first edit, without touching the radios', async () => {
    const { tree, mount, c6 } = await seedStarterSession();
    const own = { event: 'launch' as const, delay: 0 };
    await seedStarterSession({ edit: () => ({ ...tree, ignitionDefaults: { [mount]: own } }),
      over: { configLayers: 1, activeConfigId: 'a', detachedOverrides: {}, savedConfigs: [
        { id: 'a', name: 'A', isDefault: true, motors: { [mount]: c6 }, ignitions: { [mount]: { event: 'launch', delay: 2 } } },
      ] } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const card = () => host.querySelector(`[id="cfg-mount-${mount}"]`)!;
    const OVERRIDE = 'Override for “A” only';
    expect(radio(card(), OVERRIDE).checked).toBe(true);
    // Typing the delay back to the own setting removes the override when the gesture ends.
    const delay = card().querySelector<HTMLInputElement>('[aria-label^="Ignition delay for"]')!;
    await act(async () => { delay.focus(); });
    await type(delay, '0');
    await act(async () => { delay.blur(); });
    expect(read().savedConfigs![0]!.ignitions?.[mount]).toBeUndefined();
    expect(radio(card(), OVERRIDE).checked).toBe(true);
    await choose(card().querySelector<HTMLSelectElement>(`[id="ignition-${mount}"]`)!, 'never');
    const state = read();
    expect(state.savedConfigs![0]!.ignitions![mount]).toEqual({ event: 'never', delay: 0 });
    expect(state.tree.ignitionDefaults![mount]).toEqual(own);
  }, 60_000);

  it('with no configuration and no working overrides, a row edits only the own setting (no radios)', async () => {
    const { tree } = await seedStarterSession();
    const chute = chuteOf(tree);
    await seedStarterSession({ edit: () => tree, over: { configLayers: 1, activeConfigId: null, savedConfigs: [], detachedOverrides: {} } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const row = host.querySelector<HTMLElement>(`[id="cfg-part-${chute.id!}"]`)!;
    // No configuration exists, so the row does not claim one (review of CFG-2).
    expect(row.textContent).toContain('The working settings: uses own setting');
    expect(row.textContent).not.toContain('This configuration');
    await act(async () => { button(row, 'Edit…').click(); });
    expect(row.querySelector('fieldset')).toBeNull();
    expect(host.querySelector('.mount-card fieldset')).toBeNull();
    await choose(row.querySelector<HTMLSelectElement>('.config-part-editor select')!, 'apogee');
    const state = read();
    expect(findNode(state.tree, chute.id!)!['deployEvent']).toBe('apogee');
    expect(state.detachedOverrides).toEqual({});
  }, 60_000);

  it.each([false, true])('the Launch warning Show opens the recovery row and focuses Edit… (reduced motion %s)', async reduced => {
    const { tree, mount, c6 } = await seedStarterSession();
    const chute = chuteOf(tree);
    await seedStarterSession({ edit: () => updateNode(tree, chute.id!, { deployEvent: 'altitude', deployAltitude: 91.44, deployDelay: 0 }),
      over: { configLayers: 1, activeConfigId: 'a', detachedOverrides: {}, savedConfigs: [{ id: 'a', name: 'A', isDefault: true,
        motors: { [mount]: c6 }, deployments: { [chute.id!]: { deployEvent: 'ejection', deployAltitude: 200, deployDelay: 0 } } }] } });
    const matchMedia = window.matchMedia.bind(window);
    const media = vi.spyOn(window, 'matchMedia').mockImplementation(query => {
      const result = matchMedia(query);
      if (query === '(prefers-reduced-motion: reduce)') Object.defineProperty(result, 'matches', { value: reduced });
      return result;
    });
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
    try {
      const host = await mountApp();
      await waitFor(() => !!host.querySelector('#launch-override-vitals'), 'recovery warning');
      // First opens the tab; second works while already on Motors & Configuration.
      for (let i = 0; i < 2; i++) {
        scroll.mockClear();
        const show = host.querySelector('#launch-override-vitals')!.parentElement!.querySelector<HTMLButtonElement>('button')!;
        await act(async () => show.click());
        const row = host.querySelector(`[id="cfg-part-${chute.id!}"]`)!;
        expect(host.querySelector('.motors-layout')).not.toBeNull();
        expect(document.activeElement).toBe(row.querySelector('.config-part-actions button'));
        expect(document.activeElement!.textContent).toBe('Edit…');
        expect(scroll).toHaveBeenCalledWith({ block: 'center', behavior: reduced ? 'instant' : 'smooth' });
        expect(scroll.mock.contexts.at(-1)).toBe(row);
      }
    } finally {
      scroll.mockRestore();
      media.mockRestore();
    }
  }, 60_000);
});

/**
 * CFG-3 (CFG-SPEC B1/A4, ruling D2a): Design shows deployment and the nozzle
 * exit read-only; each link lands on its one editor on Motors & Configuration,
 * scrolled into view without smooth scrolling under reduced motion.
 */
describe('CFG-3 Design links to Motors & Configuration', () => {
  it.each([false, true])('the deployment link focuses the row\'s Edit… and the nozzle link focuses the stage field (reduced motion %s)', async reduced => {
    const { tree, mount, c6 } = await seedStarterSession();
    const chute = tree.components[0]!.children!.flatMap(n => [n, ...(n.children ?? [])]).find(n => n.type === 'parachute')!;
    const stage = tree.components[0]!;
    await seedStarterSession({ edit: () => updateNode(tree, stage.id!, { nozzleExitDiameter: 0.005 }),
      over: { configLayers: 1, activeConfigId: 'a', detachedOverrides: {},
        savedConfigs: [{ id: 'a', name: 'A', isDefault: true, motors: { [mount]: c6 } }] } });
    const matchMedia = window.matchMedia.bind(window);
    const media = vi.spyOn(window, 'matchMedia').mockImplementation(query => {
      const result = matchMedia(query);
      if (query === '(prefers-reduced-motion: reduce)') Object.defineProperty(result, 'matches', { value: reduced });
      return result;
    });
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
    try {
      const host = await mountApp();
      const select = async (name: string) => {
        await openTab(host, 'Design');
        await act(async () => { [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')]
          .find(r => r.querySelector('.tree-label')?.textContent === name)!.click(); });
      };
      await select(chute.name!);
      scroll.mockClear();
      await act(async () => { button(host.querySelector<HTMLElement>('[role="group"][aria-label="Deployment"]')!, 'Set on Motors & Configuration ▸').click(); });
      const row = host.querySelector(`[id="cfg-part-${chute.id!}"]`)!;
      expect(host.querySelector('.motors-layout')).not.toBeNull();
      expect(document.activeElement).toBe(row.querySelector('.config-part-actions button'));
      expect(scroll).toHaveBeenCalledWith({ block: 'center', behavior: reduced ? 'instant' : 'smooth' });
      expect(scroll.mock.contexts.at(-1)).toBe(row);

      await select(stage.name!);
      expect(host.querySelector('input[aria-label^="Nozzle exit diameter"]')).toBeNull();
      const nozzle = host.querySelector<HTMLElement>('[role="group"][aria-label="Nozzle exit"]')!;
      expect(nozzle.textContent).toContain('Nozzle exit: 5 mm');
      scroll.mockClear();
      await act(async () => { button(nozzle, 'edit on Motors & Configuration ▸').click(); });
      const field = document.getElementById(`cfg-nozzle-${stage.id!}`) as HTMLInputElement;
      expect(host.querySelector('.motors-layout')).not.toBeNull();
      expect(document.activeElement).toBe(field);
      expect(field.value).toBe('5');
      expect(scroll).toHaveBeenCalledWith({ block: 'center', behavior: reduced ? 'instant' : 'smooth' });
    } finally {
      scroll.mockRestore();
      media.mockRestore();
    }
  }, 60_000);
});

describe('the Batch simulate button', () => {
  const batchButton = (host: HTMLElement) => button(host, 'Batch simulate motors…');

  it('S3a-12 limits ignition receipts to installed motors and swept targets', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const other = 'refused-background';
    const node = findNode(tree, mount)!;
    const parent = tree.components[0]!.children!.find(n => n.children?.some(c => c.id === mount))!;
    parent.children!.push({ ...node, id: other, name: 'Refused outboard' });
    const motor = testMotor(false, 5);
    const mounted = { ...motor, spec: { ...motor.spec, diameter: 0.018, length: 0.07, cgX: 0.035 } };
    const motors = { [mount]: mounted, [other]: mounted };
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree: { ...tree, ignitionDefaults: { [other]: { event: 'automatic', delay: 0 } } },
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
      configLayers: 1, detachedOverrides: {}, activeConfigId: 'a', mountMotors: motors,
      savedConfigs: [{ id: 'a', name: 'Overridden ignition', isDefault: true, motors,
        ignitions: { [other]: { event: 'launch', delay: 1 } } }],
    }));
    const originalBuild = (await vi.importActual<typeof import('./services/buildDesign.js')>('./services/buildDesign.js')).buildDesign;
    vi.mocked(buildDesign).mockImplementation((...args) => ({
      ...originalBuild(...args), motorFailures: [{ mountId: other, text: 'Kernel refused this motor (test)' }],
    }));
    try {
      const host = await mountApp();
      await openTab(host, 'Motors & Configuration');
      await settle(50);
      await act(async () => { batchButton(host).click(); });
      expect(batchDialog!.refusedMountIds).toContain(other);
      expect(batchDialog!.overrideSummaryForMount!(mount)).toBeNull();
      expect(batchDialog!.configurationForMount!(mount).flightOverrides).toEqual([]);
      const replacement = batchDialog!.configurationForMount!(other).flightOverrides;
      expect(replacement).toEqual([expect.objectContaining({ family: 'ignition', partName: 'Refused outboard',
        flies: { event: 'launch', delay: 1 } })]);
      expect(batchDialog!.overrideSummaryForMount!(other)?.records).toEqual(replacement);
      expect(host.querySelector('#launch-override-vitals')).toBeNull();
    } finally { vi.mocked(buildDesign).mockImplementation(originalBuild); }
  }, 30000);

  it('Round 2 passes ignition overrides for empty candidate mounts to Batch and its receipts', async () => {
    const { tree, mount } = await seedStarterSession();
    await seedStarterSession({ edit: () => ({ ...tree, ignitionDefaults: { [mount]: { event: 'automatic', delay: 0 } } }),
      over: { configLayers: 1, detachedOverrides: {}, activeConfigId: 'a', mountMotors: {},
        savedConfigs: [{ id: 'a', name: 'Empty targets', isDefault: true, motors: {},
          ignitions: { [mount]: { event: 'launch', delay: 1 } } }] } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await settle(50);
    await act(async () => { batchButton(host).click(); });
    expect(batchDialog!.assignedIgnitions[mount]).toEqual({ event: 'launch', delay: 1 });
    const records = batchDialog!.configurationForMount!(undefined, [mount]).flightOverrides!;
    expect(records).toContainEqual(expect.objectContaining({ family: 'ignition', flies: { event: 'launch', delay: 1 } }));
    expect(batchDialog!.overrideSummaryForMount!(undefined, [mount])?.records).toEqual(records);
  }, 30000);

  it.each([['nothing', undefined], ['a motor', 1], ['a motor the app could not match', undefined]] as const)(
    'Dec21:S7c-1 a Batch candidate marks its stage as a Launch of the row would (the stage held %s)', async (held, stagesOff) => {
    const { tree, mount, c6 } = await seedStarterSession();
    const stage = tree.components.find(n => n.type === 'stage')!;
    const motors = held === 'a motor' ? { [mount]: c6 } : {};
    const refs = held === 'a motor the app could not match'
      ? { unmatched: ['Z99'], unmatchedRefs: { [mount]: { designation: 'Z99', manufacturer: 'Unknown', diameter: 0.018, length: 0.07, delay: 5 } } } : {};
    await seedStarterSession({ edit: () => tree, over: { configLayers: 1, detachedOverrides: {}, activeConfigId: 'a', mountMotors: motors,
      savedConfigs: [{ id: 'a', name: 'Left out', isDefault: true, motors, ...refs, stageActiveness: { [stage.id!]: false } }] } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await settle(50);
    await act(async () => { batchButton(host).click(); });
    expect(batchDialog!.configurationForMount!(mount).inactiveStagesFlown?.length).toBe(stagesOff);
    expect(batchDialog!.configurationForMount!(undefined, [mount]).inactiveStagesFlown?.length).toBe(stagesOff);
  }, 30000);

  it('FC-4 passes effective recovery and ignition to Batch while defaults stay editable', async () => {
    const { tree, mount, c6 } = await seedStarterSession();
    const chute = tree.components[0]!.children!.flatMap(n => [n, ...(n.children ?? [])]).find(n => n.type === 'parachute')!;
    const defaults = updateNode(tree, chute.id!, { deployEvent: 'altitude', deployAltitude: 91.44 });
    await seedStarterSession({ edit: () => ({ ...defaults, ignitionDefaults: { [mount]: { event: 'automatic', delay: 0 } } }),
      over: { configLayers: 1, detachedOverrides: {}, activeConfigId: 'a', mountMotors: { [mount]: c6 },
        savedConfigs: [{ id: 'a', name: 'Layered', isDefault: true, motors: { [mount]: c6 },
          deployments: { [chute.id!]: { deployEvent: 'ejection', deployAltitude: 200, deployDelay: 0 } },
          ignitions: { [mount]: { event: 'launch', delay: 2 } } }] } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await settle(50);
    await act(async () => { batchButton(host).click(); });
    expect(batchDialog!.assignedIgnitions).toEqual({ [mount]: { event: 'launch', delay: 2 } });
    expect(batchDialog!.assignedMountMotors[mount]!.ignition).toEqual({ event: 'launch', delay: 2 });
    expect(findNode(batchDialog!.tree, chute.id!)!['deployEvent']).toBe('ejection');
    await act(async () => { batchDialog!.onClose(); });
    await settle(450);
    expect(findNode(peekSession()!.tree, chute.id!)!['deployAltitude']).toBe(91.44);
  }, 30000);

  it('FC-4 ignition override edits undo and redo atomically; Delete keeps them and None clears them', async () => {
    const { tree, mount, c6 } = await seedStarterSession();
    await seedStarterSession({ edit: () => ({ ...tree, ignitionDefaults: { [mount]: { event: 'automatic', delay: 0 } } }),
      over: { configLayers: 1, detachedOverrides: {}, activeConfigId: 'a', mountMotors: { [mount]: c6 },
        savedConfigs: [{ id: 'a', name: 'Layered', isDefault: true, motors: { [mount]: c6 },
          ignitions: { [mount]: { event: 'launch', delay: 2 } } }] } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const select = () => host.querySelector<HTMLSelectElement>(`#ignition-${mount}`)!;
    const choose = async (event: string) => act(async () => { select().value = event; select().dispatchEvent(new Event('change', { bubbles: true })); });
    await choose('never');
    expect(select().value).toBe('never');
    await act(async () => { button(host, '↩ Undo').click(); });
    expect(select().value).toBe('launch');
    await act(async () => { button(host, '↪ Redo').click(); });
    expect(select().value).toBe('never');
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label^="Delete Layered"]')!.click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label^="Confirm delete Layered"]')!.click(); });
    expect(select().value).toBe('never');
    await settle(450);
    expect(peekSession()!.detachedOverrides?.ignitions?.[mount]).toEqual({ event: 'never', delay: 2 });
    expect(peekSession()!.tree.ignitionDefaults?.[mount]).toEqual({ event: 'automatic', delay: 0 });
    await act(async () => { button(host, '⏏ Unload').click(); });
    await settle(450);
    expect(peekSession()!.detachedOverrides).toEqual({});
  }, 30000);

  it('on a staged rocket is off, and says why ON SCREEN, not only in a tooltip', async () => {
    await seedStarterSession({ edit: (t) => addStage(t).tree });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await settle(50);
    const b = batchButton(host);
    expect(b.disabled).toBe(true);
    const reason = /^Batch simulation is not available here: (.+)\.$/.exec(b.title)?.[1];
    expect(reason).toBeTruthy();
    // The same reason, as visible text beside the button.
    expect(host.textContent).toContain(`Batch simulation is not available here — ${reason}.`);
    expect(reason).toBe('the motor combinations explode on a staged rocket');
  }, 30000);

  it('on a rocket with a mount and NO motor loaded is on, and opens the batch dialog', async () => {
    await seedStarterSession({ over: { mountMotors: {} } });
    const host = await mountApp();
    await openTab(host, 'Fly');
    expect(host.querySelector<HTMLButtonElement>('.fly-compare')).not.toBeNull();
    await openTab(host, 'Motors & Configuration');
    await settle(50);
    const b = batchButton(host);
    expect(b.disabled).toBe(false);
    expect(host.textContent).not.toContain('Batch simulation is not available here');
    // The dialog opens on the same condition, or the button enables and then
    // renders nothing — the original "nothing happens".
    await act(async () => { b.click(); });
    expect(host.querySelector('[role="dialog"][aria-label="Batch simulate motors"]')).not.toBeNull();
  }, 30000);

  /**
   * The dialog is handed each loaded motor by the id the nozzle database is
   * keyed on — an imported EX motor by its ex: id, the expression the
   * nozzle-follow rule reads (batchSweep.batchMotorIds, flown against it in
   * batchSweep.test.ts). App read `motorId` alone until the 2026-09-22 audit,
   * which kept every EX motor out of the sweep's nozzle rule on both sides;
   * BatchSimulate.test.tsx held App's call as a string match.
   */
  it('hands the dialog an imported motor by its ex: id', async () => {
    const { tree, mount, c6 } = await seedStarterSession();
    const { motorId: _catalogue, ...meta } = c6.meta;
    await seedStarterSession({
      edit: () => tree,
      over: { mountMotors: { [mount]: { ...c6, meta: { ...meta, manufacturer: 'EX', exMotorId: 'ex:test-c6' } } } },
    });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await settle(50);
    await act(async () => { batchButton(host).click(); });
    expect(batchDialog?.assignedMotorIds).toEqual({ [mount]: 'ex:test-c6' });
  }, 30000);
});

/**
 * A PANEL'S HEADER ROW WRAPS (reported 2026-09-01: "the new scale button pushes
 * the redo button out of the components panel"). Four panel headers share
 * `.panel-head`, whose rule wraps (panelHeadWrap.test.ts checks the rule);
 * here each is found in the app as drawn — Components and Rocket on Design,
 * Drag analysis on Results, and the Launch report once a flight has flown —
 * carrying the class and no inline flex of its own.
 */
describe('the panel header rows', () => {
  it('names plots after the flown rocket and motor even after the rocket is renamed', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Flown rocket');
    await act(async () => { button(host, 'Launch').click(); });
    await waitFor(() => !!host.querySelector('.chart-panel h3'), 'flight plots');
    const report = [...host.querySelectorAll('h2')].find((h) => h.textContent?.startsWith('Launch report'))!;
    const identity = report.textContent!.replace('Launch report — ', '');
    expect(identity).toContain('Flown rocket · ');
    for (const h of host.querySelectorAll('.chart-panel h3')) expect(h.textContent).toContain(identity);
    await openTab(host, 'Design');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Edited rocket');
    await openTab(host, 'Results');
    expect(host.querySelectorAll('.charts-grid h3').length).toBeGreaterThan(0);
    for (const h of host.querySelectorAll('.charts-grid h3')) {
      expect(h.textContent).toContain(identity);
      expect(h.textContent).not.toContain('Edited rocket');
    }
  }, 30000);

  const headOf = (host: HTMLElement, title: string): HTMLElement => {
    const h2 = [...host.querySelectorAll('h2')].find((h) => h.textContent?.trim().startsWith(title));
    if (!h2) throw new Error(`no panel "${title}"`);
    return h2.parentElement!;
  };
  const expectWrapping = (row: HTMLElement, title: string) => {
    expect(row.className, title).toBe('panel-head');
    expect(row.getAttribute('style') ?? '', title).not.toMatch(/display:\s*flex/);
  };

  it('carry .panel-head, on every panel that has one', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    expectWrapping(headOf(host, 'Components'), 'Components');
    expectWrapping(headOf(host, 'Rocket'), 'Rocket');
    // Drag analysis sits on Design since CFG-3 (ruling D5).
    expectWrapping(headOf(host, 'Drag analysis'), 'Drag analysis');
    await act(async () => {
      [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Launch')!.click();
    });
    await waitFor(() => [...host.querySelectorAll('h2')].some((h) => h.textContent?.startsWith('Launch report')),
      'the launch report');
    expectWrapping(headOf(host, 'Launch report'), 'Launch report');
  }, 30000);
});

/**
 * CFG-3 (CFG-SPEC B2, ruling D5): Drag analysis is a property of the geometry,
 * so it moved from Results to Design, under the rocket, collapsed until asked
 * for, and keeps the user's open/closed choice across workspaces for the session.
 */
describe('Drag analysis on Design', () => {
  const dragHead = (host: HTMLElement) =>
    [...host.querySelectorAll('h2')].find((h) => h.textContent?.trim() === 'Drag analysis')?.parentElement ?? null;
  it('sits under the rocket on Design, collapsed, keeps its state across tabs, and is gone from Results', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await waitFor(() => dragHead(host) !== null, 'the drag panel');
    const head = dragHead(host)!;
    // In Design's main column, after the rocket panel.
    const main = head.closest('main')!;
    expect(main.querySelector('.hero-panel')).not.toBeNull();
    expect(main.querySelector('.hero-panel')!.compareDocumentPosition(head) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const toggle = head.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toBe('Show CD vs Mach');
    await act(async () => { toggle.click(); });
    expect(dragHead(host)!.querySelector('button[aria-expanded]')!.getAttribute('aria-expanded')).toBe('true');
    await openTab(host, 'Results');
    expect(dragHead(host)).toBeNull();
    await act(async () => { button(host, 'Launch').click(); });
    await waitFor(() => [...host.querySelectorAll('h2')].some((h) => h.textContent?.startsWith('Launch report')), 'the launch report');
    expect(dragHead(host)).toBeNull();
    await openTab(host, 'Design');
    expect(dragHead(host)!.querySelector('button[aria-expanded]')!.getAttribute('aria-expanded')).toBe('true');
  }, 30000);
});

/**
 * CFG-3 (CFG-SPEC B3, ruling D3): the strip's Motor item became a Flight item
 * naming the configuration Launch flies, then its motor; Unload and "+N" stay.
 */
describe('the vitals strip Flight item', () => {
  type Over = (mount: string, mm: MountMotor) => Record<string, unknown>;
  const cases: [string, Over, string, string[]][] = [
    ['a named configuration',
      (m, mm) => ({ savedConfigs: [{ id: 'c', name: 'Club field', isDefault: true, motors: { [m]: mm } }], activeConfigId: 'c' }),
      'Club field · F67-9C', ['Flight configuration “Club field”', 'AeroTech F67-9C, 9 s delay (F67-9C)']],
    ['an unnamed configuration',
      (m, mm) => ({ savedConfigs: [{ id: 'c', name: null, isDefault: true, motors: { [m]: mm } }], activeConfigId: 'c' }),
      'F67-9C', ['Flight configuration “[F67-9C]”', 'AeroTech F67-9C, 9 s delay (F67-9C)']],
    ['detached working settings beside a saved configuration',
      (m, mm) => ({ savedConfigs: [{ id: 'c', name: 'Other', isDefault: true, motors: { [m]: mm } }], activeConfigId: null }),
      'Working settings · F67-9C', ['Working settings (not saved', 'AeroTech F67-9C, 9 s delay (F67-9C)']],
    // CFG-3 review, finding 5: the strip says Working settings exactly when
    // the chooser says "Working settings (not saved)" — with no saved
    // configuration too (the starter rocket, or the only one deleted)…
    ['loaded motors with no saved configuration',
      () => ({ savedConfigs: [], activeConfigId: null }),
      'Working settings · F67-9C', ['Working settings (not saved', 'AeroTech F67-9C, 9 s delay (F67-9C)']],
    // …and when the one thing loaded is a motor the file named that the
    // database did not match.
    ['only an unmatched motor beside a saved configuration',
      (m, mm) => ({ mountMotors: {}, savedConfigs: [{ id: 'c', name: 'Other', isDefault: true, motors: { [m]: mm } }],
        activeConfigId: null, unmatchedRefs: { [m]: { manufacturer: 'Nobody', designation: 'Z9', diameter: 0.029, length: 0.1, delay: 5, mountId: m } } }),
      'Working settings · no motor', ['Working settings (not saved', 'no motor loaded']],
    ['no configuration and no motor', () => ({ mountMotors: {} }), 'none', ['No saved flight configuration', 'no motor loaded']],
  ];
  it.each(cases)('names %s', async (_name, over, shown, titleParts) => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const mm = (await loadCatalogueMotor('AeroTech', 'F67C', 9))!;
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [mount]: mm }, launch: DEFAULT_CONDITIONS,
      savedAt: Date.now(), appVersion: APP_VERSION, ...over(mount, mm) }));
    const host = await mountApp();
    await settle(50);
    const item = host.querySelector<HTMLElement>('.vitals-item-flight')!;
    expect(item.querySelector('.vitals-label')!.textContent).toBe('Flight');
    expect([...host.querySelectorAll('.vitals-label')].map(l => l.textContent)).not.toContain('Motor');
    // The value without its Unload button.
    const value = [...item.querySelector('.vitals-value')!.childNodes]
      .filter(n => !(n instanceof HTMLButtonElement)).map(n => n.textContent).join('');
    expect(value).toBe(shown);
    for (const part of titleParts) expect(item.getAttribute('title')).toContain(part);
    expect(!!item.querySelector('.vitals-unload')).toBe(shown !== 'none' && !shown.endsWith('no motor'));
    // Review of b9-int, finding 3: Fly's chooser reads the same test, so it
    // says Working settings exactly when the strip does — an unmatched motor
    // alone included — and None is then a change it can make.
    await openTab(host, 'Fly');
    const fly = host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!;
    const working = shown.startsWith('Working settings');
    expect(fly.value === 'working').toBe(working);
    if (working) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(fly, 'none');
        fly.dispatchEvent(new Event('change', { bubbles: true }));
      });
      window.dispatchEvent(new Event('pagehide'));
      const after = peekSession()!;
      expect(after.mountMotors).toEqual({});
      expect(after.unmatchedRefs ?? {}).toEqual({});
    }
  }, 30000);

  it('clips the configuration name and the motor so the item never outgrows a 360 px strip', async () => {
    const style = document.createElement('style');
    style.textContent = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'styles.css'), 'utf8');
    document.head.appendChild(style);
    const probe = document.createElement('div');
    probe.className = 'vitals-strip';
    probe.innerHTML = '<span class="vitals-item vitals-item-flight"><span class="vitals-value vitals-motor">'
      + '<span class="vitals-flight-name">n</span><span class="vitals-flight-sep"> · </span>'
      + '<span class="vitals-motor-label">m</span><span class="vitals-motor-count"> +1</span></span></span>';
    document.body.appendChild(probe);
    try {
      const at = (sel: string) => getComputedStyle(probe.querySelector(sel)!);
      expect(at('.vitals-item-flight').maxWidth).toBe('100%');
      expect(at('.vitals-flight-name').textOverflow).toBe('ellipsis');
      expect(at('.vitals-flight-name').overflow).toBe('hidden');
      expect(at('.vitals-flight-name').minWidth).toBe('0');
      expect(at('.vitals-motor-label').minWidth).toBe('0');
      expect(at('.vitals-flight-sep').flexShrink).toBe('0');
      expect(at('.vitals-motor-count').flexShrink).toBe('0');
    } finally {
      probe.remove();
      style.remove();
    }
  });
});

describe('the Motor vitals designation and tooltip', () => {
  it('keeps live check and discard labels, saved rows, tooltip and delay edits consistent', async () => {
    // Advance the real catalogue pacing virtually, through both complete checks.
    vi.useFakeTimers();
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const mm = (await loadCatalogueMotor('AeroTech', 'F67C', 9))!;
    const snapshot = { tree, mountMotors: { [mount]: mm }, launch: DEFAULT_CONDITIONS,
      savedConfigs: [
        { id: 'saved', name: null, isDefault: true, motors: { [mount]: mm } },
        { id: 'other', name: 'Other configuration', isDefault: false, motors: { [mount]: mm } },
      ],
      activeConfigId: 'saved', measured: { massKg: null, cgM: null } };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ ...snapshot, savedMark: designFingerprint(snapshot),
      savedAt: Date.now(), appVersion: APP_VERSION }));
    const host = await mountApp();
    await settle(500);
    const original = peekSession()!;
    expect(original.savedMark).toBe(designFingerprint({ ...snapshot, ...original }));
    await openTab(host, 'Motors & Configuration');
    await act(async () => { button(host, 'Browse').click(); });
    // Drive the actual check through App -> MotorPicker -> MotorBrowser, with no network.
    const rows = MOTOR_DB.map(m => m.motorId === mm.meta.motorId ? { ...m, designation: 'F67C-UPDATED' } : m);
    // The curated catalogue (row 110), its snapshot listing the changed row.
    const { catalogueFetch, daysAfter, manifestOf, publication } = await import('./services/catalogueFixture.testSupport.js');
    const pub = await publication(`${daysAfter(MOTOR_DB_DATE, 1)}.2`, rows);
    vi.stubGlobal('fetch', vi.fn(catalogueFetch(manifestOf(pub), [pub])));
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Check the motor catalogue for newer motors"]')!.click(); });
    await waitFor(() => !!host.querySelector('.motor-check-status .file-note'), 'catalogue check');
    expect(host.querySelector('.motor-check-status')?.textContent).toContain('In this design: AeroTech F67C-UPDATED');
    const expectDisplay = (base: string, delay = 9, label = `${base}-${delay}`) => {
      const value = host.querySelector('.vitals-motor-label')!;
      expect(value.textContent).toBe(label);
      expect(value.closest('.vitals-item')?.getAttribute('title')).toContain(`AeroTech ${base}, ${delay} s delay (${label})`);
      expect(host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!.selectedOptions[0]!.textContent).toContain(`[${label}]`); // the live motor (review of b9-int, finding 1)
    };
    expectDisplay('F67C-UPDATED');
    await settle(500);
    const installed = peekSession()!;
    expect(installed.mountMotors![mount]!.spec).toEqual(original.mountMotors![mount]!.spec);
    expect(installed.savedConfigs![0]!.motors[mount]!.spec).toEqual(original.savedConfigs![0]!.motors[mount]!.spec);
    expect(installed.savedMark).toBe(designFingerprint({ ...snapshot, ...installed }));
    await act(async () => { discardCatalogueOverlay(); });
    expectDisplay('F67-9C', 9, 'F67-9C');
    await settle(500);
    expect(peekSession()!.savedMark).toBe(original.savedMark);
    // Repeat installation, then edit delay: all three views keep the updated base.
    await act(async () => { button(host, 'Check for newer motors').click(); });
    await waitFor(() => host.querySelector('.vitals-motor-label')?.textContent === 'F67C-UPDATED-9', 'second check');
    const delay = host.querySelector<HTMLInputElement>(`[id="ejection-delay-${mount}"]`)!;
    await act(async () => { delay.focus(); });
    await type(delay, '7');
    await act(async () => { delay.blur(); });
    expectDisplay('F67C-UPDATED', 7);
    await settle(500);
    const edited = peekSession()!;
    expect(edited.savedMark).not.toBe(designFingerprint({ ...snapshot, ...edited }));
    await act(async () => { discardCatalogueOverlay(); });
    expectDisplay('F67C', 7, 'F67C (Custom simulation, 7 s)');
    await settle(500);
    expect(peekSession()!.savedMark).toBe(edited.savedMark);
    expect(peekSession()!.savedMark).not.toBe(designFingerprint({ ...snapshot, ...peekSession()! }));
  }, 12000);

  it('memoizes the tooltip and never loads the EX library on unchanged-input rerenders', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const mm = { ...c6, label: 'F67-9', spec: { ...c6.spec, designation: 'F67', ejectionDelay: 9 },
      meta: { label: 'F67-9', manufacturer: 'EX', motorId: 'ex:old-f67', exMotorId: 'ex:old-f67' } };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [mount]: mm },
      launch: DEFAULT_CONDITIONS, savedAt: Date.now(), appVersion: APP_VERSION }));
    const host = await mountApp();
    await settle(500);
    vi.mocked(getExMotor).mockClear();
    vi.mocked(loadExMotors).mockClear();
    // Also cover the first tooltip calculation with an explicit catalogue: no library read.
    expect(motorTooltip(mm, MOTOR_DB)).toBe('EX F67, 9 s delay (F67-9)');
    expect(getExMotor).not.toHaveBeenCalled();
    expect(loadExMotors).not.toHaveBeenCalled();
    vi.mocked(motorTooltip).mockClear();
    const name = host.querySelector<HTMLInputElement>('#rocket-name')!;
    await type(name, 'EX rocket renamed');
    await type(name, 'EX rocket renamed again');
    expect(host.querySelector('.vitals-item-name .vitals-value')?.textContent).toBe('EX rocket renamed again');
    expect(motorTooltip).not.toHaveBeenCalled();
    expect(getExMotor).not.toHaveBeenCalled();
    expect(loadExMotors).not.toHaveBeenCalled();
    // Changing the catalogue invalidates the memo, even if the EX display stays the same.
    const before = MOTOR_DB[0]!;
    await act(async () => { setCatalogueOverlay({ baseGenerated: '', fetchedAt: '', liveCount: 1, added: [],
      changed: [{ motorId: before.motorId, before, after: { ...before, designation: 'UPDATED' }, fields: ['designation'] }],
      removed: [], rejected: [] }); });
    expect(motorTooltip).toHaveBeenCalled();
    expect(host.querySelector('.vitals-motor-label')?.closest('.vitals-item')?.getAttribute('title')).toContain('EX F67, 9 s delay');
  });

  it.each([1, 2])('keeps +%s other mounts outside a clipped long motor label', async (extra) => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!;
    const mm = (await loadCatalogueMotor('AeroTech', 'F67C', 9))!;
    // Keep the supplied long identity unresolved so restore retains it.
    const label = '1685CC098LFX-L225FX (auto delay)';
    const long = { ...mm, label, spec: { ...mm.spec, designation: '1685CC098LFX-L225FX' },
      meta: { label, manufacturer: 'Hypertek', autoDelay: true } };
    const motors = { [mount.id!]: long };
    for (let i = 0; i < extra; i++) {
      const id = `extra-mount-${i}`;
      tree.components[0]!.children!.push({ ...mount, id });
      motors[id] = long;
    }
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: motors,
      launch: DEFAULT_CONDITIONS, savedAt: Date.now(), appVersion: '0.159' }));
    const host = await mountApp();
    const value = host.querySelector('.vitals-motor-label')!;
    const count = host.querySelector('.vitals-motor-count')!;
    expect(value.textContent).toBe(label);
    expect(count.textContent).toBe(` +${extra}`);
    expect(count.parentElement).toBe(value.parentElement);
    expect(value.contains(count)).toBe(false);
    // Happy DOM checks the applied rule; real clipping geometry remains browser QA.
    const style = document.createElement('style');
    style.textContent = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'styles.css'), 'utf8');
    document.head.appendChild(style);
    try {
      expect(getComputedStyle(count).flexShrink).toBe('0');
      expect(getComputedStyle(value).textOverflow).toBe('ellipsis');
    } finally {
      style.remove();
    }
    // CFG-3 (B3): the Flight item's tooltip lists every loaded motor, where it
    // used to say "(+N more mounts)".
    const title = value.closest('.vitals-item')?.getAttribute('title') ?? '';
    expect(title).toContain('motors: ');
    expect(title.split('Hypertek 1685CC098LFX-L225FX, automatic delay').length - 1).toBe(extra + 1);
    expect(value.parentElement?.querySelector('button')?.textContent).toContain('Unload');
  });

  it.each([
    [9, false, 'F67-9C', '9 s delay', 'F67-9C'],
    [Infinity, false, 'F67C (Custom simulation, plugged)', 'plugged', 'F67C'],
    [9, true, 'F67C (auto delay)', 'automatic delay', 'F67C'],
  ] as const)('restores the full label at %s s, auto %s', async (delay, autoDelay, label, delayText, name) => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const mm = (await loadCatalogueMotor('AeroTech', 'F67C', delay))!;
    mm.label = 'F67-9';
    mm.meta.label = 'F67-9';
    mm.meta.autoDelay = autoDelay;
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [mount]: mm },
      launch: DEFAULT_CONDITIONS, savedAt: Date.now(), appVersion: '0.159' },
    (_key, value: unknown) => value === Infinity ? 'Infinity' : value));
    const host = await mountApp();
    const value = host.querySelector('.vitals-motor-label')!;
    expect(value.textContent).toBe(label);
    expect(value.closest('.vitals-item')?.getAttribute('title')).toContain(`AeroTech ${name}, ${delayText}`);
    expect(value.closest('.vitals-item')?.getAttribute('title')).toContain(label);
    expect(value.parentElement?.querySelector('button')?.textContent).toContain('Unload');
  });
});

it('the Batch weighed-pad note receives the loaded purchase name', async () => {
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  const mm = (await loadCatalogueMotor('AeroTech', 'F67C', 9))!;
  const bare = buildDesign({ tree, assigned: [[mount, mm]], kbf: true, supersonic: false,
    measuredDryMassKg: null, primaryMountId: mount, currentSetKey: '' }, KERNEL_HANDLES);
  if ('error' in bare) throw new Error(bare.error);
  const padMassKg = bare.info.massEmpty + catalogueMotorMass(tree, [[mount, mm]])! + 0.005;
  await seedStarterSession({ over: { tree, mountMotors: { [mount]: mm },
    measured: { massKg: null, cgM: null, padMassKg } } });
  const host = await mountApp();
  await settle(600);
  await openTab(host, 'Motors & Configuration');
  await act(async () => { button(host, 'Batch simulate motors…').click(); });
  await waitFor(() => batchDialog !== null, 'batch dialog');
  expect(batchDialog!.weighed?.name).toBe('F67-9C');
  expect(batchDialog!.retainedHardware?.mountId).toBe(mount);
  expect(batchDialog!.retainedHardware?.deltaKg).toBeCloseTo(0.005, 8);
});

it('Round 5 mixed-mount pointer names an actual rendered numbered picker option', async () => {
  const tree = defaultTree();
  const original = motorMounts(tree)[0]!;
  original.name = ' Inner   Tube ';
  const parent = tree.components[0]!.children!.find(n => n.children?.some(c => c.id === original.id))!;
  parent.children!.push({ ...original, id: 'round5-other', name: 'Inner Tube', cluster: '4-ring' });
  await seedStarterSession({ edit: () => tree });
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  await act(async () => { button(host, 'Batch simulate motors…').click(); });
  await waitFor(() => batchDialog !== null, 'batch dialog');
  const dialog = host.querySelector('[role="dialog"][aria-label="Batch simulate motors"]')!;
  expect(dialog.textContent).toContain('Choose Inner Tube 2 in the mount picker for mixed batches.');
  expect([...dialog.querySelectorAll('option')].map(o => o.textContent))
    .toContain('Inner Tube 2 (⌀ 18 mm ×4)');
  expect(batchDialog!.mounts.map(m => m.label)).toEqual(['Inner Tube 1 (⌀ 18 mm)', 'Inner Tube 2 (⌀ 18 mm ×4)']);
}, 30_000);

it('Round 7 keeps typographic quotes in rendered batch mount picker options', async () => {
  const tree = defaultTree();
  const original = motorMounts(tree)[0]!;
  original.name = '3” MMT';
  const parent = tree.components[0]!.children!.find(n => n.children?.some(c => c.id === original.id))!;
  parent.children!.push({ ...original, id: 'round7-other', name: '54mm “main” tube' });
  await seedStarterSession({ edit: () => tree });
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  await act(async () => { button(host, 'Batch simulate motors…').click(); });
  await waitFor(() => batchDialog !== null, 'batch dialog');
  const dialog = host.querySelector('[role="dialog"][aria-label="Batch simulate motors"]')!;
  expect([...dialog.querySelectorAll('option')].map(o => o.textContent))
    .toEqual(expect.arrayContaining(['3” MMT (⌀ 18 mm)', '54mm “main” tube (⌀ 18 mm)']));
  expect(dialog.textContent).toContain('Candidates fly in 3” MMT only.');
  expect(dialog.textContent).not.toMatch(/\[U\+201[CD]\]/);
}, 30_000);

/**
 * K1 (board Tier 2): an air start on a SINGLE-stage rocket — a RockSim
 * IgnitionDelay, or desktop's launch + delay — flies, but the Ignition control
 * showed only on staged designs, so it could be neither seen nor cleared.
 */
describe('the Ignition control on a single-stage rocket', () => {
  const ignitionBox = (host: HTMLElement) => [...host.querySelectorAll<HTMLInputElement>('.mount-card input[aria-label]')]
    .some((i) => /^Ignition delay for /.test(i.getAttribute('aria-label')!));

  it('shows when the motor is not lit at launch, so it can be cleared', async () => {
    const { mount, c6 } = await seedStarterSession();
    const s = JSON.parse(localStorage.getItem(SESSION_KEY)!);
    s.mountMotors[mount] = { ...c6, ignition: { event: 'launch', delay: 2 } };
    localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await settle(50);
    expect(ignitionBox(host)).toBe(true);
  }, 30000);

  it('FC-5 shows the editable mount default for an ordinary motor lit at launch', async () => {
    await seedStarterSession();
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await settle(50);
    expect(ignitionBox(host)).toBe(true);
    expect(host.textContent).toContain("Ignition: uses the mount's own setting");
  }, 30000);
});

describe('the single-stage Ignition choices (review of v0.169)', () => {
  it('offer no lower-stage trigger, which could never light a launch-stage motor', async () => {
    const { mount, c6 } = await seedStarterSession();
    const s = JSON.parse(localStorage.getItem(SESSION_KEY)!);
    s.mountMotors[mount] = { ...c6, ignition: { event: 'launch', delay: 2 } };
    localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await settle(50);
    const values = [...host.querySelectorAll<HTMLOptionElement>('.mount-card select[id^="ignition-"] option')].map((o) => o.value);
    expect(values).toEqual(['automatic', 'launch', 'never']);
  }, 30000);
});

async function selectNumericPart(part: ComponentNode & { id: string; name: string }, length = 'mm') {
  const tree = defaultTree();
  const stage = tree.components[0]!;
  const body = stage.children!.find(node => node.type === 'bodytube')!;
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { length, mass: 'g' } }));
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree: addChild(tree, (part.type === 'bodytube' ? stage : body).id!, part),
    launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
  const host = await mountApp();
  const row = [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')].find(item => item.textContent?.includes(part.name))!;
  await act(async () => row.click());
  const box = (label: string, type = 'text') => host.querySelector<HTMLInputElement>(`input[type="${type}"][aria-label="${label}"]`)!;
  return { host, body, box, part: () => findNode(latestSchematic!.tree, part.id)! };
}

it.each([false, true])('Dec21:S3b-b4 restores a refused fin edit (intervening tree write: %s)', async intervening => {
  const points = [[0, 0], [0.02, 0.03], [0.045, 0.03], [0.06, 0]];
  const fin = { ...makeNode('freeformfinset'), id: 'refused-fin', name: 'Test freeform', points };
  const { host, body, part } = await selectNumericPart(fin);
  const name = host.querySelector<HTMLInputElement>('.design-props input[id$="-name"]')!;
  await type(name, 'Renamed freeform');
  const height = host.querySelector<HTMLInputElement>('input[aria-label="Point 2 y"]')!;
  await act(async () => height.focus());
  for (const prefix of ['2', '26', '260']) await type(height, prefix);
  expect(part()['points']).toEqual([[0, 0], [0.02, 0.26], [0.045, 0.03], [0.06, 0]]);
  if (intervening) await act(async () => latestSchematic!.onPatchNode!(body.id!, { name: 'Updated body' }));
  await type(height, '2600');
  await act(async () => height.blur());
  window.dispatchEvent(new Event('pagehide'));
  expect(findNode(peekSession()!.tree, fin.id)?.['points']).toEqual(points);
  expect(host.querySelector('.fin-points-alert')?.textContent).toContain('The previous coordinate was restored.');
  expect(name.value).toBe('Renamed freeform');
  if (intervening) {
    expect(findNode(peekSession()!.tree, body.id!)?.name).toBe('Updated body');
    return;
  }
  await act(async () => host.querySelector<HTMLButtonElement>('[data-history-button="undo"]')!.click());
  expect(name.value).toBe(fin.name);
  await act(async () => host.querySelector<HTMLButtonElement>('[data-history-button="redo"]')!.click());
  expect(name.value).toBe('Renamed freeform');
});

it('Dec21:S3b-b4 keeps the clamped Design Offset when the user adds a suffix', async () => {
  const { box, part } = await selectNumericPart({ ...makeNode('trapezoidfinset'), id: 'clamped-fin-offset', name: 'Offset fin',
    position: { method: 'bottom', offset: 0.025 } }, 'm');
  const offset = box('Position offset');
  await act(async () => offset.focus());
  for (const prefix of ['1', '10', '100', '1001']) await type(offset, prefix);
  expect(part().position?.offset).toBe(1000);
  await type(offset, '1001x');
  await act(async () => offset.blur());
  expect(part().position?.offset).toBe(1000);
});

describe('A1003:54 coupled Design dimensions', () => {
  const undo = async (host: HTMLElement) => {
    await act(async () => host.querySelector<HTMLButtonElement>('[data-history-button="undo"]')!.click());
  };

  const canopy = { type: 'parachute', id: 'coupled-canopy', name: 'Test canopy',
    diameter: 0.5, spillHoleDiameter: 0.1 } satisfies ComponentNode;
  const diameter = 'Canopy diameter (mm)';
  const increment = (field: HTMLInputElement) => act(async () => field.closest('.numfield')!
    .querySelector<HTMLButtonElement>('[aria-label="Increment"]')!.click());

  it('num270 keeps timed Undo steps across one focus and clears Redo on a new edit', async () => {
    const { host, box, part } = await selectNumericPart(canopy);
    const field = box(diameter);
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
    try {
      await act(async () => field.focus());
      await type(field, '450');
      clock.mockReturnValue(2000);
      await type(field, '480');
      for (const time of [3000, 4000]) {
        clock.mockReturnValue(time);
        await increment(field);
      }
      expect(part()['diameter']).toBeCloseTo(0.5, 12);
      for (const mm of [490, 480, 450, 500]) {
        await undo(host);
        expect(part()['diameter']).toBeCloseTo(mm / 1000, 12);
      }
      const redo = host.querySelector<HTMLButtonElement>('[data-history-button="redo"]')!;
      expect(redo.disabled).toBe(false);
      await type(field, '470');
      expect(redo.disabled).toBe(true);
    } finally { clock.mockRestore(); }
  });

  it.each(['450mm', '450x', '45 g', '550x'])('num270 keeps the accepted number before a suffix (%s)', async draft => {
    const { box, part } = await selectNumericPart(canopy);
    const mass = draft === '45 g';
    const field = box(mass ? 'Mass override' : diameter);
    await act(async () => field.focus());
    if (draft === '550x') {
      for (let i = 0; i < 5; i++) await increment(field);
      expect(field.value).toBe('550');
    } else await type(field, String(parseInt(draft, 10)));
    await type(field, draft);
    await act(async () => field.blur());
    expect(part()[mass ? 'overrideMass' : 'diameter']).toBeCloseTo(parseInt(draft, 10) / 1000, 12);
  });

  it.each([true, false])('caps the hole as each diameter digit arrives (finish at 600 mm: %s)', async full => {
    const { host, box, part } = await selectNumericPart(canopy);
    // One typing session: a slow machine must not split it into several Undo steps.
    let now = performance.now();
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      const field = box(diameter);
      await act(async () => field.focus());
      await type(field, '6');
      expect(part()['spillHoleDiameter']).toBeCloseTo(0.0057, 12);
      now += 100;
      await type(field, '60');
      expect(part()['spillHoleDiameter']).toBeCloseTo(0.057, 12);
      now += 100;
      if (full) await type(field, '600');
      await act(async () => field.blur());
      window.dispatchEvent(new Event('pagehide'));
      const saved = findNode(peekSession()!.tree, canopy.id)!;
      expect(saved['diameter']).toBeCloseTo(full ? 0.6 : 0.06, 12);
      expect(saved['spillHoleDiameter']).toBeCloseTo(full ? 0.1 : 0.057, 12);
      await undo(host);
      expect(part()).toMatchObject({ diameter: 0.5, spillHoleDiameter: 0.1 });
    } finally { clock.mockRestore(); }
  });

  it('restores the hole when a diameter drag comes back up and groups the drag into one Undo', async () => {
    const { host, box, part } = await selectNumericPart(canopy);
    const slider = box(diameter, 'range');
    await act(async () => { slider.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
    await type(slider, '60');
    expect(part()['spillHoleDiameter']).toBeCloseTo(0.057, 12);
    await type(slider, '600');
    await act(async () => { slider.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); });
    expect(part()['spillHoleDiameter']).toBeCloseTo(0.1, 12);
    await undo(host);
    expect(part()).toMatchObject({ diameter: 0.5, spillHoleDiameter: 0.1 });
  });

  const rail = { ...makeNode('railbutton'), totalHeight: 0.012, baseHeight: 0.006, flangeHeight: 0.005, outerDiameter: 0.01, innerDiameter: 0.008 };
  it.each([
    { node: rail, label: 'Total height (mm)', prefix: '6', final: '16', interim: { baseHeight: 0.004, flangeHeight: 0.002 },
      restored: { baseHeight: 0.006, flangeHeight: 0.005 } },
    { node: rail, label: 'Outer diameter (mm)', prefix: '1', final: '12', interim: { innerDiameter: 0.001 },
      restored: { innerDiameter: 0.008 } },
    { node: { ...makeNode('trapezoidfinset'), filletRadius: 0, filletDensity: undefined, filletMaterialName: undefined },
      label: 'Fillet radius (mm)', prefix: '1', final: '0', interim: { filletDensity: expect.any(Number) },
      restored: { filletDensity: undefined, filletMaterialName: undefined } },
    { node: { ...makeNode('launchlug'), finish: 'normal' }, label: 'Custom roughness (µm)', prefix: '0', final: '',
      interim: { finish: expect.not.stringMatching(/^normal$/) }, restored: { finish: 'normal' }, absent: 'surfaceRoughness' },
  ])('A1003:54 $label restores its coupled settings', async ({ node, label, prefix, final, interim, restored, absent }) => {
    const { box, part } = await selectNumericPart({ ...node, id: 'coupled-part', name: 'Test coupled part' });
    const field = box(label);
    await act(async () => field.focus());
    await type(field, prefix);
    expect(part()).toMatchObject(interim);
    await type(field, final);
    await act(async () => field.blur());
    expect(part()).toMatchObject(restored);
    if (absent) expect(part()[absent]).toBeUndefined();
  });

  it.each([
    ['Mass override', 'overrideMass', 'overrideSubcomponentsMass'],
    ['CG override, from component top', 'overrideCGX', 'overrideSubcomponentsCG'],
    ['Drag coefficient (Cd) override', 'overrideCD', 'overrideSubcomponentsCD'],
  ])('A1003:54 retyping %s keeps its subcomponents setting', async (label, key, flag) => {
    const { box, part } = await selectNumericPart({ ...makeNode('bodytube'), id: 'coupled-override', name: 'Test override tube',
      children: [makeNode('launchlug')], [key]: 0.02, [flag]: true });
    const field = box(label);
    await act(async () => field.focus());
    await type(field, '');
    expect(part()[flag]).toBeUndefined();
    await type(field, '0.1');
    await act(async () => field.blur());
    expect(part()[flag]).toBe(true);
    await act(async () => field.focus());
    await type(field, '');
    await act(async () => field.blur());
    expect(part()[key]).toBeUndefined();
    expect(part()[flag]).toBeUndefined();
  });

});

/**
 * D7 §5, R08: a rail button on a fin's line is a mechanical fit finding on the
 * pad. It gets its own block on Design, apart from the model's approximation
 * notes, and each part it names is one click from its properties (where the
 * rail button's snap controls are).
 */
describe('rail fit on the Design view', () => {
  it('lists a rail-line finding in its own block with Select actions, not among the model notes', async () => {
    await seedStarterSession({
      edit: (t) => {
        const withFins = (nodes: ComponentNode[]): ComponentNode | null => {
          for (const n of nodes) {
            if ((n.children ?? []).some((k) => (k.type as string).endsWith('finset'))) return n;
            const inner = withFins(n.children ?? []);
            if (inner) return inner;
          }
          return null;
        };
        const tube = withFins(t.components)!;
        const fins = tube.children!.find((k) => (k.type as string).endsWith('finset'))!;
        const button = { ...makeNode('railbutton'), id: 'rb-test', name: 'Fwd button',
          angleOffset: (fins['rotation'] as number | undefined) ?? 0 } as ComponentNode;
        return addChild(t, tube.id!, button);
      },
    });
    const host = await mountApp();
    await settle(50);
    const block = host.querySelector('.rail-fit-findings');
    const scan = vi.spyOn(mountAngle, 'railInterferenceFindings');
    const roll = host.querySelector<HTMLInputElement>('input[aria-label="Roll the view about the rocket\'s long axis"]')!;
    expect(roll).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(roll, '30');
      roll.dispatchEvent(new Event('input', { bubbles: true }));
      roll.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(scan).not.toHaveBeenCalled();
    expect(block, 'the rail-fit block').not.toBeNull();
    expect(block!.textContent).toMatch(/^Rail fit on the pad/);
    expect(block!.textContent).toContain('“Fwd button”');
    expect(block!.textContent).toContain('fouls it');
    // Said once: not repeated in the generic notes beside it.
    const others = [...host.querySelectorAll('.file-note')].filter((n) => n !== block && !block!.contains(n));
    expect(others.some((n) => (n.textContent ?? '').includes('fouls it'))).toBe(false);
    const select = [...block!.querySelectorAll('button')].find((b) => b.textContent === 'Select “Fwd button”')!;
    expect(select).toBeTruthy();
    await act(async () => { select.click(); });
    await settle(20);
    expect(scan).not.toHaveBeenCalled();
    scan.mockRestore();
    // The selected part's panel, with the snap control that corrects it.
    expect((host.querySelector('.design-props input[id$="-name"]') as HTMLInputElement).value).toBe('Fwd button');
    expect(host.querySelector('.design-props')!.textContent).toContain('⟂ between fins');
  }, 30000);
});
describe('motor and build display work', () => {
  it('S2-11 leaves mount-card walks off Design and builds the cards on Motors', async () => {
    const before = vi.mocked(autoDelayBox).mock.calls.length;
    await seedStarterSession({ motor: displayFixtureMotor(true) });
    const host = await mountApp();
    await settle(50);
    const mountWalks = () => vi.mocked(autoDelayBox).mock.calls.length;
    const delayWalks = () => vi.mocked(delayMountsOf).mock.calls.length;
    const beforeRename = delayWalks();
    expect(mountWalks()).toBe(before);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Changed name only');
    expect(mountWalks()).toBe(before);
    expect(delayWalks()).toBe(beforeRename);
    await openTab(host, 'Motors & Configuration');
    expect(mountWalks()).toBeGreaterThan(before);
    expect(delayWalks()).toBeGreaterThan(beforeRename);
    expect(host.querySelector('.mount-card')).not.toBeNull();
    const onMotors = delayWalks();
    await openTab(host, 'Design');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Changed name again');
    expect(delayWalks()).toBe(onMotors);
  }, 30000);

  it('S2-11 updates mounted Motors cards for a new run without walking their geometry again', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const auto = displayFixtureMotor(true);
    await seedStarterSession({ edit: () => tree, over: { mountMotors: { [mount]: auto } } });
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const card = () => host.querySelector('.mount-card')!;
    expect(card().textContent).toContain('Auto delay not yet calculated.');

    const fly = vi.mocked(flyBuiltDesign);
    const real = fly.getMockImplementation()!;
    let finishFlight!: () => void;
    const pending = new Promise<void>(resolve => { finishFlight = resolve; });
    fly.mockImplementationOnce(async (input) => {
      await pending;
      const flight = await real(input);
      return { ...flight, run: { ...flight.run, delayResolution: testResolution([[mount, auto]], [4]) } };
    });
    try {
      const beforeLaunch = fly.mock.calls.length;
      await act(async () => host.querySelector<HTMLButtonElement>('.vitals-launch')!.click());
      await waitFor(() => fly.mock.calls.length > beforeLaunch, 'the deferred flight to start');
      await openTab(host, 'Motors & Configuration');
      expect(card().textContent).toContain('Auto delay not yet calculated.');
      const walks = vi.mocked(autoDelayBox).mock.calls.length;
      await act(async () => finishFlight());
      await waitFor(() => card().textContent!.includes('Auto flew 4 s'), 'the new run on the card');
      expect(vi.mocked(autoDelayBox).mock.calls).toHaveLength(walks);
    } finally {
      await act(async () => { finishFlight(); await pending; });
    }
  }, 30000);

  it('S2-12 keeps nozzle readiness and the picker motor list on unchanged loadout', async () => {
    const tree = podTree(defaultTree());
    const [core, pod] = motorMounts(tree);
    const motor = displayFixtureMotor();
    const catalogueLoad = vi.spyOn(motorMatch, 'loadCatalogueMotor');
    try {
      await seedStarterSession({ edit: () => tree, over: { mountMotors: { [core!.id!]: motor, [pod!.id!]: motor } } });
      expect(catalogueLoad).not.toHaveBeenCalled();
    } finally { catalogueLoad.mockRestore(); }
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await settle(50);
    const loadedBy = (id: string) => vi.mocked(MotorPicker).mock.calls
      .findLast(([props]) => props.primaryControlId === `cfg-mount-${id}-motor`)?.[0].loadedMotors;
    const firstList = loadedBy(core!.id!);
    expect(host.querySelectorAll('.mount-card')).toHaveLength(2);
    expect(loadedBy(pod!.id!)).toBe(firstList);
    const lookups = vi.mocked(publishedExitSync).mock.calls.length;
    expect(firstList?.length).toBeGreaterThan(0);
    expect(lookups).toBeGreaterThan(0);
    await act(async () => host.querySelector<HTMLButtonElement>('button[title="Preferences"]')!.click());
    expect(loadedBy(core!.id!)).toBe(firstList);
    expect(loadedBy(pod!.id!)).toBe(firstList);
    expect(vi.mocked(publishedExitSync).mock.calls).toHaveLength(lookups);
  }, 30000);

  it('S2-12 keeps edits recoverable and refreshes the nozzle lookup when the database settles', async () => {
    await seedStarterSession({ motor: displayFixtureMotor() });
    let revision = 0;
    const listeners = new Set<() => void>();
    const subscribe = vi.spyOn(nozzleDb, 'subscribeNozzleDb').mockImplementation(listener => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    });
    const snapshot = vi.spyOn(nozzleDb, 'nozzleDbRevision').mockImplementation(() => revision);
    const previousLookup = vi.mocked(publishedExitSync).getMockImplementation()!;
    vi.mocked(publishedExitSync).mockImplementation(() => revision ? null : undefined);
    try {
      const host = await mountApp();
      const name = 'Rename before nozzle database settles';
      await type(host.querySelector<HTMLInputElement>('#rocket-name')!, name);
      window.dispatchEvent(new Event('pagehide'));
      expect(peekSession()?.tree.name).toBe(name);
      const lookupCount = vi.mocked(publishedExitSync).mock.calls.length;
      await act(async () => {
        revision += 1;
        for (const listener of listeners) listener();
      });
      window.dispatchEvent(new Event('pagehide'));
      expect(vi.mocked(publishedExitSync).mock.calls.length).toBeGreaterThan(lookupCount);
      expect(peekSession()?.tree.name).toBe(name);
    } finally {
      subscribe.mockRestore();
      snapshot.mockRestore();
      vi.mocked(publishedExitSync).mockImplementation(previousLookup);
    }
  }, 30000);

  it('S2-b4 changing the Apogee unit keeps the existing build', async () => {
    const sweep = vi.spyOn(OrkRocket.prototype, 'dragSweep');
    try {
      await seedStarterSession({ motor: displayFixtureMotor() });
      const host = await mountApp();
      await settle(50);
      await act(async () => host.querySelector<HTMLButtonElement>('.vitals-launch')!.click());
      await waitFor(() => !!host.querySelector('.vitals-item-apogee .unit-chip'), 'the apogee unit chip');
      await openTab(host, 'Design');
      const unit = host.querySelector<HTMLSelectElement>('.vitals-item-apogee .unit-chip')!;
      const next = [...unit.options].find(option => option.value !== unit.value)!.value;
      const builds = vi.mocked(buildDesign).mock.calls.length;
      const sweeps = sweep.mock.calls.length;
      expect(sweeps).toBeGreaterThan(0);
      await act(async () => { unit.value = next; unit.dispatchEvent(new Event('change', { bubbles: true })); });
      expect(unit.value).toBe(next);
      expect(vi.mocked(buildDesign).mock.calls).toHaveLength(builds);
      expect(sweep).toHaveBeenCalledTimes(sweeps);
    } finally { sweep.mockRestore(); }
  }, 30000);

  it.each([false, true])('S2-b4 refreshes length warnings on the same handle (throws: %s)', async throws => {
    await seedStarterSession({ motor: displayFixtureMotor() });
    const originalSetLength = KERNEL_HANDLES.setLengthUnit!;
    let length = INITIAL_UNITS.length;
    let builtRocket: OrkRocket | null = null;
    const setLength = vi.spyOn(KERNEL_HANDLES, 'setLengthUnit').mockImplementation(unit => {
      length = unit;
      originalSetLength(unit);
    });
    const originalInfo = OrkRocket.prototype.staticInfo;
    const info = vi.spyOn(OrkRocket.prototype, 'staticInfo').mockImplementation(function (this: OrkRocket) {
      if (throws && this === builtRocket && length === 'in') throw new Error('Fixture warning refresh failed');
      return { ...originalInfo.call(this), warningTexts: [`[Warning.Other] Fixture diameter warning (${length})`] };
    });
    try {
      const host = await mountApp();
      await waitFor(() => host.textContent!.includes(`Fixture diameter warning (${INITIAL_UNITS.length})`), 'the initial warning');
      const result = vi.mocked(buildDesign).mock.results.at(-1)!.value;
      if ('error' in result) throw new Error(result.error);
      builtRocket = result.rocket;
      const builds = vi.mocked(buildDesign).mock.calls.length;
      const reads = info.mock.contexts.filter(handle => handle === builtRocket).length;
      await act(async () => host.querySelector<HTMLButtonElement>('button[title="Preferences"]')!.click());
      const dimensions = host.querySelector<HTMLSelectElement>('select[id$="unit-length"]')!;
      expect(dimensions.value).not.toBe('in');
      await act(async () => { dimensions.value = 'in'; dimensions.dispatchEvent(new Event('change', { bubbles: true })); });
      if (throws) {
        expect(host.querySelector('.vitals-item-build')?.getAttribute('title')).toContain('Fixture warning refresh failed');
        expect(host.textContent).toContain('Fixture warning refresh failed');
        expect(host.querySelector<HTMLButtonElement>('.vitals-launch')!.disabled).toBe(true);
      } else {
        expect(host.textContent).toContain('Fixture diameter warning (in)');
        expect(host.textContent).not.toContain(`Fixture diameter warning (${INITIAL_UNITS.length})`);
      }
      expect(info.mock.contexts.filter(handle => handle === builtRocket)).toHaveLength(reads + 1);
      expect(vi.mocked(buildDesign).mock.calls).toHaveLength(builds);
    } finally {
      info.mockRestore();
      setLength.mockRestore();
    }
  }, 30000);

  it('S2-b4 presents a deferred app-warning formatter failure as a build error', async () => {
    await seedStarterSession({ motor: displayFixtureMotor() });
    const build = vi.mocked(buildDesign);
    const real = build.getMockImplementation()!;
    const format = vi.fn(() => { throw new Error('Fixture app warning refresh failed'); });
    build.mockImplementationOnce((...args) => {
      const result = real(...args);
      return 'error' in result ? result : { ...result, appWarningNotesFor: format };
    });
    const host = await mountApp();
    expect(format).toHaveBeenCalled();
    expect(host.querySelector('.vitals-item-build')?.getAttribute('title')).toContain('Fixture app warning refresh failed');
    expect(host.textContent).toContain('Fixture app warning refresh failed');
    expect(host.querySelector<HTMLButtonElement>('.vitals-launch')!.disabled).toBe(true);
  }, 30000);

  it('keeps the producer type of a plain Design warning, on Design and in the flight it launches', async () => {
    await seedStarterSession({ motor: displayFixtureMotor() });
    const prefsKey = 'online-openrocket.prefs.v1';
    localStorage.setItem(prefsKey, JSON.stringify({ ...JSON.parse(localStorage.getItem(prefsKey) ?? '{}'),
      mutedNotes: [{ type: 'possible-base-drag', tier: 'information' }],
    }));
    const build = vi.mocked(buildDesign);
    const real = build.getMockImplementation()!;
    build.mockImplementationOnce((...args) => {
      const result = real(...args);
      return 'error' in result ? result : { ...result, appWarningNotesFor: () => [
        { type: 'possible-base-drag', text: 'Plain fixture base drag warning.' },
      ] };
    });
    const host = await mountApp();
    const info = host.querySelector('#design-notes .design-notes-information')!;
    expect(info.querySelector('summary')?.textContent).toBe('1 muted note — Show');
    expect(info.querySelector('details')?.textContent).toContain('Plain fixture base drag warning.');
    await act(async () => { host.querySelector<HTMLButtonElement>('.vitals-launch')!.click(); });
    await waitFor(() => simStore.loadRuns().length > 0, 'the launched flight');
    const [run] = simStore.loadRuns();
    const at = commentsOf(run!).findIndex(note => note.text === 'Plain fixture base drag warning.');
    expect(run!.commentTypes?.[at]).toBe('possible-base-drag');
  }, 30000);
});
