import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { FlightNote } from '../services/flightNotes.js';
import { NOTE_TYPES, type NoteType } from '../services/noteTypes.js';
import type { AckKey } from '../services/warningAck.js';
import { Note, type NoteTier } from './Note.js';

export interface WarningAckControls {
  acks: readonly AckKey[];
  onChange: (key: AckKey, acknowledge: boolean) => void;
  canAcknowledge?: (key: AckKey) => boolean;
  onAcknowledgeAll?: (keys: readonly AckKey[]) => void;
}

export interface WarningNote extends FlightNote {
  label: string;
  content: ReactNode;
  className?: string;
  /** Listed in the Design tab's rail-fit block instead of its tier's. */
  railFit?: boolean;
}

export type FoldReason = 'tier' | 'unchanged' | 'acknowledged' | 'muted';
export interface TierNote {
  note: WarningNote;
  index: number;
  fold?: FoldReason;
  eligible: boolean;
}

const FOLD_ORDER: readonly FoldReason[] = ['tier', 'unchanged', 'acknowledged', 'muted'];

export function WarningNotes({ tier, notes, controls, className, line = 'p', lineMargin, heading, unmute, focusRequest }: {
  tier: NoteTier;
  notes: readonly TierNote[];
  controls?: WarningAckControls;
  className?: string;
  line?: 'div' | 'p';
  lineMargin?: boolean;
  /** Text above the notes, which are then a list. */
  heading?: ReactNode;
  unmute?: (type: NoteType, keepFocus: boolean) => void;
  focusRequest?: object;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const focus = useRef<number | 'show' | null>(null);
  const handledRequest = useRef(focusRequest);
  const focusable = !!controls || !!focusRequest || notes.some(({ fold }) => fold === 'muted' && unmute);
  useLayoutEffect(() => {
    const requested = focusRequest !== handledRequest.current;
    handledRequest.current = focusRequest;
    const target = focus.current ?? (requested && focusRequest ? 'show' : null);
    focus.current = null;
    if (target !== null) {
      const container = document.getElementById(id);
      const button = target === 'show' ? null : container?.querySelector<HTMLElement>(`[data-ack-index="${target}"]`);
      const visibleButton = button?.closest('details:not([open])') ? null : button;
      (visibleButton ?? container?.querySelector('summary') ?? container)?.focus();
    }
  });
  if (!notes.length) return null;
  const shown: ReactNode[] = [];
  const folded: ReactNode[] = [];
  const counts = { tier: 0, unchanged: 0, acknowledged: 0, muted: 0 };
  const Line = heading ? 'li' : line;
  const rows = (items: ReactNode[]) => heading ? <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{items}</ul> : items;
  notes.forEach(({ note, index, fold, eligible }) => {
    const key = note.ack;
    const acknowledged = fold === 'acknowledged';
    const action = acknowledged ? 'Un-acknowledge' : 'Acknowledge';
    const type = fold === 'muted' ? note.type : undefined;
    const row = <Line key={index} className={note.className} style={lineMargin ? { margin: '2px 0 0' } : undefined}>
      {note.content}
      {controls && key && (acknowledged || (eligible && controls.canAcknowledge?.(key) !== false)) && <> <button type="button" className="finish-all-btn" data-ack-index={index}
        aria-label={`${action}: ${note.label}`}
        onClick={event => {
          if (document.activeElement === event.currentTarget) focus.current = acknowledged ? index : 'show';
          controls.onChange(key, !acknowledged);
        }}>{action}</button></>}
      {type && unmute && <> <button type="button" className="finish-all-btn"
        aria-label={`Unmute this type: ${NOTE_TYPES[type].label}`}
        onClick={event => unmute(type, document.activeElement === event.currentTarget)}>Unmute this type</button></>}
    </Line>;
    if (fold) counts[fold]++;
    (fold ? folded : shown).push(row);
  });
  const information = tier === 'information';
  // The reader acknowledged or muted every note here: the count stays, the level's label and frame go (@atestani).
  const settled = !information && !shown.length && !counts.tier && !counts.unchanged;
  const summary = FOLD_ORDER.filter(reason => counts[reason]).map((reason, i) => {
    const count = counts[reason];
    const words: string[] = reason === 'tier' ? [] : [reason];
    // A block without a label says in its first count what it counts.
    if (reason === 'tier' || ((information || settled) && i === 0)) words.push(`${information ? 'note' : tier}${count === 1 ? '' : 's'}`);
    return [count, ...words].join(' ');
  }).join(', ');
  return <Note tier={settled ? 'information' : tier} id={focusable ? id : undefined} tabIndex={focusable ? -1 : undefined}
    className={settled ? `${className ?? ''} notes-settled` : className}>
    {heading}
    {!!shown.length && rows(shown)}
    {!!folded.length && <details open={open} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>{summary} — {open ? 'Hide' : 'Show'}</summary>
      {rows(folded)}
    </details>}
  </Note>;
}
