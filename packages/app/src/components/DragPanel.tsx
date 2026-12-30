import { Note } from './Note.js';
import { ISA_RADIUS_M, ISA_TOP_M, usesGeopotentialIsa } from '../services/atmosphere.js';
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { noteText } from '../services/noteField.js';
import { MACH_BARROWMAN_MARGIN_THRESHOLD } from '../services/machProbe.js';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import type { DragSweep, OrkRocket, StaticInfo } from '@online-openrocket/engine';
import { usePrefs } from '../prefs/PrefsContext.js';
import { DEFAULT_DRAG_ANALYSIS, type DragAnalysisPrefs } from '../prefs/dragAnalysis.js';
import { fmtSi, niceStep, noticeQuantity, siToUi, uiToSi, type UnitSelection } from '../prefs/units.js';
import { NumField } from './NumField.js';
import { MAX_EVENT_ALTITUDE_M } from '../tree/schema.js';
import { UnitChip } from './UnitChip.js';
import { REFERENCE_DASH, chartInk, seriesStyle, slotOf } from '../chartTheme.js';
import { useChartPalette } from '../useChartPalette.js';
import { deviceDashPlugin, legendSamplePlugin } from '../chartLegend.js';
import { drawMarker } from '../flightPlotEvents.js';
import { panelHeight, panZoomPlugin, plotIsZoomed, resetPlots } from '../chartPanZoom.js';
import { formatReadout, tooltipPlugin } from '../chartTooltip.js';
import { chartSummary, nameChartCanvas } from '../chartSummary.js';
import { downloadBlob, rocketDisplayName, timedName } from '../services/fileName.js';
import { aeroModelLabel, hasAerodynamicForce, hasLoadedCg, shownCp } from '../services/simReport.js';
import { CP_AOA_DEGREES, POWER_ON_ASSUMPTION, dragTableCsv, sweepCp, type DragTableMeta } from '../services/dragTable.js';
import { GestureHints } from './FlightCharts.js';
import { rollPlaneAnalysis } from '../services/rollPlaneAnalysis.js';
import { GlossaryHelp } from './GlossaryHelp.js';
import { stabilityTerms } from '../tree/glossaryTerms.js';
import { ChartKeyboardControls } from './ChartKeyboardControls.js';
import { handoffFocus } from './useFocusHandoff.js';

/**
 * Drag analysis (RASAero-style Aero Plots): CD vs Mach with power-off/power-on
 * curves and a per-component (or per-drag-type) breakdown. A STATIC design
 * property — computed straight from the geometry, no flight needed. Collapsed by
 * default; the sweep is only computed while the panel is open (it runs ~3 aero
 * solves per Mach step).
 *
 * Honesty note surfaced in the UI: the kernel is Extended Barrowman — accurate
 * subsonic/transonic, approximate above ~Mach 1.5-2 (full supersonic fidelity
 * is the later supersonic-aero feature).
 */

// The brand chart tokens, read from CSS per theme (useChartPalette). These
// charts plot no flight quantity except stability, so every line takes the
// brand slot order with its slot's line style (seriesStyle); stability is the
// reference series, dashed 6 4. See chartTheme.ts.

interface Line {
  label: string;
  color: string;
  /** `null` is a gap — uPlot draws no line through it (a CP with no lift). */
  values: (number | null)[];
  /**
   * The line's style (undefined = solid): its slot's style from seriesStyle,
   * the next tier's style on a repeat past 8, or stability's reference dash.
   */
  dash?: number[];
}

/** The i-th line of a drag chart: slot order, each with its slot's line style. */
function lineOf(i: number, palette: readonly string[]): Pick<Line, 'color' | 'dash'> {
  const s = seriesStyle(i, palette);
  return s.dash ? { color: s.stroke, dash: s.dash } : { color: s.stroke };
}

/** Said at the end of every drag chart's canvas name — the button is above them. */
const DRAG_CSV_NOTE = 'The Drag table (.csv) download above holds the same numbers.';

/** Analysis grids stay in degrees; only their readouts follow the preference. */
function angleLabel(degrees: number, unit: string): string {
  return `${fmtSi('angle', unit, degrees * Math.PI / 180, unit === '°' ? 1 : 3)}${unit === '°' ? '' : ' '}${unit}`;
}

