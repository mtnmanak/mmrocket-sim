import { describe, expect, it, vi } from 'vitest';
import { OrkRocket, type ComponentNode } from '@online-openrocket/engine';
import type { MountMotor, SavedConfig } from '../model/design.js';
import { makeNode, motorMountPaths } from '../tree/treeModel.js';
import { flightDesignFingerprint, type FingerprintDesign } from './designFingerprint.js';
import { configOntoTree, planConfigSwitch } from './importApply.js';
import { currentSetKeyOf } from './designDerivation.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { simulateDesign } from './simulateDesign.js';
import { recordCurrentPlacement } from './legacyPositionCheck.js';
import { exportOrk } from './orkFile.js';
import { captureTreeStageMass } from './stageMassOverrides.js';

async function fingerprintOf(design: FingerprintDesign): Promise<string> {
  const fingerprint = await flightDesignFingerprint(design);
  expect(fingerprint).toMatch(/^fp1:[a-f0-9]{64}$/);
  return fingerprint!;
}

const motor = (motorId: string): MountMotor => ({
  label: motorId, meta: { label: motorId, motorId }, ignition: { event: 'automatic', delay: 0 },
  spec: { designation: motorId === 'new' ? 'C5' : 'C6', diameter: 0.018, length: 0.07, times: [0, 1], thrusts: [3, 0],
    masses: [0.025, 0.01], cgX: 0.035, ejectionDelay: 5 },
});

function fixture(prefix = '', active = 0) {
  const id = (key: string) => prefix + key;
  const fin: ComponentNode = { type: 'trapezoidfinset', id: id('fin'), name: 'Fins',
    comment: 'Made from plywood', rootChord: 0.1, density: 600, overrideMass: 0.04, overrideCGX: 0.02 };
  const chute: ComponentNode = { type: 'parachute', id: id('chute'), diameter: 0.4, deployEvent: 'altitude', deployAltitude: 120 };
  const savedConfigs = ['a', 'b'].map((key, i) => ({
    id: id(key), name: key, isDefault: i === active,
    motors: { [id('mount')]: motor('C6') },
    ignitions: { [id('mount')]: { event: 'launch' as const, delay: i } },
    deployments: { [id('chute')]: { deployEvent: 'altitude', deployDelay: 0, deployAltitude: 120 + i } },
    stageMassOverrides: { [id('stage')]: { overrideMass: 0.2 + i, overrideCGX: 0.1 } },
    nozzles: { [id('stage')]: 0.01 + i * 0.01 },
  }));
  const selected = savedConfigs[active]!;
  const source = { name: 'Fixture', provenance: { comment: 'Initial notes' }, components: [{
    type: 'stage' as const, id: id('stage'), children: [
      { type: 'bodytube' as const, id: id('body'), children: [
        fin, { type: 'innertube' as const, id: id('mount'), motorMount: true }, chute,
      ] },
    ],
  }] };
  const design: FingerprintDesign & { launch: typeof DEFAULT_CONDITIONS } = {
    tree: { ...source, ...configOntoTree(source, selected) },
    savedConfigs, activeConfigId: selected.id, mountMotors: selected.motors,
    measured: { massKg: 1, cgM: 0.25 }, launch: { ...DEFAULT_CONDITIONS },
  };
  return { design, fin, chute, savedConfigs };
}

