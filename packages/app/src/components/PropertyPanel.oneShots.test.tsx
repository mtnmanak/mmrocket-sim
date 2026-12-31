// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { PropertyPanel } from './PropertyPanel.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { MAX_DIMENSION_M } from '../tree/schema.js';
import { sanitizeTree } from '../tree/sanitize.js';
import { componentLoop } from '../tree/solidMesh.js';

/**
 * The panel's one-shot geometry buttons, pinned from the OUTSIDE — what each
 * offers, what it says and what it writes — so the rules behind them can move
 * out of the component (audit 2026-09-22, extractions carried from 8 September:
 * rail-button auto-place, fin-tab and shoulder fit, the spill-hole ceiling)
 * with proof that nothing a user sees or gets moved with them.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PREFS_KEY = 'online-openrocket.prefs.v1';

it('shows and steps a finite automatic tube-fin radius under an overflowed body radius', () => {
  localStorage.setItem(PREFS_KEY, JSON.stringify({ radiusMode: 'radius' }));
  const node: ComponentNode = { type: 'tubefinset', id: 'tf', length: 0.08 };
  render(stageOf([{ type: 'bodytube', outerRadius: Infinity, length: 0.4, children: [node] }]), node);
  const label = [...host.querySelectorAll('label')].find(l => l.textContent?.startsWith('Outer radius'))!;
  const input = document.getElementById(label.htmlFor) as HTMLInputElement;
  expect(input.placeholder).not.toContain('Infinity');
  expect(input.placeholder).toContain('12');
  act(() => input.closest('.numfield')!.querySelector('button')!.click());
  expect(patches.at(-1)?.outerRadius).toBeGreaterThan(0);
  expect(Number.isFinite(patches.at(-1)?.outerRadius)).toBe(true);
});

it('shows and steps from the parent wall for a blank tube-fin thickness', () => {
  const node: ComponentNode = { type: 'tubefinset', id: 'tf', length: 0.08 };
  const tree = stageOf([{ type: 'bodytube', outerRadius: 0.025, length: 0.4, thickness: 0.0008, children: [node] }]);
  render(tree, node);
  const label = [...host.querySelectorAll('label')].find(l => l.textContent?.startsWith('Wall thickness'))!;
  const input = document.getElementById(label.htmlFor) as HTMLInputElement;
  expect(input.placeholder).toMatch(/0.8/);
  const up = input.closest('.numfield')!.querySelector('button')!;
  act(() => up.click());
  expect(patches.at(-1)!.thickness).toBeGreaterThan(0.0008);
});

let host: HTMLDivElement;
let root: Root;
let patches: Record<string, unknown>[];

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

const render = (tree: RocketTree, node: ComponentNode, extra: Record<string, unknown> = {}) => act(() => root.render(
  <PrefsProvider>
    <PropertyPanel tree={tree} node={node} {...extra}
      onPatch={(p) => patches.push(p as Record<string, unknown>)} />
  </PrefsProvider>,
));

const button = (label: RegExp) => [...host.querySelectorAll('button')]
  .find((b) => label.test(b.textContent ?? '')) ?? null;

it('A1025:89 explains why the fin-tab fit is unavailable for a clustered mount', () => {
  const fins: ComponentNode = { id: 'fins', type: 'trapezoidfinset', rootChord: 0.12, tipChord: 0.06 };
  const mount: ComponentNode = { id: 'mount', type: 'innertube', outerRadius: 0.01, length: 0.4, motorMount: true, cluster: 'double' };
  render(stageOf([{ type: 'bodytube', outerRadius: 0.03, length: 0.4, children: [fins, mount] }]), fins);
  const fit = button(/^Fit fin tab$/)!;
  expect(fit.disabled).toBe(true);
  expect(document.getElementById(fit.getAttribute('aria-describedby')!)?.textContent).toContain('clustered motor mount');
});

/** What a one-shot button offers: its hover text, whether it is live, and what one press writes. */
const press = (label: RegExp) => {
  const b = button(label);
  if (!b) return null;
  const before = patches.length;
  act(() => { b.click(); });
  return { title: b.title, disabled: b.disabled, patch: patches[before] ?? null };
};

const stageOf = (children: Record<string, unknown>[]): RocketTree => ({
  name: 'R',
  components: [{ id: 's1', type: 'stage', children }],
} as unknown as RocketTree);

it.each([
  [{ type: 'nosecone', id: 'part', shoulderLength: 0.02, thickness: 0.002 }, /^Use 2/],
  [{ type: 'fairing', id: 'part', mass: 0.03, overrideMass: 0 }, /^Clear stored overrides$/],
  [{ type: 'stage', id: 'part', overrideCGX: 0.2 }, /^Use instead of everything inside$/],
] as const)('round r2 gives the %j one-shot a standalone commit', (node, label) => {
  const standalone: Partial<ComponentNode>[] = [];
  const component = node as ComponentNode;
  const tree = node.type === 'stage' ? { components: [component] } : stageOf([node]);
  render(tree, component, { onCommitPatch: (patch: Partial<ComponentNode>) => standalone.push(patch) });
  const action = button(label);
  expect(action).not.toBeNull();
  act(() => action!.click());
  expect(patches).toEqual([]);
  expect(standalone).toHaveLength(1);
});

