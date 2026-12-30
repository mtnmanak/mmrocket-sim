import { describe, expect, it } from 'vitest';
import type { RocketTree } from '@online-openrocket/engine';
import type { MountMotor, SavedConfig } from '../model/design.js';
import type { OrkMotorRef } from './orkFile.js';
import { testMotor } from './autoDelay.testSupport.js';
import { assignMotorRecords, planMotorAssignment, retireLoadoutNote } from './motorAssignment.js';
import { padMassSetKey } from './configSync.js';
import { catalogueMotorMass, hardwareMass } from './hardwareMass.js';
import { infoLine } from './importNotes.js';
import { exToMotorSpec, parseEng } from './exMotors.js';

const tree: RocketTree = { components: [
  { type: 'stage', id: 'upper', children: [{ type: 'innertube', id: 'a', motorMount: true }] },
  { type: 'stage', id: 'lower', children: [{ type: 'innertube', id: 'b', motorMount: true }] },
] };
const pickedMotor = testMotor(false, 5);
const picked = { ...pickedMotor, meta: { ...pickedMotor.meta, manufacturer: 'Test' } };

it('does not rank loaded mounts when a peer assignment drops no file reference', () => {
  const mounts = Array.from({ length: 32 }, (_, i) => ({ type: 'innertube' as const, id: `mount-${i}`, motorMount: true }));
  let visits = 0;
  const tree: RocketTree = { components: [{ type: 'stage', get children() { visits++; return mounts; } }] };
  let motors: Record<string, MountMotor> = { [mounts[0]!.id]: picked };
  for (const mount of mounts.slice(1)) {
    motors = assignMotorRecords(motors, tree, mount.id, { fresh: picked, droppedRef: undefined, remainingRefs: {} });
  }
  expect(Object.keys(motors)).toEqual(mounts.map(mount => mount.id));
  expect(visits).toBe(0);
});
const ref: OrkMotorRef = { mountId: 'a', designation: 'test', manufacturer: 'Test',
  diameter: 0.029, length: 0.1, delay: 5, padMassKg: 2 };
const configs: SavedConfig[] = [{ id: 'A', name: 'Imported', isDefault: true, motors: {}, motorLoadoutRefusal: 'ambiguous' }];
const input = () => ({ tree, targetMountId: 'a', label: picked.label, spec: picked.spec,
  meta: { ...picked.meta, propellant: 'APCP' }, refs: { a: ref }, savedConfigs: configs, activeConfigId: 'A',
  massText: (kg: number) => `${kg} kg`, exitText: (m: number) => `${m * 1000} mm`,
  statedWeightText: { mass: (kg: number) => `${kg} kg`, length: (m: number) => `${m} m` } });

const statedExit = 0.00734;
const motorRef: OrkMotorRef = { designation: 'J33N', manufacturer: 'AeroTech', diameter: 0.054,
  length: 0.25, delay: 5, statedNozzleExitM: statedExit };

function exPick(maker = 'AeroTech', lengthMm = 250, name = 'J33N') {
  const ex = parseEng(`${name} 54 ${lengthMm} 5 0.2 0.647 ${maker}\n0 0\n1 30\n2 0`)[0]!;
  return { ...picked, label: name, spec: exToMotorSpec(ex, 5),
    meta: { label: name, manufacturer: 'EX', motorId: ex.motorId, exMotorId: ex.motorId } };
}

