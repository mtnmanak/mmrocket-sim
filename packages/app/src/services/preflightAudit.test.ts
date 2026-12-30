import { describe, expect, it, vi } from 'vitest';
import { OrkRocket, type ComponentNode, type RocketTree, type SimulationOptions } from '@online-openrocket/engine';
import { engineTree, defaultTree, findNode, motorMounts, updateNode } from '../tree/treeModel.js';
import { resolveFlightState } from './flightState.js';
import { preflightAudit, readAuditMasses, type AuditMasses } from './preflightAudit.js';
import { LINE_DENSITY_RANGE, SURFACE_DENSITY_RANGE } from '../data/materialDensityRanges.js';
import { IMPERIAL_UNITS, INITIAL_UNITS, noticeQuantity } from '../prefs/units.js';
import { testMotor } from './autoDelay.testSupport.js';
import { pluggedMotorPickAdvice } from './flightAdvisories.js';
import type { MountMotor } from '../model/design.js';

const part = (patch: Partial<ComponentNode> = {}): ComponentNode => ({
  type: 'bodytube', id: 'body', name: 'Body', length: 0.4, outerRadius: 0.025,
  thickness: 0.001, density: 680, ...patch,
});
const chute = (patch: Partial<ComponentNode> = {}): ComponentNode => ({
  type: 'parachute', id: 'chute', name: 'Main', deployEvent: 'apogee', ...patch,
});
const design = (body = part(), stage: Partial<ComponentNode> = {}): RocketTree => ({
  name: 'Audit rocket', components: [{ type: 'stage', id: 'stage', name: 'Airframe',
    children: [body, { type: 'bodytube', id: 'bay', children: [chute()] }], ...stage }],
});
const masses: AuditMasses = { body: 0.1 };
const kinds = (tree: RocketTree, baseline: AuditMasses = masses) =>
  preflightAudit(tree, baseline).findings.map(f => f.kind);

it('Dec21:BX-2 flags separation only when the stage has no available charge', () => {
  const tree: RocketTree = { components: [
    { type: 'stage', id: 'upper', children: [part({ id: 'upper-mount', motorMount: true })] },
    { type: 'stage', id: 'lower', name: 'Lower', children: [
      part({ id: 'plug', motorMount: true }), part({ id: 'peer', motorMount: true }),
    ] },
  ] };
  const motors: [string, MountMotor][] = [['upper-mount', testMotor(false, 5)], ['plug', testMotor(false, Infinity)]];
  const findings = () => preflightAudit(tree, {}, [], INITIAL_UNITS, motors).findings
    .filter(f => f.kind === 'plugged-separation');
  expect.soft(pluggedMotorPickAdvice(tree, 'plug', motors)).toContain('“Lower” will not separate by itself');
  expect.soft(findings()).toEqual([expect.objectContaining({
    tier: 'caution', part: { id: 'lower', name: 'Lower' }, reason: expect.stringContaining('will not separate by itself'),
  })]);
  motors.push(['peer', testMotor(false, 5)]);
  expect(findings()).toEqual([]);
  motors.pop();
  tree.components[1]!['separationEvent'] = 'burnout';
  expect(findings()).toEqual([]);
  expect(pluggedMotorPickAdvice(tree, 'plug', motors)).not.toContain('separate by itself');
});

it.each(['ignition', 'burnout', 'ejection'] as const)('Dec21:BX26-2 warns when a %s separation has no firing motor', separationEvent => {
  const booster: ComponentNode = { type: 'parallelstage', id: 'lower', name: 'Straps', separationEvent,
    children: [part({ id: 'booster', motorMount: true })] };
  const tree = design(part({ id: 'core', motorMount: true, children: [booster] }), { separationEvent });
  const motors: [string, MountMotor][] = [['core', testMotor(false, 5)]];
  expect(preflightAudit(tree, {}).findings.filter(f => f.kind === 'missing-separation-trigger')).toEqual([]);
  const findings = () => preflightAudit(tree, {}, [], INITIAL_UNITS, motors).findings
    .filter(f => f.part.id === 'lower' || f.part.id === 'stage' && /separat/.test(f.reason));
  expect(findings()).toEqual([expect.objectContaining({ part: { id: 'lower', name: 'Straps' }, tier: 'caution',
    reason: expect.stringContaining('no motor is loaded in that stage') })]);
  motors.push(['booster', { ...testMotor(false, 5), ignition: { event: 'never', delay: 0 } }]);
  expect(findings()).toEqual([expect.objectContaining({ reason: expect.stringContaining('never ignite') })]);
  motors.pop();
  for (const independent of ['launch', 'apogee', 'altitudeascending', 'upperignition', 'never']) {
    booster['separationEvent'] = independent;
    expect(findings()).toEqual([]);
  }
  booster['separationEvent'] = separationEvent;
  booster.children = [];
  expect(findings()).toEqual([]);
});

