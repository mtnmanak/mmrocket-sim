import { testResolution } from './autoDelay.testSupport.js';
import { delayMountsOf } from './autoDelaySolver.js';
// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import type { MountMotor } from '../model/design.js';
import { DEFAULT_CONDITIONS } from '../components/LaunchPanel.js';
import {
  AERO_MODEL_CHANGED, changedSinceRun, designMatchKeyOf, KERNEL_PHYSICS_CHANGED, PHYSICS_REVISION,
  physicsChangeLabels, physicsRevisionsFor, physicsRevisionsMissed, requiresPhysicsRevision,
  runCarriesPhysicsRevision, runMatchesDesign, type SimRun,
} from './simReport.js';
import { flightDataForExport, flownAutoDelays, type FlightDataForExportInput } from './orkFlightData.js';
import { addRun, loadRuns, runsToCsv, runsToTable } from './simStore.js';
import { runStatus } from './runConfiguration.js';

const motor = {
  spec: { designation: 'C6', ejectionDelay: 5 }, meta: { autoDelay: true },
  ignition: { event: 'automatic', delay: 0 },
} as MountMotor;

const treeWith = (node: ComponentNode): RocketTree => ({
  components: [{ type: 'stage', children: [{ type: 'bodytube', children: [node] }] }],
});

const classicModel = { aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false } as const;

it('marks delayed and sourced staged ignition as stale even in Classic', () => {
  const stage = (id: string): ComponentNode => ({
    id, type: 'stage', children: [{ id: id + '-motor', type: 'bodytube', motorMount: true }],
  });
  const sustaining = stage('upper');
  const booster = stage('lower');
  const single = { components: [booster] };
  const stacked = { components: [sustaining, booster] };
  const mount = (id: string, event: MountMotor['ignition']['event'], delay = 0) =>
    [id + '-motor', { ...motor, ignition: { event, delay } }] as const;
  const onPad = mount('lower', 'automatic');
  const delayed = mount('lower', 'launch', 0.537);
  const staged = mount('upper', 'burnout');
  const revision = 'delayed-thrust-knots-v13';
  // C17, C12 and C18 appended the body-base, damping and boat-tail revisions after v13 (model-scoped:
  // Classic never reaches them).
  expect(PHYSICS_REVISION).toBe('canted-fin-roll-v21');

  expect(physicsRevisionsFor(single, [onPad])).not.toContain(revision);
  expect(physicsRevisionsFor(single, [delayed])).toContain(revision);
  expect(physicsRevisionsFor(single, [delayed], ['lower-motor'])).not.toContain(revision);
  expect(physicsRevisionsFor(stacked, [onPad, staged])).toContain(revision);
  expect(physicsRevisionsFor(stacked, [onPad, mount('upper', 'automatic')])).toContain(revision);
  expect(physicsRevisionsFor(stacked, [onPad, mount('upper', 'launch')])).not.toContain(revision);
  expect(physicsRevisionsFor(stacked, [onPad, mount('upper', 'never', 1)])).not.toContain(revision);
  expect(physicsRevisionsFor(stacked, [staged])).not.toContain(revision);
  const old = { physicsRevision: 'inline-pod-base-drag-v11', aeroModel: 'classic' } as const;
  expect(physicsRevisionsMissed(old, { ...classicModel, physicsRevisions: physicsRevisionsFor(stacked, [onPad, staged]) })
    .map(r => r.id)).toEqual([revision]);
  expect(physicsRevisionsMissed(old, { ...classicModel, requiresPhysicsRevision: true })).toEqual([]);
});

it('keeps a fixed ejection charge from sourcing an airstart after burnout separation', () => {
  const revision = 'delayed-thrust-knots-v13';
  const upper: ComponentNode = { type: 'stage', id: 'upper', children: [{ type: 'bodytube', id: 'sustainer', motorMount: true }] };
  const booster: ComponentNode = { type: 'stage', id: 'lower', children: [{ type: 'bodytube', id: 'booster', motorMount: true }] };
  const fixed: MountMotor = { ...motor, spec: { ...motor.spec, ejectionDelay: 0.5 }, meta: { ...motor.meta, autoDelay: false } };
  const assigned = (event: 'ejectioncharge' | 'automatic' | 'burnout', source = fixed) => [
    ['booster', source], ['sustainer', { ...motor, ignition: { event, delay: 0 } }],
  ] as const;
  const tree = (separationEvent: string, separationDelay?: number) => ({
    components: [upper, { ...booster, separationEvent, separationDelay }],
  });

  expect(physicsRevisionsFor(tree('burnout'), assigned('ejectioncharge'))).not.toContain(revision);
  expect(physicsRevisionsFor(tree('burnout', 0.25), assigned('automatic'))).not.toContain(revision);
  expect(physicsRevisionsFor(tree('burnout', 0.5), assigned('ejectioncharge'))).toContain(revision);
  expect(physicsRevisionsFor(tree('burnout', 0.75), assigned('ejectioncharge'))).toContain(revision);
  expect(physicsRevisionsFor(tree('ejection'), assigned('ejectioncharge'))).toContain(revision);
  expect(physicsRevisionsFor(tree('burnout'), assigned('ejectioncharge', motor))).toContain(revision);
  expect(physicsRevisionsFor(tree('burnout'), assigned('burnout'))).toContain(revision);
});

it.each(['two mounts', 'three recovery devices'])('S13a-9-4 requires new series for a v0.217 flight with %s', kind => {
  const installed = [['a', motor], ['b', motor]] as const;
  const tree = treeWith({ type: 'bodytube', children: kind === 'two mounts'
    ? ['a', 'b'].map(id => ({ id, type: 'innertube', motorMount: true }))
    : [0.1, 0.2, 0.3].map(diameter => ({ type: 'parachute', diameter })) });
  const key = { ...classicModel, physicsRevisions: physicsRevisionsFor(tree, kind === 'two mounts' ? installed : []) };
  const old = { physicsRevision: 'geopotential-isa-v7', exportContext: { appVersion: '0.217' } } as SimRun;
  expect(physicsChangeLabels(physicsRevisionsMissed(old, key))).toContain('the motor and recovery ordering physics');
  expect(physicsRevisionsMissed({ ...old, exportContext: { ...old.exportContext!, appVersion: '0.218' } }, key)).toEqual([]);
});

