import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { finCutOutline } from '../tree/solidMesh.js';
import { finOutline, finTemplatePixelSize, finTemplateSvg, tabOutline } from './finTemplate.js';
import { componentDxf } from './dxfExport.js';
import { solidContextFor } from '../tree/solidContext.js';
import { IMPERIAL_UNITS } from '../prefs/units.js';

const clippedFin: ComponentNode = {
  type: 'trapezoidfinset', rootChord: 0.1, tipChord: 0.05, height: 0.05, tabHeight: 0.01, tabLength: 0.12,
};

it('Dec21:S4b-b10 prints the fin tab caption in millimetres with inch preferences', () => {
  const note = 'Fin tab: 100 mm long as drawn, 120 mm entered. It stops at the ends of the root.';
  expect(finTemplateSvg(clippedFin, 'Rocket', {}, 'transparent', IMPERIAL_UNITS)).toContain(note);
});

it('Dec21:S4b-9 writes the fin tab caption to the DXF TEXT layer in the drawing unit', () => {
  const note = 'Fin tab: 100 mm long as drawn, 120 mm entered. It stops at the ends of the root.';
  const entities = componentDxf(clippedFin, {}, 'Rocket', 'mm')!.text.split(/\r?\n0\r?\n/);
  expect(entities.find(entity => entity.includes(note))).toMatch(/^TEXT\r?\n8\r?\nTEXT\r?\n/);
  expect(componentDxf(clippedFin, {}, 'Rocket', 'in')!.text).toContain('Fin tab: 3.93701 in long as drawn, 4.72441 in entered.');
});

it('Dec21:S4b-b10 adds one line of page height for the tab caption', () => {
  const sameContour = finTemplateSvg({ ...clippedFin, tabLength: 0.1 }, 'Rocket');
  const height = (sheet: string) => Number(/<svg[^>]* height="([\d.]+)mm"/.exec(sheet)![1]);
  expect(height(finTemplateSvg(clippedFin, 'Rocket')) - height(sameContour)).toBeCloseTo(5, 9);
});

it('Dec21:S4b-b10 stays quiet when the entering and drawing precision show the same tab length', () => {
  for (const tabLength of [0.08, 0.12000002]) {
    const fin = { ...clippedFin, rootChord: 0.12, tabLength };
    expect(finTemplateSvg(fin, 'Rocket')).not.toContain('Fin tab:');
    expect(componentDxf(fin, {}, 'Rocket', 'in')!.text).not.toContain('Fin tab:');
  }
});

it('S7c-b9 stays quiet when the entered and cut tab depths display the same number', () => {
  const fin = { ...clippedFin, tabLength: 0.08, tabHeight: 0.012000005 };
  const context = { tabMaxDepth: 0.012 };
  expect(finTemplateSvg(fin, 'Rocket', context)).not.toContain('deep as drawn');
  expect(componentDxf(fin, context, 'Rocket', 'mm')!.text).not.toContain('deep as drawn');
});

it('Dec21:S4b-b10 Dec21:S4b-9 report the omitted tab on a zero-radius transition', () => {
  const fin: ComponentNode = { type: 'freeformfinset', id: 'fin', points: [[0, 0], [0.05, 0.06], [0.1, 0]],
    position: { method: 'top', offset: 0 }, tabLength: 0.12, tabHeight: 0.01 };
  const tree: RocketTree = { components: [{ type: 'stage', children: [{ type: 'transition', id: 'transition',
    shape: 'conical', length: 0.1, foreRadius: 0, aftRadius: 0.025, children: [fin] }] }] };
  const ctx = solidContextFor(tree, fin);
  expect(ctx.tabMaxDepth).toBe(0);
  const note = 'No fin tab is drawn: the 120 mm entered has no usable depth at the root.';
  const svg = finTemplateSvg(fin, 'Rocket', ctx);
  expect(svg).toContain(note);
  expect(svg).not.toMatch(/tab [\d.]+ mm deep/);
  expect(componentDxf(fin, ctx, 'Rocket', 'mm')!.text).toContain(note);
});

it('S13b-g8 labels the total number of fins in repeated pods', () => {
  const fin = { id: 'fin', type: 'freeformfinset', points: [[0, 0], [0.02, 0.03], [0.06, 0]], finCount: 3 } as ComponentNode;
  const tree: RocketTree = { components: [{ type: 'stage', children: [{ type: 'podset', instanceCount: 2, children: [fin] }] }] };
  expect(finTemplateSvg(fin, 'Rocket', {}, 'transparent', undefined, tree)).toContain('(cut 6)');
});

