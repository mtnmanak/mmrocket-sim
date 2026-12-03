import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { MOTOR_PICKER_LABEL } from '../components/MotorPicker.js';

it.each([
  './motorMatch.ts', './importApply.ts', './digestCurveNote.ts', './rocksimCurveNote.ts', './rasaeroFile.ts',
  '../components/BatchSimulate.tsx', '../components/PropertyPanel.tsx', '../../user-guide.md',
])('keeps motor-picker instructions tied to its exported label: %s', path => {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  // Ignore historical implementation comments; every live note uses the label.
  const live = source.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
  expect(live).not.toContain('Browse motor database');
  expect(live).not.toContain('${MOTOR_PICKER_LABEL}.');
  if (/\.tsx?$/.test(path) && !path.endsWith('PropertyPanel.tsx')) {
    expect(live).not.toContain('Browse motors / import EX');
    expect(live).toMatch(/import\s+\{\s*MOTOR_PICKER_LABEL\s*\}\s+from/);
    expect(live).toContain('${MOTOR_PICKER_LABEL}');
  } else {
    const labels = live.match(/Browse motors[^”*\n<]*/g);
    expect(labels?.length).toBeGreaterThan(0);
    for (const label of labels!) expect(label).toBe(MOTOR_PICKER_LABEL);
  }
});
