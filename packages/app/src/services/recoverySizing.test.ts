import { describe, expect, it, vi } from 'vitest';
import * as treeModel from '../tree/treeModel.js';
import * as position from '../tree/position.js';
import type { ComponentNode, ComponentType, RocketTree } from '@online-openrocket/engine';
import presetsJson from '../data/presets.json';
import type { Preset } from './presets.js';
import { presetPatch } from './presets.js';
import { engineTree } from '../tree/treeModel.js';
import { numOpt } from '../tree/nodeNum.js';
import { SAFETY } from './simReport.js';
import { DEFAULT_CONDITIONS, kernelSimOptions } from '../components/LaunchPanel.js';
import { isaPressurePa, isaTemperatureK } from './atmosphere.js';
import {
  canopyCdA, classifyRecoveryDevices, DEFAULT_CANOPY_CD, descentRate, diameterForRate,
  DROGUE_BAND, MAIN_BAND, recoveryBayBore, recoveryBayColumn, recoveryFit, recoverySizing, SEA_LEVEL_DENSITY, siteAirDensity,
} from './recoverySizing.js';
import { sustainerScope } from './recoveryMass.js';
import { exportOrk, importOrk } from './orkFile.js';
import { setXmlParser } from './xmlParse.js';
import { jsXmlParser } from './xmlParseJs.js';

it('does not look up stage membership of unrelated short recovery bays', () => {
  const bays: ComponentNode[] = Array.from({ length: 32 }, (_, i) => ({
    type: 'bodytube', id: `bay-${i}`, outerRadius: 0.027, thickness: 0.001, length: 0.01,
  }));
  const tree: RocketTree = { components: [{ type: 'stage', id: 'stage', children: bays }] };
  const preset: Preset = { kind: 'Parachute', manufacturer: 'Home', partNo: 'P', description: '',
    packedDiameter: 0.04, packedLength: 0.1 };
  const stage = vi.spyOn(treeModel, 'stageIndexOf');
  const stations = vi.spyOn(position, 'absoluteStations');
  try {
    expect(recoveryFit(tree, null, preset)).toEqual({
      fits: false, known: true, checked: true, reason: 'The packed length exceeds the bay length.',
    });
    expect(stage).toHaveBeenCalledTimes(32);
    expect(stations).toHaveBeenCalledTimes(1);
  } finally {
    stations.mockRestore();
    stage.mockRestore();
  }
});

it.each<ComponentType>(['nosecone', 'transition'])('J4 S7b-b2 keeps a blank %s shoulder-wall verdict after saving and reopening', type => {
  const chute: ComponentNode = { type: 'parachute', id: 'chute' };
  const prefix = type === 'nosecone' ? 'shoulder' : 'aftShoulder';
  const parent: ComponentNode = { type, id: 'bay', length: 0.4, foreRadius: 0.03, aftRadius: 0.03,
    thickness: 0.006, shape: 'conical', [prefix + 'Radius']: 0.025, [prefix + 'Length']: 0.15, children: [chute] };
  if (type === 'transition') Object.assign(parent, { foreShoulderRadius: 0.025, foreShoulderLength: 0.01, foreShoulderCapped: true });
  const tree: RocketTree = { components: [{ type: 'stage', children: [parent] }] };
  const preset: Preset = { kind: 'Parachute', manufacturer: 'Home', partNo: 'P', description: '', packedDiameter: 0.04, packedLength: 0.1 };
  const before = recoveryFit(tree, chute, preset);
  setXmlParser(jsXmlParser);
  let reopened: RocketTree;
  try { reopened = importOrk(exportOrk({ name: 'T', tree })).tree; }
  finally { setXmlParser(null); }
  const reopenedChute = reopened.components[0]!.children![0]!.children![0]!;
  const after = recoveryFit(reopened, reopenedChute, preset);
  expect(before).toMatchObject({ fits: true, known: false });
  expect(after).toMatchObject({ fits: before.fits, known: before.known });
});

const db = (presetsJson as { presets: Preset[] }).presets;
it('H1 excludes Never chutes from both advice roles', () => {
  const tree = tube(0.2, [{ diameter: 2, deployEvent: 'never' }, { diameter: 0.5, deployEvent: 'apogee' }]);
  const roles = classifyRecoveryDevices(tree);
  expect(roles.main?.id).toBe('p1');
  expect(roles.drogue).toBeNull();
});

it.each([false, true])('H1 reports the accessible fore opening with aft capped=%s', capped => {
  const device: ComponentNode = { type: 'parachute', id: 'p' };
  const tree: RocketTree = { components: [{ type: 'transition', id: 't', foreRadius: 0.08,
    aftRadius: 0.03, thickness: 0.002, aftShoulderRadius: 0.025, aftShoulderLength: 0.02,
    aftShoulderCapped: capped, children: [device] }] };
  expect(recoveryBayBore(tree, device)).toBeCloseTo(0.156, 12);
});
const canopies = db.filter((p) => p.kind === 'Parachute');

it.each(['nosecone', 'transition'] as const)('J4 r4 tolerates decimal aft boundary residue for %s', type => {
  for (const length of [0.3, 0.45]) {
    const chute: ComponentNode = { type: 'parachute', id: 'chute' };
    const prefix = type === 'nosecone' ? 'shoulder' : 'aftShoulder';
    const bay: ComponentNode = { type, length, id: 'bay', foreRadius: 0.01, aftRadius: 0.02,
      thickness: 0.005, shape: 'conical', [prefix + 'Radius']: 0.019,
      [prefix + 'Thickness']: 0.001, [prefix + 'Length']: 0.15, children: [chute] };
    const tree: RocketTree = { components: [{ type: 'stage', children: [bay] }] };
    const preset: Preset = { kind: 'Parachute', manufacturer: 'Home', partNo: 'P', description: '',
      packedDiameter: 0.034, packedLength: 0.15 };
    expect(recoveryFit(tree, chute, preset)).toMatchObject({ fits: true, known: true });
    expect(recoveryFit(tree, chute, { ...preset, packedLength: 0.150001 })).toMatchObject({ fits: false, known: true });
  }
});

it('J4 r4 tolerates decimal body-end residue without entering a capped aft shoulder', () => {
  const chute: ComponentNode = { type: 'parachute', id: 'chute' };
  const bay: ComponentNode = { type: 'transition', id: 'bay', length: 0.3, foreRadius: 0.02, aftRadius: 0.02,
    thickness: 0.001, shape: 'conical', foreShoulderRadius: 0.019, foreShoulderThickness: 0.001,
    foreShoulderLength: 0.1, aftShoulderRadius: 0.019, aftShoulderLength: 0.1, aftShoulderCapped: true,
    children: [chute] };
  const tree: RocketTree = { components: [{ type: 'stage', children: [bay] }] };
  const preset: Preset = { kind: 'Parachute', manufacturer: 'Home', partNo: 'P', description: '',
    packedDiameter: 0.034, packedLength: 0.4 };
  expect(recoveryFit(tree, chute, preset)).toMatchObject({ fits: true, known: true });
  expect(recoveryFit(tree, chute, { ...preset, packedLength: 0.400001 })).toMatchObject({ fits: false, known: true });
});

it('J4 S7b-b1 treats identical deployment tuples as landing canopies, not a drogue', () => {
  const t = tube(0.3, [{ diameter: 0.4, deployEvent: 'altitude', deployAltitude: 200, deployDelay: 1 },
    { diameter: 0.9, deployEvent: 'altitude', deployAltitude: 200, deployDelay: 1 }]);
  const roles = classifyRecoveryDevices(t);
  expect(roles.main?.id).toBe('p1');
  expect(roles.drogue).toBeNull();
  expect(roles.coDeployedMains?.map(n => n.id)).toEqual(['p0']);
});

it.each<ComponentType>(['nosecone', 'transition'])('J4 S7b-g3 packs a bundle wholly inside the wider %s shoulder', type => {
  const p: ComponentNode = { type: 'parachute', id: 'chute' };
  const prefix = type === 'nosecone' ? 'shoulder' : 'aftShoulder';
  const parent: ComponentNode = { type, id: 'bay', length: 0.4, foreRadius: 0.01, aftRadius: 0.020,
    thickness: 0.005, shape: 'conical', [prefix + 'Radius']: 0.019, [prefix + 'Thickness']: 0.001,
    [prefix + 'Length']: 0.100, children: [p] };
  const t: RocketTree = { components: [{ type: 'stage', children: [parent] }] };
  const preset: Preset = { kind: 'Parachute', manufacturer: 'Home', partNo: 'P', description: '', packedDiameter: 0.034, packedLength: 0.100 };
  expect(recoveryBayBore(t, p)).toBeCloseTo(0.036, 12);
  expect(recoveryFit(t, p, preset)).toMatchObject({ fits: true, known: true });
  expect(recoveryFit(t, p, { ...preset, packedLength: 0.1001 })).toMatchObject({ fits: false, known: true });
});

it.each<ComponentType>(['nosecone', 'transition'])('J4 r3 packs exactly to the %s fore shoulder boundary', type => {
  const chute: ComponentNode = { type: 'parachute', id: 'chute' };
  const prefix = type === 'nosecone' ? 'shoulder' : 'foreShoulder';
  const bay: ComponentNode = { type, id: 'bay', length: 0.4, foreRadius: 0.020, aftRadius: type === 'nosecone' ? 0.020 : 0.01,
    flipped: type === 'nosecone', thickness: 0.005, shape: 'conical', [prefix + 'Radius']: 0.019,
    [prefix + 'Thickness']: 0.001, [prefix + 'Length']: 0.1, children: [chute] };
  const tree: RocketTree = { components: [{ type: 'stage', children: [bay] }] };
  const preset: Preset = { kind: 'Parachute', manufacturer: 'Home', partNo: 'P', description: '', packedDiameter: 0.034, packedLength: 0.1 };
  expect(recoveryFit(tree, chute, preset)).toMatchObject({ fits: true, known: true });
  expect(recoveryFit(tree, chute, { ...preset, packedLength: 0.1001 })).toMatchObject({ fits: false, known: true });
});

it('J4 S7b-g10 uses a readable fallback for blank packing-item names', () => {
  const chute: ComponentNode = { type: 'parachute', id: 'p' };
  const t: RocketTree = { components: [{ type: 'stage', children: [{ type: 'bodytube', id: 'bay',
    outerRadius: 0.05, length: 0.5, children: [chute, { type: 'shockcord', id: 'cord', name: '   ', length: 0.2, position: { method: 'top', offset: 0 } }] }] }] };
  const fit = recoveryFit(t, chute, { kind: 'Parachute', manufacturer: 'Home', partNo: 'P', description: '', packedDiameter: 0.02, packedLength: 0.1 });
  expect(fit.packingNote).toContain('shock cord');
});

/** The owner's Wildman: 8.786 kg comes down, which is where this feature started. */
const WILDMAN_KG = 8.786;

const FPS = 1 / 0.3048;
const fps = (v: number): number => v * FPS;
const IN = 1 / 0.0254;

const SEA_LEVEL = { launchAltitudeM: 0, temperatureC: null, pressureHPa: null };

/** A tree with one body tube and, optionally, chutes inside it. */
const tube = (bore: number, chutes: Partial<ComponentNode>[] = []): RocketTree => ({
  name: 'test',
  components: [{
    type: 'stage', id: 's0', name: 'Sustainer',
    children: [{
      type: 'bodytube', id: 'bt', name: 'Body', length: 1,
      // mountBore = (outerRadius - thickness) * 2
      outerRadius: bore / 2 + 0.001, thickness: 0.001,
      children: chutes.map((c, i) => ({ type: 'parachute', id: `p${i}`, ...c } as ComponentNode)),
    } as ComponentNode],
  } as ComponentNode],
});

const ok = (r: ReturnType<typeof recoverySizing>) => {
  if (r.state !== 'ok') throw new Error(`expected ok, got ${r.state}`);
  if (r.main.diameter === null || r.drogue.diameter === null) throw new Error('expected both size lines');
  return { ...r, main: { ...r.main, diameter: r.main.diameter }, drogue: { ...r.drogue, diameter: r.drogue.diameter } };
};

const sizing = (over: Partial<Parameters<typeof recoverySizing>[0]> = {}) => recoverySizing({
  recovery: { state: 'ok', mass: WILDMAN_KG, multiStage: false },
  tree: tube(0.3),
  deviceMass: () => null,
  presets: canopies,
  launch: SEA_LEVEL,
  ...over,
});

it('CR-12 shares bay geometry across multiple fitting catalogue canopies', () => {
  const tree = tube(0.3);
  const diameter = diameterForRate(WILDMAN_KG, 1, SEA_LEVEL_DENSITY, MAIN_BAND.target);
  const presets: Preset[] = Array.from({ length: 4 }, (_, i) => ({
    kind: 'Parachute', manufacturer: 'Home', partNo: `Canopy ${i + 1}`, description: '',
    diameter: diameter * (1 + i * 0.01), dragCoefficient: 1, mass: 0.1, packedDiameter: 0.1, packedLength: 0.1,
  }));
  const stations = vi.spyOn(position, 'absoluteStations');
  try {
    const single = ok(sizing({ tree, presets: presets.slice(0, 1) }));
    const calls = stations.mock.calls.length;
    expect(single.main.checkedFits).toBe(1);
    expect(calls).toBeGreaterThan(0);
    stations.mockClear();
    const several = ok(sizing({ tree, presets }));
    expect(stations).toHaveBeenCalledTimes(calls);
    expect(several.main.checkedFits).toBe(presets.length);
    expect(several.main.excludedForFit).toBe(0);
  } finally { stations.mockRestore(); }
});

it('keeps the default recovery bands when supplied limits are invalid or inverted', () => {
  const fallback = ok(sizing());
  const invalid = ok(sizing({
    safetyLimits: { maxLandingRate: undefined, maxDrogueDescentRate: 40, warnDrogueDescentRate: 30 },
  }));
  expect(invalid.main.band).toEqual(fallback.main.band);
  expect(invalid.drogue.band).toEqual(fallback.drogue.band);
});

it('ADV S7b-b1 sizes the selected main and candidates with combined co-deployed drag', () => {
  const tree = tube(0.3, [{ diameter: 1, cd: 0.8, deployEvent: 'apogee' },
    { diameter: 0.5, cd: 1.2, spillHoleDiameter: 0.1, deployEvent: 'apogee' }]);
  const candidate: Preset = { kind: 'Parachute', manufacturer: 'Home', partNo: 'main', description: '',
    diameter: 1.1, dragCoefficient: 0.8, mass: 0.2 };
  const result = ok(sizing({ tree, recovery: { state: 'ok', mass: 2, multiStage: false },
    deviceMass: () => 0.1, presets: [candidate] }));
  const otherCdA = 1.2 * (1 - (0.1 / 0.5) ** 2) * Math.PI * 0.5 ** 2 / 4;
  const expectedDiameter = Math.sqrt(diameterForRate(2, 0.8, result.rho, MAIN_BAND.target) ** 2 - 4 * otherCdA / (Math.PI * 0.8));
  expect(result.main.diameter).toBeCloseTo(expectedDiameter, 12);
  const expectedRate = descentRate(2.1, canopyCdA(candidate)! + otherCdA, result.rho);
  expect(expectedRate).toBeGreaterThan(MAIN_BAND.min);
  expect(expectedRate).toBeLessThan(MAIN_BAND.max);
  expect(result.main.candidates[0]?.rate).toBeCloseTo(expectedRate, 12);
  tree.components[0]!.children![0]!.children![1]!['deployDelay'] = 1;
  const separate = ok(sizing({ tree, recovery: { state: 'ok', mass: 2, multiStage: false }, presets: [] }));
  expect(separate.main.diameter).toBeCloseTo(diameterForRate(2, 0.8, result.rho, MAIN_BAND.target), 12);
});

it.each([0, 1, 3])('S7b-b2 includes an apogee canopy delayed by %s s in the descending-altitude main estimate', deployDelay => {
  const tree = tube(0.3, [{ diameter: 1.1, cd: 0.8, deployEvent: 'altitude', deployDelay: 3 },
    { name: 'Apogee chute', diameter: 0.33, cd: 0.8, deployEvent: 'apogee', deployDelay }]);
  const candidate: Preset = { kind: 'Parachute', manufacturer: 'Home', partNo: 'main', description: '',
    diameter: 1.3, dragCoefficient: 0.8 };
  const options = { tree, recovery: { state: 'ok' as const, mass: 2.1, multiStage: false }, presets: [candidate] };
  const result = ok(sizing(options));
  const drogueCdA = 0.8 * Math.PI * 0.33 ** 2 / 4;
  expect(result.main.diameter).toBeCloseTo(Math.sqrt(diameterForRate(2.1, 0.8, result.rho, MAIN_BAND.target) ** 2
    - 4 * drogueCdA / (Math.PI * 0.8)), 12);
  expect(result.main.candidates[0]?.rate).toBeCloseTo(descentRate(2.1, canopyCdA(candidate)! + drogueCdA, result.rho), 12);
  expect(result).toMatchObject({ earlierMainCanopies: ['Apogee chute'] });
  tree.components[0]!.children![0]!.children![1]!['deployDelay'] = 5;
  const uncertain = ok(sizing(options));
  expect(uncertain.main.diameter).toBeCloseTo(diameterForRate(2.1, 0.8, result.rho, MAIN_BAND.target), 12);
  expect(uncertain.main.candidates[0]?.rate).toBeCloseTo(descentRate(2.1, canopyCdA(candidate)!, result.rho), 12);
  expect(uncertain).toMatchObject({ uncertainMainCanopies: ['Apogee chute'] });
});

