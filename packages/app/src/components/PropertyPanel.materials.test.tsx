// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, onTestFinished, beforeEach, expect, it, vi } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { PropertyPanel } from './PropertyPanel.js';
import * as userMaterialsHook from './useUserMaterials.js';
import { PreferencesDialog } from './PreferencesDialog.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { makeNode } from '../tree/treeModel.js';
import { KERNEL_DEFAULT_MATERIALS } from '../tree/kernelDefaults.js';
import { loadBundledPresets, presetPatch } from '../services/presets.js';
import { BULK_MATERIALS, SURFACE_MATERIALS, LINE_MATERIALS } from '../data/materials.js';
import { loadUserMaterials, saveUserMaterials, USER_MATERIALS_CHANGED, USER_MATERIALS_KEY } from '../services/userMaterials.js';
import { exportOrk, importOrk } from '../services/orkFile.js';
import { exportRkt, importRkt } from '../services/rocksimFile.js';
import { designMaterials } from '../services/designMaterials.js';
import { INITIAL_UNITS, noticeQuantity } from '../prefs/units.js';
import type { FlightTree } from '../model/design.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
let patches: Partial<ComponentNode>[];
const tube = (id: string, extra: Partial<ComponentNode> = {}): ComponentNode => ({ id, type: 'bodytube', name: id, length: 0.2, outerRadius: 0.025, thickness: 0.001, density: 680, ...extra });
it('warns when saving a named material sets an unreadable library aside', () => {
  localStorage.setItem(USER_MATERIALS_KEY, '{broken');
  show(tube('t', { materialName: 'My mix', density: 900 }));
  click(button('Save to My materials: Material'));
  expect([...host.querySelectorAll('[role="status"] .message-caution')].some(note => note.textContent?.includes('kept a copy'))).toBe(true);
  expect(loadUserMaterials()).toEqual([{ kind: 'bulk', name: 'My mix', density: 900 }]);
});
const treeOf = (...children: ComponentNode[]): RocketTree => ({ name: 'Materials', components: [{ type: 'stage', id: 's', children }] });
it('Dec21:S3a-b7 gives the density that flies in the chosen unit', () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { density: 'g/cm³' } }));
  show(tube('t', { density: 0 }));
  expect(host.querySelector('[id$="-density-fallback"]')?.textContent)
    .toBe('A density of 0 cannot be flown: the simulation uses 0.68 g/cm³ (Cardboard).');
});
it('J4 r4 names a blank stage covering a component override', () => {
  const node = tube('t', { overrideMass: 0.1 });
  const tree = treeOf(node);
  Object.assign(tree.components[0]!, { name: '   ', overrideMass: 1, overrideSubcomponentsMass: true });
  show(node, tree);
  expect(host.querySelector('.override-suppressed strong')?.textContent).toBe('Stage');
});
it.each(['Elastic cord (flat 19 mm, 3/4 in)', 'Elastic cord (flat 25 mm, 1 in)'])('J4 S7e-2 shows the suspect elastic caution beside the picker for %s', lineMaterialName => {
  show({ type: 'shockcord', id: 'cord', lineMaterialName, lineDensity: lineMaterialName.includes('25 mm') ? 0.0016 : 0.0012 });
  expect(host.textContent).toContain('canopy that is too small');
  expect(host.textContent).toContain('Elastic cord, corrected');
});
it('J4 r3 does not warn about a measured elastic density under an exchange name', () => {
  show({ type: 'shockcord', id: 'cord', lineMaterialName: 'Elastic cord (flat 19 mm, 3/4 in)', lineDensity: 0.0123 });
  expect(host.textContent).not.toContain('suspect low density');
});
it.each([
  ['surface', 'parachute', 'Canopy material', 'surfaceDensity'],
  ['line', 'shockcord', 'Cord material', 'lineDensity'],
] as const)('HF2 limits selected custom %s material density', async (kind, nodeType, label, key) => {
  // My materials refuses such an entry (userMaterials.test.ts); a design's own
  // part can still carry one, so the pick from "In this design" is refused here.
  const nameKey = kind === 'surface' ? 'surfaceMaterialName' : 'lineMaterialName';
  const carrier: ComponentNode = { type: nodeType, id: 'carrier', [nameKey]: 'Huge', [key]: 1e100 };
  const node: ComponentNode = { type: nodeType, id: 'recovery' };
  show(node, treeOf(node, carrier));
  const menu = select(label);
  const option = [...menu.options].find(o => o.textContent?.includes('Huge'))!;
  pick(menu, option.value);
  expect(patches.at(-1)?.[key]).toBeUndefined();
  expect(host.querySelector('.message-caution')?.textContent).toMatch(/beyond the numbers the simulator can handle/);
});
it.each([['broken JSON', false], ['[null,{"kind":"bulk","name":"Old mix","density":850}]', true]])('R4 shows the recovery copy when saving a material fails (stored list %s)', (raw, canExport) => {
  localStorage.setItem(USER_MATERIALS_KEY, raw);
  show(tube('t', { materialName: 'My mix', density: 900 }));
  const real = localStorage.setItem;
  onTestFinished(() => { Object.defineProperty(localStorage, 'setItem', { configurable: true, value: real }); });
  vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
    if (key === USER_MATERIALS_KEY) throw new Error('full');
    real.call(localStorage, key, value);
  });
  click(button('Save to My materials: Material'));
  expect([...host.querySelectorAll('.message-caution')].some(n => n.textContent?.includes('Nothing new was saved') && n.textContent.includes('recovery copy'))).toBe(true);
  expect(host.textContent?.includes('Export CSV to keep a copy before trying again.')).toBe(canExport);
});
it('clears an information tier when later material validation fails', () => {
  show(tube('t', { materialName: 'My mix', density: 900 }));
  click(button('Save to My materials: Material'));
  expect(host.textContent).toContain('Saved in My materials.');
  show(tube('t', { density: 900 }));
  const field = host.querySelector<HTMLInputElement>('input[placeholder="Optional"]')!;
  type(field, 'Balsa');
  act(() => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  expect([...host.querySelectorAll('.message-caution')].some(n => n.textContent?.includes('built-in list'))).toBe(true);
});
const show = (node: ComponentNode, tree = treeOf(node)) => act(() => root.render(<PrefsProvider>
  <PropertyPanel tree={tree} node={node} onPatch={p => patches.push(p)} />
</PrefsProvider>));
const select = (label = 'Material') => host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.getAttribute('aria-label') === label || b.textContent === label)!;
const click = (el: HTMLElement) => act(() => el.click());
const input = (text: string): HTMLInputElement => {
  const label = [...host.querySelectorAll('label')].find(l => l.textContent === text)!;
  return host.querySelector<HTMLInputElement>(`[id="${label.htmlFor}"]`)!;
};
const type = (el: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const pick = (el: HTMLSelectElement, value: string) => act(() => {
  el.value = value; el.dispatchEvent(new Event('change', { bubbles: true }));
});
beforeEach(() => {
  localStorage.clear(); patches = [];
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});

it.each([['parachute', 'Line material'], ['shockcord', 'Cord material']] as const)(
  'shows the corrected Paraline width for a %s while retaining its exchange name and density', (type, label) => {
    show({ type, id: 'recovery' });
    const menu = select(label);
    const name = 'Paraline small IIIA (6.4 mm, 1.4 in)';
    const option = [...menu.options].find(o => o.value === name)!;
    expect(option.textContent).toContain('6.4 mm, 1/4 in');
    expect(option.textContent).not.toContain('1.4 in');
    pick(menu, option.value);
    expect(patches.at(-1)).toMatchObject({ lineMaterialName: name, lineDensity: 0.00371829 });
  },
);

it('shows the corrected Paraline width for the selected imported spelling', () => {
  const name = 'Paraline Small IIIA (6.4 mm, 1.4 in)';
  show({ type: 'shockcord', id: 'cord', lineMaterialName: name, lineDensity: 0.004 });
  const menu = select('Cord material');
  expect(menu.value).toBe(name);
  expect(menu.selectedOptions[0]?.textContent).toContain('6.4 mm, 1/4 in');
  expect(patches).toEqual([]);
});

it('shows the corrected Paraline width on a saved material option without changing its payload', () => {
  const name = 'Paraline Small IIIA (6.4 mm, 1.4 in)';
  // Current storage validation reserves built-in names. Supply the row at the picker boundary.
  const library = vi.spyOn(userMaterialsHook, 'useUserMaterials');
  onTestFinished(() => { library.mockRestore(); });
  library.mockReturnValue({ materials: [{ kind: 'line', name, density: 0.004 }], note: '', available: true });
  show({ type: 'shockcord', id: 'cord' });
  const menu = select('Cord material');
  const option = menu.querySelector<HTMLOptionElement>('optgroup[label="My materials"] option')!;
  expect(option.textContent).toContain('6.4 mm, 1/4 in');
  pick(menu, option.value);
  expect(patches.at(-1)).toMatchObject({ lineMaterialName: name, lineDensity: 0.004 });
});

it('S3c-g3 shows a safe material caption and retains the raw option value', () => {
  const name = 'Mixed\u202e foam';
  const library = vi.spyOn(userMaterialsHook, 'useUserMaterials');
  onTestFinished(() => library.mockRestore());
  library.mockReturnValue({ materials: [{ kind: 'bulk', name, density: 680 }], note: '', available: true });
  show({ type: 'bodytube', id: 'tube' });
  const menu = select();
  const option = menu.querySelector<HTMLOptionElement>('optgroup[label="My materials"] option')!;
  expect(option.textContent).toContain('Mixed[U+202E] foam (');
  expect(option.value).toContain(name);
  pick(menu, option.value);
  expect(patches.at(-1)).toMatchObject({ materialName: name, density: 680 });
});

it.each([
  ['bodytube', 'Material', 'materialName', 'density', 'Cardboard', 680],
  ['parachute', 'Canopy material', 'surfaceMaterialName', 'surfaceDensity', 'Ripstop nylon', 0.067],
  ['shockcord', 'Cord material', 'lineMaterialName', 'lineDensity', 'Elastic cord (round 2 mm, 1/16 in)', 0.0018],
] as const)('matches the default material on a %s with absent density', (type, label, nameKey, densityKey, name, density) => {
  const node = { type, id: 'default', [nameKey]: name } as ComponentNode;
  show(node);
  expect(select(label).value).toBe(name);
  expect(select(label).selectedOptions[0]!.textContent).toContain(`(${density} `);
  expect(patches).toEqual([]);
  expect(node[densityKey]).toBeUndefined();
});

it.each(['parachute', 'streamer'] as const)('keeps built-in canopy selection after a %s .rkt round-trip', type => {
  const node: ComponentNode = { type, id: 'paper', name: 'Paper canopy', surfaceMaterialName: 'Crêpe paper',
    surfaceDensity: 0.025, diameter: 0.3, stripLength: 0.5, stripWidth: 0.05 };
  const result = importRkt(exportRkt({ name: 'Paper', tree: treeOf(tube('body', { children: [node] })) }));
  const all = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap(n => [n, ...all(n.children ?? [])]);
  const restored = all(result.tree.components).find(n => n.name === 'Paper canopy')!;
  expect(restored.surfaceDensity).toBeCloseTo(0.025, 14);
  show(restored, result.tree);
  expect(select('Canopy material').value).toBe('Crêpe paper');
  expect(select('Canopy material').selectedOptions[0]!.textContent).toContain('(0.025 kg/m²)');
  expect(patches).toEqual([]);
});

it.each([
  ['bodytube', 'Material', 'materialName', 'density', BULK_MATERIALS],
  ['parachute', 'Canopy material', 'surfaceMaterialName', 'surfaceDensity', SURFACE_MATERIALS],
  ['shockcord', 'Cord material', 'lineMaterialName', 'lineDensity', LINE_MATERIALS],
] as const)('shows the exact name and density pair on a %s', (type, label, nameKey, densityKey, materials) => {
  const builtIn = materials[0]!;
  const density = builtIn.density * 0.75;
  show({ type, id: 'different-density', [nameKey]: builtIn.name, [densityKey]: density } as ComponentNode);
  const selected = select(label).selectedOptions[0]!;
  expect(selected.textContent).toContain(`${builtIn.name} (${density} `);
  expect(selected.value).not.toBe(builtIn.name);
  pick(select(label), selected.value);
  expect(patches).toEqual([]);
  pick(select(label), builtIn.name);
  expect(patches).toEqual([{ [nameKey]: builtIn.name, [densityKey]: builtIn.density }]);
});
afterEach(() => { act(() => root.unmount()); host.remove(); localStorage.clear(); vi.restoreAllMocks(); });

it.each([
  ['Material', 'materialName', 'density'],
  ['Fillet material', 'filletMaterialName', 'filletDensity'],
] as const)('S3a-13 shows every %s option in the preferred bulk density unit and applies exact SI', (label, nameKey, densityKey) => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { density: 'g/cm³' } }));
  saveUserMaterials([{ kind: 'bulk', name: 'Saved mix', density: 1500.125 }]);
  const node: ComponentNode = { ...makeNode('freeformfinset'), [nameKey]: 'Current mix', [densityKey]: 1250 };
  const tree: FlightTree = { ...treeOf(node), documentMaterials: [
    { kind: 'bulk', name: 'Document mix', density: 1650 },
    { kind: 'bulk', name: 'Similar mix', density: 1500 },
    { kind: 'bulk', name: 'Similar mix', density: 1500.125 },
  ] };
  show(node, tree);
  const menu = select(label);
  expect.soft(menu.selectedOptions[0]?.textContent).toContain('Current mix (1.25 g/cm³)');
  expect.soft([...menu.options].find(option => option.value === 'Balsa')?.textContent).toBe('Balsa (0.17 g/cm³)');
  const designOptions = [...menu.querySelectorAll<HTMLOptionElement>('optgroup[label="In this design"] option')];
  expect.soft(designOptions.map(option => option.textContent)).toContain('Document mix (1.65 g/cm³)');
  const similar = designOptions.filter(option => option.textContent?.startsWith('Similar mix'));
  expect.soft(similar.map(option => option.textContent)).toEqual([
    'Similar mix (1.5 g/cm³ · 1500 kg/m³)', 'Similar mix (1.5 g/cm³ · 1500.125 kg/m³)',
  ]);
  for (const [index, option] of similar.entries()) {
    pick(menu, option.value);
    expect(patches.at(-1)).toMatchObject({ [nameKey]: 'Similar mix', [densityKey]: index === 0 ? 1500 : 1500.125 });
  }
  const saved = menu.querySelector<HTMLOptionElement>('optgroup[label="My materials"] option')!;
  expect.soft(saved.textContent).toBe('Saved mix (1.5 g/cm³)');
  pick(menu, saved.value);
  expect(patches.at(-1)).toMatchObject({ [nameKey]: 'Saved mix', [densityKey]: 1500.125 });
});

