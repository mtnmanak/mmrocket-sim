// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ComponentInfo, ComponentNode, RocketTree } from '@online-openrocket/engine';
import { PropertyPanel } from './PropertyPanel.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { FIELDS, MAX_DIMENSION_M, type EditorComponentType } from '../tree/schema.js';
import { makeNode } from '../tree/treeModel.js';

/**
 * A BLANK FIELD WHOSE BLANK FLIES ONE KNOWN VALUE STEPS FROM IT (seam review of
 * audit 2026-09-22). The audit made the spinner and the arrow keys inert on a
 * blank field with no figure behind it — an "auto" Cd, a "standard" time step, a
 * plugged delay — because seeding those from 0 replaced a computed value with a
 * hard zero. It is right there, and it is kept. But most blank fields on a part
 * the user has just added DO have a figure: a new fin set's cant flies 0, a new
 * parachute's lines fly 6, and a set saved with no count flies 3 fins. Those
 * went dead too, with no placeholder saying what blank meant — so the panel now
 * shows that figure and steps from it, exactly as it always has for a rail
 * button's kernel dimensions.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let patches: Record<string, unknown>[];

/** `node` where the panel would find it: under the stage, or inside a body tube. */
const treeFor = (node: ComponentNode): RocketTree => {
  const onStage = node.type === 'nosecone' || node.type === 'transition' || node.type === 'bodytube';
  const body = { id: 'b0', type: 'bodytube', length: 0.3, outerRadius: 0.02, thickness: 0.0005,
    children: onStage || node.type === 'stage' ? [] : [node] } as unknown as ComponentNode;
  const stage = node.type === 'stage'
    ? { ...node, children: [body] }
    : { id: 's0', type: 'stage', children: onStage ? [body, node] : [body] };
  return { name: 'R', components: [stage] } as unknown as RocketTree;
};

/** A built component's figures — what the mass and CG overrides step from. */
const INFO = { length: 0.1, mass: 0.01, sectionMass: 0.01, cgX: 0.05, positionX: 0 } as unknown as ComponentInfo;

const show = (node: ComponentNode) => act(() => root.render(
  <PrefsProvider>
    <PropertyPanel tree={treeFor(node)} node={node} info={INFO} onPatch={(p) => patches.push(p)} />
  </PrefsProvider>,
));

const inputStarting = (name: string): HTMLInputElement =>
  [...host.querySelectorAll<HTMLInputElement>('.numfield input')]
    .find((i) => (i.getAttribute('aria-label') ?? '').startsWith(name))!;
const spin = (input: HTMLInputElement, i: 0 | 1) => act(() => {
  (input.closest('.numfield')!.querySelectorAll('button')[i] as HTMLButtonElement).click();
});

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

