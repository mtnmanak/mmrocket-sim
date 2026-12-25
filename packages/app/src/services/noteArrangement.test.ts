import { describe, expect, it } from 'vitest';
import { INITIAL_UNITS } from '../prefs/units.js';
import { flightNotes, type FlightNote } from './flightNotes.js';
import { arrangeNotes, flightDangerAlert, previousFlightOf, previousNotes } from './noteArrangement.js';
import { NOTE_TYPES, type NoteMode, type NoteMute, type NoteType } from './noteTypes.js';
import { DEFAULT_SAFETY_LIMITS } from './safetyLimits.js';
import type { CommentLevel, SimRun } from './simReport.js';
import { isAcknowledged, type AckKey } from './warningAck.js';

const key: AckKey = { type: 'opening-speed', subject: [['id', 'c5']], value: 25, tier: 'caution' };
const note = (patch: Partial<FlightNote> = {}): FlightNote => ({
  kind: 'comment', type: 'opening-speed', tier: 'caution', high: false, text: 'Opening fast', ack: key, ...patch,
});
const modes = ['full', 'compact', 'summary'] as const;
const mute: NoteMute = { type: 'opening-speed', tier: 'caution' };
const caution = note();
const danger = note({ tier: 'danger', ack: { ...key, tier: 'danger' } });
const hard = note({ tier: 'danger', type: 'rod-exit-low' });
const unknown = note({ tier: 'danger', type: undefined });
const high = note({ kind: 'warning', high: true, tier: 'information' });
const previous = { notes: [caution] };
const defaults = { mode: 'full', levelsKnown: true, mutes: [] } as const;

function bucket(note: FlightNote, result: ReturnType<typeof arrangeNotes>): string {
  return result.shown.includes(note) ? 'shown'
    : (Object.entries(result.folds).find(([, tiers]) => tiers[note.tier].includes(note))?.[0] ?? 'missing');
}

