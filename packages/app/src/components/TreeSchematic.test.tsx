// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentNode, RocketTree, StaticInfo } from '@online-openrocket/engine';
import { calloutLayout, TreeSchematic } from './TreeSchematic.js';
import { EXPORT_VARS, schematicSvg } from '../services/schematicExport.js';
import * as schematicExport from '../services/schematicExport.js';
import { fmtSi, INITIAL_UNITS } from '../prefs/units.js';

/**
 * CG/CP leader-line callouts (S2): dashed leaders from the centerline markers
 * to labeled dots in clear lanes above/below the airframe, plus the
 * color-coded stability-margin text in the upper lane. Also the vertical
 * nose-up mode (S1/S4), the motor tint + designation label and the hover
 * highlight + name tag (S5).
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

const tree = {
  name: 'Rocket',
  components: [{
    id: 's1', type: 'stage',
    children: [
      { id: 'n1', type: 'nosecone', shape: 'ogive', length: 0.1, aftRadius: 0.012 },
      {
        id: 'b1', type: 'bodytube', length: 0.3, outerRadius: 0.012,
        children: [
          { id: 'f1', type: 'trapezoidfinset', rootChord: 0.05, tipChord: 0.03, sweep: 0.02, height: 0.03 },
        ],
      },
    ],
  }],
} as unknown as RocketTree;

const infoOf = (cal: number): StaticInfo => ({
  length: 0.4, lengthAerodynamic: 0.4, mass: 0.1, massEmpty: 0.08, cgEmpty: 0.2, cg: 0.2, cp: 0.28,
  rotationalInertia: 1.2e-4, longitudinalInertia: 3.4e-3,
  rotationalInertiaEmpty: 1.0e-4, longitudinalInertiaEmpty: 3.0e-3,
  cna: 10, stabilityCalibers: cal, refDiameter: 0.024, warnings: 0, warningTexts: [],
});

type Props = Parameters<typeof TreeSchematic>[0];
const mount = (info: Props['info'], extra: Partial<Props> = {}) => act(() => root.render(
  <TreeSchematic tree={tree} info={info} {...extra} />,
));

it('S3a-10 removes selection state from static SVG shapes', () => {
  mount(null, { selectedId: 'b1', onSelect: vi.fn() });
  const svg = host.querySelector('svg[tabindex]')! as unknown as SVGSVGElement;
  expect(svg.querySelector('[role="button"][aria-pressed="true"]')).not.toBeNull();
  expect(schematicSvg(svg, 1000, 600, 200, { name: 'Rocket', info: null, units: INITIAL_UNITS,
    withMotors: false, appVersion: 'test' })).not.toContain('aria-pressed=');
});

it('S3a-g4 starts a new caliper after a keyboard nudge unless Move point was chosen', async () => {
  mount(null);
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label^="Caliper:"]')!.click());
  const svg = host.querySelector<SVGSVGElement>('svg[tabindex]')!;
  const box = svg.getAttribute('viewBox')!.split(/\s+/).map(Number);
  const rect = vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, box[2], box[3]));
  try {
    const press = (key: string) => act(() => svg.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
    const click = (x: number) => act(() => svg.dispatchEvent(new PointerEvent('pointerdown', {
      button: 0, buttons: 1, isPrimary: true, clientX: x, clientY: box[3]! / 2, bubbles: true,
    })));
    const readout = () => host.querySelector('[data-caliper-readout]')!.textContent;
    await press('Enter');
    await press('ArrowRight');
    await press('Enter');
    expect(readout()).not.toBe('');
    await press('ArrowRight');
    await press('Enter');
    expect(readout()).not.toBe('');
    await press('ArrowRight');
    await click(box[2]! * 0.4);
    expect(readout()).toBe('');
    await click(box[2]! * 0.6);
    expect(readout()).not.toBe('');
    act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Move point 1')!.click());
    await click(box[2]! * 0.5);
    expect(readout()).not.toBe('');
  } finally { rect.mockRestore(); }
});

it('Dec21:FLY-LABEL-CUT-1 keeps the vertical stability label inside the cross axis', () => {
  const label = '✓ 1.57 cal — ok';
  const width = 160;
  const { margin } = calloutLayout(130, 190, 80, 50, 320, width, label, 0, 0, true);
  const center = width - margin!.y;
  const half = label.length * 7.2 / 2;
  expect(center - half).toBeGreaterThanOrEqual(2);
  expect(center + half).toBeLessThanOrEqual(width - 2);
});

it.each([[220, 230], [250, 260], [260, 250]])('Dec21:FLY-LABEL-CUT-1 clears both discs and the roll bar at %s/%s', (cg, cp) => {
  const { margin } = calloutLayout(cg, cp, 80, 5, 290, 160, '✕ 0.40 cal — under-stable', 0, 0, true);
  expect(Math.abs(margin!.x - cg)).toBeGreaterThanOrEqual(17);
  expect(Math.abs(margin!.x - cp)).toBeGreaterThanOrEqual(17);
  expect(margin!.x + 8).toBeLessThanOrEqual(290);
});

it('Dec21:S4b-b12 discloses a collapsed drag bump in the side view and image exports', async () => {
  const bump: ComponentNode = { id: 'bump', name: 'Tail bump', type: 'protuberance' as ComponentNode['type'],
    length: 0, width: 0.02, height: 0.01 };
  const withBump: RocketTree = { components: [{ type: 'bodytube', children: [bump] }] };
  const exportData = { name: 'Test', info: null, units: INITIAL_UNITS, withMotors: false, appVersion: 'test' };
  const download = vi.spyOn(schematicExport, 'downloadImage').mockResolvedValue(undefined);
  const raster = vi.spyOn(schematicExport, 'svgToImage').mockResolvedValue(new Blob());
  try {
    mount(null, { tree: withBump, exportData });
    expect(host.querySelector('.schematic-omission-note')?.textContent).toBe('Not drawn: "Tail bump" (length 0).');
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('⬇ SVG'))!.click());
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('⬇ Image'))!.click());
    await act(async () => [...host.querySelectorAll('button')].find(b => /px wide$/.test(b.title))!.click());
    expect(String(download.mock.calls[0]![0])).toContain('“Tail bump” has zero length');
    expect(raster.mock.calls[0]![0]).toContain('“Tail bump” has zero length');
  } finally {
    download.mockRestore();
    raster.mockRestore();
  }
  mount(null, { tree: withBump, hiddenIds: new Set(['bump']) });
  expect(host.textContent).not.toContain('Tail bump');
});

it('Dec21:S7c-10 recolors a presentation attribute and preserves literal token labels', () => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const element = (tag: string, text?: string) => {
    const el = document.createElementNS(svg.namespaceURI, tag);
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const rect = element('rect');
  rect.setAttribute('aria-label', 'var(--border)');
  rect.setAttribute('stroke', 'var(--border)');
  rect.setAttribute('style', 'fill:var(--border)');
  rect.append(element('title', 'var(--border)'));
  svg.append(element('style', 'rect{fill:var(--border)}'), rect, element('text', 'var(--border)'));
  const exported = schematicSvg(svg, 1000, 640, 200, { name: 'Rocket', info: null,
    units: INITIAL_UNITS, withMotors: false, appVersion: 'test' });
  const ink = EXPORT_VARS.find(([token]) => token === 'var(--border)')![1];
  expect(exported).toContain(`stroke="${ink}"`);
  expect(exported).toContain(`style="fill:${ink}"`);
  expect(exported).toContain(`rect{fill:${ink}}`);
  expect(exported).toContain('aria-label="var(--border)"');
  expect(exported).toContain('<title>var(--border)</title>');
  expect(exported).toContain('<text>var(--border)</text>');
});

it.each([
  ['Fit', '[title="Fit the whole rocket in view"]', 1],
  ['Zoom out', '[aria-label="Zoom out"]', 1],
  ['Zoom in', '[aria-label="Zoom in"]', 6],
] as const)('W4-r24 retains focus on the drawing when %s goes away or disables', (label, selector, zoomSteps) => {
  mount(null);
  const zoomIn = host.querySelector<HTMLButtonElement>('[aria-label="Zoom in"]')!;
  for (let step = 0; step < zoomSteps; step++) act(() => zoomIn.click());
  const action = host.querySelector<HTMLButtonElement>(selector)!;
  action.focus();
  act(() => action.click());
  expect(label === 'Fit' ? action.isConnected : !action.disabled).toBe(false);
  expect(document.activeElement).toBe(host.querySelector('svg[tabindex]'));
});

it('ADV A25:6-1 hides partial-build callouts without needing export metadata', () => {
  mount(infoOf(2), { completeLoadout: false });
  expect(host.querySelectorAll('[data-loadout-figures]')).toHaveLength(0);
});

it('J4 r2 S2-b1 withholds reduced-loadout callouts from the drawing used for image exports', () => {
  mount(infoOf(2), { exportData: { name: 'Omitted', info: infoOf(2), withMotors: true,
    units: INITIAL_UNITS, omittedMotors: ['Mount'], appVersion: 'test' } });
  expect(host.textContent).not.toContain('2.00 cal');
  expect(host.textContent).not.toContain('stable');
});

it('J4 r4 keeps unresolved live figures while stripping them from the exported drawing', () => {
  const data = { name: 'Unresolved', info: infoOf(2), withMotors: true, units: INITIAL_UNITS,
    unresolvedMotors: ['Mount'], appVersion: 'test' };
  mount(infoOf(2), { exportData: data });
  expect(host.textContent).toContain('2.00 cal');
  const svg = host.querySelector('svg')!;
  expect(svg.querySelectorAll('[data-loadout-figures]').length).toBe(3);
  const exported = schematicSvg(svg, 100, 400, 200, data);
  expect(exported).toContain('Unresolved motor mount: Mount');
  expect(exported).not.toContain('2.00 cal');
  expect(exported).not.toContain('data-loadout-figures');
  expect(svg.querySelectorAll('[data-loadout-figures]').length).toBe(3);
});

it('S7c-b10 wraps a wide design name within the exported schematic', () => {
  mount(null);
  const width = 640;
  const exported = schematicSvg(host.querySelector('svg')!, 100, width, 300, {
    name: 'W'.repeat(100), info: null, withMotors: false, units: INITIAL_UNITS, appVersion: 'test',
  });
  const doc = new DOMParser().parseFromString(exported, 'image/svg+xml');
  const parts = Array.from(doc.querySelectorAll('text[font-weight="bold"]')).filter(t => t.textContent!.includes('W'));
  expect(parts.map(t => t.textContent).join('').match(/W/g)).toHaveLength(100);
  for (const part of parts) {
    const count = part.textContent!.match(/W/g)!.length;
    expect(Number(part.getAttribute('x')) + count * Number(part.getAttribute('font-size')) * 0.944).toBeLessThan(width);
  }
});

it.each([
  [0.45, '#ad2436', '⚠ 0.45 cal — under-stable'],
  [0.9999, '#855300', '△ just under 1 caliber — short-rocket caution'],
  [3.10, '#855300', '△ 3.10 cal — over-stable'],
] as const)('colors the %s cal verdict in the drawing export header', (cal, ink, label) => {
  const info = { ...infoOf(cal), stabilityFloorCal: 0.60 };
  mount(info);
  const exported = schematicSvg(host.querySelector('svg')!, 100, 900, 300, {
    name: 'Under-stable fixture', info, stabilityUnit: 'cal', units: INITIAL_UNITS, withMotors: false, appVersion: 'test',
  });
  const doc = new DOMParser().parseFromString(exported, 'image/svg+xml');
  const header = doc.documentElement.children[1]!;
  const warning = Array.from(header.children).filter(text => text.getAttribute('fill') === ink)
    .map(text => text.textContent).join(' ');
  expect(warning).toContain(`margin ${label}`);
});

/**
 * The leader-line callout group. Selected by CONTENT, not just by
 * pointer-events: the CG/CP marker groups are pointer-transparent too now
 * (decoration on the centreline must not swallow a click), so the old
 * `g[pointer-events="none"]` selector matched a marker group first.
 */