it.each([undefined, 250, 300, 350])('S7b-b2 r3 counts a higher-altitude companion only below known apogee (%s m)', apogeeM => {
  const tree = tube(0.3, [{ diameter: 1.1, cd: 0.8, deployEvent: 'altitude', deployAltitude: 150 },
    { name: 'Higher chute', diameter: 0.8, cd: 0.8, deployEvent: 'altitude', deployAltitude: 300 }]);
  const candidate: Preset = { kind: 'Parachute', manufacturer: 'Home', partNo: 'main', description: '',
    diameter: 1.25, dragCoefficient: 0.8 };
  const result = ok(sizing({ tree, recovery: { state: 'ok', mass: 2.1, multiStage: false }, presets: [candidate], apogeeM }));
  const companionCdA = apogeeM === 350 ? 0.8 * Math.PI * 0.8 ** 2 / 4 : 0;
  const mainOnly = diameterForRate(2.1, 0.8, result.rho, MAIN_BAND.target);
  expect(result.main.diameter).toBeCloseTo(Math.sqrt(mainOnly ** 2 - 4 * companionCdA / (Math.PI * 0.8)), 12);
  expect(result.main.candidates[0]?.rate).toBeCloseTo(descentRate(2.1, canopyCdA(candidate)! + companionCdA, result.rho), 12);
  expect(result.earlierMainCanopies).toEqual(apogeeM === 350 ? ['Higher chute'] : undefined);
});

it.each([0.8, 1.1])('S3b-2 sizes the lower canopy and counts a %.1f m canopy already open', diameter => {
  const tree = tube(0.3, [
    { name: 'Higher chute', diameter, cd: 0.8, deployEvent: 'altitude', deployAltitude: 300 },
    { name: 'Lower chute', diameter: 0.8, cd: 0.8, deployEvent: 'altitude', deployAltitude: 150 },
  ]);
  expect(classifyRecoveryDevices(tree, undefined, 350)).toMatchObject({ main: { id: 'p1' }, drogue: { id: 'p0' } });
  const result = ok(sizing({ tree, recovery: { state: 'ok', mass: 2.1, multiStage: false }, presets: [], apogeeM: 350 }));
  expect(result).toMatchObject({ main: { deviceName: 'Lower chute' }, drogue: { deviceName: 'Higher chute' },
    earlierMainCanopies: ['Higher chute'] });
  expect(result.main.diameter).toBeCloseTo(Math.sqrt(diameterForRate(2.1, 0.8, result.rho, MAIN_BAND.target) ** 2 - diameter ** 2), 12);
});

it('S7b-b2 r3 compares the kernel minimum deployment delay', () => {
  const tree = tube(0.3, [{ diameter: 1.1, deployEvent: 'altitude', deployDelay: 0 },
    { name: 'Apogee chute', diameter: 0.33, deployEvent: 'apogee', deployDelay: 0.0005 }]);
  expect(ok(sizing({ tree })).earlierMainCanopies).toEqual(['Apogee chute']);
});

it('W3C r2 sizes the delayed 300 m parachute when it opens after the 150 m parachute', () => {
  const tree = tube(0.3, [
    { name: 'Delayed higher chute', diameter: 1.1, cd: 0.8, deployEvent: 'altitude', deployAltitude: 300, deployDelay: 8 },
    { name: 'Lower chute', diameter: 0.8, cd: 0.8, deployEvent: 'altitude', deployAltitude: 150 },
  ]);
  const result = ok(sizing({ tree, recovery: { state: 'ok', mass: 2.1, multiStage: false }, presets: [], apogeeM: 350,
    deployments: [{ sourceId: 'p1', isLanding: false }, { sourceId: 'p0', isLanding: true }],
  }));
  expect(result).toMatchObject({ main: { deviceName: 'Delayed higher chute' }, drogue: { deviceName: 'Lower chute' },
    earlierMainCanopies: ['Lower chute'] });
  expect(result.main.diameter).toBeCloseTo(
    Math.sqrt(diameterForRate(2.1, 0.8, result.rho, MAIN_BAND.target) ** 2 - 0.8 ** 2), 12);
});

it.each([false, true])('W3-r15 r3 gives the same advice before and after a streamer-only flight (disabled chute: %s)', disabled => {
  const tree = tube(0.3, [{ type: 'streamer', id: 'streamer', deployEvent: 'apogee' },
    ...(disabled ? [{ diameter: 0.8, deployEvent: 'never' }] : []),
  ]);
  const expected = { state: 'unavailable', reason: 'this recovery group has no parachute set to deploy' };
  expect(sizing({ tree })).toEqual(expected);
  expect(sizing({ tree, deployments: [{ sourceId: 'streamer', isLanding: true }] })).toEqual(expected);
});

it('S13a-8-2 flags an empty slot’s estimate when the candidate has no mass', () => {
  const candidate: Preset = { kind: 'Parachute', manufacturer: 'Home', partNo: 'Unknown mass', description: '',
    diameter: 0.9, dragCoefficient: 0.8, packedDiameter: 0.02, packedLength: 0.05 };
  const result = ok(sizing({ presets: [candidate], recovery: { state: 'ok', mass: 1, multiStage: false } }));
  expect(result.main.candidates).toEqual([expect.objectContaining({
    partNo: candidate.partNo, mass: null, massExcluded: true,
  })]);
});

it('Dec21:S13a-9-1 discloses the installed canopy mass used for an unweighed replacement', () => {
  const candidate: Preset = { kind: 'Parachute', manufacturer: 'Home', partNo: 'Unknown mass', description: '',
    diameter: 0.9, dragCoefficient: 0.8, packedDiameter: 0.02, packedLength: 0.05 };
  const tree = tube(0.3, [{ diameter: 0.9, cd: 0.8, deployEvent: 'altitude' }]);
  const options = { tree, presets: [candidate], recovery: { state: 'ok' as const, mass: 1, multiStage: false },
    deviceMass: () => 0.02 };
  const { main, rho } = ok(sizing(options));
  expect(main.candidates[0]).toMatchObject({ partNo: candidate.partNo, mass: null, keepsInstalledMass: true });
  expect(main.candidates[0]!.rate).toBeCloseTo(descentRate(1, canopyCdA(candidate)!, rho), 12);
  expect(ok(sizing({ ...options, deviceMass: () => null })).main.candidates[0]!.keepsInstalledMass).toBeUndefined();
  const weightless = ok(sizing({ ...options, deviceMass: () => 0 })).main.candidates[0]!;
  expect([weightless.massExcluded, weightless.keepsInstalledMass]).toEqual([true, undefined]);
  expect(ok(sizing({ ...options, presets: [{ ...candidate, mass: 0.02 }] }))
    .main.candidates[0]!.keepsInstalledMass).toBeUndefined();
});

it.each([
  { deployments: [{ sourceId: 'p0', isLanding: true }], missed: ['Main 60in'] },
  { deployments: [], missed: ['Drogue 18in', 'Main 60in'] },
])('S7b-b2 identifies unopened parachutes in the matching flight', ({ deployments, missed }) => {
  const tree = tube(0.3, [
    { name: 'Drogue 18in', diameter: 0.46, deployEvent: 'apogee' },
    { name: 'Main 60in', diameter: 1.52, deployEvent: 'altitude', deployAltitude: 150 },
  ]);
  expect(sizing({ tree, apogeeM: 120, deployments })).toMatchObject({ state: 'ok', missedOpenings: missed });
  expect(sizing({ tree, apogeeM: 120 })).not.toHaveProperty('missedOpenings');
});

it('CR-5 terminates the bay lineage for nested tubes with a duplicated ID', () => {
  const bay: ComponentNode = { type: 'innertube', id: 'c2' };
  const body: ComponentNode = { type: 'bodytube', id: 'c2', children: [bay] };
  const tree: RocketTree = { components: [{ type: 'stage', children: [body] }] };
  const stations = position.absoluteStations(tree);
  const get = stations.get.bind(stations);
  let reads = 0;
  vi.spyOn(stations, 'get').mockImplementation(id => {
    if (++reads > 12) throw new Error('Recovery bay parent walk repeated');
    return get(id);
  });
  expect(recoveryBayColumn(tree, stations, bay)(bay)).toBe(true);
});

it('W3C r3 preserves a recorded last group containing only a streamer', () => {
  const tree = tube(0.3, [
    { name: 'Higher chute', diameter: 1.1, deployEvent: 'altitude', deployAltitude: 300 },
    { name: 'Lower chute', diameter: 0.8, deployEvent: 'altitude', deployAltitude: 150 },
  ]);
  tree.components[0]!.children![0]!.children!.push({ type: 'streamer', id: 'streamer',
    deployEvent: 'altitude', deployAltitude: 100 });
  const deployments = [{ sourceId: 'p0', isLanding: false }, { sourceId: 'p1', isLanding: false },
    { sourceId: 'streamer', isLanding: true }];
  expect(classifyRecoveryDevices(tree, undefined, 350, deployments)).toMatchObject({ main: null, recordedOrder: true });
  expect(sizing({ tree, apogeeM: 350, deployments })).toMatchObject({ state: 'unavailable',
    reason: 'the last recovery group in the matching flight had no parachute' });
});

it.each([[2, 1], [1, 2], [2, 3]])('ADV S7b-b1 counts main instances %i and companion instances %i', (mainCount, otherCount) => {
  const tree = tube(0.3);
  tree.components[0]!.children![0]!.children = [
    { type: 'podset', id: 'main-pods', instanceCount: mainCount, children: [
      { type: 'parachute', id: 'main', diameter: 1, cd: 0.8, deployEvent: 'apogee' },
    ] },
    { type: 'podset', id: 'other-pods', instanceCount: otherCount, children: [
      { type: 'parachute', id: 'other', diameter: 0.5, deployEvent: 'apogee' },
    ] },
  ];
  const result = ok(sizing({ tree, presets: [] }));
  const otherCdA = otherCount * DEFAULT_CANOPY_CD * Math.PI * 0.5 ** 2 / 4;
  expect(result.coDeployedMainCount).toBe(mainCount + otherCount);
  expect(result.main.diameter).toBeCloseTo(Math.sqrt(Math.max(0,
    diameterForRate(WILDMAN_KG, 0.8, result.rho, MAIN_BAND.target) ** 2 - 4 * otherCdA / (Math.PI * 0.8)) / mainCount), 12);
});

it('ADV S7b-b1 gives the companion-only descent rate when no main size is needed', () => {
  const tree = tube(0.3, [{ diameter: 2, cd: 0.8, deployEvent: 'apogee' },
    { diameter: 1, cd: 2, deployEvent: 'apogee' }]);
  const result = sizing({ tree, recovery: { state: 'ok', mass: 0.1, multiStage: false }, presets: [] });
  expect(result).toMatchObject({ state: 'ok', main: { diameter: null } });
  if (result.state !== 'ok') throw new Error('Expected recovery sizing');
  expect(result.main.companionRate).toBeCloseTo(descentRate(0.1, 2 * Math.PI / 4, result.rho), 10);
});

describe('the catalogue this rests on', () => {
  it('carries 473 parachutes, 256 of them with a usable Cd', () => {
    // The gate on the whole feature: a canopy with no published Cd would be
    // sized on the kernel's 0.8 default and recommended up to 1.66x too small.
    expect(canopies.length).toBe(473);
    expect(canopies.filter((p) => canopyCdA(p) !== null).length).toBe(256);
  });
});

describe('canopyCdA — a Cd and its spill hole are ONE fact (2026-09-03)', () => {
  it('scales the rated Cd by 1 - (d/D)^2', () => {
    const vented = canopies.find((p) => typeof p['spillHoleDiameter'] === 'number'
      && (p['spillHoleDiameter'] as number) > 0 && canopyCdA(p) !== null)!;
    const D = vented['diameter'] as number;
    const d = vented['spillHoleDiameter'] as number;
    const cd = vented['dragCoefficient'] as number;
    expect(canopyCdA(vented)).toBeCloseTo(cd * (1 - (d / D) ** 2) * Math.PI * D * D / 4, 12);
  });

  it('reads ~2 % slow if the hole is dropped — the error this rule prevents', () => {
    const vented = canopies.filter((p) => typeof p['spillHoleDiameter'] === 'number'
      && (p['spillHoleDiameter'] as number) > 0 && canopyCdA(p) !== null);
    expect(vented.length).toBe(68);
    for (const p of vented) {
      const D = p['diameter'] as number;
      const noHole = (p['dragCoefficient'] as number) * Math.PI * D * D / 4;
      // Vented area is smaller, so the honest rate is FASTER than the naive one.
      const ratio = descentRate(WILDMAN_KG, canopyCdA(p)!, SEA_LEVEL_DENSITY)
        / descentRate(WILDMAN_KG, noHole, SEA_LEVEL_DENSITY);
      expect(ratio).toBeGreaterThan(1);
    }
    // The published Fruity Chutes vents run 1.5-2.5 % on the rate.
    const worst = Math.max(...vented.map((p) => {
      const D = p['diameter'] as number;
      const noHole = (p['dragCoefficient'] as number) * Math.PI * D * D / 4;
      return descentRate(WILDMAN_KG, canopyCdA(p)!, SEA_LEVEL_DENSITY)
        / descentRate(WILDMAN_KG, noHole, SEA_LEVEL_DENSITY);
    }));
    expect(worst).toBeLessThan(1.05);
  });

  it('is the SAME number the flown design would use — presetPatch then engineTree', () => {
    // The claim that makes a recommendation trustworthy: apply the part in the
    // picker, press Launch, and the kernel flies the Cd this panel predicted.
    const vented = canopies.find((p) => typeof p['spillHoleDiameter'] === 'number'
      && (p['spillHoleDiameter'] as number) > 0 && canopyCdA(p) !== null)!;
    const patch = presetPatch('parachute', vented) as Record<string, unknown>;
    const tree: RocketTree = {
      name: 't',
      components: [{
        type: 'stage', id: 's', children: [
          { type: 'parachute', id: 'p', ...patch } as ComponentNode,
        ],
      } as ComponentNode],
    };
    const flown = engineTree(tree).components[0]!.children![0]!;
    const D = flown['diameter'] as number;
    const flownCdA = (flown['cd'] as number) * Math.PI * D * D / 4;
    expect(flownCdA).toBeCloseTo(canopyCdA(vented)!, 12);
  });

  it('refuses a row with no Cd rather than defaulting it', () => {
    const bare = canopies.find((p) => numOpt(p, 'dragCoefficient') === undefined)!;
    expect(canopyCdA(bare)).toBeNull();
  });
});

describe('siteAirDensity — the field, not sea level', () => {
  it('is ISA sea level with nothing set', () => {
    expect(siteAirDensity(SEA_LEVEL)).toBeCloseTo(1.225, 4);
    expect(SEA_LEVEL_DENSITY).toBeCloseTo(1.225, 4);
  });

  it('falls 13.8 % at 5,000 ft, landing the same canopy 7.7 % faster', () => {
    const rho = siteAirDensity({ launchAltitudeM: 1524, temperatureC: null, pressureHPa: null });
    expect(rho).toBeCloseTo(1.0555, 4);
    expect(Math.sqrt(SEA_LEVEL_DENSITY / rho)).toBeCloseTo(1.0773, 4);
  });

  it('uses a stated launch-site temperature and pressure directly', () => {
    // Both given: rho = p/(R.T), which is exactly what ExtendedISAModel reports
    // AT the site altitude it was constructed with.
    const rho = siteAirDensity({ launchAltitudeM: 1200, temperatureC: 32, pressureHPa: 875 });
    expect(rho).toBeCloseTo(87500 / (287.053 * 305.15), 9);
  });

  /**
   * THE FLIGHT'S OWN AIR, in every combination (audit 2026-09-22).
   *
   * This test used to pin the kernel's quirk — a blank field beside a typed one
   * filled with the SEA-LEVEL value — as "the flight the app would actually
   * fly". It stopped being that in v0.122, when `kernelSimOptions` began filling
   * each blank from the SITE altitude, and the test kept the sizing panel on the
   * old air through v0.137. So the assertion is now the relation that
   * was always the point: the density sized in is `p / (R.T)` of exactly the
   * temperature and pressure the kernel is handed. With both blank the kernel
   * is handed nothing and flies its own ISA, which is the site's standard day.
   */
  it('sizes in exactly the air kernelSimOptions hands the kernel, blank or typed', () => {
    for (const h of [0, 1190, 2682]) {
      for (const [temperatureC, pressureHPa] of [
        [null, null], [30, null], [null, 730], [30, 730],
      ] as const) {
        const l = { ...DEFAULT_CONDITIONS, launchAltitudeM: h, temperatureC, pressureHPa };
        const o = kernelSimOptions(l);
        const bothBlank = temperatureC === null && pressureHPa === null;
        expect(o.temperature === undefined, `T passed at ${h} m`).toBe(bothBlank);
        const T = o.temperature ?? isaTemperatureK(h);
        const p = o.pressure ?? isaPressurePa(h);
        expect(siteAirDensity(l), `${h} m, T ${temperatureC}, p ${pressureHPa}`)
          .toBe(p / (287.053 * T));
      }
    }
  });

  it('fills a blank pressure from the site, not sea level — the unsafe direction', () => {
    // The audit's measurement: 2,682 m, 30 °C typed, pressure blank. Sizing
    // read 101,325 Pa and 1.1644 kg/m³ where the flight flew 72,990 Pa and
    // 0.8388, so the size line quoted 66.4 in on the Wildman at Cd 2.2 where
    // 78.2 in hits the 18 ft/s target — and the canopy it named landed at
    // 21.21 ft/s, past the app's own 20 ft/s landing limit.
    const site = { launchAltitudeM: 2682, temperatureC: 30, pressureHPa: null };
    const rho = siteAirDensity(site);
    expect(rho).toBeCloseTo(0.8388, 4);
    expect(101325 / (287.053 * 303.15)).toBeCloseTo(1.1644, 4); // what it used to read
    const inches = (d: number) => d * IN;
    expect(inches(diameterForRate(WILDMAN_KG, 2.2, rho, MAIN_BAND.target))).toBeCloseTo(78.2, 1);
    expect(inches(diameterForRate(WILDMAN_KG, 2.2, 1.1644, MAIN_BAND.target))).toBeCloseTo(66.4, 1);
    const r = ok(sizing({ launch: site }));
    expect(r.rho).toBe(rho);
    expect(r.main.diameter).toBe(diameterForRate(WILDMAN_KG, DEFAULT_CANOPY_CD, rho, MAIN_BAND.target));
  });
});

