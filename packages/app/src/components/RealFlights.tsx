import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { RealFlightForm, createRealFlightFormDraft, type FlightIdentity } from './RealFlightForm.js';
import { RealFlightResult, RealFlightSummary } from './RealFlightResult.js';
import { handoffFocus, useFocusHandoff } from './useFocusHandoff.js';
import { usePrefs } from '../prefs/PrefsContext.js';
import { createDraftStore, type DraftStore } from '../services/draftStore.js';
import { realFlightDefaults } from '../services/realFlightComparison.js';
import { readRealFlightArchive, realFlightArchive, realFlightId, type RealFlight } from '../services/realFlights.js';
import type { RealFlightStore } from '../services/realFlightStore.js';
import { runConfigurationLabel } from '../services/runConfiguration.js';
import { formatRunLabel, formatRunWhen, type SimRun } from '../services/simReport.js';
import { exportDownloadFallbackNote, saveFile } from '../services/saveFile.js';

interface SelectedFlightRun {
  run: SimRun;
  defaults: ReturnType<typeof realFlightDefaults>;
  summary: RealFlight['simulated'];
  replay?: (signal: AbortSignal) => Promise<RealFlight['simulated']>;
  waitingForReplay?: boolean;
}

interface FlightDraft {
  identity: FlightIdentity;
  original?: RealFlight;
  summary: RealFlight['simulated'];
  defaults: ReturnType<typeof realFlightDefaults>;
  fields: ReturnType<typeof createRealFlightFormDraft>;
}

type FlightDraftStore = DraftStore<FlightDraft | undefined> & { deletedEdit: DraftStore<boolean> };

function CancelParkedFlightDraft({ fields, onCancel }: {
  fields: FlightDraft['fields'];
  onCancel: (button: HTMLButtonElement) => void;
}) {
  const saving = useSyncExternalStore(fields.subscribe, () => fields.getSnapshot().saving, () => fields.getSnapshot().saving);
  return <button type="button" className="file-btn" disabled={saving}
    onClick={event => onCancel(event.currentTarget)}>Cancel draft</button>;
}

export function useRealFlightDrafts(store: RealFlightStore, supplied?: FlightDraftStore) {
  const [local] = useState<FlightDraftStore>(() => ({
    ...createDraftStore<FlightDraft | undefined>(undefined), deletedEdit: createDraftStore(false),
  }));
  const drafts = supplied ?? local;
  useEffect(() => {
    // The owner stays subscribed while Results is closed. Deleting and then
    // restoring a record in that interval still invalidates its old editor.
    if (supplied) return;
    return store.subscribe(() => {
      const original = drafts.getSnapshot()?.original;
      if (original && !store.getSnapshot().records.some(record => record.id === original.id)) {
        drafts.deletedEdit.set(true);
        drafts.set(undefined);
      }
    });
  }, [store, drafts, supplied]);
  return drafts;
}