it('Dec21:S4a-b5 flags the motor whose burnout trigger the lower stage carries away', () => {
  const lower: ComponentNode = { type: 'stage', id: 'lower', separationEvent: 'launch', separationDelay: 0.1,
    children: [part({ id: 'booster', motorMount: true })] };
  const tree: RocketTree = { components: [{ type: 'stage', id: 'upper', children: [part({ id: 'dark', name: 'Sustainer mount', motorMount: true })] }, lower] };
  const motors: [string, MountMotor][] = [['booster', { ...testMotor(false, Infinity), ignition: { event: 'launch', delay: 0 } }],
    ['dark', { ...testMotor(false, 5), ignition: { event: 'burnout', delay: 0 } }]];
  const findings = () => preflightAudit(tree, {}, [], INITIAL_UNITS, motors).findings.filter(f => f.kind === 'burnout-ignition-cut-off');
  expect(findings()).toEqual([expect.objectContaining({ tier: 'caution', part: { id: 'dark', name: 'Sustainer mount' },
    reason: expect.stringContaining('This motor will stay unburned.') })]);
  lower['separationEvent'] = 'burnout';
  expect(findings()).toEqual([]);
});

it.each([false, true])('S4a-2 releases the audit diagnostic after a failed read=%s', failedRead => {
  const tree = design(part({ overrideMass: 2 }));
  const live = OrkRocket.buildTree(engineTree(tree));
  const liveInfo = live.staticInfo();
  const builds = vi.spyOn(OrkRocket, 'buildTree');
  const read = failedRead ? vi.spyOn(OrkRocket.prototype, 'componentInfo').mockImplementationOnce(() => {
    throw new Error('Cannot read diagnostic');
  }) : undefined;
  try {
    const baseline = readAuditMasses(tree);
    if (failedRead) expect(baseline.body).toBeNull();
    else expect(baseline.body).toBeGreaterThan(0);
    expect(builds).toHaveBeenCalledTimes(1);
    expect(() => builds.mock.results[0]!.value.staticInfo()).toThrow(/stale engine handle/);
    expect(live.staticInfo()).toEqual(liveInfo);
  } finally {
    read?.mockRestore();
    builds.mockRestore();
    live.release();
  }
});

it('J4 r3 does not flag a measured elastic density under the upstream name', () => {
  const cord: ComponentNode = { type: 'shockcord', id: 'cord', lineMaterialName: 'Elastic cord (flat 19 mm, 3/4 in)', lineDensity: 0.0123 };
  expect(preflightAudit(design(part({ children: [cord] })), masses).findings.some(f => f.reason.includes('suspect low density'))).toBe(false);
});

it.each(['Elastic cord (flat 19 mm, 3/4 in)', 'Elastic cord (flat 25 mm, 1 in)'])('J4 S7e-2 discloses suspect elastic material %s', lineMaterialName => {
  const density = lineMaterialName.includes('25 mm') ? 0.0016 : 0.0012;
  const cord: ComponentNode = { type: 'shockcord', id: 'cord', length: 9.144, lineDensity: density, lineMaterialName };
  const finding = preflightAudit(design(part({ children: [cord] })), masses).findings.find(f => f.part.id === 'cord');
  expect(finding).toMatchObject({ kind: 'material-density', tier: 'information' });
  expect(finding!.reason).toContain('canopy that is too small');
  expect(finding!.reason).toContain('corrected');
  expect(cord['lineDensity']).toBe(density);
});