it('W4-r18(c) keeps a recorded two-mount result current while refusing an inexact v0.217 replay', () => {
  const assigned: [string, MountMotor][] = [['a', motor], ['b', motor]];
  const tree = treeWith({ type: 'bodytube', children: assigned.map(([id]) => ({ id, type: 'innertube', motorMount: true })) });
  const key = designMatchKeyOf({ ...classicModel, physicsKey: 'same', tree, assigned, hardwareDeltaKg: 0,
    launch: DEFAULT_CONDITIONS, hasNozzle: false, physicsRevisions: physicsRevisionsFor(tree, assigned) });
  const recorded = { ...key, physicsRevision: 'geopotential-isa-v7', exportContext: { appVersion: '0.217' },
    motorCount: 2, completeMotorCount: true,
    aeroModel: 'classic', rogersKbf: false, delayResolution: testResolution(assigned, [5, 5]) } as unknown as SimRun;
  expect(runMatchesDesign(recorded, key)).toBe(false);
  expect(runMatchesDesign(recorded, key, { includeSeriesRevisions: false })).toBe(true);
  expect(changedSinceRun(recorded, key)).toEqual([]);
  expect(runStatus(recorded, key).label).toBe('Current');
  const edited = { ...key, conditionsKey: 'edited' };
  expect(changedSinceRun(recorded, edited)).toEqual(['the launch conditions']);
  expect(runStatus(recorded, edited)).toMatchObject({ label: 'Changed', title: 'the launch conditions changed since this flight' });
  const incomplete = { ...recorded, completeMotorCount: undefined };
  expect(changedSinceRun(incomplete, key)).toEqual(['the motor and recovery ordering physics']);
  expect(runStatus(incomplete, key).label).toBe('Changed');
});

it.each(['mixed motors', 'simultaneous recovery'])('W4-r18(c) keeps the recorded revision warning for %s', kind => {
  const assigned: [string, MountMotor][] = [['a', motor], ['b', motor]];
  if (kind === 'mixed motors') assigned.push(['c', { ...motor, spec: { ...motor.spec, designation: 'D12' } }]);
  const children: ComponentNode[] = assigned.map(([id]) => ({ id, type: 'innertube', motorMount: true }));
  if (kind === 'simultaneous recovery') {
    children.push(...[0.1, 0.2, 0.3].map<ComponentNode>(diameter => ({ type: 'parachute', diameter, deployEvent: 'apogee' })));
  }
  const tree = treeWith({ type: 'bodytube', children });
  const key = designMatchKeyOf({ ...classicModel, physicsKey: 'same', tree, assigned, hardwareDeltaKg: 0,
    launch: DEFAULT_CONDITIONS, hasNozzle: false, physicsRevisions: physicsRevisionsFor(tree, assigned) });
  const recorded = { ...key, physicsRevision: 'geopotential-isa-v7', exportContext: { appVersion: '0.217' },
    motorCount: assigned.length, completeMotorCount: true, aeroModel: 'classic', rogersKbf: false,
    delayResolution: testResolution(assigned, assigned.map(() => 5)) } as unknown as SimRun;
  expect(runMatchesDesign(recorded, key)).toBe(false);
  expect(changedSinceRun(recorded, key)).toEqual(['the motor and recovery ordering physics']);
  expect(runStatus(recorded, key).label).toBe('Changed');
});

it.each([undefined, 'recovery-radial-mass-v6'])('judges atmosphere provenance on both flown and current model: %s', physicsRevision => {
  const key = designMatchKeyOf({ physicsKey: 'same', assigned: [['mount', motor]], hardwareDeltaKg: 0,
    launch: DEFAULT_CONDITIONS, aeroMode: 'classic', effectiveKbf: true, autoSupersonic: false,
    hasNozzle: false, physicsRevisions: [] });
  const stored = { ...key, physicsRevision, aeroModel: 'classic', rogersKbf: false,
    delayResolution: testResolution([['mount', motor]], [5]), delayS: 5, recommendedDelayS: 5 } as unknown as SimRun;
  expect(changedSinceRun(stored, key)).toEqual([AERO_MODEL_CHANGED]);
  const kbf = { ...stored, rogersKbf: true };
  expect(runMatchesDesign(kbf, key)).toBe(false);
  // C17 and C12: a Kbf run also predates the non-Classic body-base law and damping.
  expect(changedSinceRun(kbf, key))
    .toEqual(['the atmosphere physics', 'the body-base drag physics', 'the pitch and yaw damping physics']);
  // An unknown flown model is judged by the current (Kbf) one: it also misses C17 and C12.
  expect(physicsRevisionsMissed({ ...stored, aeroModel: undefined, rogersKbf: undefined }, key)
    .map(r => r.id)).toEqual(['geopotential-isa-v7', 'body-base-law-a-v14', 'pitch-damping-arm-linear-v15']);
});

it.each([
  ['classic', false, false, true], ['classic', true, false, false],
  ['supersonic', false, false, false], ['hybrid', false, false, false],
  ['auto', false, true, false], ['auto', false, false, true], ['auto', true, false, false],
] as const)('S7a-1 checks v6 atmosphere provenance for %s Kbf=%s supersonic=%s', (aeroMode, effectiveKbf, autoSupersonic, accepted) => {
  const key = designMatchKeyOf({ physicsKey: 'same', assigned: [['mount', motor]], hardwareDeltaKg: 0,
    launch: DEFAULT_CONDITIONS, aeroMode, effectiveKbf, autoSupersonic, hasNozzle: false, physicsRevisions: [] });
  const stored = { ...key, physicsRevision: 'recovery-radial-mass-v6',
    delayResolution: testResolution([['mount', motor]], [5]),
    aeroModel: aeroMode === 'auto' ? autoSupersonic ? 'auto-supersonic' : 'classic' : aeroMode,
    rogersKbf: effectiveKbf, delayS: 5, recommendedDelayS: 5,
  } as unknown as SimRun;
  expect(runMatchesDesign(stored, key)).toBe(accepted);
  // A legacy boolean-only caller cannot rule out the later generated-drag
  // revision. The explicit empty list above still accepts unaffected Classic.
  expect(runMatchesDesign(stored, { ...key, physicsRevisions: undefined, requiresPhysicsRevision: true })).toBe(false);
  // Every non-accepted case flies a non-Classic model, so it also predates C17 and C12.
  expect(physicsRevisionsMissed(stored, key).map(r => r.id))
    .toEqual(accepted ? [] : ['geopotential-isa-v7', 'body-base-law-a-v14', 'pitch-damping-arm-linear-v15']);
  expect(runMatchesDesign({ ...stored, physicsRevision: PHYSICS_REVISION }, key)).toBe(true);
});

