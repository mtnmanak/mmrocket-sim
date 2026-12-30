import type { RocketTree } from '@online-openrocket/engine';
import { effectiveSafetyLimits, safetyLimitsText } from './safetyLimits.js';
import { fmtSi, type UnitSelection } from '../prefs/units.js';
import { FIN_DRAWING_OMISSION_NOTE } from '../tree/finOutline.js';
import { maxBodyDiameter } from '../tree/scaleRocket.js';
import { escapeXml, stripXmlIllegal } from './xmlUtil.js';
import { wrapSvgLabel } from './svgLabels.js';
import { formatStability, hasAerodynamicForce, hasLoadedCg, isStabilityCaution, shownCp, shownStability, stabilityState, type DesignStaticInfo, type StabilityUnit } from './simReport.js';
import { stabilityReadout } from '../components/stabilityWording.js';
import { downloadBlob as saveBlob, type ExportReceipt } from './saveFile.js';

/**
 * 2D/3D image + model export with a data header (issue 2026-08-11a).
 * Modeled on RockSim's cert-packet exports (L3 / Tripoli Class 3 packets
 * include these), modernized: ONE true-scale SVG replaces RockSim's
 * "model" + "100% scale" pair — the width/height are physical millimetres,
 * so it prints 1:1 and still scales freely on screen — and PNG replaces the
 * bmp/xbm/xpm/pnm zoo.
 */

export interface ExportData {
  name: string;
  info: DesignStaticInfo | null;
  stabilityUnit?: StabilityUnit;
  units: UnitSelection;
  /** Measured transverse span including fins and pods (m). */
  spanM?: number;
  hiddenParts?: number;
  omittedFins?: boolean;
  surfaceOmissions?: readonly string[];
  maxDiameterM?: number | null;
  withMotors: boolean;
  omittedMotors?: readonly string[];
  unresolvedMotors?: readonly string[];
  appVersion: string;
}

/** Dec21:S7c-b9: distinguish a real 10 mm diameter from the kernel's fallback. */
export function displayMaxDiameter(tree: RocketTree, referenceDiameter: number): number | null {
  if (referenceDiameter < 0.001) return null;
  return referenceDiameter === 0.01 && maxBodyDiameter(tree) < 0.001 ? null : referenceDiameter;
}

/** RockSim-style header block: the numbers a cert reviewer wants on the page. */
export function dataHeaderLines(d: ExportData): string[] {
  return dataHeader(d).lines;
}

