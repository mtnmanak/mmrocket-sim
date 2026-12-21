import { describe, expect, it } from 'vitest';
import type { RocketTree } from '@online-openrocket/engine';
import { warningAckOf } from './simWarnings.js';
import { ackId, ackSubject, acknowledge, isAcknowledged, preserveWarningAcks, pruneAcks, unacknowledge,
  validAckKey, warningAcksOf, type AckKey } from './warningAck.js';

const tree: RocketTree = { components: [{ type: 'stage', id: 'booster', children: [
  { type: 'parachute', id: 'main' }, { type: 'parachute', id: 'partner' },
] }] };
const landing: AckKey = { type: 'landing-rate', subject: [ackSubject('main', 'Main')], value: 22 * 0.3048 };

describe('warning acknowledgements', () => {
  it.each([
    ['landing-rate', 22 * 0.3048, 0.05],
    ['opening-speed', 30, 0.05],
    ['drogue-descent', 22, 0.05],
    ['MOTOR_TOO_LONG', 0.012, 0.0005],
    ['MOTOR_TOO_WIDE', 0.003, 0.0005],
    ['delay-offset', 2, 0.05],
    ['LargeAOA', 1, Math.PI / 3600],
  ] as const)('checks the %s tolerance at, below and above the boundary', (type, value, tolerance) => {
    const key = { ...landing, type, value };
    expect(isAcknowledged([key], { ...key, value: value - tolerance })).toBe(true);
    expect(isAcknowledged([key], key)).toBe(true);
    expect(isAcknowledged([key], { ...key, value: value + tolerance })).toBe(true);
    expect(isAcknowledged([key], { ...key, value: value + tolerance + 1e-6 })).toBe(false);
    expect(isAcknowledged([key], { ...key, value: undefined })).toBe(false);
  });

  it('uses warning type, stable subject and the entire unordered device group', () => {
    const pair = { ...landing, subject: [...landing.subject, ackSubject('partner', 'Second main')] };
    expect(ackId(pair)).toBe(ackId({ ...pair, subject: [...pair.subject].reverse() }));
    expect(isAcknowledged([pair], landing)).toBe(false);
    expect(isAcknowledged([landing], { ...landing, subject: [ackSubject('replacement', 'Main')] })).toBe(false);
    expect(isAcknowledged([landing], { ...landing, type: 'opening-speed' })).toBe(false);
    expect(isAcknowledged([landing], { ...landing, subject: [ackSubject('main', 'Renamed')] })).toBe(true);
    const note = { type: 'geometry', subject: [ackSubject(undefined, 'Main')] };
    expect(isAcknowledged([note], note)).toBe(true);
    expect(isAcknowledged([note], { ...note, subject: [ackSubject(undefined, 'Main', 'branch')] })).toBe(false);
    expect(isAcknowledged([note], null)).toBe(false);
  });

  it('prunes an entire group with a missing member when updating stored state', () => {
    const stale = { ...landing, subject: [...landing.subject, ackSubject('gone', 'Gone')] };
    const treeWithStale = { ...tree, warningAcks: [stale] };
    expect(pruneAcks([landing, stale], tree)).toEqual([landing]);
    const recorded = acknowledge(treeWithStale, landing);
    expect(warningAcksOf(recorded)).toEqual([landing]);
    const later = { ...landing, value: 8 };
    expect(warningAcksOf(acknowledge(recorded, later))).toEqual([later]);
    expect(warningAcksOf(unacknowledge(recorded, later))).toEqual([]);
    expect(warningAcksOf(treeWithStale)).toEqual([stale]);
  });

  it('keeps the live acknowledgement or removal across undo in either direction', () => {
    const recorded = acknowledge(tree, landing);
    expect(warningAcksOf(preserveWarningAcks(tree, recorded))).toEqual([landing]);
    expect(warningAcksOf(preserveWarningAcks(recorded, unacknowledge(recorded, landing)))).toEqual([]);
    expect(warningAcksOf(preserveWarningAcks(recorded, tree))).toEqual([]);
  });

  it('rejects malformed stored keys', () => {
    expect(validAckKey(landing)).toBe(true);
    expect(validAckKey({ ...landing, value: Infinity })).toBe(false);
    expect(validAckKey({ ...landing, subject: ['main'] })).toBe(false);
    expect(validAckKey({ ...landing, subject: [] })).toBe(false);
    const corrupt = { ...tree, warningAcks: [null, landing, { ...landing, type: 0 }] };
    expect(warningAcksOf(corrupt)).toEqual([landing]);
  });

  it('requires each subject source to have a name that survives storage', () => {
    const fins = { id: 'fins', name: 'Fins' };
    const multiple = { key: 'PARALLEL_FINS', message: 'Parallel fins' };
    for (const missing of [null, { id: '', name: '   ' }, { id: 'unnamed', name: '   ' }]) {
      expect(warningAckOf({ ...multiple, sources: [fins, missing] })).toBeUndefined();
    }
    expect(warningAckOf({ ...multiple, sources: [{ id: 'fins', name: '' }] })).toBeUndefined();
    for (const key of ['MOTOR_TOO_LONG', 'MOTOR_TOO_WIDE']) {
      const warning = { key, message: 'Fit', motorFit: { actualM: 0.07, limitM: 0.03 },
        sources: [{ name: '' }, { name: 'C6' }] };
      expect(warningAckOf(warning)).toBeUndefined();
      expect(warningAckOf({ ...warning, sources: [{ id: 'mount', name: '' }, null] })).toBeUndefined();
      expect(warningAckOf({ ...warning, sources: [{ id: 'mount', name: 'Mount' }, null] })?.subject).toEqual([['id', 'mount']]);
    }
  });
});
