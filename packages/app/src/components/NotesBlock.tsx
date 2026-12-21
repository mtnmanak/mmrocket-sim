import { useId, useRef, useState, type ReactNode } from 'react';
import { usePrefs } from '../prefs/PrefsContext.js';
import { arrangeNotes, type PreviousNotes } from '../services/noteArrangement.js';
import { canMuteNote, noteClass, NOTE_TIER_RANK, NOTE_TYPES, type NoteMode, type NoteType } from '../services/noteTypes.js';
import type { NoteTier } from './Note.js';
import { WarningNotes, type FoldReason, type WarningAckControls, type WarningNote } from './WarningNotes.js';

export const NOTE_MODES = [
  { value: 'full', label: 'Full', description: 'Shows the full text of notes, with acknowledged and muted notes folded.' },
  { value: 'compact', label: 'Compact', description: 'Folds Cautions and Information that haven’t changed since the previous flight. With no previous flight, folds both tiers.' },
  { value: 'summary', label: 'Summary', description: 'Shows counts by tier, including a Danger count.' },
] as const;

const TIERS = ['danger', 'caution', 'information'] as const;
const FOLD_REASONS: readonly FoldReason[] = ['tier', 'unchanged', 'acknowledged', 'muted'];

export function NoteModeToggle({ mode, onChange }: { mode: NoteMode; onChange: (mode: NoteMode) => void }) {
  return <div className="view-toggle" role="group" aria-label="How notes are shown">
    {NOTE_MODES.map(({ value, label }) => <button key={value} type="button" className={mode === value ? 'active' : undefined}
      aria-pressed={mode === value} onClick={() => onChange(value)}>{label}</button>)}
  </div>;
}

export function NotesBlock({ notes, controls, previous, levelsKnown = true, surface, readOnly, children }: {
  notes: readonly WarningNote[];
  controls?: WarningAckControls;
  previous?: PreviousNotes;
  levelsKnown?: boolean;
  surface: 'design' | 'fly' | 'results';
  readOnly?: boolean;
  children?: ReactNode;
}) {
  const { prefs, editPrefs } = usePrefs();
  const [panelOpen, setPanelOpen] = useState(false);
  const [focusRequest, setFocusRequest] = useState<{ tier: NoteTier }>();
  const panelId = useId();
  const disclosure = useRef<HTMLButtonElement>(null);
  const header = useRef<HTMLDivElement>(null);
  const mode = prefs.noteMode;
  const mutes = prefs.mutedNotes;
  const design = surface === 'design';
  const results = surface === 'results';
  const ordered = notes.map((note, position) => ({ ...note, position }));
  const { folds } = arrangeNotes(ordered, { mode, mutes, acks: controls?.acks, previous, levelsKnown });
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
    if (!type || !canMuteNote(note)) continue;
    const entry = muteTypes.get(type);
    muteTypes.set(type, {
      count: (entry?.count ?? 0) + 1,
      tier: entry && NOTE_TIER_RANK[entry.tier] > NOTE_TIER_RANK[tier] ? entry.tier : tier,
    });
  }
  const setMode = (noteMode: NoteMode) => editPrefs(latest => ({ ...latest, noteMode }));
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
  const content = <>
    {(notes.length >= 2 || (notes.length === 1 && mode !== 'full')) && <div className="notes-controls"
      onKeyDown={event => {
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
        <p>A muted type is folded on every design and still counted. If a note of that type gets more serious than it is now, it shows again.</p>
        {notes.some(isProtectedDanger) && <p>Safety-critical dangers can&apos;t be muted.</p>}
        {muteTypes.size > 0 && <ul>{[...muteTypes].map(([type, { tier, count }]) => {
          const label = NOTE_TYPES[type].label;
          const checked = mutes.some(mute => mute.type === type && NOTE_TIER_RANK[mute.tier] >= NOTE_TIER_RANK[tier]);
          return <li key={type}><span>{label} ({count})</span>
            <label><input type="checkbox" checked={checked} aria-label={`Mute ${label}`} onChange={event => {
              if (document.activeElement === event.currentTarget) setFocusRequest({ tier });
              setMute(type, event.currentTarget.checked ? tier : undefined);
            }} /> Mute</label>
          </li>;
        })}</ul>}
      </div>}
    </div>}
    {results && !readOnly && notes.length > 6 && mode === 'full' && !prefs.noteHintSeen && <div className="notes-tip">
      <span role="status">Many notes? Try Compact: it folds the ones that haven&apos;t changed since your last flight.</span>
      <button type="button" className="finish-all-btn" onClick={() => finishTip(true)}>Try Compact</button>
      <button type="button" className="finish-all-btn" onClick={() => finishTip(false)}>No thanks</button>
    </div>}
    {TIERS.map(tier => {
      const tierNotes = ordered.filter(note => note.tier === tier).map((note, index) => ({
        note, index, fold: reasons.get(note.position), eligible: canAcknowledgeNote(note, levelsKnown),
      }));
      const block = <WarningNotes key={tier} tier={tier} notes={tierNotes} controls={controls}
        className={design ? 'file-note' : results ? 'flight-notes' : undefined} line={design ? 'div' : 'p'}
        lineMargin={results} unmute={readOnly ? undefined : (type, keepFocus) => {
          if (keepFocus) setFocusRequest({ tier });
          setMute(type);
        }}
        focusRequest={focusRequest?.tier === tier ? focusRequest : undefined} />;
      return design ? <div key={tier} className={`design-notes-${tier}`} role={tier === 'information' ? 'status' : 'alert'}>
        {block}
      </div> : block;
    })}
  </>;
  return design ? <div id="design-notes" tabIndex={-1}>{content}{children}</div> : content;
}

function isProtectedDanger(note: WarningNote) {
  return note.tier === 'danger' && (note.high || !note.type || noteClass(note.type) === 'hard');
}

function canAcknowledgeNote(note: WarningNote, levelsKnown: boolean) {
  return !note.high && !isProtectedDanger(note) && (levelsKnown || note.kind !== 'comment');
}
