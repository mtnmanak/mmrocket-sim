// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from './App.js';
import { PrefsProvider } from './prefs/PrefsContext.js';
import { DEFAULT_CONDITIONS } from './services/launchConditions.js';
import type { SessionState } from './services/session.js';
import { APP_VERSION } from './version.js';
import { addExMotors, parseEng } from './services/exMotors.js';
import { escapeXml } from './services/xmlUtil.js';
import { exportOrk } from './services/orkFile.js';
import { num } from './tree/nodeNum.js';
import { resolveImportMotors } from './services/importApply.js';
import { sessionDebugLog } from './services/sessionDebugLog.js';
import { defaultTree, motorMounts } from './tree/treeModel.js';
import type { ComponentProps } from 'react';
import type { BatchSimulate } from './components/BatchSimulate.js';

const batchCapture = vi.hoisted(() => ({ props: [] as ComponentProps<typeof BatchSimulate>[] }));
vi.mock('./components/BatchSimulate.js', async original => ({ ...await original<typeof import('./components/BatchSimulate.js')>(), BatchSimulate: (props: ComponentProps<typeof BatchSimulate>) => {
  batchCapture.props.push(props);
  return <div role="dialog" aria-label="Batch test capture" />;
} }));

it('S2-g9 preserves derived batch records across unrelated App renders', async () => {
  await act(async () => root.unmount());
  localStorage.setItem(sessionKey, JSON.stringify({ tree: defaultTree(), launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
  root = createRoot(host);
  await act(async () => root.render(<PrefsProvider><App /></PrefsProvider>));
  await act(async () => button('Motors & Configuration').click());
  await act(async () => button('Batch simulate motors…').click());
  const before = batchCapture.props.at(-1)!;
  expect(before).toBeDefined();
  await act(async () => root.render(<PrefsProvider><App /></PrefsProvider>));
  const after = batchCapture.props.at(-1)!;
  for (const key of ['assignedMotors', 'assignedMotorIds', 'assignedAutoDelays', 'assignedIgnitions'] as const) expect(after[key], key).toBe(before[key]);
}, 30_000);

it('H1 closes a batch dialog opened while a replacement design is loading', async () => {
  await act(async () => root.unmount());
  localStorage.setItem(sessionKey, JSON.stringify({ tree: defaultTree(), launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
  root = createRoot(host);
  await act(async () => root.render(<PrefsProvider><App /></PrefsProvider>));
  const real = await vi.importActual<typeof import('./services/importApply.js')>('./services/importApply.js');
  let release!: () => void;
  let started = false;
  const gate = new Promise<void>(r => { release = r; });
  vi.mocked(resolveImportMotors).mockImplementationOnce(async imported => { started = true; await gate; return real.resolveImportMotors(imported); });
  const picker = host.querySelector<HTMLInputElement>('input[aria-label="Open a design file"]')!;
  Object.defineProperty(picker, 'files', { configurable: true, value: [new File(['<openrocket version="1.10"><rocket><name>Replacement</name><subcomponents><stage><name>Sustainer</name><subcomponents><bodytube><length>0.5</length><radius>0.016</radius><motormount><ignitionevent>automatic</ignitionevent></motormount></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>'], 'Replacement.ork')] });
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
  if (button('Open without saving')) await act(async () => button('Open without saving').click());
  await waitFor(() => started);
  await act(async () => button('Motors & Configuration').click());
  await act(async () => button('Batch simulate motors…').click());
  expect(host.querySelector('[role="dialog"]')).not.toBeNull();
  await act(async () => release());
  await waitFor(() => stored().tree.name === 'Replacement');
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});

vi.mock('./services/importApply.js', async importOriginal => {
  const real = await importOriginal<typeof import('./services/importApply.js')>();
  return { ...real, resolveImportMotors: vi.fn(real.resolveImportMotors) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ctx2d = new Proxy({}, {
  get: (_t, prop) => prop === 'measureText' ? () => ({ width: 0 }) : () => undefined,
});
HTMLCanvasElement.prototype.getContext = (() => ctx2d) as unknown as HTMLCanvasElement['getContext'];
class NoPath { moveTo() {} lineTo() {} closePath() {} rect() {} arc() {} addPath() {} }
(globalThis as unknown as { Path2D: unknown }).Path2D ??= NoPath;
const sessionKey = 'online-openrocket.session.v1';
let root: Root;
let host: HTMLDivElement;
const stored = () => JSON.parse(localStorage.getItem(sessionKey)!) as SessionState;
const flush = () => window.dispatchEvent(new Event('pagehide'));
const button = (text: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === text)!;
async function waitFor(predicate: () => boolean) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > 8000) throw new Error('Open did not settle');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  }
}

beforeEach(async () => {
  localStorage.clear();
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true }));
  localStorage.setItem(sessionKey, JSON.stringify({
    tree: { name: 'Before open', components: [] }, launch: DEFAULT_CONDITIONS,
    appVersion: APP_VERSION, savedAt: Date.now(),
  }));
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline test'); }));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<PrefsProvider><App /></PrefsProvider>));
});
afterEach(async () => { act(() => { flush(); }); await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

async function open(name = 'Ask motor', extra = '', simulations = '', radius = 0.016) {
  const motor = (id: string) => `<motor configid="${id}"><manufacturer>Enerjet</manufacturer><designation>F67</designation><diameter>0.0286</diameter><length>0.127</length><delay>9</delay></motor>`;
  const xml = `<openrocket version="1.10" creator="OpenRocket 24.12"><rocket><name>${escapeXml(name)}</name>${extra}
    <motorconfiguration configid="a" default="true"><name>First</name></motorconfiguration>
    <motorconfiguration configid="b"><name>Second</name></motorconfiguration>
    <subcomponents><stage><name>Sustainer</name><subcomponents><bodytube><name>Motor tube</name>
    <length>0.5</length><radius>${radius}</radius><thickness>0.001</thickness>
    <motormount><ignitionevent>automatic</ignitionevent>${motor('a')}${motor('b')}</motormount>
    </bodytube></subcomponents></stage></subcomponents></rocket>${simulations}</openrocket>`;
  const picker = host.querySelector<HTMLInputElement>('input[aria-label="Open a design file"]')!;
  Object.defineProperty(picker, 'files', { configurable: true, value: [new File([xml], 'Ask.ork')] });
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
  const discard = button('Open without saving');
  if (discard) await act(async () => discard.click());
  await waitFor(() => !!host.querySelector('[aria-label="Choose motors for this file"]'));
  act(() => { flush(); });
}

async function answerStatedMotor() {
  const xml = `<RASAeroDocument><RocketDesign>
    <NoseCone><Length>10</Length><Diameter>4</Diameter><Shape>Conical</Shape></NoseCone>
    <BodyTube><Length>40</Length><Diameter>4</Diameter></BodyTube>
    </RocketDesign><SimulationList><Simulation>
    <SustainerEngine>J440  (AeroTech)</SustainerEngine><SustainerLaunchWt>12</SustainerLaunchWt>
    <SustainerCG>25</SustainerCG></Simulation></SimulationList></RASAeroDocument>`;
  const picker = host.querySelector<HTMLInputElement>('input[aria-label="Open a design file"]')!;
  Object.defineProperty(picker, 'files', { configurable: true, value: [new File([xml], 'Stated.CDX1')] });
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
  const discard = button('Open without saving');
  if (discard) await act(async () => discard.click());
  await waitFor(() => !!host.querySelector('[aria-label="Choose motors for this file"]'));
  act(() => { flush(); });
  const before = stored();
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Import motor files for AeroTech J440"]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File([
    'J440 54 400 P 0.5 2 AeroTech\n0 0\n0.1 800\n2 0',
  ], 'J440.eng')] });
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
  await waitFor(() => !!host.querySelector('.open-motor-choices label')?.parentElement?.textContent?.includes('(EX,'));
  await act(async () => button('Apply').click());
  await waitFor(() => !host.querySelector('[aria-label="Choose motors for this file"]'));
  act(() => { flush(); });
  return before;
}

