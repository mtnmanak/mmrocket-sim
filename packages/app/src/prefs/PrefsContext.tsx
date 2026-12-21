import { normalizeSafetyLimits } from '../services/safetyLimits.js';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { UNITS, type Quantity, type UnitSelection } from './units.js';
import { normalizePrinter } from './printers.js';
import { normalizeDragAnalysis } from './dragAnalysis.js';
import { normalizeFlightPlots } from './flightPlots.js';
import { normalizeFlightAdvisories } from './flightAdvisories.js';
import { DEFAULT_PREFS, normalizeNotePreferences, type Preferences } from './preferences.js';
import type { AeroChoice } from './aeroChoice.js';
import { normalizeRunColumns } from '../services/runSummaryColumns.js';
import { normalizeExportLayouts } from '../services/flightExportLayouts.js';
import { sessionDebugLog } from '../services/sessionDebugLog.js';
import { MAX_DIMENSION_M } from '../tree/schema.js';

// The stored shape and its defaults, and the aero choice, live in React-free
// modules (2026-10-01: the headless Launch reads them with no React mounted).
// Re-exported, never copied: aeroChoice.test.ts checks every binding is the
// module's own.
export type { Preferences } from './preferences.js';
export { DEFAULT_PREFS, normalizeNotePreferences } from './preferences.js';
export type { AeroChoice } from './aeroChoice.js';
export { AERO_NAME, aeroChoiceOf, aeroOptionLabel, effectiveAero, prefsForAeroChoice } from './aeroChoice.js';

const STORAGE_KEY = 'online-openrocket.prefs.v1';

/**
 * The stored unit per quantity, keeping only symbols that quantity can convert
 * (audit 2026-09-22). units.ts's `unitDef` converts an unknown symbol as the
 * quantity's FIRST unit while every label prints the stored one, so a stale or
 * corrupt symbol put metres under a "furlong" heading — the CSV headers among
 * them. An unknown one, or a quantity not stored at all, takes the default.
 */
function knownUnits(stored: Partial<UnitSelection> | undefined, lastUnits: UnitSelection): UnitSelection {
  const out = { ...DEFAULT_PREFS.units };
  for (const q of Object.keys(out) as Quantity[]) {
    const sym: unknown = stored?.[q];
    if (typeof sym === 'string' && UNITS[q].some((u) => u.symbol === sym)) out[q] = sym;
  }
  // N032: an older store's shared distance choice starts both groups.
  // Validate distance first; an explicit but invalid altitude takes its default.
  if (stored?.altitude === undefined) out.altitude = out.distance;
  // Charts rebuild when the units reference changes.
  return (Object.keys(out) as Quantity[]).every(q => out[q] === lastUnits[q]) ? lastUnits : out;
}