it.each(['a', 'b'])('S7e-b3 retires the set weighing held on %s after replacing an EX booster case', holder => {
  const booster = exPick();
  const loaded: Record<string, MountMotor> = { a: picked, b: booster };
  const prev = { ...loaded, [holder]: { ...loaded[holder]!, padMassKg: 2, padMassWeighedWith: padMassSetKey(tree, loaded) } };
  const assign = (changeLength: boolean) => {
    const spec = { ...booster.spec, length: booster.spec.length + (changeLength ? 0.03 : 0),
      masses: booster.spec.masses.map(mass => mass + 0.03) };
    const plan = planMotorAssignment({ ...input(), ...booster, targetMountId: 'b', spec, refs: {}, replaced: booster });
    return { next: assignMotorRecords(prev, tree, 'b', plan), plan };
  };
  const same = assign(false);
  expect(same.next[holder]?.padMassKg).toBe(2);
  expect(same.plan.padMassNote).toBeUndefined();
  const changed = assign(true);
  expect.soft(changed.next[holder]).not.toHaveProperty('padMassKg');
  expect.soft(changed.next[holder]).not.toHaveProperty('padMassWeighedWith');
  expect.soft(changed.plan.padMassNote).toContain('Re-weigh');
  expect(changed.plan.padMassTier).toBe('caution');
  if (holder === 'a') {
    const computedDryMassKg = 2 - catalogueMotorMass(tree, Object.entries(loaded))! - 0.05;
    const hardware = (motors: Record<string, MountMotor>) => hardwareMass({
      tree, computedDryMassKg, measuredDryMassKg: null, motors: Object.entries(motors), primaryMountId: 'a',
      padMassKg: motors.a?.padMassKg, weighedWith: motors.a?.padMassWeighedWith, currentSetKey: padMassSetKey(tree, motors),
    });
    const retained = hardware(same.next);
    expect(retained.state === 'ok' && retained.perMotorShiftKg).toBeCloseTo(0.02, 10);
    expect(hardware(changed.next)).toEqual({ state: 'none', why: 'no-pad-mass' });
  }
});

it.each(['AeroTech', 'AT'])('OR2611-EXIT-1 carries the unmatched exit when hand-loading %s', maker => {
  const pick = exPick(maker);
  const plan = planMotorAssignment({ ...input(), ...pick, refs: { a: motorRef } });
  expect(plan.fresh.meta.statedNozzleExitM).toBe(statedExit);
  expect(plan.exitNote).toBeUndefined();
  expect(pick.meta).not.toHaveProperty('statedNozzleExitM');
});

it.each([exPick('Kuhns'), exPick('AeroTech', 270)])('OR2611-EXIT-1 cautions on a same-name mismatch', pick => {
  const plan = planMotorAssignment({ ...input(), ...pick, refs: { a: { ...motorRef, padMassKg: 2 } } });
  expect(plan.fresh.meta.statedNozzleExitM).toBeUndefined();
  expect(plan.exitNote).toBe('The file states a nozzle exit of 7.34 mm for the AeroTech J33N. '
    + 'The motor you loaded differs in maker or case size, so that exit is not used.');
  expect(plan.padMassTier).toBe('caution');
  expect(plan.padMassNote).toContain('Re-weigh');
});

it('says why an exit wider than the loaded case is not used, for the same motor and for another case size', () => {
  const same = planMotorAssignment({ ...input(), ...exPick(), refs: { a: { ...motorRef, statedNozzleExitM: 0.06 } } });
  expect(same.fresh.meta.statedNozzleExitM).toBeUndefined();
  expect(same.exitNote).toBe('Motor “J33N”: the file states a 60 mm nozzle exit, but the case is 54 mm wide. The app ignored this exit. '
    + 'If the motor has a nozzle extension, type the stage’s nozzle exit on Motors & Configuration.');
  const wider = planMotorAssignment({ ...input(), ...exPick(), refs: { a: { ...motorRef, diameter: 0.075, statedNozzleExitM: 0.06 } } });
  expect(wider.exitNote).toContain('differs in maker or case size');
});

it('OR2611-EXIT-1 skips the exit and the caution for another designation or an unknown exit', () => {
  for (const plan of [
    planMotorAssignment({ ...input(), ...exPick('AeroTech', 250, 'J99X'), refs: { a: motorRef } }),
    planMotorAssignment({ ...input(), ...exPick(), refs: { a: { ...motorRef, statedNozzleExitM: 0 } } }),
  ]) {
    expect(plan.fresh.meta.statedNozzleExitM).toBeUndefined();
    expect(plan.exitNote).toBeUndefined();
  }
});