it.each([
  ['Material', 'materialName', 'density'],
  ['Fillet material', 'filletMaterialName', 'filletDensity'],
] as const)('S3a-13 distinguishes the selected %s from a rounded same-name design option', (label, nameKey, densityKey) => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { density: 'g/cm³' } }));
  const node = { ...makeNode('freeformfinset'), [nameKey]: 'Similar mix', [densityKey]: 1500 };
  const tree: FlightTree = { ...treeOf(node), documentMaterials: [{ kind: 'bulk', name: 'Similar mix', density: 1500.125 }] };
  show(node, tree);
  const menu = select(label);
  expect.soft(menu.selectedOptions[0]?.textContent).toContain('Similar mix (1.5 g/cm³ · 1500 kg/m³)');
  const other = menu.querySelector<HTMLOptionElement>('optgroup[label="In this design"] option')!;
  expect.soft(other.textContent).toBe('Similar mix (1.5 g/cm³ · 1500.125 kg/m³)');
  pick(menu, other.value);
  expect(patches.at(-1)).toMatchObject({ [nameKey]: 'Similar mix', [densityKey]: 1500.125 });
});

it('W4I post-cap shows stored densities when a part material rounds like a My materials or built-in option', () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { density: 'g/cm³' } }));
  saveUserMaterials([{ kind: 'bulk', name: 'Saved mix', density: 1500.125 }]);
  const node = { ...makeNode('bodytube'), materialName: 'Saved mix', density: 1500 };
  show(node, treeOf(node));
  const menu = select('Material');
  expect.soft(menu.selectedOptions[0]?.textContent).toContain('Saved mix (1.5 g/cm³ · 1500 kg/m³)');
  expect(menu.querySelector('optgroup[label="My materials"] option')!.textContent).toBe('Saved mix (1.5 g/cm³ · 1500.125 kg/m³)');
});