describe('fin outlines', () => {
  it('trapezoid: root at y=0, tip offset by sweep', () => {
    const pts = finOutline({
      type: 'trapezoidfinset', rootChord: 0.08, tipChord: 0.04, sweep: 0.03, height: 0.05,
    } as ComponentNode);
    expect(pts).toEqual([
      { x: 0, y: 0 }, { x: 0.03, y: 0.05 }, { x: 0.07, y: 0.05 }, { x: 0.08, y: 0 },
    ]);
  });

  it('elliptical: half-ellipse spanning the root chord', () => {
    const pts = finOutline({ type: 'ellipticalfinset', rootChord: 0.06, height: 0.04 } as ComponentNode);
    expect(pts[0]!.x).toBeCloseTo(0, 9);
    expect(pts[pts.length - 1]!.x).toBeCloseTo(0.06, 9);
    expect(Math.max(...pts.map((p) => p.y))).toBeCloseTo(0.04, 6);
  });

  it('freeform: passes the editor points through', () => {
    const pts = finOutline({
      type: 'freeformfinset', points: [[0, 0], [0.02, 0.03], [0.05, 0.03], [0.06, 0]],
    } as ComponentNode);
    expect(pts.length).toBe(4);
    expect(pts[2]).toEqual({ x: 0.05, y: 0.03 });
  });
});

describe('tab outline', () => {
  it('places a middle-referenced tab centered on the root', () => {
    const tab = tabOutline({
      type: 'trapezoidfinset', tabHeight: 0.01, tabLength: 0.04, tabOffset: 0,
      tabOffsetMethod: 'middle',
    } as ComponentNode, 0.08)!;
    expect(tab.x0).toBeCloseTo(0.02, 9);
    expect(tab.x1).toBeCloseTo(0.06, 9);
    expect(tab.depth).toBeCloseTo(0.01, 9);
  });

  it('returns null when there is no tab', () => {
    expect(tabOutline({ type: 'trapezoidfinset' } as ComponentNode, 0.08)).toBeNull();
  });
});

describe('finTemplateSvg', () => {
  it.each(['rounded', 'airfoil'])('retains sub-millimetre %s stock and tab dimensions', crossSection => {
    const svg = finTemplateSvg({ type: 'freeformfinset', thickness: 0.00005, crossSection,
      points: [[0, 0], [0.02, 0.03], [0.06, 0]], tabHeight: 0.00015, tabLength: 0.03 }, 'Thin fin');
    expect(svg).toContain('thickness 0.05 mm');
    expect(svg).toContain('tab 0.15 mm deep');
  });

  const fin: ComponentNode = {
    type: 'trapezoidfinset', name: 'Main fins', finCount: 4,
    rootChord: 0.08, tipChord: 0.04, sweep: 0.03, height: 0.05, thickness: 0.003,
    crossSection: 'airfoil', tabHeight: 0.01, tabLength: 0.04, tabOffsetMethod: 'middle',
  } as ComponentNode;

  it('emits physical millimeter units for 1:1 printing', () => {
    const svg = finTemplateSvg(fin, 'WM Goblin');
    expect(svg).toMatch(/width="[\d.]+mm" height="[\d.]+mm"/);
    expect(svg).toContain('PRINT AT 100% SCALE');
    expect(svg).toContain('50 mm');
  });

  it('includes the outline, the tab, and the label block', () => {
    const svg = finTemplateSvg(fin, 'WM Goblin');
    expect(svg).toContain('WM Goblin — Main fins (cut 4)');
    expect(svg).toContain('root 80.0 mm · height 50.0 mm · thickness 3.0 mm · airfoil cross-section · tab 10.0 mm deep');
    // Cut layer: one closed contour with the tab attached.
    expect((svg.match(/<path /g) ?? []).length).toBe(1);
  });

  it('rejects non-fin components', () => {
    expect(() => finTemplateSvg({ type: 'bodytube' } as ComponentNode, 'X')).toThrow(/Not a fin set/);
  });
});

/**
 * The page has to be wide enough to hold the RULER (services-rest-2).
 *
 * `w` came from the fin geometry alone, and the outermost <svg> clips to its
 * viewport silently: a 30 mm root chord gave a 60 mm page, so the 50 mm
 * calibration ruler drawn from x=15 to x=65 measured 45 mm on paper — under a
 * line telling the builder it must measure exactly 50.
 */
