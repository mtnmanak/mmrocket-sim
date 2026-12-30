// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { engineTree, findNode } from '../tree/treeModel.js';
import { PropertyPanel } from './PropertyPanel.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';

/**
 * The "Use instead of everything inside" override flags (issue 2026-08-22a,
 * relabelled 2026-08-23 — the old "…and everything inside" read as though the
 * contents were being added in, when ticking makes them stop counting). The .ork
 * reader and writer always carried <overridesubcomponents*>, but nothing in
 * the UI could set it — so the thing users actually ask for, one Cd standing
 * for the whole rocket, was unreachable. It hangs off a STAGE most of the
 * time, because the stage is the component that contains everything.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let patches: Record<string, unknown>[];

const stage = (over: Record<string, unknown> = {}): ComponentNode => ({
  id: 's1',
  type: 'stage',
  name: 'Sustainer',
  ...over,
  children: [{ id: 'b1', type: 'bodytube', length: 0.3, outerRadius: 0.012, thickness: 0.0005 }],
} as unknown as ComponentNode);

const leaf: ComponentNode = {
  id: 'n1', type: 'nosecone', length: 0.1, aftRadius: 0.012, thickness: 0.002, shape: 'ogive',
  overrideCD: 0.4,
} as unknown as ComponentNode;

const treeOf = (node: ComponentNode): RocketTree => (node.type === 'stage'
  ? ({ name: 'R', components: [node] } as unknown as RocketTree)
  : ({ name: 'R', components: [{ id: 's1', type: 'stage', children: [node] }] } as unknown as RocketTree));

const mount = (node: ComponentNode) => act(() => root.render(
  <PrefsProvider>
    <PropertyPanel tree={treeOf(node)} node={node} onPatch={(p) => patches.push(p)} />
  </PrefsProvider>,
));

function mountEditable(initial: ComponentNode) {
  function Probe() {
    const [node, setNode] = useState(initial);
    return <PropertyPanel tree={treeOf(node)} node={node} onPatch={patch => {
      patches.push(patch);
      setNode(current => ({ ...current, ...patch }));
    }} />;
  }
  act(() => root.render(<PrefsProvider><Probe /></PrefsProvider>));
}

const subsBoxes = (): HTMLInputElement[] =>
  [...host.querySelectorAll('.override-subs input[type=checkbox]')] as HTMLInputElement[];

it.each([
  { outerRadius: 0, bodyRadius: 0.02, cd: 0.2, covered: false, warns: true },
  { outerRadius: 0, bodyRadius: 0.02, cd: 0, covered: false, warns: false },
  { outerRadius: 0, bodyRadius: 0.02, cd: 0.2, covered: true, warns: false },
  { outerRadius: undefined, bodyRadius: 0, cd: 0.2, covered: false, warns: true },
])('S13a-11-1 reports drag only from an effective Cd override on zero-radius tubes ($outerRadius, $bodyRadius, $cd, $covered)',
  ({ outerRadius, bodyRadius, cd, covered, warns }) => {
    const node: ComponentNode = { id: 'tube-fins', type: 'tubefinset', outerRadius, overrideCD: cd, length: 0.08 };
    const tree = treeOf({ ...stage(covered ? { overrideCD: 0.4, overrideSubcomponentsCD: true } : {}),
      children: [{ id: 'body', type: 'bodytube', outerRadius: bodyRadius, length: 0.4, children: [node] }] });
    act(() => root.render(<PrefsProvider><PropertyPanel tree={tree} node={node} onPatch={() => {}} /></PrefsProvider>));
    expect(host.textContent?.includes('The Cd override still applies once per tube at zero diameter')).toBe(warns);
  });

it('J6 says an internal-part Cd override does not affect flight', () => {
  mount({ id: 'inner', type: 'innertube', overrideCD: 1 });
  expect(host.textContent).toContain('does not affect flight');
  expect(host.textContent).toContain('outside part or stage');
});

it.each(['innertube', 'tubecoupler', 'centeringring', 'bulkhead', 'engineblock', 'masscomponent', 'parachute', 'streamer', 'shockcord'])(
  'S3a-b3 disables the ineffective %s Cd control and keeps the stored value', type => {
    const node = { id: 'internal', type, overrideCD: 1 } as ComponentNode;
    mount(node);
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Drag coefficient (Cd) override"]')!;
    expect(input.closest('fieldset')?.disabled).toBe(true);
    expect(input.value).toBe('1');
    expect(node['overrideCD']).toBe(1);
    expect(patches).toEqual([]);
  });

it('S3a-b3 r2 keeps internal Cd glossary help active and the subtree checkbox disabled', () => {
  mount({ id: 'inner', type: 'innertube', overrideCD: 1, children: [{ type: 'masscomponent', id: 'child' }] });
  const checkbox = boxFor('Cd');
  expect(checkbox.matches(':disabled')).toBe(true);
  const help = checkbox.closest('.field-label-help')!.querySelector<HTMLButtonElement>('button')!;
  expect(help).not.toBeNull();
  expect(help.matches(':disabled')).toBe(false);
  expect(help.closest('fieldset[disabled]')).toBeNull();
  expect(patches).toEqual([]);
});

it.each(['innertube', 'parachute'])('S3a-b3 r2 gives no ancestor Cd suppression caution for %s', type => {
  const node = { id: 'inner', type, overrideCD: 1 } as ComponentNode;
  const tree = treeOf({ ...stage({ overrideCD: 0.45, overrideSubcomponentsCD: true }), children: [node] });
  act(() => root.render(<PrefsProvider><PropertyPanel tree={tree} node={node} onPatch={p => patches.push(p)} /></PrefsProvider>));
  expect(host.textContent).toContain('does not affect flight');
  expect(host.querySelector('.override-suppressed')).toBeNull();
});

it('J6 shows effective rail-button dimensions for a sub-default total height', () => {
  mount({ id: 'button', type: 'railbutton', totalHeight: 0 });
  expect(host.textContent).toContain('The simulation uses');
  expect(host.textContent).toContain('4 mm');
});

const boxFor = (quantity: string): HTMLInputElement =>
  subsBoxes().find((b) => (b.getAttribute('aria-label') ?? '').includes(quantity))!;

// React's checkbox handling hangs off the CLICK event and dedupes against its
// own value tracker, so a hand-set `.checked` plus a synthetic change is
// ignored. el.click() toggles and dispatches the way a real click does.
const click = (el: HTMLInputElement) => act(() => { el.click(); });

it.each([
  [{ id: 'tube', type: 'bodytube', density: 680, materialName: 'Cardboard' }, 'Material density', '0'],
  [{ id: 'fins', type: 'trapezoidfinset', overrideCD: 0.4 }, 'Drag coefficient (Cd) override — per fin', '1e308'],
] as const)('refuses a %s numeric edit that cannot be flown as entered', (node, label, draft) => {
  mount(node as ComponentNode);
  const input = [...host.querySelectorAll<HTMLInputElement>('input')].find(i =>
    i.getAttribute('aria-label') === label || [...(i.labels ?? [])].some(l => l.textContent?.startsWith(label)))!;
  act(() => input.focus());
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, draft);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(input.getAttribute('aria-invalid')).toBe('true');
  expect(patches).toEqual([]);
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

describe('PropertyPanel — override "Use instead of everything inside" flags', () => {
  it('HF2 bounds a typed mass override before the tree callback', async () => {
    const { MAX_STATED_MASS_KG } = await import('../tree/schema.js');
    mount(stage());
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Mass override"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '1e103');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('blur', { bubbles: true }));
    });
    expect(patches.at(-1)?.['overrideMass']).toBe(MAX_STATED_MASS_KG);
  });
  it('a stage gets the full override block', () => {
    mount(stage());
    expect([...host.querySelectorAll('input')].map((i) => i.getAttribute('aria-label')))
      .toEqual(expect.arrayContaining([
        'Mass override', 'CG override, from component top', 'Drag coefficient (Cd) override',
      ]));
  });

  it('offers no flag until the override has a value', () => {
    mount(stage());
    expect(subsBoxes()).toHaveLength(0);
  });

  it('offers one flag per override that has a value', () => {
    mount(stage({ overrideCD: 0.45 }));
    expect(subsBoxes()).toHaveLength(1);
    expect(boxFor('Cd')).toBeTruthy();
    // The visible wording is the ruling, not a detail: "…and everything inside"
    // read as though the contents were being added in (owner, 2026-08-23).
    expect(boxFor('Cd').closest('label')!.textContent)
      .toContain('Use instead of everything inside');

    patches = [];
    mount(stage({ overrideCD: 0.45, overrideMass: 2, overrideCGX: 0.5 }));
    expect(subsBoxes()).toHaveLength(3);
  });

  it('ticking the Cd flag patches overrideSubcomponentsCD', () => {
    mount(stage({ overrideCD: 0.45 }));
    click(boxFor('Cd'));
    expect(patches).toEqual([{ overrideSubcomponentsCD: true }]);
  });

  it('says so when an ancestor is standing in for this component', () => {
    // A body tube inside a stage whose mass override covers everything.
    const tree = {
      name: 'R',
      components: [{
        id: 's1', type: 'stage', name: 'Sustainer',
        overrideMass: 2, overrideSubcomponentsMass: true,
        children: [{ id: 'b1', type: 'bodytube', length: 0.3, outerRadius: 0.012, thickness: 0.0005 }],
      }],
    } as unknown as RocketTree;
    const tube = (tree.components[0]!.children as ComponentNode[])[0]!;
    act(() => root.render(
      <PrefsProvider>
        <PropertyPanel tree={tree} node={tube} onPatch={(p) => patches.push(p)} />
      </PrefsProvider>,
    ));
    const note = host.querySelector('.override-suppressed');
    expect(note).toBeTruthy();
    expect(note!.textContent).toContain('Sustainer');
    expect(note!.textContent).toContain('mass');
    // It has to name the control the user must untick, by its shipped label.
    expect(note!.textContent).toContain('Use instead of everything inside');
    // Only the suppressed quantity says so — CG and Cd are unaffected.
    expect(host.querySelectorAll('.override-suppressed')).toHaveLength(1);
    // D7 §5, P01: it states the figure that flies in this field's place,
    // inside the field it qualifies.
    expect(note!.textContent).toContain('flying: its mass 2000 g');
    expect(note!.closest('.field')?.querySelector('input[aria-label="Mass override"]')).not.toBeNull();
  });

  it('S3d-g3 shows a hidden character in the name of the overriding part as a code', () => {
    // A body tube inside a stage whose mass override covers everything.
    const tree = {
      name: 'R',
      components: [{
        id: 's1', type: 'stage', name: 'Sus\u202Etainer',
        overrideMass: 2, overrideSubcomponentsMass: true,
        children: [{ id: 'b1', type: 'bodytube', length: 0.3, outerRadius: 0.012, thickness: 0.0005 }],
      }],
    } as unknown as RocketTree;
    const tube = (tree.components[0]!.children as ComponentNode[])[0]!;
    act(() => root.render(
      <PrefsProvider>
        <PropertyPanel tree={tree} node={tube} onPatch={(p) => patches.push(p)} />
      </PrefsProvider>,
    ));
    const note = host.querySelector('.override-suppressed');
    expect(note).toBeTruthy();
    expect(note!.textContent).toContain('Sus[U+202E]tainer');
    expect(note!.textContent).toContain('mass');
    // It has to name the control the user must untick, by its shipped label.
    expect(note!.textContent).toContain('Use instead of everything inside');
    // Only the suppressed quantity says so — CG and Cd are unaffected.
    expect(host.querySelectorAll('.override-suppressed')).toHaveLength(1);
    // D7 §5, P01: it states the figure that flies in this field's place,
    // inside the field it qualifies.
    expect(note!.textContent).toContain('flying: its mass 2000 g');
    expect(note!.closest('.field')?.querySelector('input[aria-label="Mass override"]')).not.toBeNull();
  });

  it('a bare subcomponents flag with no value suppresses nothing', () => {
    // A .ork can carry <overridesubcomponentsmass>true</overridesubcomponentsmass>
    // with no <overridemass>; the kernel needs BOTH to suppress, so we must too.
    const tree = {
      name: 'R',
      components: [{
        id: 's1', type: 'stage', name: 'Sustainer',
        overrideSubcomponentsMass: true,
        children: [{ id: 'b1', type: 'bodytube', length: 0.3, outerRadius: 0.012, thickness: 0.0005 }],
      }],
    } as unknown as RocketTree;
    const tube = (tree.components[0]!.children as ComponentNode[])[0]!;
    act(() => root.render(
      <PrefsProvider>
        <PropertyPanel tree={tree} node={tube} onPatch={(p) => patches.push(p)} />
      </PrefsProvider>,
    ));
    expect(host.querySelector('.override-suppressed')).toBeNull();
  });

  it('unticking clears the flag rather than storing false', () => {
    mount(stage({ overrideCD: 0.45, overrideSubcomponentsCD: true }));
    const box = boxFor('Cd');
    expect(box.checked).toBe(true);
    click(box);
    expect(patches).toEqual([{ overrideSubcomponentsCD: undefined }]);
  });

  it('hides the flag on a component with nothing inside it', () => {
    mount(leaf);
    expect(subsBoxes()).toHaveLength(0);
  });

  it('the container hint names Cd, not just mass, as the thing that ADDS', () => {
    // Measured 2026-08-23: on a stage / pod set / booster an unticked mass AND
    // an unticked Cd both add to what the contents compute (base 0.60236 + a
    // 1.0 Cd override = 1.60236), while an unticked CG moves nothing until a
    // mass override gives it something to position. The copy used to name only
    // mass, which is the gap the owner kept hitting.
    mount(stage({ overrideCD: 0.45 }));
    const hint = [...host.querySelectorAll('p.hint')]
      .map((p) => p.textContent ?? '')
      .find((t) => t.includes('stage, pod set or booster'));
    expect(hint).toBeTruthy();
    // Assert the three quantities are each accounted for, not one phrasing of
    // it — the wording was rewritten once already when "does nothing at all"
    // turned out to be wrong.
    expect(hint).toMatch(/\bCd\b/);
    expect(hint).toMatch(/\bmass\b/);
    expect(hint).toMatch(/\bCG\b/);
    expect(hint).toMatch(/\badds\b|\badded\b/);

    // And it stays container-only — a nose cone has geometry to replace.
    mount(leaf);
    expect([...host.querySelectorAll('p.hint')]
      .some((p) => (p.textContent ?? '').includes('stage, pod set or booster'))).toBe(false);
  });
});

/**
 * The stage CG override that "still doesn't do anything" (issues-2026-08-23b,
 * from the owner while checking the release blurb).
 *
 * It is not a blanket no-op. An unticked override on a container describes a
 * PHANTOM POINT MASS the container contributes: the mass override gives that
 * point its weight, the CG override its station. A CG with no mass beside it is
 * positioning zero kilograms, so nothing moves — measured and pinned in
 * orkEngine.test.ts. That is the one case where the user types a number, sees
 * nothing happen, and has nothing on screen to explain it.
 */
