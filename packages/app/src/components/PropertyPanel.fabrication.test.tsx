// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ComponentInfo, ComponentNode, RocketTree, StaticInfo } from '@online-openrocket/engine';
import { PropertyPanel } from './PropertyPanel.js';
import { TreeSchematic } from './TreeSchematic.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { makeNode } from '../tree/treeModel.js';
import { downloadBlob, downloadBlobWithOutcome, onExportDownloadFallback } from '../services/saveFile.js';
import { svgToImage } from '../services/schematicExport.js';
import { IMPERIAL_UNITS } from '../prefs/units.js';

vi.mock('../services/saveFile.js', async original => ({
  ...(await original<typeof import('../services/saveFile.js')>()), downloadBlob: vi.fn(), downloadBlobWithOutcome: vi.fn(),
}));
vi.mock('../services/schematicExport.js', async original => ({
  ...(await original<typeof import('../services/schematicExport.js')>()), svgToImage: vi.fn(),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const fins = { ...makeNode('freeformfinset'), id: 'fins', name: 'Fins', crossSection: 'airfoil' } as ComponentNode;
const holes = { ...makeNode('tubehole'), id: 'holes' };
const tube = { ...makeNode('bodytube'), id: 'tube', children: [fins, holes] };
const tree = { name: 'Rocket', components: [{ type: 'stage', id: 'stage', children: [tube] }] } as RocketTree;
let root: Root, host: HTMLDivElement;
/** Text in any alert region: the regions stay mounted, empty, between messages. */
const alertTexts = () => [...host.querySelectorAll('[role="alert"]')].map((a) => a.textContent ?? '').filter(Boolean);
const mount = (node = fins, design = tree, info?: ComponentInfo) => act(() => root.render(
  <PrefsProvider><PropertyPanel tree={design} node={node} info={info} onPatch={() => {}} /></PrefsProvider>,
));
const trigger = () => [...host.querySelectorAll('button')].find(b => b.textContent!.includes('Fin alignment jig'))!;
const popup = () => host.querySelector('[role="group"][aria-label="Fin alignment jig — file format"]');
const pick = async (label: string) => {
  act(() => trigger().click());
  const button = [...popup()!.querySelectorAll('button')].find(b => b.textContent!.startsWith(label))!;
  await act(async () => { button.click(); await new Promise(r => setTimeout(r, 0)); });
};
beforeEach(() => { localStorage.clear(); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); localStorage.clear(); vi.clearAllMocks(); });

it('Dec21:S4b-b1 identifies zero fin thickness in the STL hint and export refusal', async () => {
  const fin = { ...fins, thickness: 0 };
  const design = { ...tree, components: [{ ...tree.components[0]!, children: [{ ...tube, children: [fin] }] }] };
  mount(fin, design);
  expect.soft(host.querySelector('.fin-print-scope')?.textContent).toContain('Set Thickness above zero');
  const stl = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('STL for printing'))!;
  await act(async () => { stl.click(); });
  expect(alertTexts().join(' ')).toContain('Set Thickness above zero');
  expect(downloadBlobWithOutcome).not.toHaveBeenCalled();
});

it.each(['saved', 'downloaded', 'cancelled'] as const)('Dec21:S4b-9 reports the clipped tab after an STL save outcome of %s', async kind => {
  vi.mocked(downloadBlobWithOutcome).mockResolvedValueOnce(kind === 'cancelled' ? { kind } : { kind, name: 'fin.stl' });
  const fin = { ...makeNode('trapezoidfinset'), id: 'cut', rootChord: 0.1, tabLength: 0.12, tabHeight: 0.01 };
  const design = { ...tree, components: [{ ...tree.components[0]!, children: [{ ...tube, children: [fin] }] }] };
  mount(fin, design);
  const stl = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('STL for printing'))!;
  await act(async () => {
    stl.click();
    await vi.dynamicImportSettled();
  });
  expect(downloadBlobWithOutcome).toHaveBeenCalledOnce();
  const note = 'Fin tab: 100 mm long as drawn, 120 mm entered. It stops at the ends of the root.';
  if (kind === 'cancelled') expect(alertTexts()).toEqual([]);
  else expect(alertTexts().join(' ')).toContain(note);
});

