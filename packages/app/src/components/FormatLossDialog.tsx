import { Note } from './Note.js';
import { Modal } from './Modal.js';
import { formatExtension, formatPhrase, formatProgram, lossItems, nativeSaveNote, type CheckedFormatLossReport } from '../services/formatLoss.js';

export function FormatLossDialog({ report, confirm, onSave, onSaveOrk, onClose }: {
  report: CheckedFormatLossReport; confirm: boolean;
  onSave: () => void; onSaveOrk: () => void; onClose: () => void;
}) {
  const ext = formatExtension(report.format);
  const program = formatProgram(report.format);
  const title = report.refused ? `Can't save in ${program} format (${ext})` : confirm ? `Save in ${program} format (${ext})?`
    : `What ${formatPhrase(report.format)} can't store`;
  return <Modal label={title} onClose={onClose}>
    <h2>{title}</h2>
    <Note tier={report.refused ? 'danger' : 'caution'}>
    {report.refused ? <p>{report.refused}</p> : report.incomplete ? <p>{report.losses.join(' ')}</p> : <>
      <p>{formatPhrase(report.format, true)} can't store {lossItems(report.losses.length)} from this design. If you save as {ext}, these will be lost:</p>
      <ul className="format-loss-list">{report.losses.map(loss => <li key={loss}>{loss}</li>)}</ul>
    </>}
    {!report.incomplete && report.orkFallback !== false && <p>{nativeSaveNote(report.hasMachAlt === true, report.format, report.refused !== null)}</p>}
    </Note>
    <div className="modal-actions">
      {report.orkFallback !== false &&
        <button className="file-btn" onClick={onSaveOrk}>{confirm || report.refused ? 'Save .ork instead' : 'Save .ork'}</button>}
      {confirm && !report.refused && <button className="file-btn modal-danger" onClick={onSave}>Save {ext} anyway</button>}
      <button className="file-btn" onClick={onClose}>{confirm && !report.refused ? 'Cancel' : 'Close'}</button>
    </div>
  </Modal>;
}
