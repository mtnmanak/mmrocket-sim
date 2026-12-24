import { Note } from './Note.js';
import { DebugLogDownload } from './DebugLogDownload.js';
import { sessionDebugLog } from '../services/sessionDebugLog.js';
import { Component, createRef, type ErrorInfo, type ReactNode } from 'react';
import { handoffFocusAfterCommit } from './useFocusHandoff.js';
import { autosavedDesignFile } from '../services/autosaveBackup.js';
import { afterFileSaves, isSavingFile, saveFile, saveOutcomeNote } from '../services/saveFile.js';
import { SAVE_BEFORE_RELOAD, setCrashReloadHold } from '../services/swUpdate.js';
import { noteText } from '../services/noteField.js';
import {
  autosaveIsAnotherTabs, discardSession, heldSession, onSessionConflictChange, onSessionSaveStateChange, sessionPayload,
} from '../services/session.js';

/** The persisted workspace tab (App's own key): a crash tied to one tab re-opens on it. */
const WORKSPACE_KEY = 'online-openrocket.workspace.v1';

/**
 * THE ROOT ERROR BOUNDARY (audit 2026-09-22).
 *
 * Until this, the only boundaries wrapped the site band and the 3D view, so a
 * throw anywhere else unmounted the whole app and main.tsx's `error` handler
 * painted a bare message into the empty root. The class has shipped twice (the
 * v0.105 Max-Mach crash, the v0.136 3D crash that took the workspace down),
 * and a DATA-dependent throw is worse than a blank page: the autosave restores
 * the same design into the same persisted tab on every reload, so the app
 * crashes again before anything can be done — and the one escape users had,
 * clearing the site's data, also destroyed their run history and imported
 * motors.
 *
 * So this panel offers, in order: download the autosaved design (an .ork, or
 * the raw autosave when the design cannot be written — services/
 * autosaveBackup.ts), then start fresh, which clears ONLY the autosaved design
 * and the remembered tab and reloads. Runs, imported motors, custom presets
 * and preferences are left alone. It asks before discarding, because the
 * autosave is the only copy of unsaved work — and when the autosave holds
 * ANOTHER open tab's design it leaves that alone and says so, discarding only
 * this tab's own (services/session.ts `discardSession`).
 *
 * It sits outside PrefsProvider and needs nothing from it, so a throw in the
 * preferences layer is caught too. Section boundaries inside App
 * (PanelBoundary) keep a failing panel from reaching this one at all.
 *
 * WHILE ANOTHER TAB HOLDS THE AUTOSAVE (seam review of audit 2026-09-22),
 * this tab's changes are held in memory and in no slot (services/session.ts
 * `heldSession`), and App's leave-page prompt — the one guard on them —
 * unmounts with App. So the panel keeps its own for as long as they are held
 * and not yet downloaded, and says the autosave does NOT hold this design,
 * where it used to promise that it did. It listens for the conflict as well:
 * the other tab can take the slot over after the crash (root.tsx keeps
 * `watchOtherTabs` running above this boundary for exactly that).
 */
export class AppBoundary extends Component<
  { children: ReactNode; /** Injected by tests; the page reload otherwise. */ onReload?: () => void },
  { error: string | null; note: string | null; confirming: boolean; held: boolean; waitingForSave: boolean }
