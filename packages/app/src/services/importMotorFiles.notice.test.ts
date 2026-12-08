// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import * as library from './exMotors.js';
import { EX_MOTOR_COUNT_NOTE, MAX_EX_IMPORT_MOTORS } from './exMotorLimits.js';
import { importMotorFiles } from './importMotorFiles.js';

const legacyCurve = (delay: string) => `R99 29 100 ${delay} 0.05 0.1 Maker\n0 0\n0.5 20\n1.6 0\n`;
const rseCurve = (points: string, manualMass = false, delay = '0') => `<engine-database><engine-list>
  <engine code="R99" mfg="Maker" dia="29" len="100" delays="${delay}" initWt="100" propWt="50"
    auto-calc-mass="${manualMass ? '0' : '1'}"><data>${points}</data></engine>
</engine-list></engine-database>`;

it('S13a-9-9 skips a file that crosses the motor limit and takes a later file that fits', async () => {
  const file = (name: string, count: number) =>
    new File([legacyCurve('P').replace('R99', name).repeat(count)], `${name}.eng`);
  localStorage.clear();
  try {
    const result = await importMotorFiles([file('C-Later', 2), file('B-Skipped', 4), file('A-First', MAX_EX_IMPORT_MOTORS - 2)]);
    expect(result.parsed).toHaveLength(MAX_EX_IMPORT_MOTORS);
    expect(result.parsed.slice(-2).map(motor => motor.designation)).toEqual(['C-Later', 'C-Later']);
    expect(result.write?.imported).toEqual(['A-First', 'C-Later']);
    expect(result.error).toContain(`B-Skipped.eng: ${EX_MOTOR_COUNT_NOTE}`);
  } finally { localStorage.clear(); }
});

it('R4 tiers only the displayed notice when recovery text is in the error', async () => {
  const spy = vi.spyOn(library, 'addExMotors').mockReturnValueOnce({
    stored: false, backedUp: true, motors: [], imported: ['R99'], duplicates: ['R99'], replaced: [], burnoutChanges: [],
  });
  try {
    const result = await importMotorFiles([new File(['R99 29 100 P 0.05 0.1 Maker\n0 0\n0.5 20\n1 0'], 'r.eng')]);
    expect(result.error).toContain('recovery copy');
    expect(result.notice).toContain('R99: motors with the same name and different data were kept as separate entries.');
    expect(result.notice).not.toContain('recovery copy');
    expect(result.tier).toBe('caution');
    expect(result.noticeTier).toBe('information');
  } finally { spy.mockRestore(); }
});

it('S1c-b8 reports the old and new burn endpoints when re-import adds separate variants', async () => {
  localStorage.clear();
  try {
    const stored = library.addExMotors(library.parseEng(legacyCurve('0') + legacyCurve('P'))).motors;
    const file = new File([legacyCurve('0') + '2 0\n' + legacyCurve('P') + '2 0\n'], 'r.eng');
    const result = await importMotorFiles([file]);
    expect(result.error).toBeNull();
    expect(result.notice).toContain('1.6 s in the stored copy, 2 s in the new import');
    expect(result.notice).toContain('charge timing follows the end of the curve');
    const current = library.loadExMotors();
    expect(current.slice(0, 2)).toEqual(stored);
    expect(current.slice(2).map(m => [m.delays, library.exToMotorSpec(m, 0).times.at(-1)]))
      .toEqual([['0', 2], ['P', 2]]);
    expect((await importMotorFiles([file])).notice).not.toContain('charge timing');
  } finally { localStorage.clear(); }
});

it('S1c-b8 keeps a sole stored variant when the incoming curve adds a longer zero tail', async () => {
  localStorage.clear();
  try {
    const [stored] = library.addExMotors(library.parseEng(legacyCurve('0'))).motors;
    const before = library.exToMotorSpec(stored!, 0);
    const result = await importMotorFiles([new File([legacyCurve('0') + '2 0\n'], 'r.eng')]);

    expect(result.error).toBeNull();
    expect(result.notice).toContain('1.6 s in the stored copy, 2 s in the new import');
    expect(result.notice).toContain('kept as separate entries');
    const [original, imported] = library.loadExMotors();
    expect(original).toEqual(stored);
    expect(library.exToMotorSpec(original!, 0)).toEqual(before);
    expect(imported!.motorId).not.toBe(stored!.motorId);
    expect(library.exToMotorSpec(imported!, 0).times.at(-1)).toBe(2);
  } finally { localStorage.clear(); }
});

it('S1c-b8 gives no endpoint notice for a duplicate zero at the same time', async () => {
  localStorage.clear();
  try {
    library.addExMotors(library.parseEng(legacyCurve('0') + legacyCurve('P')));
    const result = await importMotorFiles([new File([legacyCurve('0') + '1.6 0\n'], 'r.eng')]);

    expect(result.error).toBeNull();
    expect(result.notice).not.toContain('charge timing');
    expect(library.loadExMotors().map(m => library.exToMotorSpec(m, 0).times.at(-1)))
      .toEqual([1.6, 1.6, 1.6]);
  } finally { localStorage.clear(); }
});

