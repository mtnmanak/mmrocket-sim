import { stabilityGlyphClass } from '../components/StatTiles.js';
import { effectiveSafetyLimits } from './safetyLimits.js';
import { describe, expect, it } from 'vitest';
import type {
  FlightResult, IgnitionEvent, MotorSpec, RocketTree, StaticInfo,
} from '@online-openrocket/engine';
import type { MountMotor } from '../model/design.js';
import { DEFAULT_CONDITIONS, kernelSimOptions } from '../components/LaunchPanel.js';
import { defaultTree, motorMounts, normalizeTree, primaryMountOf } from '../tree/treeModel.js';
import {
  buildDesign, designSafetyInfo, KERNEL_HANDLES, type BuildHandle, type DesignBuildInput, type HandleFactory,
} from './buildDesign.js';
import { padMassSetKey } from './configSync.js';
import { catalogueMotorMass } from './hardwareMass.js';
import { findDbMotor } from './motorDb.js';
import { fetchMotorSpec } from './thrustcurve.js';
import { designStateFromSession } from './sessionRestore.js';
import { INITIAL_UNITS } from '../prefs/units.js';
import { buildSimRun, commentsOf, hasAerodynamicForce, shownCp, shownStability, stabilityState } from './simReport.js';

/**
 * THE DESIGN BUILD (audit 2026-09-22, row 494, extraction #2). App's build
 * memo carried two orderings that decide numbers and that only its comments
 * pinned; these pin them by what the build DOES — against a handle that
 * records every call, and on the real kernel.
 */

// ---------------------------------------------------------------------------
// A handle that records what it is told.
// ---------------------------------------------------------------------------

type Call =
  | ['reset'] | ['build']
  | ['kbf', boolean] | ['supersonic', boolean]
  | ['motor', string, number] // mount, the spec's loaded mass (so the hardware write shows)
  | ['ignition', string, IgnitionEvent, number]
  | ['staticInfo'] | ['unit', string];

function recordingFactory(opts: {
  warningTexts?: string[];
  massEmpty?: number;
  /** Refuse to build any engine tree holding a component of this name. */
  refuseNamed?: string;
} = {}): { handles: HandleFactory<BuildHandle>; calls: Call[] } {
  const calls: Call[] = [];
  const holds = (nodes: RocketTree['components'], name: string): boolean =>
    nodes.some((n) => n.name === name || holds(n.children ?? [], name));
  const handle: BuildHandle = {
    setRogersModifiedBarrowman: (on: boolean) => { calls.push(['kbf', on]); },
    setHybridAero: () => {},
    setSupersonicAero: (on: boolean) => { calls.push(['supersonic', on]); },
    setMotorById: (id: string, spec: MotorSpec) => { calls.push(['motor', id, spec.masses[0]!]); },
    setMotorIgnitionById: (id: string, event: IgnitionEvent, delay = 0) => { calls.push(['ignition', id, event, delay]); },
    simulate: () => { throw new Error('a build never flies'); },
    staticInfo: () => {
      calls.push(['staticInfo']);
      return {
        massEmpty: opts.massEmpty ?? 0.03, mass: 0.05, cgEmpty: 0.2, cg: 0.3, warningTexts: [...(opts.warningTexts ?? [])],
      } as unknown as StaticInfo;
    },
  };
  return {
    calls,
    handles: {
      reset: () => { calls.push(['reset']); },
      build: (engine) => {
        calls.push(['build']);
        if (opts.refuseNamed && holds(engine.components, opts.refuseNamed)) {
          throw new Error('Unknown component type: \'widget\'');
        }
        return handle;
      },
    },
  };
}

const SPEC: MotorSpec = {
  designation: 'C6', diameter: 0.018, length: 0.07,
  times: [0, 0.2, 1.8], thrusts: [0, 14, 0], masses: [0.024, 0.02, 0.0122],
  cgX: 0.035, ejectionDelay: 5,
};

function cantedDesign(root: number, degrees: number, crossSection: string): DesignBuildInput {
  return {
    tree: { name: 'Cant test', components: [{ type: 'stage', id: 'stage', children: [{
      type: 'bodytube', id: 'tube', name: 'Airframe', length: root + 0.1, outerRadius: 0.025, thickness: 0.001,
      children: [{
        type: 'freeformfinset', id: 'fins', name: 'Swept fins',
        points: [[0, 0], [0.02, 0.04], [root - 0.02, 0.04], [root, 0]],
        cant: degrees * Math.PI / 180, thickness: 0.003, crossSection,
      }],
    }] }] },
    assigned: [], kbf: false, supersonic: false, measuredDryMassKg: null, primaryMountId: null, currentSetKey: '',
  };
}

it.each([
  { field: 'mass', value: null, id: 'fins', name: 'Swept fins' },
  { field: 'cgEmpty', value: NaN, id: 'tube', name: 'Airframe' },
  { field: 'cg', value: Infinity, id: 'fins', name: 'Swept fins' },
] as const)('refuses a design with an invalid $field and names $name', ({ field, value, id, name }) => {
  const { handles } = recordingFactory();
  const result = buildDesign(cantedDesign(0.2, 15, 'airfoil'), {
    ...handles,
    build: tree => {
      const handle = handles.build(tree);
      return {
        ...handle,
        staticInfo: () => ({ ...handle.staticInfo(), [field]: value } as StaticInfo),
        componentInfo: partId => ({
          length: 0.2, positionX: 0.1, sectionMass: 0.02, mass: partId === id ? NaN : 0.02, cgX: 0.1,
        }),
      };
    },
  });
  expect(result).toEqual({ error: `The mass or center of gravity could not be calculated for “${name}”.` });
});