export function dataHeader(d: ExportData) {
  const u = d.units;
  const lines: string[] = [d.name];
  let stability: { index: number; tier: 'danger' | 'caution' } | null = null;
  const incomplete = !!(d.omittedMotors?.length || d.unresolvedMotors?.length);
  if (incomplete) {
    lines.push('Complete-loadout mass, CG and stability unavailable: some motors were refused or remain unresolved.');
    lines.push(...(d.omittedMotors ?? []).map(name => `Omitted motor mount: ${name}`));
    lines.push(...(d.unresolvedMotors ?? []).map(name => `Unresolved motor mount: ${name}`));
  }
  if (d.info) {
    const i = d.info;
    const diameter = d.maxDiameterM === undefined ? i.refDiameter : d.maxDiameterM;
    const dims = [
      `Length ${fmtSi('length', u.length, i.length, 3)} ${u.length}`,
      ...(diameter === null ? [] : [`max diameter ${fmtSi('length', u.length, diameter, 3)} ${u.length}`]),
      ...(d.spanM ? [`span ${fmtSi('length', u.length, d.spanM, 3)} ${u.length}`] : []),
    ];
    lines.push(dims.join(', '));
    if (!incomplete) lines.push(d.withMotors
      ? `Launch mass ${fmtSi('mass', u.mass, i.mass)} ${u.mass} (dry ${fmtSi('mass', u.mass, i.massEmpty)} ${u.mass})`
      : `Dry mass ${fmtSi('mass', u.mass, i.massEmpty)} ${u.mass} — no motors loaded`);
    // The CP is the SAME forward, roll-swept one the margin beside it is
    // measured from and the CP marker in the drawing sits at (shownCp). This
    // printed the theta = 0 single-plane `cp` until the 2026-09-22 audit.
    // Measured on the real kernel, a 70 mm ogive on a 300 mm x 24 mm tube with
    // two fins clocked 90 degrees headed its cert-packet image "CP 301.611 mm
    // from nose tip, margin -7.47 cal" — a margin measured from the CP at
    // 32.356 mm, which is where the drawing's own CP marker sat. And with no
    // normal force at any roll angle the CP and the margin are artefacts, not
    // answers (hasAerodynamicForce): a bare tube printed "CP 0 mm, margin
    // -6.25 cal". The header now says "no lift yet", as the tiles do.
    if (!incomplete) {
      const cp = hasAerodynamicForce(i) ? `CP ${fmtSi('length', u.length, shownCp(i), 3)} ${u.length} from nose tip` : null;
      if (hasLoadedCg(i)) {
        const cg = `CG ${fmtSi('length', u.length, i.cg, 3)} ${u.length}`;
        // A printed template carries both margin units.
        const margin = cp ? formatStability(i, d.stabilityUnit ?? 'both') : '';
        const state = cp ? stabilityState(shownStability(i), i.stabilityFloorCal, effectiveSafetyLimits(i.safetyLimits)) : null;
        if (state === 'under' || isStabilityCaution(state)) {
          stability = { index: lines.length, tier: state === 'under' ? 'danger' : 'caution' };
        }
        lines.push(cp ? `${cg}, ${cp}, margin ${state && stability ? stabilityReadout(state, margin) : margin}`
          : `${cg} from nose tip, no CP or margin — no lift yet`);
      } else {
        lines.push(`${cp ?? 'no CP — no lift yet'}, CG and margin unavailable`);
      }
    }
  }
  const limits = d.info?.safetyLimits;
  const disclosure = safetyLimitsText(limits && {
    minStaticMargin: limits.minStaticMargin, maxStaticMargin: limits.maxStaticMargin,
  }, u);
  if (disclosure) lines.push(`Current design judged against your safety limits: ${disclosure}.`);
  if (d.hiddenParts) {
    const hidden = d.hiddenParts === 1 ? '1 part is hidden.' : `${d.hiddenParts} parts are hidden.`;
    lines.push(`${hidden}${d.spanM ? ' Exterior span covers the parts shown.' : ''} Other design figures cover the whole rocket.`);
  }
  if (d.omittedFins) lines.push(FIN_DRAWING_OMISSION_NOTE);
  lines.push(...(d.surfaceOmissions ?? []));
  lines.push(`MMRocket Sim v${d.appVersion} — ${new Date().toISOString().slice(0, 10)}`);
  return { lines, stability };
}

const UNDER_STABLE_INK = '#ad2436'; // brand light --mmr-danger
const CAUTION_INK = '#855300'; // brand light --mmr-warning
const STABILITY_INK = { danger: UNDER_STABLE_INK, caution: CAUTION_INK };

/** Light-theme values for the CSS variables the schematic markup uses, and
 *  ONLY those (schematicExport.test holds the list to the markup both ways):
 *  --accent-graphic = the selection outline and the CP marker, --accent-text
 *  the CP label; --status-* = the stability-margin callout inks, S2;
 *  --launch / --launch-active / --on-accent = the loaded-motor case, its edge
 *  and its designation label, S5; --surface-1 / --text-* = the CG marker and
 *  the caliper; --surface-2 / --border / --text-secondary = the ruler gutters.
 *  A var left out of this list resolves to nothing in a standalone SVG, which
 *  for `stroke` and `fill` means the initial value — invisible, silently.
 *  The values are the mmr-brand LIGHT theme (1.0.3; 1.0.3 changed no light
 *  value this list carries) (brand/tokens.json
 *  theme.light), as styles.css maps them (response-2026-10-26b §2 A), with ONE
 *  export exception: --surface-2 bakes to mist, not white. On screen the
 *  gutters are white beside the mist stage; the export puts the drawing on a
 *  white page, so white gutters would vanish into it. Mist keeps them reading
 *  as gutters (1.16:1 with their #b3cadc edge, as the pre-brand #f2f0eb did at
 *  1.13). schematicExport.test pins every value to tokens.json. */
