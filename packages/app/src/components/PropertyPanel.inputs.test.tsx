// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ComponentInfo, ComponentNode, RocketTree } from '@online-openrocket/engine';
import { PropertyPanel } from './PropertyPanel.js';
import { PrefsProvider, usePrefs } from '../prefs/PrefsContext.js';
import { exportOrk, importOrk } from '../services/orkFile.js';
import { finRootChord, finTabFront } from '../tree/finTab.js';
import { MAX_DIMENSION_M } from '../tree/schema.js';
import { updateSubtreeNodes } from '../tree/treeModel.js';

/**
 * The property panel's numeric inputs, driven through the real panel — the
 * findings of the 2026-09-22 audit's "Design editing and numeric inputs"
 * section, each of which was measured this way before it was fixed.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let patches: Record<string, unknown>[];

const tube = (id: string, over: Record<string, unknown> = {}): ComponentNode => ({
  id, type: 'bodytube', name: id, length: 0.3, outerRadius: 0.02, thickness: 0.001, ...over,
} as unknown as ComponentNode);

const treeOf = (...nodes: ComponentNode[]): RocketTree => ({
  name: 'R', components: [{ id: 's1', type: 'stage', children: nodes }],
} as unknown as RocketTree);

const infoOf = (massKg: number): ComponentInfo => ({
  length: 0.3, mass: massKg, sectionMass: massKg, cgX: 0.15, positionX: 0,
} as unknown as ComponentInfo);

it('S3a-b2 r2 gives the rail-button height field and slider the flown minimum', () => {
  const node: ComponentNode = { id: 'rb', type: 'railbutton', totalHeight: 0.004 };
  show(treeOf(node), node);
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Total height (mm)"]')!;
  const slider = host.querySelector<HTMLInputElement>('input[type="range"][aria-label="Total height (mm)"]')!;
  expect(Number(slider.min)).toBe(4);
  act(() => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '2');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(input.getAttribute('aria-invalid')).toBe('true');
  expect(patches).toEqual([]);
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
  expect(patches.at(-1)?.totalHeight).toBe(0.004);
});

it.each(['ft', 'in'])('S3a-b2 r3 accepts the unedited minimum height in %s and refuses a smaller draft', unit => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { length: unit } }));
  const node: ComponentNode = { id: 'rb', type: 'railbutton', totalHeight: 0.004 };
  show(treeOf(node), node);
  const input = host.querySelector<HTMLInputElement>(`input[aria-label="Total height (${unit})"]`)!;
  act(() => { input.focus(); });
  expect(input.getAttribute('aria-invalid')).not.toBe('true');
  expect(patches).toEqual([]);
  const seed = input.value;
  act(() => { input.blur(); });
  expect(patches).toEqual([]);
  act(() => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, String(Number(seed) / 2));
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(input.getAttribute('aria-invalid')).toBe('true');
  expect(patches).toEqual([]);
  // Retyping the seed stays at the floor within its 12-digit display precision.
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, seed);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(input.getAttribute('aria-invalid')).not.toBe('true');
  expect(patches.at(-1)?.totalHeight).toBeCloseTo(0.004, 12);
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
  expect(patches.at(-1)?.totalHeight).toBe(0.004);
});

describe('S3a-b2 r4 exact rail-button minimum', () => {
  const cases = (['in', 'ft'] as const).flatMap(unit =>
    (['auto', 3, 4] as const).map(fieldPrecision => ({ unit, fieldPrecision })));
  const setup = ({ unit, fieldPrecision }: typeof cases[number]) => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { length: unit }, fieldPrecision }));
    const node: ComponentNode = { id: 'rb', type: 'railbutton', totalHeight: 0.004 };
    show(treeOf(node), node);
    return inputNamed(`Total height (${unit})`);
  };
  const type = (input: HTMLInputElement, text: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

  it.each(cases)('retypes the unfocused minimum exactly (%j)', prefs => {
    const input = setup(prefs);
    const displayed = input.value;
    act(() => { input.focus(); });
    expect(input.getAttribute('aria-invalid')).not.toBe('true');
    expect(patches).toEqual([]);
    // Make this a real edit even if display and seed ever happen to match.
    type(input, '');
    type(input, displayed);
    expect(input.getAttribute('aria-invalid')).not.toBe('true');
    expect(patches.at(-1)?.totalHeight).toBe(0.004);
    act(() => { input.blur(); });
    expect(input.value).toBe(displayed);
  });

  it.each(cases)('refuses a below-minimum draft that is neither floor alias (%j)', prefs => {
    const input = setup(prefs);
    const displayed = input.value;
    act(() => { input.focus(); });
    // At four decimals 0.1574 in is the r3 loophole; at three it also
    // differs from the displayed floor 0.157, so it must still be refused.
    type(input, prefs.unit === 'in' ? '0.1574' : '0.01312');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(patches).toEqual([]);
    act(() => { input.blur(); });
    expect(input.value).toBe(displayed);
  });

  it.each(cases)('keeps ArrowDown at the exact floor without a blur jump (%j)', prefs => {
    const input = setup(prefs);
    const displayed = input.value;
    act(() => { input.focus(); });
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
    expect(patches.at(-1)?.totalHeight).toBe(0.004);
    expect(input.getAttribute('aria-invalid')).not.toBe('true');
    expect(input.value).toBe(displayed);
    act(() => { input.blur(); });
    expect(input.value).toBe(displayed);
  });
});

/**
 * Renders the panel into the SAME root every time, with no key — the way it
 * sat in App before the audit, and the way it still sits for one component
 * across an undo or a unit switch.
 */