it('round r2 clears rail-button geometry in one standalone commit', () => {
  const node = { type: 'railbutton', id: 'part', screwHeight: 0.001 } as ComponentNode;
  const tree = stageOf([{ type: 'bodytube', length: 0.2, outerRadius: 0.025, children: [node] }]);
  const standalone: Partial<ComponentNode>[] = [];
  render(tree, node, { onCommitPatch: (patch: Partial<ComponentNode>) => standalone.push(patch) });
  const height = [...host.querySelectorAll<HTMLInputElement>('input')].find(el => el.getAttribute('aria-label')?.startsWith('Screw-head height'))!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(height, '');
    height.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(patches).toEqual([]);
  expect(standalone).toEqual([{ screwHeight: undefined }]);
});

const find = (tree: RocketTree, id: string): ComponentNode => {
  const walk = (ns: ComponentNode[]): ComponentNode | null => {
    for (const n of ns) {
      if (n.id === id) return n;
      const hit = walk(n.children ?? []);
      if (hit) return hit;
    }
    return null;
  };
  return walk(tree.components)!;
};

it('S4a-b1 names the known zero-clearance obstruction and keeps Estimate disabled', () => {
  const tree = stageOf([{ type: 'bodytube', id: 'body', length: 0.6, outerRadius: 0.03, children: [
    { type: 'innertube', id: 'mount', length: 0.3, outerRadius: 0.0145, motorMount: true, motorOverhang: 0.04 },
    { type: 'bulkhead', id: 'stop', name: 'Seated stop', length: 0.01, position: { method: 'top', offset: 0.635 } },
  ] }]);
  render(tree, find(tree, 'mount'));
  expect.soft(host.textContent).toContain('No motor room to Seated stop.');
  expect(press(/Estimate/)).toMatchObject({ disabled: true, patch: null });
});

describe('K15 transition shoulder thickness controls', () => {
  it.each(['fore', 'aft'])('W4-r24 focuses the %s shoulder field after taking the wall thickness', side => {
    const key = `${side}Shoulder`;
    const node: ComponentNode = { type: 'transition', id: 'tr', thickness: 0.002,
      [`${key}Length`]: 0.02, [`${key}Radius`]: 0.01 };
    function Probe() {
      const [current, setCurrent] = useState(node);
      return <PropertyPanel tree={stageOf([current])} node={current}
        onPatch={patch => setCurrent(previous => ({ ...previous, ...patch }))} />;
    }
    act(() => root.render(<PrefsProvider><Probe /></PrefsProvider>));
    const input = host.querySelector<HTMLInputElement>(`input[id$="-${key}Thickness"]`)!;
    const use = [...input.closest('.field')!.querySelectorAll('button')].find(b => b.textContent?.startsWith('Use '))!;
    use.focus();
    act(() => use.click());
    expect(use.isConnected).toBe(false);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('2');
  });

  it.each(['fore', 'aft'])('renders and edits the %s wall in mm with a zero default', (side) => {
    const tree = stageOf([{ type: 'transition', id: 'tr', length: 0.08, foreRadius: 0.025, aftRadius: 0.015 }]);
    render(tree, find(tree, 'tr'));
    const text = `${side === 'fore' ? 'Fore' : 'Aft'} shoulder thickness`;
    const label = [...host.querySelectorAll('label')].find((el) => el.textContent?.startsWith(text))!;
    expect(label).toBeDefined();
    const input = document.getElementById(label.htmlFor) as HTMLInputElement;
    expect(input.placeholder).toContain('0');
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })); });
    expect(patches.at(-1)![`${side}ShoulderThickness`]).toBeCloseTo(0.0001, 12);
  });
});