function load(lastUnits = DEFAULT_PREFS.units, event?: StorageEvent): Preferences | undefined {
  let raw: string | null;
  try {
    const storage = localStorage;
    if (event && event.storageArea !== storage) return undefined;
    raw = storage.getItem(STORAGE_KEY);
  }
  catch { return undefined; }
  if (!raw) return DEFAULT_PREFS;
  try {
    const rawParsed: unknown = JSON.parse(raw);
    if (!rawParsed || typeof rawParsed !== 'object' || Array.isArray(rawParsed)) return DEFAULT_PREFS;
    const parsed = rawParsed as Partial<Preferences>;
    for (const key of ['stickyWorkspaceBar', 'compactWorkspaceBar', 'walls2d', 'grid2d', 'rulerReversed2d', 'rogersKbf', 'daylight', 'tourOff', 'rulers2d', 'themeExplicit', 'supersonicAero', 'impulseBand', 'compareFinishes'] as const) {
      if (typeof parsed[key] !== 'boolean') delete parsed[key];
    }
    if (!parsed.themeExplicit) delete parsed.theme;
    // v0.025 stored a boolean; migrate it into the three-way aeroModel.
    if (!parsed.aeroModel && parsed.supersonicAero) parsed.aeroModel = 'supersonic';
    // Unknown stored choices must use the same defaults as the controls and
    // flight model, including after a rollback (audit 2026-10-11, S7d-3).
    if (!['classic', 'supersonic', 'auto', 'hybrid'].includes(parsed.aeroModel!)) delete parsed.aeroModel;
    if (!['light', 'dark', 'system'].includes(parsed.theme!)) delete parsed.theme;
    if (!['radius', 'diameter'].includes(parsed.radiusMode!)) delete parsed.radiusMode;
    if (!['both', 'callout', 'axis', 'off'].includes(parsed.markers3d!)) delete parsed.markers3d;
    if (!['cal', 'pct', 'both'].includes(parsed.stabilityUnit!)) delete parsed.stabilityUnit;
    if (!['creation', 'name', 'name-desc', 'motor', 'motor-desc'].includes(parsed.configurationSort!)) delete parsed.configurationSort;
    if (parsed.fieldPrecision !== 'auto' && parsed.fieldPrecision !== 3 && parsed.fieldPrecision !== 4) delete parsed.fieldPrecision;
    if (!['nose', 'aft', 'offset'].includes(parsed.rulerReference2d!)) delete parsed.rulerReference2d;
    if (typeof parsed.rulerOffset2dM !== 'number' || !Number.isFinite(parsed.rulerOffset2dM)
      || Math.abs(parsed.rulerOffset2dM) > MAX_DIMENSION_M) delete parsed.rulerOffset2dM;
    // A stored printer that isn't three positive numbers is dropped, not
    // repaired — planning cuts for a half-parsed machine is worse than not
    // offering to split at all. Absent stays absent (no printer configured).
    const printer = normalizePrinter(parsed.printer);
    if (printer) parsed.printer = printer;
    else delete parsed.printer;
    const dragAnalysis = normalizeDragAnalysis(parsed.dragAnalysis);
    if (dragAnalysis) parsed.dragAnalysis = dragAnalysis;
    else delete parsed.dragAnalysis;
    const runColumns = normalizeRunColumns(parsed.runColumns);
    if (runColumns) parsed.runColumns = runColumns;
    else delete parsed.runColumns;
    if (parsed.flightExportLayouts !== undefined) parsed.flightExportLayouts = normalizeExportLayouts(parsed.flightExportLayouts);
    if (!parsed.flightExportLayouts?.some(l => l.id === parsed.flightExportLayoutId)) delete parsed.flightExportLayoutId;
    if (parsed.flightPlots !== undefined) parsed.flightPlots = normalizeFlightPlots(parsed.flightPlots);
    const flightAdvisories = normalizeFlightAdvisories(parsed.flightAdvisories);
    if (flightAdvisories) parsed.flightAdvisories = flightAdvisories;
    else delete parsed.flightAdvisories;
    const safetyLimits = normalizeSafetyLimits(parsed.safetyLimits);
    if (safetyLimits) parsed.safetyLimits = safetyLimits;
    else delete parsed.safetyLimits;
    if (!Array.isArray(parsed.resultTiles) || !parsed.resultTiles.every((tile) => typeof tile === 'string')) {
      delete parsed.resultTiles;
    }
    return {
      ...DEFAULT_PREFS,
      ...parsed,
      ...normalizeNotePreferences(parsed),
      units: knownUnits(parsed.units, lastUnits),
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

type PrefsEdit = (latest: Preferences) => Preferences | string;

interface PrefsContextValue {
  prefs: Preferences;
  /** Apply an explicit choice or an ID-based edit to current storage. Returns a validation error, if any. */
  editPrefs: (edit: PrefsEdit) => string | undefined;
  /** Theme with 'system' resolved to what the OS reports right now. */
  resolvedTheme: 'light' | 'dark';
  /** Whether daylight mode is on (it outranks resolvedTheme when it is). */
  daylight: boolean;
  /**
   * True once a preference write has been refused (private mode, blocked site
   * data, quota). Every setting still works for this session and then silently
   * reverts on reload — which is indistinguishable from a broken setting, and
   * is one of the two live explanations for the "Tour Off doesn't work"
   * report. The session autosave already surfaces its equivalent.
   */
  saveFailing: boolean;
  /**
   * A SESSION-ONLY aero-model choice made from the vitals strip. Null means
   * "follow the stored preference". Deliberately not persisted and not part of
   * SessionState: an experiment must not quietly become next session's
   * default, which is the owner's ruling (2026-08-26). Lives here rather than
   * in App so the Preferences dialog can see it — two selects on screen
   * showing different models with no explanation is the collision this
   * placement exists to prevent.
   */
  aeroOverride: AeroChoice | null;
  setAeroOverride: (v: AeroChoice | null) => void;
}

const PrefsContext = createContext<PrefsContextValue>({
  prefs: DEFAULT_PREFS,
  editPrefs: () => undefined,
  resolvedTheme: 'light',
  daylight: false,
  saveFailing: false,
  aeroOverride: null,
  setAeroOverride: () => {},
});

export function PrefsProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState(() => ({ prefs: load() ?? DEFAULT_PREFS, saveFailing: false }));
  const current = useRef(state);
  const { prefs, saveFailing } = state;
  const [aeroOverride, setAeroOverride] = useState<AeroChoice | null>(null);
  useEffect(() => { sessionDebugLog.preferences(prefs, aeroOverride); }, [prefs, aeroOverride]);
  const [systemDark, setSystemDark] = useState<boolean>(
    () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches,
  );

  useEffect(() => {
    if (typeof matchMedia === 'undefined') return;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY) return;
      const latest = load(current.current.prefs.units, event);
      if (!latest) return;
      current.current = { ...current.current, prefs: latest };
      setState(current.current);
    };
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, []);

  const editPrefs = useCallback((edit: PrefsEdit): string | undefined => {
    const stored = load(current.current.prefs.units);
    // After a refused write, memory holds this tab's most recent preferences.
    // Apply the action once, including when the browser refuses this write too.
    const latest = current.current.saveFailing ? current.current.prefs : stored ?? current.current.prefs;
    const edited = edit(latest);
    if (typeof edited === 'string') return edited;
    if (edited === latest) {
      if (edited !== current.current.prefs) {
        current.current = { ...current.current, prefs: edited };
        setState(current.current);
      }
      return undefined;
    }
    const next = { ...edited, ...normalizeNotePreferences(edited) };
    let ok = false;
    if (stored) {
      try {
        // Some browsers accept the write without saving it.
        const json = JSON.stringify(next);
        localStorage.setItem(STORAGE_KEY, json);
        ok = localStorage.getItem(STORAGE_KEY) === json;
      } catch { /* private mode / quota */ }
    }
    current.current = { prefs: next, saveFailing: !ok };
    setState(current.current);
    return undefined;
  }, []);

  const value = useMemo<PrefsContextValue>(() => ({
    prefs,
    editPrefs,
    resolvedTheme: prefs.theme === 'system' ? (systemDark ? 'dark' : 'light') : prefs.theme,
    daylight: prefs.daylight ?? false,
    saveFailing,
    aeroOverride,
    setAeroOverride,
  }), [prefs, editPrefs, systemDark, saveFailing, aeroOverride]);

  return <PrefsContext.Provider value={value}>{children}</PrefsContext.Provider>;
}

export function usePrefs(): PrefsContextValue {
  return useContext(PrefsContext);
}
