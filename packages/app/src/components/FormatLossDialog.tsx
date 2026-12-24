import { Note } from './Note.js';
import { Modal } from './Modal.js';
import { formatExtension, formatPhrase, formatProgram, lossItems, type FormatLossReport } from '../services/formatLoss.js';

export function FormatLossDialog({ report, confirm, onSave, onSaveOrk, onClose }: {
  report: FormatLossReport; confirm: boolean;
  onSave: () => void; onSaveOrk: () => void; onClose: () => void;
}) {
  const ext = formatExtension(report.format);
  const program = formatProgram(report.format);
  const title = report.refused ? `Can't save in ${program} format (${ext})` : confirm ? `Save in ${program} format (${ext})?`
    : `What ${formatPhrase(report.format)} can't store`;
  return <Modal label={title} onClose={onClose}>
    <h2>{title}</h2>
    <Note tier={report.refused ? 'danger' : 'caution'}>
    {report.refused ? <p>{report.refused}</p> : <>
      <p>{formatPhrase(report.format, true)} can't store {lossItems(report.losses.length)} from this design. If you save as {ext}, these will be lost:</p>
      <ul className="format-loss-list">{report.losses.map(loss => <li key={loss}>{loss}</li>)}</ul>
      <p>To keep everything, save as .ork.</p>
    </>}
    </Note>
    <div className="modal-actions">
      {report.orkFallback !== false &&
        <button className="file-btn" onClick={onSaveOrk}>{confirm || report.refused ? 'Save .ork instead' : 'Save .ork'}</button>}
      {confirm && !report.refused && <button className="file-btn modal-danger" onClick={onSave}>Save {ext} anyway</button>}
      <button className="file-btn" onClick={onClose}>{confirm && !report.refused ? 'Cancel' : 'Close'}</button>
    </div>
  </Modal>;
}
