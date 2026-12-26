import { describe, expect, it } from 'vitest';
import type { IgnitionEvent, RocketTree } from '@online-openrocket/engine';
import { nozzleLoadAffectsFlight, nozzleLoadCaution, withFlownNozzles } from './flownNozzles.js';
import { flightBuildKeyOf } from './designDerivation.js';
import { stageMotors, type StageMotors } from './nozzleFollow.js';
import { testMotor } from './autoDelay.testSupport.js';
import { engineTree } from '../tree/treeModel.js';
import { exportOrk } from './orkFile.js';

const tree: RocketTree = { components: [{ type: 'stage', id: 's', children: [
  { type: 'innertube', id: 'm', motorMount: true },
] }] };
const loadout: StageMotors[] = [{ stageId: 's', stageName: 'Stage', motors: [
  { mountId: 'm', motorId: 'motor', count: 1, label: 'Motor' },
] }];
const exit = (t: RocketTree) => t.components[0]!['nozzleExitDiameter'];

it('KS2 r3 rebuilds a typed flight when refusing an unknown exit changes only the weights', () => {
  const design: RocketTree = { components: [{ type: 'stage', id: 's', nozzleExitDiameter: 0.03,
    children: ['m', 'n', 'bad'].map(id => ({ type: 'innertube', id, motorMount: true })) }] };
  const loads = [{ ...loadout[0]!, motors: ['m', 'n', 'bad'].map(mountId => ({
    mountId, motorId: mountId, count: 1, label: mountId,
  })) }];
  const lookup = (id: string) => id === 'bad' ? null : id === 'm' ? 0.01 : 0.02;
  const original = withFlownNozzles(design, loads, lookup).tree;
  const accepted = withFlownNozzles(design, [{ ...loads[0]!, motors: loads[0]!.motors.slice(0, 2) }], lookup).tree;
  expect(flightBuildKeyOf(accepted.components)).not.toBe(flightBuildKeyOf(original.components));
  expect(engineTree(accepted).components[0]!.children!.map(n => n['nozzleExitWeight']))
    .toEqual([0.01 ** 2, 0.02 ** 2, undefined]);
});

it('KS2 r3 typed mixed mounts wait for published shares and disclose failed-load equal shares', () => {
  const design: RocketTree = { components: [{ type: 'stage', id: 's', nozzleExitDiameter: 0.03,
    children: ['m', 'n'].map(id => ({ type: 'innertube', id, motorMount: true })) }] };
  const loads = [{ ...loadout[0]!, motors: [...loadout[0]!.motors,
    { mountId: 'n', motorId: 'other', count: 2, label: 'Other' }] }];
  const aero = { aeroMode: 'classic' as const, effectiveKbf: true };
  expect(withFlownNozzles(design, loads, () => undefined).unresolved).toBe(true);
  expect(withFlownNozzles(design, loads, () => null, () => null).unresolved).toBe(false);
  expect(nozzleLoadAffectsFlight(design, loads, () => null, aero)).toBe(true);
  expect(nozzleLoadCaution(design, loads, () => null, aero))
    .toContain('Nozzle data could not be loaded, so typed stage areas were divided equally per motor copy');
  expect(nozzleLoadCaution(design, loads, () => null, aero)).toContain('thrust and power-on drag');
  // Include never-igniting installed mounts in a typed total's lookup dependency.
  const idle = [{ ...loads[0]!, motors: loads[0]!.motors.slice(0, 1), unlitMotors: loads[0]!.motors.slice(1) }];
  expect(withFlownNozzles(design, idle, () => undefined).unresolved).toBe(true);
  expect(nozzleLoadAffectsFlight(design, idle, () => null, aero)).toBe(true);
  for (const unchanged of [loadout, [{ ...loads[0]!, motors: loads[0]!.motors.map(m => ({ ...m, motorId: 'same' })) }]]) {
    expect(withFlownNozzles(design, unchanged, () => undefined, () => null).unresolved).toBe(false);
    expect(nozzleLoadAffectsFlight(design, unchanged, () => null, aero)).toBe(false);
  }
  const off = { components: [{ ...design.components[0]!, nozzleExitDiameter: 0 }] };
  expect(withFlownNozzles(off, loads, () => undefined).unresolved).toBe(false);
  expect(nozzleLoadAffectsFlight(off, loads, () => null, aero)).toBe(false);
  expect(nozzleLoadAffectsFlight(design, loads, () => null, { ...aero, effectiveKbf: false })).toBe(false);
});

