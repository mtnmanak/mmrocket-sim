import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { fmtSig, INITIAL_UNITS, noticeQuantity, type UnitSelection } from '../prefs/units.js';
import { finRootChord, finTabSpan } from '../tree/finTab.js';
import { finTabCutNote } from './finTabCutNote.js';
import { kernelNum, KERNEL_DEFAULT_FIN_POINTS } from '../tree/kernelDefaults.js';
import { num, numOpt } from '../tree/nodeNum.js';
import { collapseLoop, finCutContours, finCutRefusal, type SolidContext } from '../tree/solidMesh.js';
import { escapeXml as esc } from './xmlUtil.js';
import { wrapSvgLabel } from './svgLabels.js';
import { enclosingCopyCount, nameOr } from '../tree/treeModel.js';

/**
 * True-scale SVG fin templates — print at 100% (or feed to a laser cutter)
 * and cut. The SVG uses PHYSICAL millimeter units, so a browser's print
 * dialog at 100% renders the fin at its real size; a 50 mm calibration
 * ruler is included to verify the printer didn't scale.
 *
 * Geometry mirrors the engine's fin planforms:
 * - trapezoid: root at y=0, tip chord offset by sweep;
 * - elliptical: half-ellipse over the root chord;
 * - freeform: the editor's own points, leading-root → trailing-root.
 * A through-the-wall tab (when present) hangs BELOW the root line at the
 * station the kernel models, clamped into the root chord exactly as the STL
 * and DXF cut it — the root chord and the tab both come from tree/finTab.ts,
 * the readers solidMesh.finCutOutline uses.
 */

interface Pt { x: number; y: number }

/** Fin outline in meters, root chord on y=0, nose-side at x=0. */
export function finOutline(node: ComponentNode): Pt[] {
  // An absent dimension is the kernel's (tree/kernelDefaults.ts), the table
  // finCutOutline reads too, so the template and the cut files cannot draw two
  // fins (the STL and DXF tip was 25 mm where this printed 30, audit 2026-09-30).
  const n = (k: string) => kernelNum(node, k);
  switch (node.type) {
    case 'trapezoidfinset': {
      const root = n('rootChord');
      const tip = n('tipChord');
      const sweep = n('sweep');
      const height = n('height');
      return [
        { x: 0, y: 0 },
        { x: sweep, y: height },
        { x: sweep + tip, y: height },
        { x: root, y: 0 },
      ];
    }
    case 'ellipticalfinset': {
      const root = n('rootChord');
      const height = n('height');
      const pts: Pt[] = [];
      const STEPS = 64;
      for (let i = 0; i <= STEPS; i++) {
        const t = (Math.PI * i) / STEPS;
        pts.push({ x: (root / 2) * (1 - Math.cos(t)), y: height * Math.sin(t) });
      }
      return pts;
    }
    case 'freeformfinset': {
      const raw = (node['points'] as [number, number][] | undefined) ?? KERNEL_DEFAULT_FIN_POINTS;
      return raw.map(([x, y]) => ({ x, y }));
    }
    default:
      throw new Error(`Not a fin set: ${node.type}`);
  }
}

/**
 * Tab rectangle in meters (below the root line), or null — clamped into the
 * root chord, and its depth to the body radius at the tab, exactly as the STL
 * and DXF cut it (tree/finTab.ts finTabSpan).
 */
export function tabOutline(
  node: ComponentNode, rootLen: number, maxDepth?: number,
): { x0: number; x1: number; depth: number } | null {
  return finTabSpan(node, rootLen, maxDepth);
}

/**
 * The page behind the template. 'transparent' is the file this module always
 * wrote. 'white' paints the page white with a CSS `background` on the root
 * <svg>, never a filled <rect>: @atestani (TRF, 2026-10-11) found the
 * transparent page shows grey in a viewer and turns BLACK when converted to
 * JPEG — the black outline vanishes into it — while a rectangle would be one
 * more closed shape for a laser or CAD import to cut. A style is no geometry.
 */
