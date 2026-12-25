import type { UnitSelection } from '../prefs/units.js';
import { flightNotes, type FlightNote } from './flightNotes.js';
import { canMuteNote, noteClass, NOTE_TIER_RANK, NOTE_TYPES, type NoteMode, type NoteMute } from './noteTypes.js';
import { recordedSafetyLimits, SAFETY_LIMIT_KEYS } from './safetyLimits.js';
import { listAnd, type SimRun } from './simReport.js';
import { isAcknowledged, type AckKey } from './warningAck.js';

type Fold = 'tier' | 'unchanged' | 'muted' | 'acknowledged';
export interface PreviousNotes {
  notes: readonly Pick<FlightNote, 'tier' | 'text' | 'ack'>[];
  /** A safety limit differs between the two flights: a note that reads differently is then new, whatever its number. */
  limitsChanged?: boolean;
}

interface NotePolicy {
  mode: NoteMode;
  mutes: readonly NoteMute[];
  acks?: readonly AckKey[];
  previous?: PreviousNotes;
  levelsKnown: boolean;
}

function unchangedNotes(notes: readonly FlightNote[], previous: PreviousNotes): Set<number> {
  const remaining = [...previous.notes];
  const unchanged = new Set<number>();
  // The same words can hide a worse number behind rounding, or another part behind the same name.
  const notWorse = (entry: PreviousNotes['notes'][number], note: FlightNote) =>
    entry.ack && note.ack ? isAcknowledged([entry.ack], note.ack) : !entry.ack && !note.ack;
  // Protected, acknowledged and muted notes also use up their previous matches, so another copy counts as new.
  notes.forEach((note, index) => {
    const match = remaining.findIndex(entry => entry.tier === note.tier && entry.text === note.text && notWorse(entry, note));
    if (match === -1) return;
    remaining.splice(match, 1);
    unchanged.add(index);
  });
  if (previous.limitsChanged) return unchanged;
  notes.forEach((note, index) => {
    if (unchanged.has(index) || !note.ack) return;
    const match = remaining.findIndex(entry => entry.ack && isAcknowledged([entry.ack], note.ack));
    if (match === -1) return;
    remaining.splice(match, 1);
    unchanged.add(index);
  });
  return unchanged;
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
  const unchanged = mode === 'compact' && previous ? unchangedNotes(notes, previous) : undefined;

  for (const [index, note] of notes.entries()) {
    const { tier } = note;
    const danger = tier === 'danger';
    const protectedNote = note.high || (danger && noteClass(note.type) !== 'advice');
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
    } else if (!danger && unchanged?.has(index)) {
      folds.unchanged[tier].push(note);
    } else {
      shown.push(note);
    }
  }
  return { shown, folds };
}

export function previousFlightOf(run: SimRun, history: readonly SimRun[]): SimRun | undefined {
  const design = run.warningAckDesignId;
  if (typeof design !== 'string' || !design || !Number.isFinite(run.when) || run.importedSummary) return undefined;

  let previous: SimRun | undefined;
  for (const candidate of history) {
    if (candidate.id !== run.id && candidate.warningAckDesignId === design && !candidate.batch && !candidate.importedSummary
      && Number.isFinite(candidate.when) && candidate.when < run.when && (!previous || candidate.when > previous.when)) {
      previous = candidate;
    }
  }
  return previous;
}

export function previousNotes(run: SimRun, units: UnitSelection, current: Pick<SimRun, 'safetyLimits'>): PreviousNotes {
  const { warnings, comments, levelsKnown } = flightNotes(run, units);
  const priorLimits = recordedSafetyLimits(run.safetyLimits);
  const currentLimits = recordedSafetyLimits(current.safetyLimits);
  const comparableComments = levelsKnown ? comments.filter(note => note.tier !== 'danger' || comparableDanger(note)) : [];
  return {
    notes: [...warnings, ...comparableComments],
    limitsChanged: SAFETY_LIMIT_KEYS.some(key => priorLimits[key] !== currentLimits[key]),
  };
}

function comparableDanger(note: FlightNote): boolean {
  return note.tier === 'danger' && note.type !== undefined
    && (noteClass(note.type) === 'hard' || note.ack?.value !== undefined);
}

function countPhrase(count: number, singular: string, plural = singular): string[] {
  return count ? [`${count} ${count === 1 ? singular : plural}`] : [];
}

export function flightDangerAlert(
  run: SimRun, units: UnitSelection, acks: readonly AckKey[], mutes: readonly NoteMute[], previous?: SimRun,
): string {
  const { warnings, comments, levelsKnown } = flightNotes(run, units);
  const notes = [...warnings, ...comments];
  if (!notes.length) return '';

  const { shown, folds } = arrangeNotes(notes, { mode: 'full', acks, mutes, levelsKnown });
  const matchesPrevious = previous && unchangedNotes(notes, previousNotes(previous, units, run));
  const visible = new Set(shown);
  const labels: string[] = [];
  let newDangers = 0;
  const further = new Map<string, number>();
  let unnamed = 0;
  let unchanged = 0;
  let cautions = 0;
  let information = 0;
  for (const [index, note] of notes.entries()) {
    if (!visible.has(note)) continue;
    const repeated = !!matchesPrevious?.has(index);
    // A HIGH simulator warning is named too, whatever its tier: it is never folded either.
    if (note.tier === 'danger' ? !(repeated && comparableDanger(note)) : note.high && !repeated) {
      // The first new Danger in full, every further one by its short name: which
      // checks failed must be heard, not only how many.
      if (note.tier === 'danger' && ++newDangers > 1) {
        const name = note.kind === 'warning' ? note.label : note.type && NOTE_TYPES[note.type].label;
        if (name) {
          const short = name.trimEnd().replace(/[.!?]$/, '');
          further.set(short, (further.get(short) ?? 0) + 1);
        } else unnamed++;
        continue;
      }
      const label = (note.tier !== 'danger' && note.kind === 'warning' ? note.label : note.text).trimEnd();
      labels.push(/[.!?]$/.test(label) ? label : `${label}.`);
    } else if (note.tier === 'danger') unchanged++;
    else if (note.tier === 'caution') cautions++;
    else information++;
  }
  const counts = listAnd([
    ...countPhrase(unchanged, 'unchanged danger', 'unchanged dangers'),
    ...countPhrase(cautions, 'caution', 'cautions'),
    ...countPhrase(information, 'note', 'notes'),
  ]);
  const names = further.size ? `: ${[...Array.from(further, ([name, count]) => count > 1 ? `${name} (${count})` : name),
    ...countPhrase(unnamed, 'other')].join(', ')}` : '';
  const folded = [
    ...countPhrase(Object.values(folds.acknowledged).flat().length, 'acknowledged'),
    ...countPhrase(Object.values(folds.muted).flat().length, 'muted'),
  ];
  return [
    ...(labels.length ? labels : ['No new dangers.']),
    ...countPhrase(Math.max(0, newDangers - 1), `more danger${names}.`, `more dangers${names}.`),
    ...(counts ? [`${labels.length ? 'Also ' : ''}${counts}.`] : []),
    ...(folded.length ? [`${folded.join(', ')}.`] : []),
  ].join(' ');
}