export const EXPORT_VARS: [string, string][] = [
  ['var(--surface-1)', '#f6faff'], // --mmr-bg (paper)
  ['var(--surface-2)', '#e5f0f8'], // --mmr-surface-2 (mist): the export exception above
  ['var(--text-primary)', '#03254f'], // --mmr-text
  ['var(--text-secondary)', '#45637b'], // --mmr-text-muted
  ['var(--border)', '#b3cadc'], // --mmr-border
  ['var(--accent-text)', '#ad3c00'], // --mmr-accent-text
  ['var(--accent-graphic)', '#ad3c00'], // light = --mmr-accent-text (the brand orange is 2.95 on white)
  // The light theme's Launch ramp and status tokens (contrastTokens.test.ts
  // holds this list to styles.css).
  ['var(--launch)', '#bb4100'], // --mmr-btn-primary-bg
  ['var(--launch-active)', '#7c2a00'], // --mmr-btn-primary-bg-active
  ['var(--on-accent)', '#ffffff'], // --mmr-btn-primary-text
  ['var(--status-good)', '#226b47'], // --mmr-success
  ['var(--status-warn)', '#855300'], // --mmr-warning
  ['var(--status-serious)', UNDER_STABLE_INK],
];

/** Dec21:S7c-10: bake only presentation values, including inline CSS. */
export function exportSvgAttribute(name: string, value: string): string {
  return /^(?:style|color|fill|stroke|stop-color|flood-color|lighting-color)$/.test(name)
    ? bakeExportColors(value) : value;
}

function bakeExportColors(value: string): string {
  for (const [token, ink] of EXPORT_VARS) value = value.split(token).join(ink);
  return value;
}

/**
 * Standalone SVG from the live schematic <svg>: identity view transform,
 * CSS variables baked to light-theme values, white background, data header
 * on top, physical size in mm so it prints at 100 % scale.
 *
 * @param svgEl      the live schematic svg element
 * @param pxPerM     the drawing's scale (viewBox px per metre)
 * @param viewW/viewH the drawing's viewBox size
 */
export function schematicSvg(
  svgEl: SVGSVGElement, pxPerM: number, viewW: number, viewH: number, d: ExportData,
): string {
  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  if (d.omittedMotors?.length || d.unresolvedMotors?.length) {
    clone.querySelectorAll('[data-loadout-figures]').forEach(node => node.remove());
  }
  // Identity view: exports always show the whole rocket, whatever the
  // on-screen zoom/pan state.
  const zoomG = clone.querySelector(':scope > g');
  zoomG?.setAttribute('transform', 'translate(0 0) scale(1)');
  // The rulers cannot be reset that way — their tick POSITIONS are already
  // resolved to px for the on-screen view, and the tick SPACING is chosen for
  // that zoom. When the view is not the fit view the schematic renders a
  // second, hidden set drawn for identity; swap it in here.
  const fitRuler = clone.querySelector('[data-ruler="fit"]');
  if (fitRuler) {
    clone.querySelector('[data-ruler="view"]')?.remove();
    fitRuler.removeAttribute('display');
  }
  const fitGrid = clone.querySelector('[data-grid="fit"]');
  if (fitGrid) {
    clone.querySelector('[data-grid="view"]')?.remove();
    fitGrid.removeAttribute('display');
  }
  // Measuring guides are a tool for reading the screen, not part of the
  // drawing (components/RulerGuides.tsx) — and their positions, like the
  // on-screen ruler's, are resolved for the zoomed view.
  clone.querySelectorAll('[data-guides], [data-caliper], [data-hover-overlay]').forEach(node => node.remove());

  for (const node of clone.querySelectorAll('*')) {
    // Only a shape that carries a cursor is touched: a change through the
    // style object rewrites the whole attribute, and the other shapes keep
    // theirs byte for byte (TreeSchematic.test.tsx, Dec21:S7c-10).
    if (/(^|;)\s*cursor\s*:/i.test(node.getAttribute('style') ?? '')) {
      (node as SVGElement).style.removeProperty('cursor');
      if (!node.getAttribute('style')?.trim()) node.removeAttribute('style');
    }
    node.removeAttribute('tabindex');
    if (node.getAttribute('role') === 'button') {
      node.removeAttribute('role');
      node.removeAttribute('aria-pressed');
      const label = node.getAttribute('aria-label');
      if (label?.startsWith('Select ')) {
        node.removeAttribute('aria-label');
        // The layout titles only the internal parts; the others keep their name here.
        if (![...node.children].some(child => child.localName === 'title')) {
          const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
          title.textContent = label.slice('Select '.length);
          node.prepend(title);
        }
      }
    }
    for (const attr of node.attributes) {
      const value = exportSvgAttribute(attr.name, attr.value);
      if (value !== attr.value) attr.value = value;
    }
    if (node.localName === 'style') node.textContent = bakeExportColors(node.textContent ?? '');
  }
  const serialized = stripXmlIllegal(new XMLSerializer().serializeToString(clone));
  // The wrapper svg re-declares size/viewBox; keep only the content.
  const inner = serialized.replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');

  // Header band: proportional to drawing width so it stays readable at any
  // physical size (a 4 m rocket printed 1:1 gets 4 m of banner).
  const fs = Math.max(11, Math.round(viewW * 0.016));
  const lineH = Math.round(fs * 1.45);
  const left = Math.round(fs * 0.8);
  const { lines, stability } = dataHeader(d);
  if (clone.querySelector('[data-wall]')) lines.push('Schematic cutaway: wall bands show thickness');
  const labels = lines.flatMap((line, i) => {
    const title = i === 0;
    const size = title ? Math.round(fs * 1.25) : fs;
    const ink = stability?.index === i ? STABILITY_INK[stability.tier] : undefined;
    return wrapSvgLabel(line, viewW - 2 * left, size).map(text => ({ text, size, title, ink }));
  });
  const headerH = lineH * (labels.length + 1);
  const totalH = viewH + headerH;

  const mm = (px: number) => (px / pxPerM) * 1000;
  const header = labels.map(({ text, size, title, ink }, i) =>
    `<text x="${left}" y="${lineH * (i + 1)}" font-size="${size}"`
    + `${title ? ' font-weight="bold"' : ''}${ink ? ` fill="${ink}"` : ''}>${escapeXml(text)}</text>`).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewW} ${totalH}"
  width="${mm(viewW).toFixed(2)}mm" height="${mm(totalH).toFixed(2)}mm"
  font-family="Arial, Helvetica, sans-serif" fill="#03254f">
  <rect x="0" y="0" width="${viewW}" height="${totalH}" fill="#ffffff"/>
  <g>${header}</g>
  <g transform="translate(0 ${headerH})">${inner}</g>
