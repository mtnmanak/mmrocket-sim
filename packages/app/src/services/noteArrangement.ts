import type { UnitSelection } from '../prefs/units.js';
import { flightNotes, type FlightNote } from './flightNotes.js';
import { canMuteNote, knownNoteType, noteClass, NOTE_TIER_RANK, type NoteMode, type NoteMute } from './noteTypes.js';
import type { SimRun } from './simReport.js';
import { isAcknowledged, type AckKey } from './warningAck.js';

type Fold = 'tier' | 'unchanged' | 'muted' | 'acknowledged';
export interface PreviousNotes {
  notes: readonly Pick<FlightNote, 'tier' | 'text'>[];
  keys: readonly AckKey[];
}

interface NotePolicy {
  mode: NoteMode;
  mutes: readonly NoteMute[];
  acks?: readonly AckKey[];
  previous?: PreviousNotes;
  levelsKnown: boolean;
}

export function arrangeNotes<T extends FlightNote>(
  notes: readonly T[], { mode, mutes, acks, previous, levelsKnown }: NotePolicy,
) {
  const shown: T[] = [];
  const folds: Record<Fold, Record<FlightNote['tier'], T[]>> = {
    tier: { danger: [], caution: [], information: [] },
    unchanged: { danger: [], caution: [], information: [] },
    muted: { danger: [], caution: [], information: [] },
    acknowledged: { danger: [], caution: [], information: [] },
  };
  const counts = new Map<string, number>();
  const textKey = (note: Pick<FlightNote, 'tier' | 'text'>) => JSON.stringify([note.tier, note.text]);
  if (mode === 'compact') for (const note of previous?.notes ?? []) {
    const key = textKey(note);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  for (const note of notes) {
    const { tier } = note;
    const danger = tier === 'danger';
    const protectedNote = note.high || (danger && (!knownNoteType(note.type) || noteClass(note.type) === 'hard'));
    const key = mode === 'compact' && previous && !danger ? textKey(note) : undefined;
    const count = key === undefined ? 0 : counts.get(key) ?? 0;
    if (key !== undefined && count > 0) counts.set(key, count - 1);
    if (protectedNote) {
      (mode === 'summary' && danger ? folds.tier.danger : shown).push(note);
    } else if (!levelsKnown && note.kind === 'comment') {
      shown.push(note);
    } else if (acks && isAcknowledged(acks, note.ack)) {
      folds.acknowledged[tier].push(note);
    } else if (canMuteNote(note) && mutes.some(mute => mute.type === note.type && NOTE_TIER_RANK[mute.tier] >= NOTE_TIER_RANK[tier])) {
      folds.muted[tier].push(note);
    } else if (mode === 'summary' || (mode === 'compact' && !danger && !previous)) {
      folds.tier[tier].push(note);
    } else if (mode === 'compact' && !danger && previous && (count > 0 || isAcknowledged(previous.keys, note.ack))) {
      folds.unchanged[tier].push(note);
    } else {
      shown.push(note);
    }
  }
  return { shown, folds };
}

export function previousFlightOf(run: SimRun, history: readonly SimRun[]): SimRun | undefined {
  const design = run.warningAckDesignId;
  if (design === undefined || !history.some(candidate => candidate.id === run.id)) return undefined;
  return history.find(candidate => candidate.id !== run.id && candidate.when < run.when
    && candidate.warningAckDesignId === design && !candidate.batch && !candidate.importedSummary);
}

export function previousNotes(run: SimRun, units: UnitSelection): PreviousNotes {
  const { warnings, comments } = flightNotes(run, units);
  const notes = [...warnings, ...comments];
  return { notes, keys: notes.flatMap(note => note.ack ? [note.ack] : []) };
}