describe('K9/K15 upgrade provenance', () => {
  it.each([
    { type: 'launchlug', position: { method: 'top', offset: 0.01 } },
    { type: 'railbutton', position: { method: 'top', offset: 0.01 } },
    { type: 'transition', foreShoulderThickness: 0.002 },
    { type: 'transition', aftShoulderThickness: 0.002, aftShoulderCapped: true },
  ] as ComponentNode[])('rejects an unstamped nested $type without changing any persisted key', (node) => {
    const tree = treeWith(node);
    const key = designMatchKeyOf({
      physicsKey: JSON.stringify(tree), assigned: [['mount', motor]], hardwareDeltaKg: 0,
      launch: DEFAULT_CONDITIONS, aeroMode: 'classic', effectiveKbf: false,
      autoSupersonic: false, hasNozzle: false,
      requiresPhysicsRevision: requiresPhysicsRevision(tree),
    });
    const stored = {
      delayResolution: testResolution([['mount', motor]], [5]),
      id: 'pre-release', when: 1, flightConfigId: 'A', rocket: 'Historical rocket',
      designKey: key.designKey, motorSetKey: key.motorSetKey, motorDataKey: key.motorDataKey, conditionsKey: key.conditionsKey,
      aeroModel: 'classic', rogersKbf: false, delayS: 5, recommendedDelayS: 5,
      maxAltitude: 123, comments: 'Historical safety report',
    } as SimRun;
    const input: FlightDataForExportInput = {
      runs: [stored], savedConfigs: [{ id: 'A', name: 'A', isDefault: true, motors: { mount: motor } }],
      activeConfigId: 'A', assigned: [['mount', motor]], mountIds: ['mount'],
      ...key, model: key, hasNozzle: false, motorSetKeyOf: () => key.motorSetKey,
      primaryMountOf: () => 'mount', hardwareDeltaKg: 0,
    };
    expect(requiresPhysicsRevision(tree)).toBe(true);
    expect(runMatchesDesign(stored, key)).toBe(false);
    expect(changedSinceRun(stored, key)).toEqual([KERNEL_PHYSICS_CHANGED]);
    expect(flightDataForExport(input)).toEqual({});
    expect(flownAutoDelays(input)).toEqual({});
    // Inactive configurations and designs with no configuration share the guard.
    expect(flownAutoDelays({ ...input, activeConfigId: 'B', assigned: [] })).toEqual({});
    expect(flightDataForExport({ ...input, activeConfigId: 'B', assigned: [] })).toEqual({});
    expect(flownAutoDelays({ ...input, activeConfigId: null, savedConfigs: [],
      runs: [{ ...stored, flightConfigId: undefined }] })).toEqual({});

    const fresh = { ...stored, id: 'new-launch', physicsRevision: PHYSICS_REVISION };
    expect(runMatchesDesign(fresh, key)).toBe(true);
    expect(changedSinceRun(fresh, key)).toEqual([]);
    expect(Object.keys(flightDataForExport({ ...input, runs: [fresh] }))).toEqual(['A']);
    expect(flownAutoDelays({ ...input, runs: [fresh] })).toEqual({ A: { mount: 5 } });
    const inactive = { ...input, runs: [fresh], activeConfigId: 'B', assigned: [] };
    expect(flownAutoDelays(inactive)).toEqual({ A: { mount: 5 } });
    expect(Object.keys(flightDataForExport(inactive))).toEqual(['A']);
    expect(flownAutoDelays({ ...input, activeConfigId: null, savedConfigs: [],
      runs: [{ ...fresh, flightConfigId: undefined }] })).toEqual({ '': { mount: 5 } });
    // Kernel changes apply to every aero model, including auto-resolved flights.
    for (const [aeroModel, rogersKbf] of [
      ['classic', false], ['classic', true], ['supersonic', false], ['auto-supersonic', false],
    ] as const) {
      const model = { ...key, aeroMode: aeroModel === 'classic' ? 'classic' as const : 'supersonic' as const,
        effectiveKbf: rogersKbf };
      const onModel = { ...stored, aeroModel, rogersKbf };
      expect(runMatchesDesign(onModel, model)).toBe(false);
      expect(changedSinceRun(onModel, model)).toEqual([KERNEL_PHYSICS_CHANGED]);
      expect(flightDataForExport({ ...input, model, runs: [onModel] })).toEqual({});
      expect(runMatchesDesign({ ...onModel, physicsRevision: PHYSICS_REVISION }, model)).toBe(true);
    }
    // A stale newest row cannot mask a qualifying flight further down history.
    expect(flownAutoDelays({ ...input, runs: [stored, fresh] })).toEqual({ A: { mount: 5 } });
    expect(Object.keys(flightDataForExport({ ...input, runs: [stored, fresh] }))).toEqual(['A']);
    for (const stamp of ['old-revision', '', null, 1, true]) {
      const bad = { ...stored, physicsRevision: stamp } as SimRun;
      expect(runMatchesDesign(bad, key)).toBe(false);
      expect(flightDataForExport({ ...input, runs: [bad] })).toEqual({});
      expect(flownAutoDelays({ ...input, runs: [bad] })).toEqual({});
    }

    // Loading and historical CSV export must never silently re-stamp or replace a report.
    localStorage.clear();
    addRun(stored);
    addRun(fresh);
    const restored = loadRuns();
    expect(restored[0]!.physicsRevision).toBe(PHYSICS_REVISION);
    expect(restored[1]).toEqual(stored);
    expect(runsToCsv([restored[1]!])).toContain('Historical safety report');
    expect(runsToCsv([restored[1]!])).toContain('123');
    // XLSX consumes this same table, with no simulation or provenance migration.
    expect(runsToTable([restored[1]!]).rows[0]).toContain('Historical safety report');
  });

  it.each([
    { type: 'protuberance' }, { type: 'fairing' }, { type: 'bodytube' },
    { type: 'transition' }, { type: 'transition', foreShoulderThickness: 0, aftShoulderThickness: 0 },
    { type: 'nosecone', shoulderThickness: 0.002 },
  ] as ComponentNode[])('keeps unaffected $type history reproducible', (node) => {
    const requires = requiresPhysicsRevision(treeWith(node));
    expect(requires).toBe(false);
    const key = { designKey: 'd', motorSetKey: 'm', motorDataKey: 'data', conditionsKey: 'c',
      delayMounts: delayMountsOf([['mount', motor]]),
      aeroMode: 'classic' as const, effectiveKbf: false, autoSupersonic: false,
      requiresPhysicsRevision: requires };
    const run = { ...key, aeroModel: 'classic', rogersKbf: false,
      delayResolution: testResolution([['mount', motor]], [5]),
    } as unknown as SimRun;
    expect(runMatchesDesign(run, key)).toBe(true);
    expect(changedSinceRun(run, key)).toEqual([]);
  });

  it('does not attribute an old batch row to the current tree without a design key', () => {
    expect(changedSinceRun({ conditionsKey: 'c' } as SimRun, {
      delayMounts: delayMountsOf([['mount', motor]]),
      designKey: 'd', motorSetKey: 'm', motorDataKey: 'data', conditionsKey: 'c', requiresPhysicsRevision: true,
      aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false,
    })).toBeNull();
  });
});