const show = (tree: RocketTree, node: ComponentNode, info?: ComponentInfo,
  extra: Partial<Parameters<typeof PropertyPanel>[0]> = {}) => act(() => root.render(
  <PrefsProvider>
    <PropertyPanel tree={tree} node={node} info={info} onPatch={(p) => patches.push(p)} {...extra} />
  </PrefsProvider>,
));

const inputNamed = (name: string): HTMLInputElement =>
  host.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!;

it.each(['podset', 'parallelstage'] as const)('r4 S4a-b3 displays a restored special radial reference on %s without exposing new choices', type => {
  for (const method of ['surface', 'coaxial']) {
    const node: ComponentNode = { type, id: 'restored', radiusMethod: method, radiusOffset: 0.09 };
    show(treeOf(tube('host', { children: [node] })), node);
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Radial reference"]')!;
    expect(select.value).toBe(method);
    expect(select.selectedIndex).toBeGreaterThanOrEqual(0);
    expect(select.selectedOptions[0]!.textContent).toContain('restored');
    expect(select.selectedOptions[0]!.disabled).toBe(true);
    expect(inputNamed('Radial distance (mm)')).toBeNull();
    expect([...select.options].filter(o => !o.disabled).map(o => o.value)).toEqual(['relative', 'free']);
  }
});

it('r2 S4b-b2 discloses an oversized fin without mounting the coordinate table', () => {
  const f: ComponentNode = { type: 'freeformfinset', id: 'huge', thickness: 0.004, crossSection: 'rounded',
    points: Array.from({ length: 12000 }, (_, i) => [i / 120000, Math.sin(Math.PI * i / 11999) * 0.02]) };
  show(treeOf(tube('host', { children: [f] })), f);
  expect(host.querySelector('.fin-print-scope')?.textContent).toMatch(/3D view.*mesh exports.*Simulation is blocked/);
  expect(host.querySelector('.fin-table')).toBeNull();
});

it.each(['DXF', 'STL'])('r3 S4b-b2 explains the large-outline limit when %s export is refused', async format => {
  const f: ComponentNode = { type: 'freeformfinset', id: 'huge', thickness: 0.004, crossSection: 'rounded',
    points: Array.from({ length: 12000 }, (_, i) => [i / 120000, Math.sin(Math.PI * i / 11999) * 0.02]) };
  show(treeOf(tube('host', { children: [f] })), f);
  const button = [...host.querySelectorAll('button')].find(b => b.textContent?.includes(format))!;
  await act(async () => { button.click(); });
  const message = [...host.querySelectorAll('[role="alert"]')].map(a => a.textContent).join(' ');
  expect(message).toContain('5,000');
  expect(message).not.toContain('crosses itself');
});

it('r3 S4a-b2 measures shroud width on the drawn unresolved transition', () => {
  const shroud: ComponentNode = { type: 'fairing', id: 'sh', width: 0.03 };
  const a: ComponentNode = { type: 'transition', id: 'a', length: 0.1, foreRadius: 0.01, children: [shroud] };
  const b: ComponentNode = { type: 'transition', id: 'b', length: 0.1, aftRadius: 0.03 };
  show(treeOf(a, b), shroud);
  expect(host.textContent).not.toContain('view and mesh exports use a width');
  // A genuinely capped width still agrees with the same 25 mm drawn radius.
  const wide = { ...shroud, width: 0.06 };
  show(treeOf({ ...a, children: [wide] }, b), wide);
  expect(host.textContent).toContain('view and mesh exports use a width of 49 mm');
});
/** The ▴ (0) or ▾ (1) spinner beside a named NumField. */
const spinner = (name: string, i: 0 | 1): HTMLButtonElement =>
  inputNamed(name).closest('.numfield')!.querySelectorAll('button')[i] as HTMLButtonElement;
const click = (el: HTMLElement) => act(() => { el.click(); });
const labelStarting = (text: string): HTMLLabelElement =>
  [...host.querySelectorAll('label')].find((l) => (l.textContent ?? '').startsWith(text))!;

