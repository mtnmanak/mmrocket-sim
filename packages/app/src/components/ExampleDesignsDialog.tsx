import { pageActivity } from '../services/pageActivity.js';
import { useLayoutEffect, useRef, useState } from 'react';
import { EXAMPLE_DESIGNS, loadExampleFile, type ExampleDesign } from '../data/exampleDesigns.js';
import { Modal } from './Modal.js';
import { Note } from './Note.js';
import { handoffFocus } from './useFocusHandoff.js';
import { usePrefs } from '../prefs/PrefsContext.js';
import { noticeQuantity } from '../prefs/units.js';

export function ExampleDesignsDialog({ onOpen, onClose }: {
  onOpen: (file: File) => void; onClose: () => void;
}) {
  const { prefs } = usePrefs();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const pending = useRef<AbortController | null>(null);
  const onOpenRef = useRef(onOpen);
  useLayoutEffect(() => { onOpenRef.current = onOpen; });
  useLayoutEffect(() => () => { pending.current?.abort(); }, []);
  const close = () => { pending.current?.abort(); onClose(); };
  const open = async (example: ExampleDesign, from: HTMLButtonElement) => {
    if (pending.current && !pending.current.signal.aborted) return;
    const operation = new AbortController();
    const finishImport = pageActivity.startImport();
    pending.current = operation;
    handoffFocus(from, closeButton.current);
    setBusy(true); setError(null);
    try {
      const file = await loadExampleFile(example, operation.signal);
      if (!operation.signal.aborted) onOpenRef.current(file);
    } catch (e) {
      if (!operation.signal.aborted) setError(e instanceof Error ? e.message : 'The example could not be loaded. Try again.');
    } finally {
      finishImport();
      if (!operation.signal.aborted) { pending.current = null; setBusy(false); }
    }
  };
  return <Modal label="Example designs" className="example-design-dialog" onClose={close}>
    <h2>Example designs</h2>
    <p>Open an example as an ordinary design, then edit or save your own copy. Select a stage to read its Comment.</p>
    <Note tier="caution"><p>These designs use assumed build masses, a vertical {noticeQuantity('length', 2, prefs.units)} launch guide and no wind at sea level. An assumed mass or balance point can make the app show more stability margin than the built rocket has. Measure the built rocket and set the actual launch conditions before using a flight result.</p></Note>
    <div role="status" aria-live="polite" className="example-load-status">
      {busy ? 'Loading example…' : null}
      {error ? <Note tier="caution">{error}</Note> : null}
    </div>
    <ul className="recent-design-list example-design-list" aria-busy={busy}>
      {EXAMPLE_DESIGNS.map(example => <li key={example.id}>
        <button type="button" className="file-btn" disabled={busy} onClick={event => { void open(example, event.currentTarget); }}>
          <span>{example.name}</span><small>{(example.quantities ?? []).reduce((text, [literal, quantity, si]) => text.replace(literal, noticeQuantity(quantity, si, prefs.units)), example.explanation)}</small>
        </button>
      </li>)}
    </ul>
    <div className="modal-actions"><button ref={closeButton} type="button" className="file-btn" onClick={close}>Close</button></div>
  </Modal>;
}