it('S7b-2 emits published per-copy weights only on the kernel flight copy', () => {
  const design: RocketTree = { components: [{ type: 'stage', id: 's', children: [
    { type: 'innertube', id: 'm', motorMount: true },
    { type: 'innertube', id: 'n', motorMount: true, cluster: '3-ring' },
  ] }] };
  const loads = [{ ...loadout[0]!, motors: [...loadout[0]!.motors,
    { mountId: 'n', motorId: 'ex:short', count: 3, label: 'Short' }] }];
  const flown = withFlownNozzles(design, loads, id => id.startsWith('ex:') ? 0.01 : 0.02).tree;
  const mounts = engineTree(flown).components[0]!.children!;
  expect(mounts.map(n => n['nozzleExitWeight'])).toEqual([0.02 ** 2, 0.01 ** 2]);
  expect(JSON.stringify(flown)).not.toContain('nozzleExitWeight');
  expect(JSON.stringify(design)).not.toContain('nozzleExitWeight');
  // Share links carry this same .ork XML, never the kernel tree.
  expect(exportOrk({ tree: flown, name: 'Flight copy' })).not.toMatch(/nozzleExitWeight|flightNozzleWeight/);
  expect(engineTree(JSON.parse(JSON.stringify(flown))).components[0]!.children!
    .map(n => n['nozzleExitWeight'])).toEqual([undefined, undefined]);
});

it('S7b-2 ignores a file-supplied weight, but includes known unlit copies in a typed total', () => {
  const design: RocketTree = { components: [{ type: 'stage', id: 's', nozzleExitDiameter: 0.03, children: [
    { type: 'innertube', id: 'm', motorMount: true, nozzleExitWeight: 999 },
    { type: 'innertube', id: 'n', motorMount: true, cluster: '3-ring', nozzleExitWeight: 999 },
  ] }] };
  expect(engineTree(design).components[0]!.children!.map(n => n['nozzleExitWeight'])).toEqual([undefined, undefined]);
  const motor = testMotor(true, 4);
  const assigned = [['m', motor], ['n', { ...motor, ignition: { event: 'never', delay: 0 } }]] as const;
  const loads = stageMotors(design, assigned);
  expect(loads[0]!.motors).toHaveLength(1);
  expect(loads[0]!.unlitMotors).toHaveLength(1);
  expect(engineTree(withFlownNozzles(design, loads, () => 0.02).tree)
    .components[0]!.children!.map(n => n['nozzleExitWeight'])).toEqual([0.02 ** 2, 0.02 ** 2]);
});

it('S7b-2 typed totals use published areas including known-unlit copies', () => {
  const design: RocketTree = { components: [{ type: 'stage', id: 's', nozzleExitDiameter: 0.03, children: [
    { type: 'innertube', id: 'm', motorMount: true },
    { type: 'innertube', id: 'n', motorMount: true, cluster: '3-ring' },
  ] }] };
  const loads: StageMotors[] = [{ ...loadout[0]!, unlitMotors: [
    { mountId: 'n', motorId: 'idle', count: 3, label: 'Idle' },
  ] }];
  for (const idleExit of [0.01, null]) {
    const flown = withFlownNozzles(design, loads, id => id === 'idle' ? idleExit : 0.02).tree;
    expect(engineTree(flown).components[0]!.children!.map(n => n['nozzleExitWeight']))
      .toEqual(idleExit === null ? [1, 1] : [0.02 ** 2, idleExit ** 2]);
    expect(exit(flown)).toBe(0.03);
  }
});

it('S7b-2 excludes automatic unlit exits without falling back to the legacy whole-stage gate', () => {
  const design: RocketTree = { components: [{ type: 'stage', id: 's', children: [
    { type: 'innertube', id: 'm', motorMount: true },
    { type: 'innertube', id: 'n', motorMount: true },
    { type: 'innertube', id: 'idle', motorMount: true },
  ] }] };
  const motor = testMotor(true, 4);
  const loads = stageMotors(design, [['m', motor], ['n', motor], ['idle', {
    ...motor, ignition: { event: 'never', delay: 0 },
  }]]);
  const flown = withFlownNozzles(design, loads, () => 0.01).tree;
  expect(engineTree(flown).components[0]!.children!.map(n => n['nozzleExitWeight'])).toEqual([0.01 ** 2, 0.01 ** 2, 0]);
  expect(exit(flown)).toBeCloseTo(Math.sqrt(2) * 0.01, 12);
});