it.each([[0.2, 15], [0.6, 5]])('needs rebuilt kernel: builds rounded fins with a %s m root at %s degrees', (root, degrees) => {
  const built = buildDesign(cantedDesign(root, degrees, 'rounded'), KERNEL_HANDLES);
  if ('error' in built) throw new Error(built.error);
  try {
    const { mass, massEmpty, cg, cgEmpty } = built.info;
    expect([mass, massEmpty, cg, cgEmpty].every(Number.isFinite)).toBe(true);
    expect(mass).toBeGreaterThan(0);
  } finally {
    built.rocket.release();
  }
});

it('builds normally at 14.4 degrees on a 50 mm tube', () => {
  const built = buildDesign(cantedDesign(0.2, 14.4, 'airfoil'), KERNEL_HANDLES);
  if ('error' in built) throw new Error(built.error);
  try {
    expect([built.info.mass, built.info.massEmpty, built.info.cg, built.info.cgEmpty].every(Number.isFinite)).toBe(true);
  } finally {
    built.rocket.release();
  }
});

it.each([false, true])('HF19 reports a failed shifted write only if the full set was accepted (secondary failure %s)', laterFailure => {
  const { input, mount } = starter({ event: 'automatic', delay: 0 }, null);
  // The loaded sample fits, but a later near-limit sample overflows after shifting.
  const mm = input.assigned[0]![1];
  mm.spec = { ...SPEC, masses: [1, 1e15, 1] };
  mm.padMassKg = 4;
  mm.padMassWeighedWith = undefined;
  const healthy: MountMotor = { ...mm, spec: SPEC, padMassKg: undefined };
  input.tree.components[0]!.children!.push({ type: 'innertube', id: 'healthy', motorMount: true });
  input.assigned = [...input.assigned, ['healthy', healthy]];
  if (laterFailure) {
    input.tree.components[0]!.children!.push({ type: 'innertube', id: 'refused', motorMount: true });
    input.assigned = [...input.assigned, ['refused', { ...healthy, spec: { ...SPEC, masses: [1e16, 1, 1] } }]];
  }
  const installed = new Map<string, MotorSpec>();
  const factory = recordingFactory({ massEmpty: 2 });
  const handles: HandleFactory<BuildHandle> = {
    reset: () => { installed.clear(); factory.handles.reset(); },
    build: tree => ({ ...factory.handles.build(tree), setMotorById: (id, spec) => { installed.set(id, spec); } }),
  };
  const result = buildDesign(input, handles);
  expect(result).not.toHaveProperty('error');
  if ('error' in result) throw new Error(result.error);
  expect(result.motorFailures.map(f => f.mountId)).toEqual(laterFailure ? ['refused'] : [mount]);
  expect(result.motorFailures[0]!.text).toContain('left off');
  expect([...installed.keys()]).toEqual(laterFailure ? [mount, 'healthy'] : ['healthy']);
  expect(result.hardware).toEqual(laterFailure
    ? { state: 'omitted-motors', mountIds: ['refused'] }
    : { state: 'none', why: 'no-motor' });
});

it.each([5000, 5001])('A25:7-2 enforces the stored-outline budget before invoking the kernel build (%s points)', count => {
  const { input } = starter({ event: 'automatic', delay: 0 }, null);
  input.tree.components[0]!.children!.push({ type: 'freeformfinset', name: 'Retained fin',
    points: Array.from({ length: count }, (_, i) => [i / count, Math.sin(Math.PI * i / (count - 1)) / 10]) });
  const { handles, calls } = recordingFactory();
  const result = buildDesign(input, handles);
  if (count > 5000) {
    expect(result).toHaveProperty('error', expect.stringMatching(/Retained fin.*5,000/));
    expect(calls).toEqual([]);
  } else {
    expect(result).not.toHaveProperty('error');
    expect(calls).toContainEqual(['build']);
  }
});

it.each([4, 5])('Dec21:S4a-12 gates combined outline work before building (%s dense sets)', count => {
  const { input } = starter({ event: 'automatic', delay: 0 }, null);
  const points = Array.from({ length: 5000 }, (_, i) =>
    [i / 4999, i === 4999 ? 0 : Math.sin(Math.PI * i / 4999) / 10]);
  const fins = Array.from({ length: count }, (_, i) => ({ type: 'freeformfinset' as const, name: `Outline ${i + 1}`, points }));
  // The importers put a 4-point outline in place of one beyond their budget: it must not refuse the build.
  input.tree.components[0]!.children!.push(...fins, { type: 'freeformfinset', name: 'Replaced', points: [[0, 0], [0.02, 0.03], [0.05, 0.03], [0.05, 0]] });
  const { handles, calls } = recordingFactory();
  const result = buildDesign(input, handles);
  if (count === 5) {
    expect(result).toHaveProperty('error', expect.stringMatching(/combined fin outline limit.*Outline 1/));
    expect(calls).toEqual([]);
  } else {
    expect(result).not.toHaveProperty('error');
    expect(calls).toContainEqual(['build']);
  }
  expect(fins.map(fin => fin.points.length)).toEqual(Array(count).fill(5000));
});

