import { useRef, useState, type RefObject } from 'react';
import { safeName } from '../services/fileName.js';
import { captureExportDownloadFallback, exportDownloadFallbackNote, saveFile, saveOutcomeNote } from '../services/saveFile.js';
import { Note } from './Note.js';
import { SAMPLE_WIDTH, drawLineSample, type LegendEntry } from '../chartLegend.js';
import { handoffFocus } from './useFocusHandoff.js';
import tokens from 'virtual:mmr-brand-tokens';

/** Caption text is prose, so the brand's display face (body text at 400). A
 *  canvas needs a concrete family list, not var(--mmr-font-display): the
 *  brand's own stack, from tokens.json. */
const CAPTION_FONT = tokens.font.display;
/** Legend labels are chart text: the data face, as the live legend sets them. */
const LEGEND_FONT = tokens.font.data;

/** The image's series key: each series' line sample (colour + dash) beside its name in the text ink. */
export interface PlotLegend {
  entries: LegendEntry[];
  /** The series' CSS stroke width (--chart-series-width). */
  strokeWidth: number;
}

function wrapText(text: string, width: number, ctx: CanvasRenderingContext2D): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > width) { lines.push(line); line = ''; }
    // A component or series name may be one long token.
    for (const char of (line ? ` ${word}` : word)) {
      if (line && ctx.measureText(line + char).width > width) { lines.push(line); line = ''; }
      line += char;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * C-E7: include identity and units in the file itself, with an opaque surface.
 * The live legend is DOM, not canvas, so the image draws its own: one row of
 * line samples under the captions, each named in the text ink, never in the
 * series colour (mmr-brand SPEC §3.2).
 */
export function plotPng(source: HTMLCanvasElement, captions: string[], background: string, ink: string,
  legend?: PlotLegend): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = source.width;
  const ctx = canvas.getContext('2d');
  if (!ctx || !source.width || !source.height) return Promise.reject(new Error('The plot canvas is unavailable.'));
  const fontSize = 14 * Math.max(1, source.width / Math.max(1, source.clientWidth || source.width));
  ctx.font = `${fontSize}px ${CAPTION_FONT}`;
  const lines = captions.flatMap(caption => wrapText(caption, canvas.width - 24, ctx));
  // Lay the legend out in rows that fit the width: sample, gap, name, gap.
  const scale = fontSize / 14;
  // The ratio the plot canvas was drawn at (uPlot: CSS size × pxRatio). The
  // samples take the plotted lines' device-px width and dash from it, so a
  // pattern in the key is the pattern on the plot at any screen ratio.
  const ratio = source.clientWidth ? source.width / source.clientWidth : scale;
  const sample = SAMPLE_WIDTH * scale;
  const labelOffset = sample + 6 * scale;
  const legendFont = `${fontSize * 0.9}px ${LEGEND_FONT}`;
  const legendItems: { x: number; row: number; entry: LegendEntry; labelLines: string[] }[] = [];
  let legendHeight = 0;
  if (legend?.entries.length) {
    ctx.font = legendFont;
    let x = 12;
    legendHeight = 1;
    for (const entry of legend.entries) {
      const w = labelOffset + ctx.measureText(entry.label).width;
      if (x > 12 && x + w > canvas.width - 12) { legendHeight++; x = 12; }
      const labelLines = wrapText(entry.label, canvas.width - x - labelOffset - 12, ctx);
      legendItems.push({ x, row: legendHeight, entry, labelLines });
      legendHeight += Math.max(0, labelLines.length - 1);
      x += w + 18 * scale;
    }
  }
  const lineHeight = fontSize * 1.5;
  const top = (lines.length + legendHeight + 1) * lineHeight;
  canvas.height = source.height + Math.ceil(top);
  ctx.fillStyle = background; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = ink; ctx.font = `${fontSize}px ${CAPTION_FONT}`;
  lines.forEach((line, i) => ctx.fillText(line, 12, (i + 1) * fontSize * 1.5));
  ctx.font = legendFont;
  for (const { x, row, entry, labelLines } of legendItems) {
    const y = (lines.length + row) * lineHeight;
    drawLineSample(ctx, x, y - fontSize * 0.35, entry, legend!.strokeWidth, scale, ratio);
    ctx.fillStyle = ink;
    labelLines.forEach((line, i) => ctx.fillText(line, x + labelOffset, y + i * lineHeight));
  }
  ctx.drawImage(source, 0, Math.ceil(top));
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob)
    : reject(new Error('The browser could not create a PNG.')), 'image/png'));
}

export function PlotImage({ container, title, captions = [], legend = [] }: {
  container: RefObject<HTMLDivElement | null>; title: string; captions?: string[];
  /** The plotted series, drawn as the image's legend. */
  legend?: LegendEntry[];
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; severity: 'info' | 'warn' } | null>(null);
  // Save completion can arrive after the branch or chart has been removed.
  const button = useRef<HTMLButtonElement>(null);
  const save = async () => {
    const receiveOutside = captureExportDownloadFallback();
    setBusy(true); setMessage(null);
    try {
      const el = container.current;
      const canvas = el?.querySelector('canvas');
      if (!el || !canvas) throw new Error('The plot canvas is unavailable.');
      const css = getComputedStyle(el);
      // Outside a themed root, the brand's light plot ground and text (tokens.json).
      const blob = await plotPng(canvas, [title, ...captions], css.getPropertyValue('--surface-1').trim() || tokens.theme.light.bg,
        css.getPropertyValue('--text-primary').trim() || tokens.theme.light.text,
        { entries: legend, strokeWidth: Number(css.getPropertyValue('--chart-series-width')) || 2 });
      const out = await saveFile(blob, { suggestedName: `${safeName(title).slice(0, 180)}.png`, mime: 'image/png',
        extensions: ['.png'], description: 'Flight plot image' });
      if (button.current) setMessage(saveOutcomeNote(out));
      else {
        const fallback = exportDownloadFallbackNote(out);
        if (fallback) receiveOutside(fallback);
      }
    } catch (e) {
      if (button.current) setMessage({ text: `Image could not be saved: ${e instanceof Error ? e.message : String(e)}`, severity: 'info' });
    } finally { if (button.current) setBusy(false); }
  };
  return <div className="plot-image-control">
    <button ref={button} className="chart-btn" disabled={busy} aria-label={`Save image: ${title}`} onClick={e => {
      handoffFocus(e.currentTarget, e.currentTarget.closest('.chart-panel')?.querySelector<HTMLButtonElement>('.chart-keyboard-controls button'));
      void save();
    }}>
      {busy ? 'Saving image…' : 'Save image'}
    </button>
    <div role="status">{message && <Note as="p" tier={message.severity === 'warn' ? 'caution' : 'information'}>{message.text}</Note>}</div>
  </div>;
}