describe('flight design fingerprint', () => {
  it('ORK111-EXIT keeps fp1 unchanged when only the mounted motor’s stated exit changes', async () => {
    const { design } = fixture();
    const before = await fingerprintOf(design);
    design.mountMotors.mount!.meta.statedNozzleExitM = 0.013;
    expect(await fingerprintOf(design)).toBe(before);
  });
  it('flies an inheriting third configuration with the last applied stage settings', async () => {
    const { design, savedConfigs } = fixture();
    const c: SavedConfig = { id: 'c', name: 'C', isDefault: false, motors: savedConfigs[0]!.motors };
    design.savedConfigs = [...savedConfigs, c];
    design.measured = { massKg: null, cgM: null };
    const text = { mass: String, length: String };
    const select = (state: typeof design, cfg: SavedConfig) => ({
      ...state, ...planConfigSwitch({ ...state, unmatchedRefs: state.unmatchedRefs ?? {} }, cfg, text),
    });
    const options = { publishedExit: () => null, yieldToUi: () => Promise.resolve() };
    const b = select(design, savedConfigs[1]!);
    const afterA = await simulateDesign(select(design, c), options);
    const afterB = await simulateDesign(select(b, c), options);
    expect(afterB.build.info.mass - afterA.build.info.mass).toBeCloseTo(1, 10);
    expect(afterA.state.tree.components[0]!['nozzleExitDiameter']).toBe(0.01);
    expect(afterB.state.tree.components[0]!['nozzleExitDiameter']).toBe(0.02);
    const first = await fingerprintOf(design);
    const second = await fingerprintOf(b);
    expect(second).not.toBe(first);
    expect(await fingerprintOf(afterA.state)).toBe(first);
    expect(await fingerprintOf(afterB.state)).toBe(second);
  });

  it.each(['mass', 'nozzle'])('hashes the inherited %s when that is the only effective change', async family => {
    const { design, savedConfigs } = fixture();
    const [a, b] = savedConfigs;
    if (family === 'mass') b!.nozzles = a!.nozzles;
    else b!.stageMassOverrides = a!.stageMassOverrides;
    design.savedConfigs = [...savedConfigs, { id: 'inherited', name: null, isDefault: false, motors: a!.motors }];
    const switched = planConfigSwitch({ ...design, unmatchedRefs: {} }, b!, { mass: String, length: String });
    expect(await fingerprintOf({ ...design, ...switched })).not.toBe(await fingerprintOf(design));
  });

  it.each(['C6', 'A8'])('hashes the effective inactive overrides when a stored mass still includes %s', async named => {
    const { design } = fixture();
    const [active, saved] = design.savedConfigs;
    const inactive = { ...saved!, stageMassOverrides: { stage: {
      overrideMass: 0.2, overrideSubcomponentsMass: true, overrideIncludesMotor: named,
    } } };
    const state = { ...design, savedConfigs: [active!, inactive], unmatchedRefs: {} };
    const applied = planConfigSwitch(state, inactive, { mass: String, length: String });
    const reconciled = captureTreeStageMass(applied.tree);
    if (named === 'C6') expect(reconciled.stage?.overrideMass).toBeCloseTo(0.175, 12);
    else expect(reconciled.stage?.overrideMass).toBeUndefined();
    expect(reconciled.stage?.overrideIncludesMotor).toBeUndefined();
    const materialized = { ...state, savedConfigs: [active!, { ...inactive, stageMassOverrides: reconciled }] };
    expect(await fingerprintOf(state)).toBe(await fingerprintOf(materialized));
  });

  it.each(['overrideMass', 'overrideCGX', 'nozzleExitDiameter'])('keeps detached working %s from A and B', async key => {
    const { design } = fixture();
    const configs = design.savedConfigs;
    const a = { ...design, activeConfigId: null };
    const b = { ...a, tree: configOntoTree(a.tree, configs[1]!) };
    // Every saved row still owns its original values. Only the detached row differs.
    b.tree = { ...a.tree, components: [ { ...a.tree.components[0]!, [key]: b.tree.components[0]![key] } ] };
    if (key === 'overrideCGX') b.tree.components[0]!['overrideCGX'] = 0.11;
    expect(await fingerprintOf(a)).not.toBe(await fingerprintOf(b));
  });

  it.each(['motor', 'unmatched reference'])('ignores a deleted mount’s stale %s under None', async kind => {
    const { design } = fixture();
    const saved: SavedConfig = { id: 'saved', name: 'Saved C6', isDefault: true, motors: design.mountMotors };
    const none = { ...design, savedConfigs: [saved], activeConfigId: null, mountMotors: {} };
    const ref = { designation: 'C6', manufacturer: 'Estes', diameter: 0.018, length: 0.07, delay: 5 };
    const entries = kind === 'motor' ? { mountMotors: { deleted: motor('C6') } } : { unmatchedRefs: { deleted: ref } };
    expect(await fingerprintOf({ ...none, ...entries })).toBe(await fingerprintOf(none));
  });

  it.each([[undefined, 2], [0, 2], [0.01, 3]] as const)('Dec21:A0922:34 fingerprints None with exit %s as %s rows', async (exit, rows) => {
    const { design } = fixture();
    const [a, b] = design.savedConfigs.map(({ stageMassOverrides: _mass, deployments: _deployments, ignitions: _ignitions, ...row }) => row);
    const savedConfigs = [{ ...a!, nozzles: { stage: exit ?? 0.01 } },
      { ...b!, nozzles: { stage: exit === 0 ? 0.02 : null } }];
    const digest = vi.spyOn(crypto.subtle, 'digest');
    try {
      await fingerprintOf({ ...design, savedConfigs, activeConfigId: null, mountMotors: {},
        tree: { ...design.tree, components: [{ ...design.tree.components[0]!, nozzleExitDiameter: exit }] } });
      const canonical = new TextDecoder().decode(digest.mock.calls[0]![1]);
      expect(canonical.match(/<motorconfiguration>/g)).toHaveLength(rows);
    } finally {
      digest.mockRestore();
    }
  });

  it('renumbers components and their configuration references, and sorts keys canonically', async () => {
    const first = fixture();
    const second = fixture('fresh-');
    delete second.fin.density;
    second.fin.density = 600;
    expect(await fingerprintOf(second.design)).toBe(await fingerprintOf(first.design));
  });

  it.each([
    ['rocket name', ({ design }) => { design.tree.name = 'Renamed rocket'; }],
    ['component name', ({ fin }) => { fin.name = 'Renamed'; }],
    ['component comment', ({ fin }) => { fin['comment'] = 'Updated'; }],
    ['design comment', ({ design }) => { design.tree.provenance = { comment: 'Updated' }; }],
    ['shadowed ignition', ({ design }) => { design.mountMotors.mount!.ignition = { event: 'never', delay: 1 }; }],
    ['launch conditions and simulation options', ({ design }) => {
      Object.assign(design.launch, { windAverage: 12, launchRodLengthM: 3, launchAltitudeM: 330,
        latitudeDeg: 33, longitudeDeg: 90, temperatureC: 25, pressureHPa: 900, timeStepS: 0.1, maxFlightTimeS: 40 });
    }],
  ] satisfies [string, (f: ReturnType<typeof fixture>) => void][])('ignores %s', async (_name, edit) => {
    const f = fixture();
    const before = await fingerprintOf(f.design);
    edit(f);
    expect(before).toMatch(/^fp1:/);
    expect(await fingerprintOf(f.design)).toBe(before);
  });

  it('projects the lowered tree and keeps only flight-bearing component fields', async () => {
    const f = fixture();
    const before = await fingerprintOf(f.design);
    Object.assign(f.fin, { presetManufacturer: 'Catalogue maker', presetPartNo: 'Part number', materialName: 'Other display name',
      filletMaterialGroup: 'Other group', orkPresetDigest: 'abc', orkPresetImportState: { own: true },
      massComponentType: 'altimeter', mmrBaseDragDeclaration: true });
    Object.assign(f.design.tree, { documentMaterials: [{ name: 'Unused material', density: 1 }] });
    Object.assign(f.design.tree, { documentExpressions: [{ name: 'Q', symbol: 'Q', unit: 'Pa', expression: 'Vt^2' }] });
    f.design.tree.components[0]!.children![0]!.children!.unshift({ type: 'tubehole', id: 'hole' } as unknown as ComponentNode);
    expect(await fingerprintOf(f.design)).toBe(before);
  });

  it('ignores bore and placement provenance after verifying ordinary Save emits both', async () => {
    const { design } = fixture();
    const body = design.tree.components[0]!.children![0]!;
    body['length'] = 1.2;
    body.children!.push({ type: 'podset', id: 'pod', children: [
      { type: 'bodytube', id: 'pod-front', length: 0.2, outerRadius: 0.01 },
      { type: 'bodytube', id: 'pod-aft', length: 0.2, outerRadius: 0.01,
        children: [{ type: 'masscomponent', id: 'weight', mass: 0.02, position: { method: 'top', offset: 0.02 } }] },
    ] });
    const before = await fingerprintOf(design);
    body['boreAssumed'] = true;
    design.tree = recordCurrentPlacement(design.tree);
    const ordinary = exportOrk({ name: 'Provenance', tree: design.tree });
    expect(ordinary).toContain('mmrsim-placement="current"');
    expect(ordinary).toContain('<mmrsim-bore-assumed>true</mmrsim-bore-assumed>');
    expect(await fingerprintOf(design)).toBe(before);
  });

  it('keeps fin-can provenance in ordinary Saves and ignores it in the flight fingerprint', async () => {
    const { design } = fixture();
    const can = design.tree.components[0]!.children![0]!;
    const liner: ComponentNode = { type: 'innertube', id: 'liner', length: 0.2, outerRadius: 0.02 };
    can.children!.push(liner);
    const before = await fingerprintOf(design);
    can['rasaeroPart'] = 'fincan';
    liner['rasaeroPart'] = 'fincanliner';
    const saved = exportOrk({ name: 'Stepped airframe', tree: design.tree });
    expect(saved).toContain('<rasaeropart>fincan</rasaeropart>');
    expect(saved).toContain('<rasaeropart>fincanliner</rasaeropart>');
    expect(await fingerprintOf(design)).toBe(before);
  });

  it.each([['filletRadius', 0.003], ['filletDensity', 850]])('hashes %s on an active fillet', async (key, value) => {
    const { design, fin } = fixture();
    Object.assign(fin, { filletRadius: 0.002, filletDensity: 700 });
    const before = await fingerprintOf(design);
    fin[key] = value;
    expect(await fingerprintOf(design)).not.toBe(before);
  });

  it('Dec21:S1d-g2 keeps the existing sensitivity to dormant fillet density', async () => {
    const { design, fin } = fixture();
    Object.assign(fin, { filletRadius: 0, filletDensity: 700 });
    const before = await fingerprintOf(design);
    fin['filletDensity'] = 850;
    expect(await fingerprintOf(design)).not.toBe(before);
  });

  it('hashes the canopy opening even when the effective drag coefficient is unchanged', async () => {
    const { design, chute } = fixture();
    chute['cd'] = 0.75;
    const before = await fingerprintOf(design);
    chute['spillHoleDiameter'] = 0.2;
    chute['cd'] = 1;
    expect(await fingerprintOf(design)).not.toBe(before);
  });

  it('does not probe the kernel for a fairing and ignores its drawing-only conformal toggle', async () => {
    const { design } = fixture();
    const fairing = makeNode('fairing');
    design.tree.components[0]!.children![0]!.children!.push(fairing);
    const build = vi.spyOn(OrkRocket, 'buildTree');
    try {
      const before = await fingerprintOf(design);
      expect(before).toMatch(/^fp1:/);
      fairing['conformal'] = false;
      expect(await fingerprintOf(design)).toBe(before);
      fairing['height'] = 0.04;
      expect(await fingerprintOf(design)).not.toBe(before);
      expect(build).not.toHaveBeenCalled();
    } finally { build.mockRestore(); }
  });

  it('returns no fingerprint when Web Crypto is unavailable or serialization fails', async () => {
    const { design } = fixture();
    vi.stubGlobal('crypto', undefined);
    try { expect(await flightDesignFingerprint(design)).toBeUndefined(); }
    finally { vi.unstubAllGlobals(); }
    const fin = design.tree.components[0]!.children![0]!.children![0]!;
    Object.defineProperty(fin, 'density', { enumerable: true, get() { throw Error('projection failed'); } });
    expect(await flightDesignFingerprint(design)).toBeUndefined();
  });

  it('hashes a working stage or parallel-stage nozzle when the active row does not own it', async () => {
    const { design, savedConfigs } = fixture();
    const stage = design.tree.components[0]!;
    const booster: ComponentNode = { type: 'parallelstage', id: 'booster', nozzleExitDiameter: 0.01 };
    stage.children!.push(booster);
    savedConfigs[1]!.nozzles['booster'] = 0.02;
    const before = await fingerprintOf(design);
    booster['nozzleExitDiameter'] = 0.015;
    expect(await fingerprintOf(design)).not.toBe(before);
    delete (savedConfigs[0]! as SavedConfig).stageMassOverrides;
    const global = await fingerprintOf(design);
    stage['overrideMass'] = 0.5;
    expect(await fingerprintOf(design)).not.toBe(global);
  });

  it('ignores fixed-motor delay policy but hashes the weighed-with set, remapped by traversal', async () => {
    const f = fixture();
    const second = fixture('fresh-');
    const weigh = (f: ReturnType<typeof fixture>, id: string) => {
      const mounted = f.design.mountMotors[id]!;
      mounted.padMassKg = 0.3;
      mounted.padMassWeighedWith = currentSetKeyOf(f.design.tree, [[id, mounted]]);
      return mounted;
    };
    const mounted = weigh(f, 'mount');
    const before = await fingerprintOf(f.design);
    const other = weigh(second, 'fresh-mount');
    other.meta.availableDelays = [1, 7];
    expect(await fingerprintOf(second.design)).toBe(before);
    mounted.padMassKg = 0.31;
    expect(await fingerprintOf(f.design)).not.toBe(before);
    mounted.padMassKg = 0.3;
    mounted.padMassWeighedWith = 'legacy';
    expect(await fingerprintOf(f.design)).toBe(before);
    mounted.padMassWeighedWith = '[]';
    expect(await fingerprintOf(f.design)).not.toBe(before);
  });

  it('ignores the selected configuration, including stage mass and nozzle values applied to the tree', async () => {
    const staged = (selected: number) => {
      const f = fixture('', selected);
      f.savedConfigs.forEach((c, i) => { c.nozzles['booster'] = 0.004 + i * 0.001; });
      f.design.tree.components[0]!.children!.push({ type: 'parallelstage', id: 'booster',
        nozzleExitDiameter: f.savedConfigs[selected]!.nozzles['booster'] });
      return f.design;
    };
    expect(await fingerprintOf(staged(1))).toBe(await fingerprintOf(staged(0)));
    const reordered = staged(0);
    reordered.savedConfigs.reverse();
    expect(await fingerprintOf(reordered)).toBe(await fingerprintOf(staged(0)));
  });

  it('hashes the same recovery and separation values whether inherited or stated', async () => {
    const { design, savedConfigs } = fixture();
    design.tree.components.push({ type: 'stage', id: 'booster', separationEvent: 'ejection', separationDelay: 0,
      separationAltitude: 200 });
    const inherited = await fingerprintOf(design);
    design.savedConfigs[0] = { ...savedConfigs[0]!, separations: {
      booster: { separationEvent: 'ejection', separationDelay: 0, separationAltitude: 200 },
    }, deployments: {} };
    expect(await fingerprintOf(design)).toBe(inherited);
    design.savedConfigs[0]!.separations!.booster!.separationDelay = 1;
    expect(await fingerprintOf(design)).not.toBe(inherited);
  });

  it('keeps mixed nozzle and mass ownership stable through actual configuration switches', async () => {
    const { design, savedConfigs } = fixture();
    delete (savedConfigs[1]! as SavedConfig).nozzles;
    delete (savedConfigs[1]! as SavedConfig).stageMassOverrides;
    const text = { mass: String, length: String };
    const switchTo = (state: typeof design, cfg: SavedConfig) => ({ ...state,
      ...planConfigSwitch({ ...state, unmatchedRefs: state.unmatchedRefs ?? {} }, cfg, text) });
    const before = await fingerprintOf(design);
    const next = switchTo(design, savedConfigs[1]!);
    expect(next.activeConfigId).toBe(savedConfigs[1]!.id);
    expect(await fingerprintOf(next)).toBe(before);
    expect(await fingerprintOf(switchTo(next, savedConfigs[0]!))).toBe(before);
  });

  it.each([
    ['body tube outer radius 12 to 30 mm', 'bodytube', 'outerRadius', 0.012, 0.030],
    ['rail button outer diameter', 'railbutton', 'outerDiameter', 0.009, 0.019],
    ['rail button angle below the save precision', 'railbutton', 'angleOffset', 0.2, 0.2000001],
    ['rail guide cutoff ± 1e-13 rad', 'railbutton', 'angleOffset', Math.PI / 180 + 1e-12 - 1e-13, Math.PI / 180 + 1e-12 + 1e-13],
    ['rail button launch guide', 'railbutton', 'launchGuide', false, true],
    ['tube-fin count 3 versus omitted', 'tubefinset', 'finCount', 3, undefined],
  ] as const)('changes with %s', async (_label, type, key, first, second) => {
    const { design } = fixture();
    const body = design.tree.components[0]!.children![0]!;
    const node = type === 'bodytube' ? body : makeNode(type);
    if (node !== body) body.children!.push(node);
    node[key] = first;
    const before = await fingerprintOf(design);
    expect(before).toMatch(/^fp1:/);
    if (second === undefined) delete node[key];
    else node[key] = second;
    expect(await fingerprintOf(design)).not.toBe(before);
  });

  it('records which equally ranked mount carries the weighed hardware', async () => {
    const { design } = fixture();
    const body = design.tree.components[0]!.children![0]!;
    body.children!.push({ type: 'innertube', id: 'rear', motorMount: true,
      position: { method: 'bottom', offset: 0.06 } });
    const m = motor('weighed');
    const forward = { mount: { ...m, padMassKg: 0.265 }, rear: m };
    const reverse = { rear: { ...m, padMassKg: 0.265 }, mount: m };
    const source = { ...design, savedConfigs: [], activeConfigId: null, measured: { massKg: null, cgM: null } };
    expect(await fingerprintOf({ ...source, mountMotors: forward })).not.toBe(
      await fingerprintOf({ ...source, mountMotors: reverse }));
  });

  it('keeps a protuberance physical clock angle and omits its hardware marker', async () => {
    const { design } = fixture();
    const body = design.tree.components[0]!.children![0]!;
    const part = { ...makeNode('protuberance'), angleOffset: 0 } as ComponentNode;
    body.children!.push(part);
    const before = await fingerprintOf(design);
    part.rasaeroHardware = 'railguide';
    delete part.angleOffset;
    expect(await fingerprintOf(design)).toBe(before);
    part.angleOffset = 0;
    expect(await fingerprintOf(design)).toBe(before);
    part.angleOffset = 0.01;
    expect(await fingerprintOf(design)).not.toBe(before);
  });

  it('ignores the bound digest of a resolved motor and retains the digest of an unresolved reference', async () => {
    const { design } = fixture();
    const motor = design.mountMotors['mount']!;
    motor.meta.orkMotorId = motor.meta.motorId;
    const before = await fingerprintOf(design);
    motor.meta.orkDigest = 'd'.repeat(32);
    expect(await fingerprintOf(design)).toBe(before);
    const ref = { designation: motor.spec.designation, manufacturer: 'Estes', diameter: motor.spec.diameter,
      length: motor.spec.length, delay: motor.spec.ejectionDelay };
    const unresolved = { ...design, mountMotors: {}, unmatchedRefs: { mount: ref } };
    expect(await fingerprintOf({ ...unresolved, unmatchedRefs: { mount: { ...ref, digest: motor.meta.orkDigest } } }))
      .not.toBe(await fingerprintOf(unresolved));
  });

  it('serializes the unresolved marker and the motor matching fields in the fingerprint input', async () => {
    const { design } = fixture();
    const ref = { designation: 'C6', manufacturer: 'Estes', motorType: 'single',
      diameter: 0.018, length: 0.07, delay: 5, digest: 'a'.repeat(32) };
    const digest = vi.spyOn(crypto.subtle, 'digest');
    try {
      await fingerprintOf({ ...design, savedConfigs: [], activeConfigId: null, mountMotors: {}, unmatchedRefs: { mount: ref } });
      const xml = new TextDecoder().decode(digest.mock.calls[0]![1]).replaceAll('\\"', '"');
      expect(xml.match(/<motor unresolved="true">[\s\S]*?<\/motor>/)?.[0]).toBe(
        '<motor unresolved="true"><type>single</type><manufacturer>Estes</manufacturer>'
        + `<digest>${ref.digest}</digest><designation>C6</designation>`
        + '<diameter>0.018</diameter><length>0.07</length><delay>5</delay></motor>');
    } finally {
      digest.mockRestore();
    }
  });

  it('uses known editor refusals for the working loadout and assumes acceptance without them', async () => {
    const { design } = fixture();
    const working: SavedConfig = { ...design.savedConfigs[0]!, nozzles: { stage: 0.01 } };
    const inactive: SavedConfig = { id: 'alternate', name: null, isDefault: false, motors: { mount: motor('new') } };
    const inherited = { ...design, savedConfigs: [working, inactive] };
    const automatic = { ...inherited, savedConfigs: [working, { ...inactive, nozzles: { stage: null } }] };
    const manual = { ...inherited, savedConfigs: [working, { ...inactive, nozzles: { stage: 0.01 } }] };
    expect(await fingerprintOf(inherited)).toBe(await fingerprintOf(automatic));
    const withRefusal = await flightDesignFingerprint(inherited, [], ['mount']);
    expect(withRefusal).toBe(await fingerprintOf(manual));
    expect(withRefusal).not.toBe(await fingerprintOf(automatic));
  });

  it('keeps a motor loadout refusal while ignoring the notice wording', async () => {
    const { design, savedConfigs } = fixture();
    const before = await fingerprintOf(design);
    const row: SavedConfig = savedConfigs[0]!;
    row.motorLoadoutRefusal = 'Ambiguous motor';
    const refused = await fingerprintOf(design);
    expect(refused).not.toBe(before);
    row.motorLoadoutRefusal = 'More than one possible motor';
    expect(await fingerprintOf(design)).toBe(refused);
  });

  it('distinguishes selected Auto from the same fixed delay', async () => {
    const { design } = fixture();
    const before = await fingerprintOf(design);
    design.mountMotors['mount']!.meta.autoDelay = true;
    expect(await fingerprintOf(design)).not.toBe(before);
  });

  it('tracks the effective sold-delay choices of an Auto mount', async () => {
    const { design } = fixture();
    const m = design.mountMotors['mount']!;
    const withSoldDelays = (delays: string) => ({ ...design, mountMotors: { mount: { ...m,
      meta: { ...m.meta, autoDelay: true, delayPolicyMotor: {
        designation: m.spec.designation, motorId: m.meta.motorId, type: 'SU', delays,
      } },
    } } });
    const before = await fingerprintOf(withSoldDelays('3,5,7'));
    expect(await fingerprintOf(withSoldDelays('7,5,3,3'))).toBe(before);
    expect(await fingerprintOf(withSoldDelays('3,5'))).not.toBe(before);
  });

  it.each([
    ['fin geometry', ({ fin }) => { fin['rootChord'] = 0.2; }],
    ['material', ({ fin }) => { fin.density = 720; }],
    ['mass override', ({ fin }) => { fin['overrideMass'] = 0.08; }],
    ['CG override', ({ fin }) => { fin['overrideCGX'] = 0.03; }],
    ['measured mass', ({ design }) => { design.measured.massKg = 1.5; }],
    ['measured CG', ({ design }) => { design.measured.cgM = 0.3; }],
    ['parachute diameter', ({ chute }) => { chute['diameter'] = 0.5; }],
    ['inherited deploy altitude', ({ chute, savedConfigs }) => {
      delete (savedConfigs[0]! as SavedConfig).deployments;
      chute['deployAltitude'] = 135;
    }],
    ['stored deployment override', ({ savedConfigs }) => { savedConfigs[1]!.deployments.chute!.deployAltitude = 155; }],
    ['stored ignition override', ({ savedConfigs }) => { savedConfigs[1]!.ignitions.mount!.delay = 5; }],
    ['stored motor', ({ savedConfigs }) => { savedConfigs[1]!.motors.mount = motor('new'); }],
    ['stored motor sample times', ({ savedConfigs }) => { savedConfigs[1]!.motors.mount!.spec.times[1] = 1.000000000000001; }],
    ['stored motor sample thrust', ({ savedConfigs }) => { savedConfigs[1]!.motors.mount!.spec.thrusts[0] = 4; }],
    ['stored motor sample mass', ({ savedConfigs }) => { savedConfigs[1]!.motors.mount!.spec.masses[1] = 0.0125; }],
    ['stored motor CG', ({ savedConfigs }) => { savedConfigs[1]!.motors.mount!.spec.cgX = 0.037; }],
    ['stored delay', ({ savedConfigs }) => { savedConfigs[1]!.motors.mount!.spec.ejectionDelay = 7; }],
    ['unsaved edit to the active loadout', ({ design }) => { design.mountMotors = { mount: motor('new') }; }],
  ] satisfies [string, (f: ReturnType<typeof fixture>) => void][])('changes with %s', async (_name, edit) => {
    const f = fixture();
    const before = await fingerprintOf(f.design);
    edit(f);
    expect(await fingerprintOf(f.design)).not.toBe(before);
  });
});

it('indexes mount ancestry by sibling type, including unmounted tubes', () => {
  const { tree } = fixture().design;
  const body = tree.components[0]!.children![0]!;
  const before = motorMountPaths(tree).get('mount');
  expect(before).toBe('mp1:stage[0]/bodytube[0]/innertube[0]');
  body.children!.unshift({ type: 'masscomponent', id: 'weight' });
  expect(motorMountPaths(tree).get('mount')).toBe(before);
  body.children!.unshift({ type: 'innertube', id: 'not-a-mount' });
  expect(motorMountPaths(tree).get('mount')).toBe('mp1:stage[0]/bodytube[0]/innertube[1]');
});
