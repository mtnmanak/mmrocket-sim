import { Note, type NoteTier } from './Note.js';
import { CSV_APOSTROPHE_HELP, CSV_DECIMAL_HELP } from '../services/csvUtil.js';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useBackdropClose, useDialog } from './useDialog.js';
import { useRovingRows } from './useRovingRows.js';
import { useSettledStatus } from './useSettledStatus.js';
import type { ComponentNode, ComponentType } from '@online-openrocket/engine';
import {
  KIND_FOR_TYPE, MAX_PRESET_CSV_BYTES, PRESET_CSV_SIZE_CAUTION, csvToPresets, loadBundledPresets, loadCustomPresets, loadPresets, materialTypeFor, presetPatch,
  presetsToCsv, mergeCustomPresetImport, saveCustomPresets, bundledPresetLinkCheck, customManufacturerKey,
  editCustomPresets, CUSTOM_PRESETS_BACKED_UP, CUSTOM_PRESETS_BACKUP_FAILED, CUSTOM_PRESETS_UNREADABLE, type Preset,
} from '../services/presets.js';
import { usePrefs } from '../prefs/PrefsContext.js';
import { fmtSig, siToUi, uiToSi } from '../prefs/units.js';
import { captureExportDownloadFallback, downloadBlob } from '../services/saveFile.js';
import { sessionDebugLog } from '../services/sessionDebugLog.js';
import { numOpt } from '../tree/nodeNum.js';
import { canopyCdA } from '../services/recoverySizing.js';
import { Modal } from './Modal.js';
import { CHUNK_LOAD_GUIDANCE, isChunkLoadError } from '../services/lazyLoadFailure.js';
import { noteField, noteText } from '../services/noteField.js';

const ROW_CAP = 300;
const MY_PARTS_FILTER_KEY = 'online-openrocket.preset-my-parts-only.v1';
function loadMyPartsOnly(): boolean {
  try { return localStorage.getItem(MY_PARTS_FILTER_KEY) === 'true'; } catch { return false; }
}

function matchingRows(ofKind: readonly Preset[], mfr: string, text: string, sort: { key: SortKey; dir: 1 | -1 } | null): Preset[] {
  const q = text.trim().toLowerCase();
  const filtered = ofKind.filter((p) =>
    (!mfr || p.manufacturer === mfr)
    && (!q || p.partNo.toLowerCase().includes(q)
      || p.description.toLowerCase().includes(q)
      // Manufacturer too. Without it, typing the most obvious thing — the
      // company's name — matched nothing at all, while the dropdown beside
      // the box filtered on exactly that field. Added alongside the
      // 2026-09-01a manufacturer consolidation, because one canonical
      // spelling is only useful if you can search for it.
      || p.manufacturer.toLowerCase().includes(q)));
  if (sort) filtered.sort((a, b) => {
    const av = sortValue(a, sort.key);
    const bv = sortValue(b, sort.key);
    // N026: unpublished measurements stay blank and sort after known ones in either direction.
    if (av == null || av === '') return bv == null || bv === '' ? 0 : 1;
    if (bv == null || bv === '') return -1;
    return sort.dir * (typeof av === 'number' && typeof bv === 'number'
      ? av - bv : String(av).localeCompare(String(bv), undefined, { numeric: true }));
  });
  return filtered;
}

function survivingManufacturer(selected: string, manufacturers: readonly string[]): string {
  if (!selected || manufacturers.includes(selected)) return selected;
  const key = customManufacturerKey(selected);
  return key ? manufacturers.find(m => customManufacturerKey(m) === key) ?? '' : '';
}
type SortKey = 'manufacturer' | 'partNo' | 'description' | 'dimensions' | 'material'
  | 'mass' | 'packedDiameter' | 'packedLength' | 'cdA';

const positive = (p: Preset, key: string): number | undefined => {
  const v = numOpt(p, key);
  return v !== undefined && v > 0 ? v : undefined;
};

