// @vitest-environment happy-dom
import { flushTestAutosave } from './appTestAutosave.js';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { App } from './App.js';
import { PrefsProvider } from './prefs/PrefsContext.js';
import { DEFAULT_CONDITIONS } from './services/launchConditions.js';
import { physicsKeyOf } from './services/designDerivation.js';
import { designStateFromSession } from './services/sessionRestore.js';
import { saveCustomPresets } from './services/presets.js';
import { findNode, normalizeTree, updateSubtreeNodes } from './tree/treeModel.js';
import { APP_VERSION } from './version.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLDivElement;

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
  flushTestAutosave();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const tube = (id: string, finish?: string, children?: ComponentNode[]): ComponentNode => ({
  type: 'bodytube', id, name: id, length: 0.25, outerRadius: 0.02, thickness: 0.001,
  ...(finish === undefined ? {} : { finish }),
  ...(children === undefined ? {} : { children }),
});

const design = () => ({
  name: 'Finish test',
  components: [
    { type: 'stage', id: 'upper', name: 'Upper', children: [tube('Core tube', 'rough', [
      { type: 'parachute', id: 'chute', name: 'Chute', diameter: 0.3 },
      { type: 'podset', id: 'pods', name: 'Pods', children: [tube('Pod tube', 'smooth')] },
      { type: 'parallelstage', id: 'strap-on', name: 'Strap-on', children: [tube('Booster tube', 'mirror')] },
    ])] },
    { type: 'stage', id: 'lower', name: 'Lower', children: [tube('Lower tube', 'roughunfinished')] },
    { type: 'stage', id: 'empty', name: 'Empty', children: [] },
  ],
} satisfies RocketTree);

const partFinishes = (tree: RocketTree) => ['Core tube', 'Pod tube', 'Booster tube', 'Lower tube']
  .map((id) => findNode(tree, id)?.['finish']);

it('patches only the named subtree and reaches finish-bearing parts in nested assemblies', () => {
  const tree = design();
  const next = updateSubtreeNodes(tree, 'upper', { finish: 'finishpolished' });
  expect(partFinishes(next)).toEqual(['finishpolished', 'finishpolished', 'finishpolished', 'roughunfinished']);
  expect(partFinishes(tree)).toEqual(['rough', 'smooth', 'mirror', 'roughunfinished']);
  expect(next.components[1]).toBe(tree.components[1]);
  expect(updateSubtreeNodes(tree, 'missing', { finish: 'mirror' })).toBe(tree);

  const whole = updateSubtreeNodes(tree, null, { finish: 'mirror' });
  expect(partFinishes(whole)).toEqual(['mirror', 'mirror', 'mirror', 'mirror']);
  expect(whole).not.toHaveProperty('finish');
  expect(findNode(whole, 'chute')).toBe(findNode(tree, 'chute'));
  for (const id of ['upper', 'lower', 'empty', 'chute', 'pods', 'strap-on']) {
    expect(findNode(whole, id)).not.toHaveProperty('finish');
  }
});

async function mount(tree: RocketTree) {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true }));
  localStorage.setItem('online-openrocket.session.v1', JSON.stringify({
    tree, launch: DEFAULT_CONDITIONS, savedAt: 1, configLayers: 1, appVersion: APP_VERSION,
  }));
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline (test)'); }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<PrefsProvider><App /></PrefsProvider>));
}

function selectRow(name: string) {
  const label = [...host.querySelectorAll('.tree-label')].find((el) => el.textContent === name);
  act(() => label!.closest<HTMLElement>('[role="treeitem"]')!.click());
}

function finishLabel(text = 'Surface finish (all parts)') {
  const label = [...host.querySelectorAll('label')].find((el) => el.textContent === text);
  expect(label).toBeDefined();
  return label!;
}

function finishSelect(text?: string): HTMLSelectElement {
  const control = finishLabel(text).control;
  expect(control).toBeInstanceOf(HTMLSelectElement);
  return control as HTMLSelectElement;
}