describe('note arrangement precedence', () => {
  it.each<{ name: string; entry: FlightNote; options: Partial<Parameters<typeof arrangeNotes>[1]>; expected: string }>([
    { name: 'hard Danger takes priority over other folds', entry: hard, options: { mode: 'compact', acks: [key], previous }, expected: 'shown' },
    { name: 'hard Danger enters the Summary Danger count', entry: hard, options: { mode: 'summary', acks: [key] }, expected: 'tier' },
    { name: 'unknown Danger stays open in Compact', entry: unknown, options: { mode: 'compact', acks: [key] }, expected: 'shown' },
    { name: 'unknown Danger enters the Summary Danger count', entry: unknown, options: { mode: 'summary', acks: [key] }, expected: 'tier' },
    { name: 'HIGH Danger enters the Summary Danger count', entry: note({ kind: 'warning', high: true, tier: 'danger' }), options: { mode: 'summary' }, expected: 'tier' },
    { name: 'HIGH Information stays open in Summary', entry: high, options: { mode: 'summary', acks: [key], mutes: [mute] }, expected: 'shown' },
    { name: 'unknown comment levels take priority over acknowledgement', entry: caution, options: { mode: 'summary', levelsKnown: false, acks: [key] }, expected: 'shown' },
    { name: 'unknown comment levels take priority over mute', entry: caution, options: { mode: 'compact', levelsKnown: false, mutes: [mute], previous }, expected: 'shown' },
    { name: 'old report does not affect warning levels', entry: note({ kind: 'warning' }), options: { mode: 'summary', levelsKnown: false }, expected: 'tier' },
    { name: 'acknowledgement takes priority over mute', entry: caution, options: { acks: [key], mutes: [mute] }, expected: 'acknowledged' },
    { name: 'mute takes priority over unchanged', entry: caution, options: { mode: 'compact', mutes: [mute], previous }, expected: 'muted' },
    { name: 'Caution mute covers Information', entry: note({ tier: 'information' }), options: { mutes: [mute] }, expected: 'muted' },
    { name: 'Compact keeps repeat Dangers open', entry: danger, options: { mode: 'compact', previous: { notes: [danger] } }, expected: 'shown' },
    { name: 'Caution mute leaves Danger open', entry: danger, options: { mode: 'compact', mutes: [mute], previous }, expected: 'shown' },
    { name: 'Danger mute covers eligible Danger', entry: danger, options: { mutes: [{ ...mute, tier: 'danger' }] }, expected: 'muted' },
    { name: 'a stored hard-type mute cannot hide a Caution', entry: note({ type: 'rod-exit-low' }), options: { mutes: [{ type: 'rod-exit-low', tier: 'caution' }] }, expected: 'shown' },
    { name: 'a stored non-advice mute cannot hide a Danger', entry: note({ type: 'delay-offset', tier: 'danger' }), options: { mutes: [{ type: 'delay-offset', tier: 'danger' }] }, expected: 'shown' },
    { name: 'Full shows a protected note even with an acknowledgement', entry: hard, options: { acks: [key] }, expected: 'shown' },
    { name: 'Full shows an ungraded comment even with an acknowledgement', entry: caution, options: { levelsKnown: false, acks: [key] }, expected: 'shown' },
    { name: 'Full leaves unacknowledged notes open', entry: caution, options: { previous }, expected: 'shown' },
    { name: 'first flight folds Caution in Compact', entry: caution, options: { mode: 'compact' }, expected: 'tier' },
    { name: 'new Caution stays open in Compact', entry: note({ text: 'New', ack: undefined }), options: { mode: 'compact', previous }, expected: 'shown' },
    { name: 'larger value beyond tolerance stays open', entry: note({ text: 'Opening faster', ack: { ...key, value: 25.1 } }), options: { mode: 'compact', previous }, expected: 'shown' },
    { name: 'value inside tolerance can fold with different text', entry: note({ text: 'Opened at 25.01', ack: { ...key, value: 25.01 } }), options: { mode: 'compact', previous }, expected: 'unchanged' },
    { name: 'Summary folds ordinary notes by tier', entry: caution, options: { mode: 'summary', previous }, expected: 'tier' },
  ])('$name', ({ entry, options, expected }) => {
    expect(bucket(entry, arrangeNotes([entry], { ...defaults, ...options }))).toBe(expected);
  });

  it('uses exact text and tier as a multiset', () => {
    const first = note({ ack: undefined });
    const second = { ...first };
    const changedTier = note({ tier: 'information', ack: undefined });
    const result = arrangeNotes([first, second, changedTier], { ...defaults, mode: 'compact', previous: { notes: [{ ...first }] } });
    expect(result.folds.unchanged.caution).toHaveLength(1);
    expect(result.folds.unchanged.caution[0]).toBe(first);
    expect(result.shown[0]).toBe(second);
    expect(result.shown[1]).toBe(changedTier);
  });

  it('uses a previous entry only once for equal current notes with the same key', () => {
    const repeat = note();
    const result = arrangeNotes([repeat, repeat], { ...defaults, mode: 'compact', previous });
    expect(result.folds.unchanged.caution).toEqual([repeat]);
    expect(result.shown).toEqual([repeat]);
    const reworded = note({ text: 'Opening at the same measured speed' });
    const byKey = arrangeNotes([reworded, { ...reworded }], { ...defaults, mode: 'compact', previous });
    expect(byKey.folds.unchanged.caution).toEqual([reworded]);
    expect(byKey.shown).toEqual([reworded]);
  });

  it.each(['exact first', 'key first'])('reserves an exact match before a key match (%s)', order => {
    const exact = note();
    const keyOnly = note({ text: 'Reworded' });
    const list = order === 'exact first' ? [exact, keyOnly] : [keyOnly, exact];
    const result = arrangeNotes(list, { ...defaults, mode: 'compact', previous });
    expect(result.folds.unchanged.caution).toEqual([exact]);
    expect(result.shown).toEqual([keyOnly]);
  });

  it.each([
    { fold: 'shown', first: note({ high: true }), policy: {} },
    { fold: 'acknowledged', first: note({ ack: { ...key, value: 24 } }), policy: { acks: [{ ...key, value: 24 }] } },
    { fold: 'muted', first: caution, policy: { mutes: [mute] } },
  ] as const)('counts a previous match used by a note in $fold', ({ fold, first, policy }) => {
    const extra = note({ type: 'delay-offset' });
    expect(arrangeNotes([extra], { ...defaults, mode: 'compact', previous, ...policy }).folds.unchanged.caution).toEqual([extra]);
    const result = arrangeNotes([first, extra], { ...defaults, mode: 'compact', previous, ...policy });
    expect(result.folds.unchanged.caution).toEqual([]);
    expect(result.shown).toEqual(fold === 'shown' ? [first, extra] : [extra]);
  });

  it('keeps input order in shown and in every fold, and keeps each Caution in its own tier', () => {
    const pair = (name: string, patch: Partial<FlightNote> = {}) =>
      [note({ text: name + ' Z', ...patch }), note({ text: name + ' A', ...patch })];
    const shown = pair('shown', { ack: undefined });
    const acknowledged = pair('acknowledged');
    const muted = pair('muted', { type: 'delay-offset', ack: undefined });
    const unchanged = pair('unchanged', { ack: undefined });
    const options = { ...defaults, acks: [key], mutes: [{ type: 'delay-offset', tier: 'caution' }] } as const;
    const compact = arrangeNotes([shown[0]!, acknowledged[0]!, muted[0]!, unchanged[0]!,
      unchanged[1]!, muted[1]!, acknowledged[1]!, shown[1]!],
    { ...options, mode: 'compact', previous: { notes: unchanged } });
    expect(compact.shown).toEqual(shown);
    expect(compact.folds.acknowledged.caution).toEqual(acknowledged);
    expect(compact.folds.muted.caution).toEqual(muted);
    expect(compact.folds.unchanged.caution).toEqual(unchanged);
    expect(arrangeNotes(shown, { ...options, mode: 'summary' }).folds.tier)
      .toEqual({ danger: [], caution: shown, information: [] });
  });

  it('partitions 2,304 seeded note lists and policies without hiding protected notes', () => {
    let seed = 0x677077;
    const pick = <T>(items: readonly T[]): T => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return items[Math.floor(seed / 2 ** 32 * items.length)]!;
    };
    const adviceInfo = note({ tier: 'information', ack: undefined });
    const templates = [caution, danger, hard, unknown, high, adviceInfo, note({ kind: 'warning', type: 'MOTOR_TOO_LONG' })];
    for (let i = 0; i < 2304; i++) {
      const list = Array.from({ length: pick([0, 1, 2, 3, 5, 8]) }, (_, index) => ({ ...pick(templates), index }));
      const mode: NoteMode = pick(modes);
      const acks = pick([undefined, [key], [{ ...key, value: 30, tier: 'danger' }]] as const);
      const levelsKnown = pick([true, false]);
      const past = pick([previous, undefined]);
      const mutes = pick([[], [mute], [{ ...mute, tier: 'danger' }]] as const);
      const result = arrangeNotes(list, { mode, acks, levelsKnown, mutes, previous: past });
      const allNotes = [...result.shown, ...Object.values(result.folds).flatMap(tiers => Object.values(tiers).flat())];
      expect(allNotes.map(entry => entry.index).sort((a, b) => a - b)).toEqual(list.map(entry => entry.index));
      expect(result.folds.unchanged.danger).toEqual([]);
      for (const entry of allNotes) {
        if (entry.high || entry.tier === 'danger' && (entry.type === undefined || entry.type === 'rod-exit-low')) {
          expect(bucket(entry, result)).toBe(mode === 'summary' && entry.tier === 'danger' ? 'tier' : 'shown');
        }
        if (entry.tier === 'danger' && mutes[0]?.tier === 'caution') expect(bucket(entry, result)).not.toBe('muted');
      }
      // The v0.252 renderer has no keys on protected notes or on comments without levels.
      const legacy = list.map(entry => ({ ...entry, ack: entry.high || entry.type === undefined || entry.type === 'rod-exit-low'
        || (!levelsKnown && entry.kind === 'comment') ? undefined : entry.ack }));
      const full = arrangeNotes(legacy, { mode: 'full', levelsKnown, acks, mutes: [] });
      expect(full.shown).toEqual(legacy.filter(entry => !isAcknowledged(acks ?? [], entry.ack)));
    }
  });
});