/** Some bundled rings state OD × bore × thickness in inches in their description. */
export function ringDiameterWarning(p: Preset, unit: string): string | undefined {
  if (p.kind !== 'CenteringRing') return undefined;
  const sizes = /^(\d*\.\d+)\s*[x×]\s*(\d*\.\d+)\s*[x×]\s*(\d*\.\d+)\s*thk\b/i.exec(p.description ?? '');
  const od = positive(p, 'outsideDiameter');
  if (!sizes || od === undefined) return undefined;
  const describedOd = sizes[1]!, bore = sizes[2]!, thickness = sizes[3]!;
  const matches = (value: number | undefined, inches: string) =>
    value !== undefined && Math.abs(siToUi('length', 'in', value) - Number(inches))
      <= 0.5 * 10 ** -(inches.length - inches.indexOf('.') - 1) + 1e-9;
  // Check the bore and thickness to establish the ordering and units.
  if (!matches(positive(p, 'insideDiameter'), bore) || !matches(positive(p, 'length'), thickness)
    || matches(od, describedOd)) return undefined;
  const len = (value: number) => `${fmtSig(siToUi('length', unit, value), 4, 2)} ${unit}`;
  return `Outside diameter conflict. The description says ${len(uiToSi('length', 'in', Number(describedOd)))}, `
    + `and the catalogue lists ${len(od)}. Measure the actual ring before cutting or printing.`;
}

function sortValue(p: Preset, key: SortKey): string | number | null | undefined {
  switch (key) {
    case 'manufacturer': case 'partNo': case 'description': return p[key];
    case 'material': return p.material?.name;
    case 'dimensions': return numOpt(p, 'outsideDiameter') ?? numOpt(p, 'aftOutsideDiameter') ?? numOpt(p, 'diameter');
    case 'cdA': return canopyCdA(p);
    default: return positive(p, key);
  }
}

/**
 * Component preset chooser over the bundled openrocket-database catalog
 * (plus user CSV imports). Applying a preset patches the node's dimensions,
 * material, and — when the catalog lists a real-world mass — a mass override.
 */