it.each([null, 0.05])('J23 discloses loaded motor length and bore, limit %s', limit => {
  const { input } = starter({ event: 'automatic', delay: 0 }, null);
  const node = motorMounts(input.tree)[0]!;
  if (limit !== null) node['maxMotorLength'] = limit;
  input.assigned[0]![1].spec = { ...SPEC, length: 2, diameter: 0.1 };
  const built = buildDesign(input, recordingFactory().handles);
  expect(built).not.toHaveProperty('error');
  if ('error' in built) return;
  expect(built.info.warningTexts.join(' ')).toContain('Motor length');
  expect(built.info.warningTexts.join(' ')).toContain(limit === null ? 'estimated room' : 'Max motor length');
  expect(built.info.warningTexts.join(' ')).toContain('motor diameter');
  expect(built.motorFailures).toEqual([]);
});

function starter(ignition: MountMotor['ignition'], padOverKg: number | null, massEmpty = 0.03) {
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  const base: MountMotor = { label: 'C6-5', spec: SPEC, meta: { label: 'C6-5' }, ignition };
  const key = padMassSetKey(tree, { [mount]: base });
  const rec: MountMotor = padOverKg === null ? base : {
    ...base, padMassKg: massEmpty + catalogueMotorMass(tree, [[mount, base]])! + padOverKg, padMassWeighedWith: key,
  };
  const input: DesignBuildInput = {
    tree, assigned: [[mount, rec]], kbf: true, supersonic: false, measuredDryMassKg: null,
    primaryMountId: mount, currentSetKey: key,
  };
  return { input, mount };
}

describe('buildDesign — the order of the calls it makes', () => {
  it('sets both model flags before the first staticInfo, from a fresh engine', () => {
    const { handles, calls } = recordingFactory();
    const { input } = starter({ event: 'automatic', delay: 0 }, null);
    buildDesign({ ...input, kbf: false, supersonic: true }, handles);
    expect(calls.slice(0, 4)).toEqual([['reset'], ['build'], ['kbf', false], ['supersonic', true]]);
    // No pad mass: ONE staticInfo, as it always was.
    expect(calls.filter((c) => c[0] === 'staticInfo')).toHaveLength(1);
  });

  it('re-applies the primary’s ignition AFTER the weighed-hardware write, before the second staticInfo', () => {
    const { handles, calls } = recordingFactory();
    const { input, mount } = starter({ event: 'launch', delay: 2 }, 0.02);
    const built = buildDesign(input, handles);
    expect('error' in built ? built.error : built.hardware.state).toBe('ok');
    const firstInfo = calls.findIndex((c) => c[0] === 'staticInfo');
    const after = calls.slice(firstInfo + 1);
    // The shifted motor goes on (heavier than the catalogue by the 20 g of hardware)…
    expect(after[0]?.[0]).toBe('motor');
    expect(after[0]?.[1]).toBe(mount);
    expect(after[0]?.[2] as number).toBeCloseTo(SPEC.masses[0]! + 0.02, 9);
    // …and its ignition straight after it, or the mount is back on AUTOMATIC
    // for the static analysis and every flight on this handle.
    expect(after[1]).toEqual(['ignition', mount, 'launch', 2]);
    expect(after[2]).toEqual(['staticInfo']);
    expect(after).toHaveLength(3);
  });

  it('writes the catalogue motor first, with its ignition, before any analysis', () => {
    const { handles, calls } = recordingFactory();
    const { input, mount } = starter({ event: 'burnout', delay: 1 }, 0.02);
    buildDesign(input, handles);
    const firstInfo = calls.findIndex((c) => c[0] === 'staticInfo');
    expect(calls.slice(4, firstInfo)).toEqual([
      ['motor', mount, SPEC.masses[0]],
      ['ignition', mount, 'burnout', 1],
    ]);
  });

  it('a motor the kernel cannot light is reported, left off the handle and out of the arithmetic', () => {
    const { handles, calls } = recordingFactory();
    const { input, mount } = starter({ event: 'bogus' as IgnitionEvent, delay: 0 }, 0.02);
    const built = buildDesign(input, handles);
    if ('error' in built) throw new Error(built.error);
    expect(built.motorFailures.map((f) => f.mountId)).toEqual([mount]);
    expect(calls.some((c) => c[0] === 'motor')).toBe(false);
    // The primary still holds the value, so the arithmetic says why nothing is carried.
    expect(built.hardware).toEqual({ state: 'none', why: 'no-motor' });
  });

  it.each([true, false])('S7b-b1 only derives hardware when the secondary motor was accepted (%s)', accepted => {
    const { input, mount } = starter({ event: 'launch', delay: 0 }, null);
    input.tree.components[0]!.children!.push({ type: 'innertube', id: 'secondary', motorMount: true });
    const primary = { ...input.assigned[0]![1], spec: { ...SPEC, masses: [0.5, 0.45, 0.4] } };
    const booster: MountMotor = { ...primary, label: 'Booster',
      spec: { ...SPEC, masses: [0.125, 0.1, 0.08] },
      ignition: { event: accepted ? 'launch' : 'bogus' as IgnitionEvent, delay: 0 } };
    const assigned = [[mount, primary], ['secondary', booster]] as const;
    const key = padMassSetKey(input.tree, Object.fromEntries(assigned));
    primary.padMassKg = 2.625;
    primary.padMassWeighedWith = key;
    const { handles, calls } = recordingFactory({ massEmpty: 2 });
    const built = buildDesign({ ...input, assigned, currentSetKey: key }, handles);
    if ('error' in built) throw new Error(built.error);
    if (accepted) {
      expect(built.hardware).toMatchObject({ state: 'ok', deltaKg: expect.closeTo(0, 9) });
    } else {
      expect(built.motorFailures.map(f => f.mountId)).toEqual(['secondary']);
      expect(built.hardware).toEqual({ state: 'omitted-motors', mountIds: ['secondary'] });
      expect(calls.filter(c => c[0] === 'motor')).toEqual([['motor', mount, primary.spec.masses[0]]]);
    }
  });
});