describe('the bands', () => {
  it('are the owner’s 15-20 and 50-75 ft/s, in SI', () => {
    expect(fps(MAIN_BAND.min)).toBeCloseTo(15, 6);
    expect(fps(DROGUE_BAND.min)).toBeCloseTo(50, 6);
    expect(fps(DROGUE_BAND.max)).toBeCloseTo(75, 6);
    // The main's fast edge is the app's own landing limit, not a fresh literal.
    expect(MAIN_BAND.max).toBe(SAFETY.maxLandingRate);
    expect(fps(MAIN_BAND.max)).toBeCloseTo(20, 1);
  });

  it('flags a drogue against the app’s OWN 70 ft/s report threshold', () => {
    expect(DROGUE_BAND.warnAbove).toBe(SAFETY.maxDrogueDescentRate);
    // 21.34 m/s is 70.013 ft/s — the app's own rounding, kept as the app's.
    expect(fps(DROGUE_BAND.warnAbove!)).toBeCloseTo(70, 1);
    // The conflict, stated: the band reaches past the threshold.
    expect(DROGUE_BAND.max).toBeGreaterThan(DROGUE_BAND.warnAbove!);
    // And the drogue size line lands below it, so the app's own recommendation
    // can never be one its own launch report complains about.
    expect(DROGUE_BAND.target).toBeLessThan(DROGUE_BAND.warnAbove!);
  });

  it('carries the report’s caution tier, and a marked drogue can only be a caution', () => {
    // Three tiers, one vocabulary (audit 2026-09-22): preferred to 70, caution
    // to 90, warning above — the panel quotes both edges from here.
    expect(DROGUE_BAND.cautionTo).toBe(SAFETY.warnDrogueDescentRate);
    expect(fps(DROGUE_BAND.cautionTo!)).toBeCloseTo(90, 6);
    // The searched window stops inside the caution tier, never in the warning.
    expect(DROGUE_BAND.max).toBeLessThan(DROGUE_BAND.cautionTo!);
    // The main's own edge IS the report's landing limit: no tiers to quote.
    expect(MAIN_BAND.warnAbove).toBeNull();
    expect(MAIN_BAND.cautionTo).toBeNull();
  });
});

describe('the size line — the owner’s worked example, 8.786 kg at sea level', () => {
  const inches = (cd: number, rate: number) =>
    Math.round(diameterForRate(WILDMAN_KG, cd, SEA_LEVEL_DENSITY, rate) * IN);

  it('is a 65 in main and a 19 in drogue at Cd 2.2', () => {
    expect(inches(2.2, MAIN_BAND.target)).toBe(65);
    expect(inches(2.2, DROGUE_BAND.target)).toBe(19);
  });

  it('is 78 in and 24 in at Cd 1.5', () => {
    expect(inches(1.5, MAIN_BAND.target)).toBe(78);
    expect(inches(1.5, DROGUE_BAND.target)).toBe(24);
  });

  it('is 107 in and 32 in at Cd 0.8', () => {
    expect(inches(0.8, MAIN_BAND.target)).toBe(107);
    expect(inches(0.8, DROGUE_BAND.target)).toBe(32);
  });

  it('round-trips: the size it names really does descend at the target rate', () => {
    const D = diameterForRate(WILDMAN_KG, 2.2, SEA_LEVEL_DENSITY, MAIN_BAND.target);
    const cdA = 2.2 * Math.PI * D * D / 4;
    expect(descentRate(WILDMAN_KG, cdA, SEA_LEVEL_DENSITY)).toBeCloseTo(MAIN_BAND.target, 9);
  });
});

describe('the catalogue, sized for the same 8.786 kg rocket', () => {
  it('has 33 mains in the band and 26 drogues', () => {
    // The owner's own measurement, reproduced from the shipped presets.json. 28 drogues until the Cd values of
    // SkyAngle and Rocketman were put on the circle of the stated size (28 December 2026).
    const count = (min: number, max: number) => canopies.filter((p) => {
      const cdA = canopyCdA(p);
      if (cdA === null) return false;
      const v = descentRate(WILDMAN_KG + (p.mass ?? 0), cdA, SEA_LEVEL_DENSITY) * FPS;
      return v >= min && v <= max;
    }).length;
    expect(count(15, 20)).toBe(33);
    expect(count(50, 75)).toBe(26);
  });

  /**
   * AN EMPTY SLOT WEIGHS EACH CANDIDATE WITH ITS OWN MASS (audit 2026-09-22).
   *
   * This test used to pin 34 mains here and blame the 34th on the 4 mm/s
   * sliver between a literal 20 ft/s and SAFETY.maxLandingRate (20.013 ft/s),
   * naming CFC-072-N at 20.008 ft/s. Both figures were rates taken WITHOUT the
   * canopy's own mass: `tube(10)` has no chute in it, and an empty slot passed
   * "unknown" rather than 0, so no candidate carried its own weight. Weighed
   * honestly the panel finds the owner's own 33, and the sliver is empty.
   */
  it('finds exactly the owner’s 33 mains — an empty slot weighs each candidate with its own mass', () => {
    const r = ok(sizing({ tree: tube(10) }));
    expect(r.main.inBand).toBe(33);
    expect(r.drogue.inBand).toBe(26);
    for (const c of [...r.main.candidates, ...r.drogue.candidates]) {
      const row = canopies.find((p) => p.partNo === c.partNo && p.manufacturer === c.manufacturer)!;
      expect(c.rate, c.partNo).toBeCloseTo(
        descentRate(WILDMAN_KG + (row.mass as number), canopyCdA(row)!, SEA_LEVEL_DENSITY), 12);
    }

    // A canopy as in the defect: 19.73 ft/s without its 309 g, 20.08 with it, past the landing limit, so it is
    // not offered at all. (The defect named CRT-080 L, whose Cd was corrected on 28 December 2026.)
    const iris = canopies.find((p) => p.partNo === 'IFC-060-N')!;
    expect(fps(descentRate(WILDMAN_KG, canopyCdA(iris)!, SEA_LEVEL_DENSITY))).toBeCloseTo(19.73, 2);
    expect(fps(descentRate(WILDMAN_KG + (iris.mass as number), canopyCdA(iris)!, SEA_LEVEL_DENSITY)))
      .toBeCloseTo(20.08, 2);
    expect(r.main.candidates.some((c) => c.partNo === 'IFC-060-N')).toBe(false);

    // And the sliver the old note blamed: empty once each canopy carries its mass.
    const sliver = canopies.filter((p) => {
      const cdA = canopyCdA(p);
      if (cdA === null) return false;
      const v = descentRate(WILDMAN_KG + (p.mass ?? 0), cdA, SEA_LEVEL_DENSITY);
      return v > 20 / FPS && v <= MAIN_BAND.max;
    });
    expect(sliver).toEqual([]);
  });
});

describe('recoverySizing — the gates', () => {
  it('says nothing at all with no motor loaded', () => {
    expect(sizing({ recovery: { state: 'no-motor' } })).toEqual({ state: 'no-motor' });
  });

  it('passes recoveryMass’s own reason through rather than inventing one', () => {
    expect(sizing({ recovery: { state: 'unavailable', reason: 'the masses do not add up' } }))
      .toEqual({ state: 'unavailable', reason: 'the masses do not add up' });
  });

  it('never recomputes the mass — the recovery weight is the recovery weight', () => {
    const r = ok(sizing({ recovery: { state: 'ok', mass: 3.21, multiStage: true } }));
    expect(r.massKg).toBe(3.21);
    expect(r.main.massKg).toBe(3.21);
  });
});

describe('the candidate’s own mass — one exact substitution', () => {
  it('weighs each candidate as recovery − current chute + candidate', () => {
    // A 300 g chute in the design, swapped for a catalogue canopy: the rocket
    // that flies under the candidate is 300 g lighter plus the candidate.
    const withChute = tube(0.3, [{ diameter: 0.6, cd: 1.5, deployEvent: 'altitude' }]);
    const r = ok(sizing({ tree: withChute, deviceMass: () => 0.3 }));
    const first = r.main.candidates[0]!;
    const row = canopies.find((p) => p.partNo === first.partNo
      && p.manufacturer === first.manufacturer)!;
    const m = WILDMAN_KG - 0.3 + (row.mass as number);
    expect(first.rate).toBeCloseTo(descentRate(m, canopyCdA(row)!, SEA_LEVEL_DENSITY), 12);
  });

  it('skips the substitution rather than half-applying it when a mass is unknown', () => {
    // Subtracting the old canopy without adding the new one understates the
    // rocket, and understating buys a canopy that is too small.
    const withChute = tube(0.3, [{ diameter: 0.6, cd: 1.5, deployEvent: 'altitude' }]);
    const r = ok(sizing({ tree: withChute, deviceMass: () => null }));
    const first = r.main.candidates[0]!;
    const row = canopies.find((p) => p.partNo === first.partNo
      && p.manufacturer === first.manufacturer)!;
    expect(first.rate).toBeCloseTo(
      descentRate(WILDMAN_KG, canopyCdA(row)!, SEA_LEVEL_DENSITY), 12);
  });

  it('matters: a 96 in Classic Elliptical moves a 3 kg rocket’s rate by >10 %', () => {
    const big = canopies.find((p) => p.manufacturer === 'Fruity Chutes' && p.partNo === 'CFC-096-N')!;
    expect(big.mass).toBeGreaterThan(0.8);
    const cdA = canopyCdA(big)!;
    const naive = descentRate(3, cdA, SEA_LEVEL_DENSITY);
    const honest = descentRate(3 + (big.mass as number), cdA, SEA_LEVEL_DENSITY);
    expect(honest / naive).toBeGreaterThan(1.1);
  });
});

/**
 * UNDER A PINNED MASS THERE IS NOTHING TO SUBSTITUTE (audit 2026-09-22). A mass
 * override that includes everything inside replaces the subtree's mass, so the
 * kernel weighs a stage pinned at 2.5 kg at 2.5 kg whatever chute is in it
 * (measured: 2.5000 with a 0.1 kg chute and with a 0.9 kg one), while the
 * chute's own componentInfo mass still reads 0.1. Every RASAero .CDX1 stating a
 * launch weight pins its stages. Candidates are rated at the weight as it
 * stands.
 */
describe('a pinned stage mass — swapping the canopy changes nothing', () => {
  const pin = (t: RocketTree, over: Partial<ComponentNode> = { overrideMass: WILDMAN_KG, overrideSubcomponentsMass: true }): RocketTree => ({
    ...t, components: [{ ...t.components[0]!, ...over } as ComponentNode],
  });
  const rateOf = (r: ReturnType<typeof ok>, role: 'main' | 'drogue', m: (row: Preset) => number) => {
    for (const c of r[role].candidates) {
      const row = canopies.find((p) => p.partNo === c.partNo && p.manufacturer === c.manufacturer)!;
      expect(c.rate, c.partNo).toBeCloseTo(descentRate(m(row), canopyCdA(row)!, SEA_LEVEL_DENSITY), 12);
    }
  };

  it('rates every candidate at the recovery weight when an ancestor pins the chute’s mass', () => {
    const withChute = tube(0.3, [{ diameter: 0.6, cd: 1.5, deployEvent: 'altitude' }]);
    const r = ok(sizing({ tree: pin(withChute), deviceMass: () => 0.3 }));
    expect(r.main.candidates.length).toBeGreaterThan(0);
    rateOf(r, 'main', () => WILDMAN_KG);
    // The same design unpinned still substitutes — the override is the switch.
    rateOf(ok(sizing({ tree: withChute, deviceMass: () => 0.3 })), 'main',
      (row) => WILDMAN_KG - 0.3 + (row.mass as number));
  });

  it('rates an empty slot at the recovery weight when every stage it could go in is pinned', () => {
    const r = ok(sizing({ tree: pin(tube(10)) }));
    rateOf(r, 'main', () => WILDMAN_KG);
    rateOf(r, 'drogue', () => WILDMAN_KG);
  });

  it('S13a-8-2 r2 leaves the missing canopy mass warning off when an empty slot is pinned', () => {
    const candidate: Preset = { kind: 'Parachute', manufacturer: 'Home', partNo: 'Unknown mass', description: '',
      diameter: 0.9, dragCoefficient: 0.8, packedDiameter: 0.02, packedLength: 0.05 };
    const r = ok(sizing({ tree: pin(tube(0.3), { overrideMass: 1, overrideSubcomponentsMass: true }),
      presets: [candidate], recovery: { state: 'ok', mass: 1, multiStage: false } }));
    expect(r.main.candidates).toEqual([expect.objectContaining({ partNo: candidate.partNo, mass: null })]);
    expect(r.main.candidates[0]!.massExcluded).toBeUndefined();
  });

  it('needs BOTH halves of the override, as the kernel does', () => {
    // The flag with no value suppresses nothing (suppressingAncestor): the
    // candidate is still weighed with its own mass.
    const r = ok(sizing({ tree: pin(tube(10), { overrideSubcomponentsMass: true }) }));
    rateOf(r, 'main', (row) => WILDMAN_KG + (row.mass as number));
    // A value that covers only the stage's own mass pins nothing inside it.
    const own = ok(sizing({ tree: pin(tube(10), { overrideMass: WILDMAN_KG }) }));
    rateOf(own, 'main', (row) => WILDMAN_KG + (row.mass as number));
  });
});

/**
 * ONE CANOPY PER POD (audit 2026-09-22). The kernel's landing stepper sums
 * `imap.count(c) * Cd * A` over the deployed devices, so a chute inside a pod
 * set opens once per pod. Sized as one, every rate was sqrt(N) too fast:
 * measured on an H128 design with a CFC-018-S in each of two pods, the flight
 * descends at 13.58 ft/s where the panel rated that canopy at 19.22 — and with
 * the fix the panel's first listed main, flown in both pods, lands at 17.78
 * against 17.79 listed.
 */
describe('a chute inside a pod set is one canopy per pod', () => {
  const inPods = (n: number, chute: Partial<ComponentNode>, wrap = 'podset'): RocketTree => ({
    name: 'pods',
    components: [{
      type: 'stage', id: 's0', name: 'Sustainer',
      children: [{
        type: 'bodytube', id: 'bt', name: 'Body', length: 1, outerRadius: 5.001, thickness: 0.001,
        children: [{
          type: wrap, id: 'pods', name: 'Pods', instanceCount: n,
          ...(wrap === 'parallelstage' ? { separationEvent: 'never' } : {}),
          children: [{
            type: 'bodytube', id: 'pb', name: 'Pod body', length: 0.5, outerRadius: 0.1, thickness: 0.001,
            children: [{ type: 'parachute', id: 'pc', deployEvent: 'altitude', ...chute } as ComponentNode],
          } as ComponentNode],
        } as ComponentNode],
      } as ComponentNode],
    } as ComponentNode],
  });

  it('sizes each canopy for its share and rates every candidate as N of it', () => {
    const r = ok(sizing({ tree: inPods(2, { diameter: 0.6, cd: 2.2 }), deviceMass: () => 0.3 }));
    expect(r.main.instances).toBe(2);
    // Per canopy: each of the two carries half the weight.
    expect(r.main.diameter).toBeCloseTo(diameterForRate(WILDMAN_KG / 2, 2.2, SEA_LEVEL_DENSITY, MAIN_BAND.target), 12);
    expect(r.main.diameter).toBeCloseTo(
      diameterForRate(WILDMAN_KG, 2.2, SEA_LEVEL_DENSITY, MAIN_BAND.target) / Math.SQRT2, 12);
    expect(r.main.candidates.length).toBeGreaterThan(0);
    for (const c of r.main.candidates) {
      const row = canopies.find((p) => p.partNo === c.partNo && p.manufacturer === c.manufacturer)!;
      // Both pods' chutes are swapped: the weight moves by 2 x (candidate - current).
      const m = WILDMAN_KG + 2 * ((row.mass as number) - 0.3);
      expect(c.rate, c.partNo).toBeCloseTo(descentRate(m, 2 * canopyCdA(row)!, SEA_LEVEL_DENSITY), 12);
    }
    // The empty drogue slot rides in no pod.
    expect(r.drogue.instances).toBe(1);
  });

  it('multiplies nested pods, and counts a strap-on that stays on', () => {
    // A two-pod set inside each of three pods: the pod body's chute is
    // replaced by it, so the nested chute is the only canopy — six of it.
    const nested: RocketTree = inPods(3, {});
    const podBody = nested.components[0]!.children![0]!.children![0]!.children![0]!;
    podBody.children = [{
      type: 'podset', id: 'inner', instanceCount: 2,
      children: [{ type: 'parachute', id: 'pc2', diameter: 0.6, cd: 2.2, deployEvent: 'altitude' } as ComponentNode],
    } as ComponentNode];
    expect(ok(sizing({ tree: nested })).main.instances).toBe(6);
    expect(ok(sizing({ tree: inPods(3, { diameter: 0.6, cd: 2.2 }, 'parallelstage') })).main.instances).toBe(3);
  });

  it('leaves a chute in the airframe itself as one canopy', () => {
    const r = ok(sizing({ tree: tube(0.3, [{ diameter: 0.6, cd: 2.2, deployEvent: 'altitude' }]) }));
    expect(r.main.instances).toBe(1);
    expect(r.main.diameter).toBe(diameterForRate(WILDMAN_KG, 2.2, SEA_LEVEL_DENSITY, MAIN_BAND.target));
  });
});

