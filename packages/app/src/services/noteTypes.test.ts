import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { canMuteNote, knownNoteType, NOTE_TYPES } from './noteTypes.js';
import { WARNING_LABEL } from './simWarnings.js';

it('requires a registry entry at every report producer and for every warning label', () => {
  for (const key of Object.keys(WARNING_LABEL)) expect(knownNoteType(key), key).toBe(key);
  const forwarded = new Set([
    'note.type', 'consequence.type', 'line.type', 'advisory.type',
    'type',
    "unlit ? 'nozzle-configured-unlit' : 'nozzle-pressure-model'",
    "b.recoveryFitted ? 'booster-recovery-never-opened' : 'booster-no-recovery'",
  ]);
  const calls = new Set<string>();
  for (const file of ['simReport.ts', 'simulateDesign.ts', 'batchSweep.ts']) {
    const source = ts.createSourceFile(file, readFileSync(new URL('./' + file, import.meta.url), 'utf8'),
      ts.ScriptTarget.Latest, true);
    function visit(node: ts.Node): void {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)
        && ['say', 'sayDevice', 'appendRunComment'].includes(node.expression.text)) {
        calls.add(node.expression.text);
        const type = node.arguments[0]!;
        if (ts.isStringLiteral(type)) expect(knownNoteType(type.text), file).toBe(type.text);
        else expect(forwarded.has(type.getText(source)), file + ': ' + type.getText(source)).toBe(true);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  expect(calls).toEqual(new Set(['say', 'sayDevice', 'appendRunComment']));
});

it('pins the complete hard and advice lists by producer ID', () => {
  const classified = (classification: 'hard' | 'advice') => Object.entries(NOTE_TYPES)
    .filter(([, definition]) => 'class' in definition && definition.class === classification).map(([type]) => type).sort();
  expect(classified('hard')).toEqual([
    'ASYMMETRIC_THRUST_DANGER', 'INCOMPLETE_FLIGHT', 'NO_RECOVERY_DEVICE', 'RECOVERY_LAUNCH_ROD',
    'SIM_ABORT', 'TUMBLE_UNDER_THRUST', 'booster-no-recovery', 'booster-recovery-never-opened',
    'plugged-ignition-consequence', 'plugged-recovery-consequence', 'rod-exit-low', 'static-margin-under', 'thrust-to-weight-low',
  ].sort());
  expect(classified('advice')).toEqual(['drogue-descent', 'landing-rate', 'opening-speed']);
});

it('rejects unknown, hard, HIGH, and non-advice Danger mutes', () => {
  expect(canMuteNote({ type: 'delay-offset', tier: 'information', high: false })).toBe(true);
  expect(canMuteNote({ type: 'opening-speed', tier: 'danger', high: false })).toBe(true);
  expect(canMuteNote({ type: 'delay-offset', tier: 'danger', high: false })).toBe(false);
  expect(canMuteNote({ type: 'rod-exit-low', tier: 'caution', high: false })).toBe(false);
  expect(canMuteNote({ type: 'LargeAOA', tier: 'information', high: true })).toBe(false);
  expect(canMuteNote({ type: 'constructor', tier: 'information', high: false })).toBe(false);
});