it.each(['empty', 'wide'] as const)('r7 dialog refreshes file motor ids and fit cautions for %s', async kind => {
  await open('Fit choice', '', '', 0.01);
  expect(host.querySelector('[aria-label="Notices"]')!.textContent).toContain('real rocket could not be built this way');
  const dialog = host.querySelector('[aria-label="Choose motors for this file"]')!;
  if (kind === 'empty') {
    const empty = [...dialog.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find(input => input.closest('label')?.textContent?.match(/empty/i))!;
    await act(async () => empty.click());
  }
  await act(async () => button('Apply').click());
  await waitFor(() => !host.querySelector('[aria-label="Choose motors for this file"]'));
  act(() => { flush(); });
  const state = stored(), ids = motorMounts(state.tree)[0]!['fileMotorIds'];
  if (kind === 'empty') {
    expect(ids).toEqual([]);
    expect(host.querySelector('[aria-label="Notices"]')?.textContent ?? '').not.toContain('real rocket could not be built this way');
  } else {
    expect(ids).toContain(Object.values(state.mountMotors!)[0]!.meta.motorId);
    expect(host.querySelector('[aria-label="Notices"]')!.textContent).toContain('real rocket could not be built this way');
  }
}, 30_000);

it('S2-2 Apply backs the chosen EX motor out in the same history step and reports it', async () => {
  await answerStatedMotor();
  const after = stored();
  expect(Object.values(after.mountMotors!)[0]!.spec.masses[0]).toBe(2);
  expect(num(after.tree.components[0]!, 'overrideMass', NaN)).toBeCloseTo(12 / 2.20462262 - 2, 9);
  expect(host.querySelector('[aria-label="Notices"]')!.textContent).toContain('backed out again');
}, 30_000);

it('S2-3 undo and redo reconcile with the motors restored across the dialog answer', async () => {
  const before = await answerStatedMotor();
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true })));
  act(() => { flush(); });
  expect(stored().mountMotors).toEqual(before.mountMotors);
  expect(num(stored().tree.components[0]!, 'overrideMass', NaN)).toBeCloseTo(num(before.tree.components[0]!, 'overrideMass', NaN), 9);
  expect(num(stored().tree.components[0]!, 'overrideCGX', NaN)).toBeCloseTo(num(before.tree.components[0]!, 'overrideCGX', NaN), 9);
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true })));
  act(() => { flush(); });
  expect(Object.values(stored().mountMotors!)[0]!.spec.masses[0]).toBe(2);
  expect(num(stored().tree.components[0]!, 'overrideMass', NaN)).toBeCloseTo(12 / 2.20462262 - 2, 9);
}, 30_000);