describe('PropertyPanel — a container CG override with nothing to position', () => {
  const warning = () => host.querySelector('.override-inert');

  it('warns when a stage CG is set unticked with no mass override', () => {
    mount(stage({ overrideCGX: 0.2 }));
    expect(warning()).not.toBeNull();
    expect(warning()!.textContent).toMatch(/no mass of its own/i);
    // D7 §5, P02: the note leads with whether the field applies, beside the CG field.
    expect(warning()!.textContent).toMatch(/^CG not applied: no mass\./);
    expect(warning()!.closest('.field')?.querySelector('input[aria-label="CG override, from component top"]')).not.toBeNull();
  });

  it('stops warning once a mass override gives it something to position', () => {
    mount(stage({ overrideCGX: 0.2, overrideMass: 1 }));
    expect(warning()).toBeNull();
  });

  it('stops warning once the box is ticked', () => {
    mount(stage({ overrideCGX: 0.2, overrideSubcomponentsCG: true }));
    expect(warning()).toBeNull();
  });

  it('offers a one-click fix that ticks the box', () => {
    mount(stage({ overrideCGX: 0.2 }));
    const fix = [...host.querySelectorAll('button')]
      .find((b) => /use instead of everything inside/i.test(b.textContent ?? ''))!;
    expect(fix).toBeTruthy();
    act(() => { fix.click(); });
    expect(patches).toContainEqual({ overrideSubcomponentsCG: true });
  });

  it('never warns on a component that has geometry of its own', () => {
    mount({
      id: 'b1', type: 'bodytube', length: 0.3, outerRadius: 0.012, thickness: 0.0005,
      overrideCGX: 0.2,
    } as unknown as ComponentNode);
    expect(warning()).toBeNull();
  });

  it('says nothing when no CG override is set at all', () => {
    mount(stage());
    expect(warning()).toBeNull();
  });

  it('describes the container rule as a point mass, and no longer as "does nothing at all"', () => {
    mount(stage({ overrideCGX: 0.2 }));
    const text = host.textContent ?? '';
    expect(text).toMatch(/point mass/i);
    expect(text).not.toMatch(/does nothing at all/i);
  });
});