describe('📍 Auto-place rail buttons', () => {
  /** A 100 mm nose, then a 1 m tube carrying the button: the tube spans 100-1100 mm. */
  const rocket = (button: Record<string, unknown>) => stageOf([
    { id: 'n1', type: 'nosecone', shape: 'ogive', length: 0.1, aftRadius: 0.027 },
    { id: 'b1', type: 'bodytube', length: 1, outerRadius: 0.027, thickness: 0.001, children: [button] },
  ]);
  const RB = { id: 'rb', type: 'railbutton', outerDiameter: 0.0097, angleOffset: 0 };
  const place = (btn: Record<string, unknown>, rocketInfo: { length: number; cg: number }, positionX: number | null = 0.6) => {
    const tree = rocket(btn);
    render(tree, find(tree, 'rb'), {
      info: { length: 0, mass: 0.002, sectionMass: 0.002, cgX: 0, ...(positionX === null ? {} : { positionX }) },
      rocketInfo: { ...rocketInfo, mass: 0.1 },
    });
    return press(/Auto-place rail buttons/);
  };

  it('offers the pair across the CG and an inch off the tail, and says so', () => {
    const got = place({ ...RB, position: { method: 'middle', offset: 0 } }, { length: 1.1, cg: 0.55 });
    expect(got!.disabled).toBe(false);
    expect(got!.title).toBe('Places two buttons: forward one at the CG (550 mm [21.654 in] — the loaded CG when a motor is'
      + ' loaded), aft one 25.4 mm (1 in) from the aft end. Press again after the CG moves; typed values always win'
      + ' afterwards.');
    expect(got!.patch!['instanceCount']).toBe(2);
    expect(got!.patch!['instanceSeparation'] as number).toBeCloseTo(1.1 - 0.0254 - 0.55, 12);
    const pos = got!.patch!['position'] as { method: string; offset: number };
    expect(pos.method).toBe('middle');
    expect(pos.offset).toBeCloseTo(-0.05, 12);
  });

  it('a button with no position is placed on the middle method, where the kernel flies it', () => {
    // positionX 0.6: the kernel's station for a button with no position — the
    // tube's middle, RailButton's own default. Read as Top (until 2026-10-01),
    // the tube appeared to start at 0.6 m and the button was refused.
    const got = place({ ...RB }, { length: 1.1, cg: 0.55 }, 0.6);
    expect(got!.disabled).toBe(false);
    const pos = got!.patch!['position'] as { method: string; offset: number };
    expect(pos.method).toBe('middle');
    expect(pos.offset).toBeCloseTo(-0.05, 12);
  });

  it('with no kernel station it takes the tube to start at the nose tip', () => {
    const got = place({ ...RB, position: { method: 'top', offset: 0 } }, { length: 1.1, cg: 0.55 }, null);
    // 0-1000 mm, so the aft button's 1075 mm is off the end of it.
    expect(got!.disabled).toBe(true);
    expect(got!.title).toContain('this tube spans 0 mm [0 in]–1000 mm [39.37 in]');
    expect(got!.patch).toBeNull();
  });

  it('refuses a CG forward of this tube, and names both spans', () => {
    const got = place({ ...RB, position: { method: 'middle', offset: 0 } }, { length: 1.1, cg: 0.05 });
    expect(got!.disabled).toBe(true);
    expect(got!.title).toBe('The button pair does not fit this tube (they want 50 mm [1.969 in]–1074.6 mm [42.307 in] from the'
      + ' nose; this tube spans 100 mm [3.937 in]–1100 mm [43.307 in]). Move the rail button to the tube that spans the CG and the aft'
      + ' end, or place them by hand.');
  });

  it('refuses a CG within an inch of the tail: the two would collide', () => {
    const got = place({ ...RB, position: { method: 'middle', offset: 0 } }, { length: 1.1, cg: 1.06 });
    expect(got!.disabled).toBe(true);
    expect(got!.title).toContain('outside diameter');
  });

  it('the pair must be more than 20 mm apart', () => {
    // aftX = 1.0746: 19 mm of room is refused, 21 mm is offered.
    expect(place({ ...RB, position: { method: 'middle', offset: 0 } }, { length: 1.1, cg: 1.0556 })!.disabled)
      .toBe(true);
    expect(place({ ...RB, position: { method: 'middle', offset: 0 } }, { length: 1.1, cg: 1.0536 })!.disabled)
      .toBe(false);
  });

  it('S7b-b6 r2 explains the clearance refusal when a 30 mm button overlaps at 25 mm spacing', () => {
    const got = place({ ...RB, outerDiameter: 0.03 }, { length: 1.1, cg: 1.0496 });
    expect(got!.disabled).toBe(true);
    expect(got!.title).toContain('outside diameter');
  });

  it('is not offered without the rocket figures or the part figures', () => {
    const tree = rocket({ ...RB, position: { method: 'middle', offset: 0 } });
    render(tree, find(tree, 'rb'), { rocketInfo: { length: 1.1, mass: 0.1, cg: 0.55 } });
    expect(button(/Auto-place rail buttons/)).toBeNull();
    render(tree, find(tree, 'rb'), { info: { length: 0, mass: 0, sectionMass: 0, cgX: 0, positionX: 0.6 } });
    expect(button(/Auto-place rail buttons/)).toBeNull();
  });
});