describe('preflight design advice (N028)', () => {
  it.each([0, 0.009, 1.01])('flags an extreme own mass override of %s kg with its part and both figures', mass => {
    const findings = preflightAudit(design(part({ overrideMass: mass })), masses).findings;
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ kind: 'mass-ratio', tier: 'caution', part: { id: 'body', name: 'Body' },
      mass: { overrideKg: mass, computedKg: 0.1 } });
    expect(findings[0]!.reason).toMatch(/mass|weigh/i);
  });

  it.each([0.01, 0.08, 0.12, 1])('allows ordinary measured/catalogue mass %s kg, including threshold equality', mass => {
    expect(kinds(design(part({ overrideMass: mass, presetManufacturer: 'Example', presetPartNo: 'BT' })))).toEqual([]);
  });

  it('does not compare an assembly replacement to just its shell or zero-mass containers', () => {
    expect(kinds(design(part({ overrideMass: 2, overrideSubcomponentsMass: true, children: [chute()] })))).toEqual([]);
    expect(kinds(design(part(), { overrideMass: 2, overrideSubcomponentsMass: false }))).toEqual([]);
    expect(kinds(design(part({ overrideMass: 0.0001 })), { body: 0.0009 })).toEqual([]);
  });

  it('keeps unknown, zero and failed mass reads unknown rather than declaring the comparison clear', () => {
    const tree = design(part({ overrideMass: 2 }));
    for (const baseline of [{}, { body: null }, { body: 0 }, { body: NaN }]) {
      const result = preflightAudit(tree, baseline);
      expect(result.findings).toEqual([]);
      expect(result.uncheckedMassParts).toEqual([{ id: 'body', name: 'Body' }]);
    }
    expect(kinds(design(part({ overrideMass: NaN })))).toEqual([]);
  });

  it('flags a whole-airframe replacement without a matching CG replacement', () => {
    for (const cg of [{}, { overrideCGX: NaN, overrideSubcomponentsCG: true }]) {
      const findings = preflightAudit(design(part(), {
        overrideMass: 0.5, overrideSubcomponentsMass: true, ...cg,
      }), masses).findings;
      expect(findings).toContainEqual(expect.objectContaining({ kind: 'whole-mass-without-cg',
        tier: 'caution', part: { id: 'stage', name: 'Airframe' } }));
      expect(findings.find(f => f.kind === 'whole-mass-without-cg')!.reason).toMatch(/stability margin/);
    }
    expect(kinds(design(part(), { overrideMass: 0.5, overrideSubcomponentsMass: true,
      overrideCGX: 0.2, overrideSubcomponentsCG: true }))).toEqual([]);
    // A whole-airframe replacement has zero child weight; the stated CG also
    // positions the entire replacement when its separate subcomponents flag is off.
    expect(kinds(design(part(), { overrideMass: 0.5, overrideSubcomponentsMass: true,
      overrideCGX: 0.2 }))).toEqual([]);
    const multi = design(part(), { overrideMass: 0.5, overrideSubcomponentsMass: true });
    multi.components.push({ type: 'stage', id: 'booster' });
    expect(kinds(multi)).not.toContain('whole-mass-without-cg');
  });

  it('links replacement/child overrides to the existing suppression note on the right descendant', () => {
    const tree = design(part({ overrideMass: 0.2, overrideSubcomponentsMass: true,
      children: [{ type: 'masscomponent', id: 'payload', name: 'Payload', overrideMass: 0.1 }] }));
    expect(preflightAudit(tree, masses).findings).toEqual([expect.objectContaining({
      kind: 'covered-mass', tier: 'information', part: { id: 'payload', name: 'Payload' }, target: 'mass-note',
    })]);
    expect(kinds(updateNode(tree, 'body', { overrideSubcomponentsMass: false }))).not.toContain('covered-mass');
    expect(kinds(updateNode(tree, 'body', { overrideMass: undefined }))).not.toContain('covered-mass');
  });

  it('explains unticked nested overrides without treating their weights as an error', () => {
    const tree = design(part({ overrideMass: 0.1, children: [
      { type: 'masscomponent', id: 'payload', name: 'Payload', overrideMass: 0.03 },
    ] }));
    expect(preflightAudit(tree, masses).findings).toContainEqual(expect.objectContaining({
      kind: 'nested-mass', tier: 'information', part: { id: 'body', name: 'Body' },
      reason: 'This part has a mass override, and so does 1 part inside it. “Use instead of everything inside” is off, so this override is the weight of this part alone, '
        + 'and everything inside is added to it. That is right if you weighed the part empty. If you weighed it with its contents, tick that box in Overrides; '
        + 'otherwise the contents are counted twice.',
    }));
    const two = design(part({ overrideMass: 0.1, children: [1, 2].map(n => ({ type: 'masscomponent', id: `payload${n}`, name: `Payload ${n}`, overrideMass: 0.03 })) }));
    expect(preflightAudit(two, masses).findings.find(f => f.kind === 'nested-mass')?.reason).toMatch(/^This part has a mass override, and so do 2 parts inside it\./);
    expect(kinds(updateNode(tree, 'payload', { overrideMass: undefined }))).toEqual([]);
  });

  it.each(['fairing', 'protuberance'] as const)('ignores a legacy %s override when counting nested mass overrides', type => {
    const appendage = { type, id: 'legacy', name: 'Appendage', mass: 0.03, overrideMass: 1 } as unknown as ComponentNode;
    const tree = design(part({ overrideMass: 0.1, children: [appendage] }));
    expect(preflightAudit(tree, masses).findings).toEqual([]);
    const build = vi.fn(() => { throw new Error('No mass comparison is applicable'); });
    expect(readAuditMasses(design(part({ children: [appendage] })), build)).toEqual({});
    expect(build).not.toHaveBeenCalled();
  });

  it.each([
    [part({ materialName: 'Balsa', density: 10000 }), 'density', 'kg/m³'],
    [part({ children: [chute({ surfaceMaterialName: 'Ripstop nylon', surfaceDensity: 10 })] }), 'surfaceDensity', 'kg/m²'],
    [part({ children: [chute({ lineMaterialName: 'Thread (heavy-duty)', lineDensity: 10 })] }), 'lineDensity', 'kg/m'],
    [part({ children: [{ type: 'freeformfinset', id: 'fin', name: 'Fins', filletRadius: 0.01,
      filletMaterialName: 'Epoxy, unfilled (cured)', filletDensity: 50000 }] }), 'filletDensity', 'kg/m³'],
  ])('checks the named material family with the correct part kind and density units', (body, field, unit) => {
    const findings = preflightAudit(design(body), masses).findings;
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ kind: 'material-density', density: { field, unit } });
    expect(findings[0]!.reason).toContain(unit);
    const bad = findNode(design(body), findings[0]!.part.id)!;
    const good = updateNode(design(body), bad.id!, { [field]: field === 'density' ? 170
      : field === 'surfaceDensity' ? 0.067 : field === 'lineDensity' ? 0.0003 : 1150 });
    expect(kinds(good)).toEqual([]);
  });

  it.each(['small', 'Small'])('shows the corrected Paraline size in the line-density caution (%s)', spelling => {
    const cord = chute({ lineMaterialName: `Paraline ${spelling} IIIA (6.4 mm, 1.4 in)`, lineDensity: 10 });
    const [finding] = preflightAudit(design(part({ children: [cord] })), masses).findings;
    expect(finding?.reason).toContain('Paraline small IIIA (6.4 mm, 1/4 in)');
  });

  it('applies the type screen to known families too, without changing named-family findings', () => {
    expect(kinds(design(part({ children: [chute({ surfaceMaterialName: 'Mylar', surfaceDensity: 0.002 })] })))).toEqual(['material-density']);
    expect(kinds(design(part({ children: [chute({ lineMaterialName: 'Thread (heavy-duty)', lineDensity: 2 })] })))).toEqual(['material-density']);
    const result = preflightAudit(design(part({ children: [
      chute({ surfaceMaterialName: 'Paper\n[Warning.fake]', surfaceDensity: 90 }),
    ] })), {});
    expect(result.findings[0]!.reason).not.toContain('\n');
    expect(result.findings[0]!.reason).toContain('Check the material and units.');
  });

  it('does not guess a family for custom/unnamed densities or mix bulk, surface and line units', () => {
    const tree = design(part({ density: 10000, materialName: 'My lightweight layup',
      surfaceMaterialName: 'Ripstop nylon', surfaceDensity: 10 }));
    expect(kinds(tree)).toEqual([]);
    expect(preflightAudit(tree, masses).unknownMaterialCount).toBe(1);
    expect(kinds(design(part({ materialName: 'Balsa', density: 170 })))).toEqual([]);
  });

  it.each([undefined, 'Custom recovery fabric'])('screens zero recovery densities even without a known family (%s)', name => {
    const tree = design(part({ materialName: 'Cardboard', children: [
      chute({ surfaceMaterialName: name, surfaceDensity: 0, lineMaterialName: name, lineDensity: 0 }),
      { type: 'streamer', id: 'streamer', surfaceMaterialName: name, surfaceDensity: 0, deployEvent: 'apogee' },
      { type: 'shockcord', id: 'cord', lineMaterialName: name, lineDensity: 0 },
    ] }));
    const result = preflightAudit(tree, {});
    expect(result.unknownMaterialCount).toBe(0);
    expect(result.findings.map(f => [f.part.id, f.density?.field])).toEqual([
      ['chute', 'surfaceDensity'], ['chute', 'lineDensity'], ['streamer', 'surfaceDensity'], ['cord', 'lineDensity'],
    ]);
  });

  it.each([INITIAL_UNITS, IMPERIAL_UNITS])('screens Paper streamers and variant nylon names by type (%j)', units => {
    const tree = design(part({ children: [
      { type: 'streamer', id: 'paper', surfaceMaterialName: 'Paper', surfaceDensity: 90 },
      chute({ surfaceMaterialName: 'Rip stop nylon', surfaceDensity: 0.00006685 }),
    ] }));
    const before = structuredClone(tree);
    const result = preflightAudit(tree, {}, [], units);
    expect(result.findings.map(f => f.part.id)).toEqual(['paper', 'chute']);
    for (const finding of result.findings) {
      expect(finding).toMatchObject({ kind: 'material-density', tier: 'caution',
        density: { field: 'surfaceDensity', ...SURFACE_DENSITY_RANGE } });
      expect(finding.reason).toContain(noticeQuantity('surfaceDensity', finding.density!.value, units));
      expect(finding.reason).toContain('stability margin');
    }
    expect(tree).toEqual(before);
    const corrected = updateNode(updateNode(tree, 'paper', { surfaceDensity: 0.09 }), 'chute', { surfaceDensity: 0.06685 });
    expect(preflightAudit(corrected, {}).findings).toEqual([]);
  });

  it.each(['   ', '\n', '\u007f'])('names a blank or control-only recovery material generically (%j)', name => {
    const result = preflightAudit(design(part({ children: [
      { type: 'streamer', id: 'blank', surfaceMaterialName: name, surfaceDensity: 90 },
    ] })), {});
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]!.reason.startsWith('Canopy or streamer material: density')).toBe(true);
  });

  it.each([
    ['streamer', 'surfaceDensity', SURFACE_DENSITY_RANGE],
    ['shockcord', 'lineDensity', LINE_DENSITY_RANGE],
  ] as const)('screens unnamed %s densities at both type boundaries', (type, field, { min, max }) => {
    for (const value of [min, max, min - 1e-15, max + 1e-15]) {
      expect(kinds(design(part({ children: [{ type, id: 'custom', [field]: value }] })))).toEqual([]);
    }
    for (const value of [min / 2, max * 2]) {
      expect(kinds(design(part({ children: [{ type, id: 'custom', [field]: value }] })))).toEqual(['material-density']);
    }
  });

  it('leaves absent recovery densities and nonpositive bulk/fillet densities at kernel defaults', () => {
    const tree = design(part({ materialName: 'Balsa', density: 0, children: [
      chute({ surfaceMaterialName: 'Ripstop nylon', lineMaterialName: 'Thread (heavy-duty)' }),
      { type: 'freeformfinset', id: 'fin', materialName: 'Balsa', density: -1, filletRadius: 0.01,
        filletMaterialName: 'Epoxy, unfilled (cured)', filletDensity: 0 },
    ] }));
    expect(preflightAudit(tree, {})).toEqual({ findings: [], uncheckedMassParts: [], unknownMaterialCount: 0 });
  });

  it.each(['fairing', 'protuberance', 'masscomponent', 'stage', 'parachute', 'streamer', 'shockcord'] as const)(
    'does not screen inert bulk material fields on %s', type => {
      const node = { ...part({ materialName: 'Balsa', density: 10000 }), type } as unknown as ComponentNode;
      const result = preflightAudit(design(node), {});
      expect(result.findings).toEqual([]);
      expect(result.unknownMaterialCount).toBe(0);
    });

  it('flags both sides of the density screening range, leaving its endpoints unflagged', () => {
    for (const density of [16, 7551]) {
      expect(kinds(design(part({ materialName: 'Balsa', density })))).toEqual(['material-density']);
    }
    for (const density of [17, 170, 7550]) {
      expect(kinds(design(part({ materialName: 'Balsa', density })))).toEqual([]);
    }
  });

  it('flags no parachute/streamer, but does not call a fitted device safe', () => {
    const tree: RocketTree = { components: [{ type: 'stage', id: 'stage', name: 'Airframe', children: [part()] }] };
    expect(preflightAudit(tree, {}).findings).toEqual([expect.objectContaining({
      kind: 'no-recovery', tier: 'danger', part: { id: 'stage', name: 'Airframe' },
    })]);
    expect(kinds(design())).toEqual([]);
    expect(kinds(design(part({ children: [{ ...chute(), type: 'streamer' }] })))).toEqual([]);
  });

  it('reads Never from the effective configuration, defaults/folds exactly as the kernel does', () => {
    const tree = design();
    const projected = resolveFlightState(tree, [], null, { deployments: {
      chute: { deployEvent: 'NEVER', deployAltitude: 200, deployDelay: 0 },
    } }, {}).tree;
    expect(preflightAudit(projected, masses).findings).toEqual([expect.objectContaining({
      kind: 'no-deployment', tier: 'danger', part: { id: 'chute', name: 'Main' }, target: 'deployment',
    })]);
    for (const event of [undefined, 'apogee', 'ALTITUDE', 'launch', 'ejection', 'lowerstageseparation']) {
      expect(kinds(updateNode(projected, 'chute', { deployEvent: event }))).toEqual([]);
    }
    expect(findNode(tree, 'chute')!['deployEvent']).toBe('apogee');
  });

  it('references an existing no-recovery design warning instead of repeating it', () => {
    const tree: RocketTree = { components: [{ type: 'stage', id: 's' }] };
    const result = preflightAudit(tree, {}, ['[Warning.NO_RECOVERY_DEVICE]: already reported']);
    expect(result.findings).toEqual([expect.objectContaining({ kind: 'existing-recovery-note',
      tier: 'information', target: 'design-notes' })]);
    expect(result.findings[0]!.reason).not.toContain('comes down');
  });
});