/**
 * AUDIT ROW 522: a NaN or infinite value is not one the rocket flies — the
 * kernel is handed null for it and falls back — so the panel shows it as
 * absent: an empty box, no "Use instead of everything inside" flag and no
 * inert-CG note, where the typeof reads showed "NaN" and offered all three.
 */
describe('PropertyPanel — a non-finite value reads as absent (audit row 522)', () => {
  const values = () => [...host.querySelectorAll('input')].map((i) => (i as HTMLInputElement).value);

  it('shows the three overrides as empty, with no flag and no inert-CG note', () => {
    mount(stage({ overrideMass: NaN, overrideCGX: NaN, overrideCD: Infinity }));
    const byLabel = (label: string) =>
      (host.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement).value;
    expect(byLabel('Mass override')).toBe('');
    expect(byLabel('CG override, from component top')).toBe('');
    expect(byLabel('Drag coefficient (Cd) override')).toBe('');
    expect(subsBoxes()).toHaveLength(0);
    expect(host.querySelector('.override-inert')).toBeNull();
    expect(values().filter((v) => /NaN|Infinity/.test(v))).toEqual([]);
  });

  it('shows a NaN geometry field as an empty box, not "NaN"', () => {
    mount({
      id: 'b1', type: 'bodytube', length: NaN, outerRadius: 0.012, thickness: Infinity,
    } as unknown as ComponentNode);
    expect(values().filter((v) => /NaN|Infinity/.test(v))).toEqual([]);
    expect(host.textContent).not.toMatch(/NaN|Infinity/);
  });

  // Each case below renders the panel with the field NaN or infinite and with
  // it left out, and expects the two to read the same where the typeof test
  // made them differ.
  const tubeOf = (fields: Record<string, unknown>) => ({
    id: 'b1', type: 'bodytube', length: 0.3, outerRadius: 0.012, thickness: 0.0005, ...fields,
  } as unknown as ComponentNode);
  /** `id` rendered inside a body tube carrying `tube` and `kids`: mount() puts a node under a stage. */
  const mountInTube = (tube: Record<string, unknown>, kids: Record<string, unknown>[], id: string) => {
    const bt = { ...tubeOf({ outerRadius: 0.025, thickness: 0.001, ...tube }), children: kids } as unknown as ComponentNode;
    const tree = { name: 'R', components: [{ id: 's1', type: 'stage', children: [bt] }] } as unknown as RocketTree;
    const node = (kids.find((k) => k['id'] === id) ?? bt) as ComponentNode;
    act(() => root.render(
      <PrefsProvider>
        <PropertyPanel tree={tree} node={node} onPatch={(p) => patches.push(p)} />
      </PrefsProvider>,
    ));
  };
  const BAD = [NaN, Infinity];

  it('names a foreign material with no density beside a NaN one', () => {
    const option = (density: number | undefined) => {
      mount(tubeOf({ materialName: 'Unobtainium', density }));
      return host.querySelector('select[aria-label="Material"]')!.textContent;
    };
    expect(option(1200)).toContain('Unobtainium (1200 kg/m³)');
    for (const bad of BAD) expect(option(bad), String(bad)).toBe(option(undefined));
  });

  it('offers no inner-diameter box on a tube whose outer radius is NaN', () => {
    const idBox = (outerRadius: number | undefined) => {
      mount(tubeOf({ outerRadius }));
      return host.querySelector('input[aria-label="Inner diameter"]') !== null;
    };
    expect(idBox(0.012)).toBe(true);
    for (const bad of BAD) expect(idBox(bad), String(bad)).toBe(idBox(undefined));
  });

  it('still offers the fin snaps for a part whose angle is NaN', () => {
    const fins = { id: 'f1', type: 'trapezoidfinset', finCount: 3, rootChord: 0.05, tipChord: 0.03, height: 0.03 };
    const snaps = (angleOffset: number | undefined) => {
      mountInTube({}, [fins, { id: 'r1', type: 'railbutton', angleOffset }], 'r1');
      return [...host.querySelectorAll('button')].map((b) => b.title).filter((t) => t.includes('fin'));
    };
    expect(snaps(undefined)).toHaveLength(2);
    for (const bad of BAD) expect(snaps(bad), String(bad)).toEqual(snaps(undefined));
  });

  it('splits a camera shroud’s area the same way with a NaN width as with none', () => {
    const stats = (width: number | undefined) => {
      mountInTube({}, [{ id: 'c1', type: 'fairing', length: 0.08, width, height: 0.02 }], 'c1');
      return [...host.querySelectorAll('.comp-stats')].map((p) => p.textContent);
    };
    expect(stats(undefined).join(' ')).toMatch(/tube surface/);
    for (const bad of BAD) expect(stats(bad), String(bad)).toEqual(stats(undefined));
  });

  it('ranges the position slider over the default length inside a NaN-length tube', () => {
    const range = (length: number | undefined) => {
      mountInTube({ length }, [{ id: 'l1', type: 'launchlug', length: 0.05, outerRadius: 0.0022, thickness: 0.0003 }], 'l1');
      const slider = host.querySelector('input[type="range"][aria-label="Position offset"]')!;
      return [slider.getAttribute('min'), slider.getAttribute('max')];
    };
    expect(range(undefined).every((v) => Number.isFinite(Number(v)))).toBe(true);
    for (const bad of BAD) expect(range(bad), String(bad)).toEqual(range(undefined));
  });
});