it('OR2611-EXIT-1 carries a mounted file exit only for a matching EX replacement', () => {
  const original = exPick();
  const ex = { ...original.spec.exDefinition!, motorId: 'ex:file-fixture', origin: 'design-file' as const };
  const replaced = { ...original, spec: exToMotorSpec(ex, 5),
    meta: { ...original.meta, motorId: ex.motorId, exMotorId: ex.motorId, statedNozzleExitM: statedExit } };
  const state = { ...input(), refs: {}, replaced };
  const own = exPick('AT');
  expect(planMotorAssignment({ ...state, ...own }).fresh.meta.statedNozzleExitM).toBe(statedExit);
  const wrong = planMotorAssignment({ ...state, ...exPick('Kuhns') });
  expect(wrong.fresh.meta.statedNozzleExitM).toBeUndefined();
  expect(wrong.exitNote).toContain('differs in maker or case size');
  expect(planMotorAssignment({ ...state, ...exPick('AeroTech', 270) }).fresh.meta.statedNozzleExitM).toBeUndefined();
  expect(planMotorAssignment({ ...state, ...own, meta: { ...own.meta, statedNozzleExitM: 0.008 } })
    .fresh.meta.statedNozzleExitM).toBe(0.008);
  expect(planMotorAssignment({ ...state, ...own, refs: { a: { ...motorRef, statedNozzleExitM: undefined } } })
    .fresh.meta.statedNozzleExitM).toBeUndefined();
});

it('OR2611-EXIT-1 uses the weighing identity for a catalogue pick over a reference only', () => {
  const { spec } = exPick();
  const catalogue = { ...picked, spec, meta: { ...picked.meta, manufacturer: 'AeroTech' } };
  expect(planMotorAssignment({ ...input(), ...catalogue, refs: { a: motorRef } }).fresh.meta.statedNozzleExitM)
    .toBe(statedExit);
  const replaced = { ...catalogue, meta: { ...catalogue.meta, statedNozzleExitM: statedExit } };
  const plan = planMotorAssignment({ ...input(), ...catalogue, refs: {}, replaced });
  expect(plan.fresh.meta.statedNozzleExitM).toBeUndefined();
  expect(plan.exitNote).toBeUndefined();
});

it('round 2 #7 takes a catalogue exit across delay suffixes while leaving pad mass strict', () => {
  const { spec } = exPick('AeroTech', 250, 'K455NW');
  const catalogue = { ...picked, spec, meta: { ...picked.meta, manufacturer: 'AeroTech' } };
  const plan = planMotorAssignment({ ...input(), ...catalogue,
    refs: { a: { ...motorRef, designation: 'K455NW-17', padMassKg: 2 } } });
  expect(plan.fresh.meta.statedNozzleExitM).toBe(statedExit);
  expect(plan.padMassNote).toContain('Re-weigh');
});

it('round 2 #7 trusts a matching EX id without maker or case metadata', () => {
  const pick = exPick();
  const plan = planMotorAssignment({ ...input(), ...pick,
    refs: { a: { ...motorRef, exMotorId: pick.meta.exMotorId, manufacturer: '', length: 0 } } });
  expect(plan.fresh.meta.statedNozzleExitM).toBe(statedExit);
});

it('round 4 compares the case diameter, also under the same EX id', () => {
  const pick = exPick();
  const narrow = { ...pick, spec: { ...pick.spec, diameter: 0.038 } };
  for (const refs of [{ a: motorRef }, { a: { ...motorRef, exMotorId: pick.meta.exMotorId } }]) {
    const plan = planMotorAssignment({ ...input(), ...narrow, refs });
    expect(plan.fresh.meta.statedNozzleExitM).toBeUndefined();
    expect(plan.exitNote).toContain('differs in maker or case size');
  }
  const unknown = planMotorAssignment({ ...input(), ...pick, refs: { a: { ...motorRef, diameter: 0 } } });
  expect(unknown.exitNote).toContain('could not confirm');
});

it('round 4 gives a catalogue motor no exit from a reference to an EX motor', () => {
  const { spec } = exPick();
  const plan = planMotorAssignment({ ...input(), ...picked, spec, meta: { ...picked.meta, manufacturer: 'AeroTech' },
    refs: { a: { ...motorRef, exMotorId: 'ex:j33n' } } });
  expect(plan.fresh.meta.statedNozzleExitM).toBeUndefined();
  expect(plan.exitNote).toContain('could not confirm');
});

it.each(['EX', 'Unknown', 'Custom', '   '])('round 2 #8, #22 neither claims a difference nor names placeholder maker %j', manufacturer => {
  const plan = planMotorAssignment({ ...input(), ...exPick(), refs: { a: { ...motorRef, manufacturer } } });
  expect(plan.fresh.meta.statedNozzleExitM).toBeUndefined();
  expect(plan.exitNote).toBe('The file states a nozzle exit of 7.34 mm for J33N. '
    + 'The app could not confirm that the motor you loaded is the same one, so that exit is not used.');
});