describe('PropertyPanel — a blank that flies one known value', () => {
  it.each([false, true])('shows and steps from a tube-fin wall inherited from its body (auto radius %s)', automatic => {
    show({ type: 'tubefinset', id: 'tube-fin', ...(automatic ? {} : { outerRadius: 0.01 }) });
    const wall = inputStarting('Wall thickness');
    expect(wall.placeholder).toBe('auto: 0.5');
    expect(inputStarting('Inner diameter').value).not.toBe('');
    spin(wall, 0);
    expect(patches.at(-1)!['thickness']).toBeGreaterThan(0.0005);
  });
  it("a new fin set's blank cant shows 0 and steps from it, both ways", () => {
    show(makeNode('trapezoidfinset'));
    const cant = inputStarting('Cant angle');
    expect(cant.value).toBe('');
    expect(cant.placeholder).toBe('default: 0');
    spin(cant, 0);
    expect(patches.at(-1)!['cant']).toBeCloseTo(0.5 * Math.PI / 180, 9);
    spin(cant, 1);
    expect(patches.at(-1)!['cant']).toBeCloseTo(-0.5 * Math.PI / 180, 9);
  });

  it.each([['smooth', 20], [undefined, 60]] as const)(
    'steps a blank custom roughness from %s at %s µm', (finish, micrometres) => {
      show({ ...makeNode('bodytube'), finish });
      const roughness = inputStarting('Custom roughness');
      expect(roughness.value).toBe('');
      spin(roughness, 0);
      expect(patches.at(-1)?.['surfaceRoughness']).toBeCloseTo((micrometres + 1) * 1e-6, 12);
      spin(roughness, 1);
      expect(patches.at(-1)?.['surfaceRoughness']).toBeCloseTo((micrometres - 1) * 1e-6, 12);
    },
  );

  it("a new parachute's blank line count shows the 6 lines the kernel flies, and steps from them", () => {
    // ComponentFactory: p.setLineCount((int) dbl(node, "lineCount", 6)). Before
    // the audit ▴ seeded from 0 and committed ONE line; after it, nothing.
    show(makeNode('parachute'));
    const lines = inputStarting('Line count');
    expect(lines.placeholder).toBe('default: 6');
    spin(lines, 0);
    expect(patches.at(-1)).toEqual({ lineCount: 7 });
    spin(lines, 1);
    expect(patches.at(-1)).toEqual({ lineCount: 5 });
  });

  it('drops the notice about a limited roughness when Undo brings the old value back', () => {
    const part = { ...makeNode('bodytube' as never), surfaceRoughness: 100e-6 } as ComponentNode;
    show(part);
    const field = inputStarting('Custom roughness');
    act(() => {
      field.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '900');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => field.blur());
    const limited = Object.assign({}, part, ...patches) as ComponentNode;
    expect(limited['surfaceRoughness']).toBeCloseTo(500e-6, 12);
    show(limited);
    expect(host.textContent).toContain('Entered 900 µm. The app uses 500 µm instead.');
    show(part);
    expect(host.textContent).not.toContain('Entered 900 µm');
  });

  it('retires the roughness clamp receipt when the bore shrinks below the stored roughness limit', () => {
    const part = { ...makeNode('launchlug'), outerRadius: 0.004, thickness: 0.001 } as ComponentNode;
    show(part);
    const field = inputStarting('Custom roughness');
    act(() => {
      field.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '400');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => field.blur());
    const limited = Object.assign({}, part, ...patches) as ComponentNode;
    expect(limited.surfaceRoughness).toBeCloseTo(300e-6, 12);
    show(limited);
    expect(host.textContent).toContain('Entered 400 µm.');
    show({ ...limited, thickness: 0.002 });
    expect(host.textContent).not.toContain('Entered 400 µm.');
    expect(host.textContent).toContain('is not used');
    show({ ...limited, outerRadius: 0.005 });
    expect(host.textContent).toContain('Range 0 to 400 µm');
    expect(host.textContent).not.toContain('Entered 400 µm.');
  });

  it('a parachute saved with no canopy diameter shows the 0.3 m the kernel flies, and steps from it', () => {
    // ComponentFactory :426 dbl(node, "diameter", 0.3). The box was empty with
    // no placeholder and ▴ committed nothing, while the kernel flew 0.3 m and
    // recovery sizing ranked the chute at it (review of board Tier 1 row 31).
    const n = makeNode('parachute');
    delete n['diameter'];
    show(n);
    const d = inputStarting('Canopy diameter');
    expect(d.value).toBe('');
    expect(d.placeholder).toMatch(/^default: \S/);
    spin(d, 0);
    const up = patches.at(-1)!['diameter'] as number;
    expect(up).toBeGreaterThan(0.3);
    expect(up).toBeLessThan(0.32);
  });

  it('a fin set saved with no count steps from the fins it flies: 3, or 6 tubes', () => {
    // finCountDefault — the kernel constructors' own, and what every drawing uses.
    const legacy = (type: EditorComponentType) => {
      const n = makeNode(type);
      delete n['finCount'];
      return n;
    };
    show(legacy('trapezoidfinset'));
    expect(inputStarting('Fin count').placeholder).toBe('default: 3');
    spin(inputStarting('Fin count'), 0);
    expect(patches.at(-1)).toEqual({ finCount: 4 });
    act(() => root.unmount());
    root = createRoot(host);
    show(legacy('tubefinset'));
    spin(inputStarting('Fin count'), 1);
    expect(patches.at(-1)).toEqual({ finCount: 5 });
  });

  it('a blank with NO single figure behind it stays inert — the audit rule stands', () => {
    // An "auto" Cd is computed by the kernel; a density is the part type's
    // default material. Seeding either from a number would replace it.
    show(makeNode('parachute'));
    spin(inputStarting('Drag coefficient'), 0);
    show(makeNode('nosecone'));
    spin(inputStarting('Material density'), 0);
    expect(patches).toEqual([]);
  });

  /**
   * Every numeric box a newly added part shows blank, for every component type:
   * ▴ steps it unless blank has no one value. The list of those is the whole
   * exemption, each with the reason it has no number.
   */
  it('every blank field on a newly added part steps, bar the ones with no single value', () => {
    const NO_SINGLE_VALUE: Record<string, string> = {
      'Material density': "the kernel's default material for the part type",
      'Drag coefficient': 'computed by the kernel ("auto")',
      'Max motor length': '"no limit"',
      'Nozzle exit diameter': '"off"',
      'Cd on frontal area': 'from the drag class',
    };
    const dead: string[] = [];
    for (const type of Object.keys(FIELDS) as EditorComponentType[]) {
      const node = makeNode(type);
      show(node);
      for (const input of [...host.querySelectorAll<HTMLInputElement>('.numfield input')]) {
        const label = input.getAttribute('aria-label') ?? '';
        if (input.value !== '' || Object.keys(NO_SINGLE_VALUE).some((k) => label.startsWith(k))) continue;
        const before = patches.length;
        spin(input, 0);
        if (patches.length === before) dead.push(`${type}: ${label}`);
      }
      act(() => root.unmount());
      root = createRoot(host);
    }
    expect(dead).toEqual([]);
  });
});