const calloutGroup = (): SVGGElement | null =>
  [...host.querySelectorAll<SVGGElement>('g[pointer-events="none"]:not([data-ruler]):not([data-grid])')]
    .find((g) => [...g.querySelectorAll('line')].length > 0) ?? null;
/** Drawing text only — the ruler gutters carry their own tick labels. */
const texts = (): SVGTextElement[] =>
  [...host.querySelectorAll<SVGTextElement>('text')].filter((t) => !t.closest('[data-ruler]'));

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('calloutLayout', () => {
  // Margin-text width estimate is length * 7.2 / 2 — "✓ 1.52 cal — ok" is
  // 15 chars, so halfW = 54 in the tests below.
  const MARGIN = '✓ 1.52 cal — ok';

  it('lanes stand LANE_GAP off the airframe; leaders start at the marker edge', () => {
    const l = calloutLayout(100, 300, 120, 40, 640, 240, null);
    expect(l.cg).toEqual({ x: 100, leaderY1: 111, leaderY2: 67 });
    expect(l.cp).toEqual({ x: 300, leaderY1: 129, leaderY2: 173 });
    expect(l.margin).toBeNull();
  });

  it('a rocket drawn thinner than the marker stands the lanes off the marker', () => {
    const l = calloutLayout(100, 300, 120, 4, 640, 240, null);
    expect(l.cg!.leaderY2).toBe(98);
    expect(l.cp!.leaderY2).toBe(142);
  });

  it('lanes clamp inside the viewBox', () => {
    const l = calloutLayout(100, 300, 15, 40, 640, 60, null);
    expect(l.cg!.leaderY2).toBe(10);
    expect(l.cp!.leaderY2).toBe(50);
  });

  it('margin sits midway between CG and CP in the LOWER lane (the upper-right corner belongs to the control strip)', () => {
    const l = calloutLayout(100, 500, 120, 40, 640, 240, MARGIN);
    expect(l.margin).toEqual({ x: 300, y: 173 });
  });

  it('margin clamps at the viewBox edge, then clears the CP label', () => {
    const l = calloutLayout(10, 30, 120, 40, 640, 240, MARGIN);
    // mid 20 → clamped to halfW+2 = 56 → collides with the CP label → nudged
    // aft of it: cpX + 27 + halfW = 111.
    expect(l.margin!.x).toBe(111);
  });

  it('margin nudges off the CP label when the midpoint lands on it', () => {
    const l = calloutLayout(180, 220, 120, 40, 640, 240, MARGIN);
    expect(l.margin!.x).toBe(301);
  });

  it('margin still clears the CP label when CP is fore of CG', () => {
    const l = calloutLayout(300, 260, 120, 40, 640, 240, MARGIN);
    expect(l.margin!.x).toBe(341);
  });

  it('null marker positions yield no callouts', () => {
    expect(calloutLayout(null, null, 120, 40, 640, 240, MARGIN))
      .toEqual({ cg: null, cp: null, margin: null });
  });
});

