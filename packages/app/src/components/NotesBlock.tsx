import { useId, useLayoutEffect, useRef, useState } from 'react';
import { usePrefs } from '../prefs/PrefsContext.js';
import { arrangeNotes, type PreviousNotes } from '../services/noteArrangement.js';
import { canMuteNote, noteClass, NOTE_TIER_RANK, NOTE_TYPES, type NoteMode, type NoteType } from '../services/noteTypes.js';
import type { NoteTier } from './Note.js';
import { WarningNotes, type FoldReason, type WarningAckControls, type WarningNote } from './WarningNotes.js';

export const NOTE_MODES = [
  { value: 'full', label: 'Full', description: 'Shows every note in full, apart from the ones you acknowledged or muted.' },
  { value: 'compact', label: 'Compact', description: 'Shows Dangers in full, and Cautions and notes only when they are new or worse since the design’s previous flight. On Design, or with no previous flight, folds all Cautions and notes.' },
  { value: 'summary', label: 'Summary', description: 'Shows one counted line for each level, Dangers included.' },
] as const;

const TIERS = ['danger', 'caution', 'information'] as const;
const RAIL_FIT = <><strong>Rail fit on the pad</strong> (the parts&rsquo; angles; no flight number changes):</>;
const FOLD_REASONS: readonly FoldReason[] = ['tier', 'unchanged', 'acknowledged', 'muted'];

export function NoteModeToggle({ mode, onChange }: { mode: NoteMode; onChange: (mode: NoteMode) => void }) {
  return <div className="view-toggle" role="group" aria-label="How notes are shown">
    {NOTE_MODES.map(({ value, label }) => <button key={value} type="button" className={mode === value ? 'active' : undefined}
      aria-pressed={mode === value} onClick={() => onChange(value)}>{label}</button>)}
  </div>;
}