describe('finTemplateSvg — the calibration ruler is never off the page', () => {
  const pageWidth = (svg: string): number =>
    Number(/width="([\d.]+)mm"/.exec(svg)![1]);
  /** Right-hand extent of every <text> and <line> the label block emits. */
  const rightmost = (svg: string): number => {
    let max = 0;
    for (const m of svg.matchAll(/<line [^>]*x2="([\d.]+)"/g)) max = Math.max(max, Number(m[1]));
    for (const m of svg.matchAll(/<text x="([\d.]+)"[^>]*>([^<]*)</g)) {
      // Same 0.55 em estimate the module sizes the page with.
      max = Math.max(max, Number(m[1]) + m[2]!.length * 3.2 * 0.55);
    }
    return max;
  };

  const small: ComponentNode = {
    type: 'trapezoidfinset', name: 'F', finCount: 3,
    rootChord: 0.03, tipChord: 0.015, sweep: 0.01, height: 0.02,
  } as ComponentNode;

  it('holds the ruler and its caption on a fin far narrower than 50 mm', () => {
    const svg = finTemplateSvg(small, 'X');
    // The fin is 30 mm; the old page was 60 mm and the ruler ended at 65.
    expect(pageWidth(svg)).toBeGreaterThan(65);
    expect(svg).toContain('x2="65"');          // the ruler's right end
    expect(svg).toContain('x="67"');           // the "50 mm" caption
    expect(rightmost(svg)).toBeLessThanOrEqual(pageWidth(svg));
  });

  it('S7c-b10 fits wide title glyphs and the cut quantity on the page', () => {
    const svg = finTemplateSvg(small, 'W'.repeat(100));
    const texts = [...svg.matchAll(/<text x="([\d.]+)"[^>]*>([^<]*)/g)];
    const titleLines = texts.filter(m => m[2]!.includes('W'));
    expect(titleLines.map(m => m[2]).join('').match(/W/g)).toHaveLength(100);
    for (const m of titleLines) {
      // Arial's W advances about 0.944 em at the exported font size of 3.2 mm.
      expect(Number(m[1]) + m[2]!.match(/W/g)!.length * 3.2 * 0.944).toBeLessThan(pageWidth(svg));
    }
    expect(texts.map(m => m[2])).toContain('(cut 3)');
    expect(svg).toContain('x2="65"');
  });

  it('holds the dimensions line too — it is the widest thing on the sheet', () => {
    // 91 characters ≈ 160 mm, against the 110 mm page an 80 mm root produced.
    const svg = finTemplateSvg({
      type: 'trapezoidfinset', name: 'Main fins', finCount: 4,
      rootChord: 0.08, tipChord: 0.04, sweep: 0.03, height: 0.05, thickness: 0.003,
      crossSection: 'airfoil', tabHeight: 0.01, tabLength: 0.04, tabOffsetMethod: 'middle',
    } as ComponentNode, 'WM Goblin');
    expect(svg).toContain('root 80.0 mm · height 50.0 mm · thickness 3.0 mm · airfoil cross-section · tab 10.0 mm deep');
    expect(pageWidth(svg)).toBeGreaterThan(160);
    expect(rightmost(svg)).toBeLessThanOrEqual(pageWidth(svg));
  });

  it('still sizes to the FIN when the fin is the wider thing', () => {
    const big = finTemplateSvg({
      type: 'trapezoidfinset', name: 'F', finCount: 3,
      rootChord: 0.4, tipChord: 0.2, sweep: 0.1, height: 0.15,
    } as ComponentNode, 'X');
    // 400 mm root + two 15 mm margins, unchanged by the label block.
    expect(pageWidth(big)).toBeCloseTo(430, 1);
  });

  it('keeps the viewBox and the physical size the same number', () => {
    const svg = finTemplateSvg(small, 'X');
    const w = pageWidth(svg);
    expect(svg).toContain(`viewBox="0 0 ${w.toFixed(1)} `);
  });
});

/**
 * THE ROOT CHORD IS THE ROOT CHORD, NOT THE WIDEST POINT (audit 2026-09-22).
 *
 * For a trapezoid the template took max-x over the outline, which is the TIP's
 * trailing corner whenever sweep + tip > root. Measured on root 100 / tip 50 /
 * sweep 80 mm: the caption read "root 130.0 mm" and a middle tab was drawn at
 * 35-95 mm, where the STL and the DXF (finCutOutline) cut it at 20-80 mm — a
 * builder cutting from the paper got a tab that does not seat. Every existing
 * test used sweep + tip < root, where the two readings agree.
 */
