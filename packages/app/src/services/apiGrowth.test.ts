import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { ComponentNode, FlightEvent, RocketTree } from '@online-openrocket/engine';
import { strToU8, zipSync } from 'fflate';
import { currentXmlParser, setXmlParser } from './xmlParse.js';
import { jsXmlParser } from './xmlParseJs.js';
import { importOrk } from './orkFile.js';
import { importRkt } from './rocksimFile.js';
import { describeFile } from './describeFile.js';
import { planImport } from './importApply.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { asymmetricThrustWarnings } from './asymmetricThrust.js';
import { pluggedChargeFlightAdvice } from './flightAdvisories.js';
import { probeFlight, testMotor } from './autoDelay.testSupport.js';
import * as radii from '../tree/transitionRadii.js';
import * as treeModel from '../tree/treeModel.js';

const parser = currentXmlParser();
beforeAll(() => setXmlParser(jsXmlParser));
afterAll(() => setXmlParser(parser));

const times = <T,>(count: number, make: (i: number) => T): T[] => Array.from({ length: count }, (_, i) => make(i));
const configId = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
const configs = (count: number) => times(count, i => `<motorconfiguration configid="${configId(i)}"/>`).join('');
const ork = (parts: string, configurations = '') => `<openrocket version="1.10"><rocket><name>Growth test</name>${configurations}
  <subcomponents><stage><subcomponents><bodytube><length>1</length><radius>0.15</radius><thickness>0.002</thickness>
  <subcomponents>${parts}</subcomponents></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`;

// Count synchronous work without retaining the full arguments of every array operation.
function observeMethod<T extends object, K extends keyof T>(target: T, key: K, method: T[K]) {
  const original = Object.getOwnPropertyDescriptor(target, key)!;
  Object.defineProperty(target, key, { ...original, value: method });
  return () => Object.defineProperty(target, key, original);
}

function filteredEntries(matches: (first: unknown) => boolean) {
  const filter = Array.prototype.filter;
  let comparisons = 0;
  const restore = observeMethod(Array.prototype, 'filter', function (
    this: unknown[], predicate: (value: unknown, index: number, array: unknown[]) => unknown, thisArg?: unknown,
  ) {
    if (matches(this[0])) comparisons += this.length;
    return filter.call(this, predicate, thisArg);
  });
  return { reads: () => comparisons, restore };
}

function mountFile(mounts: number, count: number, weighed = false, ballast = 0) {
  const motorBlocks = times(count, i => `<motor configid="${configId(i)}"><designation>Test motor</designation></motor>`).join('');
  const parts = times(mounts, i => `<innertube><id>mount-${i}</id><length>0.1</length><outerradius>0.02</outerradius>
    <motormount>${motorBlocks}</motormount></innertube>`).join('');
  const weights = weighed ? times(count, i => `<measuredpadmass configid="${configId(i)}">1</measuredpadmass>`).join('') : '';
  return ork('<masscomponent/>'.repeat(ballast) + parts, configs(count) + weights);
}

function rocksimFile(depth: number, masses: number, engines: number) {
  const tube = (serial: number, radial: number, children: string) => `<BodyTube><SerialNo>${serial}</SerialNo><OD>30</OD>
    <ID>28</ID><Len>100</Len><IsInsideTube>1</IsInsideTube><RadialLoc>${radial}</RadialLoc>
    ${children ? `<AttachedParts>${children}</AttachedParts>` : ''}</BodyTube>`;
  let parts = '<MassObject><KnownMass>4</KnownMass></MassObject>'.repeat(masses);
  for (let i = 0; i < depth; i++) parts = tube(2 * i + 2, 15, parts) + tube(2 * i + 3, 15, '');
  const engine = '<EngineSet><EngineCode>Test</EngineCode><MountSerialNo>1</MountSerialNo></EngineSet>';
  return `<RockSimDocument><DesignInformation><RocketDesign><Name>Growth test</Name><StageCount>1</StageCount>
    <Stage3Parts><BodyTube><SerialNo>1</SerialNo><OD>300</OD><ID>298</ID><Len>1000</Len><IsMotorMount>1</IsMotorMount>
    <AttachedParts>${parts}</AttachedParts></BodyTube></Stage3Parts><SimulationResultsList><SimulationResults>
    <Stage3Engines>${engine.repeat(engines)}</Stage3Engines></SimulationResults></SimulationResultsList>
    </RocketDesign></DesignInformation></RockSimDocument>`;
}