it.each([
  ['bulk', 'bodytube', 'Material', 'materialName', 'density'],
  ['surface', 'parachute', 'Canopy material', 'surfaceMaterialName', 'surfaceDensity'],
  ['line', 'shockcord', 'Cord material', 'lineMaterialName', 'lineDensity'],
  ['bulk', 'freeformfinset', 'Fillet material', 'filletMaterialName', 'filletDensity'],
] as const)('offers compatible document %s materials once and applies their exact pair to %s',
  (kind, partType, label, nameKey, densityKey) => {
    const source = { type: partType, id: 'source', [nameKey]: 'Shared mix', [densityKey]: 2 } as ComponentNode;
    const target = { type: partType, id: 'target', crossSection: 'rounded' } as ComponentNode;
    const tree: FlightTree = { ...treeOf(source, target), documentMaterials: [
      { kind, name: 'Shared mix', density: 2 }, { kind, name: 'Unused mix', density: 3.125 },
      { kind: kind === 'bulk' ? 'surface' : 'bulk', name: 'Wrong kind', density: 4 },
    ] };
    show(target, tree);
    const options = [...select(label).querySelectorAll<HTMLOptionElement>('optgroup[label="In this design"] option')];
    expect(options).toHaveLength(2);
    expect(options.filter(o => o.textContent?.includes('Shared mix'))).toHaveLength(1);
    const unused = options.find(o => o.textContent?.includes('Unused mix'))!;
    expect(unused).toBeDefined();
    pick(select(label), unused.value);
    expect(patches).toEqual([{ [nameKey]: 'Unused mix', [densityKey]: 3.125,
      ...(nameKey === 'filletMaterialName' ? { filletMaterialGroup: undefined } : {}) }]);
  });

