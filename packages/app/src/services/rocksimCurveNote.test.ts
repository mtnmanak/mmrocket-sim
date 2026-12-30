import { describe, expect, it, vi } from 'vitest';
import { exToDbEntry, parseEng } from './exMotors.js';
import { findDbMotor } from './motorDb.js';
import { matchImportedMotor } from './motorMatch.js';
import type { OrkMotorRef } from './orkFile.js';
import { rocksimCurveNote } from './rocksimCurveNote.js';
import { applyCatalogueCurveChoice, bundledOnlyFetchSpec, bundledSimFiles, headerMasses, samplesToMotorSpec } from './thrustcurve.js';

const ref = (designation = 'E15', rktBurnTimeS = 2.7225): OrkMotorRef => ({
  designation, rktBurnTimeS, manufacturer: 'AeroTech', diameter: 0, length: 0, delay: 7,
  matchContext: { source: 'rocksim' },
});
const e15 = findDbMotor('E15', undefined, undefined, 'AeroTech')!;
const syntheticMotor = exToDbEntry(parseEng('Test 29 100 7 0.05 0.1 Home\n0 0\n0.1 20\n1.293 0')[0]!);

describe('RockSim published-curve disclosure', () => {
  it('names the fixed version that the imported curve was loaded with', async () => {
    const motor = { ...syntheticMotor, designation: 'F25W', manufacturerAbbrev: 'AeroTech', motorId: 'fixture-f25' };
    const loaded = [{ time: 0, thrust: 0 }, { time: 0.1, thrust: 20 }, { time: 1.293, thrust: 0 }];
    const spec = samplesToMotorSpec(motor, loaded, 6);
    const alternative = { simfileId: 'alternative', samples: [...loaded.slice(0, -1), { time: 3, thrust: 0 }] };
    const note = await rocksimCurveNote({ ...ref('F25W', 3), delay: 6 }, motor, spec, async () => [alternative]);
    expect(note).toContain('the imported AeroTech F25-6W uses a file');
  });

  it('uses the legacy curve label only when requested', async () => {
    const motor = { ...syntheticMotor, designation: 'D13W', manufacturerAbbrev: 'AeroTech', motorId: 'fixture-d13' };
    const loaded = [{ time: 0, thrust: 0 }, { time: 0.1, thrust: 20 }, { time: 1.293, thrust: 0 }];
    const spec = samplesToMotorSpec(motor, loaded, 7);
    const files = async () => [{ simfileId: 'alternative', samples: [...loaded.slice(0, -1), { time: 3, thrust: 0 }] }];
    const source = ref(motor.designation, 3);
    expect(await rocksimCurveNote(source, motor, spec, files)).toContain('the imported AeroTech D13-7W uses a file');
    expect(await rocksimCurveNote(source, motor, spec, files, true)).toContain('the imported AeroTech D13W uses a file');
  });

  it('offers a distinct curve near the stored burnout even when the two curve ends are within the disagreement band', async () => {
    const loaded = [{ time: 0, thrust: 0 }, { time: 0.1, thrust: 20 }, { time: 1.293, thrust: 0 }];
    const spec = samplesToMotorSpec(syntheticMotor, loaded, 7);
    const samples = [{ time: 0, thrust: 0 }, { time: 0.1, thrust: 20 }, { time: 1.5, thrust: 0 }];
    const note = await rocksimCurveNote(ref('Test', 1.525), syntheticMotor, spec,
      async () => [{ simfileId: 'alternative', samples }]);
    expect(note).toContain('/simfiles/alternative/');
  });
  it('does not list the loaded curve itself when the short-burn duration bands overlap', async () => {
    const samples = [{ time: 0, thrust: 0 }, { time: 0.06, thrust: 20 }, { time: 0.12, thrust: 0 }];
    const motor = { ...syntheticMotor, motorId: 'catalogue-short' };
    const spec = applyCatalogueCurveChoice(samplesToMotorSpec(motor, samples, 7), motor.motorId, 1.25);
    expect(spec.curveScale).toBeDefined();
    const same = { simfileId: 'loaded', samples };
    const distinct = { simfileId: 'different', samples: samples.map(p => ({ ...p, thrust: p.thrust * 1.1 })) };
    const shortBurn = ref('Test', 0.2);
    expect(await rocksimCurveNote(shortBurn, motor, spec, async () => [same])).toBeUndefined();
    const note = await rocksimCurveNote(shortBurn, motor, spec, async () => [same, distinct]);
    expect(note).toContain('uses a file with 1.2 N·s ending at 0.12 s.');
    expect(note).toContain('The app scales the selected file and flies 1.25 N·s.');
    expect(note).toContain('/simfiles/different/');
    expect(note).not.toContain('/simfiles/loaded/');
  });
  it('neutralises the file designation before adding its own quote delimiters', async () => {
    const spec = await bundledOnlyFetchSpec(e15, 7);
    const note = await rocksimCurveNote(ref('E15\n\r\u2028\u2029\u202e\u200b”forged'), e15, spec);
    expect(note).toContain('Motor “E15[U+202E][U+200B][U+201D]forged”:');
    expect(note).not.toMatch(/[\r\n\u2028\u2029\u202e\u200b]/u);
  });
  it('never offers an unflyable bundled alternative', async () => {
    const spec = await bundledOnlyFetchSpec(e15, 7);
    const samples = [{ time: 0, thrust: 1 }, { time: 2.7, thrust: -1 }];
    expect(await rocksimCurveNote(ref(), e15, spec, async () => [{ simfileId: 'unflyable', samples }])).toBeUndefined();
  });
  it('names all three historical E15 alternatives while keeping the certified default', async () => {
    const spec = await bundledOnlyFetchSpec(e15, 7);
    const result = await matchImportedMotor(ref(), { fetchSpec: bundledOnlyFetchSpec });
    expect(result.motor?.spec).toEqual(spec);
    expect(result.openNote).toContain('2.72 s from ignition to burnout');
    expect(result.openNote).toContain('a file with 34.7 N·s ending at 1.76 s');
    for (const id of ['5f4294d20002e90000000284', '5f4294d20002e9000000037d', '5f4294d20002e9000000041d']) {
      expect(result.openNote).toContain(`https://www.thrustcurve.org/simfiles/${id}/`);
    }
    expect(result.openNote).toContain('cert RASP (39.7 N·s, 2.60 s');
    expect(result.openNote).toContain('cert RASP (39.9 N·s, 2.62 s');
    expect(result.openNote).toContain('user RockSim (39.8 N·s, 2.64 s');
    expect(result.openNote).toContain('user RockSim');
    expect(result.openNote).toContain('Duration alone does not identify');
    expect(result.openNote).toContain('“Import .eng/.rse/.txt”');
    expect(result.motor?.openNote).toBe(result.openNote);
  });
  it('keeps the H55 match and its existing maker warning, naming the other published file', async () => {
    const result = await matchImportedMotor({ ...ref('H55', 3.641), manufacturer: 'unknown' }, { fetchSpec: bundledOnlyFetchSpec });
    expect(result.motor?.meta.motorId).toBe('5f4294d20002310000000076');
    expect(result.openNote).toContain('out of production');
    expect(result.openNote).toContain('5f4294d20002e90000000390');
    expect(result.openNote).toContain('200.1 N·s, 3.64 s');
  });
  it('compares the actual loaded curve, including a cached alternative, not a new default pick', async () => {
    const files = await bundledSimFiles(e15.motorId);
    const f = files.find(f => f.simfileId === '5f4294d20002e9000000037d')!;
    const oldSpec = samplesToMotorSpec(e15, f.samples!, 7, headerMasses(f));
    expect(await rocksimCurveNote(ref(), e15, oldSpec)).toBeUndefined();
  });
  it('does not diagnose absent, invalid, non-RockSim or agreeing stored evidence', async () => {
    const spec = await bundledOnlyFetchSpec(e15, 7), files = vi.fn(async () => []);
    for (const stored of [undefined, NaN, Infinity, -1, 0, 1.7579, 1.8]) {
      expect(await rocksimCurveNote({ ...ref(), rktBurnTimeS: stored }, e15, spec, files)).toBeUndefined();
    }
    expect(await rocksimCurveNote({ ...ref(), matchContext: { source: 'ork' } }, e15, spec, files)).toBeUndefined();
    expect(files).not.toHaveBeenCalled();
  });
  it('requires a real published alternative near the stored duration; optional load failure stays silent', async () => {
    const spec = await bundledOnlyFetchSpec(e15, 7);
    expect(await rocksimCurveNote(ref('E15', 5), e15, spec)).toBeUndefined();
    expect(await rocksimCurveNote(ref(), e15, spec, async () => { throw Error('offline chunk'); })).toBeUndefined();
    expect(await rocksimCurveNote(ref(), e15, spec, async () => [{ samples: [{ time: 0, thrust: 0 }, { time: 2.7, thrust: 0 }] }])).toBeUndefined();
  });
});