> {
  override state = { error: null as string | null, note: null as string | null, confirming: false, held: false, waitingForSave: false };
  private startFreshButton = createRef<HTMLButtonElement>();
  private cancelResetButton = createRef<HTMLButtonElement>();
  private downloadButton = createRef<HTMLButtonElement>();

  /** The conflict and storage-failure subscriptions, while the panel is up. */
  private unsubscribe: (() => void) | null = null;
  /** This tab's held design has been handed to the user as a file: it is no longer only in memory. */
  private handedOver = false;
  private downloadedBackup = false;

  static getDerivedStateFromError(err: unknown) {
    return { error: err instanceof Error ? err.message : String(err) };
  }

  override componentDidCatch(err: Error, info: ErrorInfo) {
    sessionDebugLog.record('app-error', err);
    // Logged in full: the component stack is what a bug report needs.
    console.error('The app stopped on an error:', err, info.componentStack);
    if (this.unsubscribe === null) {
      window.addEventListener('beforeunload', this.onBeforeUnload);
      const changed = () => this.setState({ held: heldSession() !== null });
      const offConflict = onSessionConflictChange(changed);
      const offSaving = onSessionSaveStateChange(changed);
      const offReload = setCrashReloadHold(() => heldSession() !== null);
      this.unsubscribe = () => { offConflict(); offSaving(); offReload(); };
      this.setState({ held: heldSession() !== null });
    }
  }

  override componentWillUnmount() {
    window.removeEventListener('beforeunload', this.onBeforeUnload);
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  /** Read when the page is left, not when the panel drew: the conflict can start or end in between. */
  private onBeforeUnload = (e: BeforeUnloadEvent) => {
    if (heldSession() === null || this.handedOver) return;
    e.preventDefault();
    e.returnValue = '';
  };

  private download = async (source: HTMLButtonElement | null = null) => {
    try {
      const file = autosavedDesignFile();
      const held = heldSession() !== null;
      if (!file) {
        this.setState({ note: 'There is no autosaved design in this browser to download.' });
        return;
      }
      const out = await saveFile(file.data, {
        suggestedName: file.name, mime: file.mime, extensions: [file.extension], description: file.description,
      });
      if (out.kind === 'cancelled') return;
      // autosavedDesignFile handed over the held design (it prefers it), so the
      // leave-page guard has nothing left to keep.
      if (held) this.handedOver = true;
      this.downloadedBackup = true;
      // The app's own after-save line, so a crash save names Firefox's ask-where setting too.
      const where = saveOutcomeNote(out)!.text;
      handoffFocusAfterCommit(source, () => this.setState({
        note: file.ork
          ? [file.reopenable === false ? where : `${where} Open it with Open… once the app is running again.`,
            ...file.notes].join('\n')
          : `${where} The design could not be written as an .ork, so this is the autosave exactly as`
            + ' the browser holds it — keep it, and attach it to a bug report.',
      }), () => this.downloadButton.current);
    } catch (e) {
      this.setState({ note: `Recovery download failed: ${noteText(e instanceof Error ? e.message : String(e))}` });
    }
  };

  private startFresh = () => {
    if (isSavingFile()) {
      this.setState({ waitingForSave: true });
      void afterFileSaves().then(() => this.setState({ waitingForSave: false }));
      return;
    }
    discardSession();
    try { localStorage.removeItem(WORKSPACE_KEY); } catch { /* blocked storage: the reload shows it */ }
    (this.props.onReload ?? (() => window.location.reload()))();
  };

  override render() {
    if (this.state.error === null) return this.props.children;
    // Read when asking, not when the panel first drew: whether the autosave is
    // this tab's is what the button is about to act on, and another tab can
    // write in between.
    const othersInSlot = this.state.confirming && autosaveIsAnotherTabs();
    // Read at render; `state.held` only makes the conflict's edges re-render.
    const held = heldSession() !== null;
    // Something unprotected would go: the Danger block, with Download beside
    // the destructive button (D7 §5, X09), not only at the top of the panel.
    const resetLoses = this.state.confirming
      && (held ? !this.handedOver : !this.downloadedBackup && !othersInSlot && sessionPayload() !== null);
    const status = this.state.waitingForSave ? [this.state.note, SAVE_BEFORE_RELOAD].filter(Boolean).join('\n') : this.state.note;
    return (
      <div className="panel hero-fallback" role="alert" style={{ margin: '24px auto' }}>
        <h2>Something went wrong</h2>
        <Note tier="danger">
        {held ? (
          <p>
            The app hit an error it could not draw past, so it stopped. This tab&rsquo;s design is
            not in this browser&rsquo;s autosave &mdash; {autosaveIsAnotherTabs()
              ? 'another tab holds the autosave'
              : 'the latest write could not be stored'} &mdash;
            so it exists only in this tab: download it before you close or reload it.
          </p>
        ) : (
          <p>
            The app hit an error it could not draw past, so it stopped. Download the autosave if one
            is available, and check that it is the design you want to keep before starting fresh.
            Another tab may have replaced it.
          </p>
        )}
        <p className="hero-fallback-detail">{this.state.error}</p>
        </Note>
        <button ref={this.downloadButton} className="file-btn" onClick={() => { void this.download(); }}>
          ⬇ Download the autosaved design
        </button>
        <p role="status" className={status ? undefined : 'sr-only'} style={{ whiteSpace: 'pre-line' }}>{status}</p>
        <DebugLogDownload />
        {this.state.confirming ? (
          <>
            <Note tier={resetLoses ? 'danger' : 'information'}>
            {othersInSlot ? (
              <p>
                The autosave in this browser now holds a design from another tab, so starting
                fresh leaves it alone: it discards this tab&rsquo;s changes and reopens with that
                other design. Download first to keep this tab&rsquo;s changes. Saved runs,
                imported motors, custom presets and preferences are kept.
              </p>
            ) : (
              <p>
                Starting fresh deletes the autosaved design from this browser and opens a new one.
                Saved runs, imported motors, custom presets and preferences are kept.
              </p>
            )}
            </Note>
            {resetLoses && (
              <button className="file-btn" onClick={e => { void this.download(e.currentTarget); }}>
                ⬇ Download first
              </button>
            )}{' '}
            <button className="file-btn modal-danger" onClick={this.startFresh}>
              {othersInSlot ? 'Discard this tab’s changes and reload' : 'Delete the autosave and start fresh'}
            </button>
            <button ref={this.cancelResetButton} className="file-btn" onClick={e => {
              handoffFocusAfterCommit(e.currentTarget, () => this.setState({ confirming: false }), () => this.startFreshButton.current);
            }}>Cancel</button>
          </>
        ) : (
          <button ref={this.startFreshButton} className="file-btn" onClick={e => {
            handoffFocusAfterCommit(e.currentTarget, () => this.setState({ confirming: true }), () => this.cancelResetButton.current);
          }}>
            Start fresh…
          </button>
        )}
      </div>
    );
  }
}