it.each([['Cardboard', 700], ['Balsa', 120]] as const)(
  'Round2 built-in document name %s cannot offer a misleading density after remount', (name, density) => {
    const target = tube('target');
    const tree: FlightTree = { ...treeOf(target), documentMaterials: [{ kind: 'bulk', name, density }] };
    show(target, tree);
    expect([...select().querySelectorAll('optgroup[label="In this design"] option')]
      .some(o => o.textContent?.includes(name))).toBe(false);
    // Only the built-in pair can be picked; it still displays that pair on remount.
    const builtIn = BULK_MATERIALS.find(m => m.name === name)!;
    pick(select(), name);
    expect(patches).toEqual([{ materialName: name, density: builtIn.density }]);
    const patched = { ...target, ...patches[0] };
    act(() => root.unmount());
    root = createRoot(host);
    show(patched, { ...tree, ...treeOf(patched) });
    expect(select().selectedOptions[0]!.textContent).toContain(String(builtIn.density));
    expect(tree.documentMaterials).toEqual([{ kind: 'bulk', name, density }]);
  });

it('shows design and browser groups; a pick writes the exact pair in one patch', () => {
  saveUserMaterials([{ kind: 'bulk', name: 'Saved mix', density: 1234 }]);
  const a = tube('a', { materialName: 'Design mix', density: 900 });
  const b = tube('b', { materialName: 'Design mix', density: 1000 });
  const target = tube('target');
  const tree = treeOf(a, b, target);
  show(target, tree);
  expect([...select().querySelectorAll('optgroup')].map(g => g.label)).toEqual(['In this design', 'My materials']);
  const options = [...select().querySelectorAll<HTMLOptionElement>('optgroup[label="In this design"] option')];
  expect(options.map(o => o.textContent)).toEqual(['Design mix (900 kg/m³)', 'Design mix (1000 kg/m³)']);
  pick(select(), options[1]!.value);
  expect(patches).toEqual([{ materialName: 'Design mix', density: 1000 }]);
  patches = [];
  pick(select(), select().querySelector<HTMLOptionElement>('optgroup[label="My materials"] option')!.value);
  expect(patches).toEqual([{ materialName: 'Saved mix', density: 1234 }]);
  show(a, tree);
  expect([...select().options].filter(o => o.textContent?.includes('Design mix (900'))).toHaveLength(1);
  expect(select().value).toBe('Design mix');
  expect(select().selectedOptions[0]!.textContent).toBe("Design mix (900 kg/m³) — this part's material");
  expect(select().selectedOptions[0]!.parentElement).toBe(select());
});
it.each(['In this design', 'My materials'])('keeps a picked %s entry selected in its group with the next entry reachable', group => {
  const first = tube('first', { materialName: 'Bravo mix', density: 900 });
  const second = tube('second', { materialName: 'Charlie mix', density: 1000 });
  const target = tube('target', { materialName: 'Cardboard' });
  saveUserMaterials([{ kind: 'bulk', name: 'Bravo mix', density: 900 }, { kind: 'bulk', name: 'Charlie mix', density: 1000 }]);
  show(target, treeOf(first, second, target));
  const option = select().querySelector<HTMLOptionElement>(`optgroup[label="${group}"] option`)!;
  const value = option.value;
  pick(select(), value);
  expect(patches).toEqual([{ materialName: 'Bravo mix', density: 900 }]);
  const patched = { ...target, ...patches[0] };
  show(patched, treeOf(first, second, patched));
  expect(select().selectedOptions[0]).toBe(option);
  expect(option.parentElement?.getAttribute('label')).toBe(group);
  expect(option.nextElementSibling?.textContent).toBe('Charlie mix (1000 kg/m³)');
  expect([...select().children].some(child => child.tagName === 'OPTION' && child.textContent?.startsWith('Bravo mix'))).toBe(false);
  // Inserting an earlier entry must not change the selected pair's value.
  const earlier = tube('earlier', { materialName: 'Alpha mix', density: 800 });
  act(() => { saveUserMaterials([{ kind: 'bulk', name: 'Alpha mix', density: 800 }, ...loadUserMaterials()]); });
  show(patched, treeOf(earlier, first, second, patched));
  expect(select().value).toBe(value);
  expect(select().selectedOptions[0]).toBe(option);
  pick(select(), (option.nextElementSibling as HTMLOptionElement).value);
  expect(patches.at(-1)).toEqual({ materialName: 'Charlie mix', density: 1000 });
  const next = { ...target, ...patches.at(-1) };
  show(next, treeOf(earlier, first, second, next));
  expect(select().selectedOptions[0]!.parentElement?.getAttribute('label')).toBe(group);
  // An ordinary built-in pick leaves the group selection state.
  pick(select(), 'Cardboard');
  show(target, treeOf(first, second, target));
  expect(select().value).toBe('Cardboard');
  expect(patches).toHaveLength(3);
});
it('keeps the visible Save, Update and Saved wording in each accessible name', () => {
  const node = tube('target', { materialName: 'My mix', density: 900 });
  show(node);
  for (const label of ['Save to My materials: Material', 'Update in My materials: Material', 'Saved in My materials: Material']) {
    const control = button(label);
    expect(control).toBeDefined();
    const visible = control.textContent!.replace(/^☆\s*/, '').trim();
    expect(control.getAttribute('aria-label')).toContain(visible);
    act(() => { saveUserMaterials([{ kind: 'bulk', name: 'My mix', density: label.startsWith('Save to') ? 800 : 900 }]); });
  }
});
it.each(['Save', 'Update'])('returns focus to the material select after a successful %s', action => {
  const node = tube('target', { materialName: 'My mix', density: 900 });
  if (action === 'Update') saveUserMaterials([{ kind: 'bulk', name: 'My mix', density: 800 }]);
  show(node);
  const control = button(action === 'Save' ? 'Save to My materials: Material' : 'Update in My materials: Material');
  act(() => control.focus()); click(control);
  expect(document.activeElement).toBe(select());
  expect(button('Saved in My materials: Material').disabled).toBe(true);
  expect(loadUserMaterials()).toEqual([{ kind: 'bulk', name: 'My mix', density: 900 }]);
  expect(patches).toEqual([]);
});
it.each([
  ['surfaceDensity', 'surfaceMaterialName', 'Canopy material', 'surface', 'parachute', 'kg/m²'],
  ['lineDensity', 'lineMaterialName', 'Cord material', 'line', 'shockcord', 'kg/m'],
  ['filletDensity', 'filletMaterialName', 'Fillet material', 'bulk', 'freeformfinset', 'kg/m³'],
] as const)('wires %s to compatible design and browser materials', (densityKey, nameKey, label, kind, partType, unit) => {
  saveUserMaterials([{ kind, name: 'Saved', density: 5 }]);
  const source = { type: partType, id: 'source', [densityKey]: 2, [nameKey]: 'Design' } as ComponentNode;
  const target = { type: partType, id: 'target' } as ComponentNode;
  show(target, treeOf(source, target));
  expect(select(label).querySelector('optgroup[label="In this design"]')?.textContent).toContain(`Design (2 ${unit})`);
  pick(select(label), select(label).querySelector<HTMLOptionElement>('optgroup[label="My materials"] option')!.value);
  expect(patches).toEqual([{ [nameKey]: 'Saved', [densityKey]: 5, ...(nameKey === 'filletMaterialName' ? { filletMaterialGroup: undefined } : {}) }]);
});
it('names a custom material on Enter or blur, trims it, retains density and refuses a built-in name', () => {
  show(tube('t', { density: 456 }));
  const name = input('Material name');
  expect(name.maxLength).toBe(80);
  act(() => name.focus()); type(name, 'cUsToM'); act(() => name.blur());
  expect(patches).toEqual([]);
  expect(host.textContent).toContain('Custom is reserved for unnamed materials');
  act(() => name.focus()); type(name, ' bALSa ');
  act(() => name.blur());
  expect(patches).toEqual([]);
  expect(host.textContent).toContain('bALSa is in the built-in list — pick it from the list');
  act(() => name.focus()); type(name, '  My foam  ');
  void act(() => name.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  expect(patches).toEqual([{ materialName: 'My foam' }]);
  const node = { ...tube('t', { density: 456 }), ...patches[0] };
  show(node);
  expect(select().selectedOptions[0]!.textContent).toBe("My foam (456 kg/m³) — this part's material");
  expect(node.density).toBe(456);
});
it('save/update states follow the library, survive remount, and never patch the design', () => {
  const node = tube('t', { materialName: 'My foam', density: 456 });
  show(node);
  click(button('Save to My materials: Material'));
  expect(loadUserMaterials()).toEqual([{ kind: 'bulk', name: 'My foam', density: 456 }]);
  expect(button('Saved in My materials').disabled).toBe(true);
  show({ ...node, density: 789 });
  click(button('Update in My materials'));
  expect(loadUserMaterials()[0]?.density).toBe(789);
  expect(patches).toEqual([]);
  show(tube('other'));
  expect(select().querySelector('optgroup[label="My materials"]')?.textContent).toContain('My foam (789 kg/m³)');
});
it('shows quota, cap, and corrupt-store messages; a failed save retains the old library', () => {
  show(tube('t', { materialName: 'My mix', density: 456 }));
  const ownSet = localStorage.setItem;
  storageSpy('setItem').mockImplementation(() => { throw Error('quota'); });
  click(button('Save to My materials: Material'));
  expect(host.textContent).toContain('Storage may be full or blocked');
  expect(host.textContent).toContain('Export CSV to keep a copy before trying again.');
  expect(loadUserMaterials()).toEqual([]);
  vi.restoreAllMocks();
  Object.defineProperty(localStorage, 'setItem', { configurable: true, value: ownSet });
  act(() => { saveUserMaterials(Array.from({ length: 500 }, (_, i) => ({ kind: 'bulk', name: `Mix ${i}`, density: 1 }))); });
  click(button('Save to My materials: Material'));
  expect(host.textContent).toContain('limit of 500');
  act(() => { localStorage.setItem(USER_MATERIALS_KEY, '[null]'); window.dispatchEvent(new Event(USER_MATERIALS_CHANGED)); });
  expect(host.textContent).not.toContain('1 invalid My materials');
  click(button('My materials for Material'));
  expect(host.textContent).toContain('1 invalid My materials');
});
it('keeps the built-in-only options and design byte-for-byte unchanged on render', () => {
  const node = tube('t', { materialName: 'Cardboard' });
  const tree = treeOf(node);
  const before = JSON.stringify(tree);
  show(node, tree);
  expect([...select().options].map(o => [o.value, o.textContent])).toEqual([
    ['', 'Custom'], ...BULK_MATERIALS.map(m => [m.name, `${m.name} (${m.density} kg/m³)`]),
  ]);
  expect(select().value).toBe('Cardboard');
  expect(patches).toEqual([]);
  expect(JSON.stringify(tree)).toBe(before);
});
it('opens My materials from a material selector', () => {
  show(tube('t'));
  click(button('My materials for Material'));
  expect(host.querySelector('[role="dialog"][aria-label="My materials"]')).not.toBeNull();
  click(button('Close My materials'));
});
it('opens My materials from Preferences', () => {
  act(() => root.render(<PrefsProvider><PreferencesDialog onClose={() => {}} /></PrefsProvider>));
  expect([...host.querySelectorAll('h3')].some(h => h.textContent === 'Materials')).toBe(true);
  const heading = [...host.querySelectorAll('h3')].find(h => h.textContent === 'Materials')!;
  expect(heading.className).toBe('prefs-section');
  expect(heading.previousElementSibling?.textContent).toContain('Values are stored in SI internally');
  expect(host.textContent).toContain('Named materials saved in this browser for the material selectors.');
  click(button('My materials…'));
  expect(host.querySelector('[role="dialog"][aria-label="My materials"]')).not.toBeNull();
});
it('refuses an over-limit bulk design material pick with the density limit', () => {
  const node = tube('t');
  show(node, treeOf(node, tube('source', { materialName: 'Too dense', density: 30001 })));
  pick(select(), select().querySelector<HTMLOptionElement>('optgroup[label="In this design"] option')!.value);
  expect(patches).toEqual([]);
  expect(host.textContent).toContain('limit of 30000 kg/m³');
});
it('saves a material without dropping an entry added before the storage event', () => {
  show(tube('t', { materialName: 'My mix', density: 900 }));
  const other = { kind: 'bulk', name: 'Other tab mix', density: 1000 };
  localStorage.setItem(USER_MATERIALS_KEY, JSON.stringify([other]));
  click(button('Save to My materials: Material'));
  expect(loadUserMaterials()).toEqual([other, { kind: 'bulk', name: 'My mix', density: 900 }]);
});

it.each([undefined, 950])('refuses a material save if the same entry changes before the storage event (old density %s)', oldDensity => {
  if (oldDensity !== undefined) saveUserMaterials([{ kind: 'bulk', name: 'My mix', density: oldDensity }]);
  show(tube('t', { materialName: 'My mix', density: 900 }));
  const save = button(oldDensity === undefined ? 'Save to My materials: Material' : 'Update in My materials: Material');
  const newer = { kind: 'bulk', name: 'My mix', density: 1000 };
  localStorage.setItem(USER_MATERIALS_KEY, JSON.stringify([newer]));
  click(save);
  expect(loadUserMaterials()).toEqual([newer]);
  expect(host.textContent).toContain('Try again');
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key: USER_MATERIALS_KEY })); });
  click(button('Update in My materials: Material'));
  expect(loadUserMaterials()).toEqual([{ ...newer, density: 900 }]);
});

