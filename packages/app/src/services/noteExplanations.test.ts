import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { explanationFor, importNoteCode, NOTE_EXPLANATIONS, staticWarningCode } from './noteExplanations.js';
import { WARNING_LABEL } from './simWarnings.js';

it('round 2 #16 explains how to recover a design-file motor with a fit warning', () => {
  const { remedy } = explanationFor('I12.motor-fit');
  expect(remedy).toContain('open the original design file again');
  expect(remedy).not.toContain('remains available in the browser');
});

it('IMP explains converted structural densities and the positive paired-main altitude', () => {
  const density = explanationFor('I03.nonbulk-material').meaning;
  expect(density).toContain('converted to bulk density');
  expect(density).toContain('stated thickness or fixed cross-section');
  const recovery = explanationFor('I04.recovery-event').meaning;
  expect(recovery).toContain('readable and positive');
  expect(recovery).toContain('otherwise supported devices stay at apogee');
});

it('RAS r2 F4-3 requires a separate design copy before deleting an excluded booster', () => {
  const remedy = explanationFor('I12.booster-excluded').remedy;
  expect(remedy).toContain('separate copy of the design');
  expect(remedy).toContain('removes it from every flight configuration');
});

it('RKT-POLY-1 explains the equivalent round canopy area and save behavior', () => {
  const explanation = explanationFor('I03.polygon-canopy');
  expect(explanation.meaning).toContain('with the same area');
  expect(explanation.meaning).toContain('Saving .rkt writes the equivalent round canopy');
  expect(explanation.remedy).toContain('area, Cd and descent speed');
});

it('OR2611-1 explains fixed recovery lengths and the main-body measurement in plain words', () => {
  const help = explanationFor('I07.auto-recovery-length');
  expect(help.meaning).toContain('fixed numbers');
  expect(help.meaning).toContain("three times the rocket's length (measured along the main body");
  expect(help.meaning).toContain('side pods and parts that stick out past it are not counted');
  expect(help.meaning).not.toContain('core body');
  expect(help.remedy).toContain('side pods or parts that stick out past the main body');
  expect(help.remedy).toContain('mass');
  expect(help.remedy).toContain('after resizing');
});

it('J5 r2 distinguishes an expanded foreign file from an oversized design', () => {
  const help = explanationFor('I03.part-limit');
  expect(help.meaning).toContain('exported file');
  expect(help.meaning).toContain('when the design itself');
  expect(help.remedy).toContain('which formats can reopen');
});

it('RKT-12-1 explains that a total weight can include an omitted part', () => {
  expect(explanationFor('I03.ignored-components').meaning).toContain(
    'Their drag is not in the flight. Their weight counts only if a weight set for the whole stage includes it.');
});

it('explains the retained recovery mass pin and how to correct it', () => {
  const explanation = explanationFor('I18.recovery-mass-pinned');
  expect(explanation.meaning).toContain('one tenth');
  expect(explanation.meaning).toContain('still used');
  expect(explanation.meaning).toContain('the CG and the shown stability margin may be wrong');
  expect(explanation.meaning).toContain('ahead of the CG with the motor loaded');
  expect(explanation.meaning).toContain('understates the margin');
  expect(explanation.meaning).toContain('behind the CG');
  expect(explanation.meaning).toContain('overstates the margin');
  expect(explanation.remedy).toContain('clear Mass under Overrides');
  expect(explanation.remedy).toContain('CG');
});

it('HF4 r5 explains supported apogee devices and omitted unknown devices', () => {
  const meaning = explanationFor('I04.recovery-event').meaning;
  expect(meaning).toContain('otherwise supported devices stay at apogee');
  expect(meaning).toContain('Unknown devices are omitted');
  expect(meaning).not.toContain('keeps two Apogee slots');
});

it('explains that an invalid later axial setter keeps the previous valid position', () => {
  expect(explanationFor('I21.axial-position').meaning).toContain('previous valid');
});