function choose(select: HTMLSelectElement, value: string) {
  act(() => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

it('shows Mixed, a shared finish and an explained disabled state in the tree panels', async () => {
  const tree = design();
  const lower = tree.components[1]!;
  lower.children = [tube('Implicit regular paint'), tube('Explicit regular paint', 'normal'),
    tube('Legacy regular paint', 'regular')];
  await mount(tree);

  selectRow('Upper');
  const label = finishLabel();
  const mixed = finishSelect();
  expect(label.htmlFor).toBe(mixed.id);
  expect(label.querySelector('button')).toBeNull();
  expect(mixed.selectedOptions[0]?.textContent).toBe('Mixed');
  expect(mixed.selectedOptions[0]?.disabled).toBe(true);
  expect(mixed.tabIndex).toBe(0);
  act(() => mixed.focus());
  expect(document.activeElement).toBe(mixed);

  selectRow('Core tube');
  const partOptions = [...finishSelect('Surface finish').options].map(({ value, text }) => [value, text]);
  expect(partOptions).toHaveLength(9);
  expect([...mixed.options].slice(1).map(({ value, text }) => [value, text])).toEqual(partOptions);

  selectRow('Lower');
  expect(finishSelect().value).toBe('normal');
  expect(finishSelect().options).toHaveLength(9);

  selectRow('Empty');
  const empty = finishSelect();
  expect(empty.disabled).toBe(true);
  expect(document.getElementById(empty.getAttribute('aria-describedby')!)?.textContent)
    .toContain('There are no parts with a surface finish here.');
});

it('applies a stage change in one undo step without coalescing a preceding edit', async () => {
  await mount(design());
  vi.spyOn(performance, 'now').mockReturnValue(1000);
  selectRow('Core tube');
  choose(finishSelect('Surface finish'), 'optimum');
  selectRow('Upper');
  choose(finishSelect(), 'finishpolished');
  expect(finishSelect().value).toBe('finishpolished');
  for (const row of ['Pods', 'Strap-on']) {
    selectRow(row);
    expect(finishSelect().value).toBe('finishpolished');
  }
  selectRow('Lower');
  expect(finishSelect().value).toBe('roughunfinished');

  const undo = host.querySelector<HTMLButtonElement>('[data-history-button="undo"]')!;
  act(() => undo.click());
  for (const [row, finish] of [['Pods', 'smooth'], ['Strap-on', 'mirror']]) {
    selectRow(row!);
    expect(finishSelect().value).toBe(finish);
  }
  selectRow('Core tube');
  expect(finishSelect('Surface finish').value).toBe('optimum');
  act(() => undo.click());
  expect(finishSelect('Surface finish').value).toBe('rough');
  expect(undo.disabled).toBe(true);
});

it('applies pod set and booster edits within their own branches', async () => {
  await mount(design());
  selectRow('Pods');
  choose(finishSelect(), 'optimum');
  selectRow('Strap-on');
  expect(finishSelect().value).toBe('mirror');
  choose(finishSelect(), 'finishpolished');
  selectRow('Pods');
  expect(finishSelect().value).toBe('optimum');
  selectRow('Core tube');
  expect(finishSelect('Surface finish').value).toBe('rough');
  selectRow('Booster tube');
  expect(finishSelect('Surface finish').value).toBe('finishpolished');
});

it('opens Rocket properties from the keyboard and applies that finish across stages', async () => {
  await mount(design());
  const rocket = host.querySelector<HTMLElement>('.tree-row-root')!;
  act(() => {
    rocket.focus();
    rocket.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect(rocket.getAttribute('aria-selected')).toBe('true');
  expect(host.querySelector('.design-props h2')?.textContent).toBe('Rocket');
  expect(finishSelect().selectedOptions[0]?.textContent).toBe('Mixed');
  choose(finishSelect(), 'smooth');
  expect(finishSelect().value).toBe('smooth');
  for (const row of ['Upper', 'Lower', 'Pods', 'Strap-on']) {
    selectRow(row);
    expect(finishSelect().value).toBe('smooth');
  }
});

function enterRoughness(value: string): HTMLInputElement {
  const input = finishLabel('Custom roughness (µm)').control as HTMLInputElement;
  act(() => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return input;
}

const roughnessHint = () => host.querySelector('[id$="-roughness-fallback"]')?.textContent?.trim();
const noticeBar = () => host.querySelector('.notice-bar')?.textContent ?? '';
const button = (text: string) => [...host.querySelectorAll('button')].find(el => el.textContent?.trim() === text)!;
const history = (direction: 'undo' | 'redo') => act(() => host.querySelector<HTMLButtonElement>(`[data-history-button="${direction}"]`)!.click());

function editField(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function savedTree(): RocketTree {
  act(() => { window.dispatchEvent(new Event('pagehide')); });
  return JSON.parse(localStorage.getItem('online-openrocket.session.v1')!).tree as RocketTree;
}

it('Dec21:S3a-g1 keeps the lug roughness during a drag there and back, Undo and Redo', async () => {
  const tree = design();
  findNode(tree, 'Core tube')!.children!.push({ type: 'launchlug', id: 'lug', name: 'Custom lug',
    outerRadius: 0.005, thickness: 0.0005, finish: 'roughunfinished', surfaceRoughness: 300e-6 });
  await mount(tree);
  selectRow('Custom lug');
  const slider = host.querySelector<HTMLInputElement>('input[type="range"][aria-label^="Outer diameter"]')!;
  const drag = (values: string[]) => {
    act(() => { slider.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
    for (const value of values) editField(slider, value);
    act(() => { slider.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); });
  };
  drag(['4']);
  expect(roughnessHint()).toBe('Custom roughness 300 µm is not used: with this bore the limit is 150 µm. The part flies Rough unfinished (250 µm).');
  expect(findNode(savedTree(), 'lug')?.surfaceRoughness).toBe(300e-6);
  history('undo');
  expect(roughnessHint()).toBeUndefined();
  history('redo');
  expect(roughnessHint()).toContain('300 µm');
  drag(['3', '10']);
  expect(roughnessHint()).toBeUndefined();
  expect(finishSelect('Surface finish').value).toBe('custom');
  expect(findNode(savedTree(), 'lug')?.surfaceRoughness).toBe(300e-6);
});

it.each([
  ['Tube fins', 'thickness', '16', '0.5'],
  ['Core tube', 'outerRadius', '4', '16'],
  ['Tube fins', 'finCount', '8', '4'],
] as const)('Dec21:S3a-g1 updates the tube-fin hint after editing %s %s', async (part, field, narrow, wide) => {
  const tree = design();
  const core = findNode(tree, 'Core tube')!;
  Object.assign(core, { outerRadius: 0.008, thickness: 0.0005 });
  core.children!.push({ type: 'tubefinset', id: 'fins', name: 'Tube fins', length: 0.05,
    finCount: 4, thickness: 0.0005, finish: 'roughunfinished', surfaceRoughness: 450e-6 });
  await mount(tree);
  const edit = (value: string) => {
    selectRow(part);
    const input = host.querySelector<HTMLInputElement>(`input[id$="-${field}"]`)!;
    act(() => input.focus());
    editField(input, value);
    act(() => input.blur());
    selectRow('Tube fins');
  };
  expect(roughnessHint()).toBeUndefined();
  edit(narrow);
  expect(roughnessHint()).toMatch(/450 µm.*limit is.*Rough unfinished/);
  edit(wide);
  expect(roughnessHint()).toBeUndefined();
  expect(finishSelect('Surface finish').value).toBe('custom');
});

it('Dec21:S3a-g1 leaves the file caution on the bar during a lug edit', async () => {
  await mount(design());
  const xml = '<openrocket version="1.10"><rocket><name>File with caution</name><subcomponents><stage><subcomponents><bodytube><length>0.25</length><radius>0.02</radius><material type="bulk" density="0">Weightless</material><subcomponents><launchlug><name>File lug</name><radius>0.005</radius><thickness>0.0005</thickness><length>0.04</length></launchlug></subcomponents></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>';
  const picker = host.querySelector<HTMLInputElement>('input[aria-label="Open a design file"]')!;
  Object.defineProperty(picker, 'files', { value: [new File([xml], 'Caution.ork')] });
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
  const proceed = button('Open without saving');
  if (proceed) await act(async () => proceed.click());
  await vi.waitFor(async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(host.textContent).toContain('File lug');
  }, { interval: 1 });
  const expand = host.querySelector<HTMLButtonElement>('.notice-bar button[aria-expanded="false"]');
  if (expand) act(() => expand.click());
  expect(noticeBar()).toContain('zero bulk density');
  selectRow('File lug');
  const custom = enterRoughness('300');
  act(() => custom.blur());
  const diameter = host.querySelector<HTMLInputElement>('input[id$="-outerRadius"]')!;
  act(() => diameter.focus());
  editField(diameter, '4');
  act(() => diameter.blur());
  expect(roughnessHint()).toContain('300 µm');
  expect(noticeBar()).toContain('zero bulk density');
});

it('Dec21:S13b-g2 keeps the roughness and the Scale receipt while choosing a finish', async () => {
  const tree = design();
  findNode(tree, 'Core tube')!.children!.push({ type: 'tubefinset', id: 'fins', name: 'Custom tube fins',
    length: 0.05, finCount: 6, outerRadius: 0.006, thickness: 0.001, finish: 'roughunfinished', surfaceRoughness: 400e-6 });
  await mount(tree);
  selectRow('Custom tube fins');
  expect(finishSelect('Surface finish').value).toBe('custom');
  await act(async () => { button('⤢ Scale…').click(); });
  act(() => button('0.5×').click());
  act(() => button('Scale to 50.0 %').click());
  expect(finishSelect('Surface finish').value).toBe('roughunfinished');
  expect(findNode(savedTree(), 'fins')?.surfaceRoughness).toBe(400e-6);
  expect(noticeBar()).toContain('stored custom roughness 400 µm exceeds');
  choose(finishSelect('Surface finish'), 'smooth');
  expect(roughnessHint()).toBeUndefined();
  expect(noticeBar()).toContain('stored custom roughness 400 µm exceeds');
  history('undo');
  expect(roughnessHint()).toContain('400 µm');
  history('undo');
  expect(finishSelect('Surface finish').value).toBe('custom');
});

it('Dec21:S3a-b7 keeps the restored physics key and explains zero bulk and active fillet density', async () => {
  const tree = design();
  const core = findNode(tree, 'Core tube')!;
  Object.assign(core, { density: 0, materialName: 'Weightless' });
  core.children!.push({ type: 'trapezoidfinset', id: 'fillets', name: 'Fillets', filletRadius: 0.001, filletDensity: 0 },
    { type: 'trapezoidfinset', id: 'dry-fins', name: 'No fillets', filletRadius: 0, filletDensity: 0 });
  Object.assign(findNode(tree, 'Lower tube')!, { density: 0, overrideMass: 0.01 });
  Object.assign(findNode(tree, 'strap-on')!, { overrideMass: 0.02, overrideSubcomponentsMass: true });
  Object.assign(findNode(tree, 'Booster tube')!, { density: 0 });
  const normalized = normalizeTree(tree);
  const { state, restoreNotes } = designStateFromSession({ tree, launch: DEFAULT_CONDITIONS, savedAt: 1, configLayers: 1 },
    { legacyMaxMotorLengthM: null });
  expect(restoreNotes).toEqual([]);
  expect(physicsKeyOf(state.tree.components)).toBe(physicsKeyOf(normalized.components));
  expect(findNode(state.tree, 'Core tube')).toMatchObject({ density: 0, materialName: 'Weightless' });
  await mount(tree);
  const fallback = (key: string) => host.querySelector(`[id$="-${key}-fallback"]`)?.textContent;
  for (const [part, key] of [['Core tube', 'density'], ['Fillets', 'filletDensity']]) {
    selectRow(part!);
    expect(fallback(key!)).toBe('A density of 0 cannot be flown: the simulation uses 680 kg/m³ (Cardboard).');
  }
  selectRow('No fillets');
  expect(fallback('filletDensity')).toBeUndefined();
  selectRow('Lower tube');
  expect(fallback('density')).toBeUndefined();
  selectRow('Booster tube');
  expect(fallback('density')).toBeUndefined();
});

it('Dec21:S3a-b7 explains stored zero density once the old My part is picked', async () => {
  saveCustomPresets([{ kind: 'BodyTube', manufacturer: 'Mine', partNo: 'Legacy tube', description: '',
    savedComponent: true, material: { type: 'BULK', name: 'Weightless', density: 0 } }]);
  await mount(design());
  selectRow('Core tube');
  await act(async () => button('📦 Choose from preset database…').click());
  const filter = [...host.querySelectorAll('label')].find(label => label.textContent?.includes('My parts only'))!;
  await act(async () => (filter.control as HTMLInputElement).click());
  const row = [...host.querySelectorAll<HTMLTableRowElement>('tbody tr')].find(tr => tr.cells[1]?.textContent === 'Legacy tube')!;
  await act(async () => row.click());
  expect(host.querySelector('[id$="-density-fallback"]')?.textContent).toContain('680 kg/m³ (Cardboard)');
  expect(findNode(savedTree(), 'Core tube')).toMatchObject({ density: 0, materialName: 'Weightless' });
  expect(noticeBar()).not.toContain('zero bulk density');
});

it('clears custom roughness when choosing a part preset or clearing the field', async () => {
  await mount(design());
  selectRow('Core tube');
  let input = enterRoughness('12');
  act(() => input.blur());
  choose(finishSelect('Surface finish'), 'mirror');
  expect(finishSelect('Surface finish').value).toBe('mirror');
  expect(input.value).toBe('');

  input = enterRoughness('12');
  expect(finishSelect('Surface finish').value).toBe('custom');
  enterRoughness('');
  act(() => input.blur());
  expect(finishSelect('Surface finish').value).toBe('optimum');
  expect(input.value).toBe('');
});

it('copies custom roughness to eligible parts and just the appearance preset to a fairing', async () => {
  const tree = design();
  const core = findNode(tree, 'Core tube')!;
  core.children!.push({ type: 'fairing', id: 'fairing', name: 'Camera shroud', length: 0.04, height: 0.012, thickness: 0.01 });
  await mount(tree);
  selectRow('Core tube');
  const input = enterRoughness('19');
  act(() => input.blur());
  const all = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === '→ all')!;
  act(() => all.click());
  selectRow('Lower tube');
  expect(finishSelect('Surface finish').value).toBe('custom');
  expect((finishLabel('Custom roughness (µm)').control as HTMLInputElement).value).toBe('19');
  selectRow('Lower');
  expect(finishSelect().selectedOptions[0]?.textContent).toBe('Custom');
  selectRow('Camera shroud');
  expect(finishSelect('Surface finish').value).toBe('smooth');
  expect(host.querySelector('[aria-label="Custom roughness (µm)"]')).toBeNull();
});

it('reports the requested and flown roughness when input exceeds the supported range', async () => {
  const tree = design();
  findNode(tree, 'Core tube')!.children!.push({ type: 'launchlug', id: 'lug', name: '5 mm lug',
    outerRadius: 0.003, thickness: 0.0005 });
  await mount(tree);
  selectRow('Core tube');
  let input = enterRoughness('1e305');
  expect(host.textContent).toContain('Entered 1e+305 µm. The app uses 500 µm instead.');
  act(() => input.blur());
  expect(input.value).toBe('500');

  selectRow('5 mm lug');
  input = enterRoughness('18000');
  expect(host.textContent).toContain('Entered 18000 µm. The app uses 250 µm instead.');
  act(() => input.blur());
  expect(input.value).toBe('250');

  input = enterRoughness('-1');
  expect(host.textContent).toContain('Entered -1 µm. The app uses 0 µm instead.');
  act(() => input.blur());
  expect(input.value).toBe('0');
});

it('edits a custom part roughness and replaces it when a scope preset is chosen', async () => {
  await mount(design());
  selectRow('Core tube');
  expect(finishSelect('Surface finish').getAttribute('aria-describedby')).toBeTruthy();
  expect(host.textContent).toContain('mass-production aircraft paint at 20 µm');
  const input = finishLabel('Custom roughness (µm)').control as HTMLInputElement;
  act(() => input.focus());
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '8.5');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(finishSelect('Surface finish').value).toBe('custom');
  act(() => input.blur());
  selectRow('Upper');
  choose(finishSelect(), 'optimum');
  selectRow('Core tube');
  expect(finishSelect('Surface finish').value).toBe('optimum');
  expect((finishLabel('Custom roughness (µm)').control as HTMLInputElement).value).toBe('');
});