it('refreshes other tabs’ library edits and clearing site data', () => {
  show(tube('t'));
  act(() => {
    localStorage.setItem(USER_MATERIALS_KEY, JSON.stringify([{ kind: 'bulk', name: 'Other tab mix', density: 1000 }]));
    window.dispatchEvent(new StorageEvent('storage', { key: USER_MATERIALS_KEY }));
  });
  expect(select().querySelector('optgroup[label="My materials"]')?.textContent).toContain('Other tab mix');
  act(() => { localStorage.clear(); window.dispatchEvent(new StorageEvent('storage', { key: null })); });
  expect(select().querySelector('optgroup[label="My materials"]')).toBeNull();
});
it('a foreign name cannot collide with a design option’s internal value', () => {
  const node = tube('t', { materialName: 'design:0', density: undefined });
  show(node, treeOf(node, tube('source', { materialName: 'Other', density: 900 })));
  expect(select().selectedOptions[0]?.textContent).toContain('design:0');
  pick(select(), select().querySelector<HTMLOptionElement>('optgroup[label="In this design"] option')!.value);
  expect(patches).toEqual([{ materialName: 'Other', density: 900 }]);
});
it.each([
  ['ork', 'bodytube', 'materialName', 'density', 456.789],
  ['rkt', 'bodytube', 'materialName', 'density', 456.789],
  ['ork', 'streamer', 'surfaceMaterialName', 'surfaceDensity', 0.034567],
  ['rkt', 'streamer', 'surfaceMaterialName', 'surfaceDensity', 0.034567],
  ['ork', 'shockcord', 'lineMaterialName', 'lineDensity', 0.012345],
  ['rkt', 'shockcord', 'lineMaterialName', 'lineDensity', 0.012345],
] as const)('a material named through the panel survives .%s on a %s', (format, partType, nameKey, densityKey, density) => {
  const node: ComponentNode = { ...tube('custom'), name: 'Custom part', type: partType,
    stripLength: 0.5, stripWidth: 0.05, cordLength: 1, [densityKey]: density };
  show(node);
  const name = input(`${densityKey === 'surfaceDensity' ? 'Canopy material' : densityKey === 'lineDensity' ? 'Cord material' : 'Material'} name`);
  act(() => name.focus()); type(name, 'My "foam", =strong'); act(() => name.blur());
  expect(patches).toHaveLength(1);
  const named = { ...node, ...patches[0] };
  const tree = treeOf(tube('outer', { children: [named] }));
  const result = format === 'ork'
    ? importOrk(exportOrk({ name: 'Custom', tree }))
    : importRkt(exportRkt({ name: 'Custom', tree }));
  const all = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap(n => [n, ...all(n.children ?? [])]);
  const restored = all(result.tree.components).find(n => n.name === 'Custom part')!;
  expect(restored[nameKey]).toBe('My "foam", =strong');
  expect(restored[densityKey]).toBeCloseTo(density, 9);
});