describe('finTemplateSvg — root chord and tab agree with the cut files', () => {
  const swept: ComponentNode = {
    type: 'trapezoidfinset', name: 'Swept', finCount: 3,
    rootChord: 0.1, tipChord: 0.05, sweep: 0.08, height: 0.05, thickness: 0.003,
    tabHeight: 0.01, tabLength: 0.06, tabOffset: 0, tabOffsetMethod: 'middle',
  } as ComponentNode;
  /** Tab corners below the dashed root line, in page units. */
  const tabXs = (svg: string): [number, number] | null => {
    const rootY = Number(/<line x1="[^"]+" y1="([^"]+)"/.exec(svg)![1]);
    const d = /<path d="([^"]+)"/.exec(svg)![1]!;
    const xs = [...d.matchAll(/[ML] ([\d.-]+) ([\d.-]+)/g)]
      .filter((m) => Number(m[2]) > rootY).map((m) => Number(m[1]));
    return xs.length ? [Math.min(...xs), Math.max(...xs)] : null;
  };
  /** Page x of a physical x in mm: M (15) plus the outline's own left edge. */
  const pageX = (mm: number, minXmm = 0) => mm - minXmm + 15;
  /** The tab corners the STL/DXF contour actually cuts, in mm. */
  const cutTab = (node: ComponentNode): [number, number] => {
    const below = finCutOutline(node)!.filter((p) => p[1] < 0).map((p) => p[0] * 1000);
    return [Math.min(...below), Math.max(...below)];
  };

  it('captions the 100 mm root as 100.0, not the 130 mm tip overhang', () => {
    const svg = finTemplateSvg(swept, 'X');
    expect(svg).toContain('root 100.0 mm');
    expect(svg).not.toContain('root 130.0 mm');
  });

  it('draws the middle tab at 20-80 mm — the station the STL and DXF cut it at', () => {
    const svg = finTemplateSvg(swept, 'X');
    const [a, b] = cutTab(swept);
    expect(a).toBeCloseTo(20, 9);
    expect(b).toBeCloseTo(80, 9);
    const [x0, x1] = tabXs(svg)!;
    expect(x0).toBeCloseTo(pageX(20), 3);
    expect(x1).toBeCloseTo(pageX(80), 3);
    // ...and the dashed root reference line stops at the root, not the tip.
    expect(svg).toContain(`x2="${pageX(100).toFixed(3)}"`);
  });

  it('reads a closed freeform point list the way finCutOutline does', () => {
    // Last point repeats the first: the root chord is the point BEFORE it
    // (50 mm), not 0 — finCutOutline trims the duplicate, and so must this.
    const closed = {
      type: 'freeformfinset', name: 'FF',
      points: [[0, 0], [0.01, 0.03], [0.05, 0.02], [0.05, 0], [0, 0]],
      tabHeight: 0.005, tabLength: 0.02, tabOffset: 0, tabOffsetMethod: 'middle',
    } as unknown as ComponentNode;
    const svg = finTemplateSvg(closed, 'X');
    expect(svg).toContain('root 50.0 mm');
    const [x0, x1] = tabXs(svg)!;
    const [a, b] = cutTab(closed);
    expect([a, b]).toEqual([expect.closeTo(15, 9), expect.closeTo(35, 9)]);
    expect(x0).toBeCloseTo(pageX(a), 3);
    expect(x1).toBeCloseTo(pageX(b), 3);
  });
});

/**
 * The paper tab is CLAMPED into the root chord exactly as the STL and DXF
 * clamp it (audit 2026-09-22). It used to be drawn unclamped, so a tab hanging
 * off the leading edge printed longer than the part the cut files make.
 */