describe('Fit tab to motor tube', () => {
  const FIN = {
    id: 'f1', type: 'trapezoidfinset', finCount: 3, rootChord: 0.1, tipChord: 0.05,
    sweep: 0.03, height: 0.06, thickness: 0.003, position: { method: 'bottom', offset: 0 },
  };
  const tube = (children: Record<string, unknown>[], extra: Record<string, unknown> = {}) => stageOf([
    { id: 'b1', type: 'bodytube', length: 0.5, outerRadius: 0.0508, thickness: 0.0015, children, ...extra },
  ]);
  it.each(['trapezoidfinset', 'ellipticalfinset', 'freeformfinset'])('S4a-b4 explains how an overhanging %s tab is cut and weighed', type => {
    const fin = { ...FIN, type, points: [[0, 0], [0.05, 0.06], [0.1, 0]] };
    const overhang = tube([{ ...fin, tabHeight: 0.010, tabLength: 0.040, tabOffset: 0.080, tabOffsetMethod: 'top' }]);
    render(overhang, find(overhang, 'f1'));
    expect(host.textContent).toContain('The calculated fin mass and centre of gravity still count the entered tab length (a mass or CG override replaces them).');
    const within = tube([{ ...fin, tabHeight: 0.010, tabLength: 0.020, tabOffset: 0.060, tabOffsetMethod: 'top' }]);
    render(within, find(within, 'f1'));
    expect(host.textContent).not.toContain('still count the entered tab length');
  });
  // At the aft end, alongside the fins: the fit reaches only a tube whose span
  // overlaps the fins' root (audit 2026-09-30 review).
  const MMT = {
    id: 'mmt', type: 'innertube', length: 0.3, outerRadius: 0.0286, thickness: 0.001,
    position: { method: 'bottom', offset: 0 }, motorMount: true,
  };
  const fit = (tree: RocketTree) => {
    render(tree, find(tree, 'f1'));
    return press(/Fit tab to (motor tube|inner tube|body wall)/);
  };

  it('reaches the motor tube: depth, a 60 % root-chord tab, centred', () => {
    const got = fit(tube([MMT, FIN]));
    expect(button(/^Fit tab to motor tube$/)).not.toBeNull();
    expect(got!.title).toBe('Set the estimated tab depth for the fitted tube (22.2 mm)');
    expect(got!.patch).toEqual({
      tabHeight: 0.0508 - 0.0286, tabLength: 0.1 * 0.6, tabOffsetMethod: 'middle', tabOffset: 0,
    });
  });

  it('W3-r19 labels a reachable ordinary inner tube and keeps its fitted depth', () => {
    const got = fit(tube([{ ...MMT, outerRadius: 0.01, motorMount: false }, FIN], { outerRadius: 0.025 }));
    expect.soft(button(/^Fit tab to inner tube$/)).not.toBeNull();
    expect.soft(button(/^Fit tab to motor tube$/)).toBeNull();
    expect(got!.title).toBe('Set the estimated tab depth for the fitted tube (15 mm)');
    expect(got!.patch!['tabHeight']).toBeCloseTo(0.015, 12);
  });

  it('with no motor tube, goes to the wall', () => {
    const got = fit(tube([FIN]));
    expect(button(/^Fit tab to body wall$/)).not.toBeNull();
    expect(got!.title).toBe('No reachable tube at the tab. Set tab depth to the body tube wall (1.5 mm)');
    expect(got!.patch!['tabHeight']).toBe(0.0015);
  });

  it('with no motor tube and no wall stated, takes the kernel wall of 0.3 mm', () => {
    const tree = tube([FIN]);
    delete (tree.components[0]!.children![0]! as Record<string, unknown>)['thickness'];
    const got = fit(tree)!;
    expect(got.patch!['tabHeight']).toBeCloseTo(0.0003, 12);
    expect(got.title).toBe('No reachable tube at the tab. Set tab depth to the body tube wall (0.3 mm)');
  });

  it('keeps a tab offset method already chosen, and a tab length already set', () => {
    const got = fit(tube([MMT, { ...FIN, tabLength: 0.04, tabOffsetMethod: 'top', tabOffset: 0.01 }]));
    expect(got!.patch).toEqual({ tabHeight: 0.0508 - 0.0286 });
  });

  it('takes an inner tube alongside the fins that states a radius', () => {
    const got = fit(tube([{ ...MMT, id: 'x', outerRadius: undefined }, { ...MMT, outerRadius: 0.019 }, FIN]));
    expect(got!.patch!['tabHeight']).toBeCloseTo(0.0508 - 0.019, 15);
  });

  it('reaches the motor tube beside the fins, not a forward tube listed first', () => {
    // A payload tube at the front of the airframe, listed before the mount: the
    // fit took it (41.3 mm, through the mount) until the 2026-09-30 review.
    const payload = {
      id: 'pl', type: 'innertube', length: 0.1, outerRadius: 0.0095, thickness: 0.0005,
      position: { method: 'top', offset: 0 },
    };
    const got = fit(tube([payload, MMT, FIN]));
    expect(got!.title).toBe('Set the estimated tab depth for the fitted tube (22.2 mm)');
    expect(got!.patch!['tabHeight']).toBeCloseTo(0.0508 - 0.0286, 15);
  });

  it('is not offered where there is no depth to fill, or no tube to fill it in', () => {
    expect(fit(tube([{ ...MMT, outerRadius: 0.0508 }, FIN]))).toBeNull(); // mount as wide as the tube
    expect(fit(stageOf([
      { id: 't1', type: 'transition', length: 0.1, foreRadius: 0.03, aftRadius: 0.02, children: [FIN] },
    ]))).toBeNull();
    expect(fit(tube([FIN], { outerRadius: undefined }))?.patch?.['tabHeight']).toBeCloseTo(0.0015, 12);
  });

  it('is not offered on a solid tube, which has no wall to pass through or motor tube inside', () => {
    // As on a nose cone or transition. It offered the stated 1.5 mm wall, and
    // with a mount listed inside the solid tube, the 22.2 mm to that mount.
    expect(fit(tube([FIN], { filled: true }))).toBeNull();
    expect(fit(tube([MMT, FIN], { filled: true }))).toBeNull();
  });

  it('prints the depth in the length unit chosen', () => {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ units: { length: 'in' } }));
    expect(fit(tube([MMT, FIN]))!.title).toBe('Set the estimated tab depth for the fitted tube (0.874016 in)');
  });

  it.each(['trapezoidfinset', 'ellipticalfinset', 'freeformfinset'])(
    'bounds every new %s tab dimension before writing it', (type) => {
      const tree = tube([{ ...FIN, type, rootChord: MAX_DIMENSION_M * 3,
        points: [[0, 0], [0, 0.1], [MAX_DIMENSION_M * 3, 0]],
      }], { thickness: MAX_DIMENSION_M * 2 });
      const got = fit(tree)!;
      expect(got.patch).toMatchObject({ tabHeight: MAX_DIMENSION_M, tabLength: MAX_DIMENSION_M });
      expect(got.title).toContain(`${MAX_DIMENSION_M * 1000} mm`);
      const written = stageOf([{ ...FIN, ...got.patch }]);
      const notes: string[] = [];
      expect(sanitizeTree(written, notes)).toBe(written);
      expect(notes).toEqual([]);
    },
  );

  it('does not write a negative root-derived tab length', () => {
    expect(fit(tube([{ ...FIN, rootChord: -0.1 }]))).toBeNull();
  });
});

