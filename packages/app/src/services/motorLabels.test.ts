import { describe, expect, it } from 'vitest';
import { displayMotorManufacturer } from './motorDb.js';
import { exToDbEntry, exToMotorSpec, parseEng } from './exMotors.js';
import { mountMotorFromDb } from './motorMatch.js';
import { restoreMotorLabels, motorTooltip, loadoutMotorNames, motorEntryForIdentity, designationForMotorIdentity, mountedDelayEntry, mountedMotorName } from './motorLabels.js';

import { batchMotorNames, candidateIdentity } from './batchSweep.js';
import { orkMotorDelay } from './orkExportMotors.js';
import { catalogueSuffixPair, labelMotor } from './motorLabels.testSupport.js';
import { testMotor } from './autoDelay.testSupport.js';
import { changedMotorsInDesign, diffCatalogue } from './catalogueOverlay.js';
import { nameIncludesMotorDelay, stripDelay } from './designationText.js';
import { delayPolicy, motorDelayFacts } from './motorDelayPolicy.js';

it('OR2611-EXIT-1 identifies historical file and library motors when no definition is available', () => {
  expect(motorEntryForIdentity(`ex:file-${'1'.repeat(32)}-fixture`, [])).toMatchObject({ designation: 'motor from a design file' });
  expect(motorEntryForIdentity('ex:file-fixture', [])).toMatchObject({ designation: 'experimental motor (no longer in your library)' });
  expect(motorEntryForIdentity('ex:missing-fixture', [])).toMatchObject({ designation: 'experimental motor (no longer in your library)' });
});

function delayFixture(designation: string, delay: number, { autoDelay = false, type = 'reload', caseInfo, delays = '4,6,8,10' }:
  { autoDelay?: boolean; type?: string; caseInfo?: string; delays?: string } = {}) {
  const row = { ...labelMotor(designation, 'AeroTech', `${designation}-offline-fixture`), type, caseInfo, delays };
  const { spec, ignition } = testMotor(autoDelay, delay);
  const motor = mountMotorFromDb(row, { ...spec, designation }, delay, ignition, { autoDelay });
  return { row, motor };
}

it('describes an old Auto selection on a verified glider as plugged', () => {
  const { motor } = delayFixture('K480W', 8, { autoDelay: true, type: 'reload', delays: '4,6,8,P' });
  expect(motorTooltip(motor, [])).toBe('AeroTech K480W-PS, plugged (K480W-PS)');
});

it('gives a motor stored as plugged only its delays once it is known to be sold with a charge', () => {
  // v0.235 to v0.253 stored the single-use E6 as the plugged E6-RCT reload.
  const row = { ...labelMotor('E6', 'AeroTech'), type: 'SU' as const, delays: '4,6,8,P' };
  const { spec, ignition } = testMotor(false, Infinity);
  const fresh = mountMotorFromDb(row, { ...spec, designation: 'E6' }, Infinity, ignition, { autoDelay: false });
  const stored = { ...fresh, label: 'E6-RCT', meta: { ...fresh.meta, label: 'E6-RCT', availableDelays: [Infinity] } };
  const restored = restoreMotorLabels({ mount: stored }, [row]).mount!;
  expect(restored).toMatchObject({ label: 'E6-P', meta: { availableDelays: [4, 6, 8, Infinity] } });
  expect(restored.spec.ejectionDelay).toBe(Infinity);
  // Auto that has not flown yet is saved with its charge, where the old list saved it plugged.
  const onAuto = (mm: Parameters<typeof orkMotorDelay>[0]) => orkMotorDelay({ ...mm, spec: { ...mm.spec, ejectionDelay: 8 }, meta: { ...mm.meta, autoDelay: true } }, undefined).delay;
  expect([onAuto(stored), onAuto(restored)]).toEqual([Infinity, 8]);
  expect(restoreMotorLabels({ mount: restored }, [row]).mount).toBe(restored);
  // A motor that is still plugged only, one missing from the catalogue and an imported one keep what they stored.
  const glider = { ...labelMotor('E6-RCT', 'AeroTech'), type: 'reload' as const, delays: 'P' };
  const kept = mountMotorFromDb(glider, { ...spec, designation: 'E6-RCT' }, Infinity, ignition, { autoDelay: false });
  expect(restoreMotorLabels({ mount: kept }, [glider]).mount!.meta.availableDelays).toEqual([Infinity]);
  expect(restoreMotorLabels({ mount: stored }, []).mount!.meta.availableDelays).toEqual([Infinity]);
});