describe('tab outline — clamped into the root like the cut files', () => {
  const base = {
    type: 'trapezoidfinset', rootChord: 0.05, tipChord: 0.02, sweep: 0.01, height: 0.04,
    tabHeight: 0.008, tabLength: 0.02,
  };

  it('a tab hanging off the leading edge is cut at the leading edge', () => {
    const node = { ...base, tabOffset: -0.01, tabOffsetMethod: 'top' } as unknown as ComponentNode;
    const tab = tabOutline(node, 0.05)!;
    expect(tab.x0).toBe(0);
    expect(tab.x1).toBeCloseTo(0.01, 12);
    const below = finCutOutline(node)!.filter((p) => p[1] < 0).map((p) => p[0]);
    expect(Math.min(...below)).toBeCloseTo(tab.x0, 12);
    expect(Math.max(...below)).toBeCloseTo(tab.x1, 12);
  });

  it('a tab hanging off the trailing edge is cut at the trailing edge', () => {
    const tab = tabOutline({ ...base, tabOffset: 0.02, tabOffsetMethod: 'middle' } as unknown as ComponentNode, 0.05)!;
    expect(tab.x0).toBeCloseTo(0.035, 12);
    expect(tab.x1).toBeCloseTo(0.05, 12);
  });

  it('a tab pushed entirely off the root is not drawn at all — the cut files drop it too', () => {
    const node = { ...base, tabOffset: 0.2, tabOffsetMethod: 'top' } as unknown as ComponentNode;
    expect(tabOutline(node, 0.05)).toBeNull();
    const svg = finTemplateSvg(node, 'X');
    expect((svg.match(/<path /g) ?? []).length).toBe(1);
    expect(svg).not.toMatch(/tab [\d.]+ mm deep/);
    expect(svg).toContain('No fin tab is drawn: the 20 mm entered lies off the root.');
  });
});