it.each([null, 0.03])('S7b-2 uses equal weights when an exit is unknown (%s)', diameter => {
  const design: RocketTree = { components: [{ type: 'stage', id: 's', nozzleExitDiameter: diameter ?? undefined,
    children: [{ type: 'innertube', id: 'm' }, { type: 'innertube', id: 'n' }] }] };
  const loads = [{ ...loadout[0]!, motors: [...loadout[0]!.motors,
    { mountId: 'n', motorId: 'unknown', count: 3, label: 'Unknown' }] }];
  const flown = withFlownNozzles(design, loads, id => id === 'unknown' ? null : 0.02).tree;
  expect(engineTree(flown).components[0]!.children!.map(n => n['nozzleExitWeight'])).toEqual([1, 1]);
});

describe('flight-only nozzle exits', () => {
  it('Dec21:S7b-3 splits 55 mm across 29 and 54 mm casings by area when an exit is missing', () => {
    const design: RocketTree = { components: [{ type: 'stage', id: 's', nozzleExitDiameter: 0.055,
      children: ['m', 'n'].map(id => ({ type: 'innertube', id, motorMount: true })) }] };
    const motor = testMotor(true, 4);
    const loads = stageMotors(design, [['m', { ...motor, meta: { ...motor.meta, motorId: 'small' } }],
      ['n', { ...motor, meta: { ...motor.meta, motorId: 'large' }, spec: { ...motor.spec, diameter: 0.054 } }]]);
    const flown = withFlownNozzles(design, loads, () => null).tree;
    expect(engineTree(flown).components[0]!.children!.map(n => n['nozzleExitWeight'])).toEqual([0.029 ** 2, 0.054 ** 2]);
    expect(exit(flown)).toBe(0.055);
    const aero = { aeroMode: 'classic', effectiveKbf: true } as const;
    expect(nozzleLoadCaution(design, loads, () => null, aero, false)).toContain('no usable nozzle exit data');
    expect(nozzleLoadCaution(design, loads, () => undefined, aero, true)).toContain('could not be loaded');
    expect(nozzleLoadCaution(design, loads, () => 0.015, aero, false)).toBeUndefined();
  });

  it('Dec21:S7b-8 skips the lookup caution for a typed all-Never stage', () => {
    const design = { components: [{ ...tree.components[0]!, nozzleExitDiameter: 0.03 }] };
    const loads = [{ ...loadout[0]!, motors: [], unlitMotors: [
      { ...loadout[0]!.motors[0]!, caseDiameterM: 0.029 },
      { mountId: 'n', motorId: 'other', count: 1, label: 'Other', caseDiameterM: 0.054 },
    ] }];
    const aero = { aeroMode: 'classic', effectiveKbf: true } as const;
    expect(nozzleLoadCaution(design, loads, () => null, aero)).toBeUndefined();
    expect(nozzleLoadCaution(design, loads, id => id === 'other' ? null : 0.015, aero, false)).toBeUndefined();
  });
  it('S7b-11 does not blame the catalogue for a stage with an ID-less motor', () => {
    const mixed = [{ ...loadout[0]!, motors: [...loadout[0]!.motors,
      { ...loadout[0]!.motors[0]!, motorId: '', identity: 'legacy', mountId: 'legacy' }] }];
    const aero = { aeroMode: 'classic', effectiveKbf: true } as const;
    const lookup = (id: string) => id ? 0.02 : null;
    expect(exit(withFlownNozzles(tree, mixed, lookup).tree)).toBeUndefined();
    expect(nozzleLoadCaution(tree, mixed, () => null, aero)).toBeUndefined();
  });
  it('J23N r4 warns about missing data only when the nozzle model could use the complete stage', () => {
    const aero = { aeroMode: 'classic' as const, effectiveKbf: true, autoSupersonic: false };
    expect(nozzleLoadAffectsFlight(tree, loadout, () => null, aero)).toBe(true);
    expect(nozzleLoadAffectsFlight(tree, loadout, () => null, { ...aero, effectiveKbf: false })).toBe(false);
    const mixed = [{ ...loadout[0]!, motors: [...loadout[0]!.motors,
      { mountId: 'ex', motorId: 'ex:missing', count: 1, label: 'EX' }] }];
    expect(nozzleLoadAffectsFlight(tree, mixed, () => null, aero)).toBe(false);
    expect(nozzleLoadAffectsFlight(tree, mixed, id => id.startsWith('ex:') ? 0.008 : null, aero)).toBe(true);
  });
  it('Dec21:S13a-10-1 describes the failed lookup without claiming the motor had a usable exit', () => {
    const aero = { aeroMode: 'classic', effectiveKbf: true } as const;
    expect(nozzleLoadCaution(tree, loadout, () => null, aero))
      .toBe('Nozzle data could not be loaded, so the flight used no automatic exit.');
    expect(nozzleLoadCaution(tree, loadout, () => null, aero, false)).toBeUndefined();
    expect(nozzleLoadCaution(tree, loadout, () => 0.02, aero, false)).toBeUndefined();
  });
  it('Dec21:S13a-10-1 names the affected stage when a second stage uses an automatic exit', () => {
    const design: RocketTree = { components: [...tree.components, { type: 'stage', id: 'ex-stage',
      children: [{ type: 'innertube', id: 'ex', motorMount: true }] }] };
    const loads: StageMotors[] = [{ ...loadout[0]!, stageName: 'Sustainer' }, {
      stageId: 'ex-stage', stageName: 'Booster', motors: [{ mountId: 'ex', motorId: 'ex:local', count: 1, label: 'EX' }],
    }];
    const lookup = (id: string) => id === 'ex:local' ? 0.02 : null;
    const aero = { aeroMode: 'classic', effectiveKbf: true } as const;
    const flown = withFlownNozzles(design, loads, lookup).tree;
    expect(flown.components[0]!.nozzleExitDiameter).toBeUndefined();
    expect(flown.components[1]!.nozzleExitDiameter).toBeCloseTo(0.02, 12);
    expect(nozzleLoadCaution(design, loads, lookup, aero))
      .toBe('Nozzle data could not be loaded, so Sustainer flew without an automatic exit.');
  });
  it('Dec21:S13a-10-1 names the affected automatic stage alongside a typed share warning', () => {
    const design: RocketTree = { components: [...tree.components, { type: 'stage', id: 'typed', nozzleExitDiameter: 0.03,
      children: ['a', 'b'].map(id => ({ type: 'innertube', id, motorMount: true })) }] };
    const loads: StageMotors[] = [{ ...loadout[0]!, stageName: 'Sustainer' }, {
      stageId: 'typed', stageName: 'Booster', motors: ['a', 'b'].map(mountId => ({ mountId, motorId: mountId, count: 1, label: mountId })),
    }];
    const aero = { aeroMode: 'classic', effectiveKbf: true } as const;
    expect(nozzleLoadCaution(design, loads, () => null, aero))
      .toContain('Nozzle data could not be loaded, so Sustainer flew without an automatic exit.');
  });
  it('fills only the returned tree, leaving the design blank', () => {
    const result = withFlownNozzles(tree, loadout, () => 0.02, () => null);
    expect(exit(result.tree)).toBeCloseTo(0.02, 12);
    expect(exit(tree)).toBeUndefined();
    expect(result.unresolved).toBe(false);
  });
  it.each([0, 0.03])('keeps a stored value of %s, including durable OFF', value => {
    const stored = { components: [{ ...tree.components[0]!, nozzleExitDiameter: value }] };
    const flown = withFlownNozzles(stored, loadout, () => undefined, () => null);
    expect(flown.unresolved).toBe(false);
    expect(JSON.stringify(flown.tree)).toBe(JSON.stringify(stored));
    if (value === 0) expect(flown.tree).toBe(stored);
  });
  it('keeps identity when there is no motor or no published exit', () => {
    expect(withFlownNozzles(tree, [], () => 0.02).tree).toBe(tree);
    expect(withFlownNozzles(tree, loadout, () => null)).toEqual({ tree, unresolved: false });
  });
  it('never sums a partial loadout, and distinguishes pending from absent data', () => {
    const mixed = [{ ...loadout[0]!, motors: [...loadout[0]!.motors,
      { mountId: 'other', motorId: 'missing', count: 1, label: 'Other' }] }];
    expect(withFlownNozzles(tree, mixed, id => id === 'motor' ? 0.02 : null)).toEqual({ tree, unresolved: false });
    expect(withFlownNozzles(tree, mixed, id => id === 'motor' ? 0.02 : undefined)).toEqual({ tree, unresolved: true });
  });
  it('sums exit areas: four identical motors have twice one diameter', () => {
    const cluster = [{ ...loadout[0]!, motors: [{ ...loadout[0]!.motors[0]!, count: 4 }] }];
    expect(exit(withFlownNozzles(tree, cluster, () => 0.02).tree)).toBeCloseTo(0.04, 12);
  });
  it('resolves one strap-on without multiplying by the number of strap-ons', () => {
    const parallel: RocketTree = { components: [{ type: 'stage', id: 's', children: [
      { type: 'parallelstage', id: 'p', instanceCount: 3, children: [
        { type: 'innertube', id: 'm', motorMount: true, cluster: '4-ring' },
      ] },
    ] }] };
    const motor = testMotor(true, 4);
    const loads = stageMotors(parallel, [['m', { ...motor, meta: { ...motor.meta, motorId: 'motor' } }]]);
    const result = withFlownNozzles(parallel, loads, () => 0.02);
    expect(result.tree.components[0]!.children![0]!['nozzleExitDiameter']).toBeCloseTo(0.04, 12);
    expect(exit(result.tree)).toBeUndefined();
  });
  it.each(['never', 'unknown-event'])('excludes %s ignition before looking up exits', event => {
    const motor = testMotor(true, 4);
    // Unknown values can arrive from a file despite the typed runtime boundary.
    const loads = stageMotors(tree, [['m', { ...motor, ignition: { event: event as IgnitionEvent, delay: 0 } }]]);
    expect(withFlownNozzles(tree, loads, () => undefined)).toEqual({ tree, unresolved: false });
  });
  it('excludes refused mounts from the equivalent exit', () => {
    const motor = testMotor(true, 4);
    expect(withFlownNozzles(tree, stageMotors(tree, [['m', motor]], ['m']), () => 0.02).tree).toBe(tree);
  });
});

