import { Note } from './Note.js';
import { Modal } from './Modal.js';
import { formatExtension, formatPhrase, formatProgram, lossItems, nativeSaveNote, type CheckedFormatLossReport } from '../services/formatLoss.js';

export function FormatLossDialog({ report, confirm, onSave, onSaveOrk, onClose }: {
  report: CheckedFormatLossReport; confirm: boolean;
  onSave: () => void; onSaveOrk: () => void; onClose: () => void;
}) {
  const ext = formatExtension(report.format);
  const program = formatProgram(report.format);
  const hasLosses = report.losses.length > 0;
  const title = report.refused ? `Can't save in ${program} format (${ext})` : confirm ? `Save in ${program} format (${ext})?`
    : hasLosses ? `What ${formatPhrase(report.format)} can't store` : `Desktop OR compatibility for ${ext}`;
  return <Modal label={title} onClose={onClose}>
    <h2>{title}</h2>
    {(report.refused || hasLosses) &&
    <Note tier={report.refused ? 'danger' : 'caution'}>
    {report.refused ? <p>{report.refused}</p> : report.incomplete ? <p>{report.losses.join(' ')}</p> : <>
      <p>{formatPhrase(report.format, true)} can't store {lossItems(report.losses.length)} from this design. If you save as {ext}, these will be lost:</p>
      <div className="format-loss-list" tabIndex={0} role="region" aria-label="Items lost on save">
        <ul>{report.losses.map(loss => <li key={loss}>{loss}</li>)}</ul>
      </div>
    </>}
    {!report.incomplete && report.orkFallback !== false && <p>{nativeSaveNote(report.hasMachAlt === true, report.format, report.refused !== null)}</p>}
    </Note>}
    {!report.refused && Boolean(report.compatibilityNotes?.length) &&
      <section aria-label="Desktop OR compatibility">
        {hasLosses && <p><strong>Desktop OR compatibility</strong></p>}
        <ul>{report.compatibilityNotes?.map(note => <li key={note}>{note}</li>)}</ul>
      </section>}
    <div className="modal-actions">
      {(report.refused || hasLosses || confirm) && report.orkFallback !== false &&
        <button className="file-btn" data-dialog-initial-focus onClick={onSaveOrk}>{confirm || report.refused ? 'Save .ork instead' : 'Save .ork'}</button>}
      {confirm && !report.refused && <button className="file-btn modal-danger" data-dialog-initial-focus onClick={onSave}>Save {ext} anyway</button>}
      <button className="file-btn" data-dialog-initial-focus onClick={onClose}>{confirm && !report.refused ? 'Cancel' : 'Close'}</button>
    </div>
  </Modal>;
}