const origin = '<eng-data t="0" f="0" m="100"/>';
const burn = '<eng-data t="0.5" f="20" m="80"/>';
const end = '<eng-data t="1.6" f="0" m="50"/>';
const tail = '<eng-data t="2.0" f="0" m="50"/>';

it.each([
  ['cross-format .eng to .rse', legacyCurve('0'), 'r.eng', rseCurve(origin + burn + end + tail)],
  ['reordered .rse', rseCurve(origin + burn + end), 'r.rse', rseCurve(tail + burn + origin + end)],
  ['manual-mass .rse', rseCurve(origin + burn + end, true), 'r.rse', rseCurve(origin + burn + end + tail, true)],
  ['cross-format delay 0 to 0.0', legacyCurve('0'), 'r.eng', rseCurve(origin + burn + end + tail, false, '0.0')],
  ['cross-format plugged delay P to 100', legacyCurve('P'), 'r.eng', rseCurve(origin + burn + end + tail, false, '100')],
  ['shorter curve with different thrust', legacyCurve('0') + '2 0\n', 'r.eng',
    rseCurve(origin + burn.replace('f="20"', 'f="25"') + end), 2, 1.6],
] as const)('S1c-b8 preserves the stored curve when the endpoint changes in a %s re-import',
  async (_, oldText, oldName, newText, storedEnd: number = 1.6, importedEnd: number = 2) => {
    localStorage.clear();
    try {
      const first = await importMotorFiles([new File([oldText], oldName)]);
      expect(first.error).toBeNull();
      const [stored] = library.loadExMotors();
      const before = library.exToMotorSpec(stored!, 0);
      expect(before.times.at(-1)).toBe(storedEnd);

      const result = await importMotorFiles([new File([newText], 'r.rse')]);
      expect(result.error).toBeNull();
      const current = library.loadExMotors();
      expect(current).toHaveLength(2);
      const [original, imported] = current;
      expect(original).toEqual(stored);
      expect(library.exToMotorSpec(original!, 0)).toEqual(before);
      expect(imported!.motorId).not.toBe(stored!.motorId);
      expect(library.exToMotorSpec(imported!, 0).times.at(-1)).toBe(importedEnd);
      expect(result.notice).toContain(`${storedEnd} s in the stored copy, ${importedEnd} s in the new import`);
      expect(result.notice).toContain('kept as separate entries');
    } finally { localStorage.clear(); }
  });

it.each(['1.6', '1.6000000000005'])('S1c-b8 replaces a changed pre-endpoint mass in place at %s s', async time => {
  localStorage.clear();
  try {
    const [stored] = library.addExMotors(library.parseRse(rseCurve(origin + burn + end, true))).motors;
    const before = library.exToMotorSpec(stored!, 0);
    const text = rseCurve(origin + burn.replace('m="80"', 'm="75"') + end.replace('1.6', time), true);
    const result = await importMotorFiles([new File([text], 'r.rse')]);

    expect(result.error).toBeNull();
    expect(result.notice).toContain('1 replaced');
    expect(result.notice).not.toContain('charge timing');
    const current = library.loadExMotors();
    expect(current.map(m => m.motorId)).toEqual([stored!.motorId]);
    const after = library.exToMotorSpec(current[0]!, 0);
    expect(after.times).toEqual([...before.times.slice(0, -1), Number(time)]);
    expect(after.masses[1]).toBeCloseTo(0.075);
    expect(after.masses[1]).not.toBe(before.masses[1]);
  } finally { localStorage.clear(); }
});

it('S1c-b8 reuses the exact variant even when another stored endpoint differs', async () => {
  localStorage.clear();
  try {
    const first = legacyCurve('0');
    const second = legacyCurve('0') + '2 0\n';
    const stored = library.addExMotors(library.parseEng(first + second)).motors;
    const result = await importMotorFiles([new File([second], 'r.eng')]);

    expect(result.error).toBeNull();
    expect(result.notice).toContain('1 replaced');
    expect(result.notice).not.toContain('charge timing');
    expect(library.loadExMotors().map(m => [m.motorId, m.samples]))
      .toEqual(stored.map(m => [m.motorId, m.samples]));
  } finally { localStorage.clear(); }
});

it('S1c-b8 names the differing endpoint when only one stored variant matches the new time', async () => {
  localStorage.clear();
  try {
    const first = legacyCurve('0');
    library.addExMotors(library.parseEng(first + first + '2 0\n'));
    const result = await importMotorFiles([new File([first.replace('0.5 20', '0.5 25')], 'r.eng')]);

    expect(result.error).toBeNull();
    expect(result.notice).toContain('2 s in the stored copy, 1.6 s in the new import');
    expect(library.loadExMotors().map(m => library.exToMotorSpec(m, 0).times.at(-1))).toEqual([1.6, 2, 1.6]);
  } finally { localStorage.clear(); }
});
