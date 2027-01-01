import { Note } from './Note.js';
import { describeRunChanges, LEGACY_RUN_MATCH_UNCHECKED } from '../services/simReport.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent } from 'react';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import { boosterBranches, type FlightResult, type FlightSeries } from '@online-openrocket/engine';
import { usePrefs } from '../prefs/PrefsContext.js';
import { flightChartCatalogs, flightChartTitle, PRESETS, STABILITY_DIAGNOSTIC_KEYS, STABILITY_DIAGNOSTIC_PANELS, usableSeries, withStabilityDiagnostics, withStabilityPercent, withRollPitchRatio, rollPitchResonance, cantedRollRateLimit, CANTED_ROLL_RATE_NOTE, type ComparisonPreset, type SeriesDef } from '../flightChartModel.js';
import { GlossaryHelp } from './GlossaryHelp.js';
import { stabilityTerms } from '../tree/glossaryTerms.js';
import { ComparisonChart } from './ComparisonChart.js';
import { chartInk } from '../chartTheme.js';
import { useChartPalette } from '../useChartPalette.js';
import { deviceDashPlugin, legendSamplePlugin } from '../chartLegend.js';
import { LineSample } from './LineSample.js';
import {
  panelHeight, panZoomPlugin, plotIsZoomed, resetPlots, zoomPercent,
} from '../chartPanZoom.js';
import { formatReadout, tooltipPlugin } from '../chartTooltip.js';
import { chartSummary, nameChartCanvas } from '../chartSummary.js';
import { UnitChip } from './UnitChip.js';
import { flightDataCsv } from '../services/flightDataCsv.js';
import type { BarometricAtmosphere } from '../services/barometricAltitude.js';
import { exportLayoutLabels, FULL_EXPORT_LABEL } from '../services/flightExportLayouts.js';
import { flightXlsx } from '../services/flightXlsx.js';
import { CSV_BOM, timedName } from '../services/fileName.js';
import { captureExportDownloadFallback, downloadBlobWithOutcome } from '../services/saveFile.js';
import { XLSX_MIME } from '../services/xlsx.js';
import { FlightExportLayoutEditor, type ExportLayoutDraft } from './FlightExportLayoutDialog.js';
import { SavedFlightPlots, type PlotNameDraft } from './SavedFlightPlots.js';
import { createDraftStore, type DraftStore } from '../services/draftStore.js';
import { emphasizeSeries } from '../chartEmphasis.js';
import { DEFAULT_PLOT_EVENTS, PLOT_EVENTS, eventPlugin } from '../flightPlotEvents.js';
import { PlotEventKey, eventCaptions } from './PlotEventKey.js';
import { PlotImage } from './PlotImage.js';
import { ChartKeyboardControls } from './ChartKeyboardControls.js';
import { handoffFocus } from './useFocusHandoff.js';
import { resonanceBandPlugin, rollPitchRange } from '../flightPlotResonance.js';
import { recordedPeak } from '../services/flightPeak.js';

/**
 * Separate panels remain the default; optional comparisons use explicit
 * unit-compatible scales. Time plots share crosshairs and a window.
 * Colors are assigned per series identity from the validated categorical
 * palette (fixed, never re-assigned by selection); each panel is
 * single-series, so identity is carried by its visible title + live readout.
 * The picker row above the charts follows the filter-bar pattern.
 */
const SYNC_KEY = 'flight';

// Series colours are the brand chart tokens, read from CSS per theme
// (useChartPalette); each series' colour and line style are fixed by its
// quantity (flightChartModel StyleAllocator) — see chartTheme.ts.

const DEFAULT_SELECTED: (keyof FlightSeries)[] = ['altitude', 'velocity', 'acceleration'];
const formatTime = (t: number) => `${formatReadout(t)} s`;
const STABILITY_PERCENT_NOTE = 'The stability percentage is display-only. To calculate it, subtract CG location from CP location, divide by Active aerodynamic length, and multiply by 100. The percentage is blank if CP, CG or that length is missing or invalid, and from recovery deployment or tumbling onward. Full flight-data exports include those three inputs and stability in calibers.';
const ROLL_PITCH_RATIO_NOTE = 'This display ratio is not in flight-data downloads. Full export has its inputs, Roll rate and Pitch natural frequency.';

/**
 * The one compact line naming the pan/zoom gestures — testers could not
 * guess shift-drag/middle-drag (Eric's point 3), so the hints are always on
 * screen, but only ONE line for the whole chart group so discoverability
 * doesn't tax the vertical space the too-small charts need. Pointer-aware:
 * CSS shows the mouse wording on fine pointers, the touch wording on coarse
 * ones. Shared with the Drag-analysis charts (imported by DragPanel).
 */
export function GestureHints() {
  return (
    <>
      <span className="chart-hints chart-hints-mouse">
        Zoom: scroll wheel or drag a box &middot; Pan: Shift-drag or middle-button drag
        &middot; Reset: double-click or ↺
      </span>
      <span className="chart-hints chart-hints-touch">
        Drag sideways to pan &middot; ↺ resets the view
      </span>
    </>
  );
}