describe('ordered physics revision history', () => {
  it.each([
    [{ type: 'transition', aftShoulderThickness: 0.002 }, true],
    [{ type: 'launchlug' }, true],
    [{ type: 'railbutton' }, false],
    [{ type: 'protuberance' }, true],
  ] as [ComponentNode, boolean][])('v0.143 on %s only needs later applicable revisions', (node, accepted) => {
    const tree = treeWith(node);
    const key = designMatchKeyOf({ physicsKey: 'same', assigned: [['mount', motor]], hardwareDeltaKg: 0,
      launch: DEFAULT_CONDITIONS, aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false,
      hasNozzle: false, physicsRevisions: physicsRevisionsFor(tree) });
    const run = { ...key, id: 'old', physicsRevision: 'guide-clearance-transition-mass-v1',
      delayResolution: testResolution([['mount', motor]], [5]),
      aeroModel: 'classic', rogersKbf: false, delayS: 5, recommendedDelayS: 5, flightConfigId: 'A', when: 1, maxAltitude: 100, comments: '' } as unknown as SimRun;
    const input: FlightDataForExportInput = { ...key, runs: [run], savedConfigs: [{ id: 'A', name: 'A', isDefault: true, motors: { mount: motor } }], activeConfigId: 'A',
      assigned: [['mount', motor]], mountIds: ['mount'], model: key, hasNozzle: false,
      motorSetKeyOf: () => key.motorSetKey, primaryMountOf: () => 'mount', hardwareDeltaKg: 0 };
    expect(runMatchesDesign(run, key)).toBe(accepted);
    // With the per-revision list, the banner names only what this run missed.
    expect(changedSinceRun(run, key)).toEqual(accepted ? [] : ['the rail-button guidance physics']);
    expect(Object.keys(flightDataForExport(input)).length > 0).toBe(accepted);
    expect(Object.keys(flownAutoDelays(input)).length > 0).toBe(accepted);
    expect(runCarriesPhysicsRevision({ physicsRevision: PHYSICS_REVISION }, key)).toBe(true);
    expect(runCarriesPhysicsRevision({}, key)).toBe(String(node.type) === 'protuberance');
  });
});

describe('in-line pod base drag provenance', () => {
  it('stamps new runs and flags older Classic runs with a one-copy coaxial or free zero-offset pod', () => {
    const id = 'inline-pod-base-drag-v11';
    expect(PHYSICS_REVISION).toBe('canted-fin-roll-v21');
    const old = { physicsRevision: 'radius-ring-instances-v10' };
    for (const instanceCount of [undefined, 1, 2]) {
      for (const radiusMethod of [undefined, 'coaxial', 'free', 'relative', 'surface']) {
        for (const radiusOffset of [undefined, 0, 0.025]) {
          const pod: ComponentNode = { type: 'podset', instanceCount, radiusMethod, radiusOffset,
            children: [{ type: 'bodytube' }] };
          const tree = treeWith({ type: 'bodytube', children: [pod] });
          const cur = { ...classicModel, physicsRevisions: physicsRevisionsFor(tree) };
          const affected = instanceCount === 1 && (radiusMethod === 'coaxial'
            || (radiusMethod === 'free' && (radiusOffset ?? 0) === 0));
          expect(physicsRevisionsMissed(old, cur).map(r => r.id)).toEqual(affected ? [id] : []);
          expect(physicsRevisionsMissed({ physicsRevision: id }, cur)).toEqual([]);
          expect(physicsRevisionsMissed({ physicsRevision: PHYSICS_REVISION }, cur)).toEqual([]);
        }
      }
    }
  });
});

describe('K6 recovery radial placement revision', () => {
  it.each((['parachute', 'streamer', 'shockcord'] as const).flatMap(type =>
    [0, Math.PI / 2].map(radialDirection => ({ type, radialDirection }))))(
    'flags v5 runs with offset $type at $radialDirection radians regardless of fin cant', ({ type, radialDirection }) => {
      const old = { physicsRevision: 'pods-only-base-drag-v5' };
      for (const crossSection of ['rounded', 'airfoil']) {
        for (const radialPosition of [-0.015, 0, 0.015]) {
          for (const cant of [-0.02, 0, 0.02]) {
            const tree = treeWith({ type: 'bodytube', children: [
              { type, radialPosition, radialDirection }, { type: 'freeformfinset', crossSection, cant },
            ] });
            const cur = { ...classicModel, physicsRevisions: physicsRevisionsFor(tree) };
            const missed = physicsRevisionsMissed(old, cur);
            const affected = radialPosition !== 0;
            expect(missed.map((r) => r.id)).toEqual(affected ? ['recovery-radial-mass-v6'] : []);
            expect(physicsChangeLabels(missed)).toEqual(affected ? ['the recovery-part placement physics'] : []);
            expect(physicsRevisionsMissed({ physicsRevision: PHYSICS_REVISION }, cur)).toEqual([]);
          }
        }
      }
    });
});

it.each(['centeringring', 'bulkhead', 'tubecoupler', 'engineblock'] as const)(
  'J5-S3 scopes the revision to repeated radius rings (%s)', type => {
    for (const instanceCount of [1, 3]) {
      const cur = { ...classicModel, physicsRevisions: physicsRevisionsFor(treeWith({ type, instanceCount })) };
      expect(physicsRevisionsMissed({ physicsRevision: 'post-separation-generated-drag-v8' }, cur).map(r => r.id))
        .toEqual(instanceCount > 1 && (type === 'centeringring' || type === 'bulkhead') ? ['radius-ring-instances-v10'] : []);
    }
  });

it('S7b-2 scopes nozzle provenance to two loaded mounts under pressure-thrust models', () => {
  for (const cluster of ['single', '3-ring']) for (const nozzleExitDiameter of [0, 0.02, undefined]) {
    for (const second of [false, true]) for (const loaded of [false, true]) for (const refused of [false, true]) {
      const tree: RocketTree = { components: [{ type: 'stage', nozzleExitDiameter, children: [
        { type: 'innertube', id: 'mount', motorMount: true, cluster },
        ...(second ? [{ type: 'innertube' as const, id: 'other', motorMount: true }] : []),
      ] }] };
      const assigned: [string, MountMotor][] = [['mount', motor], ...(loaded ? [['other', motor] as [string, MountMotor]] : [])];
      for (const effectiveKbf of [false, true]) {
        const cur = { ...classicModel, effectiveKbf,
          physicsRevisions: physicsRevisionsFor(tree, assigned, refused ? ['other'] : []) };
        const old = { physicsRevision: 'post-separation-generated-drag-v8', aeroModel: 'classic' as const, rogersKbf: effectiveKbf };
        // A Kbf run also predates C17's body-base law and C12's damping, whatever the nozzle.
        expect(physicsRevisionsMissed(old, cur).map(r => r.id))
          .toEqual([...(effectiveKbf && second && loaded && !refused && nozzleExitDiameter !== undefined && nozzleExitDiameter > 0
            ? ['burning-motor-nozzle-share-v9'] : []),
          ...(effectiveKbf ? ['body-base-law-a-v14', 'pitch-damping-arm-linear-v15'] : [])]);
      }
    }
  }
});