// happy-dom binds Storage methods; restore the instance through its proxy.
it('shows the Quest 10100 case-variant material at its actual density, without offering an invalid library save', async () => {
  const quest = (await loadBundledPresets()).find(p => p.manufacturer === 'Quest' && p.partNo === '10100')!;
  expect(quest).toBeDefined();
  const node = { ...makeNode('tubecoupler'), ...presetPatch('tubecoupler', quest) };
  await act(async () => { show(node); });
  expect(select().value).toBe('Kraft Phenolic');
  // The density comes from the shipped catalogue row, never a literal: a regeneration can change it (v0.221: Quest's own
  // "Kraft phenolic" 943.48749426 replaced another file's 958.70503449).
  expect(select().selectedOptions[0]!.textContent).toBe(`Kraft Phenolic (${quest.material!.density} kg/m³) — from the parts database`);
  expect(button('Save to My materials: Material')).toBeUndefined();
  expect(patches).toEqual([]);
});
it('keeps own options separate even when their names equal internal design or library values', () => {
  saveUserMaterials([{ kind: 'bulk', name: 'Saved', density: 123 }]);
  const source = tube('source', { materialName: 'Other', density: 900 });
  for (const group of ['In this design', 'My materials']) {
    show(tube('t'), treeOf(source));
    const internal = select().querySelector<HTMLOptionElement>(`optgroup[label="${group}"] option`)!.value;
    const own = tube('t', { materialName: internal, density: 456 });
    show(own, treeOf(own, source));
    expect(select().value).toBe(internal);
    expect(select().selectedOptions[0]!.parentElement).toBe(select());
    expect([...select().options].filter(o => o.value === internal)).toHaveLength(1);
    const option = select().querySelector<HTMLOptionElement>(`optgroup[label="${group}"] option`)!;
    expect(option.value).not.toBe(internal);
    pick(select(), option.value);
    expect(patches.at(-1)).toEqual(group === 'My materials'
      ? { materialName: 'Saved', density: 123 } : { materialName: 'Other', density: 900 });
  }
});
it.each([
  ['nosecone', 'Material', 'materialName', 'density', 'bulk'],
  ['parachute', 'Canopy material', 'surfaceMaterialName', 'surfaceDensity', 'surface'],
  ['shockcord', 'Cord material', 'lineMaterialName', 'lineDensity', 'line'],
] as const)('naming a default %s keeps its effective density, focus, reuse and .ork name', (partType, label, nameKey, densityKey, kind) => {
  const node: ComponentNode = { ...makeNode(partType), name: 'Named default' };
  expect(node[densityKey]).toBeUndefined();
  show(node);
  const field = input(`${label} name`);
  act(() => field.focus()); type(field, 'My default');
  void act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  const density = KERNEL_DEFAULT_MATERIALS[kind].density;
  expect(patches).toEqual([{ [nameKey]: 'My default', [densityKey]: density }]);
  const named = { ...node, ...patches[0] };
  show(named);
  expect(document.activeElement).toBe(select(label));
  expect(select(label).selectedOptions[0]!.textContent).not.toContain('parts database');
  click(button(`Save to My materials: ${label}`));
  expect(loadUserMaterials()).toEqual([{ kind, name: 'My default', density }]);
  const target = { ...makeNode(partType), id: 'other' };
  show(target, treeOf(named, target));
  expect(select(label).querySelector('optgroup[label="In this design"]')?.textContent).toContain('My default');
  const tree = treeOf(tube('outer', { children: [named] }));
  const restored = importOrk(exportOrk({ name: 'Default density', tree })).tree;
  const flatten = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap(n => [n, ...flatten(n.children ?? [])]);
  const back = flatten(restored.components).find(n => n.name === 'Named default')!;
  expect(back[nameKey]).toBe('My default');
  expect(back[densityKey]).toBeCloseTo(density, 10);
});
it('labels a zero-density user material neutrally and explains density editing before naming', () => {
  show(tube('t', { density: 0 }));
  const field = input('Material name');
  expect(host.querySelector(`[id="${field.getAttribute('aria-describedby')}"]`)?.textContent)
    .toBe('Typing a density afterwards removes the name; set the density first.');
  act(() => field.focus()); type(field, 'My foam'); act(() => field.blur());
  show({ ...tube('t', { density: 0 }), ...patches[0] });
  expect(select().selectedOptions[0]!.textContent).toBe("My foam (680 kg/m³) — this part's material");
  // A blur leaves focus where the user sent it; only Enter returns it to the select.
  expect(document.activeElement).not.toBe(select());
  show(makeNode('parachute'));
  expect(host.textContent).toContain(`The name applies to this part's current density, ${noticeQuantity('surfaceDensity', KERNEL_DEFAULT_MATERIALS.surface.density, INITIAL_UNITS)}; to change a canopy or line density, edit a saved entry in My materials, then pick it again from this list.`);
});
it('shows a blocked-storage note only in My materials, once for a part with two material selectors', () => {
  storageSpy('getItem').mockImplementation(() => { throw Error('blocked'); });
  show(makeNode('parachute'));
  expect(host.textContent).not.toContain('Browser storage is blocked');
  click(button('My materials for Canopy material'));
  expect(host.textContent?.match(/Browser storage is blocked here, so My materials is unavailable\./g)).toHaveLength(1);
  expect(host.textContent).not.toContain('Import a saved CSV to restore it');
});