describe('the 70-vs-75 ft/s conflict — ordered and marked, never dropped or hidden', () => {
  /**
   * 1.3 kg is chosen, not arbitrary: it is a mass where the catalogue offers
   * only THREE families of drogues in the 50-75 band, one of them (Spherachutes AD-12-SM, 71.9
   * ft/s) above the app's own 70 ft/s complaint threshold. Under five
   * unflagged candidates is the only way a flagged one is ever SHOWN — at
   * 8.786 kg there are five over 70 and all five are correctly pushed off the
   * end of the list — so this is the case that proves the marked path renders
   * at all rather than merely existing.
   */
  const light = () => ok(sizing({
    recovery: { state: 'ok', mass: 1.3, multiStage: false },
    tree: tube(10),
  }));

  it('keeps candidates above the app’s 70 ft/s threshold, marked', () => {
    const r = light();
    const flagged = r.drogue.candidates.filter((c) => c.flagged);
    expect(flagged.length).toBeGreaterThan(0);
    for (const c of flagged) expect(fps(c.rate)).toBeGreaterThan(70);
    // Whatever this design offers, nothing above the owner's 75 is ever shown.
    for (const c of r.drogue.candidates) expect(fps(c.rate)).toBeLessThanOrEqual(75.000001);
  });

  it('orders every unflagged candidate ahead of every flagged one', () => {
    const r = light();
    const firstFlagged = r.drogue.candidates.findIndex((c) => c.flagged);
    expect(firstFlagged).toBeGreaterThan(0);
    expect(r.drogue.candidates.slice(firstFlagged).every((c) => c.flagged)).toBe(true);
  });

  it('drops a flagged candidate off the end rather than off the list', () => {
    // The owner's own rocket: five catalogue drogues sit between 70 and 75
    // ft/s, and none of them reaches the visible five because ordering, not
    // exclusion, is what keeps them back.
    const r = ok(sizing({ tree: tube(10) }));
    const over70 = canopies.filter((p) => {
      const cdA = canopyCdA(p);
      if (cdA === null) return false;
      const v = descentRate(WILDMAN_KG, cdA, SEA_LEVEL_DENSITY);
      return v > DROGUE_BAND.warnAbove! && v <= DROGUE_BAND.max;
    });
    expect(over70.length).toBe(5);
    expect(r.drogue.candidates.some((c) => c.flagged)).toBe(false);
    expect(r.drogue.candidates).toHaveLength(5);
  });

  it('marks nothing in the main band — its own edge IS the threshold', () => {
    const r = ok(sizing({ tree: tube(10) }));
    expect(r.main.candidates.some((c) => c.flagged)).toBe(false);
  });
});

describe('the fit filter', () => {
  it('drops a canopy that will not pack into the bay, and counts what it dropped', () => {
    const wide = ok(sizing({ tree: tube(10) }));
    const narrow = ok(sizing({ tree: tube(0.054) }));
    expect(wide.main.excludedForFit).toBe(0);
    expect(narrow.main.excludedForFit).toBeGreaterThan(0);
    expect(narrow.main.inBand).toBe(wide.main.inBand);
    for (const c of narrow.main.candidates) {
      if (c.packedDiameter !== null) expect(c.packedDiameter).toBeLessThanOrEqual(0.054);
    }
  });

  it('keeps a canopy whose packed size is unpublished, marked unverified', () => {
    // 26 of the 256 usable rows publish no packed diameter. Silently excluding
    // them would make the list look arbitrary and hide real answers.
    const narrow = ok(sizing({ tree: tube(0.054) }));
    const unpublished = canopies.filter((p) => canopyCdA(p) !== null
      && numOpt(p, 'packedDiameter') === undefined);
    expect(unpublished.length).toBe(26);
    const shown = narrow.main.candidates.concat(narrow.drogue.candidates);
    for (const c of shown) {
      expect(c.fit).toBe(c.packedDiameter === null ? 'unverified' : 'fits');
    }
  });

  it('filters nothing when the design has no tube to measure', () => {
    const noTube: RocketTree = {
      name: 'bare',
      components: [{ type: 'stage', id: 's', children: [] } as unknown as ComponentNode],
    };
    const r = ok(sizing({ tree: noTube }));
    expect(r.boreM).toBeNull();
    expect(r.main.excludedForFit).toBe(0);
    expect(r.main.candidates.every((c) => c.fit === 'unverified')).toBe(true);
  });

  it('measures the bay through mountBore, so a wall is a wall', () => {
    // 4 in tube, 1 mm wall -> 99.6 mm of bore, not 101.6.
    const t = tube(0.0996);
    expect(recoveryBayBore(t, null)).toBeCloseTo(0.0996, 9);
  });

  it('prefers the tube the chute actually lives in', () => {
    const t: RocketTree = {
      name: 'two tubes',
      components: [{
        type: 'stage', id: 's', children: [
          { type: 'bodytube', id: 'fat', outerRadius: 0.101, thickness: 0.001, length: 0.5 },
          {
            type: 'bodytube', id: 'thin', outerRadius: 0.031, thickness: 0.001, length: 0.5,
            children: [{ type: 'parachute', id: 'p', diameter: 0.5 }],
          },
        ],
      } as unknown as ComponentNode],
    };
    const { main } = classifyRecoveryDevices(t);
    expect(recoveryBayBore(t, main)).toBeCloseTo(0.06, 9);
    // Nothing selected: the widest tube is the honest upper bound.
    expect(recoveryBayBore(t, null)).toBeCloseTo(0.2, 9);
  });

  it('a SOLID tube is no bay, for the canopy listed in it or as the widest tube', () => {
    // Solid (filled) has no bore (BodyTube.getInnerRadius is 0), so nothing
    // packs in it. Read through its stated wall, the 80 mm rod below was the
    // bay for the canopy listed in it and the widest bay in the design: 78 mm.
    const t: RocketTree = {
      name: 'rod',
      components: [{
        type: 'stage', id: 's', children: [
          {
            type: 'bodytube', id: 'rod', outerRadius: 0.04, thickness: 0.001, length: 0.5, filled: true,
            children: [{ type: 'parachute', id: 'p', diameter: 0.5 }],
          },
          { type: 'bodytube', id: 'thin', outerRadius: 0.031, thickness: 0.001, length: 0.5 },
        ],
      } as unknown as ComponentNode],
    };
    const { main } = classifyRecoveryDevices(t);
    expect(recoveryBayBore(t, main)).toBeNull();
    expect(recoveryBayBore(t, null)).toBeCloseTo(0.06, 9);
  });
});

