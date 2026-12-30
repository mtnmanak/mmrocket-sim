import { highestTier, noteFlags } from '../services/importNotes.js';
import { Note, type NoteTier } from './Note.js';
import { importMotorFiles as readMotorFiles } from '../services/importMotorFiles.js';
import {
  useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode,
} from 'react';
import { useBackdropClose, useDialog } from './useDialog.js';
import { useRovingRows } from './useRovingRows.js';
import { useSettledStatus } from './useSettledStatus.js';
import { useCatalogue, useCatalogueOverlay } from './useCatalogue.js';
import { useOnline } from '../hooks/useOnline.js';
import { handoffFocus, handoffFocusAfterCommit } from './useFocusHandoff.js';
import {
  reportedCatalogueChanges, changedMotorsInDesign, checkForCatalogueUpdates, designChangeLine, describeOverlay, discardCatalogueOverlay,
  catalogueIsTabOnly, catalogueTabOnly, restoredCatalogueConflicts,
} from '../services/catalogueOverlay.js';
import type { MotorSpec } from '@online-openrocket/engine';
import {
  MOTOR_DB, MOTOR_DB_DATE, classLabel, classesFittingMount,
  displayDesignation, displayMotorManufacturer, filterMotors, fitsMount, hasMassData, impulseClassesForMount, isAvailable, namedDelayChoices,
  manufacturersForMount, propellantsForMount, rangesForMount,
  sortMotors, type CatalogueChange, type MotorDbEntry, type MotorSortKey,
} from '../services/motorDb.js';
import {
  acknowledgeExMotorIdRepair, deleteExMotor, exLibraryBackupNote, exToDbEntry, loadExMotors, sameListedExMotor,
} from '../services/exMotors.js';
import {
  bundledFiles, defaultDelay, headerMasses, knownNoPublishedCurve, pickSampleFile,
} from '../services/thrustcurve.js';
import { adjustableDelayRange, delayConstraint, delayPolicy, fixedPluggedOnly, policyDelayOptions, revisedFixedDefault } from '../services/motorDelayPolicy.js';
import { loadMotorForMount, MOTOR_PICK_TIMEOUT, type MotorSelection } from '../services/motorLoad.js';
import { usePrefs } from '../prefs/PrefsContext.js';
import { motorBoreLimitMm } from '../services/assumedBore.js';
import { noticeQuantity, siToUi } from '../prefs/units.js';
import { publishCatalogueCheckResult } from '../services/catalogueAutoCheck.js';
import { NumField } from './NumField.js';
import { UnitChip } from './UnitChip.js';
import type { MotorMeta } from '../services/simReport.js';
import { runDate } from '../services/simReport.js';
import { catalogueCheckedAt } from '../services/catalogueClient.js';
import { noteText } from '../services/noteField.js';

/**
 * Full-database motor browser: manufacturer + diameter-class toggles (motors
 * larger than the mount never show; smaller classes ride in adapters), OOP
 * toggle, free-text search, and a sortable table. Motors longer than the
 * mount's max motor length (set on its motor card — it's a property
 * of the rocket, not a browser filter) are flagged ⚠ but stay selectable —
 * the length limit is a heads-up (hidden internal components), not a hard rule.
 */

const FILTERS_KEY = 'online-openrocket.motor-filters.v1';
const ROW_CAP = 400;
type ExSource = NonNullable<MotorDbEntry['exSource']>;
const EX_SOURCES: { source: ExSource; label: string; title: string; detail: string }[] = [
  { source: 'eng', label: '.eng', title: 'Motors imported in RASP format', detail: 'imported in RASP format' },
  { source: 'rse', label: '.rse', title: 'Motors imported in RockSim format', detail: 'imported in RockSim format' },
  { source: 'snapshot', label: 'saved design',
    title: 'A motor restored from a saved design whose original file type is unknown',
    detail: 'restored from a saved design; original file type unknown' },
];
const SORT_KEYS = {
  designation: true, manufacturerAbbrev: true, diameter: true, length: true,
  burnTimeS: true, totImpulseNs: true, avgThrustN: true, totalWeightG: true,
} satisfies Record<MotorSortKey, true>;

interface StoredFilters {
  manufacturers: string[];
  exSources: ExSource[];
  classes: number[];
  /** Impulse letters, e.g. ["H","I"]; empty = all. */
  impulse: string[];
  /** Propellant names; empty = all. Behind "more filters". */
  propellants: string[];
  includeOOP: boolean;
  /** Hide motors longer than the mount's stated room. */
  fitsOnly: boolean;
  /** Inclusive windows; null = unbounded that end. Behind "All filters". */
  burnMin: number | null;
  burnMax: number | null;
  impulseMin: number | null;
  impulseMax: number | null;
  /** Whether the second filter row is open. */
  showAll: boolean;
  sortKey: MotorSortKey;
  sortDir: 1 | -1;
}

const DEFAULT_FILTERS: StoredFilters = {
  manufacturers: [],
  exSources: [],
  classes: [],
  impulse: [],
  propellants: [],
  includeOOP: false,
  fitsOnly: false,
  burnMin: null,
  burnMax: null,
  impulseMin: null,
  impulseMax: null,
  showAll: false,
  sortKey: 'totImpulseNs',
  sortDir: -1,
};

/** The narrowing filters that live under "All filters", reset. */
const FOLDED_CLEAR: Partial<StoredFilters> = {
  propellants: [], burnMin: null, burnMax: null, impulseMin: null, impulseMax: null,
};

