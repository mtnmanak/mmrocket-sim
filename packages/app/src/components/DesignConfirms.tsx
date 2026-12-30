import { Note } from './Note.js';
import { rocketDisplayName } from '../services/fileName.js';
import { noteField } from '../services/noteField.js';
import { useEffect, useRef, type ReactNode } from 'react';
import type { RocketTree } from '@online-openrocket/engine';
import type { FormatLossReport, LossyFormat } from '../services/formatLoss.js';
import type { ImportedDesign } from '../services/importApply.js';
import type { SaveOutcome } from '../services/saveFile.js';
import type { ShroudCandidate } from '../tree/shroudConvert.js';
import { FormatLossDialog } from './FormatLossDialog.js';
import { Icon } from './Icon.js';
import { Modal } from './Modal.js';
import { useDialogQueue } from './useDialog.js';

interface DesignConfirmsProps {
  lateOpen?: ((accepted: boolean) => void) | null;
  visibleQuestion?: { current: string | null };
  tree: RocketTree;
  unprotected?: boolean;
  lossDialog: { report: FormatLossReport; confirm: boolean } | null;
  setLossDialog: (value: null) => void;
  saveLossy: (format: LossyFormat, report: FormatLossReport) => void;
  confirmNew: boolean;
  setConfirmNew: (value: boolean) => void;
  replaceLoss: string | null;
  startNewDesign: () => void;
  onSaveOrk: () => Promise<SaveOutcome | { kind: 'failed' | 'incomplete' }>;
  nozzleSaveTitle?: string;
  pendingOpen: File | 'other-tab' | null;
  setPendingOpen: (value: null) => void;
  prepareOpenOrk: (file: File | 'other-tab') => () => Promise<void>;
  shareOffer: ImportedDesign | null;
  setShareOffer: (value: null) => void;
  cancelShareOffer?: () => void;
  applyImported: (design: ImportedDesign) => Promise<void>;
  shroudPrompt: ShroudCandidate[] | null;
  setShroudPrompt: (value: null) => void;
  hasOpenMotorQuestion: boolean;
  onConvertShrouds: () => void;
  preservedAutosave?: {
    unreadable: boolean;
    action: string;
    downloadError: string | null;
    onDownload: () => void;
    onContinue: () => void;
    onCancel: () => void;
  } | null;
  children?: ReactNode;
}

/**
 * What a replacement loses — the generic consequence AND, when the last save
 * was lossy, the exact items that file did not keep — is ONE block directly
 * above the Save / Discard buttons (D7 §5, G21), not a red paragraph with a
 * second note between it and the action.
 *
 * The five design confirmations, kept in their original order with the motor
 * question between New and Open. App owns state; markup and save-before-open
 * cancellation semantics stay together (audit 2026-10-11, S2-8).
 */