it('O3 preserves embedded EX storage notices when accepting another-maker matches', async () => {
  const ex = parseEng('G42 29 127 6 0.043 0.112 Custom\n0 0\n0.1 80\n1 0')[0]!;
  const write = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('full'); });
  const warning = 'Embedded EX motors are available for this session but were not saved in browser storage.';
  try {
    await open('Ask motor', `<mmrexmotors version="1">${escapeXml(JSON.stringify([ex]))}</mmrexmotors>`);
    expect(host.querySelector('[aria-label="Notices"]')!.textContent).toContain(warning);
    await act(async () => button('Apply').click());
    await waitFor(() => !host.querySelector('[aria-label="Choose motors for this file"]'));
    const notice = host.querySelector('[aria-label="Notices"]')!.textContent;
    expect(notice).toContain(warning);
    expect(notice).not.toContain('the file names Enerjet');
  } finally { write.mockRestore(); addExMotors([]); }
}, 20000);

it('O3 keeps replacement metacharacters in the current open notice literally', async () => {
  const name = 'Ask $$ $& $\' $` motor';
  await open(name);
  await act(async () => button('Apply').click());
  await waitFor(() => !host.querySelector('[aria-label="Choose motors for this file"]'));
  const notice = host.querySelector('[aria-label="Notices"]')!.textContent;
  expect(notice).toContain(`Loaded “${name}”.`);
  expect(notice).not.toContain('the file names Enerjet');
}, 20000);

