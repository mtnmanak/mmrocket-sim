import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type FocusEvent } from 'react';
import { usePrefs } from '../prefs/PrefsContext.js';
import { MAX_FLIGHT_PLOTS, type SavedFlightPlot } from '../prefs/flightPlots.js';
import { createDraftStore, type DraftStore } from '../services/draftStore.js';
import { Note } from './Note.js';

type Layout = Pick<SavedFlightPlot, 'panels' | 'comparison' | 'custom' | 'events'>;
export interface PlotNameDraft { chosen: string; name?: string }

// Native selects match the existing comparison and branch pickers; the
// platform owns their popup geometry and keyboard interaction.
export function SavedFlightPlots({ current, onApply, draftStore }: {
  current: Layout; onApply: (layout: Layout) => void; draftStore?: DraftStore<PlotNameDraft | undefined>;
}) {
  const { prefs, editPrefs, saveFailing } = usePrefs();
  const plots = prefs.flightPlots ?? [];
  const [localDraft] = useState(() => createDraftStore<PlotNameDraft | undefined>(undefined));
  const drafts = draftStore ?? localDraft;
  const draft = useSyncExternalStore(drafts.subscribe, drafts.getSnapshot, drafts.getSnapshot);
  const chosen = draft?.chosen ?? '';
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [deleted, setDeleted] = useState<{ plot: SavedFlightPlot; index: number } | null>(null);
  const inputId = useId(), errorId = useId();
  const selector = useRef<HTMLSelectElement>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  // Delete hands its focus to Undo delete once the deletion commits, in one move.
  const focusUndo = useRef(false);
  useLayoutEffect(() => {
    if (deleted && focusUndo.current) undoButton.current?.focus();
    focusUndo.current = false;
  }, [deleted]);
  const selected = plots.find(p => p.id === chosen);
  const name = draft?.name ?? selected?.name ?? '';
  const focusedAction = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    const action = focusedAction.current;
    if (selected || !action?.disabled) return;
    focusedAction.current = null;
    if (chosen && (document.activeElement === action || document.activeElement === document.body)) selector.current?.focus();
  }, [selected, chosen]);
  const actionFocus = {
    onFocus: (event: FocusEvent<HTMLButtonElement>) => { focusedAction.current = event.currentTarget; },
    onBlur: (event: FocusEvent<HTMLButtonElement>) => {
      // A tab switch keeps activeElement. Disabling the button can blur it before the layout effect.
      if (event.relatedTarget || (document.activeElement !== event.currentTarget && !event.currentTarget.disabled)) {
        focusedAction.current = null;
      }
    },
  };
  const write = (update: (latest: SavedFlightPlot[]) => SavedFlightPlot[] | string) => {
    const failure = editPrefs(stored => {
      const next = update(stored.flightPlots ?? []);
      return typeof next === 'string' ? next : { ...stored, flightPlots: next };
    });
    setError(failure ?? '');
    return failure === undefined;
  };
  const duplicateName = (list: SavedFlightPlot[], title: string, except?: string) =>
    list.some(p => p.name.toLowerCase() === title.toLowerCase() && p.id !== except);
  const missing = 'These saved plots were removed in another tab.';

  return <div className="saved-flight-plots">
    <div className="comparison-controls">
      <label>Saved plots
        <select ref={selector} value={selected ? chosen : ''} onChange={e => {
          drafts.set({ chosen: e.target.value }); setError('');
        }}>
          <option value="">{plots.length ? 'Choose saved plots' : 'No saved plots'}</option>
          {plots.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <button className="chart-btn" disabled={!selected} {...actionFocus} onClick={() => {
        if (selected) { onApply({ panels: [...selected.panels], comparison: selected.comparison,
          ...(selected.custom ? { custom: { ...selected.custom } } : {}),
          ...(selected.events ? { events: [...selected.events] } : {}) }); setStatus(`Applied ${selected.name}.`); }
      }}>Apply</button>
      <button className="chart-btn" disabled={!selected} {...actionFocus} onClick={() => {
        if (!selected) return;
        const title = name.trim();
        if (!title) { setError('Enter a name for these plots.'); return; }
        if (write(latest => {
          if (!latest.some(p => p.id === chosen)) return missing;
          if (duplicateName(latest, title, chosen)) return 'That name is already used. Enter a different name.';
          return latest.map(p => p.id === chosen ? { ...p, name: title } : p);
        })) {
          drafts.set({ chosen });
          setStatus(`Renamed to ${title}.`);
        }
      }}>Rename</button>
      <button className="chart-btn" disabled={!selected} {...actionFocus} onClick={event => {
        if (!selected) return;
        const removed: { entry?: { plot: SavedFlightPlot; index: number } } = {};
        if (!write(latest => {
          const index = latest.findIndex(p => p.id === chosen);
          const plot = latest[index];
          if (!plot) return missing;
          removed.entry = { plot, index };
          return [...latest.slice(0, index), ...latest.slice(index + 1)];
        }) || !removed.entry) return;
        focusUndo.current = document.activeElement === event.currentTarget;
        setDeleted(removed.entry);
        drafts.set(undefined); setStatus(`Deleted ${removed.entry.plot.name}.`);
      }}>Delete</button>
    </div>
    <form noValidate className="comparison-controls" onSubmit={e => {
      e.preventDefault();
      const title = name.trim();
      if (!title) { setError('Enter a name for these plots.'); return; }
      // N041: supported older browsers lack randomUUID; match configuration IDs' fallback.
      const id = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID()
        : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
      const plot = { ...current, panels: [...current.panels], name: title, id };
      if (!write(latest => {
        if (duplicateName(latest, title)) return 'That name is already used. Enter a different name.';
        if (latest.length >= MAX_FLIGHT_PLOTS) return 'Delete a saved plot before adding another (limit 50).';
        return [...latest, plot];
      })) return;
      drafts.set({ chosen: plot.id }); setStatus(`Saved ${title}.`);
    }}>
      <label htmlFor={inputId}>Plot name</label>
      <input id={inputId} value={name} maxLength={80} aria-invalid={!!error} aria-describedby={error ? errorId : undefined}
        onChange={e => { drafts.set({ chosen, name: e.target.value }); setError(''); }} />
      <button className="chart-btn" type="submit">Save current plots</button>
    </form>
    {/* Always mounted (audit 2026-09-22): an alert inserted with its text already in place is announced unreliably. */}
    <div className="saved-plots-alert" role="alert">{error && <Note as="p" tier="information" id={errorId}>{error}</Note>}</div>
    <p className="chart-comparison-note" role="status">{status || 'Save the series and comparison axes for use with any flight in this browser.'}</p>
    {deleted && <button ref={undoButton} className="chart-btn" onClick={() => {
      if (!write(latest => {
        if (latest.some(p => p.id === deleted.plot.id) || duplicateName(latest, deleted.plot.name) || latest.length >= MAX_FLIGHT_PLOTS) {
          return 'Cannot restore these plots while their name is in use or the list is full.';
        }
        const next = [...latest];
        next.splice(deleted.index, 0, deleted.plot);
        return next;
      })) return;
      drafts.set({ chosen: deleted.plot.id }); setStatus(`Restored ${deleted.plot.name}.`); setDeleted(null);
      selector.current?.focus();
    }}>Undo delete</button>}
    {saveFailing && <Note as="p" tier="caution">The browser could not store these plots. Changes work only for this session; they may be lost on reload.</Note>}
  </div>;
}