it.each([['H128W', 3, 'H128W'], ['J615ST-20A', 13, 'J615ST']] as const)(
  'strips the simulation setting on %s from hardware names and legacy catalogue matches', (designation, delay, name) => {
    const { row, motor } = delayFixture(designation, delay);
    expect(motor.label).toBe(`${name} — Custom (simulation), ${delay} s`);
    expect(mountedMotorName(motor, [])).toBe(name);
    expect(stripDelay(motor.label)).toBe(name);
    const overlay = diffCatalogue([row], [{ ...row, totalWeightG: row.totalWeightG! + 2 }]);
    expect(changedMotorsInDesign(overlay, [{ label: motor.label, manufacturer: 'AeroTech' }]))
      .toMatchObject([{ motorId: row.motorId }]);
  });

it('recognizes a displayed LMS or DMS setting without repeating its delay', () => {
  expect(nameIncludesMotorDelay('G77-7R/L', 7)).toBe(true);
  expect(nameIncludesMotorDelay('G77-7R/L (Loadable)', 4)).toBe(false);
  expect(nameIncludesMotorDelay('G80T-14A set to 9 s', 9)).toBe(true);
  expect(stripDelay('G80T-14A set to 9 s')).toBe('G80T-14A');
});

it('validates stored caseInfo before using it for offline delay policy', () => {
  const { row, motor } = delayFixture('F99T', 8, { caseInfo: 'RMS-29/40-120' });
  const saved = { ...motor, meta: { ...motor.meta, delayPolicyMotor: motorDelayFacts(row) } };
  expect(delayPolicy(mountedDelayEntry(saved, [])).kind).toBe('unknown');
  const bad = { ...saved, meta: { ...saved.meta, delayPolicyMotor: { ...saved.meta.delayPolicyMotor, caseInfo: 3 as never } } };
  expect(mountedDelayEntry(bad, [])).not.toHaveProperty('caseInfo');
  expect(delayPolicy(mountedDelayEntry(bad, [])).kind).toBe('adjustable');
});

describe('Round 4 loadout motor identities', () => {
  it('Round 7 preserves quoted motor names on unquoted loadout surfaces', () => {
    expect(loadoutMotorNames([{ designation: '“K500”\n', manufacturerAbbrev: 'Home”' }], [])).toEqual(['“K500”']);
    expect(loadoutMotorNames(['Home”', 'Other”'].map(manufacturerAbbrev => ({ designation: '“K500”', manufacturerAbbrev })), []))
      .toEqual(['Home” “K500”', 'Other” “K500”']);
  });
  it('distinguishes EX definitions with the same maker and designation without exposing their real makers', () => {
    const motors = ['alpha', 'beta'].map(id => ({ designation: 'K500', manufacturerAbbrev: 'EX', motorId: `ex:${id}`,
      realManufacturer: 'Private maker' }));
    expect(loadoutMotorNames(motors)).toEqual(['EX K500 (1)', 'EX K500 (2)']);
    expect(loadoutMotorNames([motors[0]!, motors[0]!])).toEqual(['K500', 'K500']);
  });
  it('retains synthetic catalogue clash distinctions', () => {
    const motors = ['229H255-14A', '315H255-14A'].map(d => labelMotor(d, 'Cesaroni'));
    const labels = loadoutMotorNames(motors, motors);
    expect(new Set(labels).size).toBe(motors.length);
    for (const label of labels) expect(label).toMatch(/^\d+H255$/);
  });
  it('strips catalogue delay suffixes even when different makers need prefixes', () => {
    const delayed = labelMotor('381I224-15A', 'Cesaroni');
    const sameName = { designation: 'I224', manufacturerAbbrev: 'Other', motorId: 'other-i224' };
    expect(loadoutMotorNames([delayed, sameName], [delayed])).toEqual(['Cesaroni I224', 'Other I224']);
  });
  it('treats non-catalogue maker/designation identities as one motor regardless of delay or ids', () => {
    const motors = ['one', 'two'].map(motorId => ({ designation: 'C6-5', manufacturerAbbrev: 'Acme', motorId }));
    expect(loadoutMotorNames(motors)).toEqual(['C6', 'C6']);
  });
});