function Panel({ result, def, flightName, plots, expanded, onToggleExpand, onZoomChange, csvNote, emphasis, selectedEvents, modelLimit }: {
  selectedEvents: readonly string[];
  /** A model limitation carried in the chart's title (decision 17: canted roll-rate charts). */
  modelLimit?: string | null;
  emphasis: keyof FlightSeries | null;
  result: FlightResult;
  def: SeriesDef;
  flightName: string;
  /**
   * The closing sentence of the canvas's spoken summary, naming the download
   * that holds the same data — absent where no download is offered, or where
   * it is refused for this flight.
   */
  csvNote?: string;
  /** Live registry of every mounted panel's uPlot — pan/zoom peers. */
  plots: Set<uPlot>;
  /** ⤢ state: full grid width + a much taller canvas. */
  expanded: boolean;
  onToggleExpand: () => void;
  /** Reports whether this panel (== the synced group) is zoomed in. */
  onZoomChange: (zoomed: boolean, percent: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const plotRef = useRef<uPlot | null>(null);
  const { resolvedTheme, daylight } = usePrefs();
  // Read through a ref inside the plugin closure so a parent re-render can't
  // force a plot recreate (the effect below deliberately omits it from deps).
  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;
  // The x-window survives this panel's recreate (deliberate: a theme or
  // unit-chip change no longer resets a zoom) — restored only while the data
  // x-extent is unchanged, so a NEW flight always opens at full width.
  const savedWin = useRef<{ min: number; max: number; x0: number; x1: number } | null>(null);

  const values = useMemo(() => {
    const raw = result.series[def.key] ?? [];
    return def.f ? raw.map((v) => (v == null ? v : def.f!(v))) : raw;
  }, [result, def]);
  // The canvas's name (audit 2026-09-22): each plot was a bare canvas, so a
  // screen reader got its heading and the legend's series name, never the curve.
  const title = flightChartTitle(flightName, modelLimit);
  const summary = useMemo(() => chartSummary({
    title: `${def.title}${def.unit ? ` (${def.unit})` : ''} over time${title.text}`,
    x: result.series.time,
    at: (t) => `${formatReadout(t, 3)} s`,
    series: [{ label: def.title, values }],
    source: def.key === 'rollPitchRatio'
      ? `Shaded band: 0.85 to 1.15; reference line: 1. ${csvNote ?? ROLL_PITCH_RATIO_NOTE}` : csvNote,
  }), [result, def, values, csvNote, title.text]);
  // Read through a ref by the plot effect, and applied on its own below: the
  // download note changes when the design moves under a flight (staleReason),
  // and that must re-word the canvas, not destroy and rebuild the plot.
  const summaryRef = useRef(summary);
  summaryRef.current = summary;
  useEffect(() => {
    if (ref.current) nameChartCanvas(ref.current, summary);
  }, [summary]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ink = chartInk(el);
    const data: uPlot.AlignedData = [result.series.time, values];
    // Panels widen a lot on big screens — let height follow (capped) so a
    // 1500px-wide chart doesn't flatten into a ribbon. The ⤢ expanded state
    // switches to the much-taller policy (see panelHeight).
    const chartH = () => panelHeight(el.clientWidth || 640, expanded);
    const opts: uPlot.Options = {
      width: el.clientWidth || 640,
      height: chartH(),
      cursor: { sync: { key: SYNC_KEY, scales: ['x', null] }, points: { size: 7 }, bind: { click: () => null } },
      scales: { x: { time: false }, ...(def.key === 'rollPitchRatio' ? { y: { range: rollPitchRange } } : {}) },
      legend: { live: true },
      series: [
        { label: 't (s)', value: (_u, v) => formatReadout(v) },
        {
          label: `${def.title}${def.unit ? ` (${def.unit})` : ''}`,
          stroke: def.color,
          width: ink.strokeWidth,
          // The series' own line style wherever it is drawn (stability: 6 4).
          ...(def.dash ? { dash: def.dash } : {}),
          value: (_u, v) => formatReadout(v),
        },
      ],
      axes: [
        { stroke: ink.axis, grid: { stroke: ink.grid, width: 1 }, ticks: { stroke: ink.tick, width: 1 }, font: ink.font },
        { stroke: ink.axis, grid: { stroke: ink.grid, width: 1 }, ticks: { stroke: ink.tick, width: 1 }, font: ink.font, size: 56 },
      ],
      plugins: [
        ...(def.key === 'rollPitchRatio' ? [resonanceBandPlugin(ink)] : []),
        panZoomPlugin(() => plots,
          (u) => onZoomChangeRef.current(plotIsZoomed(u), zoomPercent(u))),
        tooltipPlugin(),
        eventPlugin(result.events, selectedEvents, ink),
        deviceDashPlugin(),
        legendSamplePlugin(),
      ],
    };
    const plot = new uPlot(opts, data, el);
    plotRef.current = plot;
    nameChartCanvas(el, summaryRef.current);
    const t = result.series.time;
    const x0 = t[0];
    const x1 = t[t.length - 1];
    // A panel joining a live group takes the group's window (all panels share
    // the same time base) — the peers, not this panel's own snapshot, know
    // whether the group zoomed or reset while it was toggled off. On a full
    // recreate (theme/unit change) React runs every cleanup before any setup,
    // so the registry is empty and each panel restores its own snapshot.
    const peer: uPlot | undefined = plots.values().next().value;
    const saved = savedWin.current;
    if (peer && peer.scales['x']!.min != null && peer.scales['x']!.max != null) {
      plot.setScale('x', { min: peer.scales['x']!.min, max: peer.scales['x']!.max });
    } else if (saved && saved.x0 === x0 && saved.x1 === x1) {
      plot.setScale('x', { min: saved.min, max: saved.max });
    }
    plots.add(plot);
    const obs = new ResizeObserver(() => plot.setSize({ width: el.clientWidth, height: chartH() }));
    obs.observe(el);
    return () => {
      obs.disconnect();
      plots.delete(plot);
      const sc = plot.scales['x']!;
      savedWin.current = x0 != null && x1 != null && sc.min != null && sc.max != null
        ? { min: sc.min, max: sc.max, x0, x1 }
        : null;
      plot.destroy();
      plotRef.current = null;
    };
    // `expanded` recreates the plot the same way a theme change does — the
    // group window survives via the peer registry / savedWin restore above.
  }, [result, def, values, resolvedTheme, daylight, plots, expanded, selectedEvents]);

  useEffect(() => {
    if (plotRef.current && ref.current) emphasizeSeries(plotRef.current, [def.key], emphasis, ref.current);
  }, [emphasis, result, def, values, resolvedTheme, daylight, expanded, selectedEvents]);

  return (
    <div className={expanded ? 'chart-panel chart-panel-expanded' : 'chart-panel'}>
      <div className="chart-panel-head">
        <h3>
          {def.title}
          {def.quantity
            ? <> <UnitChip quantity={def.quantity} /></>
            : def.unit ? ` (${def.unit})` : ''}
          {title.identity}
          {title.qualification && <span className="chart-model-limit">{title.qualification}</span>}
        </h3>
        <PlotImage container={ref} title={`${def.title}${def.unit ? ` (${def.unit})` : ''} over Time (s)${title.text}`}
          captions={eventCaptions(result.events, selectedEvents)}
          legend={[{ label: def.title, color: def.color, ...(def.dash ? { dash: def.dash } : {}) }]} />
        <button className="chart-btn" onClick={onToggleExpand} aria-pressed={expanded}
          title={expanded ? 'Restore chart size' : 'Expand chart (full width, taller)'}
          aria-label={expanded ? `Restore ${def.title} chart size` : `Expand ${def.title} chart`}>
          {expanded ? '⤡' : '⤢'}
        </button>
      </div>
      <ChartKeyboardControls title={def.title} plotRef={plotRef} peers={plots} formatX={formatTime} />
      <div ref={ref} className="chart-legend-locked" />
      <PlotEventKey events={result.events} selected={selectedEvents} />
    </div>
  );
}

function chartSeries({ series, events }: Pick<FlightResult, 'series' | 'events'>): FlightSeries {
  return withRollPitchRatio(withStabilityDiagnostics(withStabilityPercent(series, events), events));
}

export function FlightCharts({ result, flightName, onFullSeries, designName, staleReason, flightRunning, headingRef, atmosphere, cantedFins = false,
  plotNameDraft, exportLayoutDraft }: {
  result: FlightResult;
  /**
   * The design has a fin set with nonzero cant (revisionInertia's hasRollForcing). Its roll-rate
   * charts then carry the decision-17 rough-estimate label.
   */
  cantedFins?: boolean;
  atmosphere?: BarometricAtmosphere;
  headingRef?: React.Ref<HTMLHeadingElement>;
  /** Saved run label, shared with the launch report; never the edited design. */
  flightName: string;
  /**
   * Re-flies the shown flight with the full series payload. Absent = the
   * download pair is not offered (nothing here can produce it).
   */
  onFullSeries?: () => Promise<FlightResult>;
  designName?: string;
  /**
   * What has moved since the SHOWN flight was flown, as prose ("the weighed
   * pad mass"), or null when nothing has. The downloads REFUSE while it is
   * set: they work by re-flying the design as it stands NOW, so the file
   * would describe a different rocket from the plots it sits under and is
   * named after.
   *
   * It deliberately does NOT carry the aerodynamics model — that one the
   * re-fly restores from the run itself, so a model switch is a labelling
   * matter and not a reason to refuse.
   */
  staleReason?: string | readonly string[] | null;
  /**
   * A Launch is flying the engine handle the downloads re-fly on. They wait
   * for it: a Launch yields between its auto-delay probes, and a re-fly in one
   * of those yields handed the handle back on the current model mid-Launch
   * (audit 2026-09-30). A stale reason outranks it in the caption — that one
   * outlasts the flight.
   */
  flightRunning?: boolean;
  plotNameDraft?: DraftStore<PlotNameDraft | undefined>;
  exportLayoutDraft?: DraftStore<ExportLayoutDraft | undefined>;
}) {
  const { prefs, editPrefs } = usePrefs();
  const palette = useChartPalette();
  const exportLayout = prefs.flightExportLayouts?.find(l => l.id === prefs.flightExportLayoutId);
  const layoutLabels = useMemo(() => exportLayoutLabels(prefs.flightExportLayouts ?? []), [prefs.flightExportLayouts]);
  const exportLayoutLabel = exportLayout ? layoutLabels.get(exportLayout.id) ?? exportLayout.name : '';
  const exportLayoutChooser = useRef<HTMLSelectElement>(null);
  const focusedExportLayoutAction = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    const action = focusedExportLayoutAction.current;
    if (exportLayout || !action) return;
    focusedExportLayoutAction.current = null;
    if (document.activeElement === action || document.activeElement === document.body) exportLayoutChooser.current?.focus();
  }, [exportLayout]);
  const exportLayoutActionFocus = {
    onFocus: (event: FocusEvent<HTMLButtonElement>) => { focusedExportLayoutAction.current = event.currentTarget; },
    onBlur: (event: FocusEvent<HTMLButtonElement>) => {
      if (event.relatedTarget || (document.activeElement !== event.currentTarget && event.currentTarget.isConnected)) {
        focusedExportLayoutAction.current = null;
      }
    },
  };
  const [localLayoutEditor] = useState(() => createDraftStore<ExportLayoutDraft | undefined>(undefined));
  const layoutEditor = exportLayoutDraft ?? localLayoutEditor;
  const [comparison, setComparison] = useState('');
  const [custom, setCustom] = useState({ x: 'time', y: 'altitude' });
  const [selectedEvents, setSelectedEvents] = useState<string[]>(DEFAULT_PLOT_EVENTS);
  const [fullRecording, setFullRecording] = useState<{ original: FlightResult; full: FlightResult } | null>(null);
  const [plotError, setPlotError] = useState<string | null>(null);
  const [exportBusy, setExportBusy] = useState<null | 'csv' | 'xlsx' | 'plots'>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [operationMessage, setOperationMessage] = useState('');
  const currentResult = useRef(result);
  useLayoutEffect(() => { currentResult.current = result; }, [result]);
  const [comparisonNote, setComparisonNote] = useState('');
  const changes = typeof staleReason === 'string' ? [staleReason] : staleReason;
  const olderRun = changes?.includes(LEGACY_RUN_MATCH_UNCHECKED);
  const staleExportTitle = changes && (olderRun && changes.length === 1
    ? 'The app cannot check the design match for this older run. Press Launch to fly the current design, then export.'
    : `Unavailable: ${describeRunChanges(changes, 'since this flight was flown')}. ${olderRun
      ? 'Press Launch to fly the current design, then export.'
      : 'These files are produced by re-flying the design as it stands now, so this one would describe a different rocket from the plots above it. Press Launch to fly the current design.'}`);
  const csvNote = onFullSeries && !staleReason
    ? exportLayout ? 'Choose Full export for every timestep in the Flight data (.csv) download.'
      : 'The Flight data (.csv) download above holds every timestep.' : undefined;
  const chartCsvNote = (keys: readonly string[]) => {
    const notes = [];
    if (keys.includes('stabilityPercent')) notes.push(STABILITY_PERCENT_NOTE);
    if (keys.includes('rollPitchRatio')) notes.push(ROLL_PITCH_RATIO_NOTE);
    return notes.length ? notes.join(' ') : csvNote;
  };
  const recording = fullRecording?.original === result ? fullRecording.full : result;
  const [zoomed, setZoomed] = useState(false);
  const [zoomPct, setZoomPct] = useState(100);
  const [branchChoice, setBranchChoice] = useState({ result, index: 0, generation: 0 });
  if (branchChoice.result !== result) {
    setBranchChoice({ result, index: 0, generation: branchChoice.generation + 1 });
    setZoomed(false); setZoomPct(100);
    setExportError(null); setPlotError(null); setExportBusy(null); setOperationMessage('');
  }
  const boosters = boosterBranches(recording);
  const branchIndex = branchChoice.result === result ? branchChoice.index : 0;
  const branch = boosters[branchIndex - 1];
  const branchName = branch ? `Booster ${branchIndex}: ${branch.name}` : 'Sustainer stack';
  const plotIdentity = boosters.length > 0 ? `${flightName} · ${branchName}` : flightName;
  const shown = useMemo(() => ({ ...recording, events: branch?.events ?? recording.events,
    series: chartSeries(branch ?? recording),
  }), [recording, branch]);
  const { catalog, axesCatalog, plotCatalog } = useMemo(() => flightChartCatalogs(shown.series, { units: prefs.units }, palette),
    [shown.series, prefs.units, palette]);
  const currentAxes = useRef({ branchIndex, axesCatalog });
  useLayoutEffect(() => { currentAxes.current = { branchIndex, axesCatalog }; }, [branchIndex, axesCatalog]);
  const panelKey = `${branchChoice.generation}-${branchIndex}`;
  const preset = useMemo<ComparisonPreset | undefined>(() => comparison === 'custom'
    ? { id: 'custom', title: 'Custom plot', x: custom.x, left: [custom.y], right: [] }
    : comparison === 'ground-track' ? { id: 'ground-track', title: 'Ground track', x: 'Px', left: ['Py'], right: [] }
      : PRESETS.find(p => p.id === comparison), [comparison, custom]);
  const [selected, setSelected] = useState<Set<keyof FlightSeries>>(new Set(DEFAULT_SELECTED));
  const [previousPlots, setPreviousPlots] = useState<{ selected: Set<keyof FlightSeries>; comparison: string } | null>(null);
  const diagnosticsButton = useRef<HTMLButtonElement>(null);
  const diagnosticsSelected = comparison === '' && selected.size === STABILITY_DIAGNOSTIC_PANELS.length
    && STABILITY_DIAGNOSTIC_PANELS.every(key => selected.has(key));
  const [hovered, setHovered] = useState<keyof FlightSeries | null>(null);
  const [focused, setFocused] = useState<keyof FlightSeries | null>(null);
  const [pinned, setPinned] = useState<keyof FlightSeries | null>(null);
  // Which panels are ⤢-expanded. Lives here (not in Panel) so toggling a
  // series chip off and on doesn't forget the choice. Deliberately NOT
  // persisted — per-session UI state only.
  const [expandedKeys, setExpandedKeys] = useState<Set<keyof FlightSeries>>(new Set());
  // Whether the synced group is zoomed in (drives the Reset-view button).
  // Any panel's report speaks for the group — every gesture is broadcast to
  // all peers, so their windows agree.
  // The panels are peers — a zoom on one is applied to all of them — so there
  // is one depth for the grid, reported once beside the reset button rather
  // than repeated on every panel.
  // One Set instance for the component's whole life: Panels register their
  // uPlot in it and the pan/zoom plugin broadcasts window changes to every
  // member (programmatic setScale does not ride uPlot's cursor-sync bus).
  const plotsRef = useRef<Set<uPlot>>(new Set());
  const flightPlots = useRef<HTMLDivElement>(null);

  const toggle = (key: keyof FlightSeries) => {
    setPreviousPlots(null);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleExpand = (key: keyof FlightSeries) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const panelCatalog = diagnosticsSelected
    ? STABILITY_DIAGNOSTIC_PANELS.map(key => catalog.find(d => d.key === key)!) : catalog;
  const visible = panelCatalog.filter((d) => selected.has(d.key) && usableSeries(shown.series, [String(d.key)]));
  const legend = plotCatalog.filter((d) => (visible.some((v) => v.key === d.key)
    || preset?.left.includes(String(d.key)) || preset?.right.includes(String(d.key))) && usableSeries(shown.series, [String(d.key)]));
  const showDiagnostics = [...STABILITY_DIAGNOSTIC_KEYS, 'rollPitchRatio'].some(key => legend.some(d => d.key === key)
    || (preset?.x === key && usableSeries(shown.series, [key])));
  const resonance = useMemo(() => rollPitchResonance(shown.series, shown.events), [shown]);
  // The window follows a second climb only once it passes the first peak: then the highest sample is the last one.
  const peak = recordedPeak(shown);
  const resonanceWindow = peak.stillClimbing && peak.index === shown.series.time.length - 1 ? 'Up to the end of the recording (the rocket was still climbing)'
    : shown.events.some(e => e.type === 'APOGEE' && Number.isFinite(e.time)) ? 'Before apogee on this flight' : 'Up to the last recorded ratio sample (no apogee was recorded)';
  const requested = hovered ?? focused ?? pinned;
  const emphasis = legend.some((d) => d.key === requested) ? requested : null;

  // The raw flight-data downloads live HERE, beside the plots they belong to.
  // They used to sit in the launch report's header, where the pair read as
  // report exports; a third button up here wrote a 12-column subset under the
  // name `flight-data.csv`, so the file that SOUNDED canonical was the poorest
  // export on the page. That one is gone: it was a lossless subset of this
  // CSV, through the same unit conversion, minus the BOM and minus every
  // booster branch.

  /**
   * False once this panel is gone. `onFullSeries` re-flies the whole simulation
   * and is measured in seconds, so the window in which the user can navigate
   * away is wide (2026-09-08 audit). The DOWNLOAD still happens either way —
   * the user asked for the file and it is theirs; only the state writes stop.
   */
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const focusFlightPlots = (from: HTMLButtonElement) => handoffFocus(from, flightPlots.current?.querySelector('h2'));
  /** Re-fly for the full series, then hand the bytes off as a download. */
  const exportFlightData = async (kind: 'csv' | 'xlsx', from: HTMLButtonElement) => {
    if (!onFullSeries) return;
    const receiveFallback = captureExportDownloadFallback();
    focusFlightPlots(from);
    setExportBusy(kind);
    setExportError(null);
    setOperationMessage('');
    try {
      const full = await onFullSeries();
      const blob = kind === 'csv'
        ? new Blob([CSV_BOM, flightDataCsv(full, prefs.units, exportLayout, atmosphere)], { type: 'text/csv;charset=utf-8' })
        : new Blob([flightXlsx(full, prefs.units, exportLayout, atmosphere, cantedFins) as BlobPart], { type: XLSX_MIME });
      const outcome = await downloadBlobWithOutcome(blob, timedName(designName, 'flight-data', kind), 'File', receiveFallback);
      if (mounted.current && currentResult.current === result && (outcome.kind === 'saved'
        || (outcome.kind === 'downloaded' && outcome.fellBack === undefined))) {
        const format = kind.toUpperCase();
        setOperationMessage(outcome.kind === 'saved' ? `${format} file saved.` : `The browser started the ${format} download.`);
      }
    } catch (e) {
      if (mounted.current && currentResult.current === result) setExportError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mounted.current && currentResult.current === result) setExportBusy(null);
    }
  };

  return (
    <div ref={flightPlots} className="panel" style={{ marginTop: 10 }}>
      {/* The plots block had no heading at all, which is part of why a
          download button floating above it read as ambiguous. */}
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
        <h2 ref={headingRef} tabIndex={-1} style={{ flex: 1 }}>Flight plots</h2>
        {onFullSeries && (
          <>
            {/* The caption carries the refusal, not the `title`: a browser
                shows no tooltip on a disabled button, and a dead button whose
                only explanation is an attribute is a dead button with no
                explanation. role="status" announces it the way the
                export-failure line below does. */}
            <span className="download-caption" id="flight-data-stale" role="status">
              {staleReason
                ? `Not available — ${describeRunChanges(typeof staleReason === 'string' ? [staleReason] : staleReason, 'since this flight')}. Press Launch to fly the current design, then export.`
                : flightRunning
                  ? 'Not available while a flight is running.'
                  : exportLayout ? `Download this flight using “${exportLayoutLabel}”:` : 'Download this flight, every timestep:'}
            </span>
            <button className="file-btn" disabled={exportBusy !== null || !!staleReason || !!flightRunning}
              aria-describedby={staleReason || flightRunning ? 'flight-data-stale' : undefined}
              title={staleReason
                ? staleExportTitle ?? undefined
                : exportLayout ? 'Re-flies the shown flight, then exports the saved columns, order, units and event interval for each branch.'
                  : 'Re-flies the shown flight to capture every series the physics kernel records (deterministic — the same flight, more columns), one row per timestep, in your preferred units (each header names its unit; thrust and drag stay in newtons). Booster stages append as name-prefixed column groups. Not stored with run history.'}
              onClick={event => { void exportFlightData('csv', event.currentTarget); }}>
              {exportBusy === 'csv' ? '⏳ Re-flying…' : '⬇ Flight data (.csv)'}
            </button>
            <button className="file-btn" disabled={exportBusy !== null || !!staleReason || !!flightRunning}
              aria-describedby={staleReason || flightRunning ? 'flight-data-stale' : undefined}
              title={staleReason
                ? staleExportTitle ?? undefined
                : exportLayout ? 'The saved export layout as numeric cells, with a chart per selected quantity when Time and at least two samples are included. Each branch has its own data sheet.'
                  : 'Excel workbook of the same flight data: typed numeric cells under unit-labelled headers, plus a live Excel chart tab for every exported column — the headline quantities one per tab, the coefficient and rate families grouped — referencing the data sheet. Booster stages get their own data sheets and their own chart tabs.'}
              onClick={event => { void exportFlightData('xlsx', event.currentTarget); }}>
              {exportBusy === 'xlsx' ? '⏳ Re-flying…' : '⬇ Flight data + charts (.xlsx)'}
            </button>
          </>
        )}
      </div>
      {/* Downloads cover the whole flight; branch identity belongs to each chart. */}
      <p className="flight-identity chart-comparison-note">{flightName}</p>
      <div role="status" className="sr-only">{exportBusy ? 'Re-flying…' : operationMessage}</div>
      {onFullSeries && <div className="comparison-controls">
        <label>Export layout <select ref={exportLayoutChooser} aria-label="Export layout" value={exportLayout?.id ?? ''}
          onChange={e => {
            const id = e.target.value;
            editPrefs(latest => ({ ...latest, flightExportLayoutId: latest.flightExportLayouts?.some(l => l.id === id) ? id : undefined }));
          }}>
          <option value="">{FULL_EXPORT_LABEL}</option>
          {prefs.flightExportLayouts?.map(l => <option key={l.id} value={l.id}>{layoutLabels.get(l.id)}</option>)}
        </select></label>
        <button className="file-btn" onClick={() => editPrefs(latest => ({ ...latest, flightExportLayoutId: undefined }))}>{FULL_EXPORT_LABEL}</button>
        <button className="file-btn" onClick={event => layoutEditor.set({ opener: event.currentTarget })}>New layout</button>
        {exportLayout && <>
          <button className="file-btn" {...exportLayoutActionFocus}
            onClick={event => layoutEditor.set({ layout: exportLayout, opener: event.currentTarget })}>Edit layout</button>
          <button className="file-btn" {...exportLayoutActionFocus} onClick={() => {
            editPrefs(stored => ({
              ...stored,
              flightExportLayoutId: stored.flightExportLayoutId === exportLayout.id ? undefined : stored.flightExportLayoutId,
              flightExportLayouts: stored.flightExportLayouts?.filter(l => l.id !== exportLayout.id),
            }));
          }}>Remove layout</button>
        </>}
      </div>}
      {!exportLayoutDraft && <FlightExportLayoutEditor drafts={layoutEditor} />}
      {/* role="alert" (2026-09-08 audit): this is the outcome of a re-fly the
          user pressed a button for and waited several seconds on, and it was
          announced to nobody. PropertyPanel and MotorBrowser both use
          role="alert" for the same situation. ALWAYS MOUNTED (audit
          2026-09-22): an alert inserted with its text already in place is
          announced unreliably. */}
      <div className="flight-export-alert" role="alert">
        {exportError && (
          <Note as="p" tier="danger" className="simdet-comments stability-bad" style={{ margin: '4px 0 0' }}>
            Flight-data export failed: {exportError}
          </Note>
        )}
      </div>
      <div className="series-picker flight-series-picker" role="group" aria-label="Plot series">
        {STABILITY_DIAGNOSTIC_KEYS.some(key => usableSeries(shown.series, [key])) && <button className="chart-btn" ref={diagnosticsButton}
          onClick={() => {
            if (!diagnosticsSelected) setPreviousPlots({ selected: new Set(selected), comparison });
            setSelected(new Set(STABILITY_DIAGNOSTIC_PANELS)); setComparison('');
          }}>Stability diagnostics</button>}
        {previousPlots && <button className="chart-btn" onClick={(e) => {
          // The set's button is absent on a branch with no usable diagnostics;
          // fall back to the first series chip so focus stays in the group.
          const fallback = e.currentTarget.parentElement?.querySelector<HTMLButtonElement>('.series-chip');
          setSelected(previousPlots.selected); setComparison(previousPlots.comparison); setPreviousPlots(null);
          (diagnosticsButton.current ?? fallback)?.focus();
        }}>Restore previous plots</button>}
        {catalog.map((d) => {
          const available = usableSeries(shown.series, [String(d.key)]);
          if (!available) return null;
          const on = selected.has(d.key);
          return (
            <button key={String(d.key)}
              className={`series-chip ${on ? 'series-chip-on' : ''}`}
              onClick={() => toggle(d.key)}
              aria-pressed={on}>
              <LineSample color={d.color} dash={d.dash} />
              {d.title}
            </button>
          );
        })}
      </div>
      {showDiagnostics && <Note as="div" tier="information" className="chart-comparison-note">
        <p>These are diagnostics; the app gives no pass/fail on dynamic stability. They come from this flight&apos;s own
          simulated aerodynamics, the same model that flew it. The eight diagnostic figures are blank on the launch guide
          and after recovery deployment or tumble. Stability margin and CP location also stop at deployment or tumble;
          CG location continues.</p>
        <p>Pitch natural frequency (ωn) describes how fast the rocket swings back toward the wind after a disturbance;
          higher means stiffer at that instant. It is in rad/s (divide by 2π for Hz). It is blank where CP is ahead of CG:
          there is no restoring moment there. Missing inputs can also leave gaps. At large angles of attack it is a
          stiffness estimate, not a full dynamic-stability measure.
          <GlossaryHelp term={stabilityTerms.frequency} label="Pitch natural frequency (ωn)" /></p>
        {usableSeries(shown.series, ['rollPitchRatio']) && <p>Roll rate ÷ pitch natural frequency compares how fast the rocket
          rolls with how fast it swings back in pitch (both in rad/s). Near 1 — the shaded band, 0.85 to 1.15 — the two can
          couple: a small asymmetry such as a slightly misaligned fin can keep pushing the pitch swing in step with itself,
          and angle of attack can grow (roll–pitch resonance). This is a diagnostic with no pass/fail. The model includes
          configured fin cant and tiny random pitch and yaw moment disturbances, but does not model individual fins&apos;
          build misalignment, so its charts may not show that growth. {cantedFins
            ? <>{CANTED_ROLL_RATE_NOTE} </> : null}{resonanceWindow}: {resonance.sampled
            ? <>roll rate {resonance.crossings.length
              ? <>reached or crossed ωn {resonance.crossings.length} {resonance.crossings.length === 1 ? 'time' : 'times'} (at {resonance.crossings.slice(0, 5).map(t => `${t.toFixed(2)} s`).join(', ')}{resonance.crossings.length > 5 ? ` and ${resonance.crossings.length - 5} more` : ''})</>
              : 'neither reached nor crossed ωn'}{resonance.secondsInBand > 0
              ? <> and spent {resonance.secondsInBand < 0.005 ? 'under 0.01' : resonance.secondsInBand.toFixed(2)} s within ±15 % of it</>
              : ' and spent no time within ±15 % of it'}. Gaps are excluded from these figures.</>
            : 'no ratio samples are available in this window.'}
          <GlossaryHelp term={stabilityTerms.resonance} label="Roll–pitch resonance" /></p>}
        <p>Normal force slope (CNα) describes how strongly the normal force coefficient grows with angle of attack,
          per radian. The flight chart records CNα at each instant&apos;s Mach, angle of attack and roll orientation.
          The Normal force slope (CNα) vs Mach chart in Drag analysis shows the zero-angle value against Mach in its roll plane.
          <GlossaryHelp term={stabilityTerms.slope} label="CNα (normal-force slope)" /></p>
        <p>Corrective moment coefficient (Ccm) is the signed corrective stiffness:
          the restoring moment per radian of angle of attack at small angles. It is computed as
          dynamic pressure × reference area × CNα × (CP − CG distance), in N·m/rad. Positive means CP is behind CG:
          the moment turns the nose back toward the airflow. Negative means CP is ahead of CG: the moment turns it
          further away, and ωn is blank on those rows. At low airspeed, as near apogee on most flights, Ccm is close to
          zero and can briefly turn negative. At large angles of attack it is a stiffness estimate, not the moment the rocket actually feels.
          Where ωn is positive, ωn² equals Ccm divided by the pitch moment of inertia.
          <GlossaryHelp term={stabilityTerms.correctiveMoment} label="Corrective moment coefficient (Ccm)" /></p>
        <p>Pitch rate and yaw rate are how fast the rocket turns about two axes across its body, at right angles to each
          other, in rad/s, as gyros on board would measure them. Look at both: if the rocket does not roll, pitch rate is the
          swing in line with the surface wind and yaw rate the swing across it, so one of them can stay nearly flat. If it
          rolls, the turning passes back and forth between them and both lines swing.
          <GlossaryHelp term={stabilityTerms.rate} label="Pitch rate" /> Normal force coefficient describes the force across
          the rocket&apos;s axis, scaled by dynamic pressure and reference area.
          <GlossaryHelp term={stabilityTerms.normalForce} label="Normal-force coefficient" /></p>
        <p>Pitch moment coefficient is the net pitching moment about the CG, including damping and a tiny deliberate
          random disturbance the simulation adds to prevent an over-perfect flight.
          <GlossaryHelp term={stabilityTerms.moment} label="Pitch moment coefficient" /> Pitch damping coefficient is
          the simulation&apos;s damping term. Under Classic Extended Barrowman, which keeps desktop OR 24.12&apos;s model, the squared ratio of pitch
          rate to airspeed is multiplied by three and by a factor based on the body, fins and pitch center, and the aerodynamic pitch moment about the
          nose tip caps the result. Under the other models it is taken about the CG: that squared term once, capped at the pitch moment about the CG,
          plus a part in proportion to pitch rate ÷ airspeed. Here pitch
          rate means the turning in the plane of the airflow, so the sign can differ from the Pitch rate chart&apos;s; it is not a damping ratio.
          <GlossaryHelp term={stabilityTerms.damping} label="Pitch damping coefficient" /></p>
      </Note>}
      <div className="comparison-controls">
        <label>Comparison chart
          <select value={comparison} onChange={(e) => { setPreviousPlots(null); setComparison(e.target.value); }}>
            <option value="">None</option>
            {PRESETS.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
            <option value="custom">Custom plot</option>
            <option value="ground-track">Ground track</option>
          </select>
        </label>
        <span className="chart-comparison-note">Add a comparison above the separate charts.</span>
        {boosters.length > 0 && <label>Flight branch
          <select value={branchIndex} onChange={(e) => {
            setBranchChoice({ ...branchChoice, index: Number(e.target.value) });
            setZoomed(false); setZoomPct(100);
          }}>
            <option value={0}>Sustainer stack</option>
            {boosters.map((b, i) => <option key={i + 1} value={i + 1}>Booster {i + 1}: {b.name}</option>)}
          </select>
        </label>}
      </div>
      {comparison === 'custom' && <div className="comparison-controls">
        {(['x', 'y'] as const).map(axis => <label key={axis}>Custom {axis.toUpperCase()} axis
          <select aria-label={`Custom ${axis.toUpperCase()} axis`} value={custom[axis]}
            onChange={e => { setPreviousPlots(null); setCustom({ ...custom, [axis]: e.target.value }); }}>
            {!axesCatalog.some(d => d.key === custom[axis]) && <option value={custom[axis]}>{custom[axis]} (no recorded data)</option>}
            {axesCatalog.map(d => <option key={String(d.key)} value={String(d.key)}>{d.title}{d.unit ? ` (${d.unit})` : ''}</option>)}
          </select>
        </label>)}
        {onFullSeries && <button className="chart-btn" disabled={exportBusy !== null || !!staleReason || !!flightRunning}
          aria-describedby={staleReason || flightRunning ? 'flight-data-stale' : undefined}
          onClick={event => {
            focusFlightPlots(event.currentTarget);
            setExportBusy('plots'); setPlotError(null); setOperationMessage('');
            onFullSeries().then(full => {
              if (mounted.current && currentResult.current === result) {
                const { branchIndex: selectedIndex, axesCatalog: previous } = currentAxes.current;
                const selectedBranch = boosterBranches(full)[selectedIndex - 1] ?? full;
                const next = flightChartCatalogs(chartSeries(selectedBranch), { units: prefs.units }, palette).axesCatalog;
                const added = next.some(series => !previous.some(option => option.key === series.key));
                setFullRecording({ original: result, full });
                setOperationMessage(added ? 'More series are available in Custom X axis and Custom Y axis.'
                  : 'No additional series are available for this branch.');
              }
            })
              .catch((e: unknown) => { if (mounted.current && currentResult.current === result) setPlotError(e instanceof Error ? e.message : String(e)); })
              .finally(() => { if (mounted.current && currentResult.current === result) setExportBusy(null); });
          }}>{exportBusy === 'plots' ? 'Re-flying…' : 'Load all plot series'}</button>}
        <span className="chart-comparison-note">Choose from this branch's recorded series.{onFullSeries ? ' Load all plot series re-flies the shown flight for additional quantities.' : ''}</span>
        {/* Always mounted (audit 2026-09-22), and sr-only while empty so the
            row's flex gap does not space an empty region. */}
        <div role="alert" className={plotError ? 'plot-series-alert' : 'plot-series-alert sr-only'}>
          {plotError && <Note as="p" tier="information">Plot series could not be loaded: {plotError}</Note>}
        </div>
      </div>}
      <div className="flight-event-picker" role="group" aria-label="Plot flight events">
        <span className="chart-comparison-note">Events on time charts:</span>
        {PLOT_EVENTS.map(([type, title]) => <button key={type} className="series-chip"
          aria-label={`Show event: ${title}`} aria-pressed={selectedEvents.includes(type)} onClick={() => {
            setSelectedEvents(prev => prev.includes(type) ? prev.filter(e => e !== type) : [...prev, type]);
          }}>{selectedEvents.includes(type) ? '✓ ' : ''}{title}</button>)}
      </div>
      {legend.length > 0 && <div className="flight-series-legend" role="group" aria-label="Emphasize plotted series">
        <span className="chart-comparison-note">Emphasize: hover, focus or tap. Tap again or press Escape to clear.</span>
        {legend.map((d) => <button key={String(d.key)} className={`series-chip ${emphasis === d.key ? 'series-emphasized' : ''}`}
          aria-label={`Emphasize ${d.title}`} aria-pressed={pinned === d.key}
          onMouseEnter={() => setHovered(d.key)} onMouseLeave={() => setHovered(null)}
          onFocus={() => { setHovered(null); setFocused(d.key); }} onBlur={() => setFocused(null)}
          onClick={() => { setHovered(null); setFocused(null); setPinned(pinned === d.key ? null : d.key); }}
          onKeyDown={(e) => { if (e.key === 'Escape') { setHovered(null); setFocused(null); setPinned(null); } }}>
          <LineSample color={d.color} dash={d.dash} />{d.title}
          <span className="series-emphasis-mark" aria-hidden="true" style={{ visibility: emphasis === d.key ? 'visible' : 'hidden' }}>✓</span>
        </button>)}
      </div>}
      {onFullSeries && <p className="chart-comparison-note">{exportLayout
        ? `Downloads use layout “${exportLayoutLabel}” for all flight branches. Missing series stay blank; a missing selected event leaves that branch without samples.`
        : 'Downloads include every recorded series and all flight branches.'} The comparison choice and zoom do not change the files.</p>}
      <SavedFlightPlots draftStore={plotNameDraft} current={{ panels: [...selected].map(String), comparison, custom, events: selectedEvents }} onApply={layout => {
        setPreviousPlots(null);
        setSelected(new Set(layout.panels)); setComparison(layout.comparison); setCustom(layout.custom ?? { x: 'time', y: 'altitude' });
        setSelectedEvents(layout.events ?? DEFAULT_PLOT_EVENTS);
      }} />
      {selected.has('stabilityPercent') && <Note as="p" tier="information" className="chart-comparison-note">
        Stability percentage uses the aerodynamic length of the stages flying at each recorded sample.
        It is not shown where CP, CG or that length is missing, or after recovery deployment or tumbling.
        The flight CP depends on speed and angle of attack, so it can differ from the static design value.
      </Note>}
      {(visible.length > 0 || (preset?.x === 'time' && usableSeries(shown.series, [...preset.left, ...preset.right], preset.x))) && (
        <div className="chart-toolbar">
          <GestureHints />
          <button className="chart-btn" disabled={!zoomed}
            onClick={event => {
              const explore = flightPlots.current?.querySelector<HTMLButtonElement>('.charts-grid .chart-keyboard-controls button')
                ?? flightPlots.current?.querySelector<HTMLButtonElement>('.comparison-panel .chart-keyboard-controls button');
              handoffFocus(event.currentTarget, explore);
              resetPlots(plotsRef.current); setZoomed(false); setZoomPct(100);
            }}
            title="Show the whole flight again (same as double-clicking a chart)">
            Reset time charts
          </button>
          {/*
            How far in the wheel has gone. 100% is the whole flight. Deliberately
            NOT aria-live: it changes on every wheel event, which would make a
            screen reader announce dozens of times per gesture; the reset button
            beside it is the accessible way back.
          */}
          <span className="chart-zoom-pct" title="Zoom depth — 100% is the whole flight">
            {zoomPct < 1000 ? zoomPct.toFixed(0) : Math.round(zoomPct / 100) * 100}%
          </span>
        </div>
      )}
      <div className="sr-only" role="status">{comparisonNote}</div>
      {preset && <ComparisonChart key={`${panelKey}-${preset.id}-${preset.x}-${preset.left.join(',')}`} series={shown.series} preset={preset}
        onStatus={setComparisonNote}
        emphasis={emphasis}
        flightName={plotIdentity} catalog={plotCatalog} plots={plotsRef.current}
        events={shown.events} selectedEvents={selectedEvents}
        onZoomChange={(z, pct) => { setZoomed(z); setZoomPct(pct); }}
        modelLimit={cantedRollRateLimit([preset.x, ...preset.left, ...preset.right], cantedFins)}
        csvNote={chartCsvNote([preset.x, ...preset.left, ...preset.right])} />}
      <div className="charts-grid">
        {visible.map((d) => (
          <Panel key={`${panelKey}-${String(d.key)}`} result={shown} def={d} flightName={plotIdentity} plots={plotsRef.current}
            selectedEvents={selectedEvents}
            emphasis={emphasis}
            csvNote={chartCsvNote([String(d.key)])}
            modelLimit={cantedRollRateLimit([String(d.key)], cantedFins)}
            expanded={expandedKeys.has(d.key)} onToggleExpand={() => toggleExpand(d.key)}
            onZoomChange={(z, pct) => { setZoomed(z); setZoomPct(pct); }} />
        ))}
      </div>
      {selected.size === 0 && (
        <div className="panel placeholder">Select at least one series to plot.</div>
      )}
    </div>
  );
}