it('the real file-open dialog applies all configurations, marks dirty, and undoes/redoes once', async () => {
  await open();
  expect(host.querySelectorAll('[aria-label="Choose motors for this file"]')).toHaveLength(1);
  const before = stored();
  expect(before.savedConfigs).toHaveLength(2);
  expect(Object.values(before.mountMotors!)[0]!.openNote).toContain('Enerjet');
  await act(async () => button('Apply').click());
  await waitFor(() => !host.querySelector('[aria-label="Choose motors for this file"]'));
  flush();
  const after = stored();
  expect(Object.values(after.mountMotors!)[0]!.openNote).toBeUndefined();
  expect(after.savedConfigs!.every(c => Object.values(c.motors).every(m => !m.openNote))).toBe(true);
  await act(async () => button('✕ New').click());
  expect(host.textContent).toContain('Start a new design?');
  await act(async () => button('Cancel').click());
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true })));
  flush();
  expect(stored().mountMotors).toEqual(before.mountMotors);
  expect(stored().savedConfigs).toEqual(before.savedConfigs);
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true })));
  flush();
  expect(stored().mountMotors).toEqual(after.mountMotors);
  expect(stored().savedConfigs).toEqual(after.savedConfigs);
}, 20000);

it('Escape leaves the imported motors and repeating notes untouched', async () => {
  await open();
  const before = stored();
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(host.querySelector('[aria-label="Choose motors for this file"]')).toBeNull();
  flush();
  expect(stored().mountMotors).toEqual(before.mountMotors);
  expect(stored().savedConfigs).toEqual(before.savedConfigs);
}, 20000);

