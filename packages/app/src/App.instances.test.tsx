// @vitest-environment happy-dom
import { flushTestAutosave } from './appTestAutosave.js';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { App } from './App.js';
import { PrefsProvider } from './prefs/PrefsContext.js';
import type { TreeHistory } from './hooks/useTreeHistory.js';
import * as treeModel from './tree/treeModel.js';
import * as files from './services/saveFile.js';
import { discardSession } from './services/session.js';
import { exportOrk } from './services/orkFile.js';
import { encodeShareFragment } from './services/shareLink.js';
import { applyAllowance, BUILD_ALLOWANCE_NAME, findAllowance, solveBallast } from './services/buildAllowance.js';
import { fmtSi, INITIAL_UNITS } from './prefs/units.js';

let history: TreeHistory;
vi.mock('./hooks/useTreeHistory.js', async importOriginal => {
  const real = await importOriginal<typeof import('./hooks/useTreeHistory.js')>();
  return { ...real, useTreeHistory: (...args: Parameters<typeof real.useTreeHistory>) => {
    history = real.useTreeHistory(...args);
    return history;
  } };
});

// The Measured box's solver and Apply's tree edit, real unless a test says otherwise.
vi.mock('./services/buildAllowance.js', async importOriginal => {
  const real = await importOriginal<typeof import('./services/buildAllowance.js')>();
  return { ...real, applyAllowance: vi.fn(real.applyAllowance), solveBallast: vi.fn(real.solveBallast) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const context = new Proxy({}, { get: (_t, key) => key === 'measureText' ? () => ({ width: 0 }) : () => undefined });
let host: HTMLDivElement;
let root: Root;

function excessiveTree(): RocketTree {
  let body: ComponentNode = { type: 'bodytube', id: 'deep' };
  for (let i = 0; i < 4; i++) body = { type: 'bodytube', children: [
    { type: 'podset', instanceCount: 32, children: [body] },
  ] };
  return { name: 'Oversized design', components: [{ type: 'stage', children: [body] }] };
}

beforeEach(() => {
  window.history.replaceState(null, '', window.location.pathname);
  localStorage.clear();
  localStorage.setItem('online-openrocket.workspace.v1', 'design');
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true }));
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline (test)'); }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => context) as unknown as HTMLCanvasElement['getContext']);
  host = document.createElement('div'); document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  flushTestAutosave();
  discardSession();
  window.history.replaceState(null, '', window.location.pathname);
  host.remove();
  vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear();
});
const mount = async () => { await act(async () => root.render(<PrefsProvider><App /></PrefsProvider>)); };

it('BX26-23 shows the mass of every pod in the Design panel', async () => {
  await mount();
  const tree: RocketTree = { components: [{ type: 'stage', id: 'stage', children: [
    { type: 'bodytube', id: 'core', length: 0.3, outerRadius: 0.025, overrideMass: 0.01, children: [
      { type: 'podset', id: 'pods', instanceCount: 3, children: [
        { type: 'bodytube', id: 'pod-body', length: 0.1, outerRadius: 0.01, overrideMass: 0.004, children: [
          { type: 'masscomponent', id: 'pod-weight', mass: 0.003, length: 0.01, radius: 0.005 },
        ] },
      ] },
    ] },
  ] }] };
  const withChildren = (kg: number) =>
    `${fmtSi('mass', INITIAL_UNITS.mass, kg)} ${INITIAL_UNITS.mass} with children`;
  await act(async () => { history.setTree(tree); history.setSelectedId('core'); });
  expect(host.querySelector('.comp-stats')?.textContent).toContain(withChildren(0.031));
  await act(async () => history.setSelectedId('pods'));
  expect(host.querySelector('.comp-stats')?.textContent).toContain(withChildren(0.021));
  // A part inside a pod: one copy beside its own mass, not three.
  await act(async () => history.setSelectedId('pod-body'));
  expect(host.querySelector('.comp-stats')?.textContent).toContain(withChildren(0.007));
  // A weighed stage does not take the figure away from the parts inside it.
  const weighed: RocketTree = { components: [{ ...tree.components[0]!, overrideMass: 0.5, overrideSubcomponentsMass: true }] };
  await act(async () => { history.setTree(weighed); history.setSelectedId('core'); });
  expect(host.querySelector('.comp-stats')?.textContent).toContain(withChildren(0.031));
});