export type FinTemplateBackground = 'white' | 'transparent';

export const FIN_CUT_OUTLINE_NOTE = 'This fin outline crosses itself or encloses no area — fix the fin points before exporting.';
export const FIN_NO_AREA_NOTE = 'This fin has no area. Set its height and root chord above zero before exporting.';
export const FIN_SEATED_NOTE = 'Where this fin sits on the body, one of its edges runs through the body, so there is no clean outline to cut. '
  + 'Move that edge clear of the body before exporting.';

/** Why this fin set gets no STL, DXF or template, in the words of what the user can change; null when it gets one. */
export function finCutNote(node: ComponentNode, ctx: SolidContext): string | null {
  if (node.type !== 'trapezoidfinset' && node.type !== 'ellipticalfinset' && node.type !== 'freeformfinset') return null;
  const refusal = finCutRefusal(finCutContours(node, ctx), node, ctx);
  if (!refusal) return null;
  return refusal === 'seated' ? FIN_SEATED_NOTE
    : refusal === 'area' && node.type !== 'freeformfinset' ? FIN_NO_AREA_NOTE : FIN_CUT_OUTLINE_NOTE;
}

/**
 * `ctx` is the exporters' own context (tree/solidContext.ts) — the template
 * reads its `tabMaxDepth`, so the paper tab is no deeper than the cut ones.
 */
