import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { RepairedMotorSpec } from './thrustcurve.js';
import type { ComponentNode, FlightEvent, RocketTree } from '@online-openrocket/engine';
import { strToU8, zipSync } from 'fflate';
import { once } from 'node:events';
import { MessageChannel } from 'node:worker_threads';
import { currentXmlParser, setXmlParser } from './xmlParse.js';
import { jsXmlParser } from './xmlParseJs.js';
import { importOrk } from './orkFile.js';
import { importRkt } from './rocksimFile.js';
import { describeFile } from './describeFile.js';
import { planImport, resolveImportMotors } from './importApply.js';
import { diffCatalogue } from './catalogueOverlay.js';
import * as motorDb from './motorDb.js';
import { matchImportedMotor } from './motorMatch.js';
import { motorFitWarnings } from './motorFitWarnings.js';
import { planHeadlessImport } from './simulateFile.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { asymmetricThrustWarnings } from './asymmetricThrust.js';
import { pluggedChargeFlightAdvice } from './flightAdvisories.js';
import { probeFlight, testMotor } from './autoDelay.testSupport.js';
import * as radii from '../tree/transitionRadii.js';
import * as position from '../tree/position.js';
import * as solidContext from '../tree/solidContext.js';
import * as treeModel from '../tree/treeModel.js';
import { orkMotorSet } from './orkExportMotors.js';
import { escapeXml } from './xmlUtil.js';
import * as exMotors from './exMotors.js';
import { flightDesignFingerprint } from './designFingerprint.js';
import { fileCurveNote } from './fileMotorCurve.js';
import { INITIAL_UNITS } from '../prefs/units.js';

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

function roomTree(size: number, mixed = false) {
  const mounts = times<ComponentNode>(size, i => ({ ...mount(`mount-${i}`), position: { method: 'bottom', offset: 0 } }));
  const stops = times<ComponentNode>(size, i => ({ type: 'bulkhead', id: `stop-${i}`, length: 0.001,
    position: { method: 'bottom', offset: -0.12 - i / 1000 }, ...(mixed && i % 2 ? { outerRadius: 0.02 } : {}) }));
  const tree: RocketTree = { components: [{ type: 'stage', id: 'stage', children: [
    { type: 'bodytube', id: 'body', length: 1, outerRadius: 0.15, thickness: 0.002, children: [...mounts, ...stops] },
    { type: 'transition', id: 'transition', length: 0.2, aftRadius: 0.1 },
  ] }] };
  const motor = testMotor(false, 4);
  const motors = mounts.map(({ id }) => [id!, { ...motor, spec: { ...motor.spec, length: 0.2 } }] as const);
  return { tree, motors };
}

function motorImport(size: number, varied = false) {
  const row = motorDb.MOTOR_DB.find(motor => motor.manufacturerAbbrev === 'Estes' && motor.commonName === 'C6')!;
  const maker = (i: number) => varied ? ['Estes Industries', '', 'Unknown maker', row.manufacturerAbbrev][i % 4] : row.manufacturerAbbrev;
  let serial = 0;
  const xml = mountFile(2, Math.ceil(size / 2)).replace(/<designation>Test motor<\/designation>/g, () => {
    const i = ++serial;
    return `<designation>${varied && i % 5 === 0 ? 'Unmatched motor' : row.designation}</designation>`
      + `<manufacturer>${maker(i)}</manufacturer><diameter>${row.diameter / 1000}</diameter>`
      + `<length>${(row.length + (varied ? i % 3 : 0)) / 1000}</length><delay>${i % 2 ? 3 : 5}</delay>`;
  });
  return importOrk(xml);
}

it.each([255, 256, 2000])('P2-1 normalizes each maker spelling once at %i characters', size => {
  const maker = 'Estes'.padEnd(size, 'é');
  const lower = String.prototype.toLowerCase;
  let fileReads = 0;
  let catalogueReads = 0;
  const restore = observeMethod(String.prototype, 'toLowerCase', function (this: string) {
    if (this === maker) fileReads++;
    if (this === 'Estes') catalogueReads++;
    return lower.call(this);
  });
  const rows = motorDb.MOTOR_DB.filter(motor => motor.manufacturerAbbrev === 'Estes');
  let match;
  try { match = motorDb.matchDbMotor('C6', undefined, rows, maker); }
  finally { restore(); }
  console.info('P2-1', size, fileReads, catalogueReads);
  expect(match?.motor.manufacturerAbbrev).toBe('Estes');
  expect([fileReads, catalogueReads]).toEqual([1, 1]);
});