describe('computed mass evidence is read-only', () => {
  it('accepts an explicit CG without its subtree flag when the whole-airframe mass replaces the contents (real kernel)', () => {
    const tree = defaultTree();
    const stage = tree.components[0]!;
    stage['overrideMass'] = 0.5;
    stage['overrideSubcomponentsMass'] = true;
    stage['overrideCGX'] = 0.2;
    stage['overrideSubcomponentsCG'] = false;
    const rocket = OrkRocket.buildTree(engineTree(tree));
    // The explicitly stated position, within 1 nm; not a stored physics result.
    expect(rocket.staticInfo().cgEmpty).toBeCloseTo(0.2, 9);
    expect(kinds(tree)).not.toContain('whole-mass-without-cg');
  });

  it('builds only for comparable overrides, clears them on a copy and never resets the engine', () => {
    const tree = design(part({ overrideMass: 2 }));
    const before = structuredClone(tree);
    const build = vi.fn((copy: RocketTree) => {
      expect(findNode(copy, 'body')!['overrideMass']).toBeUndefined();
      return { componentInfo: () => ({ mass: 0.1 }), release: vi.fn() };
    });
    expect(readAuditMasses(tree, build)).toEqual({ body: 0.1 });
    expect(build).toHaveBeenCalledTimes(1);
    expect(tree).toEqual(before);
    readAuditMasses(design(), build);
    expect(build).toHaveBeenCalledTimes(1);
    expect(readAuditMasses(tree, () => { throw new Error('cannot build'); })).toEqual({ body: null });
    expect(readAuditMasses(tree, () => ({ componentInfo: () => { throw new Error('cannot read'); }, release: vi.fn() }))).toEqual({ body: null });
  });

  it.each(['rounded', 'airfoil'])('reads all freeform fins together with %s profile, leaving the flown handle intact', profile => {
    const tree = defaultTree();
    const body = tree.components[0]!.children!.find(n => n.type === 'bodytube')!;
    const fins: ComponentNode = { type: 'freeformfinset', id: 'free', name: 'Freeform fins', finCount: 3,
      crossSection: profile, thickness: 0.003, density: 630, overrideMass: 0.5,
      points: [[0, 0], [0.02, 0.055], [0.07, 0.045], [0.12, 0]] };
    body.children!.push(fins);
    const flown = OrkRocket.buildTree(engineTree(tree));
    const before = flown.staticInfo();
    const baseline = readAuditMasses(tree);
    const unoverridden = OrkRocket.buildTree(engineTree(updateNode(tree, 'free', { overrideMass: undefined })));
    const fullSetMass = unoverridden.componentInfo('free').mass;
    // Independent public-handle read, within 0.5 micrograms across kernel runtimes.
    expect(baseline.free).toBeCloseTo(fullSetMass, 9);
    expect(baseline.free).toBeGreaterThan(0);
    expect(baseline.free).toBeLessThan(0.5);
    expect(preflightAudit(tree, baseline).findings).toContainEqual(expect.objectContaining({ kind: 'mass-ratio', part: { id: 'free', name: 'Freeform fins' } }));
    // Differential reads from the same untouched handle, not hard-coded kernel floats.
    expect(flown.staticInfo()).toEqual(before);
    expect(flown.componentInfo('free').mass).toBeCloseTo(0.5, 9); // Sub-microgram tolerance on a stated 500 g mass.
    expect(fins.overrideMass).toBe(0.5);
  });

  it.each(['rounded', 'airfoil'])('allows a moderate full-set freeform-fin override with %s profile', profile => {
    const tree = defaultTree();
    const body = tree.components[0]!.children!.find(n => n.type === 'bodytube')!;
    body.children!.push({ type: 'freeformfinset', id: 'free', name: 'Freeform fins', finCount: 3,
      crossSection: profile, thickness: 0.003, density: 630, overrideMass: 0.1,
      points: [[0, 0], [0.02, 0.055], [0.07, 0.045], [0.12, 0]] });
    expect(preflightAudit(tree, readAuditMasses(tree)).findings).not.toContainEqual(
      expect.objectContaining({ kind: 'mass-ratio', part: { id: 'free', name: 'Freeform fins' } }),
    );
  });

  it('leaves a seeded C6 flight byte-identical before and after the audit', () => {
    let tree = defaultTree();
    tree = updateNode(tree, tree.components[0]!.children![0]!.id!, { overrideMass: 0.025 });
    const flown = OrkRocket.buildTree(engineTree(tree));
    flown.setMotorById(motorMounts(tree)[0]!.id!, {
      designation: 'C6', diameter: 0.018, length: 0.07,
      times: [0, 0.2, 1.8], thrusts: [0, 14, 0], masses: [0.024, 0.02, 0.0122], cgX: 0.035, ejectionDelay: 5,
    });
    flown.setRogersModifiedBarrowman(true);
    flown.setSupersonicAero(true);
    const options: SimulationOptions = { windAverage: 0, windStdDeviation: 0, randomSeed: 123, series: 'full' };
    const before = flown.simulate(options);
    expect(before.series.time.length).toBeGreaterThan(20);
    expect(before.series['Cdf']).toBeDefined();
    expect(before.series['tc']).toBeUndefined();
    preflightAudit(tree, readAuditMasses(tree));
    const after = flown.simulate(options);
    // Same-runtime differential comparison: no stored exact floating-point oracle.
    // TYPE_COMPUTATION_TIME is intentionally not in the engine's full series.
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));
  });
});
it('Dec21:BX-6 exempts only the zero override on a RockSim base extension behind a weighed cone', () => {
  const behind = (cone: Record<string, unknown>, tube: Record<string, unknown>) => {
    const tree = design(part({ overrideMass: 0, ...tube }));
    tree.components[0]!.children!.unshift({ type: 'nosecone', id: 'cone', name: 'Nose', length: 0.1, aftRadius: 0.02, thickness: 0.001, ...cone } as ComponentNode);
    return tree;
  };
  const ratio = (tree: RocketTree) => preflightAudit(tree, masses).findings.filter(f => f.kind === 'mass-ratio' && f.part.id === 'body').length;
  const extension = behind({ overrideMass: 0.9 }, { rktBaseExtension: true });
  expect(ratio(extension)).toBe(0);
  // A .ork round trip keeps the name and the zero, not the mark.
  const legacy = { name: 'Nose base extension', outerRadius: 0.02, position: { method: 'top', offset: 0 } };
  expect(ratio(behind({ overrideMass: 0.9 }, legacy))).toBe(0);
  expect(ratio(behind({ overrideMass: 0.9, name: 'Renamed cone' }, legacy))).toBe(0);
  expect(ratio(behind({ overrideMass: 0.9 }, { name: 'Payload bay' }))).toBe(1);
  expect(ratio(behind({ overrideMass: 0.9 }, { ...legacy, name: 'Avionics base extension', outerRadius: 0.025 }))).toBe(1);
  expect(ratio(behind({ overrideMass: 0.9 }, { ...legacy, position: { method: 'top', offset: 0.05 } }))).toBe(1);
  expect(ratio(behind({ overrideMass: 0.9 }, { ...legacy, thickness: 0.003 }))).toBe(1);
  // With the cone back on its computed weight, the extension's weight is missing.
  expect(ratio(behind({}, { rktBaseExtension: true }))).toBe(1);
  expect(ratio(updateNode(extension, 'body', { overrideMass: 0.001 }))).toBe(1);
  expect(preflightAudit(design(part({ overrideMass: 0 })), masses).findings)
    .toContainEqual(expect.objectContaining({ kind: 'mass-ratio' }));
});