describe('TreeSchematic — fillHeight (the hero canvas)', () => {
  it('spans the container height instead of the adaptive content height', () => {
    // Adaptive: the default rocket's content height is well under the
    // measured-height fallback (480), so the two modes must disagree.
    mount(infoOf(1.52));
    const adaptive = Number(host.querySelector('svg')!.getAttribute('viewBox')!.split(' ')[3]);
    act(() => root.unmount());
    root = createRoot(host);
    mount(infoOf(1.52), { fillHeight: true });
    const filled = Number(host.querySelector('svg')!.getAttribute('viewBox')!.split(' ')[3]);
    expect(filled).toBe(480); // happy-dom measures 0 → the state's fallback
    expect(adaptive).toBeLessThan(filled);
  });
});

describe('TreeSchematic — CG/CP callouts', () => {
  it('S8-b1 keeps the CP callout alone at zero mass', () => {
    mount({ ...infoOf(1.52), mass: 0 });
    expect(texts().map(t => t.textContent)).toEqual(['CP']);
    expect(host.querySelector('svg')?.getAttribute('aria-label')).toMatch(/with a CP marker/);
  });

  it('stable rocket: dashed leaders, dots, labels and a green margin text', () => {
    mount(infoOf(1.52));
    const g = calloutGroup()!;
    expect(g).not.toBeNull();
    expect(g.querySelectorAll('line[stroke-dasharray="4 3"]')).toHaveLength(2);
    expect(g.querySelectorAll('circle[r="4"]')).toHaveLength(2);
    expect(host.querySelector('svg')?.getAttribute('aria-label')).toMatch(/with CG and CP markers/);
    const cg = texts().find((t) => t.textContent === 'CG')!;
    const cp = texts().find((t) => t.textContent === 'CP')!;
    expect(cg.getAttribute('fill')).toBe('var(--text-primary)');
    // CP is the brand's CP orange (re-pinned 2026-10-26 from --status-serious,
    // so the 2D and 3D views mark it alike): label in --accent-text, its
    // leader and dot in --accent-graphic.
    expect(cp.getAttribute('fill')).toBe('var(--accent-text)');
    expect(g.querySelectorAll('[stroke="var(--accent-graphic)"]')).toHaveLength(1);
    expect(g.querySelectorAll('circle[r="4"][fill="var(--accent-graphic)"]')).toHaveLength(1);
    // CG lane above the centerline, CP lane below.
    expect(Number(cg.getAttribute('y'))).toBeLessThan(Number(cp.getAttribute('y')));
    const margin = texts().find((t) => t.textContent === '✓ 1.52 cal — ok')!;
    expect(margin.getAttribute('fill')).toBe('var(--status-good)');
    // The margin shares the CP (lower) lane — the upper-right corner is the
    // export/zoom control strip's.
    expect(margin.getAttribute('y')).toBe(cp.getAttribute('y'));
  });

  it('under-stable rocket: red margin text with the report vocabulary', () => {
    mount(infoOf(0.70));
    const margin = texts().find((t) => t.textContent === '⚠ 0.70 cal — under-stable')!;
    expect(margin.getAttribute('fill')).toBe('var(--status-serious)');
  });

  it('short finned rocket within the allowance: amber margin text', () => {
    mount({ ...infoOf(0.85), stabilityFloorCal: 0.67 });
    const margin = texts().find(t => t.textContent === '△ 0.85 cal — short-rocket caution');
    expect(margin?.getAttribute('fill')).toBe('var(--status-warn)');
  });

  it('over-stable rocket: amber margin text', () => {
    mount(infoOf(3.42));
    const margin = texts().find((t) => t.textContent === '△ 3.42 cal — over-stable')!;
    expect(margin.getAttribute('fill')).toBe('var(--status-warn)');
  });

  it('no aerodynamic force: the CG is marked, the kernel\'s cp 0 is NOT (audit 2026-09-22)', () => {
    // A bare body tube reports cp 0 and cna 0. Drawn, that was a red CP
    // marker and callout at the very front — a violently unstable-looking
    // rocket beside tiles that said "no lift yet".
    mount({ ...infoOf(1.52), cp: 0, cna: 0 });
    const markerRings = [...host.querySelectorAll('circle[r="9"]')];
    expect(markerRings).toHaveLength(1); // the CG disc alone
    expect(markerRings[0]!.getAttribute('stroke')).toBe('var(--text-primary)');
    expect(host.querySelector('[stroke="var(--accent-graphic)"]')).toBeNull();
    expect(texts().map((t) => t.textContent)).toEqual(['CG']);
  });

  it('info null: no markers, no callout group', () => {
    mount(null);
    expect(calloutGroup()).toBeNull();
    expect(host.querySelectorAll('circle')).toHaveLength(0);
    expect(texts()).toHaveLength(0);
  });
});