it('Dec21:S4b-9 reports an omitted STL tab in the chosen length unit', async () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: IMPERIAL_UNITS }));
  vi.mocked(downloadBlobWithOutcome).mockResolvedValueOnce({ kind: 'downloaded', name: 'fin.stl' });
  const fin: ComponentNode = { ...fins, points: [[0, 0], [0.05, 0.06], [0.1, 0]],
    position: { method: 'top', offset: 0 }, tabLength: 0.127, tabHeight: 0.01 };
  const design: RocketTree = { components: [{ ...tree.components[0]!, children: [{ type: 'transition',
    id: 'transition', shape: 'conical', length: 0.1, foreRadius: 0, aftRadius: 0.025, children: [fin] }] }] };
  mount(fin, design);
  const stl = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('STL for printing'))!;
  await act(async () => {
    stl.click();
    await vi.dynamicImportSettled();
  });
  expect(downloadBlobWithOutcome).toHaveBeenCalledOnce();
  expect(alertTexts().join(' ')).toContain('No fin tab is drawn: the 5 in entered has no usable depth at the root.');
});

it('S7c-b9 reports a tab that fits in length but is cut shallower in STL', async () => {
  vi.mocked(downloadBlobWithOutcome).mockResolvedValueOnce({ kind: 'downloaded', name: 'fin.stl' });
  const fin = { ...makeNode('trapezoidfinset'), id: 'cut', rootChord: 0.1, tabLength: 0.06, tabHeight: 0.02 };
  const body = { ...tube, outerRadius: 0.012, children: [fin] };
  const design = { ...tree, components: [{ ...tree.components[0]!, children: [body] }] };
  mount(fin, design);
  const stl = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('STL for printing'))!;
  await act(async () => { stl.click(); await vi.dynamicImportSettled(); });
  expect(downloadBlobWithOutcome).toHaveBeenCalledOnce();
  expect(alertTexts().join(' ')).toContain('Fin tab: 12 mm deep as drawn, 20 mm entered.');
});

it.each(['preview', 'export'])('Dec21:S4a-b6 uses the chosen unit in the wrap %s', async surface => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: IMPERIAL_UNITS }));
  const fin = { ...makeNode('trapezoidfinset'), id: 'clip', name: 'Test fins',
    rootChord: 0.0508, tabLength: 0.0762, tabHeight: 0.01 };
  const body = { ...tube, length: 0.15, outerRadius: 0.025, children: [fin] };
  mount(body, { ...tree, components: [{ ...tree.components[0]!, children: [body] }] });
  const note = 'Fin tab: 2 in long as drawn, 3 in entered.';
  if (surface === 'preview') {
    expect(host.textContent).toContain(note);
  } else {
    act(() => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Tube wrap'))!.click());
    const menu = host.querySelector('[role="group"][aria-label="Tube wrap — file format"]')!;
    const svg = [...menu.querySelectorAll('button')].find(b => b.textContent?.startsWith('SVG, white'))!;
    await act(async () => { svg.click(); });
    const [blob, filename] = vi.mocked(downloadBlob).mock.calls[0]!;
    expect(filename).toMatch(/-wrap\.svg$/);
    expect(await blob.text()).toContain(note);
  }
});

it('Dec21:S7d-b2 clears a refused paper wrap after editing the part', () => {
  const part: ComponentNode = { type: 'transition', id: 'cone', shape: 'conical',
    length: 0.00001, foreRadius: 0, aftRadius: 0.03 };
  const show = (selected: ComponentNode) => mount(selected, { ...tree,
    components: [{ ...tree.components[0]!, children: [selected] }] });
  show(part);
  const paper = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Paper template'))!;
  act(() => paper.click());
  expect(alertTexts().join(' ')).toContain('too short to draw');
  show({ ...part, length: 0.01 });
  expect(alertTexts().join(' ')).not.toContain('too short to draw');
});

it.each(['centeringring', 'bulkhead'] as const)('S13b-2 labels the aggregate %s mass', type => {
  const part = { ...makeNode(type), instanceCount: 3 };
  const info = { length: 0.005, mass: 0.03, sectionMass: 0.03, cgX: 0.0025, positionX: 0.1 } as ComponentInfo;
  mount(part, tree, info);
  expect(host.querySelector('.comp-stats')?.textContent).toContain('(all 3 copies)');
});

it('S13a-11-1 explains retained drag only for a zero-radius tube-fin set with a Cd override', () => {
  const tubeFin = { ...makeNode('tubefinset'), outerRadius: 0, overrideCD: 0.2 };
  const hint = 'The Cd override still applies once per tube at zero diameter.';
  const mountOnBody = (node: ComponentNode) => mount(node, {
    ...tree, components: [{ ...tree.components[0]!, children: [{ ...tube, children: [node] }] }],
  });
  mountOnBody(tubeFin);
  expect(host.textContent).toContain(hint);
  mountOnBody({ ...tubeFin, overrideCD: undefined });
  expect(host.textContent).not.toContain(hint);
  mountOnBody({ ...tubeFin, outerRadius: 0.02 });
  expect(host.textContent).not.toContain(hint);
});