describe('Round 5 readable motor names', () => {
  it('Round 6 allocates collision ordinals independently of input order, including reserved names', () => {
    const entries = [
      { designation: 'K500', manufacturerAbbrev: 'EX', motorId: 'ex:beta' },
      { designation: 'K500', manufacturerAbbrev: 'EX', motorId: 'ex:alpha' },
      { designation: 'EX K500 (1)', motorId: 'reserved' },
    ];
    const names = ['EX K500 (3)', 'EX K500 (2)', 'EX K500 (1)'];
    expect(loadoutMotorNames(entries, [])).toEqual(names);
    for (const indices of [[2, 1, 0], [1, 0, 2], [0, 2, 1]]) {
      expect(loadoutMotorNames(indices.map(i => entries[i]!), [])).toEqual(indices.map(i => names[i]));
    }
  });
  it.each([['D5', 'D5-P'], ['B4', 'B4-4']])('preserves synthetic catalogue suffix distinction %s / %s', (a, b) => {
    const motors = [a, b].map(designation => labelMotor(designation));
    expect(loadoutMotorNames(motors, motors)).toEqual([`Acme ${a}`, `Acme ${b}`]);
    expect(designationForMotorIdentity(motors[1]!.motorId, motors)).toBe(b);
    expect(designationForMotorIdentity(`Acme/${b}`, motors)).toBe(b);
  });
  it('Dec21:S5a-g3 preserves a structurally selected shipped suffix pair', () => {
    if (!catalogueSuffixPair) throw new Error('Motor label integration requires a shipped same-maker base and suffix pair.');
    const motors = [...catalogueSuffixPair];
    expect(loadoutMotorNames(motors)).toEqual(motors.map(m => `${m.manufacturerAbbrev} ${m.designation}`));
    expect(designationForMotorIdentity(motors[1]!.motorId)).toBe(motors[1]!.designation);
  });
  it('uses readable raw names for uncatalogued reloads and groups delay variants', () => {
    expect(loadoutMotorNames(['229H255-14A', '315H255-14A'].map(designation => ({ designation, manufacturerAbbrev: 'Cesaroni' })), []))
      .toEqual(['Cesaroni 229H255', 'Cesaroni 315H255']);
    expect(loadoutMotorNames(['Estes/C6-5', 'Estes/C6-7'].map(id => motorEntryForIdentity(id, [])), []))
      .toEqual(['C6', 'C6']);
  });
  it('uses ordinals for removed catalogue identities without leaking hashes', () => {
    const identities = ['0123456789abcdef01234567', '0123456789abcdef01234568'];
    expect(loadoutMotorNames(identities.map(id => motorEntryForIdentity(id, [])), []))
      .toEqual(['unknown motor (1)', 'unknown motor (2)']);
  });
  it('never presents an opaque id or serialized key as an unresolved motor name', () => {
    const identities = ['removed-catalogue-row', JSON.stringify(['Cesaroni', '229H255-14A']), JSON.stringify(['Cesaroni', '229/H255-14A'])];
    expect(loadoutMotorNames(identities.map(id => motorEntryForIdentity(id, [])), []))
      .toEqual(['unknown motor (3)', 'unknown motor (2)', 'unknown motor (1)']);
  });
  it('uses ordinals when catalogue records have exactly the same raw designation', () => {
    const motors = ['id-one', 'id-two'].map(motorId => labelMotor('C6', 'Acme', motorId));
    expect(loadoutMotorNames(motors, motors)).toEqual(['Acme C6 (1)', 'Acme C6 (2)']);
  });
});

it.each(['5', true, null])('never calls invalid live delay %j plugged in its tooltip', delay => {
  const ex = parseEng('C6 18 70 5 0.01 0.02 Home\n0 0\n0.5 6\n1 0')[0]!;
  const mm = mountMotorFromDb(exToDbEntry(ex), exToMotorSpec(ex, 5), 5, { event: 'automatic', delay: 0 }, { exMotorId: ex.motorId });
  Object.assign(mm.spec, { ejectionDelay: delay });
  expect(motorTooltip(mm)).toContain('unknown delay');
  expect(motorTooltip(mm)).not.toContain('plugged');
});

describe('EX maker labels — @atestani, TRF #162, 2026-10-06', () => {
  const ex = parseEng('F67 28.6 127 6 0.0430 0.1120 Enerjet\n0 0\n0.5 67\n1.2 0\n')[0]!;

  it.each([['Enerjet', 'Enerjet (EX)'], [' Enerjet ', 'Enerjet (EX)'], ['EX', 'EX'], [' ex ', 'EX'], ['', 'EX'], [undefined, 'EX']])(
    'shows maker %s as %s', (realManufacturer, expected) => {
      expect(displayMotorManufacturer({ manufacturerAbbrev: 'EX', realManufacturer })).toBe(expected);
    });

  it.each([7, { toString: 0 }, null])('ignores a stored maker %j that is not text', realManufacturer => {
    expect(displayMotorManufacturer({ manufacturerAbbrev: 'EX', realManufacturer: realManufacturer as never })).toBe('EX');
    expect(displayMotorManufacturer({ manufacturerAbbrev: 'AeroTech', realManufacturer: realManufacturer as never })).toBe('AeroTech');
  });

  it('keeps catalogue makers unchanged', () => {
    expect(displayMotorManufacturer({ manufacturerAbbrev: 'AeroTech', realManufacturer: 'ignored' })).toBe('AeroTech');
  });

  it('shows the captured maker in the vitals tooltip without changing EX identity', () => {
    const db = exToDbEntry(ex);
    const mm = mountMotorFromDb(db, exToMotorSpec(ex, 9), 9, { event: 'automatic', delay: 0 }, { exMotorId: ex.motorId });
    expect(motorTooltip(mm)).toBe('Enerjet (EX) F67, 9 s delay (F67-9)');
    expect(mm.meta.manufacturer).toBe('EX');
    expect(mm.meta.exMotorId).toBe(ex.motorId);
  });

  it('keeps EX for an old session without a captured maker', () => {
    const { exDefinition: _definition, ...spec } = exToMotorSpec(ex, 9);
    const mm = mountMotorFromDb(exToDbEntry(ex), spec, 9, { event: 'automatic', delay: 0 }, { exMotorId: ex.motorId });
    expect(motorTooltip(mm)).toBe('EX F67, 9 s delay (F67-9)');
  });

  it('names each batch candidate by its maker while keeping its identity', () => {
    const db = exToDbEntry(ex);
    const other = exToDbEntry({ ...ex, motorId: 'ex:other-f67', realManufacturer: 'Other' });
    expect([...batchMotorNames([db, other]).values()]).toEqual(['Enerjet (EX) F67', 'Other (EX) F67']);
    expect([...batchMotorNames([db, other], false).values()]).toEqual([
      `EX F67 [${db.motorId}]`, `EX F67 [${other.motorId}]`,
    ]);
    expect(candidateIdentity(db)).toBe(ex.motorId);
    expect(db.manufacturerAbbrev).toBe('EX');
  });
});