describe('row 203: each motor copy flies with its published throat and its part of the exit', () => {
  const two: RocketTree = { components: [{ type: 'stage', id: 's', children: [
    { type: 'innertube', id: 'm', motorMount: true },
    { type: 'innertube', id: 'n', motorMount: true, cluster: '3-ring' },
  ] }] };
  const loads: StageMotors[] = [{ ...loadout[0]!, motors: [...loadout[0]!.motors,
    { mountId: 'n', motorId: 'ex:short', count: 3, label: 'Short' }] }];
  const exits = (id: string) => id.startsWith('ex:') ? 0.01 : 0.02;
  const throats = (id: string) => id.startsWith('ex:') ? null : 0.008;
  const typedAt = (d: number): RocketTree => ({ components: [{ ...two.components[0]!, nozzleExitDiameter: d }] });
  const nozzles = (t: RocketTree) => engineTree(t).components[0]!.children!.map(n => [n['nozzleThroatDiameter'], n['nozzleCopyExitDiameter']]);

  it('on automatic stages, never in JSON, a save or for an imported motor', () => {
    const flown = withFlownNozzles(two, loads, exits, throats).tree;
    const [first, second] = nozzles(flown);
    expect(first![0]).toBe(0.008);
    expect(first![1]).toBeCloseTo(0.02, 12);
    expect(second![0]).toBeUndefined();
    expect(second![1]).toBeCloseTo(0.01, 12);
    expect(JSON.stringify(flown)).not.toMatch(/nozzleThroatDiameter|nozzleCopyExitDiameter/);
    expect(exportOrk({ tree: flown, name: 'Flight copy' })).not.toMatch(/nozzleThroat|nozzleCopyExit|flightNozzle/);
    expect(nozzles(JSON.parse(JSON.stringify(flown)))[0]).toEqual([undefined, undefined]);
  });

  it('on a typed stage, whose area is split like the burning shares, unlit copies included', () => {
    const known: StageMotors[] = [{ ...loads[0]!, motors: [loads[0]!.motors[0]!, { ...loads[0]!.motors[1]!, motorId: 'small' }] }];
    const published = (id: string) => id === 'small' ? 0.01 : 0.02;
    const throat = (id: string) => id === 'small' ? 0.004 : 0.008;
    const flown = withFlownNozzles(typedAt(0.03), known, published, throat).tree;
    const [[t1, d1], [t2, d2]] = nozzles(flown) as [[number, number], [number, number]];
    expect([t1, t2]).toEqual([0.008, 0.004]);
    expect(d1 ** 2 + 3 * d2 ** 2).toBeCloseTo(0.03 ** 2, 12);
    expect(d1 / d2).toBeCloseTo(2, 12);
    const idle = [{ ...known[0]!, motors: known[0]!.motors.slice(0, 1), unlitMotors: known[0]!.motors.slice(1) }];
    const lit = nozzles(withFlownNozzles(typedAt(0.03), idle, published, throat).tree);
    expect(lit[0]![1]).toBeCloseTo(d1, 12);
    const alone = nozzles(withFlownNozzles({ components: [{ type: 'stage', id: 's', nozzleExitDiameter: 0.025,
      children: [{ type: 'innertube', id: 'm', motorMount: true }] }] }, loadout, () => null, () => 0.008).tree);
    expect(alone).toEqual([[0.008, 0.025]]);
  });

  it('uses the exit that the design file states for the motor', () => {
    const stated = [{ ...loadout[0]!, motors: [{ ...loadout[0]!.motors[0]!, statedNozzleExitM: 0.017 }] }];
    expect(nozzles(withFlownNozzles(tree, stated, () => 0.02, () => 0.008).tree)).toEqual([[0.008, 0.017]]);
  });

  it('waits for the nozzle data on a typed stage too, and rebuilds when the throat arrives', () => {
    const design: RocketTree = { components: [{ ...tree.components[0]!, nozzleExitDiameter: 0.025 }] };
    const pending = withFlownNozzles(design, loadout, () => 0.02, () => undefined);
    expect(pending.unresolved).toBe(true);
    const ready = withFlownNozzles(design, loadout, () => 0.02, () => 0.008);
    expect(ready.unresolved).toBe(false);
    expect(flightBuildKeyOf(ready.tree.components)).not.toBe(flightBuildKeyOf(pending.tree.components));
    const off: RocketTree = { components: [{ ...tree.components[0]!, nozzleExitDiameter: 0 }] };
    expect(withFlownNozzles(off, loadout, () => 0.02, () => undefined).unresolved).toBe(false);
  });

  it('says so when failed nozzle data keeps a typed exit from fading', () => {
    const design: RocketTree = { components: [{ ...tree.components[0]!, nozzleExitDiameter: 0.025 }] };
    const aero = { aeroMode: 'hybrid' as const, effectiveKbf: true };
    expect(nozzleLoadCaution(design, loadout, () => null, aero))
      .toBe('Nozzle data could not be loaded, so the app could not look up the nozzle throats for Stage. '
        + 'The nozzle correction stayed in full until burnout there, which can overstate thrust and apogee.');
    expect(nozzleLoadCaution(design, loadout, () => null, aero, false)).toBeUndefined();
    const imported = [{ ...loadout[0]!, motors: [{ ...loadout[0]!.motors[0]!, motorId: 'ex:own' }] }];
    expect(nozzleLoadCaution(design, imported, () => null, aero)).toBeUndefined();
  });

  it('neither waits for nor marks a motor that never lights', () => {
    const asked: string[] = [];
    const ask = (id: string) => { asked.push(id); return id === 'motor' ? 0.008 : undefined; };
    const unlit = { mountId: 'n', motorId: 'idle', count: 3, label: 'Idle' };
    const flown = withFlownNozzles(typedAt(0.03), [{ ...loadout[0]!, unlitMotors: [unlit] }], () => 0.02, ask);
    expect(flown.unresolved).toBe(false);
    expect(nozzles(flown.tree).map(n => n[0])).toEqual([0.008, undefined]);
    expect(withFlownNozzles(typedAt(0.03), [{ ...loadout[0]!, motors: [], unlitMotors: [unlit] }], () => 0.02, ask).unresolved).toBe(false);
    expect(asked).toEqual(['motor']);
  });

  it('never takes a throat from a file', () => {
    const forged: RocketTree = { components: [{ type: 'stage', id: 's', nozzleExitDiameter: 0.03, children: [
      { type: 'innertube', id: 'm', motorMount: true, nozzleThroatDiameter: 0.01, nozzleCopyExitDiameter: 0.02 },
    ] }] };
    expect(nozzles(forged)).toEqual([[undefined, undefined]]);
  });

  it('emits nothing when the automatic exit is unresolved', () => {
    const flown = withFlownNozzles(tree, loadout, () => null, () => 0.008).tree;
    expect(exit(flown)).toBeUndefined();
    expect(nozzles(flown)).toEqual([[undefined, undefined]]);
  });
});