it('finds the nearest strictly older launch of the same design, even after a motor change', () => {
  const run = (id: string, when: number, patch?: Partial<SimRun>) => ({ id, when, motor: 'C6', warningAckDesignId: 'design', ...patch }) as SimRun;
  const next = run('next', 12);
  const current = run('current', 10);
  const previous = run('previous', 5, { motor: 'D12' });
  const intervening = [run('equal', 10), run('batch', 9, { batch: true }), run('imported', 8, { importedSummary: true }),
    run('foreign', 7, { warningAckDesignId: 'other' }), run('legacy', 6, { warningAckDesignId: undefined })];
  const history = [next, current, ...intervening, previous, run('oldest', 1)];
  expect(previousFlightOf({ ...current }, history)).toBe(previous);
  // Browser storage can refuse the flight just flown.
  expect(previousFlightOf(current, history.filter(row => row !== current))).toBe(previous);
  expect(previousFlightOf(current, [current, ...intervening])).toBeUndefined();
  for (const candidate of [next, ...intervening, { ...current, when: 9 }]) {
    expect.soft(previousFlightOf(current, [current, candidate, previous]), candidate.id).toBe(previous);
  }
  expect(previousFlightOf(intervening[4]!, history)).toBeUndefined();
  expect(previousFlightOf(current, [history.at(-1)!, current, previous])).toBe(previous);
  const batch = intervening[1]!;
  expect(previousFlightOf(batch, [batch, ...intervening.slice(2), previous])).toBe(previous);
  const imported = intervening[2]!;
  expect(previousFlightOf(imported, [imported, previous])).toBeUndefined();
  for (const design of ['', 1]) {
    const withoutDesign = { ...current, warningAckDesignId: design } as SimRun;
    const olderWithoutDesign = { ...previous, warningAckDesignId: design } as SimRun;
    expect(previousFlightOf(withoutDesign, [withoutDesign, olderWithoutDesign])).toBeUndefined();
  }
  for (const when of [null, NaN, Infinity, -Infinity, '4']) {
    const invalid = { ...previous, id: 'invalid', when } as SimRun;
    expect(previousFlightOf(current, [invalid, current, previous])).toBe(previous);
    expect(previousFlightOf(current, [invalid, current])).toBeUndefined();
    expect(previousFlightOf(invalid, [invalid, { ...previous, when: -1 }])).toBeUndefined();
  }
});