export function RealFlights({ selected, runs, store, snapshot, drafts: supplied, onSelectRun }: {
  selected?: SelectedFlightRun;
  runs: readonly SimRun[];
  store: RealFlightStore;
  snapshot: ReturnType<RealFlightStore['getSnapshot']>;
  drafts?: FlightDraftStore;
  onSelectRun?: (run: SimRun) => void;
}) {
  const { prefs } = usePrefs();
  const drafts = useRealFlightDrafts(store, supplied);
  const draft = useSyncExternalStore(drafts.subscribe, drafts.getSnapshot, drafts.getSnapshot);
  const deletedEdit = useSyncExternalStore(drafts.deletedEdit.subscribe, drafts.deletedEdit.getSnapshot, drafts.deletedEdit.getSnapshot);
  const selectedId = selected?.run.id;
  useLayoutEffect(() => {
    if (draft && !draft.original && draft.identity.runId !== selectedId && !draft.fields.getSnapshot().hasInput) {
      drafts.set(undefined);
    }
  }, [draft, drafts, selectedId]);
  const [deleted, setDeleted] = useState<RealFlight>();
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const editButtons = useRef(new Map<string, HTMLButtonElement>());
  const closeFocus = useRef<FlightDraft>();
  const editorFocus = useFocusHandoff<'date'>();
  useEffect(() => drafts.subscribe(() => {
    const active = document.activeElement;
    if (!drafts.getSnapshot() && !closeFocus.current && active && formRef.current?.contains(active)) {
      handoffFocus(active, heading.current);
    }
  }), [drafts]);
  useLayoutEffect(() => {
    const closed = closeFocus.current;
    if (!closed || draft) return;
    closeFocus.current = undefined;
    const target = closed.original ? editButtons.current.get(closed.original.id) : add.current;
    (target && !target.disabled ? target : heading.current)?.focus();
  }, [draft]);
  const selectedRows = snapshot.records.filter(flight => flight.runId === selected?.run.id);
  const savedIds = new Set(runs.map(run => run.id));
  const orphans = snapshot.records.filter(flight => !savedIds.has(flight.runId));
  const defaultsFor = (runId: string) => selected && selected.run.id === runId
    ? selected.defaults : realFlightDefaults(runs.find(run => run.id === runId));
  const openDraft = (identity: FlightIdentity, original?: RealFlight) => {
    if (drafts.getSnapshot()) return;
    const summary = original?.simulated ?? selected?.summary;
    if (!summary) return;
    const defaults = defaultsFor(identity.runId);
    drafts.deletedEdit.set(false);
    setStatus('');
    editorFocus.handTo('date');
    drafts.set({ identity, original, summary, defaults, fields: createRealFlightFormDraft(prefs.units, defaults, original) });
  };
  const closeDraft = (closing: FlightDraft, from?: HTMLButtonElement) => {
    if (drafts.getSnapshot() !== closing) return;
    const active = document.activeElement;
    if (active === from || (formRef.current && (active === document.body || formRef.current.contains(active)))) {
      closeFocus.current = closing;
    }
    drafts.set(undefined);
  };

  const operate = async (operation: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError('');
    setStatus('');
    drafts.deletedEdit.set(false);
    try { await operation(); }
    catch (problem) { setError(problem instanceof Error ? problem.message : 'Could not update real flights.'); }
    finally { setBusy(false); working.current = false; }
  };
  const importFile = (file: File) => operate(async () => {
    const rows = await readRealFlightArchive(file);
    const { imported, duplicates, full } = await store.import(rows);
    setStatus(`${imported} imported. ${duplicates} duplicates skipped. ${full} skipped because storage has 500 real flights.`);
  });
  const exportFlights = () => operate(async () => {
    await store.load();
    const { records } = store.getSnapshot();
    const blob = new Blob([JSON.stringify(realFlightArchive(records)) + '\n'], { type: 'application/json' });
    const outcome = await saveFile(blob, { suggestedName: 'real-flights.json', mime: 'application/json',
      extensions: ['.json'], description: 'Real flights' });
    if (outcome.kind !== 'cancelled') setStatus(exportDownloadFallbackNote(outcome) ?? `${records.length} real flights exported.`);
  });
  const showRecord = (flight: RealFlight, orphan: boolean) => <article key={flight.id} className="real-flight-record">
    <details>
      <summary>{orphan ? `${flight.rocket || 'Unnamed rocket'} · ${flight.configuration} · ${flight.motor} · ` : ''}
        <RealFlightSummary flight={flight} /></summary>
      {flight.notes && <p className="real-flight-notes">{flight.notes}</p>}
      <RealFlightResult flight={flight} />
    </details>
    <div className="real-flight-actions">
      <button type="button" className="file-btn" disabled={busy || !!draft} ref={button => {
        if (button) editButtons.current.set(flight.id, button);
        else editButtons.current.delete(flight.id);
      }} onClick={() => openDraft(flight, flight)}>Edit<span className="sr-only"> real flight {flight.date || flight.rocket}</span></button>
      <button type="button" className="file-btn" disabled={busy} onClick={event => {
        handoffFocus(event.currentTarget, heading.current);
        void operate(async () => {
          const removed = await store.remove(flight.id);
          if (removed) {
            drafts.deletedEdit.set(false);
            setDeleted(removed);
            setStatus('Real flight deleted.');
          }
        });
      }}>Delete<span className="sr-only"> real flight {flight.date || flight.rocket}</span></button>
    </div>
  </article>;

  const edited = draft?.original;
  const selectedDraftRun = draft && draft.identity.runId === selected?.run.id ? selected : undefined;
  const draftRun = draft && runs.find(run => run.id === draft.identity.runId);
  const simulationMissing = !!draft && !edited && !draftRun;
  const parked = draft && !edited && !selectedDraftRun && draftRun;
  const draftLabel = draftRun ? `${formatRunLabel(draftRun)} (${formatRunWhen(draftRun.when)})` : draft?.identity.rocket || 'Unnamed rocket';
  const form = draft && !parked ? <RealFlightForm
    key={draft.identity.id}
    flight={edited}
    identity={draft.identity}
    defaults={simulationMissing ? draft.defaults : defaultsFor(draft.identity.runId)}
    summary={simulationMissing ? { ...draft.summary, dragReason: 'Coast drag needs a replay of the original simulation.' }
      : selectedDraftRun?.summary ?? draft.summary}
    replay={edited ? undefined : selectedDraftRun?.replay}
    simulationMissing={simulationMissing}
    waitingForReplay={!edited && selectedDraftRun?.waitingForReplay}
    fields={draft.fields}
    formRef={formRef}
    dateRef={editorFocus.refFor('date')}
    onSave={record => store.save(record, edited)}
    onClose={() => closeDraft(draft)} /> : null;

  return <section className="panel real-flight" aria-label="Real flight">
    <h2 ref={heading} tabIndex={-1}>Real flight</h2>
    <div className="real-flight-actions">
      {selected && <button type="button" ref={add} className="file-btn" disabled={!snapshot.ready || busy || !!draft}
        onClick={() => openDraft({ id: realFlightId(), runId: selected.run.id, recordedAt: Date.now(),
          rocket: (selected.run.rocket ?? '').slice(0, 2048), configuration: runConfigurationLabel(selected.run).slice(0, 2048),
          motor: formatRunLabel({ ...selected.run, rocket: '' }).slice(0, 2048) })}>Add a real flight</button>}
      <button type="button" className="file-btn" disabled={!snapshot.records.length || busy} onClick={() => { void exportFlights(); }}>Export real flights</button>
      <label className="file-btn" aria-disabled={!snapshot.ready || busy}>Import real flights
        <input type="file" className="file-btn-input" accept=".json,application/json" disabled={!snapshot.ready || busy} onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) void importFile(file);
      }} /></label>
      {deleted && <button type="button" className="file-btn" disabled={busy} onClick={event => {
        handoffFocus(event.currentTarget, heading.current);
        void operate(async () => {
          const { full } = await store.import([deleted]);
          if (full) { setError('The 500 real flight slots are full. Delete a flight to make room for Undo.'); return; }
          setDeleted(undefined);
          setStatus('Real flight restored.');
        });
      }}>Undo delete</button>}
    </div>
    <div role="status">{snapshot.notice && <p>{snapshot.notice}</p>}{busy ? 'Working with real flights…'
      : deletedEdit ? 'The real flight was deleted in another tab. The edit draft was closed.' : status}</div>
    <div role="alert">{error}</div>
    <div role="status">{parked ? `Real flight draft for ${draftLabel}. Return to that simulation to finish it.`
      : simulationMissing ? `Real flight draft for ${draftLabel}. Its simulation is no longer in Saved simulations.`
        : edited && !selectedDraftRun ? `Editing a real flight for ${draftLabel}.` : ''}</div>
    {parked && <div className="real-flight-actions">
      {onSelectRun && <button type="button" className="file-btn" onClick={() => {
        if (draft.fields.getSnapshot().saving) heading.current?.focus();
        else editorFocus.handTo('date');
        onSelectRun(parked);
      }}>Return to draft simulation</button>}
      <CancelParkedFlightDraft fields={draft.fields} onCancel={from => closeDraft(draft, from)} />
    </div>}
    {form}
    {selectedRows.map(flight => showRecord(flight, false))}
    {orphans.length > 0 && <section aria-label="Real flights without their simulation">
      <h3>Real flights without their simulation</h3>
      {orphans.map(flight => showRecord(flight, true))}
    </section>}
  </section>;
}