it('S3a-2 hides inert shroud overrides and points to the effective Mass field', () => {
  mount({ type: 'fairing', id: 'shroud', mass: 0.03, overrideMass: 0.1, overrideCGX: 0.02, overrideCD: 0.5 } as ComponentNode);
  expect(host.querySelector('[aria-label="Mass override"]')).toBeNull();
  expect(host.querySelector('[aria-label="CG override, from component top"]')).toBeNull();
  expect(host.querySelector('[aria-label="Drag coefficient (Cd) override"]')).toBeNull();
  expect(host.textContent).toContain('Use the shroud’s Mass (as built) field');
  expect(host.textContent).toContain('do not reach the flight');
  // D7 §5, P05: the explanation links the control that does set the mass.
  const go = [...host.querySelectorAll('button')].find(b => b.textContent === 'Go to Mass (as built)')!;
  expect(go).toBeTruthy();
  act(() => go.click());
  expect(document.activeElement?.closest('.field')?.querySelector('label')?.textContent).toContain('Mass (as built)');
});

it('S3a-2 legacy shroud overrides do not replace engine values', () => {
  const fairing = { type: 'fairing', id: 'shroud', mass: 0.03 } as ComponentNode;
  const expected = findNode(engineTree(treeOf(fairing)), 'shroud')!;
  for (const patch of [{ overrideMass: 0.1 }, { overrideCGX: 0.02 }, { overrideCD: 0.5 }]) {
    const actual = findNode(engineTree(treeOf({ ...fairing, ...patch })), 'shroud')!;
    expect(actual['overrideMass']).toBeCloseTo(0.03, 12);
    expect(actual['overrideCGX']).toBeUndefined();
    expect(actual['overrideCD']).toBe(expected['overrideCD']);
  }
});