it.each([
  { part: { type: 'nosecone', aftRadius: 0.02, shoulderRadius: 0.03, shoulderLength: 0.01, shoulderThickness: 0.001 }, label: 'Shoulder' },
  { part: { type: 'nosecone', flipped: true, aftRadius: 0.02, shoulderRadius: 0.03, shoulderLength: 0.01, shoulderThickness: 0.001 }, label: 'Shoulder' },
  { part: { type: 'transition', foreRadius: 0.02, aftRadius: 0.04, foreShoulderRadius: 0.03, foreShoulderLength: 0.01,
    foreShoulderThickness: 0.001, aftShoulderRadius: 0.04, aftShoulderLength: 0.01 }, label: 'Fore shoulder' },
  { part: { type: 'transition', foreRadius: 0.04, aftRadius: 0.02, aftShoulderRadius: 0.03, aftShoulderLength: 0.01,
    aftShoulderThickness: 0.001, foreShoulderRadius: 0.03, foreShoulderLength: 0.01 }, label: 'Aft shoulder' },
])('S5-12 discloses the $label size used for $part.type without changing the entered size', ({ part, label }) => {
  const tree = stageOf([{ ...part, id: 'oversize', length: 0.1, thickness: 0.001 }]);
  render(tree, find(tree, 'oversize'));
  const field = [...host.querySelectorAll('label')].find(el => el.textContent?.startsWith(`${label} diameter`))!;
  const input = field.control as HTMLInputElement;
  const notice = document.getElementById(input.getAttribute('aria-describedby') ?? '');
  expect.soft(notice?.textContent).toContain('The simulation uses a 40 mm diameter to calculate this shoulder’s mass and balance.');
  expect.soft(notice?.textContent).toContain('The STL for printing export uses the same limit.');
  expect(input.value).toBe('60');
  expect(patches).toEqual([]);
  expect(host.textContent?.match(/to calculate this shoulder’s mass and balance/g)).toHaveLength(1);
});

it('S5-12 names the neighbour\'s size as the limit on an automatic transition end', () => {
  const tree = stageOf([
    { id: 'sleeve', type: 'bodytube', length: 0.2, outerRadius: 0.02 },
    { id: 'transition', type: 'transition', length: 0.1, foreShoulderRadius: 0.03, foreShoulderLength: 0.01, foreShoulderThickness: 0.001 },
  ]);
  render(tree, find(tree, 'transition'));
  expect.soft(host.textContent).toContain('The simulation uses a 40 mm diameter to calculate this shoulder’s mass and balance.');
  expect(host.textContent).toContain('The STL for printing export uses the same limit.');
});