it.each(['centeringring', 'bulkhead'] as const)('J5-S3 excludes only coincident overridden %s copies', type => {
  for (const instanceSeparation of [undefined, 0, 0.1]) for (const overrideMass of [undefined, 0, 0.06]) {
    const affected = physicsRevisionsFor(treeWith({ type, instanceCount: 3, instanceSeparation, overrideMass }));
    expect(affected.includes('radius-ring-instances-v10')).toBe(instanceSeparation === 0.1 || overrideMass === undefined);
  }
});

describe('post-separation generated drag provenance', () => {
  it.each(['protuberance', 'fairing', 'bodytube'] as const)('scopes stale %s runs to separating designs', type => {
    const part = { type } as ComponentNode;
    const serial = treeWith(part);
    const twoStage = { components: [...serial.components, { type: 'stage' }] } as RocketTree;
    const pod = treeWith({ type: 'podset', children: [part] });
    const parallel = treeWith({ type: 'parallelstage', children: [part] });
    for (const [tree, separating] of [[serial, false], [twoStage, true], [pod, false], [parallel, true]] as const) {
      const affected = separating && type !== 'bodytube';
      const key = designMatchKeyOf({ physicsKey: 'same', assigned: [['mount', motor]], hardwareDeltaKg: 0,
        launch: DEFAULT_CONDITIONS, ...classicModel, hasNozzle: false, physicsRevisions: physicsRevisionsFor(tree) });
      for (const physicsRevision of [undefined, 'geopotential-isa-v7']) {
        const run = { ...key, physicsRevision, aeroModel: 'classic', rogersKbf: false,
          delayResolution: testResolution([['mount', motor]], [5]), delayS: 5, recommendedDelayS: 5 } as unknown as SimRun;
        expect(runMatchesDesign(run, key)).toBe(!affected);
        expect(changedSinceRun(run, key)).toEqual(affected ? ['the post-separation protuberance and shroud drag physics'] : []);
        expect(runMatchesDesign({ ...run, physicsRevision: PHYSICS_REVISION }, key)).toBe(true);
      }
    }
  });
});

describe('v0.144 revisions: roll inertia, strap-on nozzle, pods-only base', () => {
  const fin = (cant: number): ComponentNode => ({ type: 'trapezoidfinset', finCount: 3, cant });
  const lug: ComponentNode = { type: 'launchlug' };
  const stage = (...children: ComponentNode[]): RocketTree => ({
    components: [{ type: 'stage', children: [{ type: 'bodytube', children }] }],
  });
  const mount: ComponentNode = { type: 'innertube', motorMount: true };
  const strapOn: RocketTree = { components: [{ type: 'stage', children: [{ type: 'bodytube', children: [
    { type: 'parallelstage', children: [{ type: 'bodytube', children: [mount] }] }] }] }] };
  const podsOnly: RocketTree = { components: [{ type: 'stage', children: [{ type: 'bodytube', children: [
    { type: 'podset', children: [{ type: 'bodytube', children: [mount] }] }] }] }] };

  it.each([
    ['an uncanted design with a lug', stage(lug, fin(0)), []],
    ['a canted design with a lug', stage(lug, fin(0.05)), ['true-cg-roll-inertia-v3']],
    ['a design canted the other way with a lug', stage(lug, fin(-0.05)), ['true-cg-roll-inertia-v3']],
    ['a canted, symmetric, lug-free design', stage(fin(0.05)), []],
    ['a strap-on that owns a mount', strapOn, ['strap-on-nozzle-v4']],
    ['a pod that owns a mount', podsOnly, ['pods-only-base-drag-v5']],
  ] as [string, RocketTree, string[]][])('%s: v0.144 revisions %j', (_, tree, expected) => {
    const later = physicsRevisionsFor(tree).filter((id) => /-v[345]$/.test(id));
    expect(later).toEqual(expected);
  });

  it('names only the revisions a run missed, in order', () => {
    const tree = stage(lug, { type: 'railbutton' }, fin(0.05));
    const cur = { ...classicModel, physicsRevisions: physicsRevisionsFor(tree) };
    const missed = physicsRevisionsMissed({ physicsRevision: 'guide-clearance-transition-mass-v1' }, cur);
    expect(missed.map((r) => r.id)).toEqual(['two-button-guidance-v2', 'true-cg-roll-inertia-v3']);
    // One banner entry each, so a description's own "and" cannot run into the next.
    expect(physicsChangeLabels(missed)).toEqual(['the rail-button guidance physics', 'the roll-inertia physics']);
    expect(physicsChangeLabels(physicsRevisionsMissed({}, { ...classicModel, physicsRevisions: ['strap-on-nozzle-v4'] })))
      .toEqual(['the strap-on nozzle physics']);
    expect(physicsRevisionsMissed({ physicsRevision: PHYSICS_REVISION }, cur)).toEqual([]);
  });
});

describe('C17 body-base law A provenance', () => {
  const revision = 'body-base-law-a-v14';
  // Stored aeroModel/rogersKbf as buildSimRun records them: Auto stores its resolved model.
  it.each([
    ['Classic', 'classic', false, false, 'classic', false],
    ['Rogers Kbf', 'classic', true, false, 'classic', true],
    ['Supersonic', 'supersonic', false, false, 'supersonic', true],
    ['Hybrid', 'hybrid', false, false, 'hybrid', true],
    ['Auto (Kbf)', 'auto', true, false, 'classic', true],
    ['Auto (Supersonic)', 'auto', false, true, 'auto-supersonic', true],
  ] as const)('%s: a run flown before C17 is stale only off Classic', (_name, aeroMode, effectiveKbf, autoSupersonic, aeroModel, stale) => {
    const tree = treeWith({ type: 'innertube', id: 'mount', motorMount: true });
    const cur = { aeroMode, effectiveKbf, autoSupersonic, physicsRevisions: physicsRevisionsFor(tree, [['mount', motor]]) };
    // Model-scoped: never a geometry revision, so it never sets the legacy boolean.
    expect(cur.physicsRevisions).not.toContain(revision);
    expect(requiresPhysicsRevision(tree)).toBe(false);
    const old = { physicsRevision: 'delayed-thrust-knots-v13', aeroModel, rogersKbf: effectiveKbf } as const;
    // A run flown before C17 also predates C12's damping, which follows it on the same boundary.
    const missed = stale ? [revision, 'pitch-damping-arm-linear-v15'] : [];
    expect(physicsRevisionsMissed(old, cur).map(r => r.id)).toEqual(missed);
    expect(physicsChangeLabels(physicsRevisionsMissed(old, cur)))
      .toEqual(stale ? ['the body-base drag physics', 'the pitch and yaw damping physics'] : []);
    // Aero, not atmosphere: retained auto-delay and recovery evidence does not exempt it.
    expect(physicsRevisionsMissed(old, cur, { includeModelRevisions: false }).map(r => r.id)).toEqual(missed);
    expect(runCarriesPhysicsRevision({ ...old, physicsRevision: PHYSICS_REVISION }, cur)).toBe(true);
  });

  it('leaves a model switch to the model-change flag, not this revision', () => {
    const kbf = { aeroMode: 'classic', effectiveKbf: true, autoSupersonic: false, physicsRevisions: [] } as const;
    const classicRun = { physicsRevision: 'delayed-thrust-knots-v13', aeroModel: 'classic', rogersKbf: false } as const;
    expect(physicsRevisionsMissed(classicRun, kbf).map(r => r.id)).toEqual([]);
    const kbfRun = { ...classicRun, rogersKbf: true };
    expect(physicsRevisionsMissed(kbfRun, classicModel).map(r => r.id)).toEqual([]);
  });
});