it('builds previous comparison text and uses only recorded eligible keys', () => {
  const run = {
    comments: 'Opening fast | Low exit speed', commentLevels: ['caution', 'warning'],
    commentTypes: ['opening-speed', 'rod-exit-low'], commentAcks: [key, null],
    simWarnings: [{ key: 'NO_RECOVERY_DEVICE' }],
  } as SimRun;
  const previous = previousNotes(run, INITIAL_UNITS, run);
  expect(previous.notes.map(({ tier, text }) => [tier, text])).toEqual([
    ['danger', expect.stringContaining('No recovery device')], ['caution', 'Opening fast'], ['danger', 'Low exit speed'],
  ]);
  expect(previous.notes.flatMap(entry => entry.ack ? [entry.ack] : [])).toEqual([key]);
});

it('keeps previous structured warnings and omits comments of unknown levels', () => {
  const saved = {
    comments: 'Opening fast', commentTypes: ['opening-speed'], commentAcks: [key],
    simWarnings: [{ key: 'NO_RECOVERY_DEVICE', message: '' }],
  } as SimRun;
  expect(flightNotes(saved, INITIAL_UNITS).levelsKnown).toBe(false);
  const graded = { ...saved, commentLevels: ['info' as const] };
  expect(flightNotes(graded, INITIAL_UNITS).levelsKnown).toBe(true);
  const past = previousNotes(saved, INITIAL_UNITS, graded);
  expect(past.notes.map(({ text }) => text)).toEqual([expect.stringContaining('No recovery device')]);
  const current = flightNotes(graded, INITIAL_UNITS);
  const result = arrangeNotes(current.comments, { ...defaults, mode: 'compact', previous: past });
  expect(result.shown).toEqual(current.comments);
});

it('treats stored prototype-property levels as unknown Information', () => {
  const run = { comments: 'Old note', commentLevels: ['toString'] } as unknown as SimRun;
  const result = flightNotes(run, INITIAL_UNITS);
  expect(result.levelsKnown).toBe(false);
  expect(result.comments[0]?.tier).toBe('information');
});