describe('dedupe — five canopies, not six spellings of one', () => {
  const wide = () => ok(sizing({ tree: tube(10) }));

  it('shows at most five per band and at most two per manufacturer', () => {
    const r = wide();
    for (const advice of [r.main, r.drogue]) {
      expect(advice.candidates.length).toBeLessThanOrEqual(5);
      const perMfr = new Map<string, number>();
      for (const c of advice.candidates) {
        perMfr.set(c.manufacturer, (perMfr.get(c.manufacturer) ?? 0) + 1);
      }
      for (const [, n] of perMfr) expect(n).toBeLessThanOrEqual(2);
    }
  });

  it('spreads across manufacturers rather than filling from one catalogue', () => {
    const r = wide();
    expect(new Set(r.main.candidates.map((c) => c.manufacturer)).size).toBeGreaterThanOrEqual(3);
  });

  it('folds one canopy’s fabric weights into a single line and says how many', () => {
    // Fruity Chutes sell the 72 in Iris Ultra as -N, -S and -SUL: one canopy,
    // three fabrics, rates within 0.2 ft/s. Three lines would be three lies
    // about how much choice there is.
    const r = wide();
    expect(r.main.mergedVariants).toBeGreaterThan(0);
    const iris = r.main.candidates.find((c) => c.manufacturer === 'Fruity Chutes'
      && Math.abs(c.diameter - 72 * 0.0254) < 1e-6);
    if (iris) expect(iris.variants).toBeGreaterThan(1);
  });

  it('never lists the same part twice', () => {
    const r = wide();
    for (const advice of [r.main, r.drogue]) {
      const keys = advice.candidates.map((c) => `${c.manufacturer}|${c.partNo}`);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it('every listed candidate really is inside its band', () => {
    const r = wide();
    for (const advice of [r.main, r.drogue]) {
      for (const c of advice.candidates) {
        expect(c.rate).toBeGreaterThanOrEqual(advice.band.min - 1e-9);
        expect(c.rate).toBeLessThanOrEqual(advice.band.max + 1e-9);
      }
    }
  });
});

describe('classifyRecoveryDevices', () => {
  it('Dec21:S7b-6 groups settings that both fly at the minimum delay', () => {
    const tree = tube(0.1, [
      { diameter: 0.9, deployEvent: 'altitude', deployAltitude: 200, deployDelay: 0 },
      { diameter: 0.4, deployEvent: 'altitude', deployAltitude: 200, deployDelay: 0.0005 },
    ]);
    expect(classifyRecoveryDevices(tree)).toMatchObject({ drogue: null, coDeployedMains: [{ id: 'p1' }] });
  });

  it.each([false, true])('Dec21:S7b-b3 sizes one drogue with its co-deployed companion (flown: %s)', flown => {
    const tree = tube(0.1, [
      { diameter: 0.9, deployEvent: 'altitude', deployAltitude: 200 },
      { diameter: 0.4, cd: 1.5, deployEvent: 'apogee', name: 'Drogue 1' },
      { diameter: 0.4, cd: 1.5, deployEvent: 'apogee', name: 'Drogue 2' },
      { diameter: 0.2, cd: 1.5, deployEvent: 'launch', name: 'Earlier chute' },
    ]);
    const result = ok(sizing({ tree, recovery: { state: 'ok', mass: 8, multiStage: false },
      ...(flown ? { deployments: [
        { sourceId: 'p3', time: 1, isLanding: false },
        { sourceId: 'p1', time: 10, isLanding: false },
        { sourceId: 'p2', time: 10, isLanding: false },
        { sourceId: 'p0', time: 30, isLanding: true },
      ] } : {}) }));
    expect(fps(descentRate(8, 1.5 * Math.PI * (result.drogue.diameter ** 2 + 0.4 ** 2) / 4, result.rho)))
      .toBeCloseTo(60, 4);
    expect(result.drogueCompanions).toEqual(['Drogue 2']);
    const candidate = { kind: 'Parachute', manufacturer: 'Test', partNo: 'D', description: 'Test drogue', diameter: 0.4, dragCoefficient: 1.5 } as Preset;
    const listed = ok(sizing({ tree, presets: [candidate], recovery: { state: 'ok', mass: 8, multiStage: false } })).drogue.candidates[0];
    expect(listed?.rate).toBeCloseTo(descentRate(8, 2 * canopyCdA(candidate)!, result.rho), 10); // both 0.4 m canopies
  });
  it.each([[2, 0.65, 52.6], [3, 0.5, 48.4]])(
    'Dec21:S7b-b3 needs no replacement size when the other drogues meet the target (%s canopies)', (count, diameter, rate) => {
      const tree = tube(0.1, [
        { diameter: 0.9, deployEvent: 'altitude', deployAltitude: 200 },
        ...Array.from({ length: count }, () => ({ diameter, cd: 1.5, deployEvent: 'apogee' })),
      ]);
      const result = sizing({ tree, recovery: { state: 'ok', mass: 8, multiStage: false } });
      expect(result).toMatchObject({ state: 'ok', drogue: { diameter: null } });
      if (result.state !== 'ok') throw new Error('Expected recovery sizing');
      expect(fps(result.drogue.companionRate!)).toBeCloseTo(rate, 1);
    },
  );
  it('J4 r2 S7b-b1 keeps pod and core ejection charges independent', () => {
    const t = tube(0.3, [{ diameter: 0.9, deployEvent: 'ejection' }]);
    const podChute: ComponentNode = { type: 'parachute', id: 'pod-chute', diameter: 0.4, deployEvent: 'ejection' };
    t.components[0]!.children!.push({ type: 'podset', id: 'pod', children: [podChute] });
    expect(classifyRecoveryDevices(t)).toMatchObject({ main: { id: 'p0' }, drogue: { id: 'pod-chute' } });
    expect(classifyRecoveryDevices(t).coDeployedMains).toBeUndefined();
    podChute['deployEvent'] = 'apogee';
    t.components[0]!.children![0]!.children![0]!['deployEvent'] = 'apogee';
    expect(classifyRecoveryDevices(t).coDeployedMains).toEqual([podChute]);
  });
  it('calls a lone apogee chute the MAIN — it is what lands the rocket', () => {
    const t = tube(0.3, [{ diameter: 0.9, cd: 1.5, deployEvent: 'apogee' }]);
    const { main, drogue } = classifyRecoveryDevices(t);
    expect(main?.id).toBe('p0');
    expect(drogue).toBeNull();
  });

  it('reads dual deploy from the altitude trigger, not from size', () => {
    const t = tube(0.3, [
      { diameter: 0.4, cd: 2.2, deployEvent: 'altitude' },
      { diameter: 0.9, cd: 1.5, deployEvent: 'apogee' },
    ]);
    const { main, drogue } = classifyRecoveryDevices(t);
    // The SMALLER canopy is the main here, because it is the one on the
    // altitude trigger. Sizing by diameter alone would swap the two bands.
    expect(main?.id).toBe('p0');
    expect(drogue?.id).toBe('p1');
  });

  it('RECOV-CASE reads the altitude trigger in any case, as the kernel does', () => {
    // The kernel lower-cases the event (ComponentFactory.deployEventOf), so a
    // hand-edited "Altitude" flies as the main; the sizer read it as written.
    for (const ev of ['Altitude', 'ALTITUDE']) {
      const t = tube(0.3, [
        { diameter: 0.4, cd: 2.2, deployEvent: ev },
        { diameter: 0.9, cd: 1.5, deployEvent: 'APOGEE' },
      ]);
      const { main, drogue } = classifyRecoveryDevices(t);
      expect(main?.id, ev).toBe('p0');
      expect(drogue?.id, ev).toBe('p1');
    }
  });

  it('falls back to the largest canopy when nothing states a trigger', () => {
    const t = tube(0.3, [{ diameter: 0.4 }, { diameter: 0.9 }]);
    const { main, drogue } = classifyRecoveryDevices(t);
    expect(main?.id).toBe('p1');
    expect(drogue).toBeNull(); // J4: both use the same ejection trigger.
  });

  it('ranks a chute with no diameter at the 0.3 m the kernel flies it at, not at 0', () => {
    // The v0.141 claim check's C12: two apogee chutes, a 0.2 m canopy and one
    // stating no diameter. The kernel flies the second at 0.3 m (ComponentFactory
    // reads dbl(node, "diameter", 0.3)), so it is the bigger canopy and the main.
    // Ranked at 0 it lost to the 0.2 m, and the Main and Drogue lines described
    // each other's canopy.
    const t = tube(0.3, [{ diameter: 0.2, cd: 0.8 }, { cd: 0.8 }]);
    const { main, drogue } = classifyRecoveryDevices(t);
    expect(main?.id).toBe('p1');
    expect(drogue).toBeNull(); // J4: both are co-deployed landing devices.
    // A NaN or infinite diameter reads as absent the same way — it is flown at
    // 0.3 m too (JSON sends a non-finite number as null).
    for (const bad of [NaN, Infinity]) {
      const u = tube(0.3, [{ diameter: 0.2, cd: 0.8 }, { diameter: bad, cd: 0.8 }]);
      expect(classifyRecoveryDevices(u).main?.id).toBe('p1');
    }
    // …and it still loses to a canopy really wider than 0.3 m.
    const w = tube(0.3, [{ diameter: 0.5, cd: 0.8 }, { cd: 0.8 }]);
    expect(classifyRecoveryDevices(w).main?.id).toBe('p0');
  });

  it('ignores streamers — their Cd is referenced to strip area, not a diameter', () => {
    const t: RocketTree = {
      name: 's', components: [{
        type: 'stage', id: 's', children: [
          { type: 'streamer', id: 'st', cd: 0.75 },
        ],
      } as unknown as ComponentNode],
    };
    expect(classifyRecoveryDevices(t)).toEqual({ main: null, drogue: null, streamerOnly: true });
  });

  /**
   * A booster's canopy is not the sustainer's. Before the scope argument
   * existed the walk covered the whole stack, so on a two-stage design the
   * BOOSTER's chute could be returned as the sustainer's drogue — and then
   * have its mass substituted out of a recovery weight the booster is not
   * part of.
   */
  it('does not offer a BOOSTER’s canopy as the sustainer’s drogue', () => {
    const twoStage: RocketTree = {
      name: 'two',
      components: [
        {
          type: 'stage', id: 's0', name: 'Sustainer', children: [{
            type: 'bodytube', id: 'bt0', length: 1, outerRadius: 0.051, thickness: 0.001,
            children: [{ type: 'parachute', id: 'sustainerMain', diameter: 0.9 } as ComponentNode],
          } as ComponentNode],
        } as ComponentNode,
        {
          type: 'stage', id: 's1', name: 'Booster', children: [{
            type: 'bodytube', id: 'bt1', length: 1, outerRadius: 0.101, thickness: 0.001,
            children: [{ type: 'parachute', id: 'boosterChute', diameter: 0.6 } as ComponentNode],
          } as ComponentNode],
        } as ComponentNode,
      ],
    };

    // Unscoped — the whole tree — is still the old answer, which is what every
    // single-stage caller gets and why nothing else moved.
    expect(classifyRecoveryDevices(twoStage).drogue?.id).toBe('boosterChute');

    // Scoped to what comes down with the sustainer, the booster's chute is not
    // a candidate at all, and the sustainer has no drogue — which is true.
    const scope = sustainerScope(twoStage);
    const { main, drogue } = classifyRecoveryDevices(twoStage, scope);
    expect(main?.id).toBe('sustainerMain');
    expect(drogue).toBeNull();

    // Same for the bay: the booster's fatter airframe is not somewhere the
    // sustainer's canopy can pack once the booster is gone.
    expect(recoveryBayBore(twoStage, null)).toBeCloseTo(0.2, 9);
    expect(recoveryBayBore(twoStage, null, scope)).toBeCloseTo(0.1, 9);

    // ...and the whole answer is sized against the sustainer's chute.
    const r = ok(sizing({ tree: twoStage }));
    expect(r.boreM).toBeCloseTo(0.1, 9);
    expect(r.drogue.diameter).toBeGreaterThan(0);
    expect(r.drogue.cdSource).not.toBe('this device');
  });

  /**
   * A booster set to Never never leaves, so its chute IS in scope — the same
   * `separationEvent` reading that governs the recovery weight.
   */
  it('keeps a non-separating booster’s chute in scope', () => {
    const bolted: RocketTree = {
      name: 'bolted',
      components: [
        {
          type: 'stage', id: 's0', name: 'Sustainer', children: [{
            type: 'bodytube', id: 'bt0', length: 1, outerRadius: 0.051, thickness: 0.001,
            children: [{ type: 'parachute', id: 'sustainerMain', diameter: 0.9 } as ComponentNode],
          } as ComponentNode],
        } as ComponentNode,
        {
          type: 'stage', id: 's1', name: 'Booster', separationEvent: 'never', children: [{
            type: 'bodytube', id: 'bt1', length: 1, outerRadius: 0.051, thickness: 0.001,
            children: [{ type: 'parachute', id: 'boosterChute', diameter: 0.6 } as ComponentNode],
          } as ComponentNode],
        } as unknown as ComponentNode,
      ],
    };
    const { main, drogue } = classifyRecoveryDevices(bolted, sustainerScope(bolted));
    expect(main?.id).toBe('sustainerMain');
    expect(drogue?.id).toBe('boosterChute'); // Ejection on another stage is a different trigger.
  });

  /**
   * A strap-on lives INSIDE the core stage, so a scope of stage nodes reaches
   * it — and one that separates comes down under its own canopy (audit
   * 2026-09-22). The walks stop at it; one set to Never stays bolted on and is
   * walked like a pod.
   */
  it('stops at a strap-on that separates, and walks one on Never', () => {
    const withStrapOn = (separationEvent?: string): RocketTree => ({
      name: 'strap',
      components: [{
        type: 'stage', id: 's0', name: 'Sustainer', children: [{
          type: 'bodytube', id: 'bt0', length: 1, outerRadius: 0.051, thickness: 0.001,
          children: [
            { type: 'parachute', id: 'coreChute', diameter: 0.6 } as ComponentNode,
            {
              type: 'parallelstage', id: 'ps', name: 'Strap-on', instanceCount: 2,
              ...(separationEvent ? { separationEvent } : {}),
              children: [{
                type: 'bodytube', id: 'psTube', length: 0.6, outerRadius: 0.081, thickness: 0.001,
                children: [{ type: 'parachute', id: 'strapChute', diameter: 0.9 } as ComponentNode],
              } as ComponentNode],
            } as ComponentNode,
          ],
        } as ComponentNode],
      } as ComponentNode],
    });

    // Separating (absent is ejection): the strap-on's bigger chute and fatter
    // tube are not the core's.
    const leaves = withStrapOn();
    const scope = sustainerScope(leaves);
    const got = classifyRecoveryDevices(leaves, scope);
    expect(got.main?.id).toBe('coreChute');
    expect(got.drogue).toBeNull();
    expect(recoveryBayBore(leaves, null, scope)).toBeCloseTo(0.1, 9);

    // On Never it comes down with the core: its chute and its tube are in scope.
    const bolted = withStrapOn('never');
    const kept = classifyRecoveryDevices(bolted, sustainerScope(bolted));
    expect(kept.main?.id).toBe('strapChute');
    expect(kept.drogue?.id).toBe('coreChute'); // Parallel stages have independent ejection events.
    expect(recoveryBayBore(bolted, null, sustainerScope(bolted))).toBeCloseTo(0.16, 9);
  });

  /**
   * The per-stage panel (v0.115) sizes each separating object in turn by
   * passing its own stage nodes as `scope` — so a BOOSTER's answer is built
   * from the booster's chute and the booster's bore, never the sustainer's.
   */
  it('sizes a booster against its own chute and bay when given its scope', () => {
    const twoStage: RocketTree = {
      name: 'two',
      components: [
        {
          type: 'stage', id: 's0', name: 'Sustainer', children: [{
            type: 'bodytube', id: 'bt0', length: 1, outerRadius: 0.051, thickness: 0.001,
            children: [{ type: 'parachute', id: 'sustainerMain', diameter: 0.9, cd: 2.2 } as ComponentNode],
          } as ComponentNode],
        } as ComponentNode,
        {
          type: 'stage', id: 's1', name: 'Booster', children: [{
            type: 'bodytube', id: 'bt1', length: 1, outerRadius: 0.101, thickness: 0.001,
            children: [{ type: 'parachute', id: 'boosterChute', diameter: 0.6, cd: 1.5 } as ComponentNode],
          } as ComponentNode],
        } as ComponentNode,
      ],
    };
    const booster = twoStage.components[1]!;
    const r = ok(sizing({
      tree: twoStage,
      recovery: { state: 'ok', mass: 2.0, multiStage: true },
      scope: [booster],
    }));
    // The booster's bay, not the sustainer's narrower one...
    expect(r.boreM).toBeCloseTo(0.2, 9);
    // ...and the booster's own canopy Cd, not the sustainer's 2.2.
    expect(r.main.cd).toBe(1.5);
    expect(r.main.cdSource).toBe('this device');
    // Default scope (no argument) is still the sustainer's group.
    const s = ok(sizing({ tree: twoStage, recovery: { state: 'ok', mass: 8, multiStage: true } }));
    expect(s.boreM).toBeCloseTo(0.1, 9);
    expect(s.main.cd).toBe(2.2);
  });
});

describe('the Cd the size line is quoted at — never a bare diameter', () => {
  it('uses this slot’s own chute', () => {
    const t = tube(0.3, [
      { diameter: 0.4, cd: 2.2, deployEvent: 'altitude' },
      { diameter: 0.9, cd: 1.4, deployEvent: 'apogee' },
    ]);
    const r = ok(sizing({ tree: t }));
    expect(r.main.cd).toBe(2.2);
    expect(r.main.cdSource).toBe('this device');
    expect(r.drogue.cd).toBe(1.4);
  });

  it('borrows the design’s other chute when the slot is empty', () => {
    const t = tube(0.3, [{ diameter: 0.9, cd: 2.2, deployEvent: 'apogee' }]);
    const r = ok(sizing({ tree: t }));
    expect(r.drogue.cd).toBe(2.2);
    expect(r.drogue.cdSource).toBe('the design’s other chute');
  });

  it('quotes a slot whose chute states no Cd at the automatic 0.8 it FLIES, not the other chute’s', () => {
    // Review of board Tier 1 row 31: the drogue slot holds a chute with no Cd
    // (makeNode writes none; 217 of 473 catalogue canopies carry none). The
    // kernel flies it at its automatic 0.8, so that is the Cd to size at.
    // Borrowing the main's 2.2 quoted a drogue that, built to that size and
    // flown as the design stands, descends about 1.66 times the target.
    const t = tube(0.3, [
      { diameter: 0.9, cd: 2.2, deployEvent: 'altitude' },
      { diameter: 0.4, deployEvent: 'apogee' },
    ]);
    const r = ok(sizing({ tree: t }));
    expect(r.drogue.cdSource).toBe('automatic');
    expect(r.drogue.cd).toBe(DEFAULT_CANOPY_CD);
    expect(r.drogue.ventFactor).toBe(1);
    expect(r.main.cdSource).toBe('this device');
  });

  it('vents the automatic 0.8 by the chute’s own hole, exactly as the flight does', () => {
    const t = tube(0.3, [
      { diameter: 0.9, cd: 2.2, deployEvent: 'altitude' },
      { diameter: 0.4, spillHoleDiameter: 0.1, deployEvent: 'apogee', name: 'Drogue' },
    ]);
    const r = ok(sizing({ tree: t }));
    expect(r.drogue.cdSource).toBe('automatic');
    expect(r.drogue.cdNominal).toBe(DEFAULT_CANOPY_CD);
    expect(r.drogue.cd).toBeCloseTo(0.8 * (1 - (0.1 / 0.4) ** 2), 12);
    // The flight's own coefficient for that chute, from the tree the kernel gets.
    const flown = (engineTree(t).components[0]!.children![0]!.children![1] as ComponentNode)['cd'];
    expect(r.drogue.cd).toBeCloseTo(flown as number, 12);
  });

  it('falls back to the kernel’s own 0.8, and says so', () => {
    const r = ok(sizing({ tree: tube(0.3) }));
    expect(r.main.cd).toBe(DEFAULT_CANOPY_CD);
    expect(r.main.cd).toBe(0.8);
    expect(r.main.cdSource).toBe('default');
    // …which is the 107 in main of the owner's worked example.
    expect(Math.round(r.main.diameter * IN)).toBe(107);
  });
});

describe('site elevation reaches the answer', () => {
  it('names a smaller canopy at sea level than at 5,000 ft', () => {
    const sea = ok(sizing({ tree: tube(0.3) }));
    const denver = ok(sizing({
      tree: tube(0.3),
      launch: { launchAltitudeM: 1524, temperatureC: null, pressureHPa: null },
    }));
    expect(denver.main.diameter).toBeGreaterThan(sea.main.diameter);
    expect(denver.main.diameter / sea.main.diameter).toBeCloseTo(1.0773, 3);
    expect(denver.siteRateFactor).toBeCloseTo(1.0773, 4);
    expect(sea.siteRateFactor).toBeCloseTo(1, 6);
  });

  /**
   * This asserted the field THINS — fewer mains in the band at 5,000 ft. That
   * held only while an empty slot rated every candidate without its own mass
   * (audit 2026-09-22). Weighed honestly the count stays at 33: the thinner
   * air speeds every canopy by the same factor, ten leave at the fast edge and
   * ten larger ones come in at the slow edge. So what reaches the answer is
   * the RATE of each canopy, and with it which canopies are offered.
   */
  it('speeds every catalogue main by the site factor, and changes which are offered', () => {
    const sea = ok(sizing({ tree: tube(10) }));
    const denver = ok(sizing({
      tree: tube(10),
      launch: { launchAltitudeM: 1524, temperatureC: null, pressureHPa: null },
    }));
    for (const c of denver.main.candidates) {
      const row = canopies.find((p) => p.partNo === c.partNo && p.manufacturer === c.manufacturer)!;
      const atSea = descentRate(WILDMAN_KG + (row.mass as number), canopyCdA(row)!, SEA_LEVEL_DENSITY);
      expect(c.rate, c.partNo).toBeCloseTo(atSea * denver.siteRateFactor, 9);
    }
    expect(denver.main.candidates.map((c) => c.partNo))
      .not.toEqual(sea.main.candidates.map((c) => c.partNo));
  });
});

/**
 * The SIZE line owes the spill hole the same debt canopyCdA does
 * (services-rest-3, 2026-09-04).
 *
 * `diameterForRate` has no vent term, so feeding it a manufacturer's Cd — which
 * is referenced to the canopy area MINUS the vent — quoted the headline against
 * the full nominal disc while the candidate list directly beneath it applied
 * 1 − (d/D)². Two conventions in one panel, and the headline was the optimistic
 * one: the number a user sews fabric to came out small.
 */
describe('the size line carries the design chute’s spill hole', () => {
  const inches = (m: number) => m * IN;
  /** The owner's case: 8.786 kg, Cd 2.2, sea level, the 18 ft/s main target. */
  const wildman = (over: Partial<ComponentNode>) =>
    ok(sizing({ tree: tube(0.3, [{ diameter: 1.0, cd: 2.2, deployEvent: 'altitude', ...over }]) }));

  it('is unchanged for an UNVENTED canopy — the fix costs the plain case nothing', () => {
    const r = wildman({});
    expect(r.main.ventFactor).toBe(1);
    expect(r.main.cd).toBe(2.2);
    expect(r.main.cdNominal).toBe(2.2);
    expect(inches(r.main.diameter)).toBeCloseTo(64.748, 3);
  });

  it('grows the main from 64.75 in to 65.78 in at the catalogue’s median 17.6 % vent', () => {
    const r = wildman({ spillHoleDiameter: 0.176 });
    expect(r.main.cdNominal).toBe(2.2);
    expect(r.main.ventFactor).toBeCloseTo(1 - 0.176 ** 2, 12);
    expect(r.main.cd).toBeCloseTo(2.2 * (1 - 0.176 ** 2), 12);
    expect(inches(r.main.diameter)).toBeCloseTo(65.775, 3);
  });

  it('grows it to 66.08 in at the catalogue’s worst 20 % vent', () => {
    const r = wildman({ spillHoleDiameter: 0.20 });
    expect(r.main.ventFactor).toBeCloseTo(0.96, 9);
    expect(inches(r.main.diameter)).toBeCloseTo(66.083, 3);
  });

  it('round-trips: the size it names really does descend at the target rate', () => {
    // The old size line did not. A 64.748 in canopy built with the same 17.6 %
    // vent its Cd was measured against lands at 18.29 ft/s, not 18.
    const D = wildman({ spillHoleDiameter: 0.176 }).main.diameter;
    const cdA = 2.2 * (1 - 0.176 ** 2) * Math.PI * D * D / 4;
    expect(descentRate(WILDMAN_KG, cdA, SEA_LEVEL_DENSITY)).toBeCloseTo(MAIN_BAND.target, 9);

    const old = diameterForRate(WILDMAN_KG, 2.2, SEA_LEVEL_DENSITY, MAIN_BAND.target);
    const oldCdA = 2.2 * (1 - 0.176 ** 2) * Math.PI * old * old / 4;
    expect(fps(descentRate(WILDMAN_KG, oldCdA, SEA_LEVEL_DENSITY))).toBeCloseTo(18.285, 3);
  });

  it('agrees with the candidate list — one convention, not two', () => {
    // A catalogue row whose Cd and vent are exactly the ones the chute states:
    // the size line's diameter and canopyCdA's must produce the same rate.
    const r = wildman({ spillHoleDiameter: 0.176 });
    const asRow = {
      kind: 'Parachute', manufacturer: 'X', partNo: 'Y', description: '',
      diameter: r.main.diameter, dragCoefficient: 2.2,
      spillHoleDiameter: 0.176 * (r.main.diameter / 1.0),
    } as unknown as Preset;
    expect(descentRate(WILDMAN_KG, canopyCdA(asRow)!, SEA_LEVEL_DENSITY))
      .toBeCloseTo(MAIN_BAND.target, 9);
  });

  it('takes the vent from the SAME chute the Cd came from, borrowed or not', () => {
    // One chute in the design: the drogue slot borrows the main's Cd, and must
    // borrow the main's hole with it rather than quoting a bare 2.2.
    const r = wildman({ spillHoleDiameter: 0.176 });
    expect(r.drogue.cdSource).toBe('the design’s other chute');
    expect(r.drogue.cdNominal).toBe(2.2);
    expect(r.drogue.ventFactor).toBeCloseTo(1 - 0.176 ** 2, 12);
  });

  it('leaves the kernel’s 0.8 default unvented — it is not a maker’s figure', () => {
    const r = ok(sizing({ tree: tube(0.3) }));
    expect(r.main.cdSource).toBe('default');
    expect(r.main.ventFactor).toBe(1);
    expect(r.main.cd).toBe(DEFAULT_CANOPY_CD);
    expect(Math.round(inches(r.main.diameter))).toBe(107);
  });

  it('clamps a vent wider than the canopy exactly as engineTree does', () => {
    // min(hole, 0.95 D): the same guard, so a nonsense entry cannot make the
    // size line and the flown coefficient disagree.
    const r = wildman({ spillHoleDiameter: 5 });
    expect(r.main.ventFactor).toBeCloseTo(1 - 0.95 ** 2, 12);
    expect(Number.isFinite(r.main.diameter)).toBe(true);
  });

  it('vents a canopy with no usable diameter against the 0.3 m it flies, never dividing by zero', () => {
    // It read ventFactor 1 here — the vent ignored — while engineTree vented
    // the same chute against its 0.3 m fallback (review of audit row 522).
    for (const diameter of [undefined, NaN, Infinity]) {
      const r = ok(sizing({
        tree: tube(0.3, [{ cd: 2.2, spillHoleDiameter: 0.1, deployEvent: 'altitude', diameter }]),
      }));
      expect(r.main.ventFactor, String(diameter)).toBeCloseTo(1 - (0.1 / 0.3) ** 2, 12);
      expect(Number.isFinite(r.main.diameter), String(diameter)).toBe(true);
    }
    // A diameter stated as 0 or less is still no vent, as in engineTree.
    for (const diameter of [0, -0.6]) {
      const r = ok(sizing({
        tree: tube(0.3, [{ cd: 2.2, spillHoleDiameter: 0.1, deployEvent: 'altitude', diameter }]),
      }));
      expect(r.main.ventFactor, String(diameter)).toBe(1);
    }
  });

  it('quotes the Cd engineTree flies, whatever the diameter (review of audit row 522)', () => {
    // One convention: the same ventLimit, clamp and guard. What split them was
    // a diameter with no usable number — absent, NaN or infinite.
    for (const diameter of [0.3, 1.0, 0.05, undefined, NaN, Infinity, -Infinity, 0, -0.6]) {
      const tree = tube(0.3, [{ cd: 1.5, spillHoleDiameter: 0.1, deployEvent: 'altitude', diameter }]);
      const flown = engineTree(tree).components[0]!.children![0]!.children![0]!['cd'] as number;
      expect(ok(sizing({ tree })).main.cd, String(diameter)).toBeCloseTo(flown, 12);
    }
  });
});

it.each([[0.1, 0.03], [0.03, 0.1]])('S7b-4: filters drogue candidates against their own bay (%s m main, %s m drogue)', (mainBore, drogueBore) => {
  const drogue = { type: 'parachute', id: 'drogue', diameter: 0.5, deployEvent: 'apogee' } as ComponentNode;
  const t = tube(mainBore, [{ id: 'main', diameter: 1, deployEvent: 'altitude' }]);
  t.components[0]!.children![0]!.children!.push({ type: 'innertube', id: 'bay', outerRadius: drogueBore / 2 + 0.001,
    thickness: 0.001, children: [drogue] } as ComponentNode);
  const preset = { kind: 'Parachute', manufacturer: 'Test', partNo: 'D', description: 'Test drogue',
    diameter: diameterForRate(WILDMAN_KG, 1, SEA_LEVEL_DENSITY, DROGUE_BAND.target),
    dragCoefficient: 1, packedDiameter: 0.04 } as Preset;
  const r = ok(sizing({ tree: t, presets: [preset] }));
  expect(r.main.boreM).toBeCloseTo(mainBore, 9);
  expect.soft(r.drogue.boreM).toBeCloseTo(drogueBore, 9);
  expect(r.drogue.inBand).toBe(1);
  expect.soft(r.drogue.excludedForFit).toBe(drogueBore < 0.04 ? 1 : 0);
  expect(r.drogue.candidates.map((c) => c.fit)).toEqual(drogueBore < 0.04 ? [] : ['unverified']);
});

it.each(['nosecone', 'transition'])('S7bg-7: uses the %s cavity for a directly contained chute', (type) => {
  const chute = { type: 'parachute', id: 'chute', diameter: 1 } as ComponentNode;
  const t = tube(0.1);
  const parent = { type, id: 'cavity', length: 0.3, foreRadius: 0.01, aftRadius: 0.02, thickness: 0.002, children: [chute] } as ComponentNode;
  t.components[0]!.children!.unshift(parent);
  expect.soft(recoveryBayBore(t, chute)).toBeCloseTo(0.036, 9);
  const preset = { kind: 'Parachute', manufacturer: 'Test', partNo: 'M', description: 'Test main',
    diameter: diameterForRate(WILDMAN_KG, 1, SEA_LEVEL_DENSITY, MAIN_BAND.target),
    dragCoefficient: 1, packedLength: 0.05, packedDiameter: 0.04 } as Preset;
  const advice = ok(sizing({ tree: t, presets: [preset] })).main;
  expect(advice.inBand).toBe(1);
  expect(advice.excludedForFit).toBe(1);
  expect(advice.candidates).toEqual([]);
  const prefix = type === 'nosecone' ? 'shoulder' : 'aftShoulder';
  Object.assign(parent, { [prefix + 'Radius']: 0.018, [prefix + 'Length']: 0.02, [prefix + 'Thickness']: 0.001 });
  expect(recoveryBayBore(t, chute)).toBeCloseTo(0.034, 9);
  parent['filled'] = true;
  expect(recoveryBayBore(t, chute)).toBeNull();
});

it.each(['nosecone', 'transition'])('ROUND2 S7bg-7: clamps the %s shoulder and checks both openings', (type) => {
  const chute = { type: 'parachute', id: 'chute', diameter: 1 } as ComponentNode;
  const t = tube(0.1);
  const prefix = type === 'nosecone' ? 'shoulder' : 'aftShoulder';
  const parent = { type, id: 'cavity', length: 0.3, foreRadius: 0.01, aftRadius: 0.02, thickness: 0.001, children: [chute],
    [prefix + 'Radius']: 0.04, [prefix + 'Length']: 0.02, [prefix + 'Thickness']: 0.001 } as ComponentNode;
  t.components[0]!.children!.unshift(parent);
  expect.soft(recoveryBayBore(t, chute)).toBeCloseTo(0.038, 9);
  const preset = { kind: 'Parachute', manufacturer: 'Test', partNo: 'M', description: 'Test main',
    diameter: diameterForRate(WILDMAN_KG, 1, SEA_LEVEL_DENSITY, MAIN_BAND.target),
    dragCoefficient: 1, packedLength: 0.05, packedDiameter: 0.05 } as Preset;
  const advice = ok(sizing({ tree: t, presets: [preset] })).main;
  expect(advice.inBand).toBe(1);
  expect.soft(advice.excludedForFit).toBe(1);
  expect.soft(advice.candidates).toEqual([]);
  parent[prefix + 'Thickness'] = 0.006;
  expect.soft(recoveryBayBore(t, chute)).toBeCloseTo(0.028, 9);
  parent[prefix + 'Thickness'] = 0.001;
  parent['thickness'] = 0.005;
  expect.soft(recoveryBayBore(t, chute)).toBeCloseTo(0.038, 9); // J4: the mouth is the shoulder bore.
  parent[prefix + 'Thickness'] = 0.05;
  expect.soft(recoveryBayBore(t, chute)).toBe(type === 'transition' ? 0.01 : null);
  parent[prefix + 'Thickness'] = 0.001;
  parent[prefix + 'Capped'] = true;
  expect.soft(recoveryBayBore(t, chute)).toBe(type === 'transition' ? 0.01 : null);
  parent[prefix + 'Capped'] = false;
  parent['filled'] = true;
  expect.soft(recoveryBayBore(t, chute)).toBeNull();
  parent['filled'] = false;
  parent['aftRadius'] = 0;
  expect(recoveryBayBore(t, chute)).toBe(type === 'transition' ? 0.01 : null);
});

it('ROUND2 S7bg-7: uses the shoulder alone when a transition aft radius is automatic', () => {
  const chute = { type: 'parachute', id: 'chute' } as ComponentNode;
  const parent = { type: 'transition', id: 'cavity', children: [chute], aftShoulderRadius: 0.02,
    aftShoulderLength: 0.02, aftShoulderThickness: 0.001 } as ComponentNode;
  const t = tube(0.1);
  t.components[0]!.children!.unshift(parent);
  expect(recoveryBayBore(t, chute)).toBeCloseTo(0.038, 9);
  parent['aftShoulderLength'] = 0;
  expect(recoveryBayBore(t, chute)).toBeNull();
});


describe('K5 packed bay fit', () => {
  const preset = (over: Partial<Preset> = {}): Preset => ({ kind: 'Parachute', manufacturer: 'Test', partNo: 'M',
    description: 'Main', diameter: diameterForRate(WILDMAN_KG, 1, SEA_LEVEL_DENSITY, MAIN_BAND.target),
    dragCoefficient: 1, packedDiameter: 0.04, packedLength: 0.1, ...over });
  const setup = () => {
    const tree = tube(0.1, [{ position: { method: 'top', offset: 0.02 } }]);
    const bay = tree.components[0]!.children![0]!;
    return { tree, bay, chute: bay.children![0]! };
  };
  it.each([0.095, 0.097])('Dec21:S7b-b2 keeps a %s m bundle for an assumed wall', packedDiameter => {
    const { tree, bay, chute } = setup();
    Object.assign(bay, { outerRadius: 0.05, thickness: 0.002, boreAssumed: true });
    expect(recoveryFit(tree, chute, preset({ packedDiameter }))).toMatchObject({ fits: true, known: false });
    bay['boreAssumed'] = false;
    expect(recoveryFit(tree, chute, preset({ packedDiameter }))).toMatchObject({ fits: packedDiameter < 0.096, known: true });
  });
  it.each([[0.0508, 2], [0.0665, 4]])('Dec21:S7b-b2 ranks catalogue canopies for a %s m assumed tube at %s kg', (outside, mass) => {
    const { tree, bay } = setup();
    Object.assign(bay, { outerRadius: outside / 2, thickness: 0.002, boreAssumed: true });
    const { main } = ok(sizing({ tree, recovery: { state: 'ok', mass, multiStage: false } }));
    const published = main.candidates.filter(candidate => candidate.packedDiameter !== null);
    expect(published.length).toBeGreaterThan(0);
    expect.soft(published.every(candidate => candidate.packedDiameter! <= outside && candidate.fit === 'unverified')).toBe(true);
    const withinEstimate = published.map(candidate => candidate.packedDiameter! <= outside - 0.004);
    expect(withinEstimate).toEqual([...withinEstimate].sort((a, b) => Number(b) - Number(a)));
    if (outside === 0.0508) expect(published.map(candidate => candidate.partNo)).toContain('LP-036');
  });
  it('Dec21:S7b-b2 lists estimated-bore matches before closer rates with wider bundles', () => {
    const { tree, bay } = setup();
    Object.assign(bay, { outerRadius: 0.05, thickness: 0.002, boreAssumed: true });
    const presets = [
      preset({ partNo: 'A', packedDiameter: 0.098 }),
      preset({ partNo: 'B', packedDiameter: 0.095, diameter: numOpt(preset(), 'diameter')! * 0.99 }),
      preset({ partNo: 'C', packedDiameter: 0.101 }),
    ];
    const { main } = ok(sizing({ tree, presets }));
    expect(main.candidates.map(candidate => [candidate.partNo, candidate.fit])).toEqual([['B', 'unverified'], ['A', 'unverified']]);
  });

  it.each(['bulkhead', 'innertube'] as const)('Dec21:S7b-b4 checks removal with a front bulkhead and aft %s', type => {
    const { tree, bay, chute } = setup();
    bay.children!.push({ type: 'bulkhead', id: 'front', length: 0.02, position: { method: 'top', offset: 0 } },
      { type, id: 'back', length: 0.02, position: { method: 'bottom', offset: 0 } });
    expect(recoveryFit(tree, chute, preset())).toMatchObject({
      fits: true, known: false, reason: expect.stringContaining('which part comes out'),
    });
    bay.children!.pop();
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: true });
  });
  it('Dec21:S7b-b4 checks entry past an open shoulder for each bundle', () => {
    const { tree, bay, chute } = setup();
    Object.assign(bay, { outerRadius: 0.05, thickness: 0.002, length: 0.5 });
    tree.components[0]!.children!.unshift({
      type: 'nosecone', id: 'nose', length: 0.15, aftRadius: 0.05, thickness: 0.002,
      shoulderLength: 0.04, shoulderRadius: 0.027, shoulderThickness: 0.002,
    });
    bay.children!.push({ type: 'bulkhead', id: 'front', length: 0.02, position: { method: 'top', offset: 0.06 } },
      { type: 'innertube', id: 'back', motorMount: true, length: 0.02, position: { method: 'bottom', offset: 0 } });
    for (const [packedDiameter, packedLength] of [[0.05, 0.4], [0.094, 0.15]]) {
      expect.soft(recoveryFit(tree, chute, preset({ packedDiameter, packedLength }))).toMatchObject({
        fits: true, known: false, reason: expect.stringContaining('which part comes out'),
      });
    }
    expect(recoveryFit(tree, chute, preset({ packedDiameter: 0.05, packedLength: 0.05 })))
      .toMatchObject({ fits: true, known: true });
    // With the front bulkhead out, the nose comes off and the tube is open at its full bore,
    // whatever the shoulder's opening is and whether or not its wall is known.
    bay.children!.splice(1, 1);
    const wide = preset({ packedDiameter: 0.094, packedLength: 0.15 });
    expect(recoveryFit(tree, chute, wide)).toMatchObject({ fits: true, known: true });
    delete tree.components[0]!.children![0]!['shoulderThickness'];
    expect(recoveryFit(tree, chute, wide)).toMatchObject({ fits: true, known: true });
  });
  it.each(['tubecoupler', 'centeringring'] as const)('Dec21:S7b-b4 checks an own narrow %s with a bulkhead behind', type => {
    const { tree, bay, chute } = setup();
    bay.children!.push({ type, id: 'front', outerRadius: 0.05, thickness: 0.025, innerRadius: 0.025,
      length: 0.02, position: { method: 'top', offset: 0 } },
    { type: 'bulkhead', id: 'aft', length: 0.02, position: { method: 'bottom', offset: 0 } });
    expect(recoveryFit(tree, chute, preset({ packedDiameter: 0.07 }))).toMatchObject({
      fits: true, known: false, reason: expect.stringContaining('which part comes out'),
    });
    expect(recoveryFit(tree, chute, preset({ packedDiameter: 0.05 }))).toMatchObject({ fits: true, known: true });
  });
  it('Dec21:S7b-b2 keeps the variant with a published size that fits the estimate', () => {
    const { tree, bay } = setup();
    Object.assign(bay, { outerRadius: 0.05, thickness: 0.002, boreAssumed: true });
    const variants = [preset({ partNo: 'V-1', mass: 0.2 }), preset({ partNo: 'V-2', mass: 0.1, packedDiameter: undefined, packedLength: undefined })];
    for (const presets of [variants, [...variants].reverse()]) {
      expect(ok(sizing({ tree, presets })).main.candidates.map(candidate => candidate.partNo)).toEqual(['V-1']);
    }
  });
  it.each(['fore', 'aft'])('J4 r2 S7b-b2 uses a known %s entrance without crossing the unknown opposite shoulder', side => {
    const { tree, chute } = setup();
    const bay: ComponentNode = { type: 'transition', id: 'cavity', length: 0.3, shape: 'conical',
      foreRadius: 0.05, aftRadius: 0.05, thickness: 0.002,
      foreShoulderRadius: 0.048, aftShoulderRadius: 0.048, foreShoulderLength: 0.05, aftShoulderLength: 0.05,
      [side + 'ShoulderThickness']: 0.001, children: [chute] };
    tree.components[0]!.children = [bay];
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: true });
    delete bay[side + 'ShoulderThickness'];
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: false });
  });
  it.each(['nosecone', 'transition', 'tailcone'])('J4 r2 S7b-b2 verifies spans clear of an unknown %s shoulder', type => {
    const { tree, bay, chute } = setup();
    bay['length'] = 0.2;
    const prefix = type === 'transition' ? 'aftShoulder' : 'shoulder';
    const adjacent: ComponentNode = { type: type === 'transition' ? 'transition' : 'nosecone', id: 'adjacent',
      length: 0.1, foreRadius: 0.05, aftRadius: 0.05, flipped: type === 'tailcone',
      [prefix + 'Radius']: 0.048, [prefix + 'Length']: 0.05 };
    if (type === 'tailcone') tree.components[0]!.children!.push(adjacent);
    else tree.components[0]!.children!.unshift(adjacent);
    for (const wall of [undefined, 0]) {
      adjacent[prefix + 'Thickness'] = wall;
      expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: true });
      // A bundle that must cross that same opening still needs measurement.
      adjacent[prefix + 'Length'] = 0.2;
      expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: false });
      adjacent[prefix + 'Length'] = 0.05;
    }
  });
  it.each(['empty', 'stage', 'podset'])('ROUND-F3 tries all body bays for a %s slot', (placement) => {
    const { tree, bay, chute } = setup();
    bay['length'] = 0.12;
    bay.children = [];
    const aft: ComponentNode = { type: 'bodytube', id: 'aft', length: 0.8, outerRadius: 0.051,
      thickness: 0.001, children: [{ type: 'innertube', id: 'motor', length: 0.2,
        position: { method: 'bottom', offset: 0 } }] };
    tree.components[0]!.children = [{ type: 'nosecone', id: 'nose', length: 0.2, aftRadius: 0.051,
      shoulderRadius: 0.049, shoulderLength: 0.04, shoulderCapped: true }, bay, aft];
    if (placement === 'stage') tree.components[0]!.children!.push(chute);
    if (placement === 'podset') tree.components[0]!.children!.push({ type: 'podset', id: 'pod', children: [chute] });
    const device = placement === 'empty' ? null : chute;
    const bundle = preset({ packedDiameter: 0.05, packedLength: 0.3,
      diameter: diameterForRate(WILDMAN_KG, 1, SEA_LEVEL_DENSITY, DROGUE_BAND.target) });
    expect(recoveryFit(tree, device, bundle)).toMatchObject({ fits: true, known: true });
    expect(recoveryFit(tree, device, { ...bundle, packedLength: 0.9 }))
      .toMatchObject({ fits: false, known: true, reason: 'The packed length exceeds the bay length.' });
    if (placement === 'empty') {
      // A single main leaves the drogue slot empty, but it can use the aft tube.
      aft.children!.push(chute);
      const drogue = ok(sizing({ tree, presets: [bundle] })).drogue;
      expect(drogue.inBand).toBe(1);
      expect(drogue.excludedForFit).toBe(0);
      expect(drogue.candidates.map((c) => c.fit)).toEqual(['fits']);
    }
  });
  it('ROUND-F3 prefers a known fit, then uncertainty, then the widest exclusion', () => {
    const { tree, bay } = setup();
    bay['length'] = 0.05;
    const other: ComponentNode = { type: 'bodytube', id: 'other', length: 0.3, outerRadius: 0.026,
      thickness: 0.001 };
    tree.components[0]!.children!.push(other);
    const bundle = preset({ packedDiameter: 0.06 });
    expect(recoveryFit(tree, null, bundle).reason).toBe('The packed length exceeds the bay length.');
    other['outerRadius'] = 0.051;
    other.children = [{ type: 'transition', id: 'unknown', length: 0.3,
      position: { method: 'top', offset: 0 }, children: [
        { type: 'tubecoupler', id: 'automatic-coupler', length: 0.3,
          position: { method: 'top', offset: 0 } },
      ] }];
    expect(recoveryFit(tree, null, bundle)).toMatchObject({ fits: true, known: false });
    tree.components[0]!.children!.push({ type: 'bodytube', id: 'clear', length: 0.3,
      outerRadius: 0.051, thickness: 0.001 });
    expect(recoveryFit(tree, null, bundle)).toMatchObject({ fits: true, known: true });
  });
  it('ROUND-F3 keeps empty-slot candidates within eligible scoped tubes', () => {
    const { tree, bay } = setup();
    bay['length'] = 0.05;
    const candidate = (id: string): ComponentNode => ({ type: 'bodytube', id, length: 0.5,
      outerRadius: 0.051, thickness: 0.001 });
    tree.components[0]!.children!.push({ ...candidate('solid'), filled: true },
      { ...candidate('zero'), thickness: 0.051 },
      { type: 'parallelstage', id: 'parallel', separationEvent: 'burnout', children: [candidate('parallel-tube')] });
    tree.components.push({ type: 'stage', id: 'booster', children: [candidate('booster-tube')] });
    expect(recoveryFit(tree, null, preset(), [tree.components[0]!])).toMatchObject({ fits: false, known: true });
  });
  it.each<ComponentType>(['nosecone', 'transition'])('ROUND-F3 keeps a booster bundle out of the sustainer %s cavity', (type) => {
    const { tree, bay, chute } = setup();
    bay['length'] = 0.08;
    const prefix = type === 'nosecone' ? 'shoulder' : 'aftShoulder';
    const forward: ComponentNode = { type, id: 'forward', length: 0.2, aftRadius: 0.05, foreRadius: 0.01,
      thickness: 0.002, shape: 'conical', [prefix + 'Radius']: 0.048,
      [prefix + 'Thickness']: 0.001, [prefix + 'Length']: 0.04 };
    tree.components[0]!.children = [forward];
    const booster: ComponentNode = { type: 'stage', id: 'booster', children: [bay] };
    tree.components.push(booster);
    const bundle = preset({ packedLength: 0.14 });
    expect(recoveryFit(tree, chute, bundle, [booster])).toMatchObject({ fits: false, known: true });
    booster.children!.unshift(forward);
    tree.components[0]!.children = [];
    expect(recoveryFit(tree, chute, bundle, [booster])).toMatchObject({ fits: true, known: true });
  });
  it.each<ComponentType>(['nosecone', 'transition'])('J4 S7b-b2 gives absent and zero %s shoulder walls the same unverified fit', (type) => {
    const { tree, bay, chute } = setup();
    bay['length'] = 0.08;
    const prefix = type === 'nosecone' ? 'shoulder' : 'aftShoulder';
    const forward: ComponentNode = { type, id: 'forward', length: 0.4, aftRadius: 0.051, foreRadius: 0.051,
      thickness: 0.006, shape: 'conical', [prefix + 'Radius']: 0.025, [prefix + 'Length']: 0.08 };
    tree.components[0]!.children!.unshift(forward);
    const bundle = preset({ packedDiameter: 0.04, packedLength: 0.1 });
    expect(recoveryFit(tree, chute, bundle)).toMatchObject({ fits: true, known: false });
    forward[prefix + 'Thickness'] = 0;
    expect(recoveryFit(tree, chute, bundle)).toMatchObject({ fits: true, known: false });
    delete forward[prefix + 'Thickness'];
    // A bundle wholly within the body still crosses the full-length shoulder.
    expect(recoveryFit(tree, chute, { ...bundle, packedLength: 0.04 })).toMatchObject({ fits: true, known: false });
    forward.children = [chute];
    bay.children = [];
    forward['foreShoulderRadius'] = 0.025;
    forward['foreShoulderLength'] = 0.08;
    expect(recoveryBayBore(tree, chute)).toBeNull();
    expect(recoveryFit(tree, chute, bundle)).toMatchObject({ fits: true, known: false });
    forward[prefix + 'Thickness'] = 0;
    expect(recoveryFit(tree, chute, bundle)).toMatchObject({ fits: true, known: false });
  });
  it.each<ComponentType>(['podset', 'parallelstage'])('ROUND-F2 ignores a %s motor mount outside the core bay', (type) => {
    const { tree, bay, chute } = setup();
    bay['length'] = 0.4;
    bay.children!.push({ type, id: 'pods', instanceCount: 2, radiusOffset: 0.08, separationEvent: 'never',
      position: { method: 'top', offset: 0 }, children: [
        { type: 'bodytube', id: 'pod', length: 0.4, outerRadius: 0.03, children: [
          { type: 'innertube', id: 'motor', length: 0.4, outerRadius: 0.02 },
        ] },
      ] });
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: true });
  });
  it('ROUND-F2 ignores an open pod nose shoulder beside the core bay', () => {
    const { tree, bay, chute } = setup();
    bay['length'] = 0.4;
    bay.children!.push({ type: 'podset', id: 'pods', instanceCount: 2, radiusOffset: 0.08,
      position: { method: 'top', offset: 0 }, children: [
      { type: 'nosecone', id: 'pod-nose', length: 0.01, aftRadius: 0.02,
        shoulderRadius: 0.015, shoulderLength: 0.4, shoulderCapped: false },
    ] });
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: true });
  });
  it.each<ComponentType>(['innertube', 'tubecoupler'])('ROUND-F2 ignores rings outside a nested %s bay', (type) => {
    const { tree, bay, chute } = setup();
    bay['length'] = 0.4;
    bay.children = [{ type, id: 'payload', length: 0.4, outerRadius: 0.03, thickness: 0.001, children: [chute] },
      ...[0.1, 0.2, 0.3].map((offset): ComponentNode => ({ type: 'centeringring', id: `ring-${offset}`,
        length: 0.01, outerRadius: 0.05, innerRadius: 0.03, position: { method: 'top', offset } }))];
    expect(recoveryFit(tree, chute, preset({ packedDiameter: 0.05, packedLength: 0.12 })))
      .toMatchObject({ fits: true, known: true });
    if (!bay.children?.[0]?.children) throw new Error('Expected payload bay children');
    bay.children[0].children.push({ type: 'bulkhead', id: 'inside-payload', length: 0.4 });
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: false, known: true });
  });
  it('ROUND-F2 keeps the core and nested pods out of a pod recovery bay', () => {
    const { tree, bay, chute } = setup();
    bay['length'] = 0.4;
    const podBay: ComponentNode = { type: 'bodytube', id: 'pod', length: 0.4, outerRadius: 0.05,
      thickness: 0.001, children: [chute] };
    bay.children = [{ type: 'innertube', id: 'core-motor', length: 0.4 },
      { type: 'podset', id: 'pods', instanceCount: 2, radiusOffset: 0.08,
        position: { method: 'top', offset: 0 }, children: [podBay] }];
    podBay.children!.push({ type: 'podset', id: 'nested-pods', children: [
      { type: 'bodytube', id: 'nested-tube', length: 0.4, children: [
        { type: 'innertube', id: 'nested-motor', length: 0.4 },
      ] },
    ] });
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: true });
  });
  it.each<ComponentType>(['nosecone', 'transition'])('ROUND-F2 extends a short body bay through an open %s shoulder', (type) => {
    const { tree, bay, chute } = setup();
    bay['length'] = 0.08;
    const prefix = type === 'nosecone' ? 'shoulder' : 'aftShoulder';
    const forward: ComponentNode = { type, id: 'forward', length: 0.2, aftRadius: 0.05, foreRadius: 0.01,
      thickness: 0.002, shape: 'conical', [prefix + 'Radius']: 0.048,
      [prefix + 'Thickness']: 0.001, [prefix + 'Length']: 0.04 };
    tree.components[0]!.children!.unshift(forward);
    const bundle = preset({ packedLength: 0.14 });
    expect(recoveryFit(tree, chute, bundle)).toMatchObject({ fits: true, known: true });
    expect(recoveryFit(tree, chute, preset({ packedLength: 0.27 }))).toMatchObject({ fits: false, known: true });
    forward[prefix + 'Radius'] = 0.015;
    expect(recoveryFit(tree, chute, bundle)).toMatchObject({ fits: false, known: true });
    forward[prefix + 'Radius'] = 0.048;
    forward[prefix + 'Capped'] = true;
    expect(recoveryFit(tree, chute, bundle)).toMatchObject({ fits: false, known: true });
    forward[prefix + 'Capped'] = false;
    forward['filled'] = true;
    expect(recoveryFit(tree, chute, bundle)).toMatchObject({ fits: false, known: true });
    forward['filled'] = false;
    forward.children = [{ type: 'bulkhead', id: 'cavity-cap', length: 0.02,
      position: { method: 'bottom', offset: 0 } }];
    expect(recoveryFit(tree, chute, bundle)).not.toMatchObject({ fits: true, known: true });
    forward.children = [];
    delete forward['aftRadius'];
    const sparse = recoveryFit(tree, chute, bundle);
    expect(sparse).toMatchObject(type === 'nosecone'
      ? { fits: false, known: true } : { fits: true, known: false });
    if (type === 'nosecone') {
      forward['aftRadius'] = 0.012;
      const stated = recoveryFit(tree, chute, bundle);
      expect(sparse.reason).toBe(stated.reason);
    }
  });
  it('rejects excess packed length and volume and filters the candidate', () => {
    const { tree, bay, chute } = setup();
    bay['length'] = 0.08;
    expect(recoveryFit(tree, chute, preset()).fits).toBe(false);
    const advice = ok(sizing({ tree, presets: [preset()] })).main;
    expect(advice.excludedForFit).toBe(1);
    expect(advice.candidates).toEqual([]);
    const bulky = preset({ packedDiameter: 0.09, packedLength: 0.2 });
    // Its diameter clears, but its cylinder volume exceeds even the empty bay.
    expect(Math.PI * 0.09 ** 2 * 0.2 / 4).toBeGreaterThan(Math.PI * 0.1 ** 2 * 0.08 / 4);
    expect(recoveryFit(tree, chute, bulky).fits).toBe(false);
    bay['length'] = 0.3;
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: true });
  });
  it.each(['solid', 'zero'])('never falls back from a %s own bay to a wider tube', (kind) => {
    const { tree, bay, chute } = setup();
    if (kind === 'solid') bay['filled'] = true; else bay['thickness'] = bay['outerRadius'];
    tree.components[0]!.children!.push({ type: 'bodytube', id: 'wide', outerRadius: 0.5, length: 1 });
    expect(recoveryBayBore(tree, chute)).toBeNull();
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: false, known: true });
    expect(recoveryFit(tree, chute, preset()).reason).toMatch(/solid|no usable bore/);
  });
  it.each(['nosecone', 'transition', 'tailcone'])('checks the %s taper across the bundle length', (kind) => {
    const { tree, bay, chute } = setup();
    Object.assign(bay, { type: kind === 'transition' ? kind : 'nosecone', length: 0.3,
      aftRadius: 0.08, foreRadius: 0.01, thickness: 0.002, shape: 'conical', flipped: kind === 'tailcone' });
    chute.position = { method: kind === 'tailcone' ? 'bottom' : 'top', offset: 0 };
    expect(recoveryFit(tree, chute, preset({ packedLength: 0.3 })).fits).toBe(false);
    chute.position = { method: kind === 'tailcone' ? 'top' : 'bottom', offset: 0 };
    expect(recoveryFit(tree, chute, preset()).fits).toBe(true);
    chute.position = { method: kind === 'tailcone' ? 'bottom' : 'top', offset: 0 };
    expect(recoveryFit(tree, chute, preset()).fits).toBe(true);
  });
  it.each([undefined, 0])('does not extend a cavity through an absent shoulder (radius=%s)', (radius) => {
    const { tree, bay, chute } = setup();
    Object.assign(bay, { type: 'transition', length: 0.1, foreRadius: 0.05, aftRadius: 0.05,
      thickness: 0.002, aftShoulderLength: 0.08, aftShoulderRadius: radius });
    expect(recoveryFit(tree, chute, preset({ packedLength: 0.15, packedDiameter: 0.04 })))
      .toMatchObject({ fits: false, known: true });
  });
  it.each(['nosecone', 'transition'] as const)('ignores an absent adjacent %s shoulder even if capped', (type) => {
    const { tree, bay, chute } = setup();
    bay['length'] = 0.05;
    const prefix = type === 'nosecone' ? 'shoulder' : 'aftShoulder';
    const forward: ComponentNode = { type, id: 'nose', length: 0.1, aftRadius: 0.05,
      [prefix + 'Length']: 0.05, [prefix + 'Capped']: true };
    tree.components[0]!.children!.unshift(forward);
    for (const radius of [undefined, 0]) {
      forward[prefix + 'Radius'] = radius;
      expect(recoveryFit(tree, chute, preset({ packedLength: 0.04 })))
        .toMatchObject({ fits: true, known: true });
    }
  });
  it.each([undefined, 0])('uses the nose body bore for an absent shoulder (radius=%s)', (radius) => {
    const { tree, bay, chute } = setup();
    Object.assign(bay, { type: 'nosecone', aftRadius: 0.05, thickness: 0.002,
      length: 0.1, shoulderLength: 0.05, shoulderRadius: radius, shoulderCapped: true });
    expect(recoveryBayBore(tree, chute)).toBeCloseTo(0.096, 9);
    expect(recoveryFit(tree, chute, preset({ packedLength: 0.15 })))
      .toMatchObject({ fits: false, known: true });
  });
  it.each([undefined, 0])('uses both transition body openings for absent shoulders (radius=%s)', (radius) => {
    const { tree, bay, chute } = setup();
    Object.assign(bay, { type: 'transition', length: 0.1, foreRadius: 0.05, aftRadius: 0.05,
      thickness: 0.002, foreShoulderLength: 0.05, aftShoulderLength: 0.05,
      foreShoulderRadius: radius, aftShoulderRadius: radius,
      foreShoulderCapped: true, aftShoulderCapped: true });
    expect(recoveryBayBore(tree, chute)).toBeCloseTo(0.096, 9);
    expect(recoveryFit(tree, chute, preset({ packedLength: 0.04, packedDiameter: 0.04 })))
      .toMatchObject({ fits: true, known: true });
  });
  it.each(['nosecone', 'transition'] as const)('does not extend a body bay into a %s without a shoulder', (type) => {
    const { tree, bay, chute } = setup();
    bay['length'] = 0.08;
    const prefix = type === 'nosecone' ? 'shoulder' : 'aftShoulder';
    const forward: ComponentNode = { type, id: 'forward', length: 0.2,
      aftRadius: 0.05, foreRadius: 0.01, thickness: 0.002, shape: 'conical',
      [prefix + 'Length']: 0.04 };
    tree.components[0]!.children!.unshift(forward);
    for (const radius of [undefined, 0]) {
      forward[prefix + 'Radius'] = radius;
      expect(recoveryFit(tree, chute, preset({ packedLength: 0.14 })))
        .toMatchObject({ fits: false, known: true });
    }
  });
  it('ROUND-F enters a reducing transition through its wide fore end', () => {
    const { tree, bay, chute } = setup();
    Object.assign(bay, { type: 'transition', length: 0.3, foreRadius: 0.08, aftRadius: 0.03,
      thickness: 0.002, shape: 'conical' });
    chute.position = { method: 'bottom', offset: 0 };
    const bundle = preset({ packedDiameter: 0.06 });
    expect(recoveryFit(tree, chute, bundle)).toMatchObject({ fits: true, known: true });
    Object.assign(bay, { foreShoulderRadius: 0.078, foreShoulderLength: 0.01,
      foreShoulderThickness: 0.001, foreShoulderCapped: true });
    expect(recoveryFit(tree, chute, bundle)).toMatchObject({ fits: false, known: true });
    bay['foreShoulderCapped'] = false;
    expect(recoveryFit(tree, chute, bundle)).toMatchObject({ fits: true, known: true });
  });
  it.each(['bulkhead', 'tubecoupler'] as const)('S7b-5 rejects an otherwise free span behind a %s', type => {
    const { tree, bay, chute } = setup();
    Object.assign(bay, { type: 'transition', length: 0.3, foreRadius: 0.05, aftRadius: 0.06,
      thickness: 0.002, foreShoulderRadius: 0.048, foreShoulderLength: 0.01,
      foreShoulderThickness: 0.002, foreShoulderCapped: true });
    bay.children!.push({ type, id: 'obstruction', length: 0.01, outerRadius: 0.026, thickness: 0.003,
      position: { method: 'top', offset: 0.23 } });
    const bundle = preset({ packedLength: 0.1, packedDiameter: 0.06 });
    expect(recoveryFit(tree, chute, bundle)).toMatchObject({ fits: false, known: true });
    bay['foreShoulderCapped'] = false;
    expect(recoveryFit(tree, chute, bundle)).toMatchObject({ fits: true, known: true });
  });
  it('S7b-5 leaves an open nose shoulder obstructed by the adjoining tube unverified', () => {
    const { tree, bay, chute } = setup();
    Object.assign(bay, { type: 'nosecone', shape: 'conical', length: 0.25, aftRadius: 0.05,
      thickness: 0.002, shoulderRadius: 0.048, shoulderLength: 0.05, shoulderThickness: 0.001 });
    const adjoining: ComponentNode = { type: 'bodytube', id: 'adjoining', length: 0.2, outerRadius: 0.05,
      children: [{ type: 'bulkhead', id: 'adjacent-cap', length: 0.01, position: { method: 'top', offset: 0.04 } }] };
    tree.components[0]!.children!.push(adjoining);
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: false, reason: expect.stringContaining('adjacent bay') });
    adjoining.children = [];
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: true });
  });
  it.each(['transition', 'nosecone'] as const)('S7b-5 r3 rejects a pack too large for the %s despite an adjacent obstruction', type => {
    const { tree, bay, chute } = setup();
    const prefix = type === 'nosecone' ? 'shoulder' : 'aftShoulder';
    Object.assign(bay, { type, shape: 'conical', length: 0.3, foreRadius: 0.03, aftRadius: 0.03, thickness: 0.002,
      [prefix + 'Radius']: 0.028, [prefix + 'Length']: 0.05, [prefix + 'Thickness']: 0.001 });
    tree.components[0]!.children!.push({ type: 'bodytube', id: 'adjoining', length: 0.2, outerRadius: 0.03,
      children: [{ type: 'bulkhead', id: 'adjacent-cap', length: 0.01, position: { method: 'top', offset: 0.04 } }] });
    const bundle = type === 'transition' ? preset({ packedDiameter: 0.1 }) : preset({ packedDiameter: 0.05, packedLength: 0.2 });
    expect(recoveryFit(tree, chute, bundle)).toMatchObject({ fits: false, known: true });
  });
  it('S7b-5 r3 rejects a borrowed span blocked by a fixed bulkhead even with an adjacent intrusion', () => {
    const { tree, bay, chute } = setup();
    Object.assign(bay, { length: 0.03, outerRadius: 0.05 });
    const forward: ComponentNode = { type: 'nosecone', id: 'forward', length: 0.3, aftRadius: 0.05,
      shape: 'conical', thickness: 0.002, shoulderLength: 0.02, shoulderRadius: 0.048, shoulderThickness: 0.001,
      children: [{ type: 'bulkhead', id: 'fixed-cap', length: 0.01, position: { method: 'top', offset: 0.25 } }] };
    tree.components[0]!.children!.unshift(forward);
    tree.components[0]!.children!.push({ type: 'bodytube', id: 'aft', length: 0.2, outerRadius: 0.05,
      children: [{ type: 'bulkhead', id: 'adjacent-cap', length: 0.01, position: { method: 'top', offset: -0.02 } }] });
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: false, known: true });
    forward.children = [];
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: false, reason: expect.stringContaining('adjacent bay') });
  });
  it('S7b-5 r3 checks access to a body-tube span wholly inside an adjoining shoulder', () => {
    const { tree, bay, chute } = setup();
    Object.assign(bay, { length: 0.065, outerRadius: 0.05 });
    const nose: ComponentNode = { type: 'nosecone', id: 'forward', length: 0.3, aftRadius: 0.05,
      shape: 'conical', thickness: 0.002, shoulderLength: 0.06, shoulderRadius: 0.048, shoulderThickness: 0.001,
      children: [{ type: 'bulkhead', id: 'fixed-cap', length: 0.01, position: { method: 'top', offset: 0.345 } }] };
    tree.components[0]!.children!.unshift(nose);
    const bundle = preset({ packedLength: 0.04 });
    expect(recoveryFit(tree, chute, bundle)).toMatchObject({ fits: false, known: true });
    nose.children = [];
    expect(recoveryFit(tree, chute, bundle)).toMatchObject({ fits: true, known: true });
  });
  it.each(['transition', 'nosecone'] as const)('S7b-5 rejects a body-tube span borrowed past a fixed %s bulkhead', type => {
    const { tree, bay, chute } = setup();
    Object.assign(bay, { length: 0.03, outerRadius: 0.05 });
    const prefix = type === 'nosecone' ? 'shoulder' : 'aftShoulder';
    const forward: ComponentNode = { type, id: 'forward', length: 0.3, aftRadius: 0.05, foreRadius: 0.05,
      shape: 'conical', thickness: 0.002, foreShoulderLength: 0.02, foreShoulderRadius: 0.048,
      foreShoulderThickness: 0.001, foreShoulderCapped: true,
      [prefix + 'Length']: 0.02, [prefix + 'Radius']: 0.048, [prefix + 'Thickness']: 0.001,
      children: [{ type: 'bulkhead', id: 'fixed-cap', length: 0.01, position: { method: 'top', offset: 0.25 } }] };
    tree.components[0]!.children!.unshift(forward);
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: false, known: true });
    forward.children = [];
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: true });
  });
  it('ROUND-F enters an expanding transition through its wide aft shoulder', () => {
    const { tree, bay, chute } = setup();
    Object.assign(bay, { type: 'transition', length: 0.3, foreRadius: 0.03, aftRadius: 0.08,
      thickness: 0.002, shape: 'conical', foreShoulderRadius: 0.027, foreShoulderLength: 0.01,
      foreShoulderThickness: 0.001, aftShoulderRadius: 0.078, aftShoulderLength: 0.01, aftShoulderThickness: 0.001 });
    const bundle = preset({ packedDiameter: 0.08, packedLength: 0.05 });
    expect(recoveryFit(tree, chute, bundle)).toMatchObject({ fits: true, known: true });
    bay['aftShoulderCapped'] = true;
    expect(recoveryFit(tree, chute, bundle)).toMatchObject({ fits: false, known: true });
  });
  it('ROUND-F rejects a clearing transition span unreachable through either shoulder', () => {
    const { tree, bay, chute } = setup();
    Object.assign(bay, { type: 'transition', length: 0.3, foreRadius: 0.08, aftRadius: 0.03,
      thickness: 0.002, shape: 'conical', foreShoulderRadius: 0.025, foreShoulderLength: 0.01 });
    expect(recoveryFit(tree, chute, preset({ packedDiameter: 0.06 }))).toMatchObject({ fits: false, known: true });
    // Even a very wide shoulder cannot provide access past a narrower body opening.
    bay['foreShoulderRadius'] = 0.2;
    expect(recoveryFit(tree, chute, preset({ packedDiameter: 0.17, packedLength: 0.005 })))
      .toMatchObject({ fits: false, known: true });
  });
  it.each(['foreRadius', 'aftRadius', 'foreShoulderRadius', 'aftShoulderRadius'])(
    'ROUND-F distinguishes automatic transition ends from absent shoulders (%s)', (field) => {
      const { tree, bay, chute } = setup();
      Object.assign(bay, { type: 'transition', length: 0.3, foreRadius: 0.08, aftRadius: 0.08,
        foreShoulderLength: 0.01, aftShoulderLength: 0.01, foreShoulderRadius: 0.075, aftShoulderRadius: 0.075 });
      delete bay[field];
      expect(recoveryFit(tree, chute, preset())).toMatchObject({
        fits: true, known: field.endsWith('ShoulderRadius'), // An absent shoulder leaves a known body entrance.
      });
    },
  );
  it('ROUND-F counts a booster coupler bulkhead intruding into the sustainer bay', () => {
    const { tree, bay, chute } = setup();
    bay['length'] = 0.12;
    const coupler: ComponentNode = { type: 'tubecoupler', id: 'interstage', length: 0.15,
      outerRadius: 0.05, thickness: 0.001, position: { method: 'top', offset: -0.1 }, children: [
        { type: 'bulkhead', id: 'cap', length: 0.01, position: { method: 'top', offset: 0 } },
      ] };
    tree.components.push({ type: 'stage', id: 'booster', children: [
      { type: 'bodytube', id: 'booster-tube', length: 0.3, outerRadius: 0.051, children: [coupler] },
    ] });
    const bundle = preset({ packedDiameter: 0.09, packedLength: 0.1 });
    expect(recoveryFit(tree, chute, bundle)).toMatchObject({ fits: true, known: false });
    expect(recoveryFit(tree, chute, bundle).reason).toContain('adjacent bay');
    expect(recoveryFit(tree, chute, preset({ packedDiameter: 0.09, packedLength: 0.08 })))
      .toMatchObject({ fits: true, known: true });
    coupler.children = [];
    expect(recoveryFit(tree, chute, bundle)).toMatchObject({ fits: true, known: true });
    coupler['thickness'] = 0.01;
    expect(recoveryFit(tree, chute, bundle)).toMatchObject({ fits: true, known: false });
  });
  it('ROUND-F counts a sustainer motor tube intruding into the booster bay', () => {
    const { tree, bay, chute } = setup();
    bay['length'] = 0.12;
    const booster: ComponentNode = { type: 'stage', id: 'booster', children: [bay] };
    tree.components[0]!.children = [{ type: 'bodytube', id: 'sustainer-tube', length: 0.3, outerRadius: 0.051,
      children: [{ type: 'innertube', id: 'mount', length: 0.2, outerRadius: 0.025,
        position: { method: 'bottom', offset: 0.1 } }] }];
    tree.components.push(booster);
    const bundle = preset({ packedDiameter: 0.09, packedLength: 0.1 });
    expect(recoveryFit(tree, chute, bundle, [booster])).toMatchObject({ fits: true, known: false });
    expect(recoveryFit(tree, chute, bundle, [booster]).reason).toContain('adjacent bay');
    tree.components[0]!.children![0]!.children = [];
    expect(recoveryFit(tree, chute, bundle, [booster])).toMatchObject({ fits: true, known: true });
  });
  it('ROUND2 finds free spans around rigid internals and rejects a full bay', () => {
    const { tree, bay, chute } = setup();
    bay.children!.push({ type: 'bulkhead', id: 'bulk', length: 0.01, position: { method: 'top', offset: 0.06 } });
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: true });
    expect(recoveryFit(tree, chute, preset()).reason).toContain('modelled position overlaps');
    chute.position = { method: 'top', offset: 0.1 };
    expect(recoveryFit(tree, chute, preset()).fits).toBe(true);
    tree.components[0]!.children!.unshift({ type: 'nosecone', id: 'nose', shoulderLength: 0.15 });
    expect(recoveryFit(tree, chute, preset()).fits).toBe(true);
    bay.children!.push({ type: 'innertube', id: 'full', length: 1, position: { method: 'top', offset: 0 } });
    expect(recoveryFit(tree, chute, preset()).fits).toBe(false);
  });

  it('ROUND2 moves a TOP zero chute behind a 50 mm nose shoulder', () => {
    const { tree, chute } = setup();
    chute.position = { method: 'top', offset: 0 };
    tree.components[0]!.children!.unshift({ type: 'nosecone', id: 'nose', length: 0.2,
      aftRadius: 0.05, shoulderRadius: 0.048, shoulderLength: 0.05, shoulderCapped: true });
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: true });
    expect(recoveryFit(tree, chute, preset()).reason).toContain('modelled position overlaps');
  });

  it.each(['shockcord', 'streamer', 'parachute', 'masscomponent'] as const)('ROUND3 names %s without changing the fit verdict', (type) => {
    const { tree, bay, chute } = setup();
    chute.position = { method: 'top', offset: 0 };
    bay.children!.push({ type, id: 'soft', name: 'Shared item', packedLength: 1, packedDiameter: 0.1, length: 1,
      position: { method: 'top', offset: 0 } });
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: true,
      packingNote: 'Allow room for Shared item sharing this bay.' });
  });

  it('S7b-g4 displays a shared bay part name on one line with format controls visible', () => {
    const { tree, bay, chute } = setup();
    bay.children!.push({ type: 'shockcord', id: 'soft', name: 'Cord\u202e A\u200b\nB',
      position: { method: 'top', offset: 0.01 } });
    expect(recoveryFit(tree, chute, preset()).packingNote)
      .toBe('Allow room for Cord[U+202E] A[U+200B]B sharing this bay.');
  });

  it('ROUND3 fits beside an adjacent overhanging coupler and bulkhead, unverified only without free length', () => {
    const { tree, bay, chute } = setup();
    bay['length'] = 0.3;
    const coupler: ComponentNode = { type: 'tubecoupler', id: 'coupler', length: 0.2,
      position: { method: 'bottom', offset: 0.1 }, children: [
        { type: 'bulkhead', id: 'bulk', length: 0.005, position: { method: 'bottom', offset: 0 } },
      ] };
    tree.components[0]!.children!.unshift({ type: 'bodytube', id: 'forward', length: 0.3,
      outerRadius: 0.051, thickness: 0.001, children: [coupler] });
    expect(recoveryFit(tree, chute, preset({ packedDiameter: 0.09 }))).toMatchObject({ fits: true, known: true });
    // With only 80 mm behind the obstruction, a 100 mm bundle cannot fit.
    bay['length'] = 0.18;
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: false });
    expect(recoveryFit(tree, chute, preset()).reason).toContain('adjacent bay');
    tree.components[0]!.children![0]!.children = [];
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: true });
  });

  it('ROUND2 packs at the wide end of a nose including its hollow shoulder', () => {
    const { tree, bay, chute } = setup();
    Object.assign(bay, { type: 'nosecone', length: 0.1, aftRadius: 0.05, thickness: 0.002, shape: 'conical',
      shoulderLength: 0.05, shoulderRadius: 0.048, shoulderThickness: 0.001 });
    chute.position = { method: 'top', offset: 0 };
    expect(recoveryFit(tree, chute, preset({ packedLength: 0.11, packedDiameter: 0.035 }))).toMatchObject({ fits: true, known: true });
    expect(recoveryFit(tree, chute, preset({ packedLength: 0.11, packedDiameter: 0.08 })).fits).toBe(false);
  });
  it.each([false, true])('ROUND3 packs inside a hollow coupler, adjacent=%s, respecting its narrowest bore', (adjacent) => {
    const { tree, bay, chute } = setup();
    bay['length'] = 0.2;
    const sleeve: ComponentNode = { type: 'tubecoupler', id: 'sleeve', outerRadius: 0.04,
      thickness: 0.01, length: 0.2, position: { method: 'top', offset: 0 } };
    if (adjacent) {
      sleeve.position = { method: 'bottom', offset: 0.2 };
      tree.components[0]!.children!.unshift({ type: 'bodytube', id: 'forward', length: 0.3,
        outerRadius: 0.051, thickness: 0.001, children: [sleeve] });
    } else bay.children!.push(sleeve);
    expect(recoveryFit(tree, chute, preset({ packedDiameter: 0.06, packedLength: 0.2 }))).toMatchObject({ fits: true, known: true });
    expect(recoveryFit(tree, chute, preset({ packedDiameter: 0.061 }))).toMatchObject({ fits: false, known: true });
    sleeve['filled'] = true;
    expect(recoveryFit(tree, chute, preset()).known).toBe(!adjacent);
    expect(recoveryFit(tree, chute, preset()).fits).toBe(adjacent);
  });
  it('ROUND3 can relocate outside a narrow sleeve but cannot straddle it with an oversized bundle', () => {
    const { tree, bay, chute } = setup();
    bay['length'] = 0.3;
    bay.children!.push({ type: 'tubecoupler', id: 'sleeve', outerRadius: 0.02, thickness: 0.005,
      length: 0.1, position: { method: 'top', offset: 0.1 } });
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: true });
    expect(recoveryFit(tree, chute, preset({ packedLength: 0.11 }))).toMatchObject({ fits: false, known: true });
    expect(recoveryFit(tree, chute, preset({ packedLength: 0.3, packedDiameter: 0.03 }))).toMatchObject({ fits: true, known: true });
  });
  it.each(['nosecone', 'transition', 'tailcone'])('ROUND3 distinguishes an open %s shoulder from a capped or filled one', (type) => {
    const { tree, bay, chute } = setup();
    bay['length'] = 0.15;
    const prefix = type === 'transition' ? 'aftShoulder' : 'shoulder';
    const part: ComponentNode = { type: type === 'transition' ? type : 'nosecone', id: 'shoulder', length: 0.2,
      aftRadius: 0.05, flipped: type === 'tailcone', [prefix + 'Length']: 0.15,
      [prefix + 'Radius']: 0.04, [prefix + 'Thickness']: 0.005 };
    if (type === 'tailcone') tree.components[0]!.children!.push(part);
    else tree.components[0]!.children!.unshift(part);
    expect(recoveryFit(tree, chute, preset({ packedDiameter: 0.07 }))).toMatchObject({ fits: true, known: true });
    expect(recoveryFit(tree, chute, preset({ packedDiameter: 0.071 })).fits).toBe(false);
    part[prefix + 'Capped'] = true;
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: false });
    part[prefix + 'Capped'] = false;
    part['filled'] = true;
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: false });
  });
  it('Dec21:S4a-g7 clamps a sparse nose shoulder when checking a body-tube packing route', () => {
    const { tree, bay, chute } = setup();
    bay['length'] = 0.15;
    const nose: ComponentNode = { type: 'nosecone', id: 'nose', length: 0.2,
      shoulderLength: 0.15, shoulderRadius: 0.04, shoulderThickness: 0.002 };
    tree.components[0]!.children!.unshift(nose);
    const bundle = preset({ packedDiameter: 0.03, packedLength: 0.05 });
    expect.soft(recoveryFit(tree, chute, bundle)).toMatchObject({ fits: false, known: true });
    nose['aftRadius'] = 0.012;
    expect(recoveryFit(tree, chute, bundle)).toMatchObject({ fits: false, known: true });
  });
  it('ROUND3 resolves an automatic coupler and checks adjacent shoulders', () => {
    const { tree, bay, chute } = setup();
    bay['length'] = 0.2;
    const sleeve: ComponentNode = { type: 'tubecoupler', id: 'sleeve', length: 0.2, thickness: 0.01,
      position: { method: 'top', offset: 0 } };
    bay.children!.push(sleeve);
    expect(recoveryFit(tree, chute, preset({ packedDiameter: 0.08 }))).toMatchObject({ fits: true, known: true });
    expect(recoveryFit(tree, chute, preset({ packedDiameter: 0.081 })).fits).toBe(false);
    bay.children = [sleeve]; sleeve.children = [chute];
    expect(recoveryFit(tree, chute, preset({ packedDiameter: 0.08 }))).toMatchObject({ fits: true, known: true });
    tree.components[0]!.children = [sleeve];
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: false });
    tree.components[0]!.children = [bay]; bay.children = [chute];
    const nose: ComponentNode = { type: 'nosecone', id: 'nose', length: 0.1,
      aftRadius: 0.05, shoulderRadius: 0.018, shoulderLength: 0.2 };
    tree.components[0]!.children!.unshift(nose);
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: false, known: true });
    nose['shoulderLength'] = 0.05;
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: true });
    nose['shoulderThickness'] = 0;
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: true, known: true });
  });
  it.each(['bulkhead', 'centeringring', 'engineblock', 'innertube'] as const)('ROUND3 keeps %s a hard obstacle even with an inner opening', (type) => {
    const { tree, bay, chute } = setup();
    bay.children!.push({ type, id: 'hard', outerRadius: 0.05, innerRadius: 0.04, thickness: 0.001,
      length: 1, position: { method: 'top', offset: 0 } });
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ fits: false, known: true });
  });
  it('leaves missing dimensions and unknown cavity profiles unverified with a reason', () => {
    const { tree, bay, chute } = setup();
    expect(recoveryFit(tree, chute, preset({ packedLength: undefined }))).toMatchObject({ known: false, reason: 'Packed length is unpublished.' });
    expect(recoveryFit(tree, chute, preset({ packedDiameter: undefined })).known).toBe(false);
    Object.assign(bay, { type: 'transition', aftRadius: 0.1, length: 0.3 });
    expect(recoveryFit(tree, chute, preset())).toMatchObject({ known: false, reason: 'The cavity taper is automatic or unknown.' });
  });
});

it('sizes the main and drogue around the personal descent targets', () => {
  const defaults = ok(sizing());
  const custom = ok(sizing({ safetyLimits: { maxLandingRate: 8, maxDrogueDescentRate: 15, warnDrogueDescentRate: 16 } }));
  expect(custom.main.band.max).toBe(8);
  expect(custom.main.band.target).toBeGreaterThan(defaults.main.band.target);
  expect(custom.main.diameter).toBeLessThan(defaults.main.diameter!);
  expect(custom.drogue.band.max).toBe(16);
  expect(custom.drogue.band.warnAbove).toBe(15);
  expect(custom.drogue.band.cautionTo).toBe(16);
  expect(custom.drogue.band.target).toBeLessThan(defaults.drogue.band.target);
  expect(custom.drogue.diameter).toBeGreaterThan(defaults.drogue.diameter!);
});