it('E3 shows alignment refusal as a caution and keeps every fin rotation', async () => {
  await mount();
  const tree: RocketTree = { components: [{ type: 'stage', id: 'align-stage', children: [
    { type: 'bodytube', id: 'align-body', length: 1, outerRadius: 0.05, children:
      Array.from({ length: 60 }, (_, i) => ({ type: 'freeformfinset', id: `align-${i}`, finCount: 8,
        points: [[0, 0], [0.1, 0.05], [0.1, 0]], rotation: 0 } as ComponentNode)),
    } as ComponentNode,
  ] }] };
  await act(async () => { history.setTree(tree); history.setSelectedId('align-1'); });
  const before = history.tree;
  const button = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Auto-align fin sets'))!;
  expect(button).toBeDefined();
  await act(async () => button.click());
  expect(history.tree === before).toBe(true);
  expect(host.querySelector('.notice-bar .message-caution')?.textContent).toContain('Nothing was rotated');
}, 30_000);

const waitFor = async (check: () => boolean) => {
  const deadline = Date.now() + 10_000;
  while (!check() && Date.now() < deadline) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
  }
  expect(check()).toBe(true);
};

it('E3 shows incomplete rail checks once as a caution even without a detected collision', async () => {
  await mount();
  const tree: RocketTree = { components: [{ type: 'stage', id: 'rail-stage', children: [
    { type: 'bodytube', id: 'rail-body', length: 1, outerRadius: 0.05, children: [
      ...Array.from({ length: 317 }, (_, i) => ({ type: 'railbutton', id: `rail-${i}`, angleOffset: 0 } as ComponentNode)),
      ...Array.from({ length: 316 }, (_, i) => ({ type: 'freeformfinset', id: `fin-${i}`, finCount: 1,
        points: [[0, 0], [0.1, 0.05], [0.1, 0]], rotation: Math.PI / 2 } as ComponentNode)),
    ] } as ComponentNode,
  ] }] };
  await act(async () => history.setTree(tree));
  await waitFor(() => host.textContent?.includes('Not all rail clearances were checked') === true);
  const notes = [...host.querySelectorAll('#design-notes .message-caution')]
    .filter(n => n.textContent?.includes('Not all rail clearances were checked'));
  expect(notes).toHaveLength(1);
  expect(notes[0]!.textContent).toMatch(/foul.*rail/i);
  expect(host.querySelector('.rail-fit-findings')?.textContent ?? '').not.toContain('Not all rail clearances were checked');
}, 60_000);

it('S4a-1 shows the refused edit as a caution while keeping the rendered design', async () => {
  await mount();
  const before = history.tree;
  await act(async () => history.setTree(excessiveTree()));
  expect(history.tree).toBe(before);
  expect(host.querySelector('.notice-bar')?.textContent).toMatch(/expanded component instances.*10,000/);
  expect(host.querySelector('.notice-bar')?.textContent).toContain('That change was not applied: it would give the design');
  expect(host.querySelector('.notice-bar .message-caution')).not.toBeNull();
}, 30_000);