beforeEach(() => {
  localStorage.clear();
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

describe('J7 consistent drawn and flown inputs', () => {
  const typeField = (label: string, value: string) => {
    const input = document.getElementById(labelStarting(label).htmlFor) as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  it.each(['25', '-25'])('S4a-g2 clamps a typed cant of %s degrees', value => {
    const fin: ComponentNode = { type: 'trapezoidfinset', id: 'f', rootChord: 0.1, tipChord: 0.05, height: 0.03 };
    show(treeOf(tube('b', { children: [fin] })), fin);
    typeField('Cant angle', value);
    expect(patches.at(-1)?.cant).toBeCloseTo(Math.sign(Number(value)) * Math.PI / 12, 12);
  });
  it('S4a-g6 clamps a typed plate angle and resets the parameter when shape changes', () => {
    const plate = { type: 'protuberance', id: 'p', dragClass: 'plate' } as unknown as ComponentNode;
    show(treeOf(tube('b', { children: [plate] })), plate);
    typeField('Plate angle', '120');
    expect(patches.at(-1)?.plateAngle).toBeCloseTo(Math.PI / 2, 12);
    const cone: ComponentNode = { type: 'nosecone', id: 'n', shape: 'ogive', shapeParameter: 1 };
    show(treeOf(cone), cone);
    const shape = host.querySelector<HTMLSelectElement>('select[aria-label="Shape"]')!;
    act(() => { shape.value = 'haack'; shape.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(patches.at(-1)).toEqual({ shape: 'haack', shapeParameter: undefined });
  });
  it('S4a-b2 shows the effective shroud width beside its properties', () => {
    const shroud: ComponentNode = { type: 'fairing', id: 's', width: 0.025 };
    show(treeOf(tube('b', { outerRadius: 0.012, children: [shroud] })), shroud);
    expect(host.textContent).toMatch(/view and mesh exports use a width of 23.52 mm/);
  });
  it('S4a-g8 sends only the selected fin parent to alignment', () => {
    const f: ComponentNode = { type: 'trapezoidfinset', id: 'f' };
    const selected: string[] = [];
    show(treeOf(tube('target', { children: [f, { ...f, id: 'second' }] })), f, undefined, { onAutoAlignFins: id => selected.push(id) });
    click([...host.querySelectorAll('button')].find(b => b.textContent?.includes('Auto-align fin sets'))!);
    expect(selected).toEqual(['target']);
  });
});

describe('PropertyPanel recovery and ballast radial placement', () => {
  it.each([[0.025, '1.969'], [0.0245, '1.929']])('H1 accepts the displayed outside diameter %s as the inner diameter', (outerRadius, displayed) => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { length: 'in' } }));
    const node = tube('b', { outerRadius });
    show(treeOf(node), node);
    const input = inputNamed('Inner diameter');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, displayed);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(input.getAttribute('aria-invalid')).not.toBe('true');
    expect(patches.at(-1)?.['thickness']).toBe(0);
  });
  it('H1 accepts a rounded cross-field vent ceiling and clamps SI', () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { length: 'in' } }));
    const node: ComponentNode = { id: 'p', type: 'parachute', diameter: 0.05 / 0.95 };
    show(treeOf(node), node);
    const label = labelStarting('Spill hole');
    const input = document.getElementById(label.htmlFor) as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '1.969');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(patches.at(-1)?.['spillHoleDiameter']).toBeCloseTo(0.05, 10);
  });
  it.each(['parachute', 'streamer', 'shockcord', 'masscomponent'] as const)('shows and edits imported %s offsets in SI', (type) => {
    const node: ComponentNode = { id: 'part', type, radialPosition: 0.015, radialDirection: Math.PI / 2 };
    show(treeOf(node), node);
    expect(Number(inputNamed('Distance off centerline (mm)').value)).toBe(15);
    expect(Number(inputNamed('Direction around body (°)').value)).toBe(90);
    click(spinner('Distance off centerline (mm)', 0));
    expect(patches.at(-1)!['radialPosition']).toBeCloseTo(0.016, 12);
    click(spinner('Direction around body (°)', 0));
    expect(patches.at(-1)!['radialDirection']).toBeCloseTo(95 * Math.PI / 180, 12);
  });
});

describe('PropertyPanel — a spinner click leaves nothing behind for the next component', () => {
  /**
   * The audit's HIGH, reproduced as it was measured: tube B has no override and
   * a computed 120 g, yet its Mass-override field showed A's figure, and one ▴
   * committed A's mass plus a step onto B.
   */
  it("tube B's blank mass override neither shows nor steps from tube A's figure", () => {
    const a = tube('A', { overrideMass: 0.0451 });
    const b = tube('B');
    const tree = treeOf(a, b);
    show(tree, a, infoOf(0.05));
    click(spinner('Mass override', 0));
    expect(patches.at(-1)!['overrideMass']).toBeCloseTo(0.0452, 9);

    show(tree, b, infoOf(0.12));
    expect(inputNamed('Mass override').value, "B's own blank field, not A's 45.2").toBe('');
    click(spinner('Mass override', 0));
    // Seeded from B's computed 120 g (the placeholder), one 0.1 g step up.
    expect(patches.at(-1)!['overrideMass']).toBeCloseTo(0.1201, 9);
  });
});