function alertRun(entries: readonly {
  type: NoteType | null; level: CommentLevel; ack?: AckKey; text?: string;
}[], patch?: Partial<SimRun>): SimRun {
  return {
    id: 'current', when: 2, warningAckDesignId: 'design',
    comments: entries.map(entry => entry.text ?? NOTE_TYPES[entry.type!].label).join(' | '),
    commentLevels: entries.map(entry => entry.level), commentTypes: entries.map(entry => entry.type),
    commentAcks: entries.map(entry => entry.ack ?? null), ...patch,
  } as SimRun;
}

const hardDanger = { type: 'rod-exit-low', level: 'warning' } as const;
const opening = (value: number) => ({
  type: 'opening-speed', level: 'warning', ack: { ...key, tier: 'danger', value },
  text: `${NOTE_TYPES['opening-speed'].label} ${value} m/s`,
} as const);
const alert = (run: SimRun, previous?: SimRun) => flightDangerAlert(run, INITIAL_UNITS, [], [], previous);

it('shows reworded notes when limits change and keeps text matches and normalized defaults', () => {
  const prior = alertRun([{ ...opening(25), level: 'caution', ack: key }], {
    safetyLimits: { maxDeploymentVelocity: DEFAULT_SAFETY_LIMITS.maxDeploymentVelocity },
  });
  const saved = alertRun([{ ...opening(25), level: 'caution', ack: key, text: 'Opening above the preferred speed' }]);
  const current = flightNotes(saved, INITIAL_UNITS).comments;
  const options = { ...defaults, mode: 'compact' } as const;
  expect(arrangeNotes(current, { ...options, previous: previousNotes(prior, INITIAL_UNITS, saved) })
    .folds.unchanged.caution).toEqual(current);
  const stricter = { ...saved, safetyLimits: { maxDeploymentVelocity: 20 } };
  expect(arrangeNotes(current, { ...options, previous: previousNotes(prior, INITIAL_UNITS, stricter) }).shown).toEqual(current);
  expect(arrangeNotes(current, { ...options, previous: previousNotes(saved, INITIAL_UNITS, stricter) })
    .folds.unchanged.caution).toEqual(current);
  // The same personal limit on both flights is no change. Going back to the default is one.
  const strictPrior = { ...prior, safetyLimits: stricter.safetyLimits };
  expect(arrangeNotes(current, { ...options, previous: previousNotes(strictPrior, INITIAL_UNITS, stricter) })
    .folds.unchanged.caution).toEqual(current);
  expect(arrangeNotes(current, { ...options, previous: previousNotes(strictPrior, INITIAL_UNITS, saved) }).shown).toEqual(current);
});

