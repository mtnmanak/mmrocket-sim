import { useRef, useState } from 'react';
import { RealFlightForm } from './RealFlightForm.js';
import { RealFlightResult, RealFlightSummary } from './RealFlightResult.js';
import { handoffFocus } from './useFocusHandoff.js';
import { realFlightDefaults } from '../services/realFlightComparison.js';
import { readRealFlightArchive, realFlightArchive, realFlightId, type RealFlight } from '../services/realFlights.js';
import type { RealFlightStore } from '../services/realFlightStore.js';
import { runConfigurationLabel } from '../services/runConfiguration.js';
import { formatRunLabel, type SimRun } from '../services/simReport.js';
import { exportDownloadFallbackNote, saveFile } from '../services/saveFile.js';

interface SelectedFlightRun {
  run: SimRun;
  defaults: ReturnType<typeof realFlightDefaults>;
  summary: RealFlight['simulated'];
  replay?: (signal: AbortSignal) => Promise<RealFlight['simulated']>;
  waitingForReplay?: boolean;
}

export function RealFlights({ selected, runs, store, snapshot }: {
  selected?: SelectedFlightRun;
  runs: readonly SimRun[];
  store: RealFlightStore;
  snapshot: ReturnType<RealFlightStore['getSnapshot']>;
}) {
  const [draft, setDraft] = useState<{ kind: 'new'; id: string; runId: string; recordedAt: number } | { kind: 'edit'; flight: RealFlight }>();
  const [deleted, setDeleted] = useState<RealFlight>();
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const editButton = useRef<HTMLButtonElement | null>(null);
  const selectedRows = snapshot.records.filter(flight => flight.runId === selected?.run.id);
  const savedIds = new Set(runs.map(run => run.id));
  const orphans = snapshot.records.filter(flight => !savedIds.has(flight.runId));

  const operate = async (operation: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError('');
    setStatus('');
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
      <button type="button" className="file-btn" disabled={busy} onClick={event => {
        editButton.current = event.currentTarget;
        setDraft({ kind: 'edit', flight });
      }}>Edit<span className="sr-only"> real flight {flight.date || flight.rocket}</span></button>
      <button type="button" className="file-btn" disabled={busy} onClick={event => {
        handoffFocus(event.currentTarget, heading.current);
        void operate(async () => {
          const removed = await store.remove(flight.id);
          if (removed) { setDeleted(removed); setStatus('Real flight deleted.'); }
          if (draft?.kind === 'edit' && draft.flight.id === flight.id) setDraft(undefined);
        });
      }}>Delete<span className="sr-only"> real flight {flight.date || flight.rocket}</span></button>
    </div>
  </article>;

  const edited = draft?.kind === 'edit' ? draft.flight : undefined;
  const form = draft && (edited || (draft.kind === 'new' && selected?.run.id === draft.runId)) ? <RealFlightForm
    key={edited?.id ?? (draft.kind === 'new' ? draft.id : undefined)}
    flight={edited}
    identity={edited ?? { id: draft.kind === 'new' ? draft.id : '', runId: selected!.run.id,
      rocket: (selected!.run.rocket ?? '').slice(0, 2048), configuration: runConfigurationLabel(selected!.run).slice(0, 2048),
      motor: formatRunLabel({ ...selected!.run, rocket: '' }).slice(0, 2048), recordedAt: draft.kind === 'new' ? draft.recordedAt : 0 }}
    defaults={edited?.runId === selected?.run.id || !edited ? selected!.defaults : realFlightDefaults(runs.find(r => r.id === edited.runId))}
    summary={edited?.simulated ?? selected!.summary}
    replay={edited ? undefined : selected?.replay}
    waitingForReplay={!edited && selected?.waitingForReplay}
    onSave={record => store.save(record, edited)}
    onClose={() => {
      setDraft(undefined);
      const target = edited ? editButton.current : add.current;
      (target?.isConnected ? target : heading.current)?.focus();
    }} /> : null;

  return <section className="panel real-flight" aria-label="Real flight">
    <h2 ref={heading} tabIndex={-1}>Real flight</h2>
    <div className="real-flight-actions">
      {selected && <button type="button" ref={add} className="file-btn" disabled={!snapshot.ready || busy}
        onClick={() => { setDraft({ kind: 'new', id: realFlightId(), runId: selected.run.id, recordedAt: Date.now() }); }}>Add a real flight</button>}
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
    <div role="status">{snapshot.notice && <p>{snapshot.notice}</p>}{busy ? 'Working with real flights…' : status}</div>
    <div role="alert">{error}</div>
    {form}
    {selectedRows.map(flight => showRecord(flight, false))}
    {orphans.length > 0 && <section aria-label="Real flights without their simulation">
      <h3>Real flights without their simulation</h3>
      {orphans.map(flight => showRecord(flight, true))}
    </section>}
  </section>;
}
