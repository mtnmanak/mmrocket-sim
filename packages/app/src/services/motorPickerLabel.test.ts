import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import { MOTOR_PICKER_LABEL } from '../components/MotorPicker.js';

it('scans every source file for hard-coded current or retired motor-picker labels', () => {
  const root = new URL('../', import.meta.url);
  const walk = (dir: URL): URL[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = new URL(entry.name + (entry.isDirectory() ? '/' : ''), dir);
    return entry.isDirectory() ? walk(path) : /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
  for (const path of walk(root)) {
    const relative = path.href.slice(root.href.length);
    // changelog.ts is release history: its notes quote the button as it was named then, and a future note may name
    // it again, so it is not scanned (review r1: a pinned count there would fail the next such release note).
    if (/\.test\./.test(relative) || relative === 'services/motorPickerLabel.ts' || relative === 'data/userGuide.ts'
      || relative === 'changelog.ts') continue;
    // Preserve the original guard's historical-comment exemption.
    const live = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
    const current = live.split('Browse motors / import EX').length - 1;
    const retired = live.split('Browse motor database').length - 1;
    expect(current, relative).toBe(0);
    expect(retired, relative).toBe(0);
  }
});

it.each([
  './motorMatch.ts', './importApply.ts', './digestCurveNote.ts', './rocksimCurveNote.ts', './rasaeroFile.ts',
  '../components/BatchSimulate.tsx', '../components/PropertyPanel.tsx', '../../user-guide.md', '../../../api/README.md',
])('keeps motor-picker instructions tied to its exported label: %s', path => {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  // Ignore historical implementation comments; every live note uses the label.
  const live = source.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
  expect(live).not.toContain('Browse motor database');
  expect(live).not.toContain('${MOTOR_PICKER_LABEL}.');
  if (/\.tsx?$/.test(path)) {
    expect(live).not.toContain('Browse motors / import EX');
    expect(live).toMatch(/import\s+\{\s*MOTOR_PICKER_LABEL\s*\}\s+from/);
    expect(live).toContain(path.endsWith('PropertyPanel.tsx') ? '“{MOTOR_PICKER_LABEL}”' : '${MOTOR_PICKER_LABEL}');
  } else {
    const labels = live.match(/Browse motors[^”*\n<]*/g);
    expect(labels?.length).toBeGreaterThan(0);
    for (const label of labels!) expect(label).toBe(MOTOR_PICKER_LABEL);
  }
});

it('keeps retired two-extension import buttons out of the user guide', () => {
  const guide = readFileSync(new URL('../../user-guide.md', import.meta.url), 'utf8');
  expect(guide.match(/Import \.eng\/\.rse(?:…|\.{3})?\*\*/g)).toBeNull();
});

it('lists all three import extensions in the Thrust curve glossary entry', () => {
  const guide = readFileSync(new URL('../../user-guide.md', import.meta.url), 'utf8');
  const glossary = guide.split('\n').find(line => line.startsWith('**Thrust curve**'));
  expect(glossary).toContain('`.eng`, `.rse` or `.txt`');
});
