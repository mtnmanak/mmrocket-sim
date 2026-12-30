import { usePrefs } from '../prefs/PrefsContext.js';
import { useEffect, useId, useRef, useState } from 'react';
import { CSV_APOSTROPHE_HELP } from '../services/csvUtil.js';
import { flushSync } from 'react-dom';
import { Modal } from './Modal.js';
import { Note, type NoteTier } from './Note.js';
import { fmtFieldValue, readDecimal, siToUi, uiToSi } from '../prefs/units.js';
import { displayUnitDraft, type UnitDraft } from '../prefs/unitDraft.js';
import { useUserMaterials } from './useUserMaterials.js';
import { MATERIAL_UNITS, materialCaption, type MaterialKind } from '../services/designMaterials.js';
import { noteField } from '../services/noteField.js';
import {
  importUserMaterialsCsv, loadUserMaterials, materialProblem, USER_MATERIALS_BACKED_UP, USER_MATERIALS_BACKUP_FAILED, USER_MATERIALS_PARTLY_BACKED_UP, USER_MATERIALS_UNREADABLE, userMaterialKey, userMaterialsToCsv, writeUserMaterials,
  type UserMaterial,
} from '../services/userMaterials.js';
import { captureExportDownloadFallback, downloadBlob } from '../services/saveFile.js';
import { handoffFocus } from './useFocusHandoff.js';

export const MATERIAL_STORAGE_FAILURE = 'My materials could not be saved in this browser. Storage may be full or blocked.';
export const MATERIAL_EXPORT_ADVICE = 'Export CSV to keep a copy before trying again.';
const displayName = (m: UserMaterial) => noteField(materialCaption(m.kind, m.name));

function DeleteMaterialDialog({ material, onClose, onDelete }: {
  material: UserMaterial;
  onClose: () => void;
  onDelete: (reportFailure: (text: string) => void) => void;
}) {
  const [failure, setFailure] = useState('');
  const label = `Delete ${material.kind} material ${displayName(material)}?`;
  return <Modal label={label} onClose={onClose}>
    <h2>{label}</h2>
    <p>This removes it from My materials in this browser. Parts already using it keep their material. Import a saved CSV to restore the library entry.</p>
    <div role="status">{failure && <Note as="p" tier="caution">{failure}</Note>}</div>
    <button className="file-btn" type="button" onClick={onClose}>Cancel</button>{' '}
    <button type="button" className="file-btn modal-danger" onClick={() => onDelete(setFailure)}>Delete material</button>
  </Modal>;
}