function observedEvents(events: FlightEvent[]) {
  let reads = 0;
  return {
    events: events.map(event => ({ ...event, get type() { reads++; return event.type; }, get time() { reads++; return event.time; } })),
    reads: () => reads,
  };
}

function stagedFlight(size: number) {
  const mounts = (prefix: string) => times(size, i => mount(`${prefix}${i}`));
  const tree: RocketTree = { components: [
    { type: 'stage', id: 'upper', children: [{ type: 'bodytube', children: mounts('upper-') }] },
    { type: 'stage', id: 'lower', children: [{ type: 'bodytube', children: mounts('lower-') }] },
  ] };
  const motors = tree.components.flatMap((stage, i) => stage.children![0]!.children!.map(({ id }) => [id!, {
    ...testMotor(false), ignition: { event: i ? 'launch' : 'burnout', delay: i ? 0 : 100 },
  }] as const));
  const events = times<FlightEvent>(size, i => ({ type: 'BURNOUT', time: 2, motorMountId: `lower-${i}` }));
  return { tree, motors, events: [...events, { type: 'GROUND_HIT', time: 1 } as const] };
}

const mount = (id: string): ComponentNode => ({ type: 'innertube', id, motorMount: true,
  length: 0.1, outerRadius: 0.02, thickness: 0.001 });

function detachedFlight(size: number) {
  const core = times<ComponentNode>(size + 1, i => ({ type: 'stage', id: `core-${i}` }));
  core[size]!.children = [{ type: 'bodytube', children: times(size, i => mount(`mount-${i}`)) }];
  const boosters = times<ComponentNode>(size, i => ({ type: 'stage', id: `booster-${i}` }));
  const tree: RocketTree = { components: [...core, ...boosters] };
  const motors = times(size, i => [`mount-${i}`, testMotor(false)] as const);
  const result = probeFlight([]);
  result.branches = [{ name: 'Sustainer', events: result.events, series: result.series },
    ...boosters.map(({ id }) => ({ name: id!, series: result.series,
    events: [{ type: 'STAGE_SEPARATION' as const, time: 2, sourceId: id }] }))];
  return { tree, motors, result };
}

function chargeFlight(size: number) {
  const tree: RocketTree = { components: [
    { type: 'stage', id: 'main', children: [
      ...times(size, i => mount(`motor-${i}`)),
      ...times<ComponentNode>(size, i => ({ type: 'parachute', id: `chute-${i}`, deployEvent: 'ejection' })),
    ] },
    ...times<ComponentNode>(size, i => ({ type: 'stage', id: `stage-${i}`, separationEvent: 'burnout' })),
  ] };
  const motors = times(size, i => [`motor-${i}`, testMotor(false, Infinity)] as const);
  const events: FlightEvent[] = [
    ...times<FlightEvent>(size, i => ({ type: 'STAGE_SEPARATION', time: 1, sourceId: `stage-${i}` })).reverse(),
    { type: 'STAGE_SEPARATION', time: 1 }, // A source that could not be identified on the trace.
    ...times<FlightEvent>(size, i => ({ type: 'BURNOUT', time: 2, motorMountId: `motor-${i}` })),
    { type: 'GROUND_HIT', time: 4 },
  ];
  return { tree, motors, events };
}

const radiusFile = (size: number) => ork(times(size, () => `<parallelstage><instancecount>1</instancecount><radiusoffset method="free">0.2</radiusoffset>
    <subcomponents><transition><length>0.1</length></transition>
    </subcomponents></parallelstage>`).join(''));

it.each([30, 90, 240])('shares the radius resolution across %i booster entries', async size => {
  const original = radii.resolveTransitionRadii;
  let reads = 0;
  const observe = (node: ComponentNode): ComponentNode => {
    const children = node.children?.map(observe);
    if (node.type !== 'parallelstage') return { ...node, ...(children ? { children } : {}) };
    return { ...node, children, get type() { reads++; return node.type; } };
  };
  const resolve = vi.spyOn(radii, 'resolveTransitionRadii').mockImplementation((tree, onDefault) =>
    original({ ...tree, components: tree.components.map(observe) }, onDefault));
  try {
    const described = await describeFile(zipSync({ 'rocket.ork': strToU8(radiusFile(size)) }), 'growth.ork');
    const calls = resolve.mock.calls.length;
    console.info('F1', size, calls, reads);
    expect(described.stages).toHaveLength(size + 1);
    expect(calls).toBeLessThan(8);
  } finally { resolve.mockRestore(); }
}, 30_000);