it.each([false, true])('keeps a refused autosave intact, downloads the original and resumes only on New (repair: %s)', async repair => {
  const key = 'online-openrocket.session.v1';
  const tree = excessiveTree();
  const original = JSON.stringify({ tree, ...(repair ? { savedConfigs: [null] } : {}), savedAt: Date.now() });
  localStorage.setItem(key, original);
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: false }));
  const save = vi.spyOn(files, 'saveFile').mockResolvedValue({ kind: 'cancelled' });
  await mount();
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 650)); });
  expect(localStorage.getItem(key)).toBe(original);
  expect(host.querySelector('.tour-card')).toBeNull();
  const button = [...host.querySelectorAll('button')].find(b => b.textContent === 'Download the autosaved design')!;
  expect(button).toBeDefined();
  await act(async () => button.click());
  expect(save).toHaveBeenCalledWith(repair ? original : expect.stringContaining('Oversized design'),
    expect.objectContaining({ extensions: [repair ? '.json' : '.ork'] }));
  expect(localStorage.getItem(key)).toBe(original);
  const newButton = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '✕ New')!;
  await act(async () => newButton.click());
  expect(host.querySelector('[aria-label="Replace the autosaved design"]')?.textContent).toContain('10,000');
  expect(localStorage.getItem(key)).toBe(original);
  const question = host.querySelector('[aria-label="Replace the autosaved design"]')!;
  expect(question.textContent).toContain('exceeds the 10,000 expanded component instance limit');
  expect(question.textContent).not.toContain('could not be read');
  const recoveryDownload = [...question.querySelectorAll<HTMLButtonElement>('button')]
    .find(b => b.textContent === 'Download the autosaved design')!;
  await act(async () => recoveryDownload.click());
  expect(save).toHaveBeenLastCalledWith(repair ? original : expect.stringContaining('Oversized design'),
    expect.objectContaining({ extensions: [repair ? '.json' : '.ork'] }));
  expect(host.querySelector('[aria-label="Replace the autosaved design"]')).not.toBeNull();
  expect(localStorage.getItem(key)).toBe(original);
  await act(async () => [...question.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Cancel')!.click());
  expect(localStorage.getItem(key)).toBe(original);
  expect(host.textContent).toContain('Autosave is paused');
  await act(async () => newButton.click());
  const continueButton = host.querySelector<HTMLButtonElement>('[aria-label="Replace the autosaved design"] .modal-danger')!;
  await act(async () => continueButton.click());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 650)); });
  expect(localStorage.getItem(key)).not.toBe(original);
  expect(host.textContent).not.toContain('Autosave is paused');
}, 30_000);

it.each(['duplicate', 'paste'] as const)('keeps selection after a refused %s', async operation => {
  await mount();
  const body = history.tree.components[0]!.children!.find(n => n.type === 'bodytube')!;
  await act(async () => history.setSelectedId(body.id!));
  const before = history.tree;
  const click = async (label: string) => {
    const button = host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
    expect(button).not.toBeNull();
    await act(async () => button.click());
  };
  if (operation === 'duplicate') {
    vi.spyOn(treeModel, 'duplicateNode').mockReturnValue({ tree: excessiveTree(), newId: 'deep' });
    await click(`Duplicate ${body.name}`);
  } else {
    await click(`Copy ${body.name}`);
    vi.spyOn(treeModel, 'pasteSubtree').mockReturnValue({ tree: excessiveTree(), newId: 'deep' });
    const paste = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Paste into'))!;
    expect(paste).toBeDefined();
    await act(async () => paste.click());
  }
  expect(history.tree).toBe(before);
  expect(history.selectedId).toBe(body.id);
  expect(host.querySelector('.notice-bar')?.textContent).toContain('That change was not applied');
}, 30_000);