describe('C12 pitch/yaw damping provenance', () => {
  const revision = 'pitch-damping-arm-linear-v15';
  // Stored aeroModel/rogersKbf as buildSimRun records them: Auto stores its resolved model.
  it.each([
    ['Classic', 'classic', false, false, 'classic', false],
    ['Rogers Kbf', 'classic', true, false, 'classic', true],
    ['Supersonic', 'supersonic', false, false, 'supersonic', true],
    ['Hybrid', 'hybrid', false, false, 'hybrid', true],
    ['Auto (Kbf)', 'auto', true, false, 'classic', true],
    ['Auto (Supersonic)', 'auto', false, true, 'auto-supersonic', true],
  ] as const)('%s: a run flown before C12 is stale only off Classic', (_name, aeroMode, effectiveKbf, autoSupersonic, aeroModel, stale) => {
    const tree = treeWith({ type: 'innertube', id: 'mount', motorMount: true });
    const cur = { aeroMode, effectiveKbf, autoSupersonic, physicsRevisions: physicsRevisionsFor(tree, [['mount', motor]]) };
    // Model-scoped: never a geometry revision, so it never sets the legacy boolean.
    expect(cur.physicsRevisions).not.toContain(revision);
    expect(requiresPhysicsRevision(tree)).toBe(false);
    const old = { physicsRevision: 'body-base-law-a-v14', aeroModel, rogersKbf: effectiveKbf } as const;
    expect(physicsRevisionsMissed(old, cur).map(r => r.id)).toEqual(stale ? [revision] : []);
    expect(physicsChangeLabels(physicsRevisionsMissed(old, cur))).toEqual(stale ? ['the pitch and yaw damping physics'] : []);
    // Aero, not atmosphere: retained auto-delay and recovery evidence does not exempt it.
    expect(physicsRevisionsMissed(old, cur, { includeModelRevisions: false }).map(r => r.id)).toEqual(stale ? [revision] : []);
    expect(runCarriesPhysicsRevision({ ...old, physicsRevision: PHYSICS_REVISION }, cur)).toBe(true);
  });

  it('leaves a model switch to the model-change flag, not this revision', () => {
    const kbf = { aeroMode: 'classic', effectiveKbf: true, autoSupersonic: false, physicsRevisions: [] } as const;
    const classicRun = { physicsRevision: 'body-base-law-a-v14', aeroModel: 'classic', rogersKbf: false } as const;
    expect(physicsRevisionsMissed(classicRun, kbf).map(r => r.id)).toEqual([]);
    const kbfRun = { ...classicRun, rogersKbf: true };
    expect(physicsRevisionsMissed(kbfRun, classicModel).map(r => r.id)).toEqual([]);
  });
});

describe('C18 boat-tail base law A16 provenance', () => {
  const revision = 'boat-tail-base-a16-v16';
  const R = 0.02;
  // A body tube, then a conical tail of the given chord half-angle, then nothing (an exposed base).
  const tailed = (deg: number, extra: Partial<ComponentNode> = {}): RocketTree => ({
    components: [{ type: 'stage', children: [
      { type: 'nosecone', length: 0.1, aftRadius: R },
      { type: 'bodytube', length: 0.4, outerRadius: R, children: [{ type: 'innertube', id: 'mount', motorMount: true }] },
      { type: 'transition', length: 0.03, foreRadius: R, aftRadius: R - 0.03 * Math.tan(deg * Math.PI / 180), ...extra },
    ] }],
  });
  const revisionsOf = (tree: RocketTree) => physicsRevisionsFor(tree, [['mount', motor]]);

  it.each([
    [3, true], [9.46, true], [16, true], [16.0005, true], [16.002, false], [25.6, false], [37.3, false],
  ] as const)('a %f deg narrowing tail is named: %s', (deg, named) => {
    expect(revisionsOf(tailed(deg)).includes(revision)).toBe(named);
  });

  it('names a part the kernel can reach and nothing that cannot narrow to a base', () => {
    // An automatic fore radius resolves from the tube ahead: R, so the 3 deg tail is named.
    expect(revisionsOf(tailed(3, { foreRadius: undefined }))).toContain(revision);
    // A widening transition (a flare), a zero-length transition (a disk to the kernel), and a
    // tail cone (a flipped nose cone ends in a point) leave no boat-tail base.
    const flare: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'bodytube', length: 0.4, outerRadius: R },
      { type: 'transition', length: 0.03, foreRadius: R, aftRadius: R * 1.2 },
    ] }] };
    expect(revisionsOf(flare)).not.toContain(revision);
    expect(revisionsOf(tailed(3, { length: 0 }))).not.toContain(revision);
    const tailCone: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'bodytube', length: 0.4, outerRadius: R },
      { type: 'nosecone', length: 0.3, aftRadius: R, flipped: true },
    ] }] };
    expect(revisionsOf(tailCone)).not.toContain(revision);
    // A gentle taper inside a pod is reached too (the kernel's base pass covers every part).
    const pod: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'bodytube', length: 0.4, outerRadius: R, children: [{ type: 'podset', children: [
        { type: 'bodytube', length: 0.2, outerRadius: 0.01 },
        { type: 'transition', length: 0.05, foreRadius: 0.01, aftRadius: 0.008 },
      ] }] },
    ] }] };
    expect(revisionsOf(pod)).toContain(revision);
  });

  // Stored aeroModel/rogersKbf as buildSimRun records them: Auto stores its resolved model.
  it.each([
    ['Classic', 'classic', false, false, 'classic', false],
    ['Rogers Kbf', 'classic', true, false, 'classic', false],
    ['Supersonic', 'supersonic', false, false, 'supersonic', true],
    ['Hybrid', 'hybrid', false, false, 'hybrid', true],
    ['Auto (Kbf)', 'auto', true, false, 'classic', false],
    ['Auto (Supersonic)', 'auto', false, true, 'auto-supersonic', true],
  ] as const)('%s: a run flown before C18 is stale only where A16 acts', (_name, aeroMode, effectiveKbf, autoSupersonic, aeroModel, stale) => {
    const tree = tailed(9.46);
    const cur = { aeroMode, effectiveKbf, autoSupersonic, physicsRevisions: revisionsOf(tree) };
    expect(cur.physicsRevisions).toContain(revision);
    // Model-scoped as well: it never sets the legacy boolean.
    expect(requiresPhysicsRevision(tree)).toBe(false);
    const old = { physicsRevision: 'pitch-damping-arm-linear-v15', aeroModel, rogersKbf: effectiveKbf } as const;
    expect(physicsRevisionsMissed(old, cur).map(r => r.id)).toEqual(stale ? [revision] : []);
    expect(physicsChangeLabels(physicsRevisionsMissed(old, cur))).toEqual(stale ? ['the boat-tail base drag physics'] : []);
    // Aero, not atmosphere: retained auto-delay and recovery evidence does not exempt it.
    expect(physicsRevisionsMissed(old, cur, { includeModelRevisions: false }).map(r => r.id)).toEqual(stale ? [revision] : []);
    expect(runCarriesPhysicsRevision({ ...old, physicsRevision: PHYSICS_REVISION }, cur)).toBe(true);
    // A steeper tail (above the cap) leaves every model's run current.
    const steep = { ...cur, physicsRevisions: revisionsOf(tailed(25.6)) };
    expect(physicsRevisionsMissed(old, steep).map(r => r.id)).toEqual([]);
  });

  it('leaves a model switch to the model-change flag, not this revision', () => {
    const supersonic = { aeroMode: 'supersonic', effectiveKbf: false, autoSupersonic: false,
      physicsRevisions: revisionsOf(tailed(5)) } as const;
    const kbfRun = { physicsRevision: 'pitch-damping-arm-linear-v15', aeroModel: 'classic', rogersKbf: true } as const;
    expect(physicsRevisionsMissed(kbfRun, supersonic).map(r => r.id)).toEqual([]);
    const supersonicRun = { ...kbfRun, aeroModel: 'supersonic', rogersKbf: false } as const;
    const kbf = { ...supersonic, aeroMode: 'classic', effectiveKbf: true } as const;
    expect(physicsRevisionsMissed(supersonicRun, kbf).map(r => r.id)).toEqual([]);
  });
});

