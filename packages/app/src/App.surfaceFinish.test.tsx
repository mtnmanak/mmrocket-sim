// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { App } from './App.js';
import { PrefsProvider } from './prefs/PrefsContext.js';
import { DEFAULT_CONDITIONS } from './services/launchConditions.js';
import { findNode, updateSubtreeNodes } from './tree/treeModel.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLDivElement;

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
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
    tree, launch: DEFAULT_CONDITIONS, savedAt: 1,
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