it.each(['overrideMass', 'overrideCGX', 'overrideCD'])('ROUND3 clears stored shroud %s, including zero', (key) => {
  const shroud = { type: 'fairing', id: 'shroud', mass: 0.03, [key]: 0,
    overrideSubcomponentsMass: true, overrideSubcomponentsCG: true, overrideSubcomponentsCD: true } as ComponentNode;
  mountEditable(shroud);
  const clear = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Clear stored overrides');
  expect(clear).toBeDefined();
  clear!.focus();
  act(() => { clear!.click(); });
  expect(patches).toEqual([{
    overrideMass: undefined, overrideCGX: undefined, overrideCD: undefined,
    overrideSubcomponentsMass: undefined, overrideSubcomponentsCG: undefined, overrideSubcomponentsCD: undefined,
  }]);
  expect(host.textContent).not.toContain('Clear stored overrides');
  expect(document.activeElement).toBe(host.querySelector('input[id$="-mass"]'));
});

it.each([
  ['component color', { type: 'bodytube', id: 'part', color: '#fff000' }, 'reset', '[aria-label="Component color"]'],
  ['CG scope', { type: 'stage', id: 'part', overrideCGX: 0.2 }, 'Use instead of everything inside', 'input[id$="-overrideCGX"]'],
] as const)('W4-r24 returns to the edited %s control', (_field, node, label, target) => {
  mountEditable(node as ComponentNode);
  const action = [...host.querySelectorAll('button')].find(b => b.textContent === label)!;
  action.focus();
  act(() => action.click());
  expect(action.isConnected).toBe(false);
  expect(document.activeElement).toBe(host.querySelector(target));
});
