import { recordedSafetyLimits } from './safetyLimits.js';
import type { UnitSelection } from '../prefs/units.js';
import { commentAcksAlign, commentsOf, withoutUnavailableSafetyComments, type SimRun } from './simReport.js';
import { formatWarning, warningAckOf } from './simWarnings.js';
import { isAcknowledged, validAckKey, type AckKey } from './warningAck.js';

const dangerAckTypes = new Set(['landing-rate', 'drogue-descent', 'opening-speed']);

export function flightNotes(run: SimRun, units: UnitSelection) {
  const warningAcks = Array.isArray(run.simWarningAcks) && run.simWarningAcks.length === run.simWarnings?.length
    ? run.simWarningAcks : undefined;
  const safety = recordedSafetyLimits(run.safetyLimits);
  const available = withoutUnavailableSafetyComments(run);
  const commentAcks = commentAcksAlign(available) ? available.commentAcks : undefined;
  return {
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
      return { ...shown, ack: matches ? key : undefined };
    }),
    comments: commentsOf(available).map((note, i) => {
      const ack = commentAcks?.[i];
      return { ...note, ack: note.level !== 'warning' || (ack && dangerAckTypes.has(ack.type)) ? ack : undefined };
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