export function PresetPicker({ type, node, parentRadius, onApply, onClose: notifyClose }: {
  type: ComponentType;
  /**
   * The part a pick replaces. presetPatch needs it to tell the previous part's
   * catalogue mass (cleared) from a weight the user typed (kept) — see there.
   */
  node?: ComponentNode;
  /**
   * The radius the part's parent gives an automatic packed radius
   * (solidContext.massObjectParentRadius): a canopy picked with a packed size
   * is sized to it, as desktop's Parachute.loadFromPreset does. Without it a
   * pick leaves the packed size alone.
   */
  parentRadius?: number;
  onApply: (patch: Partial<ComponentNode>, notes?: string[]) => void;
  onClose: () => void;
}) {
  const { prefs } = usePrefs();
  const lenSym = prefs.units.length;
  const massSym = prefs.units.mass;
  const kind = KIND_FOR_TYPE[type]!;
  const isChute = type === 'parachute';
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 } | null>(null);

  const [all, setAll] = useState<Preset[] | null>(null);
  const [bundledRows, setBundledRows] = useState<ReadonlySet<Preset>>(new Set());
  const [{ myPartsOnly, mfr }, setView] = useState(() => ({ myPartsOnly: loadMyPartsOnly(), mfr: '' }));
  const myPartsToggle = useRef<HTMLInputElement>(null);
  const focusAfterDelete = useRef(false);
  const [deleting, setDeleting] = useState<Preset | null>(null);
  useEffect(() => {
    if (!deleting && focusAfterDelete.current) {
      focusAfterDelete.current = false;
      myPartsToggle.current?.focus();
    }
  }, [deleting]);
  const [text, setText] = useState('');
  const [noteTier, setNoteTier] = useState<NoteTier>('information');
  const [note, setNote] = useState<string | null>(null);
  const [catalogueFailure, setCatalogueFailure] = useState<string | null>(null);
  const [storageNotes, setStorageNotes] = useState<string[]>([]);

  useEffect(() => {
    // Same `live` flag as RecoverySizingPanel and ScaleDialog: a ~1.3 MB load
    // behind a dialog the user can close (2026-09-08 audit).
    let live = true;
    const restoreNotes: string[] = [];
    Promise.all([loadPresets(restoreNotes), loadBundledPresets()])
      .then(([p, bundled]) => {
        if (!live) return;
        setAll(p);
        setBundledRows(new Set(bundled));
        setStorageNotes(restoreNotes);
      })
      .catch((e: unknown) => {
        if (!live) return;
        const custom = loadCustomPresets(restoreNotes);
        setAll(custom);
        const failure = isChunkLoadError(e)
          ? `The parts catalogue could not be downloaded. ${CHUNK_LOAD_GUIDANCE}`
          : `Could not load presets: ${noteText(e instanceof Error ? e.message : String(e))}`;
        setCatalogueFailure(failure);
        setStorageNotes(restoreNotes);
      });
    return () => { live = false; };
  }, []);

  const checkBundledPick = useMemo(() => bundledPresetLinkCheck([...bundledRows]), [bundledRows]);
  const ofKind = useMemo(
    () => (all ?? []).filter((p) => p.kind === kind && (!myPartsOnly || !bundledRows.has(p))),
    [all, kind, myPartsOnly, bundledRows],
  );
  const manufacturers = useMemo(
    () => [...new Set(ofKind.map((p) => p.manufacturer))].sort(),
    [ofKind],
  );
  const replaceRows = (next: Preset[], bundled: ReadonlySet<Preset>, restoreNotes: string[]) => {
    setAll(next);
    setStorageNotes(restoreNotes);
    setView(view => !view.mfr ? view : { ...view, mfr: survivingManufacturer(view.mfr, next
      .filter(p => p.kind === kind && (!view.myPartsOnly || !bundled.has(p)))
      .map(p => p.manufacturer)) });
  };
  const customReadable = !storageNotes.includes(CUSTOM_PRESETS_UNREADABLE);
  const canExport = all !== null && customReadable && (myPartsOnly || !catalogueFailure);
  const catalogueNote = [catalogueFailure, ...storageNotes,
    catalogueFailure && !myPartsOnly && ofKind.length > 0 && customReadable
      ? 'Turn on My parts only to export your stored parts.' : null].filter(Boolean).join(' ');
  const rows = useMemo(() => matchingRows(ofKind, mfr, text, sort), [ofKind, mfr, text, sort]);

  const columns: { key: SortKey; label: string }[] = [
    { key: 'manufacturer', label: 'Manufacturer' },
    { key: 'partNo', label: 'Part number' },
    { key: 'description', label: 'Description' },
    { key: 'dimensions', label: 'Dimensions' },
    { key: 'material', label: 'Material' },
    ...(isChute ? [
      { key: 'mass' as const, label: `Mass (${massSym})` },
      { key: 'packedDiameter' as const, label: `Packed diameter (${lenSym})` },
      { key: 'packedLength' as const, label: `Packed length (${lenSym})` },
      { key: 'cdA' as const, label: `Effective CdA (${lenSym}²)` },
    ] : []),
  ];
  const measurement = (p: Preset, key: 'mass' | 'packedDiameter' | 'packedLength'): string => {
    const v = positive(p, key);
    return v === undefined ? '' : fmtSig(siToUi(key === 'mass' ? 'mass' : 'length', key === 'mass' ? massSym : lenSym, v), 3, 1);
  };
  const dragArea = (p: Preset): string => {
    const area = canopyCdA(p);
    if (area === null) return '';
    // N026: square the length conversion; CdA remains Cd times the vent-adjusted area.
    const displayed = area * siToUi('length', lenSym, 1) ** 2;
    return Number.isFinite(displayed) ? fmtSig(displayed, 3, 1) : '';
  };

  const dim = (p: Preset): string => {
    const v = (k: string) => numOpt(p, k);
    const d = v('outsideDiameter') ?? v('aftOutsideDiameter') ?? v('diameter');
    const len = v('length');
    if (d === undefined && len === undefined) return '';
    // One decimal in mm, as before; three significant figures where one decimal
    // would flatten it — a fixed `toFixed(1)` printed a 24 mm tube as "⌀0.0 m"
    // (audit 2026-09-22).
    const f = (x: number) => fmtSig(siToUi('length', lenSym, x), 3, 1);
    return [d !== undefined ? `⌀${f(d)}` : null, len !== undefined ? `L${f(len)}` : null]
      .filter(Boolean).join(' ') + ` ${lenSym}`;
  };

  const exportCsv = async () => {
    if (!canExport) return;
    setNote(null);
    const restoreNotes: string[] = [];
    const custom = loadCustomPresets(restoreNotes);
    if (restoreNotes.includes(CUSTOM_PRESETS_UNREADABLE)) {
      setNoteTier('caution');
      setNote(CUSTOM_PRESETS_UNREADABLE);
      return;
    }
    const refreshed = JSON.stringify(custom) !== JSON.stringify(all?.filter(row => !bundledRows.has(row)));
    const next = [...bundledRows, ...custom];
    const refreshNote = refreshed ? 'My parts list was refreshed before export.' : '';
    let exportRows = rows;
    if (refreshed) {
      const refreshedKind = (myPartsOnly ? custom : next).filter(row => row.kind === kind);
      const refreshedManufacturer = survivingManufacturer(mfr, refreshedKind.map(row => row.manufacturer)) || mfr;
      exportRows = matchingRows(refreshedKind, refreshedManufacturer, text, sort);
      replaceRows(next, bundledRows, restoreNotes);
      setNoteTier('information');
      setNote(refreshNote);
    }
    const receiveOutside = captureExportDownloadFallback();
    try {
      await downloadBlob(new Blob([presetsToCsv(exportRows)], { type: 'text/csv' }),
        `presets-${kind}.csv`, 'Comma-separated values', receipt => {
          if (!dialogRef.current) {
            receiveOutside(receipt);
            return;
          }
          setNoteTier('caution');
          setNote([refreshNote, receipt].filter(Boolean).join(' '));
        });
    } catch (e) {
      setNoteTier('danger');
      setNote(`Parts export failed: ${noteText(e instanceof Error ? e.message : String(e))}`);
    }
  };

  /**
   * A material density that did not parse is worse than a missing one.
   * `csvToPresets` keeps invalid densities as NaN so this picker can refuse
   * them, and a spreadsheet round-trip readily
   * writes "1,250" (thousands separator, or a non-en locale) or "0.68 g/cm3" —
   * both `NaN`. Storing that row puts the material NAME on the component while
   * the density is silently dropped (JSON.stringify turns NaN into null and
   * presetPatch skips null), so a part relabelled fibreglass keeps on being
   * weighed as cardboard, with no error and no red field anywhere. Reject the
   * row at import instead, and name it.
   */
  const badDensity = (d: unknown, saved: boolean) => !(typeof d === 'number' && Number.isFinite(d) && (saved ? d >= 0 : d > 0));
  // A material needs BOTH halves. A name with no density used to skip the
  // material block at parse time and import as a clean success, so the part
  // kept its old weight under a new label — silent, which is the one outcome
  // this guard exists to prevent (2026-09-21).
  // And the type its part takes (review of the audit fixes, 2026-10-01): a
  // typo, LINE, or the other kind's type imported clean too, and presetPatch
  // then applied no density at all — the same old weight under a new label.
  const matBad = (m: { name: string; type: string; density: number } | undefined, type: string, saved: boolean) =>
    !!m && (badDensity(m.density, saved) || (!saved && !m.name.trim()) || m.type !== type);
  const densityAdvice = 'Use a plain positive density (zero is allowed for saved components).';

  /** Reports every failure itself (setNote), so callers fire it with `void`. */
  const importGeneration = useRef(0);
  const onClose = () => { importGeneration.current++; notifyClose(); };
  useEffect(() => () => { importGeneration.current++; }, []);
  const importCsv = async (file: File) => {
    const generation = ++importGeneration.current;
    let firstMaterialProblem: string | undefined;
    let firstLineMaterialProblem: string | undefined;
    sessionDebugLog.record('import-start');
    setNoteTier('information');
    try {
      const cautions: string[] = [];
      if (file.size > MAX_PRESET_CSV_BYTES) cautions.push(PRESET_CSV_SIZE_CAUTION);
      const parsed = cautions.length ? [] : csvToPresets(await file.text(), cautions);
      if (generation !== importGeneration.current) return;
      if (cautions.length && parsed.length === 0) {
        sessionDebugLog.record('import-failed', new Error(cautions[0]));
        setNoteTier('caution');
        setNote(cautions.join('\n'));
        return;
      }
      if (parsed.length === 0) {
        sessionDebugLog.record('import-failed', new Error('No presets found in that CSV.'));
        setNote('No presets found in that CSV.');
        return;
      }
      const valid = parsed.filter(p => {
        const saved = p['savedComponent'] === true;
        const badMaterial = matBad(p.material, materialTypeFor(p.kind), saved);
        const badLineMaterial = matBad(p.lineMaterial, 'LINE', saved);
        if (badMaterial) {
          firstMaterialProblem ??= `Check row ${noteField(p.partNo)}. Check materialName, materialDensity and materialType. Use SURFACE for a parachute canopy or streamer, and BULK for other parts. ${densityAdvice}`;
        }
        if (badLineMaterial) {
          firstLineMaterialProblem ??= `Check row ${noteField(p.partNo)}. Check lineMaterialName and lineMaterialDensity. ${densityAdvice}`;
        }
        return !badMaterial && !badLineMaterial;
      });
      let firstBundleProblem: string | undefined;
      let eligible = valid;
      if (valid.length > 0) {
        const checkBundled = bundledPresetLinkCheck(await loadBundledPresets());
        if (generation !== importGeneration.current) return;
        eligible = valid.filter(p => {
          const conflict = checkBundled(p);
          firstBundleProblem ??= conflict;
          return !conflict;
        });
      }
      const dropped = parsed.length - eligible.length;
      const { rows: good, canReplace, conflicts, importError, replacedSpellings } = mergeCustomPresetImport(loadCustomPresets(), eligible);
      if (conflicts.length) {
        const identities = conflicts.map(({ kind, manufacturer, partNo }) =>
          `${noteField(kind)}, ${noteField(manufacturer)}, ${noteField(partNo)}`);
        cautions.push(`CSV rows skipped for repeated part identities (${identities.join('; ')}). Any stored rows for these identities were kept. Give the definitions distinct part numbers and import again.`);
      }
      const droppedNote = (dropped > 0
        ? ` ${dropped} row(s) skipped. ${[firstMaterialProblem, firstLineMaterialProblem, firstBundleProblem].filter(Boolean).join(' ')}`
        : '') + (cautions.length ? ` ${cautions.join('\n')}` : '');
      if (good.length === 0) {
        sessionDebugLog.record('import-failed', new Error('No valid preset rows found.'));
        if (firstBundleProblem || cautions.length) setNoteTier('caution');
        setNote(`Nothing imported.${droppedNote}`);
        return;
      }
      if (importError) {
        sessionDebugLog.record('import-failed', new Error(importError));
        setNoteTier('caution');
        setNote(`Nothing imported. ${importError}${droppedNote}`);
        return;
      }
      // Only accepted rows can replace a stored part. Write the raw list so
      // rows the reader could not screen survive (audit S7-3).
      const next = editCustomPresets(canReplace, good);
      if (!next) {
        sessionDebugLog.record('import-failed', new Error('Preset storage could not be read.'));
        setNoteTier('caution');
        setNote(`Nothing imported. ${CUSTOM_PRESETS_UNREADABLE}${droppedNote}`);
        return;
      }
      const written = saveCustomPresets(next.list);
      // Read the store back before claiming the import worked.
      // `saveCustomPresets` reports setItem failure (honoured: a refused write
      // stored nothing, even when the store already held the same rows, audit
      // S3c-4); also verify the stored rows, since
      // localStorage is the ONLY place custom presets live — there is no
      // in-memory copy — so on a QuotaExceededError (a re-imported ~1,300-row
      // tube list, a private window, blocked site data) the table quietly
      // reloads the OLD rows while the note claims the new ones were stored.
      const stored = new Set(loadCustomPresets().map((p) => JSON.stringify(p)));
      const missing = written ? good.filter((p) => !stored.has(JSON.stringify(p))).length : good.length;
      sessionDebugLog.record(missing > 0 ? 'import-failed' : 'import-complete',
        missing > 0 ? new Error('Preset storage refused the import.') : undefined);
      setNoteTier(dropped > 0 || cautions.length > 0 || missing > 0 || next.backedUp ? 'caution' : 'information');
      const replacementNote = replacedSpellings.map(p => ` Replaced My part ${noteField(p.manufacturer)} ${noteField(p.partNo)}.`).join('');
      const imported = missing > 0
        ? `Could not store ${missing} of ${good.length} preset(s) — this browser's storage`
          + ` is full or blocked, so the new values were not saved.${droppedNote}${next.backedUp ? ` ${CUSTOM_PRESETS_BACKUP_FAILED}` : ''}`
        : `Imported ${good.length} preset(s) — stored in this browser.${replacementNote}${droppedNote}${next.backedUp ? ` ${CUSTOM_PRESETS_BACKED_UP}` : ''}`;
      // Keep the displayed list until its replacement is ready.
      const restoreNotes: string[] = [];
      Promise.all([loadPresets(restoreNotes), loadBundledPresets()]).then(([rows, bundled]) => {
        if (generation !== importGeneration.current) return;
        const bundledSet = new Set(bundled);
        replaceRows(rows, bundledSet, restoreNotes);
        setBundledRows(bundledSet);
        setCatalogueFailure(null);
      }, (err: unknown) => {
        if (generation !== importGeneration.current) return;
        setNoteTier('caution');
        setNote(`${imported} ${isChunkLoadError(err) ? CHUNK_LOAD_GUIDANCE
          : `The list could not be reloaded (${noteText(err instanceof Error ? err.message : String(err))}) — close and reopen the presets to see the new rows.`}`);
      });
      setNote(imported);
    } catch (e) {
      if (generation !== importGeneration.current) return;
      sessionDebugLog.record('import-failed', e);
      setNote([`CSV import failed: ${noteText(e instanceof Error ? e.message : String(e))}`,
        firstMaterialProblem, firstLineMaterialProblem].filter(Boolean).join(' '));
    }
  };

  /**
   * ONE tab stop for the table (audit 2026-09-30), MotorBrowser's roving
   * tabindex: every row spread clickable(), so a keyboard user walked up to
   * ROW_CAP = 300 stops to get back to Close or the CSV buttons inside the
   * focus trap. The arrows move between parts without applying one — a pick
   * closes the dialog. Keyed by the row object, so the stop follows its part
   * through a narrower search.
   */
  const shownRows = rows.slice(0, ROW_CAP);
  const empty = myPartsOnly && ofKind.length === 0
    ? (catalogueFailure ? 'No My parts of this kind.' : 'No My parts of this kind — turn off My parts only to see the catalogue.')
    : 'No presets match.';
  const resultStatus = useSettledStatus(!all ? '' : rows.length === 0 ? empty
    : `${rows.length} ${rows.length === 1 ? 'preset matches' : 'presets match'}.`, text);
  const { bodyRef, rove } = useRovingRows(shownRows);
  // Each row is described by this, not given role="button" (which would cost
  // the cells their column headers) or an "Apply …" label (which would replace
  // the part's dimensions, read on focus, with its number alone): a focusable
  // <tr> otherwise gave a screen reader no sign that Enter applies the part
  // and closes the dialog.
  const hintId = `${useId()}-apply`;
  const csvHelpId = `${useId()}-csv-decimal`;

  const dialogRef = useDialog(onClose);
  // Closes only on a press and a release on the backdrop itself, so text
  // selected in the search box or the table and dragged past the card's edge
  // keeps it open (audit 2026-09-22).
  const backdrop = useBackdropClose(onClose);

  const deletePart = () => {
    if (!deleting || bundledRows.has(deleting)) return;
    // Both rows went through the same storage reader. Match the full row so
    // another definition with the same part number survives. Identical copies
    // are interchangeable, so remove just one match.
    const selected = JSON.stringify(deleting);
    let removed = false;
    const keep = editCustomPresets((p) => {
      if (removed || JSON.stringify(p) !== selected) return false;
      removed = true;
      return true;
    });
    setNoteTier('caution');
    if (!keep) {
      setNote(`Could not delete My part. ${CUSTOM_PRESETS_UNREADABLE}`);
      setDeleting(null);
      return;
    }
    if (!removed && !keep.backedUp) {
      setNote('Could not delete My part because the stored row has changed. Close and reopen the picker to see the current list.');
      setDeleting(null);
      return;
    }
    if (!saveCustomPresets(keep.list)) {
      setNote(`${keep.backedUp ? `${CUSTOM_PRESETS_BACKUP_FAILED} ` : ''}Could not delete My part — this browser’s storage is full or blocked. Try again.`);
      setDeleting(null);
      return;
    }
    focusAfterDelete.current = true;
    const restoreNotes: string[] = [];
    replaceRows([...bundledRows, ...loadCustomPresets(restoreNotes)], bundledRows, restoreNotes);
    setNoteTier(keep.backedUp ? 'caution' : 'information');
    setNote(`Deleted ${noteField(deleting.manufacturer)} ${noteField(deleting.partNo)} from My parts. Parts already in a design keep their values.${keep.backedUp ? ` ${CUSTOM_PRESETS_BACKED_UP}` : ''}`);
    setDeleting(null);
  };

  const currentCustomPick = (displayed: Preset): Preset | undefined => {
    const restoreNotes: string[] = [];
    const custom = loadCustomPresets(restoreNotes);
    const selected = JSON.stringify(displayed);
    const current = custom.find(row => row.kind === displayed.kind && row.manufacturer === displayed.manufacturer
      && row.partNo === displayed.partNo && JSON.stringify(row) === selected);
    if (current) return current;
    replaceRows([...bundledRows, ...custom], bundledRows, restoreNotes);
    setNoteTier('caution');
    setNote('This My part has changed or is gone. If it is still listed, pick it again.');
    return undefined;
  };

  return (
    <div className="prefs-overlay" role="presentation" {...backdrop}>
      <div className="prefs-dialog panel motor-browser preset-picker" role="dialog" aria-modal="true" aria-label="Component presets"
        ref={dialogRef} tabIndex={-1}
        onClick={(e) => e.stopPropagation()}>
        <div className="preset-picker-heading">
          <h2 style={{ flex: 1 }}>
            {kind} presets
            <span className="motor-db-meta">{myPartsOnly || catalogueFailure ? 'My parts' : 'openrocket-database'}{all ? ` · ${ofKind.length} parts` : ''}</span>
          </h2>
          <button className="file-btn" disabled={!canExport} onClick={() => { void exportCsv(); }}
            title={`Export all ${rows.length} row(s) matching the search — not just the ${ROW_CAP} the table shows`}>⬇ CSV</button>
          {/* Visually hidden, NOT display:none (audit 2026-09-22): the App
              header's Open… rule (styles.css .file-btn-input) — display:none
              took the input out of the Tab order, so the keyboard could not reach it. */}
          <label className="file-btn" title="Import an edited CSV (adds/updates your own presets)">
            ⬆ CSV
            <input type="file" accept=".csv" className="file-btn-input" aria-label="Import presets from a CSV file"
              aria-describedby={csvHelpId}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void importCsv(f);
                e.target.value = '';
              }} />
          </label>
          <button className="file-btn" onClick={onClose} aria-label="Close presets">✕ Close</button>
        </div>
        <p className="comp-stats" id={csvHelpId}>{CSV_DECIMAL_HELP}</p>

        <div className="motor-filter-row" style={{ marginBottom: 8 }}>
          <label><input ref={myPartsToggle} type="checkbox" checked={myPartsOnly} onChange={(e) => {
            setView({ myPartsOnly: e.target.checked, mfr: '' });
            try { localStorage.setItem(MY_PARTS_FILTER_KEY, String(e.target.checked)); } catch { /* Optional filter preference. */ }
          }} /> My parts only</label>
          {/* A placeholder is not an accessible name — a screen reader reached
              this box as a bare "search edit". The label also has to name the
              THIRD field the filter matches: manufacturer, added with the
              2026-09-01a consolidation (see the rows filter above). */}
          <input type="search" placeholder="Search part number / description…" style={{ flex: 1 }}
            aria-label="Search part number, description or manufacturer"
            value={text} onChange={(e) => setText(e.target.value)} />
          <select aria-label="Filter by manufacturer" value={mfr}
            onChange={(e) => setView({ myPartsOnly, mfr: e.target.value })} style={{ maxWidth: 220 }}>
            <option value="">All manufacturers</option>
            {manufacturers.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </div>

        <p className="hint">Delete or Backspace on a my part row opens its delete confirmation.</p>
        {isChute && <Note as="p" tier="information" className="preset-comparison-note">
          Packed sizes are as published, before fitting to the parent tube. Effective CdA is Cd × canopy area
          with the spill hole removed, using the app's convention. Blank cells mean the source has no usable value;
          a missing Cd is not filled with the flight default.
        </Note>}
        <div className="motor-table-wrap">
          {!all && !note && !catalogueNote && <p className="placeholder">Loading preset database…</p>}
          <span id={hintId} className="sr-only">Enter applies this part and closes the presets. For a my part row, Delete or Backspace opens the delete confirmation.</span>
          <table className="motor-table">
            <thead>
              <tr>
                {columns.map(({ key, label }) => <th key={key} scope="col"
                  aria-sort={sort?.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
                  {isChute ? <button type="button" className="preset-sort" onClick={() => setSort((prev) => ({
                    key, dir: prev?.key === key && prev.dir === 1 ? -1 : 1,
                  }))}>
                    {label}{sort?.key === key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
                  </button> : label}
                </th>)}
              </tr>
            </thead>
            <tbody ref={bodyRef}>
              {shownRows.map((p, i) => {
                const diameterWarning = bundledRows.has(p) ? ringDiameterWarning(p, lenSym) : undefined;
                return <tr key={`${p.manufacturer}|${p.partNo}|${i}`} className="motor-row" aria-describedby={hintId}
                  aria-keyshortcuts={!bundledRows.has(p) ? 'Delete Backspace' : undefined}
                  onKeyDownCapture={(e) => {
                    if (e.target === e.currentTarget && (e.key === 'Delete' || e.key === 'Backspace') && !bundledRows.has(p)) {
                      e.preventDefault(); e.stopPropagation(); setDeleting(p);
                    }
                  }}
                  {...rove(i, () => {
                    const bundled = bundledRows.has(p);
                    const selected = bundled ? p : currentCustomPick(p);
                    if (!selected) return;
                    const conflict = bundled ? undefined : catalogueFailure
                      ? 'Reload the parts catalogue before applying a My part so its part number can be checked.'
                      : checkBundledPick(selected);
                    if (conflict) {
                      setNoteTier('caution');
                      setNote(conflict);
                      return;
                    }
                    const notes: string[] = [];
                    const patch = presetPatch(type, selected, node && { node, presets: all ?? [] },
                      parentRadius !== undefined ? { parentRadius } : undefined, { saved: true, notes, units: prefs.units });
                    if (diameterWarning) notes.push(diameterWarning);
                    if (notes.length) onApply(patch, notes); else onApply(patch);
                    onClose();
                  })}>
                  <td>{p.manufacturer}</td>
                  <td><strong>{p.partNo}</strong></td>
                  <td>{p.description}{!bundledRows.has(p) && <>
                    {' '}<span className="motor-db-meta">my part</span>{' '}
                    <button type="button" className="file-btn" tabIndex={-1} title="Delete My part (Delete or Backspace on the focused row)" aria-label={`Delete My part: ${p.manufacturer} ${p.partNo}`}
                      onClick={(e) => { e.stopPropagation(); setDeleting(p); }}>Delete</button>
                  </>}</td>
                  <td>{dim(p)}{diameterWarning && <Note as="p" tier="caution">{diameterWarning}</Note>}</td>
                  <td>{p.material?.name ?? ''}</td>
                  {isChute && <>
                    <td>{measurement(p, 'mass')}</td>
                    <td>{measurement(p, 'packedDiameter')}</td>
                    <td>{measurement(p, 'packedLength')}</td>
                    <td>{dragArea(p)}</td>
                  </>}
                </tr>;
              })}
            </tbody>
          </table>
          {all && rows.length === 0 && (
            <p className="placeholder" style={{ padding: 16 }}>{empty}</p>
          )}
          {rows.length > ROW_CAP && (
            <p className="motor-db-meta" style={{ padding: '6px 8px' }}>
              Showing {ROW_CAP} of {rows.length} — narrow the search.
            </p>
          )}
        </div>
        {deleting && <Modal label="Delete My part" onClose={() => setDeleting(null)}>
          <h2>Delete My part?</h2>
          <p>Delete {deleting.manufacturer} {deleting.partNo} from this browser’s My parts?
            Parts already in a design keep their values. Export CSV first if you want to keep this row.</p>
          <div className="modal-actions">
            <button className="file-btn" onClick={() => setDeleting(null)}>Cancel</button>
            <button className="file-btn modal-danger" onClick={deletePart}>Delete</button>
          </div>
        </Modal>}
        {/* role="status" (2026-09-08 audit): `note` carries the CSV-import
            outcome, including "Could not store N of M preset(s)" — the result of
            an async operation the user is waiting on, previously announced to
            nobody. MotorBrowser puts the same class of message in role="alert"
            and role="status" (since the 2026-09-22 audit; before that they were
            plain <p>s); this is the polite one, because it also carries
            ordinary success text. The region is ALWAYS mounted (2026-09-22): it
            was rendered only with its text already in it, and a live region
            inserted that way is announced unreliably. */}
        <p className="comp-stats">{CSV_APOSTROPHE_HELP}</p>
        <div role="status">
          {note && <Note as="p" tier={noteTier} className="motor-db-meta" style={{ marginBottom: 0 }}>{note}</Note>}
        </div>
        <div role="status">
          {catalogueNote && <Note as="p" tier={catalogueFailure ? 'danger' : 'caution'} className="motor-db-meta" style={{ marginBottom: 0 }}>{catalogueNote}</Note>}
        </div>
        <div className="sr-only" role="status"><span ref={resultStatus} /></div>
      </div>
    </div>
  );
}