describe('PropertyPanel — a spinner on a blank field with no figure behind it', () => {
  it('▴/▾ on a blank Cd override ("auto") commit nothing: the computed drag stays', () => {
    // Audit 2026-09-22, measured: ▴ committed overrideCD 0.05 and ▾ committed 0,
    // either one replacing the component's whole computed drag.
    const a = tube('A');
    show(treeOf(a), a, infoOf(0.05));
    click(spinner('Drag coefficient (Cd) override', 0));
    click(spinner('Drag coefficient (Cd) override', 1));
    expect(patches).toEqual([]);
    expect(document.activeElement).toBe(inputNamed('Drag coefficient (Cd) override'));
  });

  it('▴ on a blank mass override with no computed mass (a broken build) commits nothing', () => {
    const a = tube('A');
    show(treeOf(a), a, undefined);
    click(spinner('Mass override', 0));
    expect(patches).toEqual([]);
  });
});

describe('PropertyPanel — every field label names its own control', () => {
  /**
   * Audit 2026-09-22, measured with happy-dom: a label with no htmlFor labels
   * its first labelable descendant, which on Surface finish was the "→ all"
   * button — so clicking the words rewrote the finish, and the skin-friction
   * drag, of every component in the rocket.
   */
  it('clicking the words "Surface finish" does not apply it to every component', () => {
    const a = tube('A', { finish: 'smooth' });
    const all: Record<string, unknown>[] = [];
    show(treeOf(a), a, infoOf(0.05), { onPatchAll: (p) => all.push(p) });
    const label = labelStarting('Surface finish');
    click(label);
    expect(all, 'the label pressed "→ all"').toEqual([]);
    expect(label.querySelector('button'), 'no button lives inside the label').toBeNull();
    // The button itself still does its job.
    const allBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('→ all'))!;
    expect(allBtn.title).toBe('Apply this finish to every part in the rocket');
    click(allBtn);
    expect(all).toEqual([{ finish: 'smooth' }]);
  });

  it('points each field label at its own input, select or textarea, never at a unit chip or a button', () => {
    const a = tube('A');
    show(treeOf(a), a, infoOf(0.05), { onPatchAll: () => {} });
    const labels = [...host.querySelectorAll('label')]
      // A label that WRAPS its checkbox is associated by nesting, correctly.
      .filter((l) => !l.querySelector('input[type="checkbox"]'));
    expect(labels.length).toBeGreaterThan(8);
    for (const l of labels) {
      const target = l.htmlFor ? document.getElementById(l.htmlFor) : null;
      expect(target, `"${l.textContent}" has no control`).not.toBeNull();
      expect(target!.classList.contains('unit-chip'), l.textContent ?? '').toBe(false);
      expect(['INPUT', 'SELECT', 'TEXTAREA'], l.textContent ?? '').toContain(target!.tagName);
    }
    // The DOM's own resolution agrees: the label's control is the typed box.
    expect(labelStarting('Length').control).toBe(inputNamed('Length (mm)'));
  });
});

it('round-trips a scoped ORK edit as per-part finishes only', () => {
  const a = tube('A', { finish: 'rough' });
  const b = tube('B', { finish: 'smooth' });
  const outside: ComponentNode = { type: 'stage', id: 's2', children: [tube('C', { finish: 'mirror' })] };
  const before = treeOf(a, b);
  before.components.push(outside);
  const tree = updateSubtreeNodes(before, 's1', { finish: 'finishpolished' });
  const expected = treeOf({ ...a, finish: 'finishpolished' }, { ...b, finish: 'finishpolished' });
  expected.components.push(outside);
  expect(tree).toEqual(expected);

  const xml = exportOrk({ name: 'R', tree });
  expect(xml.match(/<finish>/g)).toHaveLength(3);
  const reopened = importOrk(xml).tree;
  expect(reopened).not.toHaveProperty('finish');
  expect(reopened.components.map((stage) => stage['finish'])).toEqual([undefined, undefined]);
  expect(reopened.components.flatMap((stage) => stage.children ?? []).map((part) => [part.name, part['finish']]))
    .toEqual([['A', 'finishpolished'], ['B', 'finishpolished'], ['C', 'mirror']]);
});