it('S8-b1 and S3a-b5 disable rail-button auto-placement when loaded CG is unavailable', () => {
  const button = { ...makeNode('railbutton'), position: { method: 'top', offset: 0 } } as ComponentNode;
  const design = { ...tree, components: [{ ...tree.components[0]!, children: [
    { ...tube, length: 0.6, children: [button] },
  ] }] };
  const info = { length: 0.01, positionX: 0 } as ComponentInfo;
  const rocketInfo = { length: 0.6, cg: 0.2 } as StaticInfo;
  const onPatch = vi.fn();
  const render = (mass: number, unresolvedLoadout?: string) => act(() => root.render(
    <PrefsProvider><PropertyPanel tree={design} node={button} info={info}
      rocketInfo={{ ...rocketInfo, mass }} unresolvedLoadout={unresolvedLoadout} onPatch={onPatch} /></PrefsProvider>,
  ));
  const autoPlace = () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Auto-place rail buttons'))!;
  render(0);
  expect(autoPlace().disabled).toBe(true);
  expect(autoPlace().title).toContain('zero loaded mass');
  act(() => autoPlace().click());
  expect(onPatch).not.toHaveBeenCalled();
  render(0.1);
  expect(autoPlace().disabled).toBe(false);
  act(() => autoPlace().click());
  expect(onPatch).toHaveBeenCalledWith(expect.objectContaining({ instanceCount: 2 }));
  onPatch.mockClear();
  render(0.1, 'motor not loaded at Aft mount');
  expect(autoPlace().disabled).toBe(true);
  expect(autoPlace().title).toContain('motor not loaded at Aft mount');
  act(() => autoPlace().click());
  expect(onPatch).not.toHaveBeenCalled();
});

it('J10 describes each disconnected fin region as its own DXF contour', () => {
  mount();
  const button = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('DXF'))!;
  expect(button.title).toContain('one closed contour per disconnected region');
  expect(button.title).toContain('tab joins regions only where it touches them');
  expect(button.title).not.toContain('a single closed contour');
});

it('explains fabrication scope beside the hole fields and offers no physical overrides', () => {
  mount(holes);
  expect(host.textContent).toMatch(/Fabrication only.*mass, CG, drag or any flight number/);
  expect(host.textContent).toMatch(/does not calculate vent pressure/);
  expect(host.querySelector('[aria-label="Hole diameter (mm)"]')).not.toBeNull();
  expect(host.textContent).not.toContain('Overrides (blank');
  expect(host.querySelector('[aria-label="Component color"]')).toBeNull();
});

it('renders selectable hole marks in the 2D component with a keyboard target and a non-colour cue', () => {
  const onSelect = vi.fn();
  const body = { ...tube, children: [{ ...holes, holeCount: 4 }] };
  const design = { ...tree, components: [{ ...tree.components[0]!, children: [body] }] };
  act(() => root.render(<PrefsProvider><div className="viz-root" data-contrast="high" style={{ width: 360 }}>
    <TreeSchematic tree={design} info={null} onSelect={onSelect} />
  </div></PrefsProvider>));
  const marks = host.querySelectorAll('[data-part="tube-hole"]');
  expect(marks).toHaveLength(4);
  const target = host.querySelector('[aria-label="Select Vent / marking hole"]')!;
  expect(target.getAttribute('tabindex')).toBe('0');
  expect(target.querySelector('title')!.textContent).toContain('fabrication only');
  expect(target.querySelectorAll('path')).toHaveLength(2);
  expect(target.getAttribute('stroke')).toBe('#000');
  expect(target.querySelector('path')!.getAttribute('fill')).toBe('#fff');
  act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  expect(onSelect).toHaveBeenCalledWith('holes');
  expect([...marks].some(mark => mark.hasAttribute('stroke-dasharray'))).toBe(true);
});

it('offers four jig formats, keyboard Escape, explicit total clearance and scale advice', () => {
  mount();
  const button = trigger();
  button.focus(); act(() => button.click());
  expect(popup()!.querySelectorAll('button')).toHaveLength(4);
  act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect(popup()).toBeNull(); expect(document.activeElement).toBe(button);
  expect(host.textContent).toMatch(/total clearance.*both sides/);
  expect(host.textContent).toMatch(/100%.*ruler/);
  expect(host.querySelector('label[for]')?.getAttribute('for')).toBeTruthy();
});