it('P2-1 keeps long designations that reduce to an existing spelling', () => {
  const row = motorDb.MOTOR_DB.find(m => m.manufacturerAbbrev === 'Estes' && /^[A-Z]\d+$/.test(m.designation))!;
  const designation = row.designation.replace(/^(\D)(\d)/, `$1${'-'.repeat(257)}$2`);
  expect(designation.length).toBeGreaterThan(256);
  expect(motorDb.matchDbMotor(designation, row.diameter, motorDb.MOTOR_DB, row.manufacturerAbbrev)?.motor.motorId).toBe(row.motorId);
});

it.each([10, 20, 40])('P2-2 shares radius and station snapshots across %i mounts and blockers', size => {
  const { tree, motors } = roomTree(size);
  const resolve = vi.spyOn(radii, 'resolveTransitionRadii');
  const stations = vi.spyOn(position, 'absoluteStations');
  const bores = vi.spyOn(solidContext, 'resolvedParentBore');
  let calls: number[];
  let warnings;
  try {
    warnings = motorFitWarnings(tree, motors);
    calls = [resolve.mock.calls.length, stations.mock.calls.length, bores.mock.calls.length];
  } finally { resolve.mockRestore(); stations.mockRestore(); bores.mockRestore(); }
  console.info('P2-2', size, ...calls);
  // The nearest bulkhead ends 0.12 m from the tube's end, short of the 0.2 m motor.
  expect(warnings).toHaveLength(size);
  const { limitM } = (warnings[0] as unknown as { motorFit: { limitM: number } }).motorFit;
  expect(limitM).toBeCloseTo(0.12, 9);
  // One bore per bulkhead, not one per mount and bulkhead.
  expect(calls).toEqual([2, 1, size]);
});

it.each([8, 16, 32].flatMap(size => (['headless', 'app'] as const).map(route => ({ size, route }))))('P2-3 looks up the catalogue row once across $size import references ($route)', async ({ size, route }) => {
  const imported = motorImport(size);
  // Each reference has a digest of its own that no shipped curve owns.
  if (route === 'app') Object.values(imported.motors).forEach((ref, i) => { ref.digest = `unknown-${i}`; });
  const match = vi.spyOn(motorDb, 'matchDbMotor');
  let calls: number;
  try {
    if (route === 'headless') await planHeadlessImport(imported);
    // The app's own open also checks whether the live catalogue changed meanwhile.
    else await resolveImportMotors(imported, (ref, resolveRow) => matchImportedMotor(ref, {
      resolveRow, exMotors: [], fetchSpec: async m => ({ ...testMotor(false).spec, length: m.length / 1000 }),
    }));
    calls = match.mock.calls.length;
  } finally { match.mockRestore(); }
  console.info('P2-3', route, size, calls);
  expect(calls).toBe(1);
});

it('P2-3 rechecks a catalogue row that changes during an import and in the next import', async () => {
  const imported = motorImport(4);
  const ref = Object.values(imported.motors)[0]!;
  const row = motorDb.matchDbMotor(ref.designation, ref.diameter * 1000, motorDb.MOTOR_DB, ref.manufacturer)!.motor;
  const changed = { ...row, length: row.length + 1 };
  const overlay = diffCatalogue(motorDb.MOTOR_DB, motorDb.MOTOR_DB.map(m => m.motorId === row.motorId ? changed : m));
  const prior = motorDb.getCatalogueOverlay();
  let installed = false;
  const resolve = () => resolveImportMotors(imported, (ref, resolveRow) => matchImportedMotor(ref, {
    resolveRow, exMotors: [], fetchSpec: async m => {
      if (!installed) {
        installed = true;
        motorDb.setCatalogueOverlay({ ...overlay, baseGenerated: motorDb.MOTOR_DB_DATE,
          fetchedAt: new Date().toISOString(), liveCount: motorDb.MOTOR_DB.length, rejected: [] });
      }
      return { ...testMotor(false).spec, length: m.length / 1000 };
    },
  }));
  try {
    const first = await resolve();
    expect(Object.values(first.working).map(r => r.motor?.spec.length)).toEqual([changed.length / 1000, changed.length / 1000]);
    motorDb.setCatalogueOverlay(null);
    const second = await resolve();
    expect(Object.values(second.working).map(r => r.motor?.spec.length)).toEqual([row.length / 1000, row.length / 1000]);
  } finally { motorDb.setCatalogueOverlay(prior); }
});