describe('flight Danger alert', () => {
  it('Dec21:S3b-3 speaks the cause of the first new Danger and names the rest', () => {
    const message = 'The motor burned out without lifting the rocket.';
    const saved = alertRun([{ ...hardDanger, text: 'Low rod-exit speed.' }], {
      simWarnings: [{ key: 'SIM_ABORT', message, priority: 'HIGH' }],
    });
    expect(alert(saved)).toBe(`The flight stopped early — the results are incomplete — ${message} 1 more danger: Low rod-exit speed.`);
  });
  it.each([
    [1, '1 unchanged danger, 1 caution and 1 note', '1 acknowledged, 1 muted.'],
    [2, '2 unchanged dangers, 2 cautions and 2 notes', '2 acknowledged, 2 muted.'],
  ] as const)('speaks the first new Danger, then the remaining, visible and folded counts (%s each)', (count, visible, folded) => {
    const acknowledged: AckKey = { ...key, type: 'ground-wind' };
    const prior = alertRun(Array.from({ length: count }, () => hardDanger));
    const saved = alertRun([...Array.from({ length: count }, () => [
      hardDanger,
      { type: 'MOTOR_TOO_LONG', level: 'caution' },
      { type: 'curve-cache', level: 'info' },
      { type: 'ground-wind', level: 'caution', ack: acknowledged },
      { type: 'delay-offset', level: 'caution' },
    ] as const).flat(), opening(28), opening(29)]);
    expect(flightDangerAlert(saved, INITIAL_UNITS, [acknowledged], [{ type: 'delay-offset', tier: 'caution' }], prior))
      .toBe(`${opening(28).text}. 1 more danger: Recovery opening speed. Also ${visible}. ${folded}`);
  });

  it('counts every unchanged hard Danger but repeats unknown and unmeasured Dangers', () => {
    const unknown = { type: null, level: 'warning', text: 'Unrecognised Danger.' } as const;
    const unmeasured = { ...opening(28), ack: { ...opening(28).ack, value: undefined } };
    const saved = alertRun([hardDanger, unknown, unmeasured], { simWarnings: [{ key: 'NO_RECOVERY_DEVICE', message: '' }] });
    expect(alert(saved, saved)).toBe(`${unknown.text} 1 more danger: Recovery opening speed. Also 2 unchanged dangers.`);
    const first = alert(saved);
    const label = flightNotes(saved, INITIAL_UNITS).warnings[0]!.label;
    expect(first).toContain(`${label}.`);
    expect(first).toContain('3 more dangers: Low rod-exit speed, Recovery opening speed, 1 other.');
  });

  it('names two further Dangers of one kind once, with their number', () => {
    expect(alert(alertRun([hardDanger, opening(28), opening(29)])))
      .toBe(`${NOTE_TYPES[hardDanger.type].label}. 2 more dangers: Recovery opening speed (2).`);
  });

  it('counts the additional Dangers on the first flight of a newly opened design', () => {
    const saved = alertRun([hardDanger, opening(28)]);
    const foreign = alertRun([hardDanger, opening(28)], { id: 'foreign', when: 1, warningAckDesignId: 'file-before-open' });
    const expected = `${NOTE_TYPES[hardDanger.type].label}. 1 more danger: Recovery opening speed.`;
    expect(alert(saved)).toBe(expected);
    expect(alert(saved, previousFlightOf(saved, [saved, foreign]))).toBe(expected);
  });

  it('counts a repeat flight of the same design and leaves an empty report silent', () => {
    const saved = alertRun([hardDanger, opening(28)]);
    const prior = { ...saved, id: 'previous', when: 1 };
    expect(alert(saved, previousFlightOf(saved, [saved, prior]))).toBe('No new dangers. 2 unchanged dangers.');
    expect(alert(alertRun([]))).toBe('');
  });

  it('announces a Danger repeated in ungraded comments and still counts an unchanged structured warning', () => {
    const repeated = opening(28);
    const saved = alertRun([repeated, { type: 'curve-cache', level: 'info' }], {
      simWarnings: [{ key: 'NO_RECOVERY_DEVICE', message: '' }],
    });
    const prior = { ...saved, commentLevels: ['warning', 'unknown'] } as unknown as SimRun;
    expect(alert(saved, prior)).toBe(`${repeated.text}. Also 1 unchanged danger and 1 note.`);
  });

  it('uses acknowledgement tolerance when a Danger changes', () => {
    const prior = alertRun([opening(28)]);
    const within = opening(28.04);
    const beyond = opening(28.06);
    expect(alert(alertRun([within]), prior)).toBe('No new dangers. 1 unchanged danger.');
    expect(alert(alertRun([beyond]), prior)).toBe(`${beyond.text}.`);
  });

  it('matches a repeated Danger only once, including when it has an acknowledgement key', () => {
    const danger = opening(28);
    expect(alert(alertRun([danger, danger]), alertRun([danger]))).toBe(`${danger.text}. Also 1 unchanged danger.`);
  });

  it('reserves the exact Danger even when a key match appears first or the exact note is acknowledged', () => {
    const exact = opening(28);
    const keyOnly = opening(28.04);
    const prior = alertRun([exact]);
    expect(alert(alertRun([keyOnly, exact]), prior)).toBe(`${keyOnly.text}. Also 1 unchanged danger.`);
    const acknowledged: AckKey = { ...exact.ack, subject: [['id', 'other']] };
    const saved = alertRun([keyOnly, { ...exact, ack: acknowledged }]);
    // The same words about another part are not a repeat, so the evidence pairs the first one.
    expect(flightDangerAlert(saved, INITIAL_UNITS, [acknowledged], [], prior)).toBe('No new dangers. 1 unchanged danger. 1 acknowledged.');
  });

  it('keeps a Danger of an unclassified type in full, whatever was acknowledged or muted', () => {
    const wind = note({ type: 'ground-wind', tier: 'danger', ack: { ...key, tier: 'danger' } });
    for (const mode of ['full', 'compact'] as const) {
      expect(arrangeNotes([wind], { mode, acks: [wind.ack!], mutes: [{ type: 'ground-wind', tier: 'danger' }], levelsKnown: true }).shown).toEqual([wind]);
    }
    expect(arrangeNotes([wind], { mode: 'summary', acks: [wind.ack!], mutes: [{ type: 'ground-wind', tier: 'danger' }], levelsKnown: true })
      .folds.tier.danger).toEqual([wind]);
  });

  it('announces a Danger whose words repeat while its number got worse or its part changed', () => {
    const words = 'Opening just above 90 ft/s';
    const before = { ...opening(28), text: words };
    const prior = alertRun([before]);
    const now = (value: number, id = before.ack.subject[0]![1]) =>
      alertRun([{ ...before, ack: { ...before.ack, value, subject: [['id', id]] } as AckKey }]);
    expect(alert(now(28.04), prior)).toBe('No new dangers. 1 unchanged danger.');
    expect(alert(now(20), prior)).toBe('No new dangers. 1 unchanged danger.');
    expect(alert(now(28.06), prior)).toBe(`${words}.`);
    expect(alert(now(28, 'another-chute'), prior)).toBe(`${words}.`);
    // A changed limit does not make the numbers behind the same words comparable by the words alone.
    const stricter = (run: SimRun) => ({ ...run, safetyLimits: { maxLandingRate: 3 } });
    expect(alert(stricter(now(28.04)), prior)).toBe('No new dangers. 1 unchanged danger.');
    expect(alert(stricter(now(28.06)), prior)).toBe(`${words}.`);
    expect(alert(stricter(now(28, 'another-chute')), prior)).toBe(`${words}.`);
    const compact = (value: number) => arrangeNotes([note({ text: words, ack: { ...key, value } })],
      { mode: 'compact', mutes: [], previous: { notes: [note({ text: words, ack: { ...key, value: 28 } })] }, levelsKnown: true });
    expect(compact(28.04).folds.unchanged.caution).toHaveLength(1);
    expect(compact(28.06).shown).toHaveLength(1);
  });

  it('counts a note as new when only one of the two flights recorded what it measured', () => {
    const bare = note({ ack: undefined });
    for (const [now, before] of [[caution, bare], [bare, caution]] as const) {
      const options = { ...defaults, mode: 'compact', previous: { notes: [before] } } as const;
      expect(arrangeNotes([now], options).shown).toEqual([now]);
      expect(arrangeNotes([before], options).folds.unchanged.caution).toEqual([before]);
    }
    // An older flight has no evidence list, a newer one says it has none for this note.
    expect(arrangeNotes([note({ ack: null })], { ...defaults, mode: 'compact', previous: { notes: [bare] } })
      .folds.unchanged.caution).toHaveLength(1);
  });

  it('announces a reworded Danger when its recorded limit changes', () => {
    const original = opening(28);
    const prior = alertRun([original]);
    const stricter = { safetyLimits: { warnDeploymentVelocity: 27 } };
    const reworded = { ...original, text: 'Opening speed exceeded the adjusted ceiling' };
    expect(alert(alertRun([reworded], stricter), prior)).toBe(`${reworded.text}.`);
    expect(alert(alertRun([original], stricter), prior)).toBe('No new dangers. 1 unchanged danger.');
  });

  it('compares a legacy Danger by its acknowledgement evidence, and announces one without any', () => {
    const saved = alertRun([opening(28)]);
    const evidence = { ...saved, commentTypes: undefined };
    expect(alert(evidence, saved)).toBe('No new dangers. 1 unchanged danger.');
    expect(alert(saved, evidence)).toBe('No new dangers. 1 unchanged danger.');
    const bare = { ...evidence, commentAcks: undefined };
    const expected = `${opening(28).text}.`;
    expect(alert(bare, saved)).toBe(expected);
    expect(alert(saved, bare)).toBe(expected);
  });
});