/** A single multi-series uPlot line chart (all series share the CD y-scale). */
function LineChart({ x, lines, title, xLabel, yLabel, height = 190, lockLegend = false, expanded = false, plotRef, onZoomChange,
  rollPlane = false, worstAngle = null, worstPlaneNote }: {
  rollPlane?: boolean;
  worstAngle?: number | null;
  worstPlaneNote?: string;
  x: number[];
  lines: Line[];
  /**
   * What the chart plots, as its heading says it — the start of the canvas's
   * spoken summary (audit 2026-09-22: the canvases were unnamed, so a screen
   * reader got the heading and the legend and never the curve).
   */
  title: string;
  xLabel: string;
  /** y-axis label (uPlot renders it in the axis gutter). */
  yLabel?: string;
  height?: number;
  /**
   * Disables the legend's click-to-hide series toggle (the live value readout
   * stays). On a single-series chart that toggle is a trap — one click blanks
   * the chart's only line (a tester's "broken percent of body length button").
   */
  lockLegend?: boolean;
  /** ⤢ state from the heading buttons: a much taller canvas (panelHeight). */
  expanded?: boolean;
  /** Receives the live uPlot instance — the heading's ↺ Reset button target. */
  plotRef?: { current: uPlot | null };
  /** Reports whether the chart is zoomed in (drives ↺'s disabled state). */
  onZoomChange?: (zoomed: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const localPlotRef = useRef<uPlot | null>(null);
  const chart = plotRef ?? localPlotRef;
  const seriesToggle = !lockLegend && lines.length > 1;
  const [, refreshSeriesControls] = useReducer((revision: number) => revision + 1, 0);
  const { prefs, resolvedTheme, daylight } = usePrefs();
  const angleUnit = prefs.units.angle;
  // Read through a ref in the plugin closure so a new callback identity per
  // parent render can't force a plot recreate (kept out of the deps below).
  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;
  const savedVisibility = useRef(new Map<string, boolean>());
  const savedWin = useRef<{ min: number; max: number; x0: number; x1: number } | null>(null);
  const summary = useMemo(() => chartSummary({
    title, x, at: (m) => rollPlane ? `${angleLabel(m, angleUnit)} roll-plane angle` : `Mach ${formatReadout(m, 3)}`,
    series: lines, source: rollPlane
      ? (worstPlaneNote ?? (worstAngle === null ? 'No defined worst plane.' : `Worst plane: ${angleLabel(worstAngle, angleUnit)}; marked by a thin vertical line.`))
      : DRAG_CSV_NOTE,
  }), [title, x, lines, rollPlane, worstAngle, worstPlaneNote, angleUnit]);
  const summaryRef = useRef(summary);
  summaryRef.current = summary;
  useEffect(() => {
    if (ref.current) nameChartCanvas(ref.current, summary);
  }, [summary]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ink = chartInk(el);

    // uPlot's tooltip reads its data coordinates, so convert the display axis
    // as well as its labels. Analysis arrays and degree indices stay intact.
    const plotAngle = (deg: number) => Number(fmtSi('angle', angleUnit, deg * Math.PI / 180, angleUnit === '°' ? 1 : 3));
    const data: uPlot.AlignedData = [rollPlane ? x.map(plotAngle) : x, ...lines.map((l) => l.values)];
    const markerAngle = worstAngle === null ? null : rollPlane ? plotAngle(worstAngle) : worstAngle;
    const chartH = () => (expanded ? panelHeight(el.clientWidth || 640, true) : height);
    const opts: uPlot.Options = {
      width: el.clientWidth || 640,
      height: chartH(),
      // Legend labels bind their toggle through cursor.bind.click (the only
      // "click" uPlot binds) — returning null unbinds it without touching
      // the legend's live readout, which rides mousemove.
      cursor: { points: { size: 6 }, ...(lockLegend ? { bind: { click: () => null } } : {}) },
      scales: { x: { time: false } },
      legend: { live: true },
      plugins: [panZoomPlugin(undefined, (u) => onZoomChangeRef.current?.(plotIsZoomed(u))), tooltipPlugin(), deviceDashPlugin(), legendSamplePlugin(),
        ...(seriesToggle ? [{ hooks: { setSeries: (_u: uPlot, _index: number | null, change: uPlot.Series) => {
          if (change.show !== undefined) refreshSeriesControls();
        } } }] : []),
        { hooks: { draw: (u) => {
          if (markerAngle === null || markerAngle < u.scales['x']!.min! || markerAngle > u.scales['x']!.max!) return;
          const ctx = u.ctx;
          const px = u.valToPos(markerAngle, 'x', true);
          // The flight charts' event marker (flightPlotEvents drawMarker): a
          // SOLID 1 px HAIRLINE in the reference ink, capped by a small
          // triangle. No series is drawn that thin, the only series in this
          // ink (stability, on the margin chart under it) is dashed 6 4, and
          // the cap tells it from the x grid's own 1 px lines. It was dotted
          // [2, 4], which the eight series styles now include (acceleration's
          // dots, chartTheme LINE_STYLES). The panel copy and the user guide
          // say "thin".
          const ratio = typeof devicePixelRatio === 'number' ? devicePixelRatio : 1;
          ctx.save(); ctx.strokeStyle = ink.reference; ctx.fillStyle = ink.reference; ctx.lineWidth = ratio; ctx.setLineDash([]);
          drawMarker(ctx, px, u.bbox.top, u.bbox.height, ratio); ctx.restore();
        } } }],
      series: [
        { label: xLabel, value: (_u, v) => formatReadout(v) },
        ...lines.map((l): uPlot.Series => ({
          label: l.label,
          show: savedVisibility.current.get(l.label) ?? true,
          stroke: l.color,
          width: ink.strokeWidth,
          ...(l.dash ? { dash: l.dash } : {}),
          value: (_u, v) => formatReadout(v),
        })),
      ],
      axes: [
        { stroke: ink.axis, grid: { stroke: ink.grid, width: 1 }, ticks: { stroke: ink.tick, width: 1 }, font: ink.font,
          // Keep uPlot's degree labels unchanged. Radian zooms need enough
          // decimals for the increment, including fractional steps like 0.25.
          ...(rollPlane && angleUnit === 'rad' ? { values: (_u: uPlot, ticks: number[], _axis: number, _space: number, incr: number) =>
            ticks.map(v => fmtSi('angle', 'rad', v, Math.max(0, Math.ceil(-Math.log10(incr)) + 1))) } : {}) },
        { stroke: ink.axis, grid: { stroke: ink.grid, width: 1 }, ticks: { stroke: ink.tick, width: 1 }, font: ink.font, size: 48, ...(yLabel ? { label: yLabel } : {}) },
      ],
    };
    const plot = new uPlot(opts, data, el);
    const x0 = data[0]![0];
    const x1 = data[0]![x.length - 1];
    const saved = savedWin.current;
    if (saved && saved.x0 === x0 && saved.x1 === x1) {
      plot.setScale('x', { min: saved.min, max: saved.max });
    }
    nameChartCanvas(el, summaryRef.current);
    chart.current = plot;
    if (seriesToggle) refreshSeriesControls();
    const obs = new ResizeObserver(() => plot.setSize({ width: el.clientWidth, height: chartH() }));
    obs.observe(el);
    return () => {
      const sc = plot.scales['x']!;
      savedWin.current = x0 != null && x1 != null && sc.min != null && sc.max != null
        ? { min: sc.min, max: sc.max, x0, x1 }
        : null;
      savedVisibility.current = new Map(lines.map((line, i) => [line.label, plot.series?.[i + 1]?.show !== false]));
      obs.disconnect();
      chart.current = null;
      plot.destroy();
    };
  }, [x, lines, xLabel, yLabel, height, lockLegend, resolvedTheme, daylight, expanded, chart, worstAngle, rollPlane, angleUnit, seriesToggle]);

  return <>
    <ChartKeyboardControls title={title} plotRef={chart} seriesToggle={seriesToggle} formatX={n => `${xLabel} ${formatReadout(n)}`} />
    <div ref={ref} role="region" aria-label={title} tabIndex={-1} className={lockLegend ? 'chart-legend-locked' : undefined} />
  </>;
}

/** N022 is a separate query: it never writes a motor, flight setting or CP. */
function RollPlaneChart({ rocket, info, aoaDeg, cpView, lenUnit, machTop, modelLimit, pending, unresolvedLoadout }: {
  rocket: OrkRocket; info: StaticInfo; aoaDeg: number; cpView: 'pct' | 'unit'; lenUnit: string;
  machTop: number; modelLimit: string | null;
  pending: boolean;
  unresolvedLoadout?: string | null;
}) {
  const { prefs } = usePrefs();
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState(0.3);
  const mach = Math.min(choice, machTop);
  const [tableOpen, setTableOpen] = useState(false);
  const cpPlot = useRef<uPlot | null>(null);
  const marginPlot = useRef<uPlot | null>(null);
  const [expanded, setExpanded] = useState({ cp: false, margin: false });
  const [zoomed, setZoomed] = useState({ cp: false, margin: false });
  const analysis = useMemo(() => {
    if (!open) return null;
    try { return rollPlaneAnalysis(rocket.aeroDiagnostics(mach, aoaDeg * Math.PI / 180), info); }
    catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
  }, [open, rocket, mach, aoaDeg, info]);
  const palette = useChartPalette();
  const cpLabel = cpView === 'pct' ? '% of length' : `${lenUnit} from nose`;
  const lines = useMemo(() => {
    if (!analysis || 'error' in analysis) return null;
    return {
      cp: [{ label: `CP (${cpLabel})`, ...lineOf(0, palette), values: analysis.cp.map((v) => v === null ? null
        : cpView === 'pct' ? v / info.length * 100 : siToUi('length', lenUnit, v)) }],
      // Stability is the brand's reference series, dashed wherever it is drawn.
      margin: [{ label: 'Stability margin (cal)', color: palette[slotOf('reference')]!, dash: REFERENCE_DASH, values: analysis.margin }],
    };
  }, [analysis, cpLabel, palette, cpView, info.length, lenUnit]);
  const angleUnit = prefs.units.angle;
  const launchCgAvailable = !unresolvedLoadout && hasLoadedCg(info);
  const conditions = `Mach ${mach}, angle of attack ${angleLabel(aoaDeg, angleUnit)}`;
  const worstPlaneNote = analysis && !('error' in analysis) && analysis.cpUniform
    ? `CP is the same in every ${analysis.cp.some((v) => v === null) ? 'defined ' : ''}roll plane (to rounding); no single worst plane.`
    : undefined;
  return <section className="chart-panel roll-plane-panel">
    <div className="chart-panel-head">
      <h3>{unresolvedLoadout ? 'CP' : 'CP and stability'} vs roll-plane angle{modelLimit && <span className="chart-model-limit"> — {modelLimit}</span>}</h3>
      <button className="file-btn" aria-expanded={open} onClick={() => setOpen(!open)} disabled={pending}
        title={pending ? 'Waiting for design edits to settle.' : undefined}>
        {open ? 'Hide roll-plane charts' : 'Show CP vs roll-plane angle'}
      </button>
    </div>
    {/* Always mounted, empty while the panel is closed (audit 2026-09-22; cloud lane 11): the
        analysis runs in the very render that opens the panel, so a region mounted with the panel
        would arrive with its text already in place, which is announced unreliably. */}
    <div className="roll-plane-alert" role="alert">
      {analysis && 'error' in analysis && <Note as="p" tier="danger">Roll-plane CP could not be computed: {analysis.error}</Note>}
    </div>
    {open && <>
      <label className="motor-inline-label">Roll-plane Mach
        <select value={mach} onChange={(e) => setChoice(Number(e.target.value))} style={{ marginLeft: 4 }} disabled={pending}
          title={pending ? 'Waiting for design edits to settle.' : undefined}>
          {[0.3, 0.5, 0.8, 1, 1.2, 1.5, 2, 3, 4, 5, 10, 25].filter((m) => m <= machTop).map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
      </label>
      <Note as="p" tier="information" className="motor-db-meta">
        <strong>Sampling:</strong> {conditions}, 360 planes at {angleLabel(1, angleUnit)} steps. The Angle of attack selector above sets the angle here.
        {' '}Air: sea level at {noticeQuantity('temperature', 293.15, prefs.units)}, independent of the drag sweep&apos;s Conditions choice.
        {' '}Launch CG: {launchCgAvailable ? `${noticeQuantity('length', info.cg, prefs.units)} from nose` : 'unavailable'};
        {' '}launch mass: {unresolvedLoadout ? 'unavailable' : noticeQuantity('mass', info.mass, prefs.units)}.
        {!unresolvedLoadout && <>{' '}{launchCgAvailable ? 'The margin uses this launch CG at every plane; CG changes as propellant burns.'
          : 'The roll-plane margin needs a defined launch CG.'}</>}
        {' '}This is a diagnostic view; no flight changes. Roll-plane angle is the direction around the body, not roll rate.
        {aoaDeg > 0 && <> Above the fins&apos; stall angle the CP is not validated; the selector stops at {angleLabel(20, angleUnit)}.</>}
      </Note>
      {unresolvedLoadout && <Note as="p" tier="caution">
        Complete-loadout mass, CG and stability unavailable ({unresolvedLoadout}). With all assigned motors, the rocket can have more mass and less stability margin.
      </Note>}
      {analysis && !('error' in analysis) && lines && <>
          <p className="motor-db-meta">
            {analysis.worstAngle === null ? worstPlaneNote ?? 'No defined worst plane.' : <>
              <strong>Worst plane: {angleLabel(analysis.worstAngle, angleUnit)}</strong>, marked by a thin vertical line on {unresolvedLoadout ? 'the CP chart' : 'both charts'}.
              {' '}CP: {fmtSi('length', lenUnit, analysis.cp[analysis.worstAngle]!, 3)} {lenUnit} from nose
              {unresolvedLoadout ? '.' : <>; margin: {formatReadout(analysis.margin[analysis.worstAngle], 4)} cal.</>}
            </>}
            {' '}When shown, the marker uses the kernel&apos;s forward-most CP among planes with positive normal-force slope at these sampling conditions,
            {' '}the convention of the app&apos;s static stability margin (stat tiles).
            {!unresolvedLoadout && <> Flight uses the CP of the plane the airflow is in, so a flight can show more margin than this worst plane.</>}
          </p>
          {analysis.noLift.some(Boolean) && <p className="motor-db-meta"><strong>No lift in this plane:</strong>{' '}
            {analysis.noLift.every(Boolean) ? 'every sampled angle' : analysis.angles.filter((i) => analysis.noLift[i]).slice(0, 12).map((i) => angleLabel(i, angleUnit)).join(', ')}
            {analysis.noLift.filter(Boolean).length > 12 && !analysis.noLift.every(Boolean) ? ', and more' : ''}.
            {' '}These planes appear as gaps. The plane data lists every sampled angle.</p>}
          {analysis.cp.some((v, i) => v === null && !analysis.noLift[i]) && <p className="motor-db-meta">
            Some planes have no defined CP; their {unresolvedLoadout ? 'CP appears as gaps in the chart' : 'CP and margin appear as gaps in the charts'} and plane data.
          </p>}
          <div className="chart-panel-head"><h4>CP position vs roll-plane angle ({cpLabel}) — {conditions}</h4>
            <ChartHeadButtons chart="roll-plane CP" zoomed={zoomed.cp} expanded={expanded.cp} plot={cpPlot}
              onToggleExpand={() => setExpanded({ ...expanded, cp: !expanded.cp })} /></div>
          <LineChart x={analysis.angles} lines={lines.cp} rollPlane worstAngle={analysis.worstAngle} worstPlaneNote={worstPlaneNote}
            plotRef={cpPlot} expanded={expanded.cp} onZoomChange={(cp) => setZoomed((prev) => prev.cp === cp ? prev : { ...prev, cp })}
            title={`CP vs roll-plane angle (${cpLabel}) — ${conditions}`} xLabel={`Roll-plane angle (${angleUnit})`} yLabel={cpLabel} lockLegend />
          {!unresolvedLoadout && <><div className="chart-panel-head"><h4>Stability margin vs roll-plane angle (cal) — {conditions}</h4>
            <ChartHeadButtons chart="roll-plane stability" zoomed={zoomed.margin} expanded={expanded.margin} plot={marginPlot}
              onToggleExpand={() => setExpanded({ ...expanded, margin: !expanded.margin })} /></div>
          <LineChart x={analysis.angles} lines={lines.margin} rollPlane worstAngle={analysis.worstAngle} worstPlaneNote={worstPlaneNote}
            plotRef={marginPlot} expanded={expanded.margin} onZoomChange={(margin) => setZoomed((prev) => prev.margin === margin ? prev : { ...prev, margin })}
            title={`Stability margin vs roll-plane angle (cal) — ${conditions}`} xLabel={`Roll-plane angle (${angleUnit})`} yLabel="Margin (cal)" lockLegend /></>}
          <details onToggle={(e) => setTableOpen(e.currentTarget.open)}>
            <summary>Show plane data</summary>
            {tableOpen && <div className="comparison-table-scroll" role="region" aria-label="Roll-plane samples" tabIndex={0}>
              <table><caption>{conditions}{!unresolvedLoadout && '; launch CG held fixed'}</caption>
                <thead><tr><th scope="col">Plane ({angleUnit})</th><th scope="col">CP ({cpLabel})</th>{!unresolvedLoadout && <th scope="col">Margin (cal)</th>}</tr></thead>
                <tbody>{analysis.angles.map((angle) => <tr key={angle}><td>{fmtSi('angle', angleUnit, angle * Math.PI / 180, angleUnit === '°' ? 1 : 3)}{angle === analysis.worstAngle ? ' · worst' : ''}</td>
                  <td>{analysis.cp[angle] === null ? analysis.noLift[angle] ? 'No lift in this plane' : 'CP not defined' : formatReadout(lines.cp[0]!.values[angle])}</td>
                  {!unresolvedLoadout && <td>{formatReadout(analysis.margin[angle])}</td>}</tr>)}</tbody>
              </table>
            </div>}
          </details>
        </>}
    </>}
  </section>;
}

/**
 * The ↺ Reset / ⤢ Expand pair that rides in each drag-chart heading row —
 * the headings already exist, so discoverability costs no vertical space.
 * These charts are independent (no sync group), so each pair acts on its
 * own chart only — and so each pair is NAMED for its chart (audit
 * 2026-09-22): all three said "Reset chart view" and "Expand chart", six
 * buttons with two names.
 */
function ChartHeadButtons({ chart, zoomed, expanded, plot, onToggleExpand }: {
  /** The chart in words, lower case: "drag coefficient". */
  chart: string;
  zoomed: boolean;
  expanded: boolean;
  plot: { current: uPlot | null };
  onToggleExpand: () => void;
}) {
  return (
    <span className="chart-head-btns">
      <button className="chart-btn" disabled={!zoomed}
        onClick={event => {
          const chartPlot = plot.current;
          if (!chartPlot) return;
          handoffFocus(event.currentTarget, chartPlot.root.parentElement);
          resetPlots([chartPlot]);
        }}
        title="Show the full range again (same as double-clicking the chart)"
        aria-label={`Reset the ${chart} chart view`}>↺</button>
      <button className="chart-btn" onClick={onToggleExpand} aria-pressed={expanded}
        title={expanded ? 'Restore chart size' : 'Expand chart (taller)'}
        aria-label={expanded ? `Restore the ${chart} chart size` : `Expand the ${chart} chart`}>
        {expanded ? '⤡' : '⤢'}
      </button>
    </span>
  );
}

/**
 * Which atmosphere the sweep runs in.
 *
 * - `sealevel` — send NO `machAlt`, so the kernel uses `FlightConditions`'
 *   own default atmosphere (101325 Pa at 293.15 K). This is the historical
 *   behaviour and stays bit-identical to it: measured max |ΔCD| = 0 across a
 *   60-point sweep between `dragSweep({machMax})` and
 *   `dragSweep({machMax, machAlt: undefined})`.
 * - `altitude` — one ISA altitude for every Mach point.
 * - `file` — the design's own Mach-Alt table (a .CDX1 `<MachAlt>` import).
 *
 * NOTE the small discontinuity this implies, and why "sea level" is not the
 * same row as "altitude 0": ISA sea level is 288.15 K, the kernel default is
 * 293.15 K, and that 5 K is worth up to 0.0017 in CD (measured on the ARCAS
 * fixture, biggest subsonic). Entering 0 therefore falls back to the default
 * rather than manufacturing a second, almost-identical curve.
 */
type Conditions = DragAnalysisPrefs['conditions'];

/** `[mach, altitude m]` pairs — the shape `DragSweepOptions.machAlt` takes. */
type MachAlt = [number, number][];

/**
 * One comma-free sentence naming the atmosphere a curve was computed in.
 * Printed under the CD chart and into the CSV metadata header. On-screen
 * notices pair units; the CSV retains its established format. Both describe
 * the same sampling conditions — the failure that put a mislabeled
 * curve on The Rocketry Forum was exactly a chart and a file disagreeing about
 * what produced them. Commas are avoided for the same reason the design-name
 * line avoids them (naive CSV parsers read them as cells). The CSV's copy has
 * its typography folded to ASCII (services/dragTable.ts) — the same words, "20 degC" for
 * "20 °C" — so the file opens clean in Excel.
 */
function conditionsText(mode: Conditions, altM: number, table: MachAlt | undefined, altUnit: string, correctedIsa: boolean, units?: UnitSelection): string {
  // fmtSi's precision ladder gives sub-1 values three decimals, so a sea-level
  // row would print as "0.000". Zero is just zero.
  const ceiling = correctedIsa ? ISA_RADIUS_M * ISA_TOP_M / (ISA_RADIUS_M - ISA_TOP_M) : 84500;
  const ceilingNote = (max: number) => max > ceiling
    ? ` (atmosphere conditions above ${units
      ? noticeQuantity('altitude', correctedIsa ? 86000 : 84500, units)
      : `${correctedIsa ? '86' : '84.5'} km`} are held at that layer)` : '';
  const fmtAlt = (v: number) => units ? noticeQuantity('altitude', v, units) : v === 0 ? '0' : fmtSi('altitude', altUnit, v);
  if (mode === 'file' && table && table.length > 0) {
    const machs = table.map(([m]) => m);
    const alts = table.map(([, a]) => a);
    return `file Mach-Alt table — ${table.length} points from Mach ${Math.min(...machs)} to ${Math.max(...machs)}`
      + ` (${fmtAlt(Math.min(...alts))}–${fmtAlt(Math.max(...alts))}${units ? '' : ` ${altUnit}`} ISA)` + ceilingNote(Math.max(...alts));
  }
  if (mode === 'altitude' && altM > 0) {
    return `ISA at ${fmtAlt(altM)}${units ? '' : ` ${altUnit}`}` + ceilingNote(altM);
  }
  return units
    ? `sea level (${noticeQuantity('pressure', 101325, units)}; ${noticeQuantity('temperature', 293.15, units)} — the kernel default)`
    : 'sea level (101325 Pa; 20 °C — the kernel default)';
}

/**
 * The forward CP the rest of the app flies on (simReport.shownCp), when this
 * design's CP depends on its roll angle — null when it does not.
 *
 * `dragSweep` measures CP in ONE roll plane, the fins as drawn; the tiles, the
 * views and every margin use the forward-most CP over all roll angles. With
 * three or more fins the two are one number. With fewer, or a part off the
 * axis, they are not, and the curve moves with a cosmetic clocking: measured
 * on the real kernel, a 70 mm ogive on a 300 mm x 24 mm tube with two fins
 * charts 8.7 % of length with the fins at 0 degrees and 81.4 % at 90, while the
 * app shows 8.7 % for both (audit 2026-09-22). The engine has no swept CP per
 * Mach to plot instead, so the chart and the file say which plane they are.
 * The 1e-9 is StatTiles' own "the plane differs" test.
 */
function rollDependentCp(info: StaticInfo): number | null {
  const worst = info.cpWorst;
  return worst !== undefined && Math.abs(worst - info.cp) > 1e-9 ? shownCp(info) : null;
}

/** Downloads the Drag table (.csv): the text is services/dragTable.ts's. */
async function exportCsv(sweep: DragSweep, meta: DragTableMeta) {
  await downloadBlob(new Blob([dragTableCsv(sweep, meta)], { type: 'text/csv' }),
    timedName(meta.design, 'drag-table', 'csv'));
}

type DragChartId = 'cd' | 'cp' | 'cna' | 'breakdown';

type SweepResult = DragSweep | { error: string };

/**
 * How long the rocket must stay unchanged, while the panel is open, before a
 * new one is swept (see `sweepRocket` in DragPanel). Exported for the tests.
 */
export const DRAG_SWEEP_IDLE_MS = 300;

/**
 * Each rocket handle's LAST sweep, per slot (0 degrees, and the CP chart's
 * angle), keyed by the options it ran with. Design unmounts the panel on every
 * workspace switch while App keeps the rocket, so without this every return
 * to Design with the panel open re-ran the same sweep at once (CFG-3 review,
 * finding 1). One entry per handle, like the useMemo it backs: going back to
 * an earlier range or altitude sweeps again, as it always did. A WeakMap, so
 * a handle the app has dropped takes its sweep with it.
 */
const lastSweeps = { zero: new WeakMap<OrkRocket, { key: string; value: SweepResult }>(), aoa: new WeakMap<OrkRocket, { key: string; value: SweepResult }>() };
function sweepOnce(slot: keyof typeof lastSweeps, rocket: OrkRocket, opts: Parameters<OrkRocket['dragSweep']>[0]): SweepResult {
  const key = JSON.stringify(opts);
  const hit = lastSweeps[slot].get(rocket);
  if (hit && hit.key === key) return hit.value;
  let value: SweepResult;
  try {
    value = rocket.dragSweep(opts);
  } catch (e) {
    value = { error: e instanceof Error ? e.message : String(e) };
  }
  lastSweeps[slot].set(rocket, { key, value });
  return value;
}

/** The highest Max Mach the Barrowman models are offered (the menu stops here). */
const CLASSIC_MACH_MAX = 5;

/**
 * The sweep-altitude box. What is TYPED is held until the box lets go of focus
 * (blur, or Enter — NumField blurs itself on Enter), and only then handed on
 * to become the sweep's altitude (audit 2026-09-22, Performance).
 *
 * NumField commits every draft that parses, and each altitude is a new
 * atmosphere, so each keystroke re-ran the whole sweep synchronously in
 * render: typing "10000" at Mach 25 swept five times — 1.3-1.6 s of a frozen
 * page on LEM-IV with the real kernel, 210-390 ms a keystroke, four of them
 * for altitudes nobody asked about (1, 10, 100, 1000 ft). Now the keystrokes
 * cost ~1 ms each and the one sweep runs when the box is left.
 *
 * A STEP is not typing, and sweeps at once whether or not the box has focus:
 * ▴/▾ and ArrowUp/ArrowDown are each one deliberate altitude, not a keystroke
 * on the way to one. Telling them apart by focus alone was not enough (review
 * of this fix): NumField keeps focus through a spinner click and steps on the
 * arrow keys, so a box the user had clicked into stepped to 600 ft while the
 * chart and its caption stayed at sea level until blur. What marks typing is
 * the input's change event — NumField's only path from a keystroke to
 * onCommit; a step reaches onCommit with none — so the wrapper flags it on the
 * way down (capture) and clears it on the way back up. A step also drops any
 * typed altitude still held: NumField stepped FROM that draft, so the step's
 * commit already carries it.
 *
 * Held state lives HERE, not in the panel, so a box that goes away while
 * focused takes its unfinished edit with it rather than leaving it to surface
 * later.
 */
function SweepAltitudeBox({ altM, altUnit, onCommit }: {
  /** The altitude being swept (m); 0 is sea level. */
  altM: number;
  altUnit: string;
  onCommit: (altM: number) => void;
}) {
  const [held, setHeld] = useState<number | null>(null);
  const wrapRef = useRef<HTMLSpanElement>(null);
  /** True only while the input's change event is being handled (see above). */
  const typing = useRef(false);
  // Blank IS sea level: blank, 0 and anything below it sweep the default.
  const toSi = (v: number | null) => (v !== null && v > 0 ? uiToSi('altitude', altUnit, v) : 0);
  return (
    // `inline-numfield` makes the input fill this 96 px wrapper (styles.css);
    // outside a `.field` nothing else sizes it. React's onBlur is focusout,
    // so it hears the input inside; its onChange likewise hears the input's.
    <span ref={wrapRef} className="inline-numfield" style={{ width: 96 }}
      onChangeCapture={() => {
        typing.current = true;
        // Dec21:S3b-5: only this draft can supply a new altitude on blur.
        setHeld(null);
      }}
      onChange={() => { typing.current = false; }}
      onBlur={() => {
        if (held === null) return;
        setHeld(null);
        onCommit(held);
      }}>
      <NumField
        ariaLabel={`Sweep altitude (${altUnit})`}
        max={siToUi('altitude', altUnit, MAX_EVENT_ALTITUDE_M)}
        validate={(v) => Number.isFinite(toSi(v))}
        value={altM > 0 ? siToUi('altitude', altUnit, altM) : undefined}
        step={niceStep(siToUi('altitude', altUnit, 100))}
        nullable
        // Blank IS sea level, so a spinner on the blank box steps
        // from 0 (NumField reads the base out of the placeholder).
        placeholder="0"
        onCommit={(v) => {
          // Typed into the box it has focus in: wait for the blur. Anything
          // else — a step, or a value set with the box unfocused — sweeps now.
          if (typing.current && wrapRef.current?.contains(document.activeElement)) {
            setHeld(toSi(v));
            return;
          }
          setHeld(null);
          onCommit(toSi(v));
        }}
      />
    </span>
  );
}

export function DragPanel({ rocket, supersonicModel, hybridModel, effectiveKbf, aeroLabel, designName, fileMachAlt, unresolvedLoadout, multiStage = false, multipleMotors = false, open: openProp, onOpenChange }: {
  rocket: OrkRocket;
  /** Serial and parallel stages both count. */
  multiStage?: boolean;
  multipleMotors?: boolean;
  /**
   * Controlled open state. Design holds it (CFG-SPEC B2) so the panel stays as
   * the user left it across workspace switches for the session; omitted, the
   * panel keeps its own, collapsed at first.
   */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Whether the opt-in supersonic aero model is active. */
  supersonicModel?: boolean;
  hybridModel?: boolean;
  effectiveKbf?: boolean;
  /**
   * The FULL model label for the CSV metadata header. Passed in rather than
   * reassembled here: the panel is handed only the supersonic half, and read
   * the Kbf half straight from prefs — which stopped being the same thing once
   * the vitals strip could override the model for a session, so an 'eb' sweep
   * would have exported a header claiming "+ Rogers Kbf".
   */
  aeroLabel?: string;
  /** Design name for the CSV metadata header (tree.name at the call site). */
  designName?: string;
  /** A motor reference the current loadout could not resolve. */
  unresolvedLoadout?: string | null;
  /**
   * The design's own Mach-Alt conditions table, when it came from a RASAero
   * .CDX1 that carries one (`importCdx1(...).machAlt`). The saved Conditions
   * choice uses this table when available and falls back to sea level for
   * designs without one.
   */
  fileMachAlt?: MachAlt;
}) {
  const [ownOpen, setOwnOpen] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const exportSequence = useRef({ value: 0 });
  const open = openProp ?? ownOpen;
  const setOpen = (next: boolean) => { setOwnOpen(next); onOpenChange?.(next); };
  const { prefs, editPrefs } = usePrefs();
  const settings = prefs.dragAnalysis ?? DEFAULT_DRAG_ANALYSIS;
  const { machMax, altM, mode, cpView } = settings;
  const hasFileTable = !!fileMachAlt?.length;
  const conditions = settings.conditions === 'file' && !hasFileTable ? 'sealevel' : settings.conditions;
  const updateSettings = (patch: Partial<DragAnalysisPrefs>) => {
    editPrefs(latest => ({ ...latest, dragAnalysis: { ...(latest.dragAnalysis ?? DEFAULT_DRAG_ANALYSIS), ...patch } }));
  };
  // ⤢-expanded charts and which are zoomed in (per-chart: these three don't
  // share an x window, unlike the flight group). Session-only, not persisted.
  const [bigCharts, setBigCharts] = useState<Set<DragChartId>>(new Set());
  const [zoomedCharts, setZoomedCharts] = useState<Set<DragChartId>>(new Set());
  /**
   * The CP chart's angle of attack, degrees (CP_AOA_DEGREES: 0-20 only).
   * Session-only and NOT in prefs, so the panel always opens at 0 — exactly
   * the chart it drew before the selector existed. It moves the CP chart and
   * the CSV's extra cp column only: the drag charts stay at 0, and no flight
   * reads it.
   */
  const [cpAoa, setCpAoa] = useState<number>(0);
  const cdPlot = useRef<uPlot | null>(null);
  const cnaPlot = useRef<uPlot | null>(null);
  const cpPlot = useRef<uPlot | null>(null);
  const bdPlot = useRef<uPlot | null>(null);
  const toggleBig = (id: DragChartId) => {
    setBigCharts((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const noteZoom = (id: DragChartId) => (zoomed: boolean) => {
    setZoomedCharts((prev) => {
      if (prev.has(id) === zoomed) return prev;
      const next = new Set(prev);
      if (zoomed) next.add(id);
      else next.delete(id);
      return next;
    });
  };
  const C = useChartPalette();
  const lenUnit = prefs.units.length;
  const altUnit = prefs.units.altitude;

  // High-Mach ranges only make sense with the supersonic model on. The range
  // the sweep runs to is DERIVED, here in render (audit 2026-09-22). Clamped by
  // the effect alone it arrived one render late, and App rebuilds the rocket
  // when the model changes — so switching the supersonic model off at Mach 25
  // swept the new Barrowman handle all the way to Mach 25 first, then again to
  // 5 (LEM-IV, real kernel: 350-540 ms, against 160 for the one sweep to 5).
  // Dec21:S3b-b7: keep the stored choice for tabs and models that can use it.
  const machTop = supersonicModel ? machMax : Math.min(machMax, CLASSIC_MACH_MAX);
  // The model's limitation rides IN the chart's title (D7 §5, R27), not only in
  // a footnote under the third chart: same conditions as those footnotes.
  const hybridLimit = 'Hybrid (experimental): flight accuracy not established';
  const cdLimit = hybridModel ? hybridLimit
    : !supersonicModel && machTop > 1.5 ? 'Barrowman estimate above Mach 1.5, approximate' : null;
  const cpLimit = hybridModel ? hybridLimit : supersonicModel ? null
    : 'Barrowman: body CP frozen above Mach 1' + (machTop > MACH_BARROWMAN_MARGIN_THRESHOLD
      ? '. Above about Mach 2, CP can be too far forward and show too little stability margin.' : '');
  const cnaLimit = hybridModel ? hybridLimit
    : !supersonicModel ? 'Barrowman: body normal-force slope is Mach-independent; fins vary with Mach' : null;
  /**
   * The conditions table handed to the kernel. `undefined` — never `[]` — for
   * the default, because an empty array would still be a table: the engine
   * treats a present, non-empty machAlt as "pin the ISA atmosphere" and
   * anything else as "leave FlightConditions alone".
   */
  // Keyed on the table's CONTENT, not the prop's identity: a call site that
  // rebuilds the array each render would otherwise invalidate the memo below
  // every time and re-run a sweep that costs ~150 ms at Mach 25.
  const fileKey = fileMachAlt && fileMachAlt.length > 0 ? JSON.stringify(fileMachAlt) : '';
  const machAlt = useMemo<MachAlt | undefined>(() => {
    if (conditions === 'file') return fileKey ? JSON.parse(fileKey) as MachAlt : undefined;
    // Two rows at the same altitude = a constant atmosphere at every Mach the
    // sweep can reach (the engine interpolates between rows and clamps
    // outside them, so the ceiling only has to exceed machMax).
    if (conditions === 'altitude' && altM > 0) return [[0, altM], [100, altM]];
    return undefined;
  }, [conditions, fileKey, altM]);

  /**
   * The rocket the sweep runs on (CFG-3 review, finding 1). On Design the
   * panel sits under a tree that rebuilds the rocket on every edit — NumField
   * commits each keystroke, a schematic drag each pointer move — and a sweep
   * costs ~160 ms to Mach 5 and 350-540 ms to Mach 25 (LEM-IV, real kernel),
   * synchronously in render. So a NEW rocket arriving while the panel is open
   * and nothing else about the sweep changed waits for the edits to stop
   * (DRAG_SWEEP_IDLE_MS) and is swept once; the charts keep the last design's
   * curves until then. Anything else that re-runs the sweep anyway — opening
   * the panel, the range, the conditions, the CP angle, the aero model or the
   * availability of a complete loadout — takes the current rocket at once.
   * The numbers are the kernel's, unchanged:
   * only WHEN the sweep runs moved.
   */
  const aeroMode = hybridModel ? 'hybrid' : supersonicModel ? 'supersonic' : 'classic';
  const kbfActive = effectiveKbf ?? prefs.rogersKbf ?? true;
  const sweepInputs = JSON.stringify([open, machTop, machAlt, cpAoa, aeroMode, kbfActive, Boolean(unresolvedLoadout)]);
  useLayoutEffect(() => {
    const sequence = exportSequence.current;
    setExportError(null);
    return () => { sequence.value++; };
  }, [designName, rocket, sweepInputs]);
  const qualifyPowerOn = multiStage || multipleMotors;
  const [settled, setSettled] = useState({ rocket, inputs: sweepInputs, qualifyPowerOn });
  const pending = open && settled.rocket !== rocket && settled.inputs === sweepInputs;
  const sweepRocket = pending ? settled.rocket : rocket;
  const sweepQualifiesPowerOn = pending ? settled.qualifyPowerOn : qualifyPowerOn;
  useEffect(() => {
    if (!open) return;
    if (!pending) {
      if (settled.rocket !== rocket || settled.inputs !== sweepInputs || settled.qualifyPowerOn !== qualifyPowerOn) {
        setSettled({ rocket, inputs: sweepInputs, qualifyPowerOn });
      }
      return;
    }
    const t = setTimeout(() => setSettled({ rocket, inputs: sweepInputs, qualifyPowerOn }), DRAG_SWEEP_IDLE_MS);
    return () => clearTimeout(t);
  }, [open, pending, rocket, settled, sweepInputs, qualifyPowerOn]);

  // Only pay the sweep cost while the panel is open. Recomputes when the design
  // (rocket handle), the range or the conditions change — and not on a return
  // to Design with the same rocket: sweepOnce keeps each handle's last answer.
  const sweep = useMemo<SweepResult | null>(() => {
    if (!open) return null;
    // Default conditions pass the options object they always did — no
    // machAlt key at all, so the kernel path is byte-for-byte the old one.
    return sweepOnce('zero', sweepRocket, machAlt ? { machMax: machTop, machAlt } : { machMax: machTop });
  }, [open, sweepRocket, machTop, machAlt]);

  /**
   * The SAME sweep at the CP chart's angle of attack — run only for an angle
   * above 0 (at 0 the main sweep IS the answer, so the kernel is called exactly
   * as it was before the selector existed). Same Mach grid and conditions, so
   * its points line up with the 0-degree curve index for index.
   *
   * CP POLICY, stated: this is the kernel's reported CP in the sweep's ONE roll
   * plane (theta = 0, the fins as drawn) — the policy the existing CP-vs-Mach
   * chart already uses — NOT the forward-most CP over all roll angles that the
   * stat tiles and every margin use (simReport.shownCp). The engine has no
   * swept-over-roll CP per Mach; the two are one number for three or more
   * fins, and for a roll-dependent design the caption below (rollDependentCp)
   * still quotes the forward CP the app flies on. Up to 20 degrees the reported
   * CP equals the force-consistent Cm·d/CN (measured 2026-10-07).
   */
  const aoaSweep = useMemo<SweepResult | null>(() => {
    if (!open || cpAoa <= 0) return null;
    return sweepOnce('aoa', sweepRocket, machAlt
      ? { machMax: machTop, machAlt, aoaDeg: cpAoa }
      : { machMax: machTop, aoaDeg: cpAoa });
  }, [open, cpAoa, sweepRocket, machTop, machAlt]);
  const aoaCpSweep = aoaSweep && !('error' in aoaSweep) ? aoaSweep : null;
  const cpAngleTitle = cpAoa > 0 ? ` at ${angleLabel(aoaCpSweep ? cpAoa : 0, prefs.units.angle)} angle of attack` : '';

  const correctedIsa = usesGeopotentialIsa({ aeroMode, effectiveKbf: kbfActive });
  const condText = conditionsText(conditions, altM, fileMachAlt, altUnit, correctedIsa, prefs.units);

  // The design's static figures, read only while a sweep is showing: the CP
  // chart needs the length to scale by, and the roll note below needs the
  // single-plane and swept CPs.
  const hasSweep = Boolean(sweep && !('error' in sweep));
  const showPowerOnAssumption = sweepQualifiesPowerOn && !!sweep && !('error' in sweep) && sweep.hasNozzle;
  const info = useMemo<StaticInfo | null>(() => {
    if (!hasSweep) return null;
    try {
      return sweepRocket.staticInfo();
    } catch {
      return null;
    }
  }, [hasSweep, sweepRocket]);
  const rollNote = info ? rollDependentCp(info) : null;

  // CP as % of body length (the wind-tunnel convention for CP-vs-Mach plots,
  // so it's the default) or in the user's length unit from the nose — the
  // view toggle beside the chart heading switches. Gaps where the sweep's
  // plane makes no lift (sweepCp).
  const cpLines = useMemo<Line[]>(() => {
    if (!sweep || 'error' in sweep || !info) return [];
    const length = info.length;
    if (length <= 0) return [];
    const show = (cp: (number | null)[]) => (cpView === 'pct'
      ? cp.map((v) => (v == null ? null : (v / length) * 100))
      : cp.map((v) => (v == null ? null : siToUi('length', lenUnit, v))));
    const zero = show(sweepCp(sweep));
    // At 0 degrees: the one 'CP' line the chart has always drawn.
    if (!aoaCpSweep) return [{ label: cpAoa > 0 ? `CP at ${angleLabel(0, prefs.units.angle)}` : 'CP', ...lineOf(0, C), values: zero }];
    // At an angle: that angle's CP, with the 0-degree curve dashed beside it
    // for comparison. The angle sweep runs on the same Mach grid.
    const atAngle = show(sweepCp(aoaCpSweep));
    return [
      { label: `CP at ${angleLabel(cpAoa, prefs.units.angle)}`, ...lineOf(0, C), values: sweep.machs.map((_m, i) => atAngle[i] ?? null) },
      // Slot 1's long dash: "the 0° curve dashed beside it".
      { label: `CP at ${angleLabel(0, prefs.units.angle)}`, ...lineOf(1, C), values: zero },
    ];
  }, [sweep, aoaCpSweep, cpAoa, info, C, cpView, lenUnit, prefs.units.angle]);
  const cpHasLift = cpLines.length > 0 && cpLines[0]!.values.some((v) => v != null);
  // With no CP to chart, WHICH sentence replaces it is decided by the force
  // itself, the tiles' own test (hasAerodynamicForce): "No lift yet" only for
  // a design with none at any roll angle, "this roll plane" for one with lift
  // only in others. (No figures at all — staticInfo threw, or no length — hides
  // the whole CP panel, since cpLines is then empty.)
  const cpNoLift = info != null && !hasAerodynamicForce(info);

  const totalLines = useMemo<Line[]>(() => {
    if (!sweep || 'error' in sweep) return [];
    const lines: Line[] = [{ label: 'CD power-off', ...lineOf(0, C), values: sweep.powerOff.total }];
    if (sweep.hasNozzle) {
      lines.push({ label: 'CD power-on', ...lineOf(1, C), values: sweep.powerOn.total });
    }
    return lines;
  }, [sweep, C]);

  const cnaLines = useMemo<Line[]>(() => {
    if (!sweep || 'error' in sweep) return [];
    return [{ label: 'CNα (per radian)', ...lineOf(0, C),
      values: sweep.machs.map((_m, i) => Number.isFinite(sweep.cna[i]) ? sweep.cna[i]! : null) }];
  }, [sweep, C]);

  const breakdownLines = useMemo<Line[]>(() => {
    if (!sweep || 'error' in sweep) return [];
    if (mode === 'type') {
      return [
        { label: 'Friction', ...lineOf(0, C), values: sweep.powerOff.friction },
        { label: 'Pressure / wave', ...lineOf(1, C), values: sweep.powerOff.pressure },
        { label: 'Base', ...lineOf(2, C), values: sweep.powerOff.base },
      ];
    }
    // Every component draws its slot's own line style; past 8 the reused hue
    // takes the next tier's style, so it is never a silent colour cycle (the
    // two-Rail-Buttons-as-twins fix).
    return sweep.components.map((c, i) => ({ label: c.name, ...lineOf(i, C), values: c.cd }));
  }, [sweep, mode, C]);

  return (
    <div className={open ? 'panel' : 'panel panel-dormant'} aria-busy={pending || undefined}>
      <div className="panel-head">
        <h2 style={{ flex: 1 }}>Drag analysis</h2>
        <button className="file-btn" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide' : 'Show CD vs Mach'}
        </button>
      </div>

      {/* Mounted with the panel, so the export failure is announced when it appears (liveRegions.scan). */}
      <div role="alert">{open && exportError && <Note tier="danger" as="p">{exportError}</Note>}</div>
      {open && (!sweep ? null : 'error' in sweep ? (
        <Note as="p" tier="danger" className="stability-bad">{sweep.error}</Note>
      ) : (
        <>
          <div className="series-picker" role="group" aria-label="Drag analysis controls">
            <label className="motor-inline-label" style={{ whiteSpace: 'nowrap' }}>
              Max Mach
              <select value={machTop} onChange={(e) => updateSettings({ machMax: Number(e.target.value) })} style={{ marginLeft: 4 }}>
                <option value={1}>1</option>
                <option value={2}>2</option>
                <option value={3}>3</option>
                <option value={5}>5</option>
                {supersonicModel && <option value={10}>10</option>}
                {supersonicModel && <option value={25}>25</option>}
              </select>
            </label>
            <label className="motor-inline-label" style={{ whiteSpace: 'nowrap' }}>
              Conditions
              <select value={conditions} aria-label="Sweep conditions"
                title="The air the sweep runs in. Sea level is the default; matching a wind tunnel or a published curve means running at the altitude it was taken at."
                onChange={(e) => updateSettings({ conditions: e.target.value as Conditions })} style={{ marginLeft: 4 }}>
                <option value="sealevel">Sea level</option>
                <option value="altitude">At altitude…</option>
                {fileMachAlt && fileMachAlt.length > 0 && (
                  <option value="file">File Mach-Alt table ({fileMachAlt.length} pts)</option>
                )}
              </select>
            </label>
            {/* A <span>, not a <label>: two controls live in the altitude group
                (the unit chip and the box), and a label wrapping both would
                name the wrong one. Each carries its own aria-label instead. */}
            {conditions === 'altitude' && (
              <span className="motor-inline-label" style={{ whiteSpace: 'nowrap' }}>
                Altitude <UnitChip quantity="altitude" />
                {/* A NumField, not a bare input (audit 2026-09-22): the bare
                    box read "10,000" as NaN and silently swept at SEA LEVEL
                    while still showing 10,000 — only the caption under the
                    chart said so. A draft it cannot read is now marked
                    invalid and commits nothing, as in every other field.
                    What it does commit waits for the box to let go
                    (SweepAltitudeBox). */}
                <SweepAltitudeBox altM={altM} altUnit={altUnit} onCommit={(altM) => updateSettings({ altM })} />
              </span>
            )}
            <span style={{ flex: 1 }} />
            <span className="download-caption">Drag vs Mach for this design:</span>
            <button className="file-btn" title="The full aerodynamic-coefficient table (CD power-off/on, CP, CNα) against Mach number — a static property of the geometry, NOT a time series. Opens with comment lines naming the design, the aero model and the conditions it ran in."
              // Held for the moment an edit's sweep is waiting (sweepRocket): the
              // table on screen is the last design's, and a file must not be.
              disabled={pending} onClick={() => { void (async () => {
                const sequence = ++exportSequence.current.value;
                setExportError(null);
                try { await exportCsv(sweep, {
              design: rocketDisplayName(designName),
              // Same wording as the launch report's "Aero model" row — the
              // model the sweep actually ran on, not a fixed string.
              aeroModel: aeroLabel ?? aeroModelLabel(aeroMode, kbfActive),
              lengthUnit: lenUnit,
              // The SAME conditions the chart caption describes (same ceiling,
              // same ISA), so an exported table and a screenshot of the chart
              // can't claim different air; the file keeps its established
              // single-unit format while the caption pairs units.
              conditions: conditionsText(conditions, altM, fileMachAlt, altUnit, correctedIsa),
              showPowerOnAssumption,
              rollCp: rollNote,
              // The CP chart's angle, when above 0: one more cp column, named
              // for the angle (services/dragTable.ts). At 0 the file is unchanged.
              aoaCp: aoaCpSweep ? { aoaDeg: cpAoa, sweep: aoaCpSweep } : null,
                }); } catch (e) {
                  if (sequence === exportSequence.current.value) setExportError(`Drag-table export failed: ${noteText(e instanceof Error ? e.message : String(e))}`);
                }
              })(); }}>⬇ Drag table (.csv)</button>
          </div>

          <div className="chart-toolbar">
            <GestureHints />
          </div>

          <div className="chart-panel">
            <div className="chart-panel-head">
              <h3>Drag coefficient vs Mach{cdLimit && <span className="chart-model-limit"> — {cdLimit}</span>}</h3>
              <ChartHeadButtons chart="drag coefficient" zoomed={zoomedCharts.has('cd')} expanded={bigCharts.has('cd')}
                plot={cdPlot} onToggleExpand={() => toggleBig('cd')} />
            </div>
            <LineChart x={sweep.machs} lines={totalLines} title="Drag coefficient vs Mach" xLabel="Mach" yLabel="CD"
              expanded={bigCharts.has('cd')} plotRef={cdPlot} onZoomChange={noteZoom('cd')} />
            {/* The caption rides INSIDE the chart panel so a screenshot of the
                chart carries its conditions with it — the same reason the CSV
                stamps them. It applies to all Mach charts. */}
            <p className="motor-db-meta" style={{ marginTop: 4 }}>
              <strong>Conditions:</strong> {condText}
              {machAlt
                ? ' — Reynolds number is matched to that air at every Mach point.'
                : '.'}
              {conditions === 'sealevel' && fileMachAlt && fileMachAlt.length > 0 && (
                <> This design came from a RASAero file with its own <strong>Mach-Alt table</strong>;
                  pick it above to compare against a curve computed at those altitudes.</>
              )}
            </p>
            {showPowerOnAssumption && (
              <p className="motor-db-meta" style={{ marginTop: 4 }}>{POWER_ON_ASSUMPTION}</p>
            )}
            {!sweep.hasNozzle && (
              <p className="motor-db-meta" style={{ marginTop: 4 }}>
                Set a positive stage <strong>nozzle exit diameter</strong> to show the power-on curve.
              </p>
            )}
            {sweep.hasNozzle && sweep.powerOn.total.every((cd, i) => cd === sweep.powerOff.total[i]) && (
              <p className="motor-db-meta" style={{ marginTop: 4 }}>
                The two curves are the same here: either no stage with an exit has an exposed base that can get the reduction,
                or the aerodynamics model is Classic Extended Barrowman, which has no nozzle effects.
              </p>
            )}
          </div>

          <div className="chart-panel">
            <div className="chart-panel-head">
              <h3>Normal force slope (CNα) vs Mach{cnaLimit && <span className="chart-model-limit"> — {cnaLimit}</span>}</h3>
              <ChartHeadButtons chart="normal force slope" zoomed={zoomedCharts.has('cna')} expanded={bigCharts.has('cna')}
                plot={cnaPlot} onToggleExpand={() => toggleBig('cna')} />
            </div>
            <LineChart x={sweep.machs} lines={cnaLines} title="Normal force slope (CNα) vs Mach"
              xLabel="Mach" yLabel="CNα (per radian)" lockLegend height={160}
              expanded={bigCharts.has('cna')} plotRef={cnaPlot} onZoomChange={noteZoom('cna')} />
            <p className="motor-db-meta">CNα is the change in normal force coefficient per radian of angle of attack,
              in the sweep&apos;s roll plane at zero angle of attack; this is a diagnostic, with no pass/fail.
              <GlossaryHelp term={stabilityTerms.slope} label="CNα (normal-force slope)" /></p>
          </div>

          {cpLines.length > 0 && (
            <div className="chart-panel">
              <div className="chart-panel-head">
                <h3>
                  Center of pressure vs Mach ({cpView === 'pct' ? '% of length' : `${lenUnit} from nose`})
                  {cpAngleTitle}
                  {cpLimit && <span className="chart-model-limit"> — {cpLimit}</span>}
                </h3>
                {/* A <label> wrapping its <select>, so the control is named by
                    its visible text. 0-20 degrees only (CP_AOA_DEGREES): above
                    fin stall the CP is not validated. */}
                <label className="motor-inline-label" style={{ whiteSpace: 'nowrap' }}
                  title={`The angle of attack the CP curve is computed at. If that sweep fails, the chart says so and labels the remaining curve at ${angleLabel(0, prefs.units.angle)}. It stops at ${angleLabel(20, prefs.units.angle)}: above the fins' stall angle the CP is not validated. The drag charts stay at ${angleLabel(0, prefs.units.angle)}, and no flight changes.`}>
                  Angle of attack
                  <select value={cpAoa} onChange={(e) => setCpAoa(Number(e.target.value))} style={{ marginLeft: 4 }}>
                    {CP_AOA_DEGREES.map((d) => <option key={d} value={d}>{angleLabel(d, prefs.units.angle)}</option>)}
                  </select>
                </label>
                {/* role="group" with aria-pressed, NOT tablist/tab
                    (2026-09-08 audit). These are toggle buttons: there is no
                    tabpanel, no aria-controls, no roving tabindex and no arrow
                    handler, so declaring a tablist made a screen reader announce
                    "tab 1 of 2" and put the user in a widget where Arrow keys
                    are expected to move between tabs — and here did nothing at
                    all. aria-pressed describes what these actually are. */}
                <div className="view-toggle" role="group" aria-label="Center of pressure units">
                  <button className={cpView === 'pct' ? 'active' : ''}
                    aria-pressed={cpView === 'pct'} onClick={() => updateSettings({ cpView: 'pct' })}>% of length</button>
                  <button className={cpView === 'unit' ? 'active' : ''}
                    aria-pressed={cpView === 'unit'} onClick={() => updateSettings({ cpView: 'unit' })}>{lenUnit} from nose</button>
                </div>
                <ChartHeadButtons chart="center of pressure" zoomed={cpHasLift && zoomedCharts.has('cp')} expanded={bigCharts.has('cp')}
                  plot={cpPlot} onToggleExpand={() => toggleBig('cp')} />
              </div>
              {cpHasLift ? (
                // One line at 0 degrees: a locked legend (its toggle would
                // blank the only curve). Two at an angle: each can be hidden.
                <LineChart x={sweep.machs} lines={cpLines} xLabel="Mach" height={160}
                  title={`Center of pressure vs Mach (${cpView === 'pct' ? '% of length' : `${lenUnit} from nose`})${cpAngleTitle}`}
                  yLabel={cpView === 'pct' ? '% of length' : `${lenUnit} from nose`} lockLegend={cpLines.length === 1}
                  expanded={bigCharts.has('cp')} plotRef={cpPlot} onZoomChange={noteZoom('cp')} />
              ) : (
                // Not a flat line at 0 %: that reads as a CP at the nose tip,
                // and it is the kernel's "nothing to measure" (sweepCp).
                <p className="motor-db-meta" style={{ marginTop: 4 }}>
                  {cpNoLift
                    ? <><strong>No lift yet</strong> — this design makes no aerodynamic normal
                      force, so there is no CP to plot.</>
                    : <><strong>No CP to plot in this roll plane</strong> — with the fins as
                      drawn, the design makes no normal force in it.</>}
                </p>
              )}
              {aoaSweep && 'error' in aoaSweep && (
                <Note as="p" tier="danger" className="stability-bad" style={{ marginTop: 4 }}>
                  CP at {angleLabel(cpAoa, prefs.units.angle)} could not be computed: {aoaSweep.error}
                </Note>
              )}
              {aoaCpSweep && (
                <p className="motor-db-meta" style={{ marginTop: 4 }}>
                  <strong>CP at {angleLabel(cpAoa, prefs.units.angle)} angle of attack</strong>, with the {angleLabel(0, prefs.units.angle)} curve dashed beside it.
                  The drag charts stay at {angleLabel(0, prefs.units.angle)}, and this changes no flight. The choice stops at {angleLabel(20, prefs.units.angle)}:
                  above the fins&apos; stall angle the CP is not validated.
                </p>
              )}
              {rollNote != null && info && (
                <p className="motor-db-meta" style={{ marginTop: 4 }}>
                  <strong>This design&apos;s CP depends on its roll angle</strong> (fewer than
                  three fins, or a part off the axis), and{' '}
                  {cpHasLift
                    ? 'this chart is one roll plane'
                    : 'the CP-vs-Mach sweep is measured in one roll plane'}, with
                  the fins as drawn. The stability margin everywhere else in the app uses the
                  forward-most CP over every roll angle,{' '}
                  {cpView === 'pct'
                    ? `${((rollNote / info.length) * 100).toFixed(1)} % of length`
                    : `${fmtSi('length', lenUnit, rollNote, 3)} ${lenUnit} from nose`}
                  {' '}— the conservative figure.
                </p>
              )}
              {supersonicModel ? (
                <p className="motor-db-meta" style={{ marginTop: 4 }}>
                  Supersonic CP travel is the stability hazard on fast flights — check your
                  margin at max Mach, not just at rest. High-performance practice: keep ≥ 2
                  calibers through the transonic and supersonic regime.
                </p>
              ) : (
                <p className="motor-db-meta" style={{ marginTop: 4 }}>
                  The Barrowman models freeze body CP above Mach 1 — pick
                  <strong> Auto</strong> or <strong>Supersonic</strong> in the
                  <strong> Aero</strong> selector (vitals strip, or Preferences →
                  Aerodynamics) for Mach-dependent body CP travel.
                </p>
              )}
            </div>
          )}

          {info && info.length > 0 && <RollPlaneChart rocket={sweepRocket} info={info} aoaDeg={cpAoa}
            cpView={cpView} lenUnit={lenUnit} machTop={machTop} modelLimit={cpLimit} pending={pending} unresolvedLoadout={unresolvedLoadout} />}

          <div className="chart-panel">
            <div className="chart-panel-head">
              <h3>Breakdown (power-off)</h3>
              {/* Same fix as the CP toggle above — toggle buttons, not tabs. */}
              <div className="view-toggle" role="group" aria-label="Drag breakdown grouping">
                <button className={mode === 'component' ? 'active' : ''}
                  aria-pressed={mode === 'component'} onClick={() => updateSettings({ mode: 'component' })}>By component</button>
                <button className={mode === 'type' ? 'active' : ''}
                  aria-pressed={mode === 'type'} onClick={() => updateSettings({ mode: 'type' })}>By type</button>
              </div>
              <ChartHeadButtons chart="drag breakdown" zoomed={zoomedCharts.has('breakdown')} expanded={bigCharts.has('breakdown')}
                plot={bdPlot} onToggleExpand={() => toggleBig('breakdown')} />
            </div>
            <LineChart x={sweep.machs} lines={breakdownLines} title="Drag breakdown (power-off) vs Mach" xLabel="Mach" yLabel="CD"
              expanded={bigCharts.has('breakdown')} plotRef={bdPlot} onZoomChange={noteZoom('breakdown')} />
          </div>

          {hybridModel && <p className="motor-db-meta">
            Hybrid (experimental) uses Rogers Kbf below Mach 0.8, blends through Mach 1.2,
            and uses Supersonic above it. Flight accuracy of this blend is not established.
          </p>}
          {machTop > 1.5 && !hybridModel && (supersonicModel ? (
            <p className="motor-db-meta" style={{ marginTop: 2 }}>
              Supersonic aero model active — CP and drag validated against NASA wind-tunnel
              data (ARCAS, Basic Finner) to ~Mach&nbsp;4.6 and physical to Mach&nbsp;25
              (above ~Mach&nbsp;10 treat as extrapolation). Transonic peak values
              (M0.95–1.2) run conservative-low against tunnel data.
            </p>
          ) : (
            <p className="motor-db-meta" style={{ marginTop: 2 }}>
              Above ~Mach&nbsp;1.5 these are {aeroModelLabel(aeroMode, kbfActive)} estimates
              (approximate). Pick <strong>Supersonic</strong> in the <strong>Aero</strong>{' '}
              selector (vitals strip, or Preferences&nbsp;→&nbsp;Aerodynamics) for the
              Supersonic model.
            </p>
          ))}
        </>
      ))}
    </div>
  );
}