function embeddedCurveFile(points: number, count: number) {
  const id = 'ex:growth';
  const samples = times(points, i => ({ time: i / 100_000, thrust: i === 0 || i === points - 1 ? 0 : 30 }));
  const archive = { motorId: id, designation: 'EX30', realManufacturer: 'Test', diameter: 29, length: 100,
    totalWeightG: 100, propWeightG: 30, delays: '3,5', addedAt: 0, source: 'eng', samples };
  const motors = times(count, i => `<motor configid="${configId(i)}"><designation>EX30</designation><manufacturer>Test</manufacturer>`
    + `<diameter>0.029</diameter><length>0.1</length><delay>${i % 2 ? 5 : 3}</delay><mmrexmotorid>${id}</mmrexmotorid></motor>`).join('');
  return ork(`<innertube><id>motor</id><length>0.1</length><outerradius>0.016</outerradius><thickness>0.001</thickness>`
    + `<motormount><ismotormount>true</ismotormount>${motors}</motormount></innertube>`,
  configs(count) + `<mmrexmotors version="1">${escapeXml(JSON.stringify([archive]))}</mmrexmotors>`);
}

it('arch68 shares embedded curves across configurations with different delays', async () => {
  const points = 512;
  const imported = importOrk(embeddedCurveFile(points, 12));
  const opened = await planHeadlessImport(imported);
  const specs = opened.snapshot.savedConfigs.map(config => Object.values(config.motors)[0]!.spec);
  expect(specs).toHaveLength(12);
  expect(specs.slice(0, 2).map(spec => spec.ejectionDelay)).toEqual([3, 5]);
  expect(specs[0]!.times).toHaveLength(points);
  expect(new Set(specs).size).toBe(12);
  const unique = new Set(specs.map(spec => spec.times));
  console.info('arch68 embedded curve arrays', unique.size);
  expect(unique.size).toBe(1);
  expect(new Set(specs.map(spec => spec.thrusts)).size).toBe(1);
  expect(new Set(specs.map(spec => spec.masses)).size).toBe(1);
  // Shared data must refuse a write: one configuration may not change another's motor.
  const shared = [specs[0]!.times, specs[0]!.thrusts, specs[0]!.masses, (specs[0] as RepairedMotorSpec).exDefinition!.samples];
  expect(shared.map(Object.isFrozen)).toEqual([true, true, true, true]);
  const originals = specs.map(spec => exMotors.exToMotorSpec(imported.embeddedExMotors![0]!, spec.ejectionDelay));
  const clone = structuredClone(specs);
  expect(clone).toEqual(originals);
  expect(JSON.stringify(specs)).toBe(JSON.stringify(originals));
  const { port1, port2 } = new MessageChannel();
  try {
    const received = once(port2, 'message');
    port1.postMessage(specs);
    expect((await received)[0]).toEqual(originals);
  } finally { port1.close(); port2.close(); }
});

it('arch68 computes curve summaries and fingerprint text once per shared curve', async () => {
  const { snapshot } = await planHeadlessImport(importOrk(embeddedCurveFile(512, 12)));
  const specs = snapshot.savedConfigs.map(config => Object.values(config.motors)[0]!.spec as ReturnType<typeof exMotors.exToMotorSpec>);
  const definitions = specs.map(spec => ({ ex: spec.exDefinition!, spec }));
  const note = fileCurveNote(definitions, INITIAL_UNITS);
  const totals = vi.spyOn(exMotors, 'exToDbEntry');
  const identities = vi.spyOn(exMotors, 'flightIdentity');
  try {
    expect(fileCurveNote(definitions, INITIAL_UNITS)).toBe(note);
    expect(await flightDesignFingerprint(snapshot)).toMatch(/^fp1:/);
    console.info('arch68 summaries and curve identities', totals.mock.calls.length, identities.mock.calls.length);
    expect([totals.mock.calls.length, identities.mock.calls.length]).toEqual([1, 1]);
  } finally { totals.mockRestore(); identities.mockRestore(); }
});