function loadFilters(): StoredFilters {
  try {
    const raw = localStorage.getItem(FILTERS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return DEFAULT_FILTERS;
    const stored = parsed as Record<string, unknown>;
    const number = (v: unknown, fallback: number | null) =>
      v === null || (typeof v === 'number' && Number.isFinite(v)) ? v : fallback;
    const strings = (v: unknown, fallback: string[]) =>
      Array.isArray(v) && v.every((s) => typeof s === 'string') ? v as string[] : fallback;
    const numbers = (v: unknown, fallback: number[]) =>
      Array.isArray(v) && v.every((n) => typeof n === 'number' && Number.isFinite(n)) ? v as number[] : fallback;
    // Every persisted field needs a reader, including future optional fields.
    return {
      manufacturers: strings(stored['manufacturers'], DEFAULT_FILTERS.manufacturers),
      exSources: Array.isArray(stored['exSources'])
        && stored['exSources'].every((s: unknown) => EX_SOURCES.some(({ source }) => source === s))
        ? stored['exSources'] as ExSource[] : DEFAULT_FILTERS.exSources,
      classes: numbers(stored['classes'], DEFAULT_FILTERS.classes),
      impulse: strings(stored['impulse'], DEFAULT_FILTERS.impulse),
      propellants: strings(stored['propellants'], DEFAULT_FILTERS.propellants),
      includeOOP: typeof stored['includeOOP'] === 'boolean' ? stored['includeOOP'] : DEFAULT_FILTERS.includeOOP,
      fitsOnly: typeof stored['fitsOnly'] === 'boolean' ? stored['fitsOnly'] : DEFAULT_FILTERS.fitsOnly,
      burnMin: number(stored['burnMin'], DEFAULT_FILTERS.burnMin),
      burnMax: number(stored['burnMax'], DEFAULT_FILTERS.burnMax),
      impulseMin: number(stored['impulseMin'], DEFAULT_FILTERS.impulseMin),
      impulseMax: number(stored['impulseMax'], DEFAULT_FILTERS.impulseMax),
      showAll: typeof stored['showAll'] === 'boolean' ? stored['showAll'] : DEFAULT_FILTERS.showAll,
      sortKey: typeof stored['sortKey'] === 'string' && Object.hasOwn(SORT_KEYS, stored['sortKey'])
        ? stored['sortKey'] as MotorSortKey : DEFAULT_FILTERS.sortKey,
      sortDir: stored['sortDir'] === 1 || stored['sortDir'] === -1 ? stored['sortDir'] : DEFAULT_FILTERS.sortDir,
    } satisfies Required<StoredFilters>;
  } catch {
    return DEFAULT_FILTERS;
  }
}

const SORTABLE: { key: MotorSortKey; label: string }[] = [
  { key: 'designation', label: 'Motor' },
  { key: 'manufacturerAbbrev', label: 'Mfr' },
  { key: 'diameter', label: 'Diam' },
  { key: 'length', label: 'Length' },
  { key: 'burnTimeS', label: 'Burn (s)' },
  { key: 'totImpulseNs', label: 'Impulse (Ns)' },
];

/**
 * Custom and Plugged are always offered. Auto needs a motor with a usable
 * or unknown charge policy. Numeric choices come from the current list.
 */
function delayOffered(motor: MotorDbEntry, delay: number | 'auto' | 'custom'): boolean {
  if (delay === 'auto' || delay === 'custom') return !fixedPluggedOnly(delayPolicy(motor));
  return delay === Infinity || policyDelayOptions(motor).includes(delay);
}

/** The impulse-class ramp, A (coldest) to O (hottest), as brand tokens. */
const IMPULSE_FILL: Readonly<Record<string, string>> = {
  A: 'var(--mmr-chart-impulse-a)', B: 'var(--mmr-chart-impulse-b)', C: 'var(--mmr-chart-impulse-c)',
  D: 'var(--mmr-chart-impulse-d)', E: 'var(--mmr-chart-impulse-e)', F: 'var(--mmr-chart-impulse-f)',
  G: 'var(--mmr-chart-impulse-g)', H: 'var(--mmr-chart-impulse-h)', I: 'var(--mmr-chart-impulse-i)',
  J: 'var(--mmr-chart-impulse-j)', K: 'var(--mmr-chart-impulse-k)', L: 'var(--mmr-chart-impulse-l)',
  M: 'var(--mmr-chart-impulse-m)', N: 'var(--mmr-chart-impulse-n)', O: 'var(--mmr-chart-impulse-o)',
};

/**
 * A motor impulse class as the brand shows it (mmr-brand 1.1.0, SPEC §3.2):
 * the letter, always, on a filled chip in the class's colour from the
 * cold-to-hot ramp (`--mmr-chart-impulse-a` … `-o`), set in
 * `--mmr-chart-impulse-label`. The ramp is ordinal and neighbouring classes
 * look alike by design, so the letter is the information and the colour only
 * groups it. A letter outside A–O (none in the catalogue today) keeps the
 * plain letter rather than borrowing a neighbour's colour.
 */
export function ImpulseBadge({ letter }: { letter: string }) {
  const fill = Object.hasOwn(IMPULSE_FILL, letter) ? IMPULSE_FILL[letter] : undefined;
  if (!fill) return <>{letter}</>;
  return <span className="impulse-badge" style={{ background: fill }}>{letter}</span>;
}

/**
 * One filter chip. It is a TOGGLE, so it says so (audit 2026-09-22): the
 * on-state was a CSS class alone — outside the Daylight theme a border and text
 * shade, no fill — so a screen reader heard no state and a low-vision user saw
 * only a slightly darker edge, while persisted chips hid motors with no audible
 * reason. `aria-pressed` carries the state (FlightCharts' series chips already
 * set it) and a ✓ carries it without colour; the ✓ is hidden from the reader,
 * which already hears "pressed".
 */
function FilterChip({ on, onToggle, children, title }: {
  on: boolean;
  onToggle: () => void;
  children: ReactNode;
  title?: string;
}) {
  return (
    <button className={`series-chip ${on ? 'series-chip-on' : ''}`} aria-pressed={on} onClick={onToggle} title={title}>
      {on && <span aria-hidden="true">✓ </span>}
      {children}
    </button>
  );
}

export interface CatalogueReceiptMotor {
  label: string;
  manufacturer?: string;
  motorId?: string;
  pendingChanges?: readonly CatalogueChange[];
}

export function MotorBrowser({ mountDiameterMm, boreAssumed, maxMotorLengthM, onSelect, onClose, loadedMotors, recoveryAdviceFor, beginSelection, fileMotorIds, initialExId }: {
  beginSelection?: () => MotorSelection;
  initialExId?: string;
  /** Motors carried by the opened file on this mount, even when too wide. */
  fileMotorIds?: readonly string[];
  recoveryAdviceFor?: (delay: number, auto: boolean) => string | null;
  mountDiameterMm: number;
  boreAssumed?: boolean;
  /** Mount max motor length (SI m); null = no limit. */
  maxMotorLengthM: number | null;
  onSelect: (label: string, spec: MotorSpec, meta: MotorMeta) => void;
  onClose: () => void;
  /** Every motor loaded in the design, so a catalogue check can name the ones it changed. */
  loadedMotors?: readonly CatalogueReceiptMotor[];
}) {
  const { prefs } = usePrefs();
  const motorSym = prefs.units.motorDimensions;

  // --- "Check for newer motors" (v0.110; the curated catalogue since row 110).
  // The shipped catalogue plus whatever a previous check — this button, or the
  // automatic one on load — left in this browser; see catalogueOverlay.ts.
  const catalogue = useCatalogue();
  const overlay = useCatalogueOverlay();
  const restoredConflicts = restoredCatalogueConflicts(overlay);
  const changedCount = useMemo(() => overlay ? reportedCatalogueChanges(overlay.changed).length : 0, [overlay]);
  const [checking, setChecking] = useState(false);
  const [checkNote, setCheckNote] = useState<string[] | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const checkAbort = useRef<AbortController | null>(null);
  const stopCheckButton = useRef<HTMLButtonElement>(null);
  const startCheckButton = useRef<HTMLButtonElement>(null);
  const closeBrowserButton = useRef<HTMLButtonElement>(null);
  const focusCheckStop = useRef(false);
  const restoreCheckFocus = useRef(false);
  useEffect(() => () => checkAbort.current?.abort(), []);
  useLayoutEffect(() => {
    if (checking) {
      if (focusCheckStop.current) {
        const active = document.activeElement;
        if (active && (active === document.body || active === startCheckButton.current)) {
          handoffFocus(active, stopCheckButton.current);
        }
      }
      focusCheckStop.current = false;
      return;
    }
    if (!restoreCheckFocus.current) return;
    restoreCheckFocus.current = false;
    const start = startCheckButton.current;
    handoffFocus(document.body, start && !start.disabled ? start : closeBrowserButton.current);
  }, [checking]);
  /**
   * Cancels a motor download when the dialog goes away — the case
   * `fetchMotorSpec`'s own signal parameter names ("an unmounting dialog").
   * Without it, ✕ Close / the backdrop / Escape all stayed live during the
   * fetch and `onSelect` fired afterwards, loading a motor the user had
   * cancelled and moving the design's mass, CG and stability.
   */
  const loadAbort = useRef<AbortController | null>(null);
  const pendingSelection = useRef<{ settled?: () => void } | null>(null);
  useEffect(() => () => { loadAbort.current?.abort(); pendingSelection.current?.settled?.(); }, []);
  const offline = !useOnline();
  // A stored snapshot older than the built-in data is not the data in use (thrustcurve.ts's
  // activeSnapshot refuses it): show the built-in date, and never that snapshot's check.
  const snapshot = overlay?.snapshot && overlay.snapshot.generated >= MOTOR_DB_DATE ? overlay.snapshot : undefined;
  const dataDate = snapshot?.generated ?? MOTOR_DB_DATE;
  const checkedDate = offline ? undefined : catalogueCheckedAt(snapshot?.checkedAt, snapshot?.checkedRunId, dataDate);
  const catalogueAgeDays = Math.max(0, Math.floor((Date.now() - Date.parse(checkedDate ?? dataDate)) / 86_400_000));
  const formatDate = (at: string): string => Number.isFinite(Date.parse(at))
    ? runDate(new Date(at), true) : 'on an unknown date';

  /**
   * The button always FORCES its check (row 110): the check also runs by
   * itself on load, so an unforced press would almost always answer with that
   * result instead of asking. When the snapshot has not moved, a forced check
   * costs one manifest request.
   */
  const runCheck = async (): Promise<void> => {
    checkAbort.current?.abort();
    const ctrl = new AbortController();
    checkAbort.current = ctrl;
    setChecking(true);
    setCheckError(null);
    setCheckNote(null);
    try {
      const { overlay: o, silent, changedThisCheck } = await checkForCatalogueUpdates({ force: true, signal: ctrl.signal });
      publishCatalogueCheckResult({ ...o, changed: changedThisCheck });
      const lines = describeOverlay(o, prefs.units);
      if (silent.length) {
        lines.push(`The catalogue lists no motors at all for ${silent.join(', ')} — `
          + 'read as a gap in the catalogue, so none of them were marked out of production.');
      }
      const pending = new Map(loadedMotors?.flatMap(m => m.pendingChanges ?? []).map(c => [c.motorId, c]));
      for (const c of changedMotorsInDesign({ changed: changedThisCheck }, loadedMotors ?? [])) pending.set(c.motorId, c);
      if (pending.size) lines.unshift(designChangeLine([...pending.values()]));
      setCheckNote(lines);
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') setCheckNote(['Stopped. Nothing was changed.']);
      else setCheckError(`Could not check the motor catalogue: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (checkAbort.current === ctrl) {
        restoreCheckFocus.current = stopCheckButton.current !== null && document.activeElement === stopCheckButton.current;
        setChecking(false);
      }
    }
  };

  const [filters, setFiltersRaw] = useState<StoredFilters>(loadFilters);
  const [text, setText] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const allFiltersButton = useRef<HTMLButtonElement>(null);
  const rangeRow = useRef<HTMLDivElement>(null);
  const focusClearedRange = useRef(false);
  const hasRangeFilters = filters.burnMin !== null || filters.burnMax !== null
    || filters.impulseMin !== null || filters.impulseMax !== null;
  useLayoutEffect(() => {
    if (hasRangeFilters || !focusClearedRange.current) return;
    focusClearedRange.current = false;
    // Focus after the reset so the number field starts with a blank draft.
    rangeRow.current?.querySelector('input')?.focus();
  }, [hasRangeFilters]);
  // Report legacy refusals once per opening, through the existing import status region.
  const [initialEx] = useState(() => {
    const notes: string[] = [];
    const motors = loadExMotors(notes, prefs.units, false);
    const flags = noteFlags(notes);
    return { motors, notice: notes.join(' ') || null, tier: highestTier(flags), idRepair: flags.some(note => note.kind === 'I15.ex-library-ids') };
  });
  const [picked, setPicked] = useState<MotorDbEntry | null>(() => {
    const replacement = initialExId ? initialEx.motors.find(motor => motor.motorId === initialExId) : undefined;
    return replacement ? exToDbEntry(replacement) : null;
  });
  const [delay, setDelay] = useState<number | 'auto' | 'custom'>(() => picked ? defaultDelay(picked) ?? 'auto' : 0);
  const [customDelay, setCustomDelay] = useState(6);
  const customDelayHintId = useId();
  const recoveryAdvice = picked ? recoveryAdviceFor?.(
    delay === 'custom' ? customDelay : typeof delay === 'number' ? delay : NaN, delay === 'auto') : null;
  const [busy, setBusy] = useState(false);
  const loadChoice = useRef({ picked, delay, customDelay });
  loadChoice.current = { picked, delay, customDelay };
  useEffect(() => {
    if (!loadAbort.current) return;
    loadAbort.current.abort();
    loadAbort.current = null;
    pendingSelection.current?.settled?.();
    // A bundled-curve chunk can ignore abort; release this choice immediately.
    setBusy(false);
  }, [picked, delay, customDelay]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (initialEx.idRepair) acknowledgeExMotorIdRepair();
  }, [initialEx.idRepair]);
  const [importTier, setImportTier] = useState<NoteTier>(initialEx.tier);
  /** The tier the import notice alone carries — what remains once its error is replaced. */
  const [noticeTier, setNoticeTier] = useState<NoteTier>(initialEx.tier);
  const [notice, setNotice] = useState<string | null>(initialEx.notice);
  const [exMotors, setExMotors] = useState(initialEx.motors);

  const filtersNow = useRef(filters);
  const mounted = useRef(false);
  const importing = useRef<AbortController | null>(null);
  // Close cancels a pending catalogue load and EX import itself, so neither can
  // reach the design even if the host keeps this component mounted.
  const close = () => { importing.current?.abort(); loadAbort.current?.abort(); pendingSelection.current?.settled?.(); onClose(); };
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; importing.current?.abort(); };
  }, []);
  const setFilters = (value: StoredFilters | ((current: StoredFilters) => StoredFilters)) => {
    const next = typeof value === 'function' ? value(filtersNow.current) : value;
    filtersNow.current = next;
    setFiltersRaw(next);
    try {
      localStorage.setItem(FILTERS_KEY, JSON.stringify(next));
    } catch { /* best-effort */ }
  };

  // The effective catalogue (shipped + any live overlay) + imported EX motors
  // under manufacturer "EX".
  const allMotors = useMemo(
    () => [...catalogue, ...exMotors.map(exToDbEntry)],
    [catalogue, exMotors],
  );

  /**
   * Catalogue motors with no usable CATALOGUE weight whose bundled data file
   * states a good pair — the pair that flies (samplesToMotorSpec checks the
   * file's masses first). They are pickable (audit 2026-09-22): 116 of the 157
   * rows the table used to lock out, 14 of them in production (Estes 1/2A6,
   * Cesaroni 320H565-14A, Klima B2, ...), and desktop flies every one. Found
   * the way fetchMotorSpec will find the curve: the same bundle and the same
   * pickSampleFile, including curated corrections. Empty until the bundle
   * chunk loads, so a row unlocks a moment after the dialog opens. Unknown evidence after a chunk failure
   * also permits an on-demand load, whose mass validation still applies.
   */
  const [massLoadable, setMassLoadable] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    let live = true;
    const need = catalogue.filter((m) => !hasMassData(m));
    void Promise.all(need.map(async (m) => {
      try {
        const files = await bundledFiles(m.motorId);
        if (!files.length && !await knownNoPublishedCurve(m.motorId)) return m.motorId;
        const file = pickSampleFile(files, m);
        return file && headerMasses(file) ? m.motorId : null;
      } catch {
        // A missing chunk is unknown evidence. Let Load try the network;
        // fetchMotorSpec still refuses a file with unusable masses.
        return m.motorId;
      }
    })).then((ids) => {
      if (live) setMassLoadable(new Set(ids.filter((id): id is string => id !== null)));
    });
    return () => { live = false; };
  }, [catalogue, overlay?.fetchedAt]);

  const boreLimitMm = motorBoreLimitMm(mountDiameterMm, boreAssumed);
  // The table never offers one; an import or a catalogue update can widen the motor that is picked already.
  const pickedTooWide = picked !== null && !fileMotorIds?.includes(picked.motorId) && !fitsMount(boreLimitMm, picked);
  const fittingClasses = useMemo(
    () => classesFittingMount(boreLimitMm, allMotors),
    [boreLimitMm, allMotors]);
  const impulseClasses = useMemo(
    () => impulseClassesForMount(boreLimitMm, filters.includeOOP, allMotors, fileMotorIds),
    [boreLimitMm, filters.includeOOP, allMotors, fileMotorIds],
  );
  const propellants = useMemo(
    () => propellantsForMount(boreLimitMm, filters.includeOOP, allMotors, fileMotorIds),
    [boreLimitMm, filters.includeOOP, allMotors, fileMotorIds],
  );
  /** What this mount's motors actually span — the placeholders say so. */
  const ranges = useMemo(
    () => rangesForMount(boreLimitMm, filters.includeOOP, allMotors, fileMotorIds),
    [boreLimitMm, filters.includeOOP, allMotors, fileMotorIds],
  );
  const manufacturers = useMemo(
    () => manufacturersForMount(boreLimitMm, filters.includeOOP, allMotors, fileMotorIds),
    [boreLimitMm, filters.includeOOP, allMotors, fileMotorIds],
  );

  // Use the same mount and availability cuts as Makers, without other chips.
  const exSources = useMemo(() => {
    const fitting = filterMotors({ manufacturers: new Set(['EX']), classes: new Set(),
      boreMm: boreLimitMm, includeOOP: filters.includeOOP, fileMotorIds, text: '' }, allMotors);
    return EX_SOURCES.map(type => ({ ...type,
      count: fitting.filter(m => (m.exSource ?? 'snapshot') === type.source).length,
    })).filter(type => type.count > 0);
  }, [boreLimitMm, filters.includeOOP, allMotors, fileMotorIds]);

  /**
   * The chips that APPLY: the persisted selection, intersected with what this
   * mount offers as chips (audit 2026-09-22) — the rule the diameter classes
   * always followed. The filters persist across sessions and mounts, so a maker,
   * letter or propellant chosen on another mount (or under "All filters", which
   * may now be folded) went on filtering with no chip on screen to show it: "No
   * motors match", or a just-imported EX motor missing while the EX chip counted
   * it, because a propellant chip excludes a motor with no propellant at all.
   * The persisted lists are left as they are, so the choice comes back on a
   * mount that offers it. Every offered propellant has a chip.
   */
  const shown = useMemo(() => {
    const makers = new Set(manufacturers.map((m) => m.abbrev));
    const letters = new Set(impulseClasses.map((c) => c.letter));
    const props = new Set(propellants.map((p) => p.name));
    return {
      manufacturers: filters.manufacturers.filter((m) => makers.has(m)),
      exSources: filters.manufacturers.includes('EX') && makers.has('EX')
        ? filters.exSources.filter(s => exSources.some(type => type.source === s)) : [],
      classes: filters.classes.filter((c) => fittingClasses.includes(c)),
      impulse: filters.impulse.filter((l) => letters.has(l)),
      propellants: filters.propellants.filter((p) => props.has(p)),
    };
  }, [filters, manufacturers, impulseClasses, propellants, fittingClasses, exSources]);

  /** Narrowing filters folded away under "All filters" while it is closed — counted on its button. */
  const hiddenCount = filters.showAll ? 0
    : shown.propellants.length
      + [filters.burnMin, filters.burnMax, filters.impulseMin, filters.impulseMax].filter((b) => b !== null).length;
  const clearChips = (event: MouseEvent<HTMLButtonElement>, key: keyof typeof shown) => {
    const button = event.currentTarget;
    if (document.activeElement === button) {
      button.parentElement?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus();
    }
    setFilters({ ...filters, [key]: [] });
  };

  const rows = useMemo(() => {
    const filtered = filterMotors({
      manufacturers: new Set(shown.manufacturers),
      exSources: new Set(shown.exSources),
      classes: new Set(shown.classes),
      impulse: new Set(shown.impulse),
      propellants: new Set(shown.propellants),
      // Only enforceable when the rocket actually states its room; the
      // checkbox is disabled and explained when it does not.
      maxLengthM: filters.fitsOnly ? maxMotorLengthM : null,
      burnS: { min: filters.burnMin, max: filters.burnMax },
      impulseNs: { min: filters.impulseMin, max: filters.impulseMax },
      boreMm: boreLimitMm,
      fileMotorIds,
      includeOOP: filters.includeOOP,
      text,
    }, allMotors);
    return sortMotors(filtered, filters.sortKey, filters.sortDir);
  }, [filters, shown, text, boreLimitMm, allMotors, maxMotorLengthM, fileMotorIds]);

  // Single files or a whole EX-motor folder (2026-08-05e): every .eng/.rse
  // found is parsed and added to the persistent library; unreadable files are
  // reported by name instead of aborting the batch.
  /** Catches and reports (setError) each file's read and parse failure, so
   *  callers fire it with `void`. */
  const importMotorFiles = async (files: File[]) => {
    importing.current?.abort();
    const operation = new AbortController();
    importing.current = operation;
    setError(null);
    setNotice(null);
    let result: Awaited<ReturnType<typeof readMotorFiles>>;
    try {
      result = await readMotorFiles(files, prefs.units, operation.signal);
    } catch (e) {
      // The service reports per-file failures itself; this catches what it
      // did not (closure audit of v0.194, row A: a library refusal used to
      // become an unhandled rejection and a silent screen).
      if (!mounted.current || operation.signal.aborted) return;
      setImportTier('information');
      setNoticeTier('information');
      setError(e instanceof Error ? e.message : String(e));
      return;
    }
    const { parsed, write, error, notice, tier, noticeTier: noticeOnly } = result;
    if (!mounted.current || operation.signal.aborted) return;
    setImportTier(tier);
    setNoticeTier(noticeOnly);
    setError(error);
    setNotice(notice);
    if (write) {
      setExMotors(write.motors);
      setPicked((p) => p?.motorId.startsWith('ex:')
        ? (write.motors.map(exToDbEntry).find((m) => m.motorId === p.motorId) ?? null) : p);
      setText('');
      // Clear every filter that could hide the motor just imported ("where did
      // it go?"): the maker and diameter chips, and — audit 2026-09-22 — the
      // impulse letters, the propellant chips and the burn/impulse windows too,
      // folded or not. An EX motor has no propellant name, so any propellant
      // chip hid it while the EX chip counted it. "Only motors that fit" goes
      // off only when one of them is too long for it.
      const tooLongNow = maxMotorLengthM !== null
        && parsed.some((m) => m.length / 1000 > maxMotorLengthM + 1e-9);
      setFilters(current => ({
        ...current, ...FOLDED_CLEAR, manufacturers: [], exSources: [], classes: [], impulse: [],
        fitsOnly: current.fitsOnly && !tooLongNow,
      }));
    }
  };

  /**
   * The motor the Delay was last set for. The pick is re-resolved whenever the
   * catalogue changes (below), and a repeat check re-reads the stored result
   * as fresh rows, so the same motor arrives as a new row with nothing changed;
   * re-running the default for it put a delay the user had chosen back to the
   * motor's longest, and Load loaded C6-9 with C6-3 on screen a moment before
   * (review of the audit 2026-09-30 fix). The same motor keeps its delay while
   * its row still offers it; a different motor starts from the default.
   */
  const delayFor = useRef<string | null>(null);
  useEffect(() => {
    const sameMotor = picked !== null && picked.motorId === delayFor.current;
    delayFor.current = picked?.motorId ?? null;
    if (sameMotor) {
      setDelay((d) => (delayOffered(picked, d) ? d : defaultDelay(picked) ?? 'auto'));
      return;
    }
    // Default to the longest PRESCRIBED delay; plugged (Infinity) only when
    // it's the motor's sole option — nobody should get a chute-less flight
    // by default. A motor that lists no delay at all (KBA's "S,M,L", an EX
    // file with an empty field) starts on Auto rather than on a 0 s the
    // catalogue never said (audit 2026-09-22).
    if (picked) setDelay(defaultDelay(picked) ?? 'auto');
  }, [picked]);

  /**
   * The pick follows the catalogue (audit 2026-09-30). It is held as a ROW, and
   * a check or "Discard fetched changes" swaps the rows underneath it: after a
   * discard, Load still loaded the discarded row — a motor that existed only in
   * the fetched changes included — so one motorId flew two ways, the discarded
   * data in this load and the shipped row everywhere else, the split
   * useCatalogue exists to prevent. Re-resolved by id: still in the catalogue,
   * the pick becomes its row there (keeping its delay while that row offers
   * it, above); gone, the pick is cleared. An imported EX motor is never in
   * the catalogue, so a check leaves it alone.
   */
  useEffect(() => {
    setPicked((p) => (p === null || p.motorId.startsWith('ex:')
      ? p
      : catalogue.find((m) => m.motorId === p.motorId) ?? null));
  }, [catalogue]);

  const tooLong = (m: MotorDbEntry) =>
    maxMotorLengthM !== null && m.length / 1000 > maxMotorLengthM + 1e-9;

  const toggle = <T,>(list: T[], v: T): T[] =>
    list.includes(v) ? list.filter((x) => x !== v) : [...list, v];

  const onHeader = (key: MotorSortKey) => {
    setFilters(filters.sortKey === key
      ? { ...filters, sortDir: filters.sortDir === 1 ? -1 : 1 }
      : { ...filters, sortKey: key, sortDir: key === 'designation' || key === 'manufacturerAbbrev' ? 1 : -1 });
  };

  const load = async (from: HTMLButtonElement) => {
    const invalid = dialogRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    if (invalid) { invalid.focus(); return; }
    if (!picked || pickedTooWide) return;
    // Dec21:S3a-1, Dec21:S3a-b2: read the library once before using the displayed delay.
    let exDefinition;
    if (picked.motorId.startsWith('ex:')) {
      const notes: string[] = [];
      const library = loadExMotors(notes, prefs.units);
      const unreadable = noteFlags(notes).some(note => note.kind === 'I15.ex-library-unreadable');
      exDefinition = library.find(m => m.motorId === picked.motorId);
      if (!exDefinition || !sameListedExMotor(exMotors.find(m => m.motorId === picked.motorId), exDefinition)) {
        const updated = exDefinition ? exToDbEntry(exDefinition) : null;
        setExMotors(library);
        setPicked(updated);
        setDelay(updated ? defaultDelay(updated) ?? 'auto' : 0);
        setError(updated ? (!fileMotorIds?.includes(updated.motorId) && !fitsMount(boreLimitMm, updated)
          ? 'The imported motor changed and is too wide for this mount. Choose a motor that fits.'
          : 'The imported motor changed. Check the updated motor and delay, then press Load motor again.')
          : unreadable ? 'The stored motor library could not be read. Re-import the original motor file or choose another motor.'
            : 'The selected imported motor is no longer in the library. Choose another motor.');
        return;
      }
    }
    loadAbort.current?.abort();
    pendingSelection.current?.settled?.();
    const mayLand: MotorSelection = beginSelection?.() ?? (() => true);
    pendingSelection.current = mayLand;
    const ctrl = new AbortController();
    loadAbort.current = ctrl;
    handoffFocusAfterCommit(from, () => {
      setBusy(true);
      setError(null);
      // The import's error is gone, so its amber goes with it: a catalogue load
      // that fails is Information (D7 M01) and the block keeps only the tier
      // the import notice still on screen carries (review of NOTES-1, finding 8).
      setImportTier(noticeTier);
    }, () => from.closest('.motor-load-row')?.querySelector<HTMLSelectElement>('select'));
    // The controls stay live during a download; only the choice still shown
    // may reach the design (audit 2026-10-11, S3a-1).
    const superseded = () => ctrl.signal.aborted || loadChoice.current.picked !== picked
      || loadChoice.current.delay !== delay || loadChoice.current.customDelay !== customDelay
      || !!dialogRef.current?.querySelector('[aria-invalid="true"]');
    try {
      // Auto starts at the default and resolves its final setting on Launch.
      const chosen = delay === 'auto' ? defaultDelay(picked) ?? 0
        : delay === 'custom' ? customDelay
        : delay;
      const curve = loadMotorForMount(picked, chosen, {
        units: prefs.units, signal: ctrl.signal, autoDelay: delay === 'auto', exDefinition,
      });
      const loaded = await (mayLand.ended ? Promise.race([curve, mayLand.ended]) : curve);
      if (loaded === 'timeout' || loaded === 'cancelled') {
        if (loaded === 'timeout' && !superseded()) setError(MOTOR_PICK_TIMEOUT);
        ctrl.abort();
        return;
      }
      // Closed while the download was in flight: the abort above fires, but a
      // cached spec can also resolve without ever touching the network, so the
      // check is on the signal rather than on the throw.
      if (superseded() || !mayLand()) return;
      onSelect(loaded.label, loaded.spec, loaded.meta);
      close();
    } catch (e) {
      // A cancelled load is not a failure to report — the user asked for it,
      // and the dialog it would report into is already going away.
      if (superseded() || !mayLand()) return;
      setError(String(e instanceof Error ? e.message : e));
    } finally {
      mayLand.settled?.();
      if (loadAbort.current === ctrl) setBusy(false);
    }
  };

  const dimUi = (mm: number) => siToUi('motorDimensions', motorSym, mm / 1000);

  /**
   * Roving tabindex over the table rows (audit 2026-09-22) — the pattern
   * ComponentTree uses. clickable() made EVERY row a tab stop, and the rows sit
   * before the Delay select and the Load button in the DOM, so choosing a motor
   * by keyboard cost a Tab per row: 232 on a 29 mm mount, the full 400 on 38 mm
   * and up. Now ONE row is tabbable — the one last focused, else the picked one,
   * else the first — the arrows (and Home/End) move focus between rows, and
   * Enter/Space picks, as before. From there one Tab reaches Delay, another
   * Load. The arrows move focus without picking: a pick resets the Delay, and
   * passing over a row should not. Shared with PresetPicker since the
   * 2026-09-30 audit found the same 300-stop table there (useRovingRows).
   */
  const matchCount = rows.length;
  const matchMessage = matchCount === 0 ? 'No motors match these filters.'
    : `${matchCount} ${matchCount === 1 ? 'motor matches' : 'motors match'}.`;
  const announcedMatches = useSettledStatus(matchMessage, text);
  const pickedName = picked && `${displayMotorManufacturer(picked)} ${displayDesignation(picked.designation, picked.manufacturerAbbrev)}`;
  const shownRows = rows.filter((motor, index) => index < ROW_CAP || fileMotorIds?.includes(motor.motorId));
  const { bodyRef: tbodyRef, rove } = useRovingRows(shownRows.map((m) => m.motorId), picked?.motorId);

  const dialogRef = useDialog(close);
  // Closes only on a press and a release on the backdrop itself, so text
  // selected in the search box or the table and dragged past the card's edge
  // keeps it open (audit 2026-09-22).
  const backdrop = useBackdropClose(close);
  const namedChoices = picked ? namedDelayChoices(picked) : [];
  const pickedPolicy = picked ? delayPolicy(picked) : undefined;
  const onlyPlugged = pickedPolicy && fixedPluggedOnly(pickedPolicy);
  const constraint = picked ? delayConstraint(picked) : undefined;
  const customDelayLimit = constraint?.kind === 'adjustable' ? Math.min(60, constraint.shippedDelay) : 60;
  const adjustableRange = adjustableDelayRange(constraint);
  const revisedDefault = picked ? revisedFixedDefault(picked) : undefined;

  return (
    <div className="prefs-overlay" role="presentation" {...backdrop}>
      <div
        className="prefs-dialog panel motor-browser"
        role="dialog"
        aria-modal="true"
        aria-label="Motor database"
        ref={dialogRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
          <h2 style={{ flex: 1 }}>
            Motor database
            <span className="motor-db-meta">
              {' '}thrustcurve.org · Motor data last changed {formatDate(dataDate)}
              {checkedDate ? `; checked ${formatDate(checkedDate)}` : ''}
              {/* The age is always shown: the catalogue sat 63 days unrefreshed
                  once and nobody could see it. */}
              {catalogueAgeDays > 0 ? ` (${catalogueAgeDays} day${catalogueAgeDays === 1 ? '' : 's'} old)` : ''}
              {overlay && (overlay.added.length || changedCount || overlay.removed.length)
                ? ` · +${overlay.added.length} new, ${changedCount} changed since the app's built-in data of ${formatDate(MOTOR_DB_DATE)}`
                : ''}
              {overlay ? ` · this browser last looked ${formatDate(overlay.fetchedAt)}` : ''}
              {' '}· mount ⌀ {dimUi(mountDiameterMm).toFixed(1)} {motorSym}
              {boreAssumed && ' (estimated bore, diameter filter off)'}
            </span>
          </h2>
          <button ref={startCheckButton} className="file-btn" disabled={checking || offline}
            title={offline ? undefined : 'Check the curated motor catalogue for updates. The app also checks on load. It waits six hours after a successful check or 15 minutes after a failed automatic check. This button checks right away. Catalogue updates stay in this browser.'}
            aria-label="Check the motor catalogue for newer motors"
            onClick={event => {
              focusCheckStop.current = document.activeElement === event.currentTarget;
              void runCheck();
            }}>
            {checking ? '↻ checking…' : '↻ Check for newer motors'}
          </button>
          {checking && (
            <button ref={stopCheckButton} className="file-btn" onClick={() => checkAbort.current?.abort()} aria-label="Stop the catalogue check">Stop</button>
          )}
          <button ref={closeBrowserButton} className="file-btn" onClick={close} aria-label="Close motor browser">✕ Close</button>
        </div>
        <div className="motor-check-alert" role="alert">
          {checkError && <p className="print-note print-note-warn">{checkError}</p>}
        </div>
        {/* ALWAYS MOUNTED, the result rendered into it (audit 2026-09-30): it
            was a role="status" box inserted with its text already in place,
            which is announced unreliably (the live regions at the foot of this
            dialog say why), so pressing Check could answer a screen-reader
            user with silence. */}
        <div className="motor-check-status" role="status">
          {catalogueIsTabOnly(overlay) && <p className="motor-db-meta">{catalogueTabOnly}</p>}
          {restoredConflicts && <Note as="p" tier="information">{restoredConflicts}</Note>}
          {offline && <p className="motor-db-meta">{catalogue === MOTOR_DB
            ? 'Offline. Showing the built-in catalogue.'
            : 'Offline. Showing catalogue updates from the last check.'}</p>}
          {/* Progress and the cancel action must be spoken too (audit 2026-10-11, S3a-5). */}
          {checking && <p>Checking the motor catalogue… Use Stop to cancel.</p>}
          {checkNote && (
            <div className="file-note" style={{ marginTop: 6 }}>
              {checkNote.map((l, i) => <p key={i} style={{ margin: '0 0 2px' }}>{l}</p>)}
              {overlay && (
                <p style={{ margin: '4px 0 0' }}>
                  <button className="file-btn" onClick={event => {
                    const start = startCheckButton.current;
                    handoffFocus(event.currentTarget, start && !start.disabled ? start : closeBrowserButton.current);
                    discardCatalogueOverlay();
                    setCheckNote(null);
                  }}
                    title="Forget the fetched changes and go back to the catalogue this app shipped with">
                    Discard fetched changes
                  </button>
                </p>
              )}
            </div>
          )}
        </div>

        <div className="motor-filter-block">
          <div className="motor-chip-row" role="group" aria-label="Manufacturers">
            <span className="motor-chip-caption">Makers</span>
            {manufacturers.map(({ abbrev, count }) => (
              <FilterChip key={abbrev} on={filters.manufacturers.includes(abbrev)}
                onToggle={() => setFilters({ ...filters, manufacturers: toggle(filters.manufacturers, abbrev) })}>
                {abbrev} <span className="motor-chip-count">{count}</span>
              </FilterChip>
            ))}
            {shown.manufacturers.length > 0 && (
              <button className="file-btn" onClick={event => clearChips(event, 'manufacturers')}>all</button>
            )}
          </div>

          {shown.manufacturers.includes('EX') && (
            <div className="motor-chip-row" role="group" aria-label="Imported file types">
              <span className="motor-chip-caption">File type</span>
              {exSources.map(({ source, label, count, title }) => (
                <FilterChip key={source} title={title} on={shown.exSources.includes(source)}
                  onToggle={() => setFilters({ ...filters, exSources: toggle(filters.exSources, source) })}>
                  {label} <span className="motor-chip-count">{count}</span>
                </FilterChip>
              ))}
              {shown.exSources.length > 0 && (
                <button className="file-btn" onClick={event => clearChips(event, 'exSources')}>all</button>
              )}
            </div>
          )}

          <div className="motor-chip-row" role="group" aria-label="Diameter classes">
            <span className="motor-chip-caption">Diameter</span>
            {fittingClasses.map((c) => (
              <FilterChip key={c} on={filters.classes.includes(c)}
                onToggle={() => setFilters({ ...filters, classes: toggle(filters.classes, c) })}>
                {classLabel(c)} mm
              </FilterChip>
            ))}
            {shown.classes.length > 0 && (
              <button className="file-btn" onClick={event => clearChips(event, 'classes')}>all</button>
            )}
          </div>

          {/* Impulse class — "just show me the H motors" (owner, 2026-08-30). */}
          <div className="motor-chip-row" role="group" aria-label="Impulse classes">
            <span className="motor-chip-caption">Class</span>
            {impulseClasses.map(({ letter, count }) => (
              <FilterChip key={letter} on={filters.impulse.includes(letter)}
                onToggle={() => setFilters({ ...filters, impulse: toggle(filters.impulse, letter) })}>
                <ImpulseBadge letter={letter} /> <span className="motor-chip-count">{count}</span>
              </FilterChip>
            ))}
            {shown.impulse.length > 0 && (
              <button className="file-btn" onClick={event => clearChips(event, 'impulse')}>all</button>
            )}
          </div>

          <div className="motor-filter-row">
            <input
              ref={searchInput}
              type="search"
              aria-label="Search motor designation"
              placeholder="Search designation…"
              value={text}
              onChange={(e) => setText(e.target.value)}
              style={{ flex: 1 }}
            />
            <label className="motor-inline-label"
              title={maxMotorLengthM !== null
                ? `Hide motors longer than ${noticeQuantity('motorDimensions', maxMotorLengthM, prefs.units)} — the limit for this mount. When off, longer motors stay flagged and selectable.`
                // The card's line is read-only since CFG-3 (A4): the limit is set
                // on the physical mount, on Design (CFG-3 review, finding 3).
                : 'This mount has no maximum motor length set. Set one on the mount in Design (the motor card’s “set on Design ▸” link takes you there).'}>
              <input
                type="checkbox"
                checked={filters.fitsOnly && maxMotorLengthM !== null}
                disabled={maxMotorLengthM === null}
                onChange={(e) => setFilters({ ...filters, fitsOnly: e.target.checked })}
                style={{ width: 'auto' }}
              />
              only motors that fit
              {maxMotorLengthM !== null
                ? <span className="motor-db-meta"> ≤ {siToUi('motorDimensions', motorSym, maxMotorLengthM).toFixed(motorSym === 'mm' ? 0 : 2)} {motorSym}</span>
                : <span className="motor-db-meta"> — no max length set</span>}
            </label>
            <button ref={allFiltersButton} className="file-btn" aria-expanded={filters.showAll}
              title={filters.showAll ? 'Hide the extra filters' : 'Propellant, out-of-production'}
              onClick={() => setFilters({ ...filters, showAll: !filters.showAll })}>
              {filters.showAll ? '▾' : '▸'} All filters
              {/* Folded is not off (audit 2026-09-22): a propellant chip or a
                  burn/impulse window chosen last session keeps filtering with
                  the row closed, and nothing on screen said so. */}
              {hiddenCount > 0 && ` · ${hiddenCount} hidden`}
            </button>
            {hiddenCount > 0 && (
              <button className="file-btn"
                aria-label={`Clear the ${hiddenCount} hidden filter${hiddenCount === 1 ? '' : 's'}`}
                onClick={event => {
                  if (document.activeElement === event.currentTarget) allFiltersButton.current?.focus();
                  setFilters({ ...filters, ...FOLDED_CLEAR });
                }}>
                clear
              </button>
            )}
            {/* Visually hidden, NOT display:none (audit 2026-09-22) — the App
                header's Open… rule (styles.css .file-btn-input): display:none
                takes the input out of the Tab order, and importing a file is the
                ONLY way to fly an EX motor, so keyboard and switch users could
                not reach it. The label paints the focus ring via :focus-within. */}
            <label className="file-btn" title="Import experimental/EX motors from RASP (.eng), RockSim (.rse) or .txt motor files — they appear under manufacturer EX and persist across sessions">
              ⬆ Import .eng/.rse/.txt
              <input type="file" accept=".eng,.rse,.txt" multiple className="file-btn-input"
                aria-label="Import EX motor files (.eng, .rse or .txt)"
                onChange={(e) => {
                  const fs = Array.from(e.target.files ?? []);
                  if (fs.length) void importMotorFiles(fs);
                  e.target.value = '';
                }} />
            </label>
            <label className="file-btn" title="Pick your EX motor folder: imports up to 1,000 .eng, .rse or .txt files in path order, within file and total size limits; reports any skipped files">
              📁 Import EX folder
              <input type="file" className="file-btn-input"
                aria-label="Import every EX motor file in a folder"
                {...({ webkitdirectory: '' } as Record<string, string>)}
                onChange={(e) => {
                  const fs = Array.from(e.target.files ?? []);
                  if (fs.length) void importMotorFiles(fs);
                  e.target.value = '';
                }} />
            </label>
          </div>

          {/* Everything else, folded away by default: three chip rows and a
              search line is already the most a dialog should ask for at a
              glance (owner, 2026-08-30: "the dialogue box would get
              cluttered"). */}
          {filters.showAll && (
            <>
              <div className="motor-chip-row" role="group" aria-label="Propellants">
                <span className="motor-chip-caption">Propellant</span>
                {propellants.map(({ name, count }) => (
                  <FilterChip key={name} on={filters.propellants.includes(name)}
                    onToggle={() => setFilters({ ...filters, propellants: toggle(filters.propellants, name) })}>
                    {name} <span className="motor-chip-count">{count}</span>
                  </FilterChip>
                ))}
                {shown.propellants.length > 0 && (
                  <button className="file-btn" onClick={event => clearChips(event, 'propellants')}>all</button>
                )}
              </div>
              {/* NumField accepts decimal commas, leaves invalid drafts uncommitted,
                  and clears a bound only when the user clears its field. */}
              {/* Windows, not sliders: a two-ended slider on a range this
                  skewed (a few Ns to tens of thousands) is unusable, and a
                  typed bound is what "0.0 to 2.4 seconds" actually means. */}
              <div ref={rangeRow} className="motor-filter-row">
                <div className="motor-filter-range">
                  <span className="motor-chip-caption">Burn (s)</span>
                  <span className="inline-numfield" style={{ width: 74 }}>
                    <NumField nullable min={0} step={0.1}
                      ariaLabel="Shortest burn time, seconds"
                      placeholder={ranges ? ranges.burnS[0].toFixed(2) : 'min'}
                      value={filters.burnMin ?? undefined}
                      onCommit={(v) => setFilters({ ...filters, burnMin: v })} />
                  </span>
                  <span className="motor-db-meta">to</span>
                  <span className="inline-numfield" style={{ width: 74 }}>
                    <NumField nullable min={0} step={0.1}
                      ariaLabel="Longest burn time, seconds"
                      placeholder={ranges ? ranges.burnS[1].toFixed(2) : 'max'}
                      value={filters.burnMax ?? undefined}
                      onCommit={(v) => setFilters({ ...filters, burnMax: v })} />
                  </span>
                </div>

                <div className="motor-filter-range">
                  <span className="motor-chip-caption">Impulse (Ns)</span>
                  <span className="inline-numfield" style={{ width: 74 }}>
                    <NumField nullable min={0} step={10}
                      ariaLabel="Smallest total impulse, newton-seconds"
                      placeholder={ranges ? String(Math.round(ranges.impulseNs[0])) : 'min'}
                      value={filters.impulseMin ?? undefined}
                      onCommit={(v) => setFilters({ ...filters, impulseMin: v })} />
                  </span>
                  <span className="motor-db-meta">to</span>
                  <span className="inline-numfield" style={{ width: 74 }}>
                    <NumField nullable min={0} step={10}
                      ariaLabel="Largest total impulse, newton-seconds"
                      placeholder={ranges ? String(Math.round(ranges.impulseNs[1])) : 'max'}
                      value={filters.impulseMax ?? undefined}
                      onCommit={(v) => setFilters({ ...filters, impulseMax: v })} />
                  </span>
                </div>

                {hasRangeFilters && (
                  <button className="file-btn"
                    onClick={event => {
                      focusClearedRange.current = document.activeElement === event.currentTarget;
                      setFilters({ ...filters, burnMin: null, burnMax: null, impulseMin: null, impulseMax: null });
                    }}>
                    clear
                  </button>
                )}
              </div>
              <div className="motor-filter-row">
                <label className="motor-inline-label">
                  <input
                    type="checkbox"
                    checked={filters.includeOOP}
                    onChange={(e) => setFilters({ ...filters, includeOOP: e.target.checked })}
                    style={{ width: 'auto' }}
                  />
                  include out-of-production
                </label>
              </div>
            </>
          )}
        </div>

        <div className="motor-table-wrap">
          <table className="motor-table">
            <thead>
              <tr>
                {SORTABLE.map(({ key, label }) => (
                  // NO role="button" here. `aria-sort` is defined only on a
                  // columnheader, so overriding the <th>'s implicit role made
                  // the aria-sort on this very element inert — the reader said
                  // "Impulse (Ns), button" and never "sorted descending" — and
                  // it cost the 400 data rows below their column headers, so a
                  // cell no longer announced which column it was in. tabIndex
                  // plus onKeyDown give the tab stop and Enter/Space activation
                  // WITHOUT touching the role, which is the same rule
                  // clickable() follows for this file's data rows.
                  <th key={key} scope="col" onClick={() => onHeader(key)} tabIndex={0}
                    onKeyDown={(e) => {
                      // The nested unit picker owns its keys (audit 2026-10-11, S3a-2).
                      if (e.target !== e.currentTarget) return;
                      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onHeader(key); }
                    }}
                    aria-sort={filters.sortKey === key ? (filters.sortDir === 1 ? 'ascending' : 'descending') : undefined}>
                    {key === 'diameter' || key === 'length'
                      ? <>{label} (<UnitChip quantity="motorDimensions" />)</>
                      : label}
                    {filters.sortKey === key && (filters.sortDir === 1 ? ' ▲' : ' ▼')}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody ref={tbodyRef}>
              {shownRows.map((m, i) => {
                const flagged = tooLong(m);
                // thrustcurve.org has no usable catalogue weights for ~13% of the
                // catalog; the ones whose data file has none either cannot be
                // simulated at all, so they stay listed (they are real motors)
                // but are not pickable. Unknown bundle evidence permits Load.
                const noMass = !hasMassData(m) && !massLoadable.has(m.motorId);
                return (
                  <tr
                    key={m.motorId}
                    className={`motor-row ${picked?.motorId === m.motorId ? 'motor-row-picked' : ''} ${flagged ? 'motor-row-long' : ''} ${noMass ? 'motor-row-nomass' : ''}`}
                    aria-current={picked?.motorId === m.motorId ? 'true' : undefined}
                    aria-disabled={noMass || undefined}
                    {...rove(i, () => { if (!noMass) setPicked(m); })}
                    title={noMass
                      ? 'thrustcurve.org publishes no usable weight for this motor, so it cannot be simulated. Import its motor file to fly it.'
                      : flagged
                        ? `Longer than your max motor length — may hit internal components. Still selectable.`
                        : undefined}
                  >
                    <td>{flagged && '⚠ '}{displayDesignation(m.designation, m.manufacturerAbbrev)}{noMass && <span className="motor-mass-note"> — no usable weight; import a motor file to simulate</span>}{!isAvailable(m) && <span className="motor-oop">OOP</span>}
                      {fileMotorIds?.includes(m.motorId) && <span className="motor-db-meta"> · file motor</span>}
                    </td>
                      <td>{displayMotorManufacturer(m)}</td>
                    <td>{dimUi(m.diameter).toFixed(motorSym === 'mm' ? 0 : 2)}</td>
                    <td>{dimUi(m.length).toFixed(motorSym === 'mm' ? 0 : 2)}</td>
                    <td>{m.burnTimeS.toFixed(1)}</td>
                    <td>{Math.round(m.totImpulseNs)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {rows.length === 0 && (
            <p className="placeholder" style={{ padding: 16 }}>{matchMessage}</p>
          )}
          {rows.length > ROW_CAP && (
            <p className="motor-db-meta" style={{ padding: '6px 8px' }}>
              Showing {shownRows.length} of {rows.length} — narrow the filters or sort to bring what you want to the top.
            </p>
          )}
        </div>

        <div className="motor-load-row">
          {picked ? (
            <>
              <span style={{ flex: 1 }}>
              <strong>{pickedName}</strong>
                {picked.motorId.startsWith('ex:') && (
                  <>
                    {' '}
                    <span className="motor-db-meta">
                      ({[noteText(picked.realManufacturer?.trim() ?? ''),
                        EX_SOURCES.find(type => type.source === (picked.exSource ?? 'snapshot'))!.detail]
                        .filter(Boolean).join(', ')})
                    </span>
                    {' '}
                    <button className="fin-row-del" title="Remove this imported motor"
                      aria-label="Remove this imported motor"
                      onClick={e => {
                        const write = deleteExMotor(picked.motorId);
                        if (document.activeElement === e.currentTarget) searchInput.current?.focus();
                        setExMotors(write.motors);
                        if (write.backedUp) {
                          setNotice(previous => [previous, exLibraryBackupNote(write)].filter(Boolean).join(' '));
                          setNoticeTier('caution');
                          setImportTier('caution');
                        }
                        if (!write.stored) {
                          setError(write.unreadable
                            ? 'The motor library could not be read or copied aside. Browser storage was left unchanged.'
                            : 'This deletion was not saved in browser storage and will be lost after a reload.');
                          setImportTier('caution');
                        }
                        setPicked(null);
                      }}>🗑</button>
                  </>
                )}
                {tooLong(picked) && <span className="stability-bad"> ⚠ exceeds max motor length</span>}
                {pickedTooWide && <span className="stability-bad"> {picked.motorId.startsWith('ex:') ? 'This imported motor' : 'This motor'} is too wide for this mount.</span>}
              </span>
              <label className="motor-inline-label">
                Delay
                <select
                  value={delay}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === 'custom') setCustomDelay(current => Math.min(current, customDelayLimit));
                    setDelay(v === 'auto' || v === 'custom' ? v : Number(v));
                  }}
                >
                  {!onlyPlugged && <option value="auto">Auto (optimal)</option>}
                  {/* Plugged is ALWAYS offered — flyers using electronic deploy
                      remove the ejection charge from any motor, not just ones
                      sold with a factory "P" option. */}
                  {(() => {
                    const opts = policyDelayOptions(picked);
                    return (opts.includes(Infinity) ? opts : [...opts, Infinity]).map(d => (
                      <option key={d} value={d}>
                        {namedChoices.find(choice => choice.delay === d)?.label
                          ?? (Number.isFinite(d) ? `${d}s` : pickedPolicy?.kind === 'fixed' ? 'Custom (plugged)' : 'Plugged — no ejection charge')}
                      </option>
                    ));
                  })()}
                  {!onlyPlugged && <option value="custom">Custom (simulation)…</option>}
                </select>
              </label>
              {adjustableRange && <span className="motor-db-meta">{adjustableRange}</span>}
              {revisedDefault && delay === revisedDefault.delay && <span className="motor-db-meta">{revisedDefault.note}</span>}
              {!onlyPlugged && delay === 'custom' && (
                <>
                  <span className="inline-numfield" style={{ width: 70 }}>
                    <NumField key={`${picked.motorId}|${customDelayLimit}`} value={customDelay} step={1} max={customDelayLimit} keepInvalidDraft ariaLabel="Custom delay (s)"
                      invalid={customDelay > customDelayLimit} describedBy={customDelayHintId} onCommit={(v) => { if (v !== null) setCustomDelay(v); }} />
                  </span>
                  <small id={customDelayHintId}>Enter a delay of {customDelayLimit} s or less.</small>
                </>
              )}
              <button className="launch-btn" style={{ width: 'auto', marginTop: 0, padding: '6px 16px' }}
                onMouseDown={e => {
                  // Keep NumField's invalid draft until load() can refuse it;
                  // the browser otherwise blurs it before dispatching click.
                  if (dialogRef.current?.querySelector('[aria-invalid="true"]')) e.preventDefault();
                }}
                onClick={event => { void load(event.currentTarget); }} disabled={busy || pickedTooWide}>
                {busy ? 'Loading…' : 'Load motor'}
              </button>
            </>
          ) : (
            <span className="motor-db-meta" style={{ flex: 1 }}>
              {matchCount > 0 ? `${matchMessage} Choose a row, then load it.` : null}
            </span>
          )}
        </div>
        <div className="sr-only" role="status" aria-atomic="false">
          <span ref={announcedMatches} />
          <span>{pickedName ? ` Selected motor: ${noteText(pickedName)}.` : ''}</span>
        </div>
        {/* Live regions, ALWAYS mounted (audit 2026-09-22). These were plain
            <p>s, so a Load that failed offline and an import's result or its
            "NOT saved" warning reached nobody who could not see them; and a
            region inserted with its text already in place is announced
            unreliably, so the containers exist before their first message.
            The import result and its notes are polite; a failure is an alert. */}
        <div className="zero-delay-recovery" role="status">
          {recoveryAdvice && (
            <Note tier="caution" as="p" className="motor-db-meta">
              {recoveryAdvice}
            </Note>
          )}
        </div>
        <Note tier={notice || error ? importTier : 'information'} className="motor-import-notes">
        <div role="status">
          {notice && <p className="motor-db-meta" style={{ marginBottom: 0 }}>{notice}</p>}
        </div>
        <div role="alert">
          {error && <p className="file-note" style={{ marginBottom: 0 }}>{error}</p>}
        </div>
        </Note>
      </div>
    </div>
  );
}