describe('schematic export', () => {
  it('bakes the status vars the callouts use to their light values', () => {
    // The brand light status tokens (mmr-brand 1.0.2, re-pinned 2026-10-26
    // from the 2026-09-22 AA-darkened values); contrastTokens.test.ts reads
    // them from styles.css and holds this list to them.
    expect(EXPORT_VARS).toEqual(expect.arrayContaining([
      ['var(--status-good)', '#226b47'],
      ['var(--status-warn)', '#855300'],
      ['var(--status-serious)', '#ad2436'],
    ]));
  });

  it('bakes the launch tint the motor cases use (S5)', () => {
    // The brand light Launch fill (--mmr-btn-primary-bg, re-pinned 2026-10-26
    // from #c45320); the case is opaque, and its white label is 5.43:1 on it.
    expect(EXPORT_VARS).toEqual(expect.arrayContaining([
      ['var(--launch)', '#bb4100'],
      ['var(--launch-active)', '#7c2a00'],
      ['var(--on-accent)', '#ffffff'],
    ]));
  });
});

describe('TreeSchematic — vertical nose-up mode (S1/S4)', () => {
  it('Dec21:FLY-LABEL-CUT-1 reserves the bottom 30 px for the mounted roll control', () => {
    mount({ ...infoOf(1.52), cg: 0.55, cp: 0.6 }, { vertical: true });
    const svg = host.querySelector('svg')!;
    const height = Number(svg.getAttribute('viewBox')!.split(' ')[3]);
    const label = texts().find(t => t.textContent?.includes('1.52 cal'))!;
    expect(Number(label.getAttribute('x')) + 8).toBeLessThanOrEqual(height - 30);
  });

  it('transposes the viewBox and rotates the drawing group nose-up', () => {
    mount(infoOf(1.52), { vertical: true });
    const svg = host.querySelector('svg')!;
    // Length axis (480 fallback container height) becomes the viewBox height.
    expect(svg.getAttribute('viewBox')).toBe('0 0 200 480');
    expect(host.querySelector('svg > g')!.getAttribute('transform')).toBe('rotate(90 100 100)');
  });

  it('every label counter-rotates about its own anchor', () => {
    mount(infoOf(1.52), { vertical: true });
    const all = texts();
    expect(all.length).toBeGreaterThanOrEqual(3); // CG, CP, margin
    for (const t of all) {
      expect(t.getAttribute('transform'))
        .toBe(`rotate(-90 ${t.getAttribute('x')} ${t.getAttribute('y')})`);
    }
    // Leaders and dots still render inside the rotated group.
    const g = calloutGroup()!;
    expect(g.querySelectorAll('line[stroke-dasharray="4 3"]')).toHaveLength(2);
    expect(g.querySelectorAll('circle[r="4"]')).toHaveLength(2);
  });

  it('interaction is off: no grab cursor on fins, no zoom/export controls', () => {
    const patch = vi.fn();
    mount(infoOf(1.52), { vertical: true, onPatchNode: patch, exportData: undefined });
    expect(host.querySelector('.schematic-controls')).toBeNull();
    const fin = host.querySelector('polygon')!;
    expect(fin.style.cursor).toBe('');
    act(() => { fin.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
    act(() => { fin.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 40 })); });
    expect(patch).not.toHaveBeenCalled();
  });

  it('horizontal keeps the grab cursor and the controls (the baseline)', () => {
    mount(infoOf(1.52), { onPatchNode: vi.fn() });
    expect(host.querySelector('.schematic-controls')).not.toBeNull();
    expect(host.querySelector('polygon')!.style.cursor).toBe('grab');
  });
});