it.each(['rename', 'delete'])('S2-1 preserves the selected configuration %s across motor-answer undo and redo', async action => {
  await open();
  const before = stored();
  await act(async () => button('Apply').click());
  await waitFor(() => !host.querySelector('[aria-label="Choose motors for this file"]'));
  await act(async () => button('Motors & Configuration').click());
  const label = action === 'rename' ? 'Rename First' : 'Delete First';
  const edit = host.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`)!;
  await act(async () => edit.click());
  if (action === 'rename') {
    const input = host.querySelector<HTMLInputElement>('input[aria-label^="Rename First"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Renamed');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
  } else {
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label^="Confirm delete First"]')!.click());
  }
  for (const redo of [false, true]) {
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: redo })));
    flush();
    const configs = stored().savedConfigs!;
    if (action === 'rename') expect(configs.find(c => c.id === 'a')?.name).toBe('Renamed');
    else expect(configs.some(c => c.id === 'a')).toBe(false);
    if (!redo) expect(stored().mountMotors).toEqual(before.mountMotors);
    else expect(Object.values(stored().mountMotors!)[0]?.openNote).toBeUndefined();
  }
}, 30000);

it('C-H3 / S2-4 does not log completion or clear the older-build notice for a superseded slow open', async () => {
  await act(async () => root.unmount());
  localStorage.setItem(sessionKey, JSON.stringify({ ...stored(), appVersion: '0.001' }));
  root = createRoot(host);
  await act(async () => root.render(<PrefsProvider><App /></PrefsProvider>));
  const staleText = 'This design was restored from autosave and was read in by an earlier build';
  expect(host.textContent).toContain(staleText);
  const real = await vi.importActual<typeof import('./services/importApply.js')>('./services/importApply.js');
  let started = false;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let resolvedSlow = false;
  vi.mocked(resolveImportMotors).mockImplementationOnce(async imported => {
    started = true;
    await gate;
    const resolved = await real.resolveImportMotors(imported);
    resolvedSlow = true;
    return resolved;
  });
  const pick = async (name: string, xml: string) => {
    const picker = host.querySelector<HTMLInputElement>('input[aria-label="Open a design file"]')!;
    Object.defineProperty(picker, 'files', { configurable: true, value: [new File([xml], name)] });
    await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
    const discard = button('Open without saving');
    if (discard) await act(async () => discard.click());
  };
  const completeCount = () => sessionDebugLog.text().match(/ms import-complete\n/g)?.length ?? 0;
  const before = completeCount();
  const slowXml = '<openrocket version="1.10"><rocket><name>Slow</name><subcomponents><stage><name>Sustainer</name><subcomponents><bodytube><length>0.5</length><radius>0.016</radius><thickness>0.001</thickness></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>';
  await pick('Slow.ork', slowXml);
  await waitFor(() => started);
  await pick('Broken.ork', 'broken file');
  await waitFor(() => !!host.querySelector('[aria-label="Notices"]')?.textContent?.includes('Could not open that .ork file'));
  await act(async () => { release(); await gate; await new Promise(resolve => setTimeout(resolve, 20)); });
  await waitFor(() => resolvedSlow);
  expect(completeCount()).toBe(before);
  expect(host.textContent).toContain(staleText);
  flush();
  expect(stored().tree.name).toBe('Before open');
  expect(stored().appVersion).toBe('0.001');
  // A current open must still record completion after it applies the design.
  await pick('Current.ork', slowXml.replace('<name>Slow</name>', '<name>Current</name>'));
  await waitFor(() => completeCount() === before + 1);
  flush();
  expect(stored().tree.name).toBe('Current');
}, 30000);

it('expands a clean newer-format import after a prior import warning was collapsed', async () => {
  await open();
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  const toggle = () => host.querySelector<HTMLButtonElement>('.notice-toggle')!;
  expect(toggle().getAttribute('aria-expanded')).toBe('true');
  await act(async () => toggle().click());
  expect(toggle().getAttribute('aria-expanded')).toBe('false');

  const xml = `<openrocket version="1.11" creator="OpenRocket 24.12"><rocket><name>Future format</name>
    <subcomponents><stage><name>Sustainer</name><subcomponents><bodytube><name>Body</name>
    <length>0.4</length><radius>0.025</radius><thickness>0.001</thickness>
    </bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`;
  const picker = host.querySelector<HTMLInputElement>('input[aria-label="Open a design file"]')!;
  Object.defineProperty(picker, 'files', { configurable: true, value: [new File([xml], 'Future.ork')] });
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
  const discard = button('Open without saving');
  if (discard) await act(async () => discard.click());
  await waitFor(() => !!host.querySelector('[aria-label="Notices"]')?.textContent?.includes('Future format'));
  expect.soft(toggle().getAttribute('aria-expanded')).toBe('true');
  expect(host.querySelector('[aria-label="Notices"]')!.textContent).toContain('Warning: this file uses format 1.11');
}, 20000);
it('retires warning severity after the last other-maker caution is answered', async () => {
  // Complete launch conditions keep a separate retained-field caution out of this motor-only test.
  const simulations = exportOrk({ name: 'Launch', tree: defaultTree(), launch: DEFAULT_CONDITIONS })
    .match(/<simulations>[\s\S]*?<\/simulations>/)![0].replace(/<configid>[^<]*<\/configid>/g, '<configid>a</configid>');
  await open('Ask motor', '', simulations);
  await act(async () => button('Apply').click());
  await waitFor(() => !host.querySelector('[aria-label="Choose motors for this file"]'));
  const notice = host.querySelector('[aria-label="Notices"]')!;
  expect(notice.textContent).toContain('Loaded');
  expect(notice.textContent).not.toContain('Warning:');
  expect(host.querySelector('.notice-announce[role="alert"]')?.textContent ?? '').not.toContain('Loaded');
}, 20000);
it('keeps the retained-launch caution after the last other-maker caution is answered', async () => {
  await open();
  await act(async () => button('Apply').click());
  await waitFor(() => !host.querySelector('[aria-label="Choose motors for this file"]'));
  const notice = host.querySelector('[aria-label="Notices"]')!;
  expect(notice.textContent).not.toContain('I12.motor-unconfirmed');
  expect(notice.textContent).toContain('I24.launch-retained');
}, 20000);