/**
 * A camera shroud lowers to a deliberately thick strake "fin", so the kernel's
 * THICK_FIN warning naming it is dropped. The wake sentence the app appends
 * names the shroud too — so it must be appended AFTER that filter, or a shroud
 * whose name happens to carry the kernel's token is filtered out of its own
 * sentence.
 */
describe('buildDesign — the warning strip', () => {
  /** A camera shroud named `name` ahead of a fin set "Fins" — `finThickness` thick, when given. */
  const camTree = (name: string, finThickness?: number): RocketTree => normalizeTree({
    name: 'T', components: [{ type: 'stage', id: 's1', children: [
      { type: 'nosecone', id: 'nc', length: 0.15, aftRadius: 0.027 },
      { type: 'bodytube', id: 'b1', length: 0.7, outerRadius: 0.027, thickness: 0.001, children: [
        { type: 'fairing', id: 'cam', name, length: 0.08, width: 0.025, height: 0.02, angleOffset: 0,
          position: { method: 'top', offset: 0.30 } },
        { type: 'trapezoidfinset', id: 'f1', name: 'Fins', finCount: 3, rootChord: 0.10, height: 0.055,
          ...(finThickness !== undefined ? { thickness: finThickness } : {}),
          position: { method: 'bottom', offset: 0 } },
      ] },
    ] }],
  } as unknown as RocketTree);
  const noMotors = (tree: RocketTree): DesignBuildInput => ({
    tree, assigned: [], kbf: true, supersonic: false, measuredDryMassKg: null, primaryMountId: null,
    currentSetKey: '',
  });
  it('uses one caliber when a short finned design has a flagged base-drag cone', () => {
    const tree: RocketTree = { name: 'Short fixture', components: [
      { type: 'stage', id: 'stage', children: [
        { type: 'nosecone', id: 'nose', length: 0.08, aftRadius: 0.025, thickness: 0.002 },
        { type: 'bodytube', id: 'body', length: 0.17, outerRadius: 0.025, thickness: 0.002, children: [
          { type: 'freeformfinset', id: 'fins', finCount: 3, thickness: 0.002, crossSection: 'rounded',
            points: [[0, 0], [0.03, 0.045], [0.06, 0.045], [0.075, 0]] },
        ] },
      ] },
    ] };
    const build = () => {
      const built = buildDesign(noMotors(tree), KERNEL_HANDLES);
      if ('error' in built) throw new Error(built.error);
      return built.info;
    };
    const initial = build();
    const stage = tree.components[0]!;
    stage['overrideCGX'] = shownCp(initial) - 0.75 * initial.refDiameter;
    stage['overrideSubcomponentsCG'] = true;
    const physical = build();
    const floor = Math.min(1, 0.1 * physical.lengthAerodynamic / physical.refDiameter);
    expect(physical.stabilityFloorCal).toBeCloseTo(floor, 12);
    expect(stabilityState(shownStability(physical), physical.stabilityFloorCal)).toBe('short-ok');
    stage.children!.push({ type: 'transition', id: 'base', name: 'Base drag cone', length: 0.1,
      foreRadius: 0.00001, aftRadius: 0.025, overrideMass: 0 });
    const modeled = build();
    expect(modeled.hasPossibleBaseDragModel).toBe(true);
    expect(modeled.lengthAerodynamic).toBeGreaterThan(physical.lengthAerodynamic);
    expect(modeled.stabilityFloorCal).toBe(1);
    expect(shownCp(modeled)).toBeGreaterThan(shownCp(physical));
  });
  it('requires positive fin area even when the nose supplies aerodynamic normal force', () => {
    const fin = { type: 'trapezoidfinset' as const, id: 'zero', name: 'Fins', rootChord: 0.08, height: 0 };
    const body = { type: 'bodytube' as const, id: 'body', length: 0.17, outerRadius: 0.025,
      children: [fin] };
    const tree: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'nosecone', length: 0.08, aftRadius: 0.025 }, body,
    ] }] };
    const build = () => {
      const built = buildDesign(noMotors(tree), KERNEL_HANDLES);
      if ('error' in built) throw new Error(built.error);
      return built.info;
    };
    const zero = build();
    expect(hasAerodynamicForce(zero)).toBe(true);
    expect(zero.stabilityFloorCal).toBe(1);
    body.children.push({ ...fin, id: 'real', height: 0.04 });
    expect(build().stabilityFloorCal).toBeLessThan(1);
  });
  it.each([
    ['zero bore', { outerRadius: 0.01, thickness: 0.01 }, false],
    ['below the radius cutoff', { outerRadius: 0.0005, thickness: 0.0001 }, false],
    ['at the radius cutoff', { outerRadius: 0.001, thickness: 0.0001 }, true],
    ['zero length', { outerRadius: 0.01, thickness: 0.001, length: 0 }, false],
    ['an inherited wall that fills the bore', { outerRadius: 0.002 }, false],
    ['an automatic radius and inherited wall', {}, true],
  ] as const)('screens tube fins with %s against the kernel rules', (_case, fields, eligible) => {
    const fin = { type: 'tubefinset' as const, id: 'fin', length: 0.04, ...fields };
    const body = { type: 'bodytube' as const, length: 0.17, outerRadius: 0.025, thickness: 0.002, children: [fin] };
    const tree: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'nosecone', length: 0.08, aftRadius: 0.025 }, body,
    ] }] };
    const built = buildDesign(noMotors(tree), KERNEL_HANDLES);
    if ('error' in built) throw new Error(built.error);
    // Zero chord leaves the tube-fin slope undefined in the kernel, so even
    // the otherwise lifting nose does not produce a usable total CNa.
    expect(hasAerodynamicForce(built.info)).toBe(!('length' in fields));
    expect(built.info.stabilityFloorCal! < 1).toBe(eligible);
  });
  it.each([
    ['tiny elliptical root', { type: 'ellipticalfinset', rootChord: 5e-8, height: 0.03 }],
    ['zero-root-chord swept fin', { type: 'trapezoidfinset', rootChord: 0, tipChord: 0.04, sweep: -0.04, height: 0.04 }],
  ] as const)('uses the length floor for %s with modeled fin lift', (_case, fin) => {
    const tree: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'nosecone', length: 0.08, aftRadius: 0.025 },
      { type: 'bodytube', length: 0.17, outerRadius: 0.025, children: [{ ...fin }] },
    ] }] };
    const built = buildDesign(noMotors(tree), KERNEL_HANDLES);
    if ('error' in built) throw new Error(built.error);
    expect(built.info.stabilityFloorCal).toBeCloseTo(0.1 * built.info.lengthAerodynamic / built.info.refDiameter, 12);
  });
  it.each([[1, 0], [2, 0], [1, 90], [2, 90], [2, 45]])('keeps the one-caliber floor for a set of %i planar fins rotated %i degrees (it can be edge-on to the wind)', (finCount, rotation) => {
    const tree: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'nosecone', length: 0.08, aftRadius: 0.025 },
      { type: 'bodytube', length: 0.17, outerRadius: 0.025, children: [{ type: 'trapezoidfinset', rootChord: 0.06, height: 0.04, finCount, rotation }] },
    ] }] };
    const built = buildDesign(noMotors(tree), KERNEL_HANDLES);
    if ('error' in built) throw new Error(built.error);
    expect(built.info.stabilityFloorCal).toBe(1);
  });
  it.each([
    ['reviewer boat-tail outline', 0.05, 0.012, [[0, 0], [0.05, -0.014], [0.10, -0.026], [0.10, -0.038]], false],
    ['boat-tail fin with modeled lift', 0.05, 0.012, [[0, 0], [0.05, 0.005], [0.10, -0.026], [0.10, -0.038]], true],
    ['buried fin on a flare', 0.012, 0.05, [[0, 0], [0.05, 0.015], [0.10, 0.030], [0.10, 0.038]], false],
  ] as const)('follows kernel CNa for an automatic-radius %s', (_case, foreRadius, aftRadius, points, eligible) => {
    const fin = { type: 'freeformfinset' as const, points, position: { method: 'top' as const, offset: 0 } };
    const tree: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'nosecone', length: 0.08, aftRadius: foreRadius },
      { type: 'bodytube', length: 0.08, outerRadius: foreRadius },
      { type: 'transition', length: 0.10, foreRadius, children: [fin] },
      { type: 'bodytube', length: 0.10, outerRadius: aftRadius },
    ] }] };
    const built = buildDesign(noMotors(tree), KERNEL_HANDLES);
    if ('error' in built) throw new Error(built.error);
    expect(hasAerodynamicForce(built.info)).toBe(true);
    expect(built.info.stabilityFloorCal! < 1).toBe(eligible);
  });
  it('uses one caliber when the finned booster separates before the guide-exit sample', () => {
    const tree: RocketTree = { components: [
      { type: 'stage', id: 'sustain', overrideCGX: 0.025, overrideSubcomponentsCG: true,
        overrideMass: 0.06, overrideSubcomponentsMass: true, children: [
        { type: 'nosecone', id: 'nose', shape: 'conical', length: 0.12, aftRadius: 0.025 },
        { type: 'bodytube', id: 'core', length: 0.06, outerRadius: 0.025, children: [
          { type: 'innertube', id: 'sustainer-motor', length: 0.06, outerRadius: 0.0095, motorMount: true },
        ] },
      ] },
      { type: 'stage', id: 'boost', separationEvent: 'launch', separationDelay: 0.055, children: [
        { type: 'bodytube', id: 'booster', length: 0.10, outerRadius: 0.025, children: [
          { type: 'trapezoidfinset', id: 'fins', height: 0.04, rootChord: 0.075, crossSection: 'rounded' },
          { type: 'innertube', id: 'booster-motor', length: 0.07, outerRadius: 0.0095, motorMount: true },
        ] },
      ] },
    ] };
    const motor: MotorSpec = { designation: 'Fixture', diameter: 0.018, length: 0.07,
      times: [0, 0.01, 0.5, 0.6], thrusts: [0, 8, 8, 0], masses: [0.01, 0.01, 0.008, 0.007],
      cgX: 0.035, ejectionDelay: 5 };
    const mount: MountMotor = { label: 'Fixture', spec: motor, meta: { label: 'Fixture' },
      ignition: { event: 'launch', delay: 0 } };
    const launch = { ...DEFAULT_CONDITIONS, launchRodLengthM: 1, windAverage: 0, windStdDev: 0 };
    const built = buildDesign({ ...noMotors(tree), assigned: [
      ['sustainer-motor', mount], ['booster-motor', mount],
    ] }, KERNEL_HANDLES);
    if ('error' in built) throw new Error(built.error);
    expect(built.motorFailures).toEqual([]);
    const result = built.rocket.simulate(kernelSimOptions(launch));
    const exitTime = result.events.find(event => event.type === 'LAUNCHROD')?.time;
    const separation = result.events.find(event => event.type === 'STAGE_SEPARATION');
    expect(separation?.time).toBeLessThan(exitTime!);
    const iSample = result.series.cpLocation.findIndex(value => Number.isFinite(value));
    expect(result.series.time[iSample]).toBeGreaterThan(separation!.time);
    const run = buildSimRun({ result, info: built.info, motor, launch, rocketName: 'Short two-stage fixture', execMs: 1 });
    expect(run.launchStaticMarginCal).toBe(result.series.stability[iSample]);
    expect(run.launchStaticMarginCal).toBeGreaterThan(built.info.stabilityFloorCal!);
    expect(run.launchStaticMarginCal).toBeLessThan(1);
    expect(run.stabilityFloorCal).toBe(1);
    expect(run.staticMarginState).toBe('under');
    expect(commentsOf(run)).toContainEqual({ level: 'warning', text: expect.stringContaining('under-stable') });
  });
  it('S2-b4 formats deferred warnings in current units and keeps the same handle', () => {
    const { calls, handles } = recordingFactory({ warningTexts: ['[Warning.OTHER]'] });
    const result = buildDesign({ ...noMotors(camTree('Camera', 0.04)), lengthUnit: 'mm' }, {
      ...handles, setLengthUnit: unit => { calls.push(['unit', unit]); },
    }, { deferDisplay: true });
    if ('error' in result) throw new Error(result.error);
    expect(result.appWarningsFor!(INITIAL_UNITS).join(' ')).toContain('220 mm (8.661 in) ahead');
    expect(result.appWarningsFor!({ ...INITIAL_UNITS, length: 'in' }).join(' ')).toContain('8.661 in (220 mm) ahead');
    expect(result.kernelWarningsFor!('in')).toEqual(['[Warning.OTHER]']);
    expect(result.kernelWarningsFor!('mm')).toEqual(result.info.warningTexts);
    expect(calls.filter(([name]) => name === 'unit')).toEqual([['unit', 'mm'], ['unit', 'in'], ['unit', 'mm']]);
    expect(calls.filter(([name]) => name === 'reset' || name === 'build')).toEqual([['reset'], ['build']]);
  });

  it.each([
    ['freeformfinset', '', '[FreeformFinSet.FreeformFinSet]'],
    ['trapezoidfinset', 'odd "Camera"', 'Camera'],
  ] as const)('keeps the real %s warning for name %j beside shroud %j', (type, name, shroudName) => {
    const tree = camTree(shroudName, 0.04);
    Object.assign(tree.components[0]!.children![1]!.children![1]!, { type, name,
      ...(type === 'freeformfinset' ? { points: [[0, 0], [0.03, 0.055], [0.06, 0.055], [0.1, 0]] } : {}) });
    const built = buildDesign(noMotors(tree), KERNEL_HANDLES);
    if ('error' in built) throw new Error(built.error);
    expect(built.info.warningTexts.some(w => w.includes('THICK_FIN'))).toBe(true);
  }, 60000);

  it('recomputes the base-drag advisory on live add, mass edit and deletion', () => {
    const tree = camTree('Camera');
    const parts = tree.components[0]!.children!;
    const { handles } = recordingFactory({ warningTexts: ['Existing warning'] });
    const notes = () => {
      const built = buildDesign(noMotors(tree), handles);
      if ('error' in built) throw new Error(built.error);
      expect(built.info.warningTexts).toContain('Existing warning');
      return built.info.warningTexts.filter(n => n.startsWith('Possible base-drag model:'));
    };
    expect(notes()).toEqual([]);
    parts.push({ id: 'bd', type: 'nosecone', name: 'base cone', length: 0.2, aftRadius: 0.027, thickness: 0 });
    expect(notes()).toHaveLength(1);
    expect(notes()).toHaveLength(1); // Rebuilding never accumulates copies.
    parts.at(-1)!['overrideMass'] = 0.02;
    expect(notes()).toEqual([]);
    parts.at(-1)!['overrideMass'] = 0;
    expect(notes()).toHaveLength(1);
    parts.pop();
    expect(notes()).toEqual([]);
  });

  it('recomputes ancestor-subsumed evidence on mass-flag edits and autosave restoration', () => {
    const tree = camTree('Camera');
    const stage = tree.components[0]!;
    stage['overrideMass'] = 1.72;
    stage.children!.push({ id: 'bd', type: 'transition', name: 'Transition', length: 0.075,
      foreRadius: 0.00001, aftRadius: 0.027, thickness: 0.02, overrideCD: 0 });
    const notes = (design = tree) => {
      const built = buildDesign(noMotors(design), KERNEL_HANDLES);
      if ('error' in built) throw new Error(built.error);
      return built.info.warningTexts.filter(n => n.startsWith('Possible base-drag model:'));
    };
    expect(notes()).toEqual([]);
    stage['overrideSubcomponentsMass'] = true;
    expect(notes()).toHaveLength(1);
    expect(notes()).toHaveLength(1);
    const stored = JSON.parse(JSON.stringify({ tree, launch: DEFAULT_CONDITIONS, savedAt: 0 }));
    const restored = designStateFromSession(stored, { legacyMaxMotorLengthM: null });
    expect(notes(restored.state.tree)).toHaveLength(1);
    stage['overrideSubcomponentsMass'] = false;
    expect(notes()).toEqual([]);
  });

  it('warns on an autosaved design restored through the app restore path and real kernel', () => {
    const tree = camTree('Camera');
    tree.components[0]!.children!.push({ id: 'bd', type: 'nosecone', name: 'base cone',
      length: 0.2, aftRadius: 0.027, thickness: 0 });
    const stored = JSON.parse(JSON.stringify({ tree, launch: DEFAULT_CONDITIONS, savedAt: 0 }));
    const restored = designStateFromSession(stored, { legacyMaxMotorLengthM: null });
    const built = buildDesign(noMotors(restored.state.tree), KERNEL_HANDLES);
    if ('error' in built) throw new Error(built.error);
    expect(built.info.warningTexts.filter(n => n.startsWith('Possible base-drag model:'))).toHaveLength(1);
  });

  it('drops the kernel’s THICK_FIN about a shroud, keeps the rest, and appends the wake sentence after', () => {
    const name = 'THICK_FIN cam';
    const kernelThick = `[Warning.THICK_FIN]:  "${name}"`;
    const { handles } = recordingFactory({ warningTexts: [kernelThick, '[Warning.DISCONTINUITY]:  "Body tube"'] });
    const built = buildDesign(noMotors(camTree(name)), handles);
    if ('error' in built) throw new Error(built.error);
    expect(built.info.warningTexts).not.toContain(kernelThick);
    expect(built.info.warningTexts[0]).toBe('[Warning.DISCONTINUITY]:  "Body tube"');
    // The wake sentence names the shroud — and the token — and survives.
    expect(built.info.warningTypes).toEqual(['DISCONTINUITY', 'shroud-wake']);
    expect(built.info.warningTexts).toHaveLength(2);
    expect(built.info.warningTexts[1]).toContain(`“${name}” at 0° sits 220 mm (8.661 in) ahead of a fin of “Fins”`);
  });

  it('the same on the real kernel', () => {
    const built = buildDesign(noMotors(camTree('THICK_FIN cam')), KERNEL_HANDLES);
    if ('error' in built) throw new Error(built.error);
    expect(built.info.warningTexts.filter((w) => w.includes('“THICK_FIN cam” at 0° sits 220 mm (8.661 in) ahead')))
      .toHaveLength(1);
  }, 60_000);

  it('keeps a real fin warning when a shroud has the identical name', () => {
    const warning = '[Warning.THICK_FIN]:  "Fins"';
    const { handles } = recordingFactory({ warningTexts: [warning] });
    const built = buildDesign(noMotors(camTree('Fins', 0.04)), handles);
    if ('error' in built) throw new Error(built.error);
    expect(built.info.warningTexts).toContain(warning);
  });

  /**
   * WHICH THICK-FIN WARNING IS THE SHROUD'S (audit 2026-09-30). The filter
   * looked for each shroud's name ANYWHERE in a warning: a shroud whose Name
   * field had been cleared matched every warning there is (the empty string is
   * in all of them), and one named "Fin" matched the fin set "Fins" — so the
   * real fins' thick-fin accuracy warning went with the shroud's. The kernel
   * quotes each source's name (Message.addSourcesToMessageText), and names a
   * blank-named component after its own type, "[FreeformFinSet.FreeformFinSet]",
   * which nothing here could match.
   */
  it.each([
    ['a shroud whose Name field was cleared', ''],
    ['a shroud named like the start of the fins’ name', 'Fin'],
    ['J1 a shroud named with an inch mark', '1/2" Camera Shroud'],
  ])('keeps the real fins’ thick-fin warning beside %s, and drops the shroud’s (real kernel)', (_what, name) => {
    const built = buildDesign(noMotors(camTree(name, 0.04)), KERNEL_HANDLES);
    if ('error' in built) throw new Error(built.error);
    expect(built.info.warningTexts.filter((w) => w.includes('THICK_FIN')))
      .toEqual(['[Warning.THICK_FIN]:  "Fins"']);
  }, 60_000);
});

