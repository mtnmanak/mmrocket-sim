// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { PropertyPanel } from './PropertyPanel.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { applyPresetLinks, detachPatch, loadCustomPresets, presetPatch, saveCustomPresets, type Preset } from '../services/presets.js';
import presetsJson from '../data/presets.json';
import { INITIAL_UNITS, IMPERIAL_UNITS, noticeQuantity } from '../prefs/units.js';
import { MAX_STATED_MASS_KG } from '../tree/schema.js';
import { OVERRIDE_INCLUDES_MOTOR, STATED_STAGE_FIGURES } from '../services/statedLaunchWeight.js';

/**
 * THE CONFLICT MARKER, tiers (b) and (c) — the property-panel half of the
 * design Eric approved on 2026-09-07 (docs/testing/response-2026-09-03b.md §3):
 * a quiet ≠ chip on a field whose value differs from the part's catalogue row,
 * with a one-click "use", and a Catalogue line naming the row with Detach. No
 * modal and no stored "dismissed" state: the only ways to clear a marker are
 * real edits that already persist — take the catalogue's value, or detach.
 *
 * The catalogue is stood in for by a small fixture, so every figure below is
 * known; services/presets.test.ts pins the table against the shipped rows.
 */
const { loadPresets, loadBundledPresets } = vi.hoisted(() => ({ loadPresets: vi.fn(), loadBundledPresets: vi.fn() }));
vi.mock('../services/presets.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/presets.js')>()),
  loadPresets,
  loadBundledPresets,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CHUTE: Preset = {
  kind: 'Parachute', manufacturer: 'Test Chutes', partNo: 'TC-36', description: '36 in',
  diameter: 0.9144, dragCoefficient: 1.5, spillHoleDiameter: 0.0762, lineCount: 12, lineLength: 0.9144,
  material: { name: 'Ripstop nylon', type: 'SURFACE', density: 0.067 },
};
/** A shroud-line count over the app's own ceiling (schema.ts MAX_SHROUD_LINES, 256). */
const OVERLINED: Preset = { ...CHUTE, partNo: 'TC-OVER', lineCount: 300 };
/**
 * The same canopy rated with NO vent — the shape of 188 of the 473 shipped
 * canopy rows (a rated Cd, no spill hole), whose pick leaves the vent blank.
 */
const UNVENTED: Preset = {
  kind: 'Parachute', manufacturer: 'Test Chutes', partNo: 'TC-36U', description: '36 in, no vent',
  diameter: 0.9144, dragCoefficient: 1.5, lineCount: 12, lineLength: 0.9144,
  material: { name: 'Ripstop nylon', type: 'SURFACE', density: 0.067 },
};
const COUPLER: Preset = {
  kind: 'TubeCoupler', manufacturer: 'Test Tubes', partNo: 'TC-98', description: '',
  length: 0.2, outsideDiameter: 0.0985, insideDiameter: 0.0955,
};
const TUBE: Preset = { kind: 'BodyTube', manufacturer: 'Test', partNo: 'Tube', description: '', mass: 0.01 };
const CATALOGUE = [CHUTE, OVERLINED, UNVENTED, COUPLER, TUBE];

/** A canopy picked from `row` — the link and every catalogue value — then edited. */
const linkedChute = (over: Record<string, unknown> = {}, row: Preset = CHUTE): ComponentNode => ({
  type: 'parachute', id: 'p1', ...(presetPatch('parachute', row) as Record<string, unknown>), name: 'Main', ...over,
}) as ComponentNode;

let host: HTMLDivElement;
let root: Root;
let patches: Record<string, unknown>[];
let standalonePatches: Partial<ComponentNode>[];
/** The node as the harness last rendered it — what a reload would read back. */
let current: ComponentNode;

/**
 * The app's own edit path in miniature: every patch is spread over the node,
 * as `updateNode` does, and the panel re-renders with the result — so a
 * marker that clears here clears because the DESIGN changed, not the view.
 */