describe('C18 boat-tail provenance reads the run\'s recorded peak Mach', () => {
  const R = 0.02;
  const tree: RocketTree = { components: [{ type: 'stage', children: [
    { type: 'bodytube', length: 0.4, outerRadius: R, children: [{ type: 'innertube', id: 'mount', motorMount: true }] },
    { type: 'transition', length: 0.03, foreRadius: R, aftRadius: R - 0.005 },
  ] }] };
  const cur = { aeroMode: 'supersonic', effectiveKbf: false, autoSupersonic: false,
    physicsRevisions: physicsRevisionsFor(tree, [['mount', motor]]) } as const;
  const old = { physicsRevision: 'pitch-damping-arm-linear-v15', aeroModel: 'supersonic', rogersKbf: false } as const;
  it.each([
    [undefined, true], [Number.NaN, true], [0.5, false], [0.9999, false], [1.0, true], [1.0464, true], [2.0, true],
  ] as const)('a run with recorded peak Mach %s is stale: %s', (maxMach, stale) => {
    const run = maxMach === undefined ? old : { ...old, maxMach };
    expect(physicsRevisionsMissed(run, cur).map(r => r.id)).toEqual(stale ? ['boat-tail-base-a16-v16'] : []);
    // The same answer with the Auto-delay and recovery-evidence options.
    expect(physicsRevisionsMissed(run, cur, { includeModelRevisions: false, includeSeriesRevisions: false })
      .map(r => r.id)).toEqual(stale ? ['boat-tail-base-a16-v16'] : []);
  });
  it('leaves every other revision to its own scope: a slow Kbf run still misses the damping', () => {
    const kbfCur = { ...cur, aeroMode: 'classic', effectiveKbf: true } as const;
    const kbfRun = { physicsRevision: 'body-base-law-a-v14', aeroModel: 'classic', rogersKbf: true, maxMach: 0.5 } as const;
    expect(physicsRevisionsMissed(kbfRun, kbfCur).map(r => r.id)).toEqual(['pitch-damping-arm-linear-v15']);
  });
});

describe('tumble gate provenance (TUMBLE-GATE-1)', () => {
  const landed = { physicsRevision: 'nozzle-fade-v17', aeroModel: 'classic', rogersKbf: true, timeToApogee: 10, totalFlightTime: 60 } as const;
  const cur = { aeroMode: 'classic', effectiveKbf: true, autoSupersonic: false } as const;
  const warned = (noRecoveryDescent: string) => [{ key: 'NO_RECOVERY_DEVICE', noRecoveryDescent }] as unknown as SimRun['simWarnings'];
  const opened = (...times: number[]) => times.map(time => ({ device: 'Main', time })) as unknown as SimRun['deployments'];
  it.each([
    ['a chute at apogee', { deployments: opened(10.001, 40) }, false],
    ['a chute half a second after apogee', { deployments: opened(10.5) }, false],
    ['a long fall before the first chute', { deployments: opened(25) }, true],
    ['a chute on the way up', { deployments: opened(8) }, false],
    ['a chute that never opened', { deployments: [] }, true],
    ['no opening on record', {}, true],
    ['no device, tumbled', { simWarnings: warned('tumble') }, true],
    ['no device, nose first', { simWarnings: warned('ballistic') }, false],
    ['a booster that tumbled', { deployments: opened(10), branches: [{ tumbles: false }, { tumbles: true }] }, true],
    ['a flight that stopped before apogee', { timeToApogee: 60 }, false],
  ] as [string, Partial<SimRun>, boolean][])('%s', (_name, evidence, stale) => {
    for (const model of [{}, { rogersKbf: false }, { aeroModel: 'supersonic' }, { aeroModel: 'hybrid' }] as Partial<SimRun>[]) {
      const now = model.aeroModel ? { ...cur, aeroMode: model.aeroModel as 'supersonic' | 'hybrid' } : { ...cur, effectiveKbf: model.rogersKbf ?? true };
      const run = { ...landed, ...model, ...evidence } as Parameters<typeof physicsRevisionsMissed>[0];
      expect(physicsRevisionsMissed(run, now).map(r => r.id)).toEqual(stale ? ['tumble-gate-v18'] : []);
      expect(physicsRevisionsMissed({ ...run, physicsRevision: PHYSICS_REVISION }, now)).toEqual([]);
    }
  });

  it.each([
    ['one stage', {}, false],
    ['a booster that left before apogee', { branches: [{ tumbles: true }], recoveryEvents: [{ type: 'BURNOUT', time: 2 }, { type: 'STAGE_SEPARATION', time: 2.1 }] }, false],
    // Flown on both kernels: the charge at 17 s came before the landing (28.8 s) and comes after it now (15.9 s),
    // so the sustainer lands with the booster on: 92 g on the chute, not 55 g.
    ['a separation after apogee', { branches: [{ tumbles: false }], recoveryEvents: [{ type: 'BURNOUT', time: 2 }, { type: 'STAGE_SEPARATION', time: 17 }] }, true],
    ['stages without that evidence', { branches: [{ tumbles: true }] }, true],
  ] as [string, Partial<SimRun>, boolean][])('keeps Auto delays and recovery evidence across it only if staging was over by apogee: %s', (_name, evidence, stale) => {
    const run = { ...landed, deployments: opened(30), ...evidence } as Parameters<typeof physicsRevisionsMissed>[0];
    expect(physicsRevisionsMissed(run, cur).map(r => r.id)).toEqual(['tumble-gate-v18']);
    expect(physicsRevisionsMissed(run, cur, { includeModelRevisions: false }).map(r => r.id)).toEqual(stale ? ['tumble-gate-v18'] : []);
  });
});