it('S5-12 uses the clipped power transition profile when disclosing a shoulder limit', () => {
  const tree = stageOf([{
    id: 'flare', type: 'transition', length: 0.1, shape: 'power', shapeParameter: 0, clipped: true,
    foreRadius: 0.015, aftRadius: 0.04, thickness: 0.001,
    foreShoulderRadius: 0.03, foreShoulderLength: 0.01, foreShoulderThickness: 0.001,
  }]);
  const part = find(tree, 'flare');
  const shoulderRadii = componentLoop(part, {})!.loop.filter(([x]) => x < 0).map(([, r]) => r);
  expect(Math.max(...shoulderRadii)).toBeCloseTo(0.03, 12);
  render(tree, part);
  const notice = host.querySelector('[id$="foreShoulderRadius-shoulder-limit"]')?.textContent;
  expect(notice).toContain('The simulation uses a 30 mm diameter');
  expect(notice).toContain('The STL for printing export keeps the entered shoulder size.');
  expect(patches).toEqual([]);
});

it.each(['power', 'ellipsoid'])('W4I post-cap shows no limit for a %s transition shoulder that fits its end', shape => {
  const tree = stageOf([{
    id: 'flare', type: 'transition', length: 0.1, shape, shapeParameter: 0.5, clipped: true,
    foreRadius: 0.015, aftRadius: 0.04, thickness: 0.001,
    foreShoulderRadius: 0.015, foreShoulderLength: 0.01, foreShoulderThickness: 0.001,
  }]);
  render(tree, find(tree, 'flare'));
  expect(host.querySelector('[id$="foreShoulderRadius-shoulder-limit"]')).toBeNull();
});

it.each([
  { type: 'nosecone', aftRadius: 0.02, shoulderRadius: 0.03, shoulderLength: 0.01, shoulderThickness: 0 },
  { type: 'transition', foreRadius: 0.02, foreShoulderRadius: 0.03, foreShoulderLength: 0.01, foreShoulderThickness: 0,
    aftRadius: 0.02, aftShoulderRadius: 0.03, aftShoulderLength: 0.01, aftShoulderThickness: 0.001 },
])('S5-12 tells which oversized $type shoulders the printable STL omits', part => {
  const tree = stageOf([{ ...part, id: 'oversize', length: 0.1, thickness: 0.001 }]);
  render(tree, find(tree, 'oversize'));
  const notice = (key: string) => host.querySelector(`[id$="${key}-shoulder-limit"]`)?.textContent;
  expect(notice(part.type === 'nosecone' ? 'shoulderRadius' : 'foreShoulderRadius'))
    .toContain('The STL for printing export leaves out this shoulder.');
  if (part.type === 'transition') {
    expect(notice('aftShoulderRadius')).toContain('The STL for printing export uses the same limit.');
  }
});

it('S5-12 names the shoulder when only STL for printing limits its size and the simulation does not weigh it', () => {
  const tree = stageOf([
    { id: 'sleeve', type: 'bodytube', length: 0.2, outerRadius: 0.015 },
    { id: 'transition', type: 'transition', length: 0.1, foreShoulderRadius: 0.02, foreShoulderLength: 0.001, foreShoulderThickness: 0.001 },
  ]);
  render(tree, find(tree, 'transition'));
  const notice = host.querySelector('[id$="foreShoulderRadius-shoulder-limit"]')?.textContent;
  expect(notice).toContain('The STL for printing export limits the shoulder’s diameter to 30 mm.');
  expect(notice).not.toContain('The simulation uses');
});

it.each([
  { length: 0, wall: 0.001, usesFlightRadius: true },
  { length: 0.001, wall: 0.001, usesFlightRadius: false },
  { length: 0.001001, wall: 0.001, usesFlightRadius: true },
  { length: 0.001001, wall: 0, usesFlightRadius: false },
])('W4-r23 discloses simulation use separately from STL at $length m with a $wall m wall', ({ length, wall, usesFlightRadius }) => {
  const tree = stageOf([{ id: 't', type: 'transition', length: 0.1, thickness: 0.001,
    foreRadius: 0.02, foreShoulderRadius: 0.03, foreShoulderLength: length, foreShoulderThickness: wall,
    foreShoulderCapped: true, aftRadius: 0.02,
    aftShoulderLength: length === 0 ? 0.01 : 0, aftShoulderRadius: 0.015, aftShoulderThickness: 0.001 }]);
  render(tree, find(tree, 't'));
  const notice = host.querySelector('[id$="foreShoulderRadius-shoulder-limit"]')?.textContent ?? '';
  expect(notice.includes('The simulation uses')).toBe(usesFlightRadius);
  expect(notice).toContain(length === 0 ? 'The STL for printing export leaves out this shoulder.' : 'The STL for printing export');
});

it.each([[true, 0.001, true], [false, 0.001, false], [true, 0.005, false]] as const)(
  'Dec21:PV1-2 discloses a zero-length shoulder cap only when it adds mass (capped=%s, wall=%s)', (capped, wall, show) => {
  const tree = stageOf([{ id: 't', type: 'transition', length: 0.1, thickness: 0.001,
    foreRadius: 0.02, foreShoulderLength: 0.01, foreShoulderRadius: 0.015, foreShoulderThickness: 0.001,
    aftRadius: 0.004, aftShoulderRadius: 0.006, aftShoulderLength: 0, aftShoulderThickness: wall, aftShoulderCapped: capped }]);
  render(tree, find(tree, 't'));
  const notice = host.querySelector('[id$="aftShoulderRadius-shoulder-limit"]');
  if (show) {
    const text = notice?.textContent ?? '';
    expect(text).toContain('8 mm diameter to calculate this shoulder’s mass and balance');
    expect(text).toContain('The STL for printing export leaves out this shoulder.');
  } else {
    expect(notice).toBeNull();
  }
});

