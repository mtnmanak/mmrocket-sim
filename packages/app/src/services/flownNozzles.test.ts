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
  expect(withFlownNozzles(design, loads, () => null).unresolved).toBe(false);
  expect(nozzleLoadAffectsFlight(design, loads, () => null, aero)).toBe(true);
  expect(nozzleLoadCaution(design, loads, () => null, aero))
    .toContain('The automatic nozzle exits could not be loaded, so typed stage areas were divided equally per motor copy');
  expect(nozzleLoadCaution(design, loads, () => null, aero)).toContain('thrust and power-on drag');
  // Include never-igniting installed mounts in a typed total's lookup dependency.
  const idle = [{ ...loads[0]!, motors: loads[0]!.motors.slice(0, 1), unlitMotors: loads[0]!.motors.slice(1) }];
  expect(withFlownNozzles(design, idle, () => undefined).unresolved).toBe(true);
  expect(nozzleLoadAffectsFlight(design, idle, () => null, aero)).toBe(true);
  for (const unchanged of [loadout, [{ ...loads[0]!, motors: loads[0]!.motors.map(m => ({ ...m, motorId: 'same' })) }]]) {
    expect(withFlownNozzles(design, unchanged, () => undefined).unresolved).toBe(false);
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
  it('fills only the returned tree, leaving the design blank', () => {
    const result = withFlownNozzles(tree, loadout, () => 0.02);
    expect(exit(result.tree)).toBeCloseTo(0.02, 12);
    expect(exit(tree)).toBeUndefined();
    expect(result.unresolved).toBe(false);
  });
  it.each([0, 0.03])('keeps a stored value of %s, including durable OFF', value => {
    const stored = { components: [{ ...tree.components[0]!, nozzleExitDiameter: value }] };
    expect(withFlownNozzles(stored, loadout, () => undefined)).toEqual({ tree: stored, unresolved: false });
    expect(withFlownNozzles(stored, loadout, () => 0.02).tree).toBe(stored);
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

describe('C25 tail-off research switch: published throats on the flight copy only', () => {
  const two: RocketTree = { components: [{ type: 'stage', id: 's', children: [
    { type: 'innertube', id: 'm', motorMount: true },
    { type: 'innertube', id: 'n', motorMount: true, cluster: '3-ring' },
  ] }] };
  const loads: StageMotors[] = [{ ...loadout[0]!, motors: [...loadout[0]!.motors,
    { mountId: 'n', motorId: 'ex:short', count: 3, label: 'Short' }] }];
  const exits = (id: string) => id.startsWith('ex:') ? 0.01 : 0.02;
  const throats = (id: string) => id.startsWith('ex:') ? null : 0.008;

  it('emits each catalogue copy\'s throat and published exit on automatic stages, never in JSON or a save', () => {
    const flown = withFlownNozzles(two, loads, exits, throats).tree;
    const mounts = engineTree(flown).components[0]!.children!;
    expect(mounts.map(n => [n['nozzleThroatDiameter'], n['nozzleCopyExitDiameter']]))
      .toEqual([[0.008, 0.02], [undefined, undefined]]);
    expect(JSON.stringify(flown)).not.toMatch(/nozzleThroatDiameter|nozzleCopyExitDiameter/);
    expect(exportOrk({ tree: flown, name: 'Flight copy' })).not.toMatch(/nozzleThroat|nozzleCopyExit|flightNozzle/);
    expect(engineTree(JSON.parse(JSON.stringify(flown))).components[0]!.children!
      .map(n => n['nozzleThroatDiameter'])).toEqual([undefined, undefined]);
  });

  it('is inert without the throat lookup, on typed stages, and on a file-supplied key', () => {
    expect(engineTree(withFlownNozzles(two, loads, exits).tree).components[0]!.children!
      .map(n => n['nozzleThroatDiameter'])).toEqual([undefined, undefined]);
    const typed: RocketTree = { components: [{ ...two.components[0]!, nozzleExitDiameter: 0.03 }] };
    expect(engineTree(withFlownNozzles(typed, loads, exits, throats).tree).components[0]!.children!
      .map(n => n['nozzleThroatDiameter'])).toEqual([undefined, undefined]);
    const forged: RocketTree = { components: [{ type: 'stage', id: 's', nozzleExitDiameter: 0.03, children: [
      { type: 'innertube', id: 'm', motorMount: true, nozzleThroatDiameter: 0.01, nozzleCopyExitDiameter: 0.02 },
    ] }] };
    expect(engineTree(forged).components[0]!.children!.map(n => [n['nozzleThroatDiameter'], n['nozzleCopyExitDiameter']]))
      .toEqual([[undefined, undefined]]);
  });

  it('emits nothing when the automatic exit is unresolved', () => {
    const flown = withFlownNozzles(tree, loadout, () => null, () => 0.008).tree;
    expect(exit(flown)).toBeUndefined();
    expect(engineTree(flown).components[0]!.children!.map(n => n['nozzleThroatDiameter'])).toEqual([undefined]);
  });
});