it('S7-4 a refused Build allowance leaves the selection on a part that exists', async () => {
  onTestFinished(() => { vi.mocked(solveBallast).mockReset(); vi.mocked(applyAllowance).mockReset(); });
  await mount();
  const body = history.tree.components[0]!.children!.find(n => n.type === 'bodytube')!;
  await act(async () => history.setSelectedId(body.id!));
  // A solution inside the body tube, whatever the scale reads.
  const station = ((body['length'] as number) ?? 0.3) / 2 + 0.1;
  vi.mocked(solveBallast).mockReturnValue({ kind: 'ok', massKg: 0.02, stationM: station });
  const type = async (label: string, text: string) => {
    const field = host.querySelector<HTMLInputElement>(`input[aria-label^="${label}"]`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  await type('Measured mass of the airframe', '200');
  await type('Measured CG from nose tip', '300');
  const apply = () => host.querySelector<HTMLButtonElement>('.measured-apply')!;
  expect(apply().textContent).toBe('Add “Build allowance”');
  // The insert would cross the instance cap: the edit is refused, and the
  // allowance it would have added is no part of the design to select.
  const over = excessiveTree();
  over.components[0]!.children!.push({ type: 'masscomponent', id: 'refused-allowance', name: BUILD_ALLOWANCE_NAME });
  vi.mocked(applyAllowance).mockReturnValueOnce(over);
  const before = history.tree;
  await act(async () => apply().click());
  expect(history.tree).toBe(before);
  expect(host.querySelector('.notice-bar .message-caution')?.textContent).toContain('That change was not applied');
  expect(history.selectedId).toBe(body.id);
  // An allowance the cap lets in is selected, and so is the same one updated.
  await act(async () => apply().click());
  const added = findAllowance(history.tree)!;
  expect(added).not.toBeNull();
  expect(history.selectedId).toBe(added.id);
  await act(async () => history.setSelectedId(body.id!));
  vi.mocked(solveBallast).mockReturnValue({ kind: 'ok', massKg: 0.03, stationM: station });
  await type('Measured mass of the airframe', '210');
  expect(apply().textContent).toBe('Update “Build allowance”');
  await act(async () => apply().click());
  expect(findAllowance(history.tree)!['mass']).toBe(0.03);
  expect(history.selectedId).toBe(added.id);
}, 30_000);

it('S4a-1 refuses an autosave before initializing its old file identity', async () => {
  localStorage.setItem('online-openrocket.session.v1', JSON.stringify({ tree: excessiveTree(),
    designFile: { name: 'OldOversized.ork', via: 'opened', format: 'ork' }, savedAt: Date.now() }));
  await mount();
  expect(history.tree.name).not.toBe('Oversized design');
  const expand = host.querySelector<HTMLButtonElement>('.notice-bar button[aria-expanded="false"]');
  if (expand) await act(async () => expand.click());
  expect(host.querySelector('.notice-bar')?.textContent).toMatch(/not restored.*10,000.*starter design/);
  expect(host.textContent).not.toContain('OldOversized.ork');
  expect(document.title).not.toContain('OldOversized');
}, 30_000);

it('holds a refused autosave until the startup preservation question is answered', async () => {
  const key = 'online-openrocket.session.v1';
  const original = JSON.stringify({ tree: excessiveTree(), savedAt: Date.now() });
  localStorage.setItem(key, original);
  const tree = { ...treeModel.defaultTree(), name: 'Startup linked design' };
  window.location.hash = await encodeShareFragment(exportOrk({ name: tree.name, tree }));
  await mount();
  await waitFor(() => host.querySelector('[aria-label="Replace the autosaved design"]') !== null);
  // Wait beyond the autosave debounce so an unoffered link cannot silently win.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 650)); });
  expect(localStorage.getItem(key)).toBe(original);
  expect(host.querySelector('[role="dialog"][aria-label="Open design from link"]')).toBeNull();
  expect(host.querySelectorAll('[role="dialog"][aria-modal="true"]')).toHaveLength(1);
  expect(history.tree.name).not.toBe(tree.name);
  expect(host.textContent).toContain('Download the autosaved design');
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Replace the autosaved design"] .modal-danger')!.click());
  await waitFor(() => history.tree.name === tree.name && localStorage.getItem(key) !== original);
  expect(host.textContent).not.toContain('Autosave is paused');
}, 30_000);

it('prompts before leaving dirty starter edits while autosave is paused', async () => {
  const key = 'online-openrocket.session.v1';
  const original = JSON.stringify({ tree: excessiveTree(), savedAt: Date.now() });
  localStorage.setItem(key, original);
  await mount();
  const before = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(before);
  expect(before.defaultPrevented).toBe(false);
  await act(async () => history.setTree({ ...history.tree, name: 'Unsaved starter edits' }));
  const dirty = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(dirty);
  expect(dirty.defaultPrevented).toBe(true);
  expect(localStorage.getItem(key)).toBe(original);
  await act(async () => history.undo());
  const undone = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(undone);
  expect(undone.defaultPrevented).toBe(false);
}, 30_000);