describe('buildDesign — a design the kernel refuses', () => {
  it('names the blocking part, found with trial builds through the SAME factory', () => {
    const { handles, calls } = recordingFactory({ refuseNamed: 'Widget' });
    const tree: RocketTree = {
      name: 'R', components: [{ id: 's1', type: 'stage', name: 'Sustainer', children: [
        { id: 'n1', type: 'nosecone', length: 0.1, aftRadius: 0.012, thickness: 0.002 },
        { id: 'b1', type: 'bodytube', name: 'Body tube', length: 0.3, outerRadius: 0.012, thickness: 0.0005,
          children: [{ id: 'w', type: 'widget', name: 'Widget' } as unknown as RocketTree['components'][number]] },
      ] }],
    } as RocketTree;
    const built = buildDesign({
      tree, assigned: [], kbf: true, supersonic: false, measuredDryMassKg: null, primaryMountId: null, currentSetKey: '',
    }, handles);
    expect(built).toEqual({
      error: 'This design could not be built. The likely cause: “Widget” — the rest of the design builds without it.'
        + ' (The simulation reported: Unknown component type: \'widget\')',
    });
    // Every trial started from a fresh engine, like the build itself.
    const builds = calls.filter((c) => c[0] === 'build').length;
    expect(builds).toBeGreaterThan(1);
    expect(calls.filter((c) => c[0] === 'reset')).toHaveLength(builds);
  });
});

