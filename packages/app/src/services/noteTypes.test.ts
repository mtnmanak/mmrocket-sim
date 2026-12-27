import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { canMuteNote, knownNoteType, NOTE_TYPES } from './noteTypes.js';
import { WARNING_LABEL } from './simWarnings.js';

it('requires a registry entry at every report producer and for every warning label', () => {
  for (const key of Object.keys(WARNING_LABEL)) expect(knownNoteType(key), key).toBe(key);
  const forwarded = new Set(['note.type', 'consequence.type', 'line.type', 'advisory.type', 'type']);
  const typeProducers = new Map([
    ['flightAdvisories.ts', 'type'], ['mountAngle.ts', 'type'],
    ['buildDesign.ts', 'type'], ['motorFitWarnings.ts', 'key'],
  ]);
  const src = fileURLToPath(new URL('../', import.meta.url));
  const calls = new Set<string>();
  for (const file of readdirSync(src, { withFileTypes: true, recursive: true })) {
    if (!file.isFile() || !/\.tsx?$/.test(file.name)) continue;
    const path = join(file.parentPath, file.name);
    const text = readFileSync(path, 'utf8');
    const report = file.name === 'simReport.ts';
    const producerProperty = typeProducers.get(file.name);
    if (!report && !producerProperty && !text.includes('appendRunComment')) continue;
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const appendNames = new Set(['appendRunComment']);
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement)) continue;
      const bindings = statement.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      for (const { propertyName, name } of bindings.elements) {
        if (propertyName?.text === 'appendRunComment') appendNames.add(name.text);
      }
    }

    function checkType(value: ts.Expression, allowed: ReadonlySet<string> = new Set()): void {
      const location = `${file.name}:${source.getLineAndCharacterOfPosition(value.getStart(source)).line + 1}`;
      if (ts.isStringLiteral(value)) {
        expect(knownNoteType(value.text), location).toBe(value.text);
      } else if (ts.isAsExpression(value)) {
        checkType(value.expression, allowed);
      } else if (ts.isConditionalExpression(value)) {
        checkType(value.whenTrue, allowed);
        checkType(value.whenFalse, allowed);
      } else if (file.name === 'flightAdvisories.ts' && ts.isTemplateExpression(value) && value.head.text === 'arming-'
        && value.templateSpans.length === 1 && value.templateSpans[0]!.expression.getText(source) === 'kind') {
        for (const kind of ['apogee', 'deployment']) {
          const id = value.head.text + kind + value.templateSpans[0]!.literal.text;
          expect(knownNoteType(id), location).toBe(id);
        }
      } else {
        expect(allowed.has(value.getText(source)), `${location}: ${value.getText(source)}`).toBe(true);
      }
    }

    function visit(node: ts.Node, property = producerProperty): void {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
        if (appendNames.has(name)) {
          calls.add('appendRunComment');
          expect(node.arguments.length, file.name).toBeGreaterThan(0);
          checkType(node.arguments[0]!);
        } else if (report && (name === 'say' || name === 'sayDevice')) {
          calls.add(name);
          checkType(node.arguments[0]!, forwarded);
        }
      }
      if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === property) {
        checkType(node.initializer, file.name === 'buildDesign.ts' ? new Set(['knownNoteType(w.key)']) : undefined);
      }
      const fastMargin = report && ts.isFunctionDeclaration(node) && node.name?.text === 'fastBarrowmanMarginNote';
      ts.forEachChild(node, child => visit(child, fastMargin ? 'type' : property));
    }
    visit(source);
  }
  expect(calls).toEqual(new Set(['say', 'sayDevice', 'appendRunComment']));
});

it('pins the complete hard and advice lists by producer ID', () => {
  const classified = (classification: 'hard' | 'advice') => Object.entries(NOTE_TYPES)
    .filter(([, definition]) => 'class' in definition && definition.class === classification).map(([type]) => type).sort();
  expect(classified('hard')).toEqual([
    'ASYMMETRIC_THRUST_DANGER', 'IGNITION_AFTER_LANDING', 'INCOMPLETE_FLIGHT', 'NO_RECOVERY_DEVICE', 'RECOVERY_LAUNCH_ROD',
    'SIM_ABORT', 'TUMBLE_UNDER_THRUST', 'booster-no-recovery', 'booster-recovery-never-opened',
    'burnout-ignition-cut-off', 'plugged-ignition-consequence', 'plugged-recovery-consequence', 'plugged-separation-consequence', 'rod-exit-low', 'static-margin-under', 'thrust-to-weight-low',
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