it('S1b-b7 names the launch panel and tab in the folded RockSim site remedy', () => {
  const { remedy } = explanationFor('I24.folded-site');
  expect(remedy).toContain('Launch conditions');
  expect(remedy).toContain('Motors & Configuration');
});

it('explains zero density using the actual value stated by the import note', () => {
  const meaning = explanationFor('I21.zero-bulk-density').meaning;
  expect(meaning).toContain('density stated in the note');
  expect(meaning).not.toContain('680');
});

it('explains missing landing evidence for an incomplete flight', () => {
  const explanation = explanationFor('INCOMPLETE_FLIGHT');
  expect(explanation.meaning).toContain('incomplete');
  expect(explanation.remedy).toContain('landing');
  expect(explanation.remedy).toContain('rely');
});

it('scopes INCOMPLETE_FLIGHT to the stage it names: a booster cut off airborne leaves the main flight’s landing figures', () => {
  const { remedy } = explanationFor('INCOMPLETE_FLIGHT');
  expect(remedy).toContain('the flight or stage the note names');
  expect(remedy).not.toContain('so landing rate and landing drift are unavailable');
});

it('explains a too wide nozzle exit without calling a nozzle extension impossible', () => {
  const { meaning, remedy } = explanationFor('I11.motor-nozzle-exit-too-wide');
  expect(meaning).toContain('right only for a motor with a nozzle extension');
  expect(remedy).toContain('For a cluster, type the one exit');
});

it('explains every import note code the app can emit, wherever its producer lives', () => {
  const codes = new Set<string>();
  for (const file of readdirSync(new URL('..', import.meta.url), { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(file) || /\.test\.tsx?$/.test(file) || /noteExplanations\.ts$/.test(file) || /[\\/]?changelog/.test(file)) continue;
    const source = readFileSync(new URL(`../${file.replace(/\\/g, '/')}`, import.meta.url), 'utf8');
    for (const [code] of source.matchAll(/\bI\d{2}\.[a-z0-9-]+\b/g)) codes.add(code);
  }
  expect(codes.has('I03.ignored-components')).toBe(true);
  expect(codes.has('I05.mass-component-parts')).toBe(true); // from tree/
  expect([...codes].filter(code => !NOTE_EXPLANATIONS.has(code))).toEqual([]);
  for (const code of codes) {
    expect(explanationFor(code).meaning.length, code).toBeGreaterThan(20);
    expect(explanationFor(code).remedy.length, code).toBeGreaterThan(20);
  }
});

it.each(Object.keys(WARNING_LABEL))('explains recognized kernel key %s, including geometry warnings', code => {
  const explanation = explanationFor(code);
  expect(explanation.meaning).toBe(WARNING_LABEL[code]);
  expect(explanation.remedy.length).toBeGreaterThan(20);
  expect(explanation.meaning).not.toContain('No explanation');
});

it('recognizes only explicit static tokens and typed import identities', () => {
  expect(staticWarningCode('[Warning.DISCONTINUITY]: "Tube"')).toBe('DISCONTINUITY');
  expect(staticWarningCode('"[Warning.DISCONTINUITY]": near a fin')).toBeUndefined();
  expect(importNoteCode('I03.left-out')).toBe('I03.left-out');
  expect(importNoteCode('I21.cdx1-fin-location')).toBe('I21.cdx1-fin-location');
  expect(explanationFor('I21.cdx1-fin-location').meaning).toContain('flush with the back');
  expect(importNoteCode('note')).toBeUndefined();
  expect(importNoteCode('config-applied')).toBeUndefined();
  expect(explanationFor('I03.left-out').remedy).toContain('missing parts');
  expect(explanationFor('I03.future').meaning).toContain('No explanation');
});

it.each(['I04.recovery-cd', 'I04.nozzle-dimension'])('explains the RASAero caution %s', code => {
  expect(explanationFor(code).meaning).not.toContain('No explanation');
  expect(explanationFor(code).remedy).toMatch(/check/i);
});