it.each([[16, 32], [32, 64], [55, 128]])('indexes delay evidence for %i mounts and %i configurations', (mounts, count) => {
  const xml = jsXmlParser('<sample/>').documentElement;
  const proto = Object.getPrototypeOf(xml) as typeof xml;
  const getAttribute = proto.getAttribute;
  const some = Array.prototype.some;
  let attributes = 0;
  let evidence = 0;
  proto.getAttribute = function (name) {
    if (name === 'configid' && this.tagName === 'motor') attributes++;
    return getAttribute.call(this, name);
  };
  const restore = observeMethod(Array.prototype, 'some', function (
    this: { mountId?: string; configId?: string }[], predicate, thisArg,
  ) {
    if (this[0]?.mountId && Object.hasOwn(this[0], 'configId')) {
      return some.call(this, (item, index, items) => { evidence++; return predicate.call(thisArg, item, index, items); });
    }
    return some.call(this, predicate, thisArg);
  });
  let result: ReturnType<typeof importOrk>;
  try { result = importOrk(mountFile(mounts, count)); }
  finally { proto.getAttribute = getAttribute; restore(); }
  console.info('F3a/c', mounts, count, evidence, attributes);
  expect(result.noteTiers?.find(line => line.kind === 'I11.delay-plugged')?.pluggedMotor?.mounts).toHaveLength(mounts * count);
  expect(evidence).toBeLessThanOrEqual(mounts * count);
}, 30_000);

it.each([[7, 64], [14, 128], [29, 256]])('deduplicates enum notes for %i devices and %i configurations', (devices, count) => {
  const file = ork(times(devices, i => `<parachute><name>Chute ${i}</name>${times(count, j =>
    `<deploymentconfiguration configid="${configId(j)}"><deployevent>Unknown ${i}-${j}</deployevent></deploymentconfiguration>`).join('')}
    </parachute>`).join(''), configs(count));
  const includes = Array.prototype.includes;
  let comparisons = 0;
  const restore = observeMethod(Array.prototype, 'includes', function (this: unknown[], value, from) {
    if (String(value).includes('invalid <deployevent> value')) comparisons += this.length;
    return includes.call(this, value, from);
  });
  let result: ReturnType<typeof importOrk>;
  try { result = importOrk(file); }
  finally { restore(); }
  console.info('F3b', devices, count, comparisons);
  expect(result.notes.filter(note => note.includes('invalid <deployevent> value'))).toHaveLength(devices * count);
  expect(comparisons).toBeLessThanOrEqual(devices * count);
}, 30_000);

it.each([2000, 7500, 15000])('indexes configuration blocks among %i XML siblings', siblings => {
  const booster = `<stage><fixture-marker/>${'<unused/>'.repeat(siblings - 1)}
    <nozzleconfiguration configid="${configId(1)}">0.02</nozzleconfiguration>
    <subcomponents><bodytube><length>0.25</length></bodytube></subcomponents></stage>`;
  const file = ork('', configs(256)).replace('</stage></subcomponents>', `</stage>${booster}</subcomponents>`);
  const filtered = filteredEntries(value => (value as { tagName?: string } | undefined)?.tagName === 'fixture-marker');
  let result: ReturnType<typeof importOrk>;
  try { result = importOrk(file); }
  finally { filtered.restore(); }
  console.info('F3c stage', siblings, filtered.reads());
  expect(Object.values(result.configs.find(config => config.id === configId(1))?.nozzles ?? {})).toEqual([0.02]);
  expect(filtered.reads()).toBeLessThan(5 * siblings);
}, 30_000);