describe('TreeSchematic — motor tint + label (S5)', () => {
  it('a long-enough case draws launch-tinted with its designation centered', () => {
    mount(null, { motors: { b1: { length: 0.07, diameter: 0.018, label: 'C6-5' } } });
    expect(host.querySelector('rect[fill="var(--launch)"]')).not.toBeNull();
    const label = texts().find((t) => t.textContent === 'C6-5')!;
    expect(label.getAttribute('font-weight')).toBe('bold');
    expect(label.getAttribute('fill')).toBe('var(--on-accent)');
  });

  it('a case too short on screen keeps the tint but skips the label', () => {
    mount(null, { motors: { b1: { length: 0.02, diameter: 0.018, label: 'A10-3' } } });
    expect(host.querySelector('rect[fill="var(--launch)"]')).not.toBeNull();
    expect(texts().find((t) => t.textContent === 'A10-3')).toBeUndefined();
  });
});

describe('TreeSchematic — hover highlight + name tag (S5)', () => {
  // React derives onPointerEnter/Leave from the native over/out pair.
  const over = (el: Element) => act(() => {
    el.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
  });
  const out = (el: Element) => act(() => {
    el.dispatchEvent(new MouseEvent('pointerout', { bubbles: true }));
  });

  it('pointerenter shows the accent wash and the display-name tag; leave clears', () => {
    mount(null);
    const tube = host.querySelector('rect[fill="#e7e5e0"]')!;
    over(tube);
    const wash = host.querySelector('rect[fill="var(--accent-graphic)"]')!;
    expect(wash).not.toBeNull();
    expect(wash.getAttribute('fill-opacity')).toBe('0.14');
    // Lighter than the solid width-2 selection outline.
    expect(wash.getAttribute('stroke-width')).toBe('1');
    expect(texts().find((t) => t.textContent === 'Body tube')).not.toBeUndefined();
    out(tube);
    expect(host.querySelector('rect[fill="var(--accent-graphic)"]')).toBeNull();
    expect(texts().find((t) => t.textContent === 'Body tube')).toBeUndefined();
  });

  it('selection styling is untouched: the selected shape keeps its solid accent outline', () => {
    mount(null, { selectedId: 'n1' });
    const nose = host.querySelector('path[stroke="var(--accent-graphic)"]')!;
    expect(nose.getAttribute('stroke-width')).toBe('2');
  });
});