describe('PropertyPanel — a "default:" or "auto:" figure in metres', () => {
  const prefs = (p: Record<string, unknown>) =>
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify(p));

  /**
   * Audit 2026-09-22 (review of the fix): these placeholders were rounded to
   * three decimals in the DISPLAY unit, and the spinner reads its base back
   * out of the placeholder. In metres a pre-v0.103 rail button's kernel 9.7 mm
   * read "default: 0.01", and one ▴ committed 10.5 mm, not 9.7 + 0.5.
   */
  it("a rail button's kernel default reads 0.0097 m, and ▴ steps from 9.7 mm", () => {
    prefs({ units: { length: 'm' } });
    const rb = { id: 'rb', type: 'railbutton', name: 'rb' } as unknown as ComponentNode;
    show(treeOf(tube('A', { children: [rb] })), rb);
    expect(inputNamed('Outer diameter (m)').placeholder).toBe('default: 0.0097');
    click(spinner('Outer diameter (m)', 0));
    expect(patches.at(-1)!['outerDiameter']).toBeCloseTo(0.0102, 9);
  });

  it('uses the kernel body radius when a restored parent radius is nonfinite', () => {
    prefs({ units: { length: 'm' }, radiusMode: 'radius' });
    const tf = { id: 'tf', type: 'tubefinset', finCount: 5 } as ComponentNode;
    show(treeOf(tube('A', { outerRadius: Infinity, children: [tf] })), tf);
    expect(inputNamed('Outer radius (m)').placeholder).toBe('auto: 0.0171');
    click(spinner('Outer radius (m)', 1));
    const s = Math.sin(Math.PI / 5);
    expect(patches.at(-1)!['outerRadius']).toBeCloseTo(0.012 * s / (1 - s) - 0.0005, 7);
  });
  it("a tube-fin set's auto radius keeps its figures, and ▾ steps from the exact radius", () => {
    prefs({ units: { length: 'm' }, radiusMode: 'radius' });
    // Five tubes touching round a 20 mm-radius body: r = R·s / (1 − s), s = sin(π/5),
    // 28.52 mm — "auto: 0.029" at three decimals.
    const tf = { id: 'tf', type: 'tubefinset', name: 'tf', finCount: 5, length: 0.1,
      thickness: 0.0005 } as unknown as ComponentNode;
    show(treeOf(tube('A', { children: [tf] })), tf);
    const s = Math.sin(Math.PI / 5);
    const auto = 0.02 * s / (1 - s);
    expect(inputNamed('Outer radius (m)').placeholder).toBe('auto: 0.0285');
    click(spinner('Outer radius (m)', 1));
    expect(patches.at(-1)!['outerRadius']).toBeCloseTo(auto - 0.0005, 5);
  });

  it('the mass and CG overrides step from the computed figures, not their rounding', () => {
    // In kg a 4.5 g part's placeholder reads "0.004" and a 123.4 mm CG in m
    // reads "0.123"; ▴ committed 4.1 g and 124 mm. The CG also carries
    // digits beyond the stored-value display precision.
    prefs({ units: { length: 'm', mass: 'kg' } });
    const a = tube('A');
    show(treeOf(a), a, { ...infoOf(0.0045), cgX: 0.1234649 } as ComponentInfo);
    click(spinner('Mass override', 0));
    expect(patches.at(-1)!['overrideMass']).toBeCloseTo(0.0046, 9);
    click(spinner('CG override, from component top', 0));
    expect(patches.at(-1)!['overrideCGX']).toBeCloseTo(0.12446, 9);
  });

  it('Dec21:S3b-b10 retains the stored digits on focus for CG override and Position offset', () => {
    prefs({ units: { length: 'm' } });
    const fin: ComponentNode = { id: 'f', type: 'trapezoidfinset', overrideCGX: 0.0123456,
      position: { method: 'top', offset: 0.0234567 } };
    show(treeOf(tube('A', { children: [fin] })), fin);
    const cg = inputNamed('CG override, from component top');
    const offset = host.querySelector<HTMLInputElement>('input[type="text"][aria-label="Position offset"]')!;
    act(() => cg.focus());
    expect.soft(cg.value).toBe('0.0123456');
    act(() => offset.focus());
    expect(offset.value).toBe('0.0234567');
  });
});