/**
 * The first ordering, on the real kernel. A motor set NEVER to ignite, with a
 * weighed pad mass the arithmetic accepts: the hardware write installs a fresh
 * motor configuration on the mount, so unless the build re-applies the
 * ignition after it, the motor is back on AUTOMATIC and flies.
 */
describe('buildDesign — on the real kernel, the weighed motor keeps its ignition', () => {
  async function c6Design(ignition: MountMotor['ignition']) {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const spec = await fetchMotorSpec(findDbMotor('C6', undefined, undefined, 'Estes')!, 5);
    const base: MountMotor = { label: 'C6-5', spec, meta: { label: 'C6-5', manufacturer: 'Estes' }, ignition };
    const dry = (() => {
      const b = buildDesign({
        tree, assigned: [], kbf: true, supersonic: false, measuredDryMassKg: null, primaryMountId: null, currentSetKey: '',
      }, KERNEL_HANDLES);
      if ('error' in b) throw new Error(b.error);
      return b.info.massEmpty;
    })();
    const key = padMassSetKey(tree, { [mount]: base });
    const rec: MountMotor = {
      ...base, padMassKg: dry + catalogueMotorMass(tree, [[mount, base]])! + 0.02, padMassWeighedWith: key,
    };
    const assigned: [string, MountMotor][] = [[mount, rec]];
    return buildDesign({
      tree, assigned, kbf: true, supersonic: false, measuredDryMassKg: null,
      primaryMountId: primaryMountOf(tree, [mount]), currentSetKey: key,
    }, KERNEL_HANDLES);
  }
  const apogee = (b: Awaited<ReturnType<typeof c6Design>>): number => {
    if ('error' in b) throw new Error(b.error);
    expect(b.hardware.state).toBe('ok');
    return (b.rocket.simulate(kernelSimOptions(DEFAULT_CONDITIONS)) as FlightResult).summary.maxAltitude;
  };

  it('a motor set never to light stays unlit through the hardware write', async () => {
    // The control: the same weighed design on AUTOMATIC flies.
    expect(apogee(await c6Design({ event: 'automatic', delay: 0 }))).toBeGreaterThan(100);
    expect(apogee(await c6Design({ event: 'never', delay: 0 }))).toBeLessThan(1);
  }, 120_000);
});