describe('corrected roll of canted fins provenance (Tier 0 row 230)', () => {
  const revision = 'canted-fin-roll-v21';
  const old = { physicsRevision: 'tumble-gate-v18' } as const;
  const curFor = (tree: RocketTree, aeroMode: 'classic' | 'supersonic' | 'auto' | 'hybrid', effectiveKbf: boolean, autoSupersonic = false) =>
    ({ aeroMode, effectiveKbf, autoSupersonic, physicsRevisions: physicsRevisionsFor(tree) });
  const canted = (type: ComponentNode['type'], cant = 0.01) => treeWith({ type, cant });

  it.each([
    ['classic', 'classic', false, false, false],
    ['classic', 'classic', true, false, true],
    ['supersonic', 'supersonic', false, false, true],
    ['hybrid', 'hybrid', true, false, true],
    ['auto', 'classic', true, false, true],
    ['auto', 'auto-supersonic', true, true, true],
  ] as const)('%s set, flown as %s (Kbf %s): stale %s', (aeroMode, aeroModel, effectiveKbf, autoSupersonic, stale) => {
    const run = { ...old, aeroModel, rogersKbf: effectiveKbf };
    for (const type of ['trapezoidfinset', 'ellipticalfinset', 'freeformfinset'] as const) for (const cant of [0.01, -0.01]) {
      const cur = curFor(canted(type, cant), aeroMode, effectiveKbf, autoSupersonic);
      expect(physicsRevisionsMissed(run, cur).map(r => r.id)).toEqual(stale ? [revision] : []);
      // The recorded Auto delays and recovery times moved with the apogee too.
      expect(physicsRevisionsMissed(run, cur, { includeModelRevisions: false }).map(r => r.id)).toEqual(stale ? [revision] : []);
      expect(physicsRevisionsMissed({ ...run, physicsRevision: PHYSICS_REVISION }, cur)).toEqual([]);
    }
    if (stale) expect(physicsChangeLabels(physicsRevisionsMissed(run, curFor(canted('trapezoidfinset'), aeroMode, effectiveKbf, autoSupersonic))))
      .toEqual(['the canted-fin roll physics']);
  });

  it('names a canted set anywhere in the rocket, and no design whose flat fins have no cant', () => {
    const pod: RocketTree = { components: [{ type: 'stage', children: [{ type: 'bodytube', children: [
      { type: 'podset', children: [{ type: 'bodytube', children: [{ type: 'trapezoidfinset', cant: 0.02 }] }] }] }] }] };
    expect(physicsRevisionsFor(pod)).toContain(revision);
    // The kernel bridge passes no cant to tube fins.
    for (const tree of [canted('trapezoidfinset', 0), treeWith({ type: 'freeformfinset' }), canted('tubefinset')]) {
      expect(physicsRevisionsFor(tree)).not.toContain(revision);
    }
  });
});

describe('corrected roll damping of a flight without cant (Tier 0 row 230)', () => {
  const revision = 'roll-damping-v20';
  const plain = treeWith({ type: 'trapezoidfinset', cant: 0 });
  const cur = (tree: RocketTree, effectiveKbf = true) => ({ ...classicModel, effectiveKbf, physicsRevisions: physicsRevisionsFor(tree) });
  const run = (maxRollRateRadS?: number | null, rogersKbf = true) =>
    ({ physicsRevision: 'tumble-gate-v18', aeroModel: 'classic', rogersKbf, maxRollRateRadS } as const);

  it.each([[undefined, true], [null, true], [Number.NaN, true], [0, false], [1e-7, false], [0.0099, false], [0.01, true], [0.02, true], [0.29, true]] as const)(
    'a recorded peak roll rate of %s rad/s is stale: %s', (peak, stale) => {
      expect(physicsRevisionsMissed(run(peak), cur(plain)).map(r => r.id)).toEqual(stale ? [revision] : []);
      // Classic keeps the damping it had.
      expect(physicsRevisionsMissed(run(peak, false), cur(plain, false))).toEqual([]);
    });

  it('counts a camera shroud as a flat fin: the kernel flies it as one, without cant', () => {
    const shroud = treeWith({ type: 'fairing', cant: 0.1 });
    expect(physicsRevisionsMissed(run(0.2), cur(shroud)).map(r => r.id)).toEqual([revision]);
    expect(physicsRevisionsMissed(run(0), cur(shroud))).toEqual([]);
  });

  it('leaves tube fins alone, and names a canted design once', () => {
    expect(physicsRevisionsMissed(run(5), cur(treeWith({ type: 'tubefinset' })))).toEqual([]);
    expect(physicsRevisionsMissed(run(5), cur(treeWith({ type: 'trapezoidfinset', cant: 0.01 }))).map(r => r.id)).toEqual(['canted-fin-roll-v21']);
  });
});

describe('shock cord of exactly 25 mm provenance (CORD-25-1)', () => {
  const revision = 'cord-length-25-mm-v19';
  it.each([
    [{ cordLength: 0.025 }, true],
    [{ cordLength: 0.025, packedLength: 0.08 }, true],
    [{ cordLength: 0.025, overrideMass: 0.001 }, false],
    [{ cordLength: 0.0251 }, false],
    [{ packedLength: 0.025 }, false],
  ])('a cord with %j: stale %s, in every model', (fields, stale) => {
    const physicsRevisions = physicsRevisionsFor(treeWith({ type: 'shockcord', ...fields }));
    expect(physicsRevisions.includes(revision)).toBe(stale);
    for (const effectiveKbf of [false, true]) {
      const run = { physicsRevision: 'tumble-gate-v18', aeroModel: 'classic', rogersKbf: effectiveKbf } as const;
      expect(physicsRevisionsMissed(run, { ...classicModel, effectiveKbf, physicsRevisions }).map(r => r.id)).toEqual(stale ? [revision] : []);
    }
  });
});