function Harness({ initial, beforePick }: { initial: ComponentNode; beforePick?: ComponentNode }) {
  const [history, setHistory] = useState(beforePick ? [beforePick, initial] : [initial]);
  const node = history.at(-1)!;
  current = node;
  const tree = {
    name: 'R',
    components: [{
      id: 's1', type: 'stage',
      children: [{ id: 'b1', type: 'bodytube', length: 0.6, outerRadius: 0.05, thickness: 0.001, children: [node] }],
    }],
  } as unknown as RocketTree;
  const patch = (p: Partial<ComponentNode>) => {
    patches.push(p as Record<string, unknown>);
    setHistory(h => [...h, { ...h.at(-1)!, ...p }]);
  };
  return (
    <PrefsProvider>
      <button onClick={() => setHistory(h => h.length > 1 ? h.slice(0, -1) : h)}>Undo test edit</button>
      <PropertyPanel tree={tree} node={node} onPatch={patch}
        onCommitPatch={p => { standalonePatches.push(p); patch(p); }} />
    </PrefsProvider>
  );
}

/** Renders, then lets the lazily loaded catalogue arrive. */
const show = async (node: ComponentNode, beforePick?: ComponentNode) => {
  await act(async () => { root.render(<Harness initial={node} beforePick={beforePick} />); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};

const buttons = (): HTMLButtonElement[] => [...host.querySelectorAll('button')];
const useButtons = () => buttons().filter((b) => (b.getAttribute('aria-label') ?? '').startsWith('Use catalogue'));
const byLabel = (label: string) => buttons().find((b) => b.getAttribute('aria-label') === label);
const detach = () => buttons().find((b) => b.textContent === 'Detach');
const click = (el: HTMLElement) => {
  const before = patches.length;
  const standaloneBefore = standalonePatches.length;
  act(() => { el.click(); });
  if (el.getAttribute('aria-label')?.startsWith('Use catalogue')) {
    expect(standalonePatches.slice(standaloneBefore)).toEqual(patches.slice(before));
  }
};

beforeEach(() => {
  standalonePatches = [];
  localStorage.clear();
  loadPresets.mockReset();
  loadPresets.mockResolvedValue(CATALOGUE);
  loadBundledPresets.mockReset();
  loadBundledPresets.mockResolvedValue(CATALOGUE);
  patches = [];
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
});

describe('the conflict marker in the property panel — tier (b), the ≠ chip', () => {
  it('offers save and reload when a linked catalogue chunk could not be loaded', async () => {
    loadPresets.mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'));
    await show(linkedChute({ diameter: 0.7 }));
    const line = host.querySelector('.catalogue-line')!;
    expect(line.querySelector('[role="status"]')?.textContent).toMatch(/Save this tab.*reload the page/);
    expect([...line.querySelectorAll('button')].some(b => b.textContent === 'Retry')).toBe(false);
    expect(useButtons()).toHaveLength(0);
  });

  it('reports a failed linked catalogue comparison and reloads it on Retry', async () => {
    loadPresets.mockRejectedValueOnce(new Error('offline'));
    await show(linkedChute({ diameter: 0.7 }));
    const line = host.querySelector('.catalogue-line')!;
    expect(line.querySelector('[role="status"]')?.textContent).toContain('could not be loaded');
    expect(useButtons()).toHaveLength(0);
    const retry = [...line.querySelectorAll('button')].find(b => b.textContent === 'Retry')!;
    await act(async () => { retry.click(); });
    expect(loadPresets).toHaveBeenCalledTimes(2);
    expect(line.textContent).not.toContain('could not be loaded');
    expect(useButtons().length).toBeGreaterThan(0);
  });

  it('J5-S4 offers the complete cluster mass and clears the marker after use', async () => {
    await show({ type: 'innertube', id: 'tube', cluster: '4-ring',
      presetManufacturer: TUBE.manufacturer, presetPartNo: TUBE.partNo, overrideMass: 0.04008 });
    const use = byLabel('Use catalogue value 40 g for Mass');
    expect(use).toBeDefined();
    use!.focus();
    click(use!);
    expect(current.overrideMass).toBeCloseTo(0.04, 12);
    expect(patches.at(-1)).toEqual({ overrideMass: 0.04 });
    expect(useButtons().some(b => b.getAttribute('aria-label')?.endsWith('for Mass'))).toBe(false);
    expect(document.activeElement).toBe(host.querySelector('input[aria-label="Mass override"]'));
  });
  it('Dec21:S3a-b1 taking the catalogue mass retires the sole marked figure', async () => {
    await show({ type: 'bodytube', id: 'tube', ...presetPatch('bodytube', TUBE), overrideMass: 0.02,
      [OVERRIDE_INCLUDES_MOTOR]: 'M787',
      [STATED_STAGE_FIGURES]: { includesMotor: true, motor: 'M787', launchKg: 0.02, massKg: 0.02 } });
    const use = byLabel('Use catalogue value 10 g for Mass');
    expect(use).toBeDefined();
    click(use!);
    expect(OVERRIDE_INCLUDES_MOTOR in patches.at(-1)!).toBe(true);
    expect(STATED_STAGE_FIGURES in patches.at(-1)!).toBe(true);
    expect(current[OVERRIDE_INCLUDES_MOTOR]).toBeUndefined();
    expect(current[STATED_STAGE_FIGURES]).toBeUndefined();
    expect(current['overrideMass']).toBeCloseTo(0.01, 9);
  });
  it('J5-M r3 clamps a rescaled catalogue cluster total to the stated mass limit', async () => {
    const row: Preset = { ...TUBE, mass: MAX_STATED_MASS_KG / 2 };
    loadPresets.mockResolvedValue([row]);
    const prior: ComponentNode = { type: 'innertube', id: 'tube', cluster: 'single' };
    await show({ ...prior, ...presetPatch('innertube', row, { node: prior, presets: [row] }) });
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Cluster layout"]')!;
    act(() => { select.value = '4-ring'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(patches.at(-1)).toEqual({ cluster: '4-ring', overrideMass: MAX_STATED_MASS_KG });
    expect(current.overrideMass).toBe(MAX_STATED_MASS_KG);
  });
  it.each([
    ['4-ring', 'single', false, undefined, 0.01],
    ['single', '4-ring', false, undefined, 0.04],
    ['4-ring', 'single', true, undefined, 0.01],
    ['4-ring', 'single', false, 0.013, 0.013],
  ] as const)('J5-M changes %s to %s (detached %s, typed %s)', async (from, to, detached, typed, expected) => {
    const prior: ComponentNode = { type: 'innertube', id: 'tube', cluster: from };
    const initial = { ...prior, ...presetPatch('innertube', TUBE, { node: prior, presets: CATALOGUE }),
      ...(detached ? { presetManufacturer: undefined, presetPartNo: undefined } : {}),
      ...(typed === undefined ? {} : { overrideMass: typed }) } as ComponentNode;
    await show(initial);
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Cluster layout"]')!;
    expect(select).not.toBeNull();
    act(() => { select.value = to; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(patches.at(-1)).toEqual(typed === undefined ? { cluster: to, overrideMass: expected } : { cluster: to });
    expect(current.overrideMass).toBeCloseTo(expected, 12);
    if (typed === undefined) expect(useButtons().some(b => b.getAttribute('aria-label')?.endsWith('for Mass'))).toBe(false);
    if (detached) expect(host.textContent).not.toContain('not in this browser');
  });
  it.each([['metric', INITIAL_UNITS], ['imperial', IMPERIAL_UNITS]] as const)(
    'writes the canopy and line material markers in the preferred density unit (%s)', async (_set, units) => {
      localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units }));
      const row: Preset = { ...CHUTE, lineMaterial: { name: 'Kevlar', type: 'LINE', density: 0.01 } };
      loadPresets.mockResolvedValue([row]);
      await show(linkedChute({ surfaceMaterialName: 'Silk', surfaceDensity: 0.04, lineMaterialName: 'Nylon', lineDensity: 0.002 }, row));
      const canopy = `Ripstop nylon, ${noticeQuantity('surfaceDensity', 0.067, units)}`;
      const line = `Kevlar, ${noticeQuantity('lineDensity', 0.01, units)}`;
      const canopyUse = byLabel(`Use catalogue value ${canopy} for Canopy material`)!;
      const lineUse = byLabel(`Use catalogue value ${line} for Line material`)!;
      expect(canopyUse.title).toBe(`Test Chutes TC-36 in the catalogue: ${canopy}. This part: Silk, ${noticeQuantity('surfaceDensity', 0.04, units)}.`);
      expect(lineUse.title).toBe(`Test Chutes TC-36 in the catalogue: ${line}. This part: Nylon, ${noticeQuantity('lineDensity', 0.002, units)}.`);
      click(canopyUse);
      click(lineUse);
      expect(standalonePatches).toHaveLength(2);
    });

  it.each([true, false])('corrects the Paraline width in the line material catalogue tooltip (catalogue side %s)', async inCatalogue => {
    const name = 'Paraline Small IIIA (6.4 mm, 1.4 in)';
    const row: Preset = { ...CHUTE, lineMaterial: { name: inCatalogue ? name : 'Kevlar', type: 'LINE', density: 0.01 } };
    loadPresets.mockResolvedValue([row]);
    await show(linkedChute({ lineMaterialName: inCatalogue ? 'Kevlar' : name, lineDensity: 0.002 }, row));
    const chip = useButtons().find(b => b.getAttribute('aria-label')?.endsWith('for Line material'));
    expect(chip?.title).toContain('Paraline small IIIA (6.4 mm, 1/4 in)');
    expect(chip?.title).not.toContain('1.4 in');
  });

  it('N005 catalogue markers quote the four-decimal field and coupled canopy values', async () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ fieldPrecision: 4, units: { length: 'in' } }));
    const row = { ...CHUTE, dragCoefficient: 1.0625, spillHoleDiameter: 1.0625 * 0.0254 };
    loadPresets.mockResolvedValue([row]);
    await show(linkedChute({ cd: 1.1625, spillHoleDiameter: 1.1625 * 0.0254 }, row));
    const use = byLabel('Use catalogue value 1.0625 for Drag coefficient')!;
    expect(use).toBeDefined();
    expect(use.title).toContain('Cd 1.0625 with a 1.0625 in spill hole');
    expect(use.title).toContain('Cd 1.1625 with a 1.1625 in spill hole');
    expect(byLabel('Use catalogue value 1.0625 in for Spill hole ⌀')).toBeDefined();
    expect(use.closest('.field')!.querySelector('input')!.value).toBe('1.1625');
    expect(patches).toEqual([]);
  });
  it('offers computed mass for a retired catalogue override and clears it in one edit', async () => {
    const row = (presetsJson.presets as Preset[]).find((p) => p.kind === 'Transition'
      && p.manufacturer === 'SEMROC' && p.partNo === 'TA-5055L [R]')!;
    loadPresets.mockResolvedValue([row]);
    await show({ type: 'transition', id: 't1', ...presetPatch('transition', row), overrideMass: 0.020128161401 });
    const use = byLabel('Use catalogue value computed mass for Mass');
    expect(use).toBeTruthy();
    click(use!);
    expect(patches).toEqual([{ overrideMass: undefined, overrideSubcomponentsMass: undefined }]);
    expect(current['overrideMass']).toBeUndefined();
    expect(current['presetPartNo']).toBe('TA-5055L [R]');
    expect(byLabel('Use catalogue value computed mass for Mass')).toBeUndefined();
  });

  it('a field that differs from its catalogue row shows ≠ and a one-click use, naming the figure', async () => {
    await show(linkedChute({ lineCount: 6 }));
    expect(useButtons()).toHaveLength(1);
    const use = byLabel('Use catalogue value 12 for Line count')!;
    expect(use, 'no use button with a real accessible name').toBeTruthy();
    expect(use.tagName).toBe('BUTTON');
    expect(use.textContent).toBe('use 12');
    // The tooltip names the catalogue's figure and the row it comes from.
    expect(use.title).toMatch(/Test Chutes TC-36/);
    expect(use.title).toMatch(/12/);
    const mark = host.querySelector('.catalogue-diff-mark')!;
    expect(mark.textContent).toBe('≠');
    expect(mark.getAttribute('title')).toBe(use.title);
  });

  it('a field that matches, or sits inside its threshold, shows nothing', async () => {
    // 914.0 mm typed for a 36 in (914.4 mm) canopy is the same canopy.
    await show(linkedChute({ diameter: 0.914 }));
    expect(useButtons()).toHaveLength(0);
    expect(host.textContent).not.toContain('≠');
    // The link itself is still shown, quietly.
    expect(host.querySelector('.catalogue-line')?.textContent).toContain('Test Chutes TC-36');
  });

  it('W4-r24 "use" writes and displays the catalogue value before the next keyboard step', async () => {
    await show(linkedChute({ lineCount: 6 }));
    const use = byLabel('Use catalogue value 12 for Line count')!;
    const input = use.closest('.field')!.querySelector('input')!;
    use.focus();
    click(use);
    expect(standalonePatches).toEqual([{ lineCount: 12 }]);
    expect(patches).toEqual([{ lineCount: 12 }]);
    expect(current['lineCount']).toBe(12);
    expect(current['presetPartNo']).toBe('TC-36'); // the link stays
    expect(useButtons()).toHaveLength(0);
    expect(host.textContent).not.toContain('≠');
    expect(document.activeElement).toBe(input);
    expect.soft(input.value).toBe('12');
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })); });
    expect(standalonePatches).toHaveLength(1);
    expect(patches).toEqual([{ lineCount: 12 }, { lineCount: 13 }]);
  });

  it.each([
    ['solid', 'filled', 'input[type="checkbox"]'],
    ['shape', 'shape', 'select[aria-label="Shape"]'],
  ] as const)('W4-r24 returns the %s catalogue action to its field', async (label, key, selector) => {
    const row: Preset = { kind: 'NoseCone', manufacturer: 'Test', partNo: 'Focus', description: '',
      filled: true, shape: 'CONICAL', length: 0.08, outsideDiameter: 0.04 };
    loadPresets.mockResolvedValue([row]);
    await show({ type: 'nosecone', id: 'nose', ...presetPatch('nosecone', row), filled: false, shape: 'ogive' });
    const action = useButtons().find(b => b.getAttribute('aria-label')?.toLowerCase().endsWith(`for ${label}`))!;
    const input = action.closest('.field')!.querySelector(selector);
    expect(input).not.toBeNull();
    action.focus();
    click(action);
    expect(current[key]).toBe(key === 'shape' ? 'conical' : true);
    expect(action.isConnected).toBe(false);
    expect(document.activeElement === input).toBe(true);
  });

  it('W4-r24 returns the material catalogue action to its select', async () => {
    await show(linkedChute({ surfaceMaterialName: 'Silk', surfaceDensity: 0.04 }));
    const action = useButtons().find(b => b.getAttribute('aria-label')?.endsWith('for Canopy material'))!;
    const select = host.querySelector('select[aria-label="Canopy material"]');
    action.focus();
    click(action);
    expect(action.isConnected).toBe(false);
    expect(document.activeElement === select).toBe(true);
  });

  it('W4-r24 "use" is held to the limits table and a surviving chip keeps focus', async () => {
    await show(linkedChute({ lineCount: 6 }, OVERLINED));
    const use = byLabel('Use catalogue value 300 for Line count')!;
    use.focus();
    click(use);
    expect(patches).toEqual([{ lineCount: 256 }]);
    // Still not the catalogue's figure, so the marker honestly stays.
    expect(byLabel('Use catalogue value 300 for Line count')).toBeTruthy();
    expect(document.activeElement).toBe(use);
  });

  it('the canopy pair is taken whole, from either half’s chip', async () => {
    // Desktop states a Cd and has no vent; the maker's 1.5 is measured against
    // their 3 in vent, so the two move together or not at all.
    await show(linkedChute({ cd: 1.55, spillHoleDiameter: undefined }));
    expect(useButtons()).toHaveLength(2);
    const cd = useButtons().find((b) => /Drag coefficient/.test(b.getAttribute('aria-label')!))!;
    expect(cd.getAttribute('aria-label')).toBe('Use catalogue value 1.5 for Drag coefficient');
    expect(cd.title).toMatch(/spill hole/);
    click(cd);
    expect(patches).toHaveLength(1);
    expect(patches[0]!['cd']).toBe(1.5);
    expect(patches[0]!['spillHoleDiameter']).toBe(0.0762);
    expect(useButtons()).toHaveLength(0);
  });

  it('a vent cut in a canopy rated without one is marked, and its use takes the pair', async () => {
    // The row's Cd is rated for an unvented canopy, so a 100 mm hole typed on
    // it differs by the table's own measure (RECOVERY: 1 %, 2 mm floor). The
    // row's figure is "no vent" — the field's own "0 = none" — and the edit
    // that takes it leaves the vent blank, which is no box value at all.
    await show(linkedChute({ spillHoleDiameter: 0.1 }, UNVENTED));
    expect(useButtons()).toHaveLength(1);
    const vent = byLabel('Use catalogue value 0 mm for Spill hole ⌀')!;
    expect(vent, 'the spill hole differs and carries no use button').toBeTruthy();
    expect(vent.textContent).toBe('use 0 mm');
    expect(vent.title).toMatch(/Cd 1\.5 with no spill hole/);
    expect(vent.title).toMatch(/with a 100 mm spill hole/);
    click(vent);
    // The typed path's "0" (one edit, held to the limits), with the rated Cd.
    expect(patches).toEqual([{ cd: 1.5, spillHoleDiameter: 0 }]);
    expect(useButtons()).toHaveLength(0);
    expect(host.textContent).not.toContain('≠');
  });

  it('an automatic Cd against a rated canopy is marked, and says what it flies', async () => {
    await show(linkedChute({ cd: undefined }));
    const cd = byLabel('Use catalogue value 1.5 for Drag coefficient')!;
    expect(cd).toBeTruthy();
    expect(cd.title).toMatch(/automatic/);
  });

  it('a value with no box of its own is marked on the Catalogue line', async () => {
    // A coupler's outside diameter is the catalogue's to set (the panel has no
    // box for it), so its marker sits on the line that names the row.
    const coupler = {
      type: 'tubecoupler', id: 'c1', name: 'Coupler',
      ...(presetPatch('tubecoupler', COUPLER) as Record<string, unknown>), outerRadius: 0.048,
    } as ComponentNode;
    await show(coupler);
    const line = host.querySelector('.catalogue-line')!;
    const use = [...line.querySelectorAll('button')].find((b) => /^Use catalogue/.test(b.getAttribute('aria-label')!))!;
    expect(use.getAttribute('aria-label')).toBe('Use catalogue value 98.5 mm for outer diameter');
    const detachButton = detach();
    use.focus();
    click(use);
    expect(patches).toEqual([{ outerRadius: 0.04925 }]);
    expect(useButtons()).toHaveLength(0);
    expect(document.activeElement).toBe(detachButton);
  });

  it.each([true, false])('W4-r24 guards use of a disputed ring diameter only for bundled rows (bundled: %s)', async bundled => {
    const real = await vi.importActual<typeof import('../services/presets.js')>('../services/presets.js');
    const shipped = (await real.loadBundledPresets()).find(p => p.kind === 'CenteringRing'
      && p.manufacturer === 'Rocketarium' && p.partNo === 'CR5055-F')!;
    const ring = bundled ? shipped : { ...shipped };
    loadPresets.mockResolvedValue([ring]);
    const outerRadius = 1.283 * 0.0254 / 2;
    await show({ type: 'centeringring', id: 'ring', ...presetPatch('centeringring', ring), outerRadius });
    const use = useButtons().find(b => b.getAttribute('aria-label')?.endsWith('for outer diameter'))!;
    expect(use).toBeDefined();
    use.focus();
    click(use);
    const caution = host.querySelector('[role="status"].message-caution')?.textContent;
    if (bundled) {
      expect(patches).toEqual([]);
      expect(current.outerRadius).toBe(outerRadius);
      expect(caution).toContain('The description says 32.59 mm');
      expect(caution).toContain('the catalogue lists 31.45 mm');
      expect(caution).toContain('Measure the actual ring before cutting or printing.');
      expect(document.activeElement).toBe(use);
    } else {
      expect(patches).toEqual([{ outerRadius: 0.0314452 / 2 }]);
      expect(caution).toBeUndefined();
    }
  });
});