describe('PropertyPanel — clearing a field', () => {
  /** Native setter + input event, after a real focus — a keystroke. */
  const typeInto = (el: HTMLInputElement, text: string) => {
    if (document.activeElement !== el) act(() => el.focus());
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  /**
   * Audit 2026-09-22: clearing a required dimension committed `undefined`, and
   * every layer then used its own hidden default — a body tube's length flew
   * 0.3 m in the kernel and drew 0 in 3D.
   */
  it('an emptied REQUIRED dimension commits nothing and reverts on blur', () => {
    const a = tube('A');
    show(treeOf(a), a, infoOf(0.05));
    const length = inputNamed('Length (mm)');
    typeInto(length, '');
    expect(patches, 'no length: undefined reached the design').toEqual([]);
    act(() => length.blur());
    expect(length.value).toBe('300');
  });

  it('an OPTIONAL field still clears to its blank state', () => {
    const chute = { id: 'c', type: 'parachute', name: 'c', diameter: 0.5, cd: 1.2 } as unknown as ComponentNode;
    show(treeOf(tube('A', { children: [chute] })), chute);
    typeInto(inputNamed('Drag coefficient (blank = auto)'), '');
    expect(patches).toEqual([{ cd: undefined }]);
  });

  it.each([
    ['parachute', 'cd', 'Drag coefficient (blank = auto)'],
    ['parachute', 'overrideMass', 'Mass override'],
    ['railbutton', 'overrideMass', 'Mass override'],
    ['railbutton', 'overrideCD', 'Drag coefficient (Cd) override'],
  ] as const)('clearing %s %s cannot restore a desktop catalogue value on save', (type, key, label) => {
    const opened = importOrk(`<openrocket version="1.10" creator="OpenRocket 24.12"><rocket><name>Linked</name>
      <subcomponents><stage><subcomponents><bodytube><length>0.3</length><radius>0.02</radius>
      <subcomponents><${type}><preset type="${type.toUpperCase()}" manufacturer="Maker" partno="Part" digest="desktop-digest"/>
      <cd>1.5</cd><overridemass>0.02</overridemass><overridecd>0.7</overridecd></${type}>
      </subcomponents></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`);
    const part = opened.tree.components[0]!.children![0]!.children![0]!;
    show(opened.tree, part);
    typeInto(inputNamed(label), '');
    expect(patches.at(-1)).toHaveProperty(key, undefined);
    Object.assign(part, patches.at(-1));
    const xml = exportOrk({ name: opened.name, tree: opened.tree });
    // Desktop rail-button presets set mass, but do not set Cd.
    const expectedDigest = type === 'railbutton' && key === 'overrideCD' ? 'desktop-digest' : '';
    expect(xml).toContain(`manufacturer="Maker" partno="Part" digest="${expectedDigest}"`);
  });
});

describe('PropertyPanel — an unset select shows what the design flies', () => {
  const selectNamed = (name: string): HTMLSelectElement =>
    host.querySelector<HTMLSelectElement>(`select[aria-label="${name}"]`)!;
  const pick = (el: HTMLSelectElement, value: string) => act(() => {
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });

  it('Dec21:A0930:35 shows Middle for an unset reference and keeps the tab front when choosing Front', () => {
    // Audit 2026-09-22: it showed "Front of fin" (options[0]) for a tab every
    // reader placed mid-fin, and choosing Front of fin fired no change.
    const fins = { id: 'f', type: 'trapezoidfinset', finCount: 3, rootChord: 0.05,
      tipChord: 0.03, sweep: 0.02, height: 0.03, thickness: 0.003,
      tabHeight: 0.005, tabLength: 0.02 } as unknown as ComponentNode;
    show(treeOf(tube('A', { children: [fins] })), fins);
    const method = selectNamed('Tab offset from');
    expect(method.value).toBe('middle');
    pick(method, 'top');
    expect(patches).toHaveLength(1);
    expect(patches[0]).toMatchObject({ tabOffsetMethod: 'top' });
    expect(Number.isFinite(patches[0]?.tabOffset)).toBe(true);
    const chord = finRootChord(fins);
    expect(finTabFront({ ...fins, ...patches[0] }, chord)).toBeCloseTo(finTabFront(fins, chord), 12);
  });

  it.each([
    ['freeform with an overhanging tip', { type: 'freeformfinset', points: [[0, 0], [0.02, 0.04], [0.09, 0.04], [0.06, 0], [0, 0]] }, 'bottom'],
    ['elliptical with an offset beyond the slider', { type: 'ellipticalfinset', rootChord: 0.25, tabOffsetMethod: 'top' }, 'bottom'],
    ['tab longer than the root', { tabLength: 0.09, tabOffsetMethod: 'bottom' }, 'middle'],
  ] as const)('Dec21:A0930:35 keeps the stated front for %s', (_label, fields, next) => {
    const fins: ComponentNode = { id: 'f', type: 'trapezoidfinset', rootChord: 0.05,
      tabHeight: 0.005, tabLength: 0.02, tabOffset: 0.01, ...fields };
    show(treeOf(tube('A', { children: [fins] })), fins);
    pick(selectNamed('Tab offset from'), next);
    expect(patches).toHaveLength(1);
    expect(patches[0]).toMatchObject({ tabOffsetMethod: next });
    expect(Number.isFinite(patches[0]?.tabOffset)).toBe(true);
    const chord = finRootChord(fins);
    expect(finTabFront({ ...fins, ...patches[0] }, chord)).toBeCloseTo(finTabFront(fins, chord), 12);
  });

  it('Dec21:A0930:35 changes the reference and the offset as one finished edit, so one Undo takes it back', () => {
    const fins: ComponentNode = { id: 'f', type: 'trapezoidfinset', rootChord: 0.05, tabHeight: 0.005, tabLength: 0.02 };
    const committed: object[] = [];
    show(treeOf(tube('A', { children: [fins] })), fins, undefined, { onCommitPatch: p => { committed.push(p); } });
    const before = patches.length;
    pick(selectNamed('Tab offset from'), 'top');
    expect(patches).toHaveLength(before);
    expect(committed).toEqual([{ tabOffsetMethod: 'top', tabOffset: expect.closeTo(0.015, 12) }]);
  });

  it.each([['length', { tabLength: 0 }], ['depth', { tabHeight: 0 }], ['either', { tabLength: 0, tabHeight: 0 }]] as const)('without a tab (no %s) only the reference changes', (_label, fields) => {
    const fins: ComponentNode = { id: 'f', type: 'trapezoidfinset', rootChord: 0.05, tabHeight: 0.005, tabLength: 0.02, ...fields };
    show(treeOf(tube('A', { children: [fins] })), fins);
    pick(selectNamed('Tab offset from'), 'top');
    expect(patches).toEqual([{ tabOffsetMethod: 'top' }]);
  });

  it('Dec21:A0930:35 disables a reference whose offset would exceed the typed field limit', () => {
    const fins: ComponentNode = { id: 'f', type: 'trapezoidfinset', rootChord: 0.05,
      tabLength: 0.02, tabHeight: 0.005, tabOffsetMethod: 'top', tabOffset: -MAX_DIMENSION_M };
    show(treeOf(tube('A', { children: [fins] })), fins);
    const method = selectNamed('Tab offset from');
    expect(method.value).toBe('top');
    expect(method.querySelector<HTMLOptionElement>('option[value="bottom"]')?.disabled).toBe(true);
    pick(method, 'bottom');
    expect(patches).toEqual([]);
  });

  it('a camera shroud with no end shapes shows half-round at both ends, as shroudEnds reads it', () => {
    const sh = { id: 'sh', type: 'fairing', length: 0.08, width: 0.025, height: 0.02 } as unknown as ComponentNode;
    show(treeOf(tube('A', { children: [sh] })), sh);
    expect(selectNamed('Fore end (toward the nose)').value).toBe('halfround');
    expect(selectNamed('Aft end (toward the tail)').value).toBe('halfround');
    // And a pre-v0.088 single shape reaches both ends.
    const old = { ...sh, fairingShape: 'box' } as unknown as ComponentNode;
    show(treeOf(tube('A', { children: [old] })), old);
    expect(selectNamed('Fore end (toward the nose)').value).toBe('box');
  });

  it('a transition with no shape shows Conical', () => {
    const tr = { id: 't', type: 'transition', length: 0.04, foreRadius: 0.012,
      aftRadius: 0.009, thickness: 0.002 } as unknown as ComponentNode;
    show(treeOf(tr), tr);
    expect(selectNamed('Shape').value).toBe('conical');
  });
});

describe('PropertyPanel — the export note belongs to one component', () => {
  it("a fin's failed-export note does not follow the selection to the next part", () => {
    // Audit 2026-09-22: the note was panel state, so it outlived its component.
    const fins = { id: 'f', type: 'freeformfinset', finCount: 3, thickness: 0.003,
      points: [[0, 0], [0.05, 0]] } as unknown as ComponentNode; // no outline to cut
    const nose = { id: 'n', type: 'nosecone', length: 0.07, aftRadius: 0.012,
      thickness: 0.002, shape: 'ogive' } as unknown as ComponentNode;
    const tree = treeOf(nose, tube('A', { children: [fins] }));
    show(tree, fins);
    const dxf = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('DXF'))!;
    click(dxf);
    // Every alert region's text: the regions stay mounted, empty, between messages.
    const note = () => [...host.querySelectorAll('[role="alert"]')].map((a) => a.textContent).join('');
    expect(note()).toMatch(/fin outline/);
    show(tree, nose);
    expect(note(), 'the fin warning under the nose cone').toBe('');
  });
});

