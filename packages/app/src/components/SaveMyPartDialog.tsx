import { useEffect, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { ComponentNode } from '@online-openrocket/engine';
import { Modal } from './Modal.js';
import { Note } from './Note.js';
import {
  CUSTOM_PRESETS_BACKED_UP, CUSTOM_PRESETS_BACKUP_FAILED, CUSTOM_PRESETS_UNREADABLE, bundledPresetLinkCheck, componentToPreset, customPartKey, customPresetLinkError, editCustomPresets, loadBundledPresets, loadCustomPresets, customPresetReplacement, saveCustomPresets,
} from '../services/presets.js';
import { CHUNK_LOAD_GUIDANCE, isChunkLoadError } from '../services/lazyLoadFailure.js';

export function SaveMyPartDialog({ node, onClose, onSaved }: { node: ComponentNode; onClose: () => void; onSaved?: (name: string, note?: string) => void }) {
  const uid = useId();
  const partInput = useRef<HTMLInputElement>(null);
  const [manufacturer, setManufacturer] = useState('My parts');
  const [partNo, setPartNo] = useState('');
  const [description, setDescription] = useState(node.name ?? '');
  const [error, setError] = useState<string | null>(null);
  const [partInvalid, setPartInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const cancel = () => { live.current = false; onClose(); };
  const rejectPartNumber = (message: string) => {
    flushSync(() => { setBusy(false); setError(message); setPartInvalid(true); });
    partInput.current?.focus();
  };
  const clearPartError = () => {
    if (partInvalid) { setError(null); setPartInvalid(false); }
  };
  const save = async () => {
    if (saving.current) return;
    if (!partNo.trim()) {
      rejectPartNumber('Enter a part number.');
      return;
    }
    if (!customPartKey(partNo)) {
      rejectPartNumber('Enter a part number containing a letter, number or +; punctuation alone cannot identify a part.');
      return;
    }
    saving.current = true;
    setBusy(true);
    setError(null);
    setPartInvalid(false);
    try {
      const row = { ...componentToPreset(node), manufacturer: manufacturer.trim() || 'My parts', partNo: partNo.trim(), description };
      const bundled = await loadBundledPresets();
      if (!live.current) return;
      const bundleError = bundledPresetLinkCheck(bundled)(row);
      if (bundleError) {
        rejectPartNumber(bundleError);
        return;
      }
      const stored = loadCustomPresets();
      const canReplace = customPresetReplacement(stored, row);
      const keep = stored.filter(p => !canReplace(p));
      const linkError = customPresetLinkError(row, keep);
      if (linkError) {
        rejectPartNumber(linkError);
        return;
      }
      const next = editCustomPresets(canReplace, [row]);
      if (!next) {
        setError(`Could not save My part. ${CUSTOM_PRESETS_UNREADABLE}`);
        return;
      }
      if (!saveCustomPresets(next.list)) {
        const recovery = next.backedUp ? `${CUSTOM_PRESETS_BACKUP_FAILED} ` : '';
        const advice = next.backedUp ? 'Free storage, then try again.' : 'Export your parts or free storage, then try again.';
        setError(`${recovery}Could not save My part — this browser’s storage is full or blocked. ${advice}`);
        return;
      }
      onSaved?.(`${row.manufacturer} ${row.partNo}`, next.backedUp ? CUSTOM_PRESETS_BACKED_UP : undefined);
      onClose();
    } catch (e) {
      setError(isChunkLoadError(e) ? `Could not save My part. ${CHUNK_LOAD_GUIDANCE}`
        : 'Could not save My part. The preset catalogue could not be loaded; try again.');
    } finally {
      saving.current = false;
      if (live.current) {
        setBusy(false);
        partInput.current?.focus();
      }
    }
  };
  return <Modal label="Save as My part" onClose={cancel}>
    <h2>Save as My part</h2>
    <form noValidate onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div className="field"><label htmlFor={`${uid}-manufacturer`}>Manufacturer</label>
        <input id={`${uid}-manufacturer`} readOnly={busy} value={manufacturer}
          onChange={(e) => { setManufacturer(e.target.value); clearPartError(); }} /></div>
      <div className="field"><label htmlFor={`${uid}-part`}>Part number</label>
        <input id={`${uid}-part`} ref={partInput} readOnly={busy} required value={partNo} aria-invalid={partInvalid || undefined}
          aria-describedby={error ? `${uid}-error` : undefined} onChange={(e) => { setPartNo(e.target.value); clearPartError(); }} /></div>
      <div className="field"><label htmlFor={`${uid}-description`}>Description</label>
        <input id={`${uid}-description`} readOnly={busy} value={description} onChange={(e) => setDescription(e.target.value)} /></div>
      <p className="hint">Dimensions and materials are saved. Blank optional dimensions stay automatic or use their defaults; blank required dimensions keep the receiving part’s values.
        Only this part’s positive mass override is applied; computed mass and a weighing of everything inside are excluded.
        A saved parachute is fitted to its new tube when picked. A matching My part is replaced. My parts live in this browser only — export CSV to keep them.</p>
      <div role="status">{error && <Note as="p" tier="caution" id={`${uid}-error`}>{error}</Note>}</div>
      <div className="modal-actions">
        <button type="button" className="file-btn" onClick={cancel}>Cancel</button>
        <button type="submit" className="file-btn" aria-busy={busy}>Save My part</button>
      </div>
    </form>
  </Modal>;
}