it.each(['tooltip', 'delay', 'restore', 'config'])('lane C S1c-1 keeps the H100 snapshot name through %s', async path => {
  const { withDelay } = await import('./mountDelayEdits.js');
  const { planConfigSwitch } = await import('./importApply.js');
  const source = parseEng('E20 29 100 5 0.05 0.1 Home\n0 0\n0.5 40\n1 0')[0]!;
  const ex = { ...source, flightSnapshot: {
    designation: 'H100', diameter: 0.054, length: 0.3, cgX: 0.15,
    times: [0, 1, 2], thrusts: [0, 200, 0], masses: [0.5, 0.4, 0.3],
  } };
  const mm = mountMotorFromDb(exToDbEntry(ex), exToMotorSpec(ex, 5), 5,
    { event: 'automatic', delay: 0 }, { exMotorId: ex.motorId });
  if (path === 'tooltip') expect(motorTooltip(mm)).toBe('Home (EX) H100, 5 s delay (H100-5)');
  if (path === 'delay') expect(withDelay(mm, 7).label).toBe('H100-7');
  const stale = { ...mm, label: 'E20-5', meta: { ...mm.meta, label: 'E20-5' } };
  if (path === 'restore') expect(restoreMotorLabels({ mount: stale }).mount!.label).toBe('H100-5');
  const cfg = { id: 'b', name: 'B', isDefault: false, motors: { mount: stale } };
  const switched = planConfigSwitch({ savedConfigs: [cfg], activeConfigId: null,
    mountMotors: {}, unmatchedRefs: {}, tree: { components: [] } }, cfg,
    { mass: n => String(n), length: n => String(n) });
  if (path === 'config') expect(switched.mountMotors.mount!.label).toBe('H100-5');
  expect(switched.mountMotors.mount!.spec).toBe(mm.spec);
});

it.each([
  [{ designation: 'Broken', realManufacturer: 'Home' }, 'Broken'],
  [{ designation: 'E20', realManufacturer: 'Home', flightSnapshot: { designation: 'H100' } }, 'H100'],
  [{ designation: 42 }, 'E20'],
  [{ designation: '' }, 'E20'],
] as const)('round1 labels damaged autosave definition %j without reading curve arrays', (definition, name) => {
  const source = parseEng('E20 29 100 5 0.05 0.1 Home\n0 0\n0.5 40\n1 0')[0]!;
  const spec = { ...exToMotorSpec(source, 5), exDefinition: JSON.parse(JSON.stringify(definition)) };
  const mm = mountMotorFromDb(exToDbEntry(source), spec, 5,
    { event: 'automatic', delay: 0 }, { exMotorId: source.motorId });
  const restored = restoreMotorLabels({ mount: mm });
  expect(restored.mount!.label).toBe(`${name}-5`);
  expect(motorTooltip(mm)).toContain(`${name}, 5 s delay (${name}-5)`);
  expect(restored.mount!.spec).toBe(spec);
});

it.each([
  ['F25W (Custom simulation, 7 s)', 7, 8],
  ['1/2A2 (Custom simulation, plugged)', Infinity, 4],
  ['H128W — Custom (simulation), 3 s', 3, 6],
] as const)('recognizes the matching custom setting in %s', (name, delay, differentDelay) => {
  expect(nameIncludesMotorDelay(name, delay)).toBe(true);
  expect(nameIncludesMotorDelay(name, differentDelay)).toBe(false);
});