describe('the conflict marker in the property panel — tier (c), the Catalogue line', () => {
  it('names the row the part is linked to, with Detach', async () => {
    await show(linkedChute());
    const line = host.querySelector('.catalogue-line')!;
    expect(line.textContent).toContain('Test Chutes TC-36');
    expect(detach()!.tagName).toBe('BUTTON');
  });

  it('Detach removes the link and its markers through one edit, and says what it did', async () => {
    await show(linkedChute({ lineCount: 6 }));
    expect(useButtons()).toHaveLength(1);
    const action = detach()!;
    action.focus();
    click(action);
    expect(document.activeElement).toBe(host.querySelector('[aria-label="Component name"]'));
    // Strict: an `undefined` entry is the edit (updateNode spreads the patch),
    // and a plain toEqual would pass an empty patch that removed nothing.
    expect(patches).toStrictEqual([detachPatch()]);
    expect(Object.keys(patches[0]!)).toEqual(expect.arrayContaining(['presetManufacturer', 'presetPartNo']));
    // Every value on the part stays — Detach is not a reset.
    expect(current['lineCount']).toBe(6);
    expect(current['cd']).toBe(1.5);
    expect(current['presetPartNo']).toBeUndefined();
    expect(host.querySelector('.catalogue-line')).toBeNull();
    expect(useButtons()).toHaveLength(0);
    const said = host.querySelector('[role="status"]')!;
    expect(said.textContent).toMatch(/Detached from Test Chutes TC-36/);
    expect(said.textContent).toMatch(/keeps every value/);
  });

  it('Dec21:S3a-13 hides the detach receipt on Undo through the link and back before the pick', async () => {
    await show({ id: 'tube', type: 'bodytube', ...presetPatch('bodytube', TUBE) },
      { id: 'tube', type: 'bodytube' });
    click(detach()!);
    expect(host.textContent).toContain('Detached from Test Tube');
    click(buttons().find(b => b.textContent === 'Undo test edit')!);
    expect(detach()).toBeDefined();
    expect(host.textContent).not.toContain('Detached from Test Tube');
    click(buttons().find(b => b.textContent === 'Undo test edit')!);
    expect(detach()).toBeUndefined();
    expect(host.textContent).not.toContain('Detached from Test Tube');
  });

  it('a link to a row this browser does not have is shown, and can still be detached', async () => {
    await show(linkedChute({ presetPartNo: 'GONE-1' }));
    expect(host.querySelector('.catalogue-line')!.textContent).toMatch(/not in this browser/);
    expect(useButtons()).toHaveLength(0);
    expect(detach()).toBeTruthy();
  });

  it('Dec21:S10b-b4 explains a shared part number and offers no catalogue values for an unmatched size', async () => {
    loadPresets.mockResolvedValue([CHUTE, { ...CHUTE, diameter: 1.2 }]);
    await show(linkedChute({ diameter: 1.1 }));
    expect(host.querySelector('.catalogue-line')!.textContent).toContain('several sizes or shapes');
    expect(useButtons()).toHaveLength(0);
    expect(detach()).toBeTruthy();
  });

  it('Dec21:S7c-8 identifies unresolved My parts definitions in the receipt and panel', async () => {
    saveCustomPresets([CHUTE, { ...CHUTE, diameter: 1.2 }]);
    const presets = loadCustomPresets();
    const node = linkedChute({ diameter: 1.1 });
    const notes: string[] = [];
    applyPresetLinks([{ node, manufacturer: CHUTE.manufacturer, partNo: CHUTE.partNo }], presets, notes);
    expect.soft(notes.join('\n')).toContain('in My parts');
    expect.soft(notes.join('\n')).toContain('different part numbers');
    loadPresets.mockResolvedValue(presets);
    await show(node);
    expect.soft(host.querySelector('.catalogue-line')!.textContent).toContain('in My parts');
    expect(host.querySelector('.catalogue-line')!.textContent).toContain('different part numbers');
    expect(useButtons()).toHaveLength(0);
  });
});