it('arch68 reads the XML owner name once per containing motor mount', () => {
  const count = 128;
  const mounts = 8;
  const file = mountFile(mounts, count).replaceAll('<designation>Test motor</designation>', '<diameter>bad</diameter><delay>5</delay>')
    .replaceAll('<motormount>', '<motormount><name>Earlier</name><name>Mount owner</name><name><unused/></name>');
  const proto = Object.getPrototypeOf(jsXmlParser('<sample/>').documentElement) as ReturnType<typeof jsXmlParser>['documentElement'];
  const original = proto.querySelectorAll;
  let scans = 0;
  proto.querySelectorAll = function (selector) {
    if (this.tagName === 'motormount' && selector === ':scope > name') scans++;
    return original.call(this, selector);
  };
  try {
    const notes = importOrk(file).notes.filter(note => note.includes('<diameter>'));
    expect(notes).toHaveLength(1);
    expect(notes.every(note => note.startsWith('“Mount owner”'))).toBe(true);
  } finally { proto.querySelectorAll = original; }
  console.info('arch68 mount owner lookups', scans);
  expect(scans).toBeLessThanOrEqual(2 * mounts);
});

it('arch68 selects a weighed export mount without walking the parts per reference', () => {
  const imported = importOrk(mountFile(80, 1, false, 1500));
  let reads = 0;
  const visit = (node: ComponentNode): ComponentNode => ({ ...node, get id() { reads++; return node.id; },
    children: node.children?.map(visit) });
  const tree = { ...imported.tree, components: imported.tree.components.map(visit) };
  const ids = Object.keys(imported.motors);
  const refs = { ...imported.motors, [ids.at(-1)!]: { ...imported.motors[ids.at(-1)!]!, padMassKg: 1 } };
  const output = orkMotorSet({ tree, mountIds: new Set(ids), refs, records: {}, configKey: '', exLibrary: () => [], first: 'refs' });
  const ranked = treeModel.primaryMountOf(tree, [...ids].reverse());
  console.info('arch68 primary mount part id reads', reads);
  expect(ranked).toBe(ids.at(-1));
  expect(Object.entries(output).filter(([, motor]) => motor.padMassKg === 1).map(([id]) => id)).toEqual([ids.at(-1)]);
  expect(reads).toBeLessThan(3400);
});

it('arch68 scans the shipped digest table once for distinct references', async () => {
  const imported = motorImport(16);
  const refs = [...Object.values(imported.motors), ...imported.configs.flatMap(config =>
    config.id === imported.chosenConfigId ? [] : Object.values(config.motors))];
  let index = 0;
  for (const ref of refs) ref.digest = `unknown-${index++}`;
  expect(refs).toHaveLength(16);
  const entries = Object.entries;
  let scanned = 0;
  const restore = observeMethod(Object, 'entries', ((value: object) => {
    const list = entries(value);
    if (list.length > 100 && Array.isArray(list[0]?.[1]) && 'simfileId' in (list[0]?.[1]?.[0] ?? {})) scanned++;
    return list;
  }) as typeof Object.entries);
  try { await planHeadlessImport(imported); }
  finally { restore(); }
  console.info('arch68 digest table enumerations', scanned);
  expect(scanned).toBeLessThanOrEqual(2); // bundle curation plus one index
  expect(scanned).toBeGreaterThan(0);
});

if (process.env['API_GROWTH_COMPARE']) {
  it('compares old and new outputs on generated and shipped designs', async () => {
    const fixtures = { radiusFile, mountFile, rocksimFile, stagedFlight, detachedFlight, chargeFlight, roomTree, motorImport };
    const [load] = Object.values(import.meta.glob<{ compareGrowthOutputs: (inputs: typeof fixtures) => Promise<void> }>(
      '../../../../.lane/growth-equivalence.mjs',
    ));
    if (!load) throw new Error('The differential runner is missing from .lane/.');
    await (await load()).compareGrowthOutputs(fixtures);
  }, 120_000);
}