it.each(['own', 'ancestor', 'none'])('Dec21:BX-21 describes a suspect density with %s mass override', override => {
  const body = part({ materialName: 'Cardboard', density: 100_000, ...(override === 'own' ? { overrideMass: 0.1 } : {}) });
  const tree = design(body, override === 'ancestor' ? { overrideMass: 0.2, overrideSubcomponentsMass: true } : {});
  const note = preflightAudit(tree, masses).findings.find(finding => finding.kind === 'material-density');
  expect(note?.reason).toContain(override === 'none' ? 'changes computed weight' : 'mass override covers this part');
  // One weight for a whole stage still takes its balance point from the parts inside it.
  expect(note?.reason.includes('still move the balance point')).toBe(override === 'ancestor');
});

it('Dec21:BX-21 says when a covered density still moves the balance point', () => {
  const reasons = (child: Record<string, unknown>, stage: Partial<ComponentNode> = {}) =>
    preflightAudit(design(part({ children: [{ id: 'child', name: 'Child', ...child } as ComponentNode] }), stage), masses)
      .findings.filter(f => f.kind === 'material-density').map(f => f.reason).join(' ');
  const fins = { type: 'trapezoidfinset', filletRadius: 0.005, filletMaterialName: 'Balsa', filletDensity: 100_000, overrideMass: 0.1 };
  const balance = 'It can still move the balance point';
  expect(reasons(fins)).toContain(balance);
  expect(reasons({ ...fins, overrideCGX: 0.02 })).not.toContain(balance);
  // One density for fin and tab scales both: nothing moves. Nor does a tube that pins the weight of what is inside it.
  expect(reasons({ type: 'trapezoidfinset', materialName: 'Balsa', density: 100_000, overrideMass: 0.1 })).toMatch(/covers this part(?!.*still move)/);
  const canopy = { type: 'parachute', deployEvent: 'apogee', surfaceDensity: 5 };
  expect(reasons({ ...canopy, overrideMass: 0.1 })).toMatch(/covers this part(?!.*still move)/);
  const whole = { overrideMass: 1, overrideSubcomponentsMass: true };
  expect(reasons(canopy, whole)).toContain(balance);
  expect(reasons(canopy, { ...whole, overrideCGX: 0.3, overrideSubcomponentsCG: true })).toMatch(/covers this part(?!.*still move)/);
  // Its own weight as well, or a weight further out with a balance point, settles it.
  expect(reasons({ ...canopy, overrideMass: 0.1 }, whole)).toMatch(/covers this part(?!.*still move)/);
  expect(reasons(fins, whole)).toContain(balance);
  const pods = { type: 'podset', ...whole, children: [{ type: 'bodytube', id: 'pod', name: 'Pod', length: 0.1, outerRadius: 0.01,
    thickness: 0.001, materialName: 'Cardboard', density: 100_000 }] };
  expect(reasons(pods)).toContain(balance);
  expect(reasons(pods, { overrideCGX: 0.3, overrideSubcomponentsCG: true })).toMatch(/covers this part(?!.*still move)/);
  expect(reasons(pods, { ...whole, overrideCGX: 0.3 })).toMatch(/covers this part(?!.*still move)/);
  // A group with a balance point but no weight of its own still counts by its weight in the stage's average.
  const heavy = { type: 'innertube', id: 'heavy', name: 'Heavy', length: 0.1, outerRadius: 0.01, thickness: 0.001, materialName: 'Cardboard', density: 100_000 };
  const grouped = (body: Partial<ComponentNode>, child: Record<string, unknown>) =>
    preflightAudit(design(part({ ...body, children: [child as ComponentNode] }), whole), masses)
      .findings.filter(f => f.kind === 'material-density').map(f => f.reason).join(' ');
  const pinned = { overrideCGX: 0.2, overrideSubcomponentsCG: true };
  expect(grouped(pinned, heavy)).toContain(balance);
  expect(grouped({ ...pinned, overrideMass: 0.2 }, heavy)).toContain(balance);
  expect(grouped({}, { ...pods, overrideMass: undefined, overrideSubcomponentsMass: undefined, ...pinned })).toContain(balance);
  expect(grouped(pinned, { ...heavy, overrideMass: 0.1 })).toMatch(/covers this part(?!.*still move)/);
  const cord = { type: 'shockcord', lineMaterialName: 'Elastic cord (flat 25 mm, 1 in)', lineDensity: 0.0016 };
  expect(reasons(cord)).toMatch(/suspect low density(?!.*covers this part)/);
  expect(reasons({ ...cord, overrideMass: 0.1 })).toMatch(/suspect low density.*covers this part/);
});
