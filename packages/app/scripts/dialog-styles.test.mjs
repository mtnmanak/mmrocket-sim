import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

it('OWNER-2 gives the motor browser and batch captions one larger, bold, themed rule', () => {
  const css = read('../src/styles.css');
  expect(css.match(/\.motor-chip-caption\b/g)).toHaveLength(1);
  const rule = /\.motor-chip-caption\s*\{([^}]+)\}/.exec(css)?.[1];
  expect(rule).toMatch(/font-size:\s*12\.5px;/);
  expect(rule).toMatch(/font-weight:\s*600;/);
  expect(rule).toMatch(/color:\s*var\(--text-secondary\);/);
  expect(rule).toMatch(/min-width:\s*58px;/);
});

it('bounds shared modal cards in short viewports with a vh fallback before dvh', () => {
  const css = read('../src/styles.css');
  const card = /(?:^|\n\n)\.modal-card \{([^}]+)\}/.exec(css)[1];
  const heights = [...card.matchAll(/max-height:\s*([^;]+);/g)].map(m => m[1]);
  expect(heights).toEqual(['calc(100vh - 32px)', 'calc(100dvh - 32px)']);
  expect(card).toMatch(/box-sizing:\s*border-box/);
  expect(card).toMatch(/overflow-y:\s*auto/);
  expect(read('../src/components/MyMaterialsDialog.tsx')).not.toContain("maxHeight: 'calc(100dvh");
});

it('uses themed material entry and destructive preset confirmation buttons', () => {
  expect(read('../src/components/PreferencesDialog.tsx')).toMatch(/<button className="file-btn" type="button" onClick=\{\(\) => setMaterialsOpen\(true\)\}>My materials/);
  expect(read('../src/components/PresetPicker.tsx')).toMatch(/<button className="file-btn modal-danger" onClick=\{deletePart\}/);
});