export function NotesBlock({ notes, controls, previous, levelsKnown = true, surface, readOnly, flight }: {
  notes: readonly WarningNote[];
  controls?: WarningAckControls;
  previous?: PreviousNotes;
  levelsKnown?: boolean;
  surface: 'design' | 'fly' | 'results';
  readOnly?: boolean;
  /** The flight shown: another one starts with the mute panel and the folds closed. */
  flight?: string;
}) {
  const { prefs, editPrefs } = usePrefs();
  const [panelOpen, setPanelOpen] = useState(false);
  const [focusRequest, setFocusRequest] = useState<{ block: NoteTier | 'rail-fit' }>();
  const panelId = useId();
  const disclosure = useRef<HTMLButtonElement>(null);
  const header = useRef<HTMLDivElement>(null);
  const container = useRef<HTMLDivElement>(null);
  /** The focus was last in these notes and has not left them by itself. */
  const focusInside = useRef(false);
  const mode = prefs.noteMode;
  // An imported flight has no mute controls, so nothing folds there with no way back.
  const mutes = readOnly ? [] : prefs.mutedNotes;
  const design = surface === 'design';
  const results = surface === 'results';
  const ordered = notes.map((note, position) => ({ ...note, position }));
  const { folds } = arrangeNotes(ordered, { mode, mutes, acks: controls?.acks, previous, levelsKnown });
  const controlsShown = notes.length >= 2 || (notes.length === 1 && mode !== 'full');
  const [panelFor, setPanelFor] = useState(flight);
  if (panelFor !== flight) {
    setPanelFor(flight);
    setPanelOpen(false);
    setFocusRequest(undefined);
  } else if (panelOpen && !controlsShown) setPanelOpen(false);
  useLayoutEffect(() => {
    if (!focusInside.current || container.current?.contains(document.activeElement)) return;
    // An update, such as an undo or a new flight, took away the control that had the focus.
    focusInside.current = false;
    if (document.activeElement !== document.body) return;
    // The reader may have scrolled on since, so the page stays where it is.
    (header.current ?? container.current?.closest<HTMLElement>('[tabindex]'))?.focus({ preventScroll: true });
  });
  const reasons = new Map<number, FoldReason>();
  for (const reason of FOLD_REASONS) {
    for (const tier of TIERS) for (const note of folds[reason][tier]) reasons.set(note.position, reason);
  }
  const eligible = controls?.onAcknowledgeAll && !design ? ordered.flatMap(note => {
    const fold = reasons.get(note.position);
    return canAcknowledgeNote(note, levelsKnown) && note.ack && fold !== 'muted' && fold !== 'acknowledged'
      && controls.canAcknowledge?.(note.ack) !== false ? [note.ack] : [];
  }) : [];
  const muteTypes = new Map<NoteType, { tier: NoteTier; count: number }>();
  if (panelOpen) for (const note of notes) {
    const { type, tier } = note;
    if (!type || !canMuteNote(note) || (!levelsKnown && note.kind === 'comment')) continue;
    const entry = muteTypes.get(type);
    muteTypes.set(type, {
      count: (entry?.count ?? 0) + 1,
      tier: entry && NOTE_TIER_RANK[entry.tier] > NOTE_TIER_RANK[tier] ? entry.tier : tier,
    });
  }
  const blockOf = (note: WarningNote) => note.railFit ? 'rail-fit' : note.tier;
  const setMode = (noteMode: NoteMode) => {
    // With one note, Full takes this row away with the focused button.
    const lone = notes.length === 1 && noteMode === 'full' ? notes[0] : undefined;
    if (lone && header.current?.contains(document.activeElement)) setFocusRequest({ block: blockOf(lone) });
    editPrefs(latest => ({ ...latest, noteMode }));
  };
  const setMute = (type: NoteType, tier?: NoteTier) => editPrefs(latest => ({
    ...latest, mutedNotes: [...latest.mutedNotes.filter(mute => mute.type !== type), ...(tier ? [{ type, tier }] : [])],
  }));
  const closePanel = () => {
    setPanelOpen(false);
    disclosure.current?.focus();
  };
  const finishTip = (compact: boolean) => {
    header.current?.focus();
    editPrefs(latest => ({ ...latest, noteHintSeen: true, noteMode: compact ? 'compact' : latest.noteMode }));
  };
  const noteBlock = (block: NoteTier | 'rail-fit') => {
    const railFit = block === 'rail-fit';
    // A new flight starts with its folds closed, and never reuses a button for another note.
    return <WarningNotes key={`${flight ?? ''} ${block}`} tier={railFit ? 'information' : block} heading={railFit ? RAIL_FIT : undefined}
      notes={ordered.filter(note => blockOf(note) === block).map((note, index) => ({
        note, index, fold: reasons.get(note.position), eligible: canAcknowledgeNote(note, levelsKnown),
      }))} controls={railFit ? undefined : controls}
      className={railFit ? 'file-note rail-fit-findings' : design ? 'file-note' : results ? 'flight-notes' : undefined}
      line={design ? 'div' : 'p'} lineMargin={results} unmute={readOnly ? undefined : (type, keepFocus) => {
        if (keepFocus) setFocusRequest({ block });
        setMute(type);
      }}
      focusRequest={focusRequest?.block === block ? focusRequest : undefined} />;
  };
  const content = <>
    {controlsShown && <div className="notes-controls" onKeyDown={event => {
      if (event.key !== 'Escape' || !panelOpen) return;
      event.stopPropagation();
      closePanel();
    }}>
      <div className="notes-header" ref={header} tabIndex={-1} role="group" aria-label="Notes">
        <span>Notes:</span>
        <NoteModeToggle mode={mode} onChange={setMode} />
        {eligible.length >= 2 && <button type="button" className="finish-all-btn" onClick={() => {
          header.current?.focus();
          controls?.onAcknowledgeAll?.(eligible);
        }}>Acknowledge all ({eligible.length})</button>}
        {!readOnly && <button type="button" className="finish-all-btn" ref={disclosure}
          aria-expanded={panelOpen} aria-controls={panelOpen ? panelId : undefined}
          onClick={() => { if (panelOpen) closePanel(); else setPanelOpen(true); }}>Mute note types…</button>}
      </div>
      {!readOnly && panelOpen && <div className="notes-mute-panel" id={panelId}>
        <p>Muting folds a type of note on every design. It is still counted, and it shows again if it reaches a higher level, such as a Caution that becomes a Danger. A worse number at the same level stays folded.</p>
        {notes.some(isProtectedDanger) ? <p>Safety-critical dangers can&apos;t be muted.</p>
          : !muteTypes.size && <p>None of these notes can be muted.</p>}
        {muteTypes.size > 0 && <ul>{[...muteTypes].map(([type, { tier, count }]) => {
          const label = NOTE_TYPES[type].label;
          const checked = mutes.some(mute => mute.type === type && NOTE_TIER_RANK[mute.tier] >= NOTE_TIER_RANK[tier]);
          return <li key={type}><span>{label} ({count})</span>
            <label><input type="checkbox" checked={checked} aria-label={`Mute ${label}`} onChange={event =>
              setMute(type, event.currentTarget.checked ? tier : undefined)} /> Mute</label>
          </li>;
        })}</ul>}
      </div>}
    </div>}
    {results && !readOnly && notes.length > 6 && mode === 'full' && !prefs.noteHintSeen && <div className="notes-tip">
      <span>Many notes? Try Compact: it keeps Dangers in full, folds the rest into counts, and shows what is new after each flight.</span>
      <button type="button" className="finish-all-btn" onClick={() => finishTip(true)}>Try Compact</button>
      <button type="button" className="finish-all-btn" onClick={() => finishTip(false)}>No thanks</button>
    </div>}
    {design ? <>
      {TIERS.map(tier => <div key={tier} className={`design-notes-${tier}`} role={tier === 'information' ? 'status' : 'alert'}>
        {noteBlock(tier)}
      </div>)}
      <div className="rail-fit-alert" role="status">{noteBlock('rail-fit')}</div>
    </> : TIERS.map(noteBlock)}
  </>;
  return <div {...(design ? { id: 'design-notes', tabIndex: -1 } : { style: { display: 'contents' } })}
    ref={container} onFocus={() => { focusInside.current = true; }}
    onBlur={event => { if (document.activeElement !== event.target) focusInside.current = false; }}>{content}</div>;
}

function isProtectedDanger(note: WarningNote) {
  return note.tier === 'danger' && (note.high || noteClass(note.type) !== 'advice');
}

function canAcknowledgeNote(note: WarningNote, levelsKnown: boolean) {
  return !note.high && !isProtectedDanger(note) && (levelsKnown || note.kind !== 'comment');
}