it('round 2 #8 cannot claim that the case differs when its length was not supplied', () => {
  const plan = planMotorAssignment({ ...input(), ...exPick('Kuhns'), refs: { a: { ...motorRef, length: 0 } } });
  expect(plan.exitNote).toContain('could not confirm');
});

describe('motor assignment plan (S2-8)', () => {
  it.each(['constructor', 'toString'])('does not adopt an inherited motor reference for %s', targetMountId => {
    const plan = planMotorAssignment({ ...input(), targetMountId, refs: {} });
    expect(plan.droppedRef).toBeUndefined();
  });

  it('downgrades a grouped import receipt after its last caution is repaired', () => {
    const text = 'Loaded “test.ork”.';
    const remaining = infoLine('Kept the file settings');
    const group = { heading: text, lines: [remaining, { kind: 'refused', tier: 'caution' as const, text: 'ambiguous' }] };
    const next = retireLoadoutNote({ text: `${text}\nambiguous`, severity: 'warn', group }, configs[0]!);
    expect(next).toMatchObject({ text, severity: 'info', group: { lines: [remaining] } });
  });

  it('keeps the newer-format warning after repairing a refused loadout', () => {
    const warning = 'Warning: this file uses format 1.11 from a newer OpenRocket than the app understands. '
      + 'Some settings may be ignored or lost if you save it again.';
    const heading = 'Loaded test.ork.';
    const next = retireLoadoutNote({ text: [heading, warning, 'ambiguous'].join('\n'), severity: 'warn',
      group: { heading, lines: [infoLine(warning), { kind: 'refused', tier: 'caution', text: 'ambiguous' }] } }, configs[0]!);
    expect(next).toMatchObject({ severity: 'warn', text: [heading, warning].join('\n'),
      group: { lines: [infoLine(warning)] } });
  });

  it.each(['constructor', 'toString'])('S7d-g2 ignores an unloaded %s mount when rekeying the actual primary weighing', id => {
    const mounts: RocketTree = { components: [{ type: 'stage', id: 's', children: [
      { type: 'innertube', id, motorMount: true }, { type: 'innertube', id: 'real', motorMount: true },
      { type: 'innertube', id: 'new', motorMount: true },
    ] }] };
    const refs = { new: { ...ref, mountId: 'new', padMassKg: undefined } };
    const prev = { real: { ...picked, padMassKg: 2, padMassWeighedWith: padMassSetKey(mounts, { real: picked }, refs) } };
    const plan = planMotorAssignment({ ...input(), tree: mounts, targetMountId: 'new', refs });
    const next = assignMotorRecords(prev, mounts, 'new', plan);
    expect(next.real!.padMassWeighedWith).toBe(padMassSetKey(mounts, next, {}));
  });
  it('plans propellant ignition, reference adoption and the exact repair notice without changing inputs', () => {
    const state = input();
    const before = structuredClone({ tree, configs, ref });
    const plan = planMotorAssignment(state);
    expect(plan.fresh.ignition).toEqual({ event: 'burnout', delay: 1 });
    expect(plan.remainingRefs).toEqual({});
    expect(plan.droppedRef).toBe(ref);
    expect(plan.repairNotice).toEqual({ id: 'motor-loadout-repaired:A', severity: 'warn',
      text: 'Your motor assignment replaces the ambiguous imported loadout for “Imported”. Check all motor assignments before launching.' });
    expect(plan.padMassNote).toBe("The file's weighed pad mass (2 kg) was weighed with test, which is loaded now — it sits under test on this mount, and the line there says what it carries.");
    // A receipt: the weighing is carried (review of b9-int, finding 11).
    expect(plan.padMassTier).toBe('information');
    const next = assignMotorRecords({}, tree, 'a', plan);
    expect(next.a).toMatchObject({ padMassKg: 2, padMassWeighedWith: padMassSetKey(tree, next, {}) });
    expect({ tree, configs, ref }).toEqual(before);
  });

  it('names the original weighing when a different motor is selected and leaves unrelated notes intact', () => {
    const plan = planMotorAssignment({ ...input(), label: 'different', spec: { ...picked.spec, designation: 'different' } });
    expect(plan.padMassNote).toBe('The file’s pad mass was weighed with Test test. Re-weigh with Test different installed.');
    // The file's weighing is no longer carried: I16 Caution, as on the open (review of b9-int, finding 11).
    expect(plan.padMassTier).toBe('caution');
    expect(assignMotorRecords({}, tree, 'a', plan).a).not.toHaveProperty('padMassKg');
    expect(retireLoadoutNote({ text: 'before\nambiguous\nafter', severity: 'warn', expand: true }, plan.repairedConfig!))
      .toEqual({ text: 'before\nafter', severity: 'warn', expand: true });
    expect(retireLoadoutNote({ text: 'ambiguous', severity: 'warn' }, plan.repairedConfig!)).toBeNull();
    expect(retireLoadoutNote(null, plan.repairedConfig!)).toBeNull();
  });

  it('S7a-5 r2 names both makers when asking for a new weighing', () => {
    const state = input();
    const plan = planMotorAssignment({ ...state, meta: { ...state.meta, manufacturer: 'Another maker' } });
    expect(plan.padMassTier).toBe('caution');
    expect(plan.padMassNote).toBe('The file’s pad mass was weighed with Test test. Re-weigh with Another maker test installed.');
    expect(assignMotorRecords({}, tree, 'a', plan).a).not.toHaveProperty('padMassKg');
  });

  it('S7a-5 r2 distinguishes same-name motors by case size', () => {
    const plan = planMotorAssignment({ ...input(), spec: { ...picked.spec, length: 0.2 } });
    expect(plan.padMassNote).toContain('Test test (0.029 m × 0.1 m). Re-weigh with Test test (0.029 m × 0.2 m)');
  });

  it('S7a-5 r2 distinguishes same-name motors by EX identity', () => {
    const state = input();
    const plan = planMotorAssignment({ ...state, refs: { a: { ...ref, exMotorId: 'ex:first' } },
      meta: { ...state.meta, exMotorId: 'ex:second' } });
    expect(plan.padMassNote).toContain('Test test (EX ID ex:first). Re-weigh with Test test (EX ID ex:second)');
  });

  it('derives the primary from the updater records, preserving same-motor weighing and satisfying a later reference', () => {
    const a = planMotorAssignment({ ...input(), refs: { a: ref, b: { ...ref, mountId: 'b', padMassKg: undefined } } });
    const first = assignMotorRecords({}, tree, 'a', a);
    const b = planMotorAssignment({ ...input(), targetMountId: 'b', refs: { b: { ...ref, mountId: 'b', padMassKg: undefined } } });
    const both = assignMotorRecords(first, tree, 'b', b);
    expect(both.a!.padMassWeighedWith).toBe(padMassSetKey(tree, both, {}));
    const repick = planMotorAssignment({ ...input(), refs: {}, spec: { ...picked.spec, ejectionDelay: 8 } });
    expect(assignMotorRecords(both, tree, 'a', repick).a!.padMassKg).toBe(2);
    expect(first).not.toHaveProperty('b');
    expect(b.fresh.ignition).toEqual({ event: 'automatic', delay: 0 });
  });

  it('returns a stale RASAero mark as a bookkeeping-only repair, and no repair for ordinary designs', () => {
    expect(planMotorAssignment(input()).reconciliation).toBeNull();
    const stale = { ...tree, components: [{ ...tree.components[0]!, overrideIncludesMotor: 'test' }, tree.components[1]!] };
    const result = planMotorAssignment({ ...input(), tree: stale }).reconciliation;
    expect(result).not.toBeNull();
    expect(result!.note).toBeNull();
    // A bookkeeping-only repair says nothing, and would say it as Information.
    expect(planMotorAssignment({ ...input(), tree: stale }).reconciliationTier).toBe('information');
    // A stated weight that still holds a DIFFERENT motor is cleared: I17 Caution.
    const held = { ...tree, components: [{ ...tree.components[0]!, overrideIncludesMotor: 'Z999TEST', overrideMass: 0.5,
      overrideSubcomponentsMass: true }, tree.components[1]!] };
    const cleared = planMotorAssignment({ ...input(), tree: held });
    expect(cleared.reconciliation!.severity).toBe('warn');
    expect(cleared.reconciliationTier).toBe('caution');
    expect(result!.tree.components[0]).not.toHaveProperty('overrideIncludesMotor');
    expect(stale.components[0]).toHaveProperty('overrideIncludesMotor', 'test');
  });
});
