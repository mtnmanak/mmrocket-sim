import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { isAcknowledged, type AckKey } from '../services/warningAck.js';
import { Note, type NoteTier } from './Note.js';

export interface WarningAckControls {
  acks: readonly AckKey[];
  onChange: (key: AckKey, acknowledge: boolean) => void;
  canAcknowledge?: (key: AckKey) => boolean;
}

export interface WarningNote {
  label: string;
  content: ReactNode;
  ack?: AckKey | null;
  className?: string;
}

export function WarningNotes({ tier, notes, controls, className, line = 'p', lineMargin }: {
  tier: NoteTier;
  notes: readonly WarningNote[];
  controls?: WarningAckControls;
  className?: string;
  line?: 'div' | 'p';
  lineMargin?: boolean;
}) {
  const id = useId();
  const focus = useRef<number | 'show' | null>(null);
  useLayoutEffect(() => {
    const target = focus.current;
    focus.current = null;
    if (target !== null) {
      const container = document.getElementById(id);
      const button = target === 'show' ? null : container?.querySelector<HTMLElement>(`[data-ack-index="${target}"]`);
      (button ?? container?.querySelector('summary') ?? container)?.focus();
    }
  });
  if (!notes.length) return null;
  const shown: ReactNode[] = [];
  const folded: ReactNode[] = [];
  const Line = line;
  notes.forEach((note, index) => {
    const key = note.ack;
    const hidden = !!controls && isAcknowledged(controls.acks, key);
    const action = hidden ? 'Un-acknowledge' : 'Acknowledge';
    const row = <Line key={index} className={note.className} style={lineMargin ? { margin: '2px 0 0' } : undefined}>
      {note.content}
      {controls && key && (hidden || controls.canAcknowledge?.(key) !== false) && <> <button type="button" className="finish-all-btn" data-ack-index={index}
        aria-label={`${action}: ${note.label}`}
        onClick={event => {
          if (document.activeElement === event.currentTarget) focus.current = hidden ? index : 'show';
          controls.onChange(key, !hidden);
        }}>{action}</button></>}
    </Line>;
    (hidden ? folded : shown).push(row);
  });
  return <Note tier={tier} id={controls ? id : undefined} tabIndex={controls ? -1 : undefined} className={className}>
    {shown}
    {!!folded.length && <details>
      <summary>{folded.length} acknowledged — Show</summary>
      {folded}
    </details>}
  </Note>;
}
