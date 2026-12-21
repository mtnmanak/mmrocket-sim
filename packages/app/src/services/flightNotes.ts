import { knownNoteType, type NoteType } from './noteTypes.js';
import type { NoteTier } from '../components/Note.js';
import { recordedSafetyLimits } from './safetyLimits.js';
import type { UnitSelection } from '../prefs/units.js';
import { commentAcksAlign, commentLevelsAlign, commentTypesOf, commentsOf, type CommentLevel, withoutUnavailableSafetyComments, type SimRun } from './simReport.js';
import { formatWarning, warningAckOf } from './simWarnings.js';
import { isAcknowledged, validAckKey, type AckKey } from './warningAck.js';

export interface FlightNote {
  kind: 'warning' | 'comment';
  type: NoteType | undefined;
  tier: NoteTier;
  high: boolean;
  text: string;
  ack?: AckKey | null;
}

const COMMENT_TIERS: Record<CommentLevel, NoteTier> = { info: 'information', caution: 'caution', warning: 'danger' };

const dangerAckTypes = new Set(['landing-rate', 'drogue-descent', 'opening-speed']);

export function flightNotes(run: SimRun, units: UnitSelection) {
  const warningAcks = Array.isArray(run.simWarningAcks) && run.simWarningAcks.length === run.simWarnings?.length
    ? run.simWarningAcks : undefined;
  const safety = recordedSafetyLimits(run.safetyLimits);
  const available = withoutUnavailableSafetyComments(run);
  const commentAcks = commentAcksAlign(available) ? available.commentAcks : undefined;
  const types = commentTypesOf(available);
  return {
    levelsKnown: Array.isArray(run.commentLevels) && commentLevelsAlign(run)
      && run.commentLevels.every(level => Object.hasOwn(COMMENT_TIERS, level)),
    warnings: (run.simWarnings ?? []).map((warning, i) => {
      const shown = formatWarning(warning, units, safety);
      const key = warningAcks?.[i];
      const evidence = warningAckOf(warning);
      const matches = validAckKey(key) && evidence && key.type === evidence.type && key.value === evidence.value
        && key.subject.length === evidence.subject.length && key.subject.every(([kind, value, role], j) => {
          const [sourceKind, sourceValue] = evidence.subject[j]!;
          return role === undefined && (kind === sourceKind ? value === sourceValue
            : kind === 'id' && key.sourceNames?.[j] === sourceValue);
        });
      return {
        ...shown,
        kind: 'warning' as const,
        type: knownNoteType(warning.key),
        text: shown.detail ? shown.label + ' — ' + shown.detail : shown.label,
        ack: matches ? key : undefined,
      };
    }),
    comments: commentsOf(available).map((note, i) => {
      const ack = commentAcks?.[i];
      return {
        ...note, kind: 'comment' as const, type: types?.[i] ?? undefined, tier: COMMENT_TIERS[note.level] ?? 'information', high: false,
        ack: note.level !== 'warning' || (ack && dangerAckTypes.has(ack.type)) ? ack : undefined,
      };
    }),
  };
}

export function flightDangerAlert(run: SimRun, units: UnitSelection, acks: readonly AckKey[]): string {
  const { warnings, comments } = flightNotes(run, units);
  const announced = [
    ...warnings.filter(w => w.high || w.tier !== 'information').map(w => ({ text: w.label, ack: w.ack })),
    ...comments.filter(c => c.level === 'warning'),
  ];
  const visible = announced.filter(note => !isAcknowledged(acks, note.ack));
  const hidden = announced.length - visible.length;
  return [...visible.map(note => note.text), ...(hidden ? [`${hidden} acknowledged`] : [])].join(' ');
}