describe('click-to-select after a drag (the dragMoved latch)', () => {
  /**
   * dragMoved exists so that releasing a DRAG does not also count as a click.
   * It was cleared only in beginDrag, which is attached solely to draggable
   * CHILD components — so once any drag moved past the 4 px threshold the flag
   * stayed set, and the axial chain (nose cone, body tube, transition) has no
   * pointerdown handler of its own to clear it. Clicking those became a no-op
   * for the rest of the session, while children kept working because their own
   * beginDrag reset the flag on every press.
   */
  // happy-dom reports every rect as 0x0, and the drag's begin (useAxialDrag)
  // bails on a zero-width svg — without this stub no drag ever starts and the
  // latch is never set, which would make these tests pass for the wrong reason.
  let rectSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    rectSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 640, bottom: 240, width: 640, height: 240,
      toJSON: () => ({}),
    } as DOMRect);
  });
  afterEach(() => rectSpy.mockRestore());

  const svgEl = () => host.querySelector('svg')!;
  const shapeFilled = (fill: string) =>
    [...host.querySelectorAll('path,rect,polygon')].find((el) => el.getAttribute('fill') === fill)!;

  const pointer = (el: Element, type: string, clientX: number) => act(() => {
    el.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 1, isPrimary: true,
      clientX, clientY: 0, button: 0, buttons: type === 'pointerup' ? 0 : 1,
    }));
  });

  /** A real click: the browser always sends pointerdown/up before it. */
  const clickShape = (el: Element) => {
    pointer(el, 'pointerdown', 0);
    pointer(el, 'pointerup', 0);
    act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  };

  const dragAFin = () => {
    const fin = host.querySelector('polygon')!;
    pointer(fin, 'pointerdown', 0);
    pointer(svgEl(), 'pointermove', 40); // well past the 4 px threshold
    pointer(svgEl(), 'pointerup', 40);
  };

  it('H1 bounds a 2D drag before preview and commit', () => {
    const onPatchNode = vi.fn();
    mount(infoOf(1.5), { onPatchNode });
    pointer(host.querySelector('polygon')!, 'pointerdown', 0);
    pointer(svgEl(), 'pointermove', 1e7);
    pointer(svgEl(), 'pointerup', 1e7);
    expect(onPatchNode).toHaveBeenCalledWith(expect.any(String), { position: { method: expect.any(String), offset: 1000 } });
  });

  it.each(['SVG', 'PNG', 'JPG'])('W3-r11 refuses keyboard %s export during a part drag', async (format) => {
    const download = vi.spyOn(schematicExport, 'downloadImage').mockResolvedValue(undefined);
    const rasterize = vi.spyOn(schematicExport, 'svgToImage').mockResolvedValue(new Blob());
    try {
      const onError = vi.fn();
      const patch = vi.fn();
      mount(infoOf(1.5), { onPatchNode: patch, onError,
        exportData: { name: 'Rocket', info: null, withMotors: false, units: INITIAL_UNITS, appVersion: 'test' } });
      const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent === label)!;
      const fin = host.querySelector('polygon')!;
      const before = fin.getAttribute('points');
      pointer(fin, 'pointerdown', 0);
      pointer(svgEl(), 'pointermove', 120);
      expect(fin.getAttribute('points')).not.toBe(before);
      expect(patch).not.toHaveBeenCalled();
      const activation = (b: HTMLButtonElement) => { b.focus(); b.click(); };
      await act(async () => { activation(button(format === 'SVG' ? '⬇ SVG' : '⬇ Image')); });
      if (format !== 'SVG') {
        await act(async () => { activation(host.querySelector<HTMLButtonElement>(`[aria-label^="HD ${format},"]`)!); });
      }
      expect(onError).toHaveBeenCalledWith('Finish moving the part before exporting the drawing.');
      expect(download).not.toHaveBeenCalled();
      expect(rasterize).not.toHaveBeenCalled();
      pointer(svgEl(), 'pointerup', 120);
      expect(patch).toHaveBeenCalledOnce();
      await act(async () => { activation(button('⬇ SVG')); });
      expect(download).toHaveBeenCalledOnce();
    } finally {
      download.mockRestore();
      rasterize.mockRestore();
    }
  });

  it('selects the nose cone after a fin has been dragged', () => {
    const onSelect = vi.fn();
    mount(infoOf(1.5), { onSelect, onPatchNode: vi.fn() });
    dragAFin();
    onSelect.mockClear();

    clickShape(shapeFilled('#d5d2cb'));
    expect(onSelect).toHaveBeenCalledWith('n1');
  });

  it('selects the body tube after a fin has been dragged', () => {
    const onSelect = vi.fn();
    mount(infoOf(1.5), { onSelect, onPatchNode: vi.fn() });
    dragAFin();
    onSelect.mockClear();

    clickShape(shapeFilled('#e7e5e0'));
    expect(onSelect).toHaveBeenCalledWith('b1');
  });

  it('still does NOT select when the press itself was the drag', () => {
    // The latch must keep doing its real job: dragging a fin and releasing
    // over it is a move, not a selection.
    const onSelect = vi.fn();
    mount(infoOf(1.5), { onSelect, onPatchNode: vi.fn() });
    const fin = host.querySelector('polygon')!;
    pointer(fin, 'pointerdown', 0);
    pointer(svgEl(), 'pointermove', 40);
    act(() => { fin.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe('decoration must never absorb a click', () => {
  /**
   * The CG/CP markers sit ON the centreline — exactly where you click a nose
   * cone or body tube — and the shoulder outlines are painted in the overlay
   * pass, on top of the tube they slide into. All are pure decoration with no
   * handler of their own, so any that is hit-testable silently eats the click
   * and the component underneath never gets selected. The leader-line callout
   * group already sets pointerEvents="none"; these did not.
   */
  const markerGroups = () => {
    const svg = host.querySelector('svg')!;
    // The marker <g>s are the ones holding a circle of radius MARKER_R (9).
    return [...svg.querySelectorAll('g')].filter((g) =>
      [...g.children].some((c) => c.tagName === 'circle' && c.getAttribute('r') === '9'));
  };

  it('the CG and CP markers are pointer-transparent', () => {
    mount(infoOf(1.5), { onSelect: vi.fn() });
    const groups = markerGroups();
    expect(groups.length).toBe(2); // CG and CP
    for (const g of groups) {
      expect(g.getAttribute('pointer-events')).toBe('none');
    }
  });

  it('shoulder outlines are pointer-transparent', () => {
    const withShoulder = {
      name: 'Rocket',
      components: [{
        id: 's1', type: 'stage',
        children: [
          {
            id: 'n1', type: 'nosecone', shape: 'ogive', length: 0.1, aftRadius: 0.012,
            shoulderLength: 0.03, shoulderRadius: 0.011,
          },
          { id: 'b1', type: 'bodytube', length: 0.3, outerRadius: 0.012 },
        ],
      }],
    } as unknown as RocketTree;
    act(() => root.render(<TreeSchematic tree={withShoulder} info={infoOf(1.5)} onSelect={vi.fn()} />));
    const dashed = [...host.querySelectorAll('rect')].filter((r) => r.getAttribute('stroke-dasharray') === '3 2');
    expect(dashed.length).toBeGreaterThan(0);
    for (const r of dashed) {
      expect(getComputedStyle(r).pointerEvents).toBe('none');
    }
  });
});

describe('a click is not a pan (the missing movement threshold)', () => {
  /**
   * beginPan set pan.current on ANY pointerdown reaching the svg — which is
   * every press on the axial chain (nose cone, body tube, transition), since
   * only draggable CHILDREN stopPropagation. onMove then panned on the FIRST
   * pointermove with no threshold at all, so the 1-3 px of jitter in a real
   * physical click slid the whole drawing out from under the pointer between
   * press and release. The click then retargeted to the <svg> and selecting
   * those parts silently did nothing. Synthesized clicks never showed it
   * because they press and release at exactly the same coordinate.
   *
   * The vertical view was unaffected — it attaches neither handler — which is
   * exactly what the bug reporter observed.
   */
  let rectSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    rectSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 640, bottom: 240, width: 640, height: 240,
      toJSON: () => ({}),
    } as DOMRect);
  });
  afterEach(() => rectSpy.mockRestore());

  const svgEl = () => host.querySelector('svg')!;
  const panTransform = () => [...svgEl().querySelectorAll('g')]
    .map((g) => g.getAttribute('transform') ?? '')
    .find((t) => t.includes('translate')) ?? '';
  const pointer = (el: Element, type: string, x: number, y: number) => act(() => {
    el.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 1, isPrimary: true,
      clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1,
    }));
  });

  it('a few pixels of wobble during a click does not move the drawing', () => {
    mount(infoOf(1.5), { onSelect: vi.fn(), onPatchNode: vi.fn() });
    const before = panTransform();
    const nose = [...host.querySelectorAll('path')].find((el) => el.getAttribute('fill') === '#d5d2cb')!;
    pointer(nose, 'pointerdown', 100, 100);
    pointer(svgEl(), 'pointermove', 102, 101); // the jitter of a real click
    pointer(svgEl(), 'pointerup', 102, 101);
    expect(panTransform()).toBe(before);
  });

  it('a deliberate drag past the threshold still pans', () => {
    mount(infoOf(1.5), { onSelect: vi.fn(), onPatchNode: vi.fn() });
    const before = panTransform();
    pointer(svgEl(), 'pointerdown', 100, 100);
    pointer(svgEl(), 'pointermove', 160, 140);
    expect(panTransform()).not.toBe(before);
    pointer(svgEl(), 'pointerup', 160, 140);
  });
});