export function DesignConfirms({ tree, unprotected = false, lossDialog, setLossDialog, saveLossy, confirmNew, setConfirmNew,
  replaceLoss, startNewDesign, onSaveOrk, nozzleSaveTitle, pendingOpen, setPendingOpen, prepareOpenOrk, shareOffer, setShareOffer,
  applyImported, shroudPrompt, setShroudPrompt, hasOpenMotorQuestion, onConvertShrouds, preservedAutosave, cancelShareOffer, visibleQuestion, lateOpen, children }: DesignConfirmsProps) {
  const openPrompt = useRef(pendingOpen);
  useEffect(() => {
    openPrompt.current = pendingOpen;
    return () => { openPrompt.current = null; };
  }, [pendingOpen]);
  const dismissOpen = () => {
    openPrompt.current = null;
    setPendingOpen(null);
  };
  // Keep the mounted question until it closes. Every late question uses the
  // shared dialog stack, including dialogs outside this design-question queue.
  const { ref: queueRef, blocked } = useDialogQueue();
  const activeQuestion = useRef<string | null>(null);
  const questions = [preservedAutosave && 'autosave', lateOpen && 'late-open', lossDialog && 'loss', confirmNew && 'new',
    pendingOpen && 'open', shareOffer && 'link', hasOpenMotorQuestion && 'motor', shroudPrompt && 'shroud'].filter(Boolean);
  // A late open interrupts a newer file's Unsaved changes prompt, as the native
  // confirm it replaced did: the older open decides first, and the newer file is
  // then retired with its own notice, never raced. Other questions (New, autosave)
  // keep the focus; the late open waits behind them (AS2).
  const question = blocked ? null : lateOpen && activeQuestion.current === 'open' ? 'late-open'
    : questions.find(q => q === activeQuestion.current) ?? questions[0] ?? null;
  useEffect(() => {
    activeQuestion.current = question as string | null;
    if (visibleQuestion) visibleQuestion.current = activeQuestion.current;
  }, [question, visibleQuestion]);
  const rocketName = noteField(rocketDisplayName(tree.name));
  const shareName = shareOffer ? noteField(shareOffer.name) : '';
  return <div ref={queueRef} style={{ display: 'contents' }}>
      {lateOpen && question === 'late-open' && (
        <Modal label="Replace the current design" onClose={() => lateOpen(false)}>
          <h2>Replace the current design?</h2>
          <Note tier="caution">
            The current design changed while the other design was opening. Continuing replaces the current design
            and clears its undo history.
          </Note>
          <div className="modal-actions">
            <button className="file-btn" onClick={() => lateOpen(false)}>Keep my design</button>
            <button className="file-btn modal-danger" onClick={() => lateOpen(true)}>Continue opening</button>
          </div>
        </Modal>
      )}
      {preservedAutosave && question === 'autosave' && (
        <Modal label="Replace the autosaved design" onClose={preservedAutosave.onCancel}>
          <h2>Replace the autosaved design?</h2>
          <Note tier="caution">
            <p className="note-para">
              {preservedAutosave.unreadable
                ? 'The autosave stored in this browser could not be read.'
                : 'The autosave stored in this browser exceeds the 10,000 expanded component instance limit.'}
              {' '}Continuing {preservedAutosave.action} and replaces the stored autosave;
              it cannot be recovered afterwards.
            </p>
          </Note>
          <div className="modal-actions">
            <button className="file-btn" style={{ maxWidth: '100%', whiteSpace: 'normal' }} onClick={preservedAutosave.onDownload}>
              Download the autosaved design{preservedAutosave.unreadable ? ' (JSON)' : ''}
            </button>
            <button className="file-btn modal-danger" onClick={preservedAutosave.onContinue}>Continue</button>
            <button className="file-btn" onClick={preservedAutosave.onCancel}>Cancel</button>
          </div>
          <div role="alert">{preservedAutosave.downloadError && <Note tier="danger">
            <p className="note-para">{preservedAutosave.downloadError}</p>
          </Note>}</div>
        </Modal>
      )}
      {lossDialog && question === 'loss' && <FormatLossDialog report={lossDialog.report} confirm={lossDialog.confirm}
        onClose={() => setLossDialog(null)}
        onSave={() => saveLossy(lossDialog.report.format, lossDialog.report)}
        onSaveOrk={() => { setLossDialog(null); void onSaveOrk(); }} />}
      {confirmNew && question === 'new' && (
        <Modal label="Start a new design" onClose={() => setConfirmNew(false)}>
          <h2>Start a new design?</h2>
          <Note tier={unprotected || replaceLoss ? 'danger' : 'information'}>
            <p className="note-para">
              This clears “{rocketName}” — all components,
              overrides and the current simulation. Make sure it's saved as an
              .ork file first: Ctrl+Z brings the components back, but not the
              motors, the flight configurations, the Measured mass &amp; CG, the
              Geodetic calculations choice or the flight.
            </p>
            {replaceLoss && <p className="replacement-loss note-para">{replaceLoss}</p>}
          </Note>
          <div className="modal-actions">
            <button className="file-btn" disabled={!!nozzleSaveTitle} title={nozzleSaveTitle} onClick={() => { void onSaveOrk(); }}>
              <Icon name="save" /> Save .ork first
            </button>
            <button
              className="file-btn modal-danger"
              onClick={startNewDesign}
            >
              Discard &amp; start new
            </button>
            <button className="file-btn" data-dialog-initial-focus={nozzleSaveTitle ? '' : undefined}
              onClick={() => setConfirmNew(false)}>Cancel</button>
          </div>
        </Modal>
      )}
      {question === 'motor' && children}
      {pendingOpen && question === 'open' && (
        <Modal label="Unsaved changes" onClose={dismissOpen}>
          <h2>Save “{rocketName}” first?</h2>
          <Note tier="danger">
            <p className="note-para">
              {pendingOpen === 'other-tab'
                ? 'This tab has changes that are not in any file you have saved. Loading the other tab’s design discards those changes.'
                : <>Opening “{noteField(pendingOpen.name)}” replaces what is on screen, and
                  “{rocketName}” has changes that are not in any
                  file you have saved. There is one autosave slot and the new design
                  takes it, so those changes would be gone — Ctrl+Z does not reach
                  across a file open.</>}
            </p>
            {replaceLoss && <p className="replacement-loss note-para">{replaceLoss}</p>}
          </Note>
          <div className="modal-actions">
            <button
              className="file-btn"
              disabled={!!nozzleSaveTitle}
              title={nozzleSaveTitle}
              onClick={() => {
                const f = pendingOpen;
                const open = prepareOpenOrk(f);
                void (async () => {
                  const out = await onSaveOrk();
                  // Backing out of the Save-As picker must NOT then open the
                  // file — that would discard the work the user just tried
                  // to protect — and nor must a save that failed. Leave the
                  // prompt up and let them decide.
                  if (out.kind !== 'saved' && out.kind !== 'downloaded') return;
                  if (openPrompt.current !== f) return;
                  dismissOpen();
                  void open();
                })();
              }}
            >
              <Icon name="save" /> Save .ork, then open
            </button>
            <button
              className="file-btn modal-danger"
              onClick={() => {
                const open = prepareOpenOrk(pendingOpen);
                dismissOpen();
                void open();
              }}
            >
              Open without saving
            </button>
            <button className="file-btn" data-dialog-initial-focus={nozzleSaveTitle ? '' : undefined}
              onClick={dismissOpen}>Cancel</button>
          </div>
        </Modal>
      )}
      {shareOffer && question === 'link' && (
        <Modal label="Open design from link" onClose={cancelShareOffer ?? (() => setShareOffer(null))}>
          <h2>Open design from this link?</h2>
          <Note tier={unprotected || replaceLoss ? 'danger' : 'information'}>
            <p className="note-para">
              This link opens “{shareName}”. Your current design
              “{rocketName}” will be replaced. If you want to keep
              it, save it as an .ork file first — declining simply drops the
              link. Ctrl+Z will not put it back: the undo history starts over
              from the linked design.
            </p>
            {replaceLoss && <p className="replacement-loss note-para">{replaceLoss}</p>}
          </Note>
          <div className="modal-actions">
            <button className="file-btn" disabled={!!nozzleSaveTitle} title={nozzleSaveTitle} onClick={() => { void onSaveOrk(); }}>
              <Icon name="save" /> Save mine first
            </button>
            <button
              className="file-btn modal-danger"
              onClick={() => {
                const offered = shareOffer;
                void applyImported(offered);
                setShareOffer(null);
              }}
            >
              Open “{shareName}”
            </button>
            <button className="file-btn" data-dialog-initial-focus={nozzleSaveTitle ? '' : undefined}
              onClick={cancelShareOffer ?? (() => setShareOffer(null))}>Keep my design</button>
          </div>
        </Modal>
      )}
      {shroudPrompt && question === 'shroud' && (
        <Modal label="Convert camera shrouds" onClose={() => setShroudPrompt(null)}>
          <h2>Camera shroud detected</h2>
          <p>
            It looks like this file has {shroudPrompt.length === 1
              ? <>a camera shroud modeled as a one-fin freeform set (<strong>{noteField(shroudPrompt[0]!.name)}</strong>)</>
              : <>{shroudPrompt.length} camera shrouds modeled as one-fin freeform sets ({shroudPrompt.map((s) => `“${noteField(s.name)}”`).join(', ')})</>}.
            Convert {shroudPrompt.length === 1 ? 'it' : 'them'} to this app&apos;s native
            camera-shroud component? The native component charges the shroud&apos;s
            frontal-area drag and takes its as-built mass in place of the fin set&apos;s
            computed one; it still flies as a slender one-panel strake, so its small
            lift stays —
            dimensions carry over, and you can fine-tune shape and as-built mass
            in its properties. (Ctrl+Z undoes the conversion.)
          </p>
          <div className="modal-actions">
            <button
              className="file-btn"
              onClick={onConvertShrouds}
            >
              Convert to camera shroud
            </button>
            <button className="file-btn" onClick={() => setShroudPrompt(null)}>
              Keep as freeform fin
            </button>
          </div>
        </Modal>
      )}
  </div>;
}
