import { pageActivity } from '../services/pageActivity.js';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Modal } from './Modal.js';
import { Note } from './Note.js';
import { handoffFocus } from './useFocusHandoff.js';
import { clearRecentDesigns, listRecentDesigns, recentDesignFile, type RecentDesign } from '../services/recentDesigns.js';

export function RecentDesignsDialog({ onOpen, onClose }: {
  onOpen: (file: File) => void; onClose: () => void;
}) {
  const [entries, setEntries] = useState<RecentDesign[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [confirmClear, setConfirmClear] = useState(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  // C-A2 review finding 1: a cancelled read must never replace later work.
  const openOperation = useRef(0);
  const onOpenRef = useRef(onOpen);
  useLayoutEffect(() => { onOpenRef.current = onOpen; });
  useLayoutEffect(() => () => { openOperation.current++; }, []);
  const close = () => {
    openOperation.current++;
    onClose();
  };
  useEffect(() => {
    let active = true;
    void listRecentDesigns().then(rows => {
      if (active) { setEntries(rows); setBusy(false); }
    }, e => {
      if (active) { setError(e instanceof Error ? e.message : 'Recent designs could not be read.'); setBusy(false); }
    });
    return () => { active = false; };
  }, [retry]);
  const open = async (entry: RecentDesign) => {
    const finishImport = pageActivity.startImport();
    const operation = ++openOperation.current;
    setBusy(true); setError(null);
    try {
      const file = await recentDesignFile(entry.name, entry);
      if (operation !== openOperation.current) return;
      if (file === 'changed') {
        const rows = await listRecentDesigns();
        if (operation !== openOperation.current) return;
        setEntries(rows);
        setError('This Recent copy changed. Choose the copy again from the updated list.');
      } else if (file) onOpenRef.current(file);
      else setError('This copy is no longer in Recent. Open the file from your device instead.');
    } catch (e) {
      if (operation === openOperation.current) setError(e instanceof Error ? e.message : 'This copy could not be opened.');
    } finally {
      finishImport();
      if (operation === openOperation.current) setBusy(false);
    }
  };
  const clear = async () => {
    setConfirmClear(false); setBusy(true); setError(null);
    try { await clearRecentDesigns(); setEntries([]); }
    catch (e) { setError(e instanceof Error ? e.message : 'Recent copies could not be cleared.'); }
    finally { setBusy(false); }
  };
  return <Modal label="Recent designs" onClose={close}>
    <h2>Recent designs</h2>
    <p>These are copies kept in this browser when a file was opened or saved. Changes to the file on your device are not read here.</p>
    <div role="status" aria-live="polite">
      {busy ? <p>Loading recent designs…</p> : null}
      {error ? <Note tier="caution"><p>{error}</p></Note> : null}
      {!busy && !error && entries.length === 0 ? <p>No recent designs. Open or save a design file to keep a copy here.</p> : null}
    </div>
    <ul className="recent-design-list">{entries.map(e => <li key={e.name}>
      <button className="file-btn" disabled={busy} onClick={event => {
        handoffFocus(event.currentTarget, closeButton.current);
        void open(e);
      }}>
        <span>{e.name}</span>
        <small>{new Date(e.openedAt).toLocaleString()} · {(e.size / 1024).toFixed(1)} KiB</small>
      </button>
    </li>)}</ul>
    <div className="modal-actions">
      <button ref={closeButton} className="file-btn" onClick={close}>Close</button>
      {error ? <button className="file-btn" disabled={busy} onClick={event => {
        handoffFocus(event.currentTarget, closeButton.current);
        setError(null); setBusy(true); setRetry(r => r + 1);
      }}>Retry</button> : null}
      <button className="file-btn" disabled={busy || entries.length === 0} onClick={() => setConfirmClear(true)}>Clear recent</button>
    </div>
    {confirmClear && <Modal label="Clear recent copies?" onClose={() => setConfirmClear(false)}>
      <h2>Clear recent copies?</h2>
      <p>Clear every Recent copy? Files on your device and the current design stay.</p>
      <div className="modal-actions">
        <button className="file-btn" onClick={() => setConfirmClear(false)}>Keep copies</button>
        <button className="file-btn modal-danger" onClick={() => { void clear(); }}>Clear copies</button>
      </div>
    </Modal>}
  </Modal>;
}