describe('export failures are reported, not swallowed', () => {
  it('r3 reports an asynchronous SVG download rejection through onError', async () => {
    const onError = vi.fn();
    const download = vi.spyOn(schematicExport, 'downloadImage').mockRejectedValueOnce(new Error('blocked image download'));
    try {
      mount(infoOf(1.5), { onError, exportData: { name: 'Rocket', stability: null, motor: null } as never });
      await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('⬇ SVG'))!.click());
      expect(onError).toHaveBeenCalledWith('SVG export failed: blocked image download');
    } finally { download.mockRestore(); }
  });
  /**
   * svgToImage rejects on a rasterise error, and a large rocket at 3840px can
   * exhaust the canvas. The awaited rejection had nowhere to go, so the button
   * simply did nothing — which a beta tester reads as "the export is broken"
   * with nothing to report.
   */
  it('surfaces an image-export failure through onError', async () => {
    const onError = vi.fn();
    mount(infoOf(1.5), {
      onSelect: vi.fn(),
      onError,
      exportData: { name: 'Rocket', stability: null, motor: null } as never,
    });

    // Make the rasteriser fail the way a real encode error does: svgToImage
    // rejects from img.onerror.
    const RealImage = globalThis.Image;
    (globalThis as { Image: unknown }).Image = function FakeImage(this: Record<string, unknown>) {
      Object.defineProperty(this, 'src', {
        set: () => { setTimeout(() => (this['onerror'] as (() => void) | undefined)?.(), 0); },
      });
    } as unknown as typeof Image;

    try {
      const trigger = [...host.querySelectorAll('button')]
        .find((b) => (b.textContent ?? '').includes('Image'));
      expect(trigger, 'the ⬇ Image trigger should render when exportData is set').toBeTruthy();
      await act(async () => { trigger!.click(); });

      // The picker's buttons are width presets (1920/3840/7680) under a
      // PNG row and a JPG row — pick the first one.
      const width = [...host.querySelectorAll('button')]
        .find((b) => /px wide$/.test(b.getAttribute('title') ?? ''));
      expect(width, 'the picker should offer width presets').toBeTruthy();
      await act(async () => { width!.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0]![0]).toMatch(/Image export failed/);
    } finally {
      (globalThis as { Image: unknown }).Image = RealImage;
    }
  });
});

describe('the 2D export filename', () => {
  /**
   * The ⬇ SVG and ⬇ Image buttons built their filename from an inline copy of
   * safeName's regex, with none of its fallback: a design named in Cyrillic
   * saved as "_-2d.svg", and every such design overwrote the last (audit
   * 2026-09-22).
   */
  const savedAs = (name: string): string => {
    mount(infoOf(1.5), { exportData: { name, stability: null, motor: null } as never });
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:svg-name');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    let saved = '';
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) { saved = this.download; };
    try {
      const btn = [...host.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes('⬇ SVG'))!;
      act(() => { btn.click(); });
    } finally {
      HTMLAnchorElement.prototype.click = origClick;
      vi.restoreAllMocks();
    }
    return saved;
  };

  it('names the file for the design, and falls back to "rocket" when nothing ASCII survives', () => {
    expect(savedAs('WM Goblin')).toBe('WM_Goblin-2d.svg');
    expect(savedAs('  WM Goblin  ')).toBe('WM_Goblin-2d.svg');
    expect(savedAs('  ')).toBe('Rocket-2d.svg');
    expect(savedAs('Ракета')).toBe('rocket-2d.svg');
  });
});