/**
 * THE CATALOGUE THE PANEL COMPARES WITH IS THE CURRENT ONE (wave 3 verifier).
 * The preset picker's CSV import adds rows to this browser's catalogue while
 * the panel is open; the panel had read the catalogue once, for the part's
 * first link, and kept it — so the row the user had just imported and picked
 * was "not in this browser's catalogue", with no markers, until the part was
 * selected again.
 */
describe('the conflict marker in the property panel — a row added while the part is shown', () => {
  /** A canopy the user's own CSV adds (PresetPicker's import stores it; loadPresets returns it). */
  const MINE: Preset = {
    kind: 'Parachute', manufacturer: 'My Shop', partNo: 'CSV-1', description: 'my canopy',
    diameter: 0.6, dragCoefficient: 1.2, lineCount: 8, lineLength: 0.6,
  };
  const openPicker = async () => {
    click(buttons().find((b) => /Choose from preset database/.test(b.textContent ?? ''))!);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  };
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const line = () => host.querySelector('.catalogue-line')?.textContent ?? '';

  it('is found once picked: the line names it as a catalogue row, and compares with it', async () => {
    await show(linkedChute());
    saveCustomPresets([MINE]);
    loadPresets.mockResolvedValue([...CATALOGUE, MINE]);
    await openPicker();
    const mine = [...host.querySelectorAll('tr')].find((tr) => tr.textContent?.includes('CSV-1'));
    expect(mine, 'the picker does not list the imported row').toBeTruthy();
    click(mine!);
    // Not even for the moment before the catalogue is read again: the read
    // made before the import is no evidence that the row is missing.
    expect(line()).toContain('My Shop CSV-1');
    expect(line()).not.toMatch(/not in this browser/);
    await settle();
    expect(current['presetPartNo']).toBe('CSV-1');
    expect(line()).toContain('My Shop CSV-1');
    expect(line()).not.toMatch(/not in this browser/);
    // Compared with it: a line count typed away from the row's 8 is marked.
    const lines = host.querySelector<HTMLInputElement>('input[type="text"][aria-label="Line count"]')!;
    act(() => { lines.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); });
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(lines, '6');
      lines.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => { lines.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    expect(current['lineCount']).toBe(6);
    expect(byLabel('Use catalogue value 8 for Line count')).toBeTruthy();
  });

  it('is found once the picker closes, for a link the browser lacked until the import', async () => {
    // Linked by a file to the user's own row, which this browser did not have.
    await show(linkedChute({ presetManufacturer: 'My Shop', presetPartNo: 'CSV-1' }));
    expect(line()).toMatch(/not in this browser/);
    loadPresets.mockResolvedValue([...CATALOGUE, MINE]);
    await openPicker();
    click(byLabel('Close presets')!);
    await settle();
    expect(line()).toContain('My Shop CSV-1');
    expect(line()).not.toMatch(/not in this browser/);
  });
});