it.each([[5, 100, 100], [12, 400, 400], [24, 1200, 1200]])('indexes RockSim loads at depth %i with %i parts and %i engine sets', (depth, masses, engines) => {
  const filtered = filteredEntries(value => {
    const first = value as { node?: ComponentNode; el?: { tagName: string } } | undefined;
    return !!first?.node && first.el?.tagName === 'EngineSet';
  });
  let result: ReturnType<typeof importRkt>;
  try { result = importRkt(rocksimFile(depth, masses, engines)); }
  finally { filtered.restore(); }
  console.info('F4', depth, masses, engines, filtered.reads());
  expect(result.notes.filter(note => note.includes('different child parts'))).toHaveLength(depth);
  expect(filtered.reads()).toBeLessThanOrEqual(2 * engines + depth * 2);
}, 60_000);

it.each([[8, 16, 100], [16, 32, 400], [40, 128, 1500]])('reuses mount counts for %i mounts in %i weighed configurations', (mounts, count, ballast) => {
  const imported = importOrk(mountFile(mounts, count, true, ballast));
  const visits = vi.spyOn(treeModel, 'mountMotorCount');
  const normalize = treeModel.normalizeTree;
  let ballastReads = 0;
  const observe = (node: ComponentNode): ComponentNode => node.type === 'masscomponent'
    ? { ...node, get id() { ballastReads++; return node.id; } }
    : { ...node, ...(node.children ? { children: node.children.map(observe) } : {}) };
  const normalizer = vi.spyOn(treeModel, 'normalizeTree').mockImplementation((...args) => {
    const tree = normalize(...args);
    return { ...tree, components: tree.components.map(observe) };
  });
  try {
    const { snapshot } = planImport(imported, { working: {}, configs: {} }, {
      launch: DEFAULT_CONDITIONS, text: { mass: String, length: String }, headless: true,
    });
    console.info('F7', mounts, count, ballast, visits.mock.calls.length, ballastReads);
    expect(snapshot.savedConfigs.filter(c => Object.values(c.unmatchedRefs ?? {}).some(ref => ref.padMassKg === 1))).toHaveLength(count);
    expect(visits.mock.calls.length).toBeLessThanOrEqual(2 * mounts);
    expect(ballastReads).toBeLessThan(ballast * (8 * mounts + 30));
  } finally { visits.mockRestore(); normalizer.mockRestore(); }
}, 60_000);

it.each([40, 120, 240])('indexes motor events for %i pending upper-stage mounts', size => {
  const { tree, motors, events } = stagedFlight(size);
  const observed = observedEvents(events);
  const result = probeFlight([]);
  result.events = observed.events;
  asymmetricThrustWarnings(tree, motors, result);
  console.info('F9a', size, observed.reads());
  expect(observed.reads()).toBeLessThan(3 * size * size);
});

it.each([40, 120, 240])('indexes detached branches across %i retaining stages', size => {
  const { tree, motors, result } = detachedFlight(size);
  const filtered = filteredEntries(value => {
    const first = value as { branch?: object } | undefined;
    return !!first?.branch && Object.hasOwn(first, 'sourceId');
  });
  try { asymmetricThrustWarnings(tree, motors, result); }
  finally { filtered.restore(); }
  console.info('F9b', size, filtered.reads());
  expect(filtered.reads()).toBeLessThanOrEqual(size * size);
});

it.each([40, 120, 400])('reuses plugged-charge reachability for %i targets in one stage', size => {
  const { tree, motors, events } = chargeFlight(size);
  const observed = observedEvents(events);
  const result = probeFlight([]);
  result.events = observed.events;
  const advice = pluggedChargeFlightAdvice(tree, motors, result);
  console.info('F10', size, observed.reads());
  expect(advice?.recoveryIds).toHaveLength(size);
  expect(advice?.cause).toBeNull();
  expect(observed.reads()).toBeLessThan(15 * size * size);
});

if (process.env['API_GROWTH_COMPARE']) {
  it('compares old and new outputs on generated and shipped designs', async () => {
    const fixtures = { radiusFile, mountFile, rocksimFile, stagedFlight, detachedFlight, chargeFlight };
    const [load] = Object.values(import.meta.glob<{ compareGrowthOutputs: (inputs: typeof fixtures) => Promise<void> }>(
      '../../../../.lane/growth-equivalence.mjs',
    ));
    if (!load) throw new Error('The differential runner is missing from .lane/.');
    await (await load()).compareGrowthOutputs(fixtures);
  }, 120_000);
}