it.each([
  { count: 2, rotation: Math.PI / 4, roll: Math.PI / 4, span: 40, holes: false },
  { count: 3, rotation: 0, roll: 0, span: 82.5, holes: false },
  { count: 0, rotation: 0, roll: 0, span: 40, holes: true },
])('S7c-b4 writes a $span mm span for $count tube fins and holes=$holes', async ({ count, rotation, roll, span, holes }) => {
  const body: RocketTree['components'][number] = { id: 'body', type: 'bodytube', length: 0.3, outerRadius: 0.02,
    children: holes
      ? [{ id: 'vents', type: 'tubehole' as ComponentNode['type'], holeCount: 4, holeDiameter: 0.001 }]
      : [{ id: 'tubes', type: 'tubefinset', finCount: count, rotation, length: 0.08, outerRadius: 0.015 }] };
  const info = { ...infoOf(1.5), refDiameter: 0.04 };
  const drawing: RocketTree = { components: [{ id: 'stage', type: 'stage', children: [body] }] };
  const exportData = { name: 'Tube test', info, withMotors: false, appVersion: 'test', units: { ...INITIAL_UNITS, length: 'mm' as const } };
  const download = vi.spyOn(schematicExport, 'downloadImage').mockResolvedValue(undefined);
  const image = new Blob([], { type: 'image/png' });
  const raster = vi.spyOn(schematicExport, 'svgToImage').mockResolvedValue(image);
  try {
    mount(info, { tree: drawing, roll, exportData });
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('⬇ SVG'))!.click());
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('⬇ Image'))!.click());
    await act(async () => [...host.querySelectorAll('button')].find(b => /px wide$/.test(b.title))!.click());
    const header = `span ${fmtSi('length', 'mm', span / 1000, 3)} mm`;
    expect(String(download.mock.calls[0]![0]).match(/max diameter [^<]+/)?.[0]).toContain(header);
    expect(raster.mock.calls[0]![0].match(/max diameter [^<]+/)?.[0]).toContain(header);
    expect(download.mock.calls[1]![0]).toBe(image);
  } finally {
    raster.mockRestore();
    download.mockRestore();
  }
});

it('overlays the oversized-fin note inside the drawing, where a full-height view cannot clip it (agy W3I r3)', () => {
  const points = Array.from({ length: 5002 }, (_, i) => [i * 1e-5, i % 2 ? 0.02 : 0.01] as [number, number]);
  points.push([0.05, 0]);
  const tree: RocketTree = { components: [{ type: 'bodytube', id: 'b', length: 0.3, outerRadius: 0.02, children: [
    { type: 'freeformfinset', id: 'f', finCount: 3, points: [[0, 0], ...points] } as ComponentNode] }] };
  act(() => root.render(<TreeSchematic tree={tree} info={null} onSelect={vi.fn()} fillHeight />));
  const note = host.querySelector<HTMLElement>('.schematic-omission-note');
  expect(note?.textContent).toMatch(/fin/i);
  expect(note!.style.position).toBe('absolute');
  expect(note!.parentElement!.classList.contains('tree-schematic')).toBe(true);
  act(() => root.render(<TreeSchematic tree={tree} info={null} hiddenIds={new Set(['b'])} fillHeight />));
  expect(host.querySelector('.schematic-omission-note')).toBeNull();
});

it('Dec26 S7c-b8 adds the scope of figures to both side image headers', async () => {
  const body: ComponentNode = { id: 'body', type: 'bodytube', length: 0.3, outerRadius: 0.02, children: [
    { type: 'trapezoidfinset', id: 'fins', height: 0.03, rootChord: 0.05 },
    { type: 'innertube', id: 'offset', length: 0.1, outerRadius: 0.01, radialPosition: 0.05 },
  ] };
  const info = infoOf(1.5);
  const exportData = { name: 'Hidden fins', info, withMotors: false, appVersion: 'test', units: INITIAL_UNITS };
  const download = vi.spyOn(schematicExport, 'downloadImage').mockResolvedValue(undefined);
  const raster = vi.spyOn(schematicExport, 'svgToImage').mockResolvedValue(new Blob([], { type: 'image/png' }));
  try {
    mount(info, { tree: { components: [body] }, hiddenIds: new Set(['fins']), exportData });
    const click = (match: (button: HTMLButtonElement) => boolean) => act(async () => {
      [...host.querySelectorAll('button')].find(match)!.click();
    });
    await click(b => !!b.textContent?.includes('⬇ SVG'));
    await click(b => !!b.textContent?.includes('⬇ Image'));
    await click(b => /px wide$/.test(b.title));
    const scope = '1 part is hidden. Exterior span covers the parts shown. Other design figures cover the whole rocket.';
    const headerText = (xml: string) => [...new DOMParser().parseFromString(xml, 'image/svg+xml')
      .querySelectorAll('svg > g:first-of-type > text')].map(label => label.textContent).join(' ');
    for (const xml of [String(download.mock.calls[0]![0]), raster.mock.calls[0]![0]]) {
      const header = headerText(xml);
      expect(header).toContain(scope);
      expect(header).toContain('span 40 mm');
    }
  } finally {
    raster.mockRestore();
    download.mockRestore();
  }
});