it.each([
  { type: 'protuberance', width: 0.02, height: 0.01, cdFrontal: 0.5 },
  { type: 'fairing', width: 0.02, height: 0.01, length: 0.05 },
])('Dec21:S3a-b5 gives the rocket-wide $type CD across enclosing copies', props => {
  const part = { id: 'drag', ...props } as ComponentNode;
  const body = { type: 'bodytube', length: 0.3, outerRadius: 0.03, children: [part] };
  const show = (count: number) => {
    render(stageOf([{ type: 'bodytube', length: 0.5, outerRadius: 0.03, children: [
      { id: 'pod', type: 'podset', instanceCount: count, children: [body] },
    ] }]), part);
    return [...host.querySelectorAll('.comp-stats')].find(el => el.textContent?.includes('rocket’s CD'))!;
  };
  const one = Number(show(1).querySelector('strong')!.textContent);
  expect(one).toBeGreaterThan(0);
  const both = show(2);
  expect(Number(both.querySelector('strong')!.textContent)).toBeCloseTo(2 * one, 4);
  expect(both.textContent).toContain('in all, 2 copies');
});

it('S5-12 ignores inch round-trip residue at the shoulder size limit', () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { length: 'in' } }));
  const tree = stageOf([{
    id: 'nose', type: 'nosecone', aftRadius: 0.025, shoulderRadius: 0.025000000000027, shoulderLength: 0.01, shoulderThickness: 0.001,
  }]);
  render(tree, find(tree, 'nose'));
  const field = [...host.querySelectorAll('label')].find(el => el.textContent?.startsWith('Shoulder diameter'))!;
  expect((field.control as HTMLInputElement).value).toBe('1.969');
  expect(host.querySelector('[id$="shoulderRadius-shoulder-limit"]')).toBeNull();
});

describe('Fit shoulder to tube ⌀', () => {
  const NOSE = { id: 'n1', type: 'nosecone', shape: 'ogive', length: 0.1, aftRadius: 0.027 };
  const fit = (tree: RocketTree, id = 'n1') => {
    render(tree, find(tree, id));
    return press(/Fit shoulder to tube/);
  };

  it('sets the shoulder to the next tube\'s inner radius, and says so as a diameter', () => {
    const got = fit(stageOf([NOSE, { id: 'b1', type: 'bodytube', length: 0.5, outerRadius: 0.027, thickness: 0.001 }]));
    expect(got!.title).toBe('Set the shoulder to the adjacent tube\'s inner diameter (52 mm)');
    expect(got!.patch).toEqual({ shoulderRadius: 0.027 - 0.001 });
  });

  it('withholds the fit when a transition sits between the nose and the body tube', () => {
    const got = fit(stageOf([
      { id: 'b0', type: 'bodytube', length: 0.5, outerRadius: 0.05, thickness: 0.002 },
      NOSE,
      { id: 't1', type: 'transition', length: 0.05, foreRadius: 0.027, aftRadius: 0.03 },
      { id: 'b1', type: 'bodytube', length: 0.5, outerRadius: 0.03, thickness: 0.0015 },
    ]));
    expect(got).toBeNull();
  });

  it('a tube with no wall stated uses the kernel wall of 0.3 mm', () => {
    const got = fit(stageOf([NOSE, { id: 'b1', type: 'bodytube', length: 0.5, outerRadius: 0.027 }]));
    expect(got!.patch!['shoulderRadius']).toBeCloseTo(0.0267, 12);
    expect(got!.title).toBe('Set the shoulder to the adjacent tube\'s inner diameter (53.4 mm)');
  });

  it('reads as a radius where the preference is radii', () => {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ radiusMode: 'radius' }));
    const got = fit(stageOf([NOSE, { id: 'b1', type: 'bodytube', length: 0.5, outerRadius: 0.027, thickness: 0.001 }]));
    expect(got!.title).toBe('Set the shoulder to the adjacent tube\'s inner radius (26 mm)');
    expect(got!.patch).toEqual({ shoulderRadius: 0.027 - 0.001 });
  });

  it('is not offered with no body tube, and fits the kernel radius when omitted', () => {
    expect(fit(stageOf([NOSE]))).toBeNull();
    expect(fit(stageOf([NOSE, { id: 'b1', type: 'bodytube', length: 0.5 }]))?.patch?.['shoulderRadius'])
      .toBeCloseTo(0.0117, 12);
  });

  it('refuses a solid tube and says why: it has no bore to fit', () => {
    // The rail-button idiom: the button stays, greyed, with the reason. It
    // fitted the shoulder to the wall the solid tube states (52 mm diameter here).
    const refused = {
      title: 'The adjacent tube is solid (filled), so it has no bore for a shoulder to fit into.',
      disabled: true, patch: null,
    };
    const solid = { id: 'b1', type: 'bodytube', length: 0.5, outerRadius: 0.027, thickness: 0.001, filled: true };
    expect(fit(stageOf([NOSE, solid]))).toEqual(refused);
    // The .ork reader's solid tube states no wall; it fitted the full radius.
    expect(fit(stageOf([NOSE, { ...solid, thickness: undefined }]))).toEqual(refused);
  });

  it.each([
    { outerRadius: 0.027, thickness: 0.04, radius: 0 },
    { outerRadius: 0.027, thickness: 0.027, radius: 0 },
    { outerRadius: MAX_DIMENSION_M * 2, thickness: 0, radius: MAX_DIMENSION_M },
  ])('bounds the fitted shoulder at $radius m and reports what it writes', ({ outerRadius, thickness, radius }) => {
    const got = fit(stageOf([NOSE, { id: 'b1', type: 'bodytube', length: 0.5, outerRadius, thickness }]))!;
    expect(got.patch).toEqual({ shoulderRadius: radius });
    expect(got.title).toContain(`(${radius * 2000} mm)`);
    const written = stageOf([{ ...NOSE, ...got.patch }]);
    const notes: string[] = [];
    expect(sanitizeTree(written, notes)).toBe(written);
    expect(notes).toEqual([]);
  });
});