export function finTemplateSvg(
  node: ComponentNode, rocketName: string, ctx: SolidContext = {},
  background: FinTemplateBackground = 'transparent', units: UnitSelection = INITIAL_UNITS, tree?: RocketTree,
): string {
  if (node.type === 'freeformfinset' && (node['points'] === undefined || node['points'] === null)) {
    node = { ...node, points: KERNEL_DEFAULT_FIN_POINTS.map(([x, y]) => [x, y]) };
  }
  const outline = finOutline(node);
  if (outline.length < 3) throw new Error('This fin set has no usable outline.');
  const mm = (m: number) => m * 1000;
  // ROOT CHORD, read by the SAME function solidMesh's finCutOutline uses
  // (tree/finTab.ts finRootChord) — this is the paper template for the part
  // that path cuts, and a template that disagrees with the cut file is worse
  // than either. It is never max-x: a fin whose tip overhangs its root (a
  // trapezoid with sweep + tip > root, or a dragged freeform tip) has a drawn
  // EXTENT longer than its chord. Taking max-x for a trapezoid printed "root
  // 130.0 mm" on a 100 mm root and put the tab 15 mm aft of where the cut
  // files put it, until the 2026-09-22 audit. It sets the tab station below,
  // the dashed root line, and the printed "root NN.N mm" caption.
  const rootLenM = finRootChord(node);
  const cutContours = finCutContours(node, ctx);
  const refusal = finCutNote(node, ctx);
  if (refusal) throw new Error(refusal);
  if (!cutContours?.length) throw new Error('This fin set has no usable outline.');
  const cutOutline = cutContours.flat();
  // The cut contour merges a tab only across root-line endpoints. Read its
  // normalized endpoints so closed freeform lists follow the same rule.
  const mounted = node.type === 'freeformfinset' && ctx.finMount;
  const tab = mounted || (Math.abs(cutOutline[0]![1]) <= 1e-7 && Math.abs(cutOutline.at(-1)![1]) <= 1e-7)
    ? tabOutline(node, rootLenM, ctx.tabMaxDepth) : null;
  const tabDepthMm = tab ? mm(tab.depth) : 0;
  // A seated root can descend below its origin without being a tab. Size the
  // page and clear its labels from the actual cut contour (audit 2026-10-11, S4b-1).
  const xs = cutOutline.map(([x]) => mm(x));
  const ys = cutOutline.map(([, y]) => mm(y));
  const belowRootMm = Math.max(0, -Math.min(...ys));

  // The tab needs no share of the page width: it is clamped into [0, root
  // chord], and the outline always spans that — its first and last points
  // are the two ends of the root.
  const minX = Math.min(0, ...xs);
  const maxX = Math.max(...xs);
  const maxY = Math.max(...ys);

  // Layout: margin, fin (flipped so height grows UP on paper), root line,
  // tab below, then the label block + calibration ruler.
  const M = 15;
  const FONT_MM = 3.2;
  const LABEL_STEP = 5;
  const RULER_MM = 50;
  /** Gap from the ruler's right end to the "50 mm" caption. */
  const CAPTION_GAP = 2;

  const count = num(node, 'finCount', 3) * enclosingCopyCount(tree, node.id);
  const thicknessM = numOpt(node, 'thickness');
  const thickness = thicknessM === undefined ? null : thicknessM * 1000;
  const cross = typeof node['crossSection'] === 'string' ? (node['crossSection'] as string) : 'square';
  const name = nameOr(node, 'Fin set');

  // The label block is built BEFORE the page is sized, because it is part of
  // what the page has to be wide enough to hold.
  const CAPTION = `${RULER_MM} mm`;
  const dim = (mm: number) => mm !== 0 && Math.abs(mm) < 1 ? fmtSig(mm, 3, 1) : mm.toFixed(1);
  const title = `${rocketName} — ${name}`;
  const quantity = `(cut ${count})`;
  const cutNote = finTabCutNote(node, tab, 'mm', ctx.tabMaxDepth);
  const details = [
    `root ${dim(rootLenM * 1000)} mm · height ${dim(maxY)} mm`
    + `${thickness !== null ? ` · thickness ${dim(thickness)} mm` : ''}`
    + ` · ${cross} cross-section${tab ? ` · tab ${dim(tabDepthMm)} mm deep` : ''}`,
    ...(cutNote ? [cutNote] : []),
    `Print at 100% — the ruler below must measure exactly ${noticeQuantity('length', RULER_MM / 1000, units)}.`,
  ];

  // THE PAGE MUST COVER THE RULER, OR THE RULER LIES.
  //
  // The width used to come from the fin geometry alone, and the outermost <svg>
  // clips to its viewport with no error: a 30 mm root chord gave a 60 mm page,
  // so the 50 mm calibration ruler (drawn from x=15 to x=65) was cut off at 60
  // and measured 45 mm on paper, under a line that says it must measure exactly
  // 50. A builder measuring 45 concludes the printer scaled to 90 %, reprints
  // at 111 %, and cuts every fin 11 % oversize — on the one artifact whose
  // entire purpose is dimensional trust in cut material. The caption vanished
  // below a ~46 mm root chord and the ruler itself below ~35 mm; the dimensions
  // line is clipped far more often than either (91 characters ≈ 160 mm against
  // the 110 mm page an 80 mm root chord produces).
  //
  // Ordinary captions are mostly lowercase and digits. User-supplied titles
  // can contain wide glyphs throughout, so allow a full em per character.
  const GLYPH_MM = FONT_MM * 0.55;
  const contentWidth = Math.max(maxX - minX,
    RULER_MM + CAPTION_GAP + CAPTION.length * GLYPH_MM,
    ...details.map(l => l.length * GLYPH_MM),
  );
  const heading = `${title} ${quantity}`;
  const titleLines = Array.from(heading).length * FONT_MM <= contentWidth
    ? [heading] : [...wrapSvgLabel(title, contentWidth, FONT_MM), quantity];
  const labelLines = [...titleLines, ...details];
  const w = contentWidth + 2 * M;
  const extraHeight = (labelLines.length - 3) * LABEL_STEP;
  const h = maxY + belowRootMm + 34 + extraHeight + 2 * M;
  const X = (v: number) => v - minX + M;
  const Y = (v: number) => M + maxY - v; // flip: y up

  // Match the DXF's separate seated lobes (audit 2026-10-11, S4b-1).
  const outlinePath = cutContours.map(collapseLoop).flatMap(contour => {
    const rounded = contour.map(([x, y]) => `${X(mm(x)).toFixed(3)} ${Y(mm(y)).toFixed(3)}`);
    const vertices = rounded.filter((point, i) => point !== rounded[i - 1]);
    if (vertices.at(-1) === vertices[0]) vertices.pop();
    return vertices.length < 3 ? [] : [`M ${vertices.join(' L ')} Z`];
  }).join(' ');
  if (!outlinePath) throw new Error('This fin set has no usable outline at the template’s precision.');

  const lines: string[] = [];
  const bg = background === 'white' ? ' style="background:#fff"' : '';
  lines.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${w.toFixed(1)}mm" height="${h.toFixed(1)}mm" viewBox="0 0 ${w.toFixed(1)} ${h.toFixed(1)}"${bg}>`);
  lines.push('<!-- MMRocket Sim fin template — PRINT AT 100% SCALE -->');
  // Cut layer: hairline outline, no fill (laser-cutter friendly).
  lines.push('<g fill="none" stroke="#000" stroke-width="0.2">');
  lines.push(`<path d="${outlinePath}"/>`);
  lines.push('</g>');
  // Root-chord reference line (dashed — fold/alignment, not a cut).
  lines.push(`<line x1="${X(0).toFixed(3)}" y1="${Y(0).toFixed(3)}" x2="${X(mm(rootLenM)).toFixed(3)}" y2="${Y(0).toFixed(3)}" stroke="#888" stroke-width="0.15" stroke-dasharray="2 1.5"/>`);

  // Label block + 50 mm calibration ruler.
  const ty = M + maxY + belowRootMm + 8;
  lines.push(`<g font-family="sans-serif" font-size="${FONT_MM}" fill="#333">`);
  labelLines.forEach((l, i) => {
    lines.push(`<text x="${M}" y="${ty + i * LABEL_STEP}">${esc(l)}</text>`);
  });
  lines.push('</g>');
  const ry = ty + 14 + extraHeight;
  lines.push(`<g stroke="#000" stroke-width="0.2">`);
  lines.push(`<line x1="${M}" y1="${ry}" x2="${M + RULER_MM}" y2="${ry}"/>`);
  for (let i = 0; i <= RULER_MM / 10; i++) {   // a tick every 10 mm, the last one AT the end
    lines.push(`<line x1="${M + i * 10}" y1="${ry - (i % 5 === 0 ? 3 : 2)}" x2="${M + i * 10}" y2="${ry}"/>`);
  }
  lines.push('</g>');
  lines.push(`<text x="${M + RULER_MM + CAPTION_GAP}" y="${ry}" font-family="sans-serif" font-size="3.2" fill="#333">${esc(CAPTION)}</text>`);
  lines.push('</svg>');
  return lines.join('\n');
}

/** The resolution of the PNG and JPG fin templates, stated in their file name. */
export const FIN_TEMPLATE_DPI = 300;

/**
 * The pixel size that renders a template at `dpi`: its page size in mm (the
 * root <svg>'s own width and height attributes) in inches, times the dots per
 * inch, each side on its own — never one side from the other through the
 * aspect ratio. The rounding moves the scale by at most half a pixel across
 * the page, 0.04 mm at 300 dpi.
 */
export function finTemplatePixelSize(svg: string, dpi = FIN_TEMPLATE_DPI): { width: number; height: number } {
  const m = /^<svg [^>]* width="([\d.]+)mm" height="([\d.]+)mm"/.exec(svg);
  if (!m) throw new Error('Not a fin template.');
  const px = (mm: string): number => Math.round((Number(mm) / 25.4) * dpi);
  return { width: px(m[1]!), height: px(m[2]!) };
}