export function MyMaterialsDialog({ onClose }: { onClose: () => void }) {
  const { materials, note, available } = useUserMaterials();
  const { prefs } = usePrefs();
  const densitySeed = (m: UserMaterial, unit: string) => String(m.kind === 'bulk'
    ? Number(siToUi('density', unit, m.density).toPrecision(12)) : m.density);
  const [message, setMessageText] = useState('');
  const setMessage = (text: string, tier: NoteTier = 'caution') => { setMessageText(text); setMessageTier(tier); };
  const [messageTier, setMessageTier] = useState<NoteTier>('information');
  const [densityError, setDensityError] = useState('');
  const densityField = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState<{ key: string; original: UserMaterial; draft: UserMaterial; density: UnitDraft } | null>(null);
  const [deleting, setDeleting] = useState<UserMaterial | null>(null);
  const [reading, setReading] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // The file read is asynchronous; do not write storage after this dialog closes.
  const close = () => { alive.current = false; onClose(); };
  const file = useRef<HTMLInputElement>(null);
  const importButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const editButtons = useRef(new Map<string, HTMLButtonElement>());
  const focusAfterEdit = useRef<string | null>(null);
  const focusEditName = useRef(false);
  useEffect(() => {
    if (!available || !editing || materials.some(m => userMaterialKey(m) === editing.key)) return;
    const typed = editing.density.text.trim();
    const density = typed ? `The unsaved density was “${noteField(typed, 80)} ${editing.density.unit}”.` : 'The density field was blank.';
    setMessageText(`“${noteField(editing.original.name)}” is no longer in My materials under this name. ${density}`);
    setMessageTier('caution');
    setEditing(null);
    if (document.activeElement === document.body || !document.activeElement?.isConnected) heading.current?.focus();
  }, [available, editing, materials]);
  useEffect(() => {
    if (focusEditName.current) {
      document.getElementById(`${uid}-name`)?.focus();
      focusEditName.current = false;
    }
    if (focusAfterEdit.current === null) return;
    (editButtons.current.get(focusAfterEdit.current) ?? heading.current)?.focus();
    focusAfterEdit.current = null;
  });
  const uid = useId();
  const persist = (next: UserMaterial[], success: string, refused = '', reportFailure = setMessage): boolean => {
    const written = writeUserMaterials(next);
    if (written === 'unreadable' || written === 'failed' || written === 'backup-write-failed') {
      const failure = written === 'unreadable' ? USER_MATERIALS_UNREADABLE
        : written === 'backup-write-failed' ? USER_MATERIALS_BACKUP_FAILED : MATERIAL_STORAGE_FAILURE;
      const advice = available && written !== 'unreadable' ? MATERIAL_EXPORT_ADVICE : '';
      reportFailure([failure, advice, refused].filter(Boolean).join(' '));
      return false;
    }
    setMessage(written === 'backed-up' ? `${success} ${USER_MATERIALS_BACKED_UP}`
      : written === 'partly-backed-up' ? `${success} ${USER_MATERIALS_PARTLY_BACKED_UP}` : success, written === 'saved' ? 'information' : 'caution');
    return true;
  };
  return <Modal label="My materials" onClose={close} className="prefs-dialog panel">
    <div style={{ overflowWrap: 'anywhere' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <h2 ref={heading} tabIndex={-1} style={{ flex: 1 }}>My materials</h2>
        <button ref={closeButton} className="file-btn" type="button" onClick={close} aria-label="Close My materials">Close</button>
      </div>
      <p>Saved in this browser only. {available && 'Export CSV to keep a copy or move your materials to another browser. '}Editing this library does not change parts already in a design.</p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <button className="file-btn" type="button" aria-label="Export CSV of My materials" disabled={!available} onClick={() => { void (async () => {
          const receiveOutside = captureExportDownloadFallback();
          try {
            await downloadBlob(new Blob([userMaterialsToCsv(materials)], { type: 'text/csv;charset=utf-8' }), 'my-materials.csv', 'File', receipt => {
              if (alive.current) setMessage(receipt);
              else receiveOutside(receipt);
            });
          } catch {
            if (alive.current) setMessage('The CSV could not be downloaded. Try Export CSV again.');
          }
        })(); }}>⬇ Export CSV</button>
        <button ref={importButton} className="file-btn" type="button" aria-label="Import CSV into My materials" aria-describedby={`${uid}-csv-density`}
          disabled={reading} onClick={() => file.current?.click()}>⬆ Import CSV</button>
        <input ref={file} type="file" accept=".csv,text/csv" aria-label="Materials CSV file" hidden
          onChange={e => { void (async () => {
            const picked = e.target.files?.[0];
            e.target.value = '';
            if (!picked) return;
            if (picked.size > 2 * 1024 * 1024) { setMessage('Materials CSV has a limit of 2 MiB. Split the file and try again.'); return; }
            if (importButton.current) handoffFocus(importButton.current, closeButton.current);
            setReading(true);
            try {
              const csv = await picked.text();
              if (!alive.current) return;
              // Read the current store after await, so another tab's edit is retained.
              const result = importUserMaterialsCsv(csv, loadUserMaterials(), prefs.units);
              const summary = `${result.added} added, ${result.replaced} replaced, ${result.refused} refused.`;
              const details = result.reasons.slice(0, 10).join('; ')
                + (result.reasons.length > 10 ? `; and ${result.reasons.length - 10} more` : '');
              if (result.added || result.replaced) {
                const refused = result.refused ? `${result.refused} row(s) refused. ${details}` : '';
                persist(result.materials, `${summary} ${details}`, refused);
              }
              else setMessage(`${summary} ${details}`);
            } catch { if (alive.current) setMessage('The CSV could not be read. Choose a CSV file and try again.'); }
            finally { if (alive.current) setReading(false); }
          })(); }} />
      </div>
      <p className="comp-stats" id={`${uid}-csv-density`}>Use a decimal point such as 1.5 or a quoted, unambiguous decimal comma such as &quot;1,5&quot;. Leave out thousands separators.</p>
      <p className="comp-stats">{CSV_APOSTROPHE_HELP}</p>
      <div role="status">
        {reading && <p>Reading CSV…</p>}
        {note && <Note as="p" tier="caution">{note}</Note>}
        {message && <Note as="p" tier={messageTier}>{message}</Note>}
      </div>
      {materials.length === 0 && <p>No saved materials. Save a named material from a part, or Import CSV.</p>}
      {(['bulk', 'surface', 'line'] as MaterialKind[]).map(kind => <section key={kind} aria-label={`${kind} materials`}>
        <h3>{kind === 'bulk' ? 'Bulk' : kind === 'surface' ? 'Surface' : 'Line'} ({kind === 'bulk' ? prefs.units.density : MATERIAL_UNITS[kind]})</h3>
        <ul style={{ paddingLeft: 20 }}>
          {materials.filter(m => m.kind === kind).map(m => {
            const key = userMaterialKey(m);
            const densityUnit = kind === 'bulk' ? prefs.units.density : MATERIAL_UNITS[kind];
            const edit = editing?.key === key ? editing : null;
            let densitySi: number | null = null;
            if (edit) {
              const { text, unit } = edit.density;
              const typedDensity = readDecimal(text);
              densitySi = text.trim() === densitySeed(edit.original, unit) ? edit.original.density
                : kind === 'bulk' && typedDensity !== null ? uiToSi('density', unit, typedDensity) : typedDensity;
            }
            return <li key={key} style={{ marginBottom: 12 }}>
              {edit ? <form onSubmit={e => {
                e.preventDefault();
                const draft = { ...edit.draft, density: densitySi ?? NaN };
                const fieldUnits = kind === 'bulk' ? prefs.units : { ...prefs.units, density: 'kg/m³' };
                const separatorProblem = densitySi === null && readDecimal(edit.density.text, false) !== null
                  ? 'Write the decimal with a comma, such as 1,235.' : undefined;
                const problem = separatorProblem ?? materialProblem(draft, fieldUnits);
                if (problem) {
                  setMessage(problem);
                  const densityProblem = separatorProblem ?? materialProblem({ ...m, density: draft.density }, fieldUnits);
                  flushSync(() => setDensityError(densityProblem ?? ''));
                  if (densityProblem) densityField.current?.focus();
                  return;
                }
                setDensityError('');
                const current = loadUserMaterials();
                const saved = current.find(old => userMaterialKey(old) === key);
                if (!saved) {
                  setMessage('This material is no longer in My materials. Close the editor and check the library.'); return;
                }
                if (saved.name !== edit.original.name || saved.density !== edit.original.density) {
                  setMessage('This material changed in another tab. Cancel this edit and open the material again before saving.'); return;
                }
                const nextKey = userMaterialKey(draft);
                if (nextKey !== key && current.some(other => userMaterialKey(other) === nextKey)) {
                  setMessage('That name is already in My materials for this kind. Choose another name.'); return;
                }
                if (persist(current.map(old => userMaterialKey(old) === key ? draft : old), 'Material updated.')) {
                  focusAfterEdit.current = nextKey;
                  setEditing(null);
                }
              }}>
                <div className="field"><label htmlFor={`${uid}-name`}>Material name</label>
                  <input id={`${uid}-name`} maxLength={80} value={edit.draft.name}
                    onChange={e => setEditing({ ...edit, draft: { ...edit.draft, name: e.target.value } })} /></div>
                <div className="field"><label htmlFor={`${uid}-density`}>Density ({densityUnit})</label>
                  <input ref={densityField} id={`${uid}-density`} inputMode="decimal"
                    value={displayUnitDraft('density', edit.density, densityUnit, densitySi, prefs.fieldPrecision)}
                    aria-invalid={densityError ? true : undefined} aria-describedby={densityError ? `${uid}-density-error` : undefined}
                    onChange={e => { setDensityError(''); setEditing({ ...edit, density: { text: e.target.value, unit: densityUnit } }); }} />
                  {densityError && <p id={`${uid}-density-error`}>{densityError}</p>}</div>
                <button className="file-btn" type="submit">Save material</button>{' '}
                <button className="file-btn" type="button" onClick={() => { focusAfterEdit.current = key; setEditing(null); }}>Cancel</button>
              </form> : <>
                <span>{displayName(m)} ({kind === 'bulk' ? fmtFieldValue(siToUi('density', prefs.units.density, m.density), prefs.fieldPrecision) : m.density} {kind === 'bulk' ? prefs.units.density : MATERIAL_UNITS[kind]})</span>{' '}
                <button className="file-btn" type="button" aria-label={`Edit ${kind} material ${displayName(m)}`} ref={el => {
                  if (el) editButtons.current.set(key, el);
                  else editButtons.current.delete(key);
                }} onClick={() => {
                  focusEditName.current = true;
                  setDensityError('');
                  setEditing({ key, original: m, draft: m, density: { text: densitySeed(m, densityUnit), unit: densityUnit } });
                  setMessage('');
                }}>Edit</button>{' '}
                <button className="file-btn" type="button" aria-label={`Delete ${kind} material ${displayName(m)}`} onClick={() => { setMessage(''); setDeleting(m); }}>Delete</button>
              </>}
            </li>;
          })}
        </ul>
      </section>)}
      {deleting && <DeleteMaterialDialog material={deleting} onClose={() => setDeleting(null)}
        onDelete={reportFailure => {
          const key = userMaterialKey(deleting);
          if (persist(loadUserMaterials().filter(m => userMaterialKey(m) !== key), 'Material deleted.', '', reportFailure)) {
            if (editing?.key === key) setEditing(null);
            focusAfterEdit.current = '';
            setDeleting(null);
          }
        }} />}
    </div>
  </Modal>;
}