describe('K15 shoulder wall hint', () => {
  const fields = [
    ['nosecone', 'shoulderThickness', 'shoulderLength', 'Shoulder thickness'],
    ['transition', 'foreShoulderThickness', 'foreShoulderLength', 'Fore shoulder thickness'],
    ['transition', 'aftShoulderThickness', 'aftShoulderLength', 'Aft shoulder thickness'],
  ] as const;
  for (const [type, key, lengthKey, label] of fields) {
    const field = () => inputStarting(label).closest('.field')!;
    const button = () => field().querySelector<HTMLButtonElement>('.hint button');
    it.each([undefined, 0])('offers the part wall for ' + label + ' = %s in one patch', (value) => {
      const node = { ...makeNode(type), thickness: 0.002, [lengthKey]: 0.02, [key]: value };
      show(node);
      expect(field().textContent).toContain('Blank flies as 0');
      // D7 §5, P04: a blank box shows the effective zero itself.
      if (value === undefined) expect(inputStarting(label).getAttribute('placeholder')).toBe('flies as 0');
      expect(document.getElementById(inputStarting(label).getAttribute('aria-describedby')!)?.textContent)
        .toContain('this shoulder weighs nothing');
      expect(button()!.textContent).toMatch(/Use 2(?:\.0+)? mm/);
      expect(patches).toEqual([]);
      act(() => button()!.click());
      expect(patches).toEqual([{ [key]: 0.002 }]);
      show({ ...node, ...patches[0] });
      expect(button()).toBeNull();
    });
    it('hides ' + label + ' hint for an existing wall, no shoulder, or a solid part', () => {
      const node = { ...makeNode(type), [lengthKey]: 0.02, [key]: undefined };
      for (const patch of [{ [key]: 0.001 }, { [lengthKey]: 0 }, { [lengthKey]: undefined }, { filled: true }]) {
        show({ ...node, ...patch });
        expect(field().textContent).not.toContain('Blank flies as 0');
      }
    });
    it('offers no zero wall button for ' + label, () => {
      show({ ...makeNode(type), [lengthKey]: 0.02, [key]: 0, thickness: 0 });
      expect(field().textContent).toContain('Blank flies as 0');
      expect(button()).toBeNull();
    });
    it('uses the normal field limit for ' + label, () => {
      show({ ...makeNode(type), [lengthKey]: 0.02, [key]: 0, thickness: MAX_DIMENSION_M * 2 });
      act(() => button()!.click());
      expect(patches).toEqual([{ [key]: MAX_DIMENSION_M }]);
    });
    it('uses the displayed units but commits SI for ' + label, () => {
      localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { length: 'in' } }));
      show({ ...makeNode(type), [lengthKey]: 0.02, [key]: 0, thickness: 0.00254 });
      expect(button()!.textContent).toMatch(/Use 0\.1(?:0+)? in/);
      act(() => button()!.click());
      expect(patches).toHaveLength(1);
      expect(patches[0]![key]).toBeCloseTo(0.00254, 9);
    });
  }
});