</svg>`;
}

/** Raster formats for the image exports (issue 2026-08-11b: JPG for casual
 *  users; both encode from the same white-composited canvas, so JPEG's
 *  missing alpha never shows). */
export type ImageFormat = 'png' | 'jpeg';
export const IMAGE_FORMAT_EXT: Record<ImageFormat, string> = { png: 'png', jpeg: 'jpg' };
/** Width presets for the resolution picker (RockSim capped far lower). */
export const IMAGE_WIDTHS = [1920, 3840, 7680] as const;
const JPEG_QUALITY = 0.92;

const encodeCanvas = (canvas: HTMLCanvasElement, format: ImageFormat): Promise<Blob> =>
  new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('image encode failed'))),
      `image/${format}`, format === 'jpeg' ? JPEG_QUALITY : undefined);
  });

/**
 * Rasterize an SVG string at the given pixel width. The height follows the
 * drawing's aspect ratio unless `heightPx` is given: the browser reports an
 * SVG's natural size in WHOLE CSS pixels, so the derived height can be off by
 * a pixel in 500 — nothing on a picture, 0.1 mm on a 134 mm fin template that
 * has to print true to scale.
 */
export function svgToImage(
  svgString: string, widthPx = 3840, format: ImageFormat = 'png', heightPx?: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([svgString], { type: 'image/svg+xml' }));
    const img = new Image();
    // This body runs in an EVENT CALLBACK, outside the executor: a throw here
    // neither rejects the promise nor reaches the caller's catch, so the export
    // waited forever and the ⬇ Image button went dead with nothing reported
    // (audit 2026-09-22). getContext('2d') returns null when the browser
    // refuses the canvas — the 7680 px width on a long rocket is exactly the
    // case TreeSchematic's catch was written for — and drawImage can throw.
    img.onload = () => {
      try {
        const ratio = img.naturalHeight / Math.max(1, img.naturalWidth);
        const canvas = document.createElement('canvas');
        canvas.width = widthPx;
        canvas.height = heightPx ?? Math.round(widthPx * ratio);
        const c = canvas.getContext('2d');
        if (!c) throw new Error(`the browser refused a ${canvas.width} x ${canvas.height} px canvas`);
        c.fillStyle = '#ffffff';
        c.fillRect(0, 0, canvas.width, canvas.height);
        c.drawImage(img, 0, 0, canvas.width, canvas.height);
        encodeCanvas(canvas, format).then(resolve, reject);
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('SVG rasterize failed'));
    };
    img.src = url;
  });
}

function wrapCanvasLine(text: string, c: CanvasRenderingContext2D, width: number): string[] {
  const lines: string[] = [];
  let remaining = text;
  while (c.measureText(remaining).width > width) {
    let end = 0;
    let space = 0;
    for (const ch of remaining) {
      const next = end + ch.length;
      if (end > 0 && c.measureText(remaining.slice(0, next)).width > width) break;
      if (ch === ' ') space = end;
      end = next;
    }
    const cut = space || end;
    lines.push(remaining.slice(0, cut));
    remaining = remaining.slice(cut).trimStart();
  }
  if (remaining || !lines.length) lines.push(remaining);
  return lines;
}

/**
 * Compose a 3D-view snapshot with the data header band above it.
 * The WebGL canvas must have preserveDrawingBuffer for toDataURL/drawImage.
 */
export function snapshotWithHeader(glCanvas: HTMLCanvasElement, d: ExportData, format: ImageFormat = 'png'): Promise<Blob> {
  const w = glCanvas.width;
  const fs = Math.max(12, Math.round(w * 0.016));
  const lineH = Math.round(fs * 1.45);
  const { lines, stability } = dataHeader(d);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = lineH * (lines.length + 1) + glCanvas.height;
  // Null when the browser refuses the canvas — the 7680 px width is the case —
  // named as svgToImage names it. The `!` this replaced surfaced as "Cannot set
  // properties of null (setting 'fillStyle')" (audit 2026-09-30). A rejection,
  // not a throw: the failures after this point all arrive through the promise.
  const c = canvas.getContext('2d');
  if (!c) return Promise.reject(new Error(`the browser refused a ${canvas.width} x ${canvas.height} px canvas`));
  const x = Math.min(Math.round(fs * 0.8), Math.floor(w / 4));
  const textWidth = Math.max(1, w - 2 * x);
  const wrapped = lines.flatMap((text, i) => {
    const font = `${i === 0 ? 'bold ' : ''}${i === 0 ? Math.round(fs * 1.25) : fs}px Arial, Helvetica, sans-serif`;
    c.font = font;
    const ink = stability?.index === i ? STABILITY_INK[stability.tier] : undefined;
    return wrapCanvasLine(text, c, textWidth).map(line => ({ line, font, ink }));
  });
  const headerH = lineH * (wrapped.length + 1);
  if (canvas.height !== headerH + glCanvas.height) canvas.height = headerH + glCanvas.height;
  c.fillStyle = '#ffffff';
  c.fillRect(0, 0, canvas.width, canvas.height);
  wrapped.forEach(({ line, font, ink }, i) => {
    c.fillStyle = ink ?? '#03254f'; // brand light --mmr-text
    c.font = font;
    c.fillText(line, x, lineH * (i + 1), textWidth);
  });
  c.drawImage(glCanvas, 0, headerH);
  return encodeCanvas(canvas, format);
}

/**
 * Shared save for the IMAGE export buttons. Routes through services/saveFile so
 * these get the same Save-As dialog every other export does on Chrome/Edge, and
 * the same deferred object-URL revoke everywhere else.
 *
 * Named `downloadImage` since 2026-09-08. It was `downloadBlob`, which made
 * THREE exported symbols of that name — this one, `saveFile`'s, and
 * `fileName`'s re-export of `saveFile`'s — with different signatures, imported
 * from three different paths by nine components. A fix applied to the wrong one
 * would have been invisible. This is the image-specific one: it defaults a bare
 * string to `image/svg+xml` and labels the picker "Image".
 */
export async function downloadImage(blob: Blob | string, filename: string, onFallback?: ExportReceipt): Promise<void> {
  const b = typeof blob === 'string' ? new Blob([blob], { type: 'image/svg+xml' }) : blob;
  await saveBlob(b, filename, 'Image', onFallback);
}