/**
 * A node's type is file text (audit 2026-09-30): `FIELDS[node.type] ?? []`
 * read Object's constructor FUNCTION for a node typed `constructor` — `??`
 * lets a function through — and the panel threw on `.filter` the moment a
 * corrupt or hand-edited autosave's part was selected.
 */
describe('PropertyPanel — a part of a type the app does not know', () => {
  const inputs = () => [...host.querySelectorAll('.numfield input')].map((i) => i.getAttribute('aria-label'));
  it('shows what any unknown part shows rather than throwing — even typed after Object.prototype', () => {
    // An ordinary unknown type: no schema fields, the generic overrides only.
    const plain = { id: 'x', type: 'not-a-part', name: 'Odd part' } as unknown as ComponentNode;
    show(treeOf(tube('A', { children: [plain] })), plain);
    const generic = inputs();
    expect(generic.length).toBeGreaterThan(0);
    for (const type of ['constructor', 'toString', '__proto__']) {
      const odd = { id: 'x', type, name: 'Odd part' } as unknown as ComponentNode;
      expect(() => show(treeOf(tube('A', { children: [odd] })), odd), type).not.toThrow();
      expect(inputs(), type).toEqual(generic);
    }
  });
});

describe('PropertyPanel — sliders', () => {
  const sliderNamed = (name: string): HTMLInputElement =>
    host.querySelector<HTMLInputElement>(`input[type="range"][aria-label="${name}"]`)!;
  const pointer = (el: HTMLElement, type: string) => act(() => {
    el.dispatchEvent(new PointerEvent(type, { bubbles: true }));
  });
  /** What an arrow key does to a range input: a new value and an input event, no pointer. */
  const slideTo = (el: HTMLInputElement, v: number) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, String(v));
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });

  /**
   * Audit 2026-09-30 (ledger row 373, regressed): a tube saved with no
   * `length` flies at the kernel's 300 mm, and the Position slider read it as
   * 200 mm — its range, its snap window and the offset a drag resolves to.
   */
  it('the Position slider spans a no-length tube at the kernel\'s 300 mm', () => {
    const fins = { id: 'f', type: 'trapezoidfinset', name: 'f', finCount: 3, rootChord: 0.05,
      tipChord: 0.03, sweep: 0.02, height: 0.03, position: { method: 'bottom', offset: 0 } } as unknown as ComponentNode;
    const bare = tube('A', { children: [fins] });
    delete bare['length'];
    show(treeOf(bare), fins);
    expect(Number(sliderNamed('Position offset').max)).toBeCloseTo(300, 9);
    expect(Number(sliderNamed('Position offset').min)).toBeCloseTo(-300, 9);
  });

  /**
   * Audit 2026-09-22: the range a drag freezes (so the handle does not chase
   * its own updates) was released only on pointerup. A touch the browser
   * cancels — a scroll gesture taking over — never sends one, and the slider
   * stayed on the stale range until the next complete drag.
   */
  for (const release of ['pointercancel', 'lostpointercapture']) {
    it(`${release} releases a frozen range`, () => {
      const a = tube('A');
      show(treeOf(a), a);
      pointer(sliderNamed('Length (mm)'), 'pointerdown');
      pointer(sliderNamed('Length (mm)'), release);
      // A tube longer than the slider's 1000 mm: the live range grows to hold it.
      const long = tube('A', { length: 5 });
      show(treeOf(long), long);
      expect(sliderNamed('Length (mm)').max).toBe('5000');
    });
  }

  it('a unit switch mid-drag does not keep the old unit’s range', () => {
    // Frozen in mm (0-1000), then inches: 1000 on an inch slider is 25 m.
    function Switch() {
      const { editPrefs } = usePrefs();
      return (
        <button type="button" id="to-inches"
          onClick={() => editPrefs(latest => ({ ...latest, units: { ...latest.units, length: 'in' } }))}>in</button>
      );
    }
    const a = tube('A');
    act(() => root.render(
      <PrefsProvider>
        <Switch />
        <PropertyPanel tree={treeOf(a)} node={a} onPatch={(p) => patches.push(p)} />
      </PrefsProvider>,
    ));
    pointer(sliderNamed('Length (mm)'), 'pointerdown');
    click(host.querySelector<HTMLButtonElement>('#to-inches')!);
    expect(Number(sliderNamed('Length (in)').max)).toBeCloseTo(1000 / 25.4, 6);
  });

  /**
   * Audit 2026-09-22: the Position slider snaps to structural anchors (tube and
   * sibling ends) within 1.5 % of the parent's length — right for a drag, and a
   * trap for the keyboard: one arrow press moves 1 mm off an anchor, and the
   * snap put it straight back, so the slider stuck at every tube end.
   */
  it('arrow keys step the Position slider off an anchor; a drag still snaps', () => {
    const mount = { id: 'm', type: 'innertube', name: 'm', length: 0.07, outerRadius: 0.009,
      thickness: 0.0005, position: { method: 'top', offset: 0 } } as unknown as ComponentNode;
    const tree = treeOf(tube('A', { children: [mount] }));
    show(tree, mount);
    slideTo(sliderNamed('Position offset'), 1);
    expect((patches.at(-1)!['position'] as { offset: number }).offset).toBeCloseTo(0.001, 12);

    pointer(sliderNamed('Position offset'), 'pointerdown');
    slideTo(sliderNamed('Position offset'), 1);
    pointer(sliderNamed('Position offset'), 'pointerup');
    expect((patches.at(-1)!['position'] as { offset: number }).offset).toBe(0);
  });

  it.each([[999, 265, 1000], [-999, -1756, -1000]])(
    'Dec21:S5a-32 clamps from %s after snapping to an extreme sibling anchor at middle offset %s', (start, anchor, limit) => {
      const mount = { id: 'm', type: 'innertube', length: 0.07,
        position: { method: 'top', offset: start } } as ComponentNode;
      const sibling = { id: 'anchor', type: 'innertube', length: 10,
        position: { method: 'middle', offset: anchor } } as ComponentNode;
      const tree = treeOf(tube('A', { length: 1500, children: [mount, sibling] }));
      show(tree, mount);
      pointer(sliderNamed('Position offset'), 'pointerdown');
      slideTo(sliderNamed('Position offset'), Math.sign(start) * 999900);
      pointer(sliderNamed('Position offset'), 'pointerup');
      expect((patches.at(-1)!['position'] as { offset: number }).offset).toBe(limit);
    });

  it('S3a-2 names the fin population in override accessible names', () => {
    const fin = { id: 'fin', type: 'freeformfinset', finCount: 3, points: [[0, 0], [0.03, 0.04], [0.06, 0]] } as ComponentNode;
    show(treeOf(tube('A', { children: [fin] })), fin);
    expect(inputNamed('Mass override (all fins combined)')).not.toBeNull();
    expect(inputNamed('Drag coefficient (Cd) override — per fin')).not.toBeNull();
  });
});