describe('a design with no catalogue links', () => {
  it('renders as it always has: no catalogue load, no line, no marker', async () => {
    await show({ type: 'parachute', id: 'p1', name: 'Main', diameter: 0.9, lineCount: 6 } as ComponentNode);
    expect(loadPresets).not.toHaveBeenCalled();
    expect(host.querySelector('.catalogue-line')).toBeNull();
    expect(host.querySelector('.catalogue-diff')).toBeNull();
    expect(host.textContent).not.toContain('≠');
    expect(detach()).toBeUndefined();
  });
});

/**
 * A CANOPY PICKED WITH A PACKED SIZE FILLS IT (board Tier 2, v0.147): desktop's
 * Parachute.loadFromPreset sets the row's packed length and diameter, then an
 * automatic radius — the parent's, keeping the bundle's volume. The harness's
 * tube is 100 mm across with a 1 mm wall, so the bundle takes its 49 mm bore.
 */
describe('a canopy picked from the catalogue', () => {
  const PACKED: Preset = { ...CHUTE, partNo: 'TC-PK', packedDiameter: 0.06, packedLength: 0.15 };
  const openPicker = async () => {
    click(buttons().find((b) => /Choose from preset database/.test(b.textContent ?? ''))!);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  };
  const pickRow = async (partNo: string) => {
    await openPicker();
    const row = [...host.querySelectorAll('tr')].find((tr) => tr.textContent?.includes(partNo));
    expect(row, `the picker does not list ${partNo}`).toBeTruthy();
    click(row!);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  };

  it('fills its packed size at the tube’s bore, the bundle’s volume kept, with no conflict marker', async () => {
    loadPresets.mockResolvedValue([...CATALOGUE, PACKED]);
    loadBundledPresets.mockResolvedValue([...CATALOGUE, PACKED]);
    await show({ type: 'parachute', id: 'p1', name: 'Main' } as ComponentNode);
    await pickRow('TC-PK');
    expect(current['packedRadius']).toBeCloseTo(0.049, 12);
    expect(current['packedLength']).toBeCloseTo((0.03 ** 2 * 0.15) / 0.049 ** 2, 12);
    expect(host.textContent).not.toContain('≠');
  });

  it('a row without a packed size leaves the one already there', async () => {
    await show({ type: 'parachute', id: 'p1', name: 'Main', packedLength: 0.2, packedRadius: 0.03 } as ComponentNode);
    await pickRow('TC-36U');
    expect(current['packedLength']).toBe(0.2);
    expect(current['packedRadius']).toBe(0.03);
  });
});