describe('the spill-hole ceiling is the flown one', () => {
  const chute = (extra: Record<string, unknown>) => stageOf([
    { id: 'b1', type: 'bodytube', length: 0.5, outerRadius: 0.027, thickness: 0.001, children: [
      { id: 'p1', type: 'parachute', cd: 0.8, spillHoleDiameter: 0.02, ...extra },
    ] },
  ]);
  const sliderMax = (tree: RocketTree) => {
    render(tree, find(tree, 'p1'));
    const s = [...host.querySelectorAll('input[type="range"]')]
      .find((el) => (el.getAttribute('aria-label') ?? '').startsWith('Spill hole')) as HTMLInputElement;
    return Number(s.max);
  };

  it('0.95 of the canopy (mm)', () => expect(sliderMax(chute({ diameter: 0.1 }))).toBeCloseTo(95, 9));
  it('a canopy with no stated diameter: 0.95 of the 0.3 m the kernel is handed', () => {
    expect(sliderMax(chute({}))).toBeCloseTo(285, 9);
  });
  it('a canopy stated as 0: no ceiling below the field\'s own 500 mm', () => {
    expect(sliderMax(chute({ diameter: 0 }))).toBeCloseTo(500, 9);
  });
});

it('S3a-7: shrinking a canopy caps its existing vent in the same patch', () => {
  const tree = stageOf([{ id: 'p1', type: 'parachute', diameter: 0.3, spillHoleDiameter: 0.2 }]);
  render(tree, find(tree, 'p1'));
  const input = [...host.querySelectorAll('label')].find((l) => l.textContent?.startsWith('Canopy diameter'))!.control as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '100');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(patches).toHaveLength(1);
  expect(patches[0]?.['diameter']).toBeCloseTo(0.1, 9);
  expect(patches[0]?.['spillHoleDiameter']).toBeCloseTo(0.095, 9);
});


it.each(['m', 'in'])('keeps disabled rail-button placement beyond the shown tube span (%s)', unit => {
  localStorage.setItem(PREFS_KEY, JSON.stringify({ units: { length: unit } }));
  const rb = { id: 'rb', type: 'railbutton' as const, position: { method: 'top' as const, offset: 0 } };
  const tree = stageOf([
    { id: 'front', type: 'bodytube', length: 0.3556, outerRadius: 0.025 },
    { id: 'aft', type: 'bodytube', length: 0.254, outerRadius: 0.025, children: [rb] },
  ]);
  render(tree, rb, {
    info: { length: 0, mass: 0.002, sectionMass: 0.002, cgX: 0, positionX: 0.3556 },
    rocketInfo: { length: 0.6096, mass: 0.1, cg: 0.355595 },
  });
  const b = button(/Auto-place rail buttons/)!;
  expect(b.disabled).toBe(true);
  const matches = [...b.title.matchAll(/([0-9.]+) (?:m|in) \[([0-9.]+) (?:in|mm)\]/g)];
  if (b.title.includes('just before this tube')) expect(matches).toHaveLength(3);
  else {
    expect(matches).toHaveLength(4);
    const differences = [1,2].map(i=>Number(matches[2]![i])-Number(matches[0]![i]));
    expect(differences.every(d=>d>=0)).toBe(true);
    expect(differences.some(d=>d>0)).toBe(true);
  }
  expect(new Set(matches.map(m=>m[0])).size).toBe(matches.length);
});