it('commits on blur to another input without stealing focus or patching a second material', () => {
  const node = tube('t'); show(node);
  const field = input('Material name');
  const next = document.createElement('input'); host.append(next);
  act(() => field.focus()); type(field, 'My foam');
  // Explicit relatedTarget also detects the bug in DOM emulators that finish
  // the pending focus move even when a blur handler focuses another control.
  const focus = vi.spyOn(select(), 'focus');
  act(() => { field.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: next })); });
  expect(focus).not.toHaveBeenCalled();
  expect(patches).toEqual([{ materialName: 'My foam' }]);
  show({ ...node, ...patches[0] });
  act(() => next.focus()); type(next, 'Nose');
  expect(document.activeElement).toBe(next);
  expect(patches).toHaveLength(1);
});
// Review 2026-10-18: a blur with no new focus target (blank panel space; any button in Safari) used to move focus
// into the material select, where a stray arrow key would change the part's material.
it('commits on a blur to nowhere without moving focus into the material select', () => {
  const node = tube('t'); show(node);
  const field = input('Material name');
  act(() => field.focus()); type(field, 'My foam');
  const focus = vi.spyOn(select(), 'focus');
  act(() => { field.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null })); });
  expect(focus).not.toHaveBeenCalled();
  expect(patches).toEqual([{ materialName: 'My foam' }]);
});
it.each([{ isComposing: true }, { keyCode: 229 }])('Dec21:S3d-b9 keeps composing Enter in the custom material name field (%o)', (signal) => {
  show(tube('t'));
  const field = input('Material name');
  act(() => field.focus());
  type(field, 'My foam');
  const event = new KeyboardEvent('keydown', { key: 'Enter', ...signal, bubbles: true, cancelable: true });
  act(() => { field.dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(false);
  expect(patches).toEqual([]);
  expect(document.activeElement).toBe(field);
  act(() => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  expect(patches).toEqual([{ materialName: 'My foam' }]);
  expect(document.activeElement).toBe(select());
});

it.each(['Balsa', 'Custom', 'x'.repeat(81)])('keeps keyboard focus in a refused name on Enter (%s)', value => {
  show(tube('t')); const field = input('Material name');
  act(() => field.focus()); type(field, value);
  void act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  expect(document.activeElement).toBe(field);
  expect(field.getAttribute('aria-invalid')).toBe('true');
  expect(patches).toEqual([]);
});
it('uses neutral provenance after a library pick on a catalogue-linked tube, including name-only or density-only edits', async () => {
  const row = (await loadBundledPresets()).find(p => p.kind === 'BodyTube' && p.material?.type === 'BULK'
    && !BULK_MATERIALS.some(m => m.name === p.material?.name))!;
  expect(row).toBeDefined();
  const node = { ...tube('linked'), ...presetPatch('bodytube', row) };
  saveUserMaterials([{ kind: 'bulk', name: 'Saved mix', density: 1234 }]);
  await act(async () => { show(node); });
  expect(select().selectedOptions[0]!.textContent).toContain('from the parts database');
  pick(select(), select().querySelector<HTMLOptionElement>('optgroup[label="My materials"] option')!.value);
  show({ ...node, ...patches[0] });
  expect(select().selectedOptions[0]!.textContent).toBe('Saved mix (1234 kg/m³)');
  expect(select().selectedOptions[0]!.parentElement?.getAttribute('label')).toBe('My materials');
  for (const patch of [{ materialName: 'Renamed stock' }, { density: 1234 }]) {
    show({ ...node, ...patch });
    expect(select().selectedOptions[0]!.textContent).toContain("this part's material");
  }
});
it.each([
  { materialName: 'Missing density', density: undefined },
  { materialName: 'Zero density', density: 0 },
  { materialName: 'custom', density: 1200 },
])('offers no impossible library save for %j', patch => {
  show(tube('t', patch));
  expect([...host.querySelectorAll('button')].some(b => /^(Save to |Update in |Saved in)/.test(b.getAttribute('aria-label') ?? ''))).toBe(false);
});
it('a density-only .rkt round trip adds no reserved placeholders to In this design', () => {
  const result = importRkt(exportRkt({ name: 'Unnamed', tree: treeOf(tube('a', { density: 1200 }), tube('b', { density: 650 })) }));
  expect(designMaterials(result.tree, 'bulk')).toEqual([]);
  show(tube('target'), result.tree);
  expect(select().querySelector('optgroup[label="In this design"]')).toBeNull();
});
it.each(['density', 'filletDensity'] as const)('naming zero %s stores the effective bulk default and keeps the .ork name', densityKey => {
  const fillet = densityKey === 'filletDensity';
  const node = { ...makeNode(fillet ? 'freeformfinset' : 'nosecone'), name: 'Zero bulk', [densityKey]: 0 };
  show(node);
  const field = input(fillet ? 'Fillet material name' : 'Material name');
  act(() => field.focus()); type(field, 'My foam'); act(() => field.blur());
  const nameKey = fillet ? 'filletMaterialName' : 'materialName';
  expect(patches[0]).toMatchObject({ [nameKey]: 'My foam', [densityKey]: KERNEL_DEFAULT_MATERIALS.bulk.density });
  const back = importOrk(exportOrk({ name: 'Zero', tree: treeOf(tube('outer', { children: [{ ...node, ...patches[0] }] })) }));
  const flatten = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap(n => [n, ...flatten(n.children ?? [])]);
  const restored = flatten(back.tree.components).find(n => n.name === 'Zero bulk')!;
  expect(restored[nameKey]).toBe('My foam');
  expect(restored[densityKey]).toBeCloseTo(680, 10);
});
it.each(['parachute', 'freeformfinset'] as const)('distinguishes new material controls on a %s', partType => {
  const labels = partType === 'parachute' ? ['Canopy material', 'Line material'] : ['Material', 'Fillet material'];
  const node = { ...makeNode(partType), filletDensity: 900 };
  show(node);
  for (const label of labels) expect(input(`${label} name`)).toBeDefined();
  if (partType === 'freeformfinset') {
    const field = input('Fillet material name');
    expect(host.querySelector(`[id="${field.getAttribute('aria-describedby')}"]`)?.textContent)
      .toBe('Typing a fillet density afterwards removes the name; set the density first.');
  }
  const named = partType === 'parachute'
    ? { surfaceMaterialName: 'Mix', surfaceDensity: 0.1, lineMaterialName: 'Mix', lineDensity: 0.01 }
    : { materialName: 'Mix', density: 1000, filletMaterialName: 'Mix', filletDensity: 900 };
  show({ ...node, ...named });
  for (const label of labels) expect(button(`Save to My materials: ${label}`)).toBeDefined();
  act(() => { saveUserMaterials(partType === 'parachute'
    ? [{ kind: 'surface', name: 'Mix', density: 0.2 }, { kind: 'line', name: 'Mix', density: 0.02 }]
    : [{ kind: 'bulk', name: 'Mix', density: 1100 }]); });
  for (const label of labels) expect(button(`Update in My materials: ${label}`)).toBeDefined();
});

function storageSpy(key: 'getItem' | 'setItem') {
  const own = localStorage[key];
  onTestFinished(() => { Object.defineProperty(localStorage, key, { configurable: true, value: own }); });
  return vi.spyOn(localStorage, key);
}

it.each([
  ['parachute', 'Canopy material', 'surfaceDensity', 'surfaceMaterialName', 'surface', 'kg/m²'],
  ['streamer', 'Canopy material', 'surfaceDensity', 'surfaceMaterialName', 'surface', 'kg/m²'],
  ['parachute', 'Line material', 'lineDensity', 'lineMaterialName', 'line', 'kg/m'],
  ['shockcord', 'Cord material', 'lineDensity', 'lineMaterialName', 'line', 'kg/m'],
] as const)('states the actual density before naming a %s %s', (partType, label, densityKey, nameKey, kind, unit) => {
  for (const density of [undefined, 0, 0.123]) {
    patches = [];
    show({ ...makeNode(partType), [densityKey]: density });
    const field = input(`${label} name`);
    const effective = density ?? KERNEL_DEFAULT_MATERIALS[kind].density;
    expect(host.querySelector(`[id="${field.getAttribute('aria-describedby')}"]`)?.textContent)
      .toBe(`The name applies to this part's current density, ${noticeQuantity(unit === 'kg/m²' ? 'surfaceDensity' : 'lineDensity', effective, INITIAL_UNITS)}; to change a canopy or line density, edit a saved entry in My materials, then pick it again from this list.`);
    type(field, 'Named cloth or cord');
    void act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(patches).toEqual([{ [nameKey]: 'Named cloth or cord', ...(density === undefined ? { [densityKey]: effective } : {}) }]);
  }
});
it('keeps the material status region mounted through refusals, clearing and saving', () => {
  const node = tube('t'); show(node);
  const region = select().parentElement!.querySelector('[role="status"]');
  expect(region).not.toBeNull();
  expect(region!.textContent).toBe('');
  const field = input('Material name'); type(field, 'Balsa');
  void act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  expect(region!.textContent).toContain('Balsa is in the built-in list');
  expect(region!.querySelector('p')?.id).toBe(field.getAttribute('aria-describedby')!.split(' ').at(-1));
  type(field, 'My mix');
  expect(region!.textContent).toBe('');
  void act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  show({ ...node, ...patches[0] }); click(button('Save to My materials: Material'));
  expect(select().parentElement!.querySelector('[role="status"]')).toBe(region);
  expect(region!.textContent).toBe('Saved in My materials.');
});
