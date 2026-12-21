import { describe, expect, it } from 'vitest';
import { INITIAL_UNITS } from '../prefs/units.js';
import type { FlightNote } from './flightNotes.js';
import { arrangeNotes, previousFlightOf, previousNotes } from './noteArrangement.js';
import type { NoteMode, NoteMute } from './noteTypes.js';
import type { SimRun } from './simReport.js';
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
const previous = { notes: [caution], keys: [key] };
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
    { name: 'Compact keeps repeat Dangers open', entry: danger, options: { mode: 'compact', previous: { notes: [danger], keys: [danger.ack!] } }, expected: 'shown' },
    { name: 'Caution mute leaves Danger open', entry: danger, options: { mode: 'compact', mutes: [mute], previous }, expected: 'shown' },
    { name: 'Danger mute covers eligible Danger', entry: danger, options: { mutes: [{ ...mute, tier: 'danger' }] }, expected: 'muted' },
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
    const result = arrangeNotes([first, second, changedTier], { ...defaults, mode: 'compact', previous });
    expect(result.folds.unchanged.caution).toHaveLength(1);
    expect(result.folds.unchanged.caution[0]).toBe(first);
    expect(result.shown[0]).toBe(second);
    expect(result.shown[1]).toBe(changedTier);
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
          expect(['shown', 'tier']).toContain(bucket(entry, result));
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
  expect(previousFlightOf(current, history.filter(row => row !== current))).toBeUndefined();
  expect(previousFlightOf(current, [current, ...intervening])).toBeUndefined();
  for (const candidate of [next, ...intervening, { ...current, when: 9 }]) {
    expect.soft(previousFlightOf(current, [current, candidate, previous]), candidate.id).toBe(previous);
  }
  expect(previousFlightOf(intervening[4]!, history)).toBeUndefined();
});

it('builds previous comparison text and uses only recorded eligible keys', () => {
  const run = {
    comments: 'Opening fast | Low exit speed', commentLevels: ['caution', 'warning'],
    commentTypes: ['opening-speed', 'rod-exit-low'], commentAcks: [key, null],
    simWarnings: [{ key: 'NO_RECOVERY_DEVICE' }],
  } as SimRun;
  const previous = previousNotes(run, INITIAL_UNITS);
  expect(previous.notes.map(({ tier, text }) => [tier, text])).toEqual([
    ['danger', expect.stringContaining('No recovery device')], ['caution', 'Opening fast'], ['danger', 'Low exit speed'],
  ]);
  expect(previous.keys).toEqual([key]);
});