it('exports white and transparent SVG with the selected clearance and preferred units', async () => {
  mount();
  const input = host.querySelector('[aria-label="Slot clearance (mm)"]') as HTMLInputElement;
  act(() => input.focus());
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '0.5');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await pick('SVG, white');
  const [blob, name] = vi.mocked(downloadBlob).mock.calls[0]!;
  expect(name).toBe('Fins-alignment-jig.svg');
  expect(await blob.text()).toContain('slot width 3.5 mm');
  expect(await blob.text()).toContain('background:#fff');
  await pick('SVG, transparent');
  expect(await vi.mocked(downloadBlob).mock.calls[1]![0].text()).not.toContain('background:#fff');
});

it.each([['PNG', 'png'], ['JPG', 'jpeg']] as const)('exports %s at physical 300 dpi', async (label, format) => {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 0x90, 0x77, 0x53, 0xde,
    0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  vi.mocked(svgToImage).mockResolvedValue(new Blob([format === 'png' ? png : new Uint8Array([0xff, 0xd8, 0xff, 0xd9])]));
  mount(); await pick(label);
  const [blob, name] = vi.mocked(downloadBlob).mock.calls[0]!;
  expect(name).toBe(`Fins-alignment-jig-300dpi.${format === 'png' ? 'png' : 'jpg'}`);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (format === 'png') expect(new TextDecoder().decode(bytes.subarray(37, 41))).toBe('pHYs');
  else expect((bytes[14]! << 8) | bytes[15]!).toBe(300);
  expect(vi.mocked(svgToImage).mock.calls[0]![2]).toBe(format);
});

it.each([
  { menu: 'Fin template', length: 0.15, extension: '.jpg' },
  { menu: 'Fin alignment jig', length: 0.15, extension: '.jpg' },
  { menu: 'Tube wrap', length: 0.15, extension: '.jpg' },
  { menu: 'Tube wrap', length: 0.5, extension: '.zip' },
])('S1d-b8 r3 captures the origin of $menu before encoding $extension', async ({ menu, length, extension }) => {
  const body = { ...tube, length, outerRadius: 0.025 };
  const design = { ...tree, components: [{ ...tree.components[0]!, children: [body] }] };
  const oldReceipt = vi.fn();
  const newReceipt = vi.fn();
  let receipt = oldReceipt;
  const unsubscribe = onExportDownloadFallback(() => receipt);
  const jpg = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' });
  let finish!: (blob: Blob) => void;
  vi.mocked(svgToImage).mockResolvedValue(jpg).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  try {
    mount(menu === 'Tube wrap' ? body : fins, design);
    act(() => [...host.querySelectorAll('button')].find(b => b.textContent?.includes(menu))!.click());
    act(() => [...host.querySelectorAll('button')].find(b => b.textContent?.startsWith('JPG image'))!.click());
    expect(svgToImage).toHaveBeenCalledOnce();
    expect(downloadBlob).not.toHaveBeenCalled();
    receipt = newReceipt;
    await act(async () => { finish(jpg); });
    expect(downloadBlob).toHaveBeenCalledOnce();
    const [, filename, , receiveFallback] = vi.mocked(downloadBlob).mock.calls[0]!;
    expect(filename.endsWith(extension)).toBe(true);
    receiveFallback?.('Folder write failed');
    expect(oldReceipt).toHaveBeenCalledWith('Folder write failed');
    expect(newReceipt).not.toHaveBeenCalled();
  } finally {
    unsubscribe();
  }
});

it('reports raster failure with an SVG retry and invalid cant beside the control', async () => {
  mount(); vi.mocked(svgToImage).mockRejectedValue(new Error('Canvas unavailable'));
  await pick('PNG');
  expect(host.querySelector('.fin-jig-alert[role="alert"]')!.textContent).toMatch(/Caution:.*Canvas unavailable.*SVG/);
  await pick('SVG, white'); expect(alertTexts()).toEqual([]);
  const canted = { ...fins, cant: 0.01 };
  const body = { ...tube, children: [canted] };
  mount(canted, { ...tree, components: [{ ...tree.components[0]!, children: [body] }] });
  expect(host.textContent).toMatch(/Caution:.*cant/);
});

it('keeps oversized jigs at 1:1 in SVG and refuses a raster before allocating a large canvas', async () => {
  const body = { ...tube, outerRadius: 0.5 };
  mount(fins, { ...tree, components: [{ ...tree.components[0]!, children: [body] }] });
  await pick('PNG');
  expect(svgToImage).not.toHaveBeenCalled();
  expect(downloadBlob).not.toHaveBeenCalled();
  expect(host.querySelector('.fin-jig-alert[role="alert"]')!.textContent).toBe('⚠ Caution: Could not export the fin alignment jig: too large for a 300 dpi image (limits: 16 million pixels in total, 8192 pixels on either side) — try an SVG option.');
  await pick('SVG, white');
  expect(downloadBlob).toHaveBeenCalledTimes(1);
});