it('enables Hybrid and Kbf before static analysis on a fresh design handle', () => {
  const { handles, calls } = recordingFactory();
  const build = handles.build;
  let hybrid = false;
  handles.build = (tree) => {
    const h = build(tree);
    h.setHybridAero = (on) => { hybrid = on; };
    const info = h.staticInfo;
    h.staticInfo = () => { expect(hybrid).toBe(true); return info(); };
    return h;
  };
  const { input } = starter({ event: 'automatic', delay: 0 }, null);
  const result = buildDesign({ ...input, kbf: false, hybrid: true }, handles);
  expect(result).not.toHaveProperty('error');
  expect(calls).toContainEqual(['kbf', true]);
});

it('hands the user’s length unit to the kernel before it builds, for its airframe-step warnings', () => {
  const { handles, calls } = recordingFactory();
  const { input } = starter({ event: 'automatic', delay: 0 }, null);
  buildDesign({ ...input, lengthUnit: 'in' }, { ...handles, setLengthUnit: (u) => { calls.push(['unit', u]); } });
  expect(calls.slice(0, 3)).toEqual([['reset'], ['unit', 'in'], ['build']]);
  expect(KERNEL_HANDLES.setLengthUnit).toBeTypeOf('function');
});

it('grades the Design stability readout against the personal band without rebuilding', () => {
  const { input } = starter({ event: 'automatic', delay: 0 }, null);
  const { handles, calls } = recordingFactory();
  const built = buildDesign(input, handles);
  if ('error' in built) throw new Error(built.error);
  built.info.stabilityCalibers = 2;
  const callCount = calls.length;
  const glyph = (limits?: Parameters<typeof designSafetyInfo>[1]) => {
    const info = designSafetyInfo(built, limits);
    return stabilityGlyphClass(shownStability(info), info.stabilityFloorCal, effectiveSafetyLimits(info.safetyLimits));
  };
  expect(glyph().label).toBe('stable');
  expect(glyph({ minStaticMargin: 2.9 }).label).toBe('under-stable');
  expect(glyph({ maxStaticMargin: 1.1 }).label).toBe('over-stable');
  expect(designSafetyInfo(built, { minStaticMargin: NaN, maxStaticMargin: 1.1 }).safetyLimits).toEqual({ maxStaticMargin: 1.1 });
  expect(designSafetyInfo(built, { minStaticMargin: 4, maxStaticMargin: 3 })).toBe(built.info);
  expect(calls).toHaveLength(callCount);
});