describe('S7b-2 attached tab cut contour', () => {
  it.each([false, true])('ROUND3 omits the tab label when freeform endpoints are off-root (closed=%s)', (closed) => {
    const points = [[0, 0.002], [0.02, 0.04], [0.06, 0.04], [0.08, 0.003]];
    if (closed) points.push(points[0]!);
    const svg = finTemplateSvg({ type: 'freeformfinset', points, crossSection: 'rounded',
      tabLength: 0.04, tabHeight: 0.01, tabOffsetMethod: 'middle' } as ComponentNode, 'Cut');
    const d = /<path d="([^"]+)"/.exec(svg)![1]!;
    expect([...d.matchAll(/[ML] /g)]).toHaveLength(4);
    expect(svg).not.toMatch(/tab [\d.]+ mm deep/);
  });

  it.each(['trapezoidfinset', 'ellipticalfinset', 'freeformfinset'] as const)(
    '%s has one closed cut path with no cut through the tab root', (type) => {
      const node = { type, rootChord: 0.08, tipChord: 0.04, sweep: 0.02, height: 0.04,
        points: [[0, 0], [0.02, 0.04], [0.06, 0.04], [0.08, 0], [0, 0]],
        crossSection: 'airfoil', tabLength: 0.04, tabHeight: 0.01, tabOffsetMethod: 'middle',
      } as ComponentNode;
      const svg = finTemplateSvg(node, 'Cut', { tabMaxDepth: 0.006 });
      expect(svg).toContain('tab 6.0 mm deep');
      const cutGroup = /<g fill="none"[^>]*>([\s\S]*?)<\/g>/.exec(svg)![1]!;
      const paths = [...cutGroup.matchAll(/<path d="([^"]+)"/g)];
      expect(paths).toHaveLength(1);
      const d = paths[0]![1]!;
      expect(d.endsWith(' Z')).toBe(true);
      const pts = [...d.matchAll(/[ML] ([\d.-]+) ([\d.-]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
      const rootY = Number(/<line x1="[^"]+" y1="([^"]+)"/.exec(svg)![1]);
      expect(Math.max(...pts.map((p) => p[1]!)) - rootY).toBeCloseTo(6, 3);
      expect(pts.filter((p) => p[1]! > rootY).map((p) => p[0])).toEqual([75, 35]);
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
        if (a[1] === rootY && b[1] === rootY) {
          expect(Math.min(a[0]!, b[0]!) >= 75 || Math.max(a[0]!, b[0]!) <= 35).toBe(true);
        }
      }
    });
});

it.each([undefined, null])('B6 exports the implicit freeform fin with its real root and tab: %s', (points) => {
  const fin = { type: 'freeformfinset', name: 'Fins', points, tabLength: 0.03, tabHeight: 0.005 } as ComponentNode;
  const explicit = { ...fin, points: [[0, 0], [0.025, 0.05], [0.075, 0.05], [0.05, 0]] } as ComponentNode;
  expect(finTemplateSvg(fin, 'Rocket')).toBe(finTemplateSvg(explicit, 'Rocket'));
  expect(fin['points']).toBe(points);
});

/**
 * The page colour (@atestani, TRF 2026-10-11: the SVG's background shows grey
 * and turns black as a JPEG). 'transparent' must stay byte-for-byte the v0.179
 * file — the hashes were taken from it — and 'white' must add no geometry.
 * Follow-up U restores the printed ruler's original label. These ORIGINAL
 * HEAD hashes compare every byte, including the calibration notice and page
 * dimensions; no normalization or new baseline can hide a geometry change.
 */
describe('finTemplateSvg — white or transparent page', () => {
  const FIN = {
    type: 'trapezoidfinset', name: 'Main fins', finCount: 4, rootChord: 0.1, tipChord: 0.05,
    sweep: 0.03, height: 0.05, thickness: 0.003, crossSection: 'airfoil',
  } as unknown as ComponentNode;
  const GOLDEN: Array<[string, ComponentNode, string]> = [
    ['trapezoid', FIN, '6dc1d1084081622aa476bbf04fcc529dfbd6168c74fc7d44bf71da9259c7261e'],
    ['trapezoid with tab', { ...FIN, tabHeight: 0.012, tabLength: 0.04, tabOffsetMethod: 'middle', tabOffset: 0 },
      'ea7d836f28b3f813ea0130a13012ee38ba9baec00c65858cfe6ecb3950a8d012'],
    ['elliptical', { type: 'ellipticalfinset', rootChord: 0.08, height: 0.06, thickness: 0.0032 } as ComponentNode,
      '36af650e37618c23c83d6984c1c2c97bab0b421c107fa7accf2e879a622deb9b'],
  ];
  const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
  const ctx = { tabMaxDepth: 0.02 };

  it.each(GOLDEN)('%s: retains the v0.179 geometry and adds paired calibration advice', (_k, n, hash) => {
    for (const svg of [finTemplateSvg(n, 'Gö “Rocket”', ctx), finTemplateSvg(n, 'Gö “Rocket”', ctx, 'transparent')]) {
      expect(svg).toContain('exactly 50 mm (1.969 in).');
      expect(sha(svg.replace('exactly 50 mm (1.969 in).', 'exactly 50 mm.'))).toBe(hash);
    }
  });

  it.each(GOLDEN)('%s: the white page differs only by a CSS background on the root <svg>', (_k, n) => {
    const clear = finTemplateSvg(n, 'Gö “Rocket”', ctx, 'transparent');
    const white = finTemplateSvg(n, 'Gö “Rocket”', ctx, 'white');
    const [head, ...rest] = white.split('\n');
    expect(head).toMatch(/^<svg [^>]* style="background:#fff">$/);
    expect([head!.replace(' style="background:#fff"', ''), ...rest].join('\n')).toBe(clear);
    // No filled shape for a laser or CAD import to cut: the page colour is a
    // style, never a <rect>, and nothing gains a fill.
    expect(white).not.toMatch(/<rect\b/);
    expect(white.match(/fill="[^"]*"/g)).toEqual(clear.match(/fill="[^"]*"/g));
    // The 50 mm ruler is in both.
    for (const svg of [clear, white]) expect(svg).toContain('the ruler below must measure exactly 50 mm');
  });

  it('finTemplatePixelSize puts 300 pixels in every inch of the page, both ways', () => {
    const svg = finTemplateSvg(FIN, 'R', ctx, 'white');
    const wMm = Number(/width="([\d.]+)mm"/.exec(svg)![1]);
    const hMm = Number(/height="([\d.]+)mm"/.exec(svg)![1]);
    const { width, height } = finTemplatePixelSize(svg);
    expect(Math.abs(width - (wMm / 25.4) * 300)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(height - (hMm / 25.4) * 300)).toBeLessThanOrEqual(0.5);
    expect(finTemplatePixelSize(svg, 600)).toEqual({
      width: Math.round((wMm / 25.4) * 600), height: Math.round((hMm / 25.4) * 600),
    });
    // The 50 mm ruler is 590.6 px at 300 dpi.
    expect(Math.abs((50 / wMm) * width - 590.55)).toBeLessThan(0.5);
    expect(() => finTemplatePixelSize('<g/>')).toThrow('Not a fin template.');
  });
});

it.each([0.055, 0.0549997])('S7c-9 emits no zero-length edges for tab length %s m, including closure', tabLength => {
  const fin: ComponentNode = { type: 'trapezoidfinset', rootChord: 0.055, tipChord: 0.025, height: 0.035,
    sweep: 0.015, tabLength, tabHeight: 0.012 };
  const svg = finTemplateSvg(fin, 'Rocket');
  const path = svg.match(/<path d="([^"]+)"/)![1]!;
  const vertices = [...path.matchAll(/[ML] (\S+ \S+)/g)].map(match => match[1]);
  expect(vertices).toHaveLength(6);
  expect(new Set(vertices).size).toBe(vertices.length);
});
