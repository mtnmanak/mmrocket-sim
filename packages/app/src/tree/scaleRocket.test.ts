import { describe, expect, it } from 'vitest';
import type { ComponentNode, ComponentPosition, RocketTree } from '@online-openrocket/engine';
import { OrkRocket } from '@online-openrocket/engine';
import {
  maxBodyDiameter, mountBore, previewMounts, rocketLength, scaleRocket, scaledFinProblems,
} from './scaleRocket.js';
import { engineTree, findNode } from './treeModel.js';
import { axialLength, startFromPosition } from './position.js';
import { FIELDS, MIN_POSITIVE_DIMENSION_M } from './schema.js';
import { sanitizeTree } from './sanitize.js';
import { OVERRIDE_INCLUDES_MOTOR, retireIncludedMotorFigure } from '../services/statedLaunchWeight.js';
import { INITIAL_UNITS, IMPERIAL_UNITS } from '../prefs/units.js';

it.each([0.001, undefined])('Dec21:S13b-g2 keeps custom roughness and names the scaled limit (fin wall %s)', thickness => {
  const tree: RocketTree = { components: [{ type: 'bodytube', outerRadius: 0.006, thickness: 0.001, children: [
    { id: 'fin', type: 'tubefinset', name: 'Tube fins', outerRadius: 0.006, thickness,
      finish: 'roughunfinished', surfaceRoughness: 400e-6 },
    { id: 'lug', type: 'launchlug', outerRadius: 0.006, thickness: 0.001, surfaceRoughness: 400e-6 },
  ] }] };
  const scaled = scaleRocket(tree, 0.5);
  expect(findNode(scaled.tree, 'fin')?.surfaceRoughness).toBe(400e-6);
  expect(findNode(scaled.tree, 'lug')?.surfaceRoughness).toBe(400e-6);
  expect(scaled.componentNotes).toEqual([expect.stringMatching(/Tube fins.*400 µm.*250 µm.*Rough unfinished \(250 µm\)/)]);
  expect(scaled.needsAttention).toBe(true);
  expect(findNode(tree, 'fin')?.surfaceRoughness).toBe(400e-6);
});

it.each([[1.05, true, true], [0.98, true, false], [1.05, false, false]] as const)(
  'Dec21:S13b-g1 uses the scaled outside diameter only with an assumed bore (%s ×, assumed %s)',
  (factor, boreAssumed, fits) => {
    const tree: RocketTree = { components: [{ type: 'bodytube', id: 'b', name: 'Motor tube',
      outerRadius: 0.027, thickness: 0.002, motorMount: true, boreAssumed }] };
    const options = { assignedMotorDiameters: { b: 0.054 } };
    expect(previewMounts(tree, factor, options)[0]?.motorStillFits).toBe(fits);
    const scaled = scaleRocket(tree, factor, options);
    expect(scaled.needsAttention).toBe(!fits);
    const warning = scaled.notes.find(note => note.includes('no longer fits'));
    if (fits) expect(warning).toBeUndefined();
    else expect(warning).toContain(boreAssumed ? 'outside diameter' : 'bore');
  },
);

it('Dec21:S13b-g1 judges an assumed inner tube against the bore chosen in Scale', () => {
  const tree: RocketTree = { components: [{ type: 'bodytube', outerRadius: 0.04, thickness: 0.002, children: [
    { type: 'innertube', id: 'mount', name: 'Motor tube', outerRadius: 0.027, thickness: 0.002,
      motorMount: true, boreAssumed: true },
  ] }] };
  const options = { assignedMotorDiameters: { mount: 0.054 }, mountChoices: { mount: { boreMm: 38 } } };
  expect(previewMounts(tree, 1.05, options)[0]).toMatchObject({
    finalBoreMm: 38, verdict: 'resized', motorFitOutsideMm: null, motorStillFits: false,
  });
  expect(scaleRocket(tree, 1.05, options).notes).toContainEqual(expect.stringMatching(/no longer fits the 38 mm .*bore/));
});

it.each([0, 0.001])('S3b-b1 bounds a four-ring mount using its scaled offset (%s m)', radialPosition => {
  const tree: RocketTree = { components: [{ type: 'bodytube', id: 'body', length: 0.2,
    outerRadius: 0.016, thickness: 0.001, children: [{ type: 'innertube', id: 'mount', motorMount: true,
      outerRadius: 0.0055, thickness: 0.0005, length: 0.1, cluster: '4-ring', clusterScale: 1,
      radialPosition, radialDirection: 0, clusterRotation: 0 }] }] };
  const [mount] = previewMounts(tree, 2, { mountChoices: { mount: { boreMm: 29 } } });
  expect(mount!.maxBoreMm).toBeGreaterThan(20);
  expect(mount!.maxBoreMm).toBeLessThan(29);
  if (radialPosition === 0) expect(mount!.maxBoreMm).toBeCloseTo(60 / (1 + Math.SQRT2) - 2, 6);
  else expect(mount!.maxBoreMm).toBeLessThan(60 / (1 + Math.SQRT2) - 2);
});

it('W3C r2 refuses an over-limit mount choice at the Scale writer', () => {
  const mount: ComponentNode = { type: 'innertube', id: 'mount', name: 'Four-ring mount', motorMount: true,
    outerRadius: 0.0055, thickness: 0.0005, length: 0.1, cluster: '4-ring', clusterScale: 1 };
  const tree: RocketTree = { components: [{ type: 'bodytube', length: 0.2,
    outerRadius: 0.016, thickness: 0.001, children: [mount] }] };
  const refused = scaleRocket(tree, 2, { mountChoices: { mount: { boreMm: 29 } } });
  expect(refused.tree).toBe(tree);
  expect(refused.factor).toBe(1);
  expect(refused.needsAttention).toBe(true);
  expect(refused.notes.join(' ')).toMatch(/Four-ring mount.*does not fit/);
  const accepted = scaleRocket(tree, 2, { mountChoices: { mount: { boreMm: 22 } } });
  expect(mountBore(findNode(accepted.tree, 'mount')!)).toBeCloseTo(0.022, 9);
});

it.each([
  ['54 mm at a 26 mm offset', false, 54, 48],
  ['29 mm in a filled host', true, 29, 0],
  ['positive sub-tolerance bore in a filled host', true, 1e-7, 0],
] as const)('W3C r3 refuses %s at the Scale writer', (_label, filled, boreMm, limitMm) => {
  const tree: RocketTree = { components: [{ type: 'bodytube', length: 0.2,
    outerRadius: 0.027, thickness: 0.001, filled, children: [{ type: 'innertube', id: 'mount',
      length: 0.1, motorMount: true, outerRadius: 0.01, thickness: 0.001, radialPosition: 0.013 }] }] };
  const opts = { mountChoices: { mount: { boreMm } } };
  expect(previewMounts(tree, 2, opts)[0]!.maxBoreMm).toBeCloseTo(limitMm, 9);
  const result = scaleRocket(tree, 2, opts);
  expect(result.tree).toBe(tree);
  expect(result).toMatchObject({ factor: 1, needsAttention: true });
  expect(result.notes.join(' ')).toContain('does not fit');
});

it('W3C r3 measures an absolutely placed mount against its transition host, as a relative one', () => {
  // Codex W3C r3: the clearance code fed an ABSOLUTE station (410 mm after 2x)
  // into the transition-local profile, clamped it to the aft end, and allowed a
  // bore the same physical placement written relatively refused.
  const limitFor = (position: ComponentPosition) => {
    const tree: RocketTree = { components: [
      { type: 'bodytube', id: 'body', length: 0.2, outerRadius: 0.03, thickness: 0.001 },
      { type: 'transition', id: 'tail', length: 0.2, foreRadius: 0.03, aftRadius: 0.016, thickness: 0.001,
        shape: 'conical', children: [{ type: 'innertube', id: 'mount', motorMount: true, outerRadius: 0.0055,
          thickness: 0.0005, length: 0.04, cluster: '4-ring', clusterScale: 1, position }] }] };
    return previewMounts(tree, 2, { mountChoices: { mount: { boreMm: 29 } } })[0]!.maxBoreMm;
  };
  const relative = limitFor({ method: 'top', offset: 0.005 });
  expect(relative).not.toBeNull();
  expect(limitFor({ method: 'absolute', offset: 0.205 })).toBeCloseTo(relative!, 6);
});

it.each([
  ['transition', false, 188],
  ['nosecone', false, 68],
  ['transition', true, 0],
  ['nosecone', true, 0],
] as const)('limits a direct mount inside an imported %s (filled %s)', (type, filled, maxBoreMm) => {
  const tree: RocketTree = { components: [{ type: 'stage', children: [
    { type, filled, shape: 'conical', length: 0.1, foreRadius: 0.05, aftRadius: 0.05, thickness: 0.002,
      children: [{ type: 'innertube', id: 'mount', length: 0.01, outerRadius: 0.01, thickness: 0.001,
        position: { method: 'top', offset: 0.04 }, motorMount: true }] },
  ] }] };
  const preview = previewMounts(tree, 2, { mountChoices: { mount: { boreMm: 200 } } })[0]!;
  if (maxBoreMm === 0) expect(preview.maxBoreMm).toBe(0);
  else expect(preview.maxBoreMm).toBeCloseTo(maxBoreMm, 9);
  expect(preview.inSolidTube).toBe(filled);
  expect(preview.finalBoreMm).toBeGreaterThan(preview.maxBoreMm!);
});

it.each([
  ['transition', 'aftShoulder', false, 'top', 0.18],
  ['transition', 'foreShoulder', false, 'top', -0.02],
  ['nosecone', 'shoulder', false, 'top', 0.18],
  ['nosecone', 'shoulder', true, 'top', -0.02],
  ['transition', 'aftShoulder', false, 'absolute', 0.38],
] as const)('uses the overlapping %s %s bore (flipped %s, %s position) in Scale', (type, prefix, flipped, method, offset) => {
  const host: ComponentNode = { type, id: 'host', flipped, shape: 'conical', length: 0.2,
    foreRadius: 0.025, aftRadius: 0.025, thickness: 0.001,
    [`${prefix}Length`]: 0.04, [`${prefix}Radius`]: 0.02, [`${prefix}Thickness`]: 0.001,
    children: [{ type: 'innertube', id: 'mount', length: 0.04, outerRadius: 0.01, thickness: 0.001,
      position: { method, offset }, motorMount: true }] };
  const lead: ComponentNode = { type: 'bodytube', id: 'lead', length: 0.2, outerRadius: 0.025, thickness: 0.001 };
  const tree: RocketTree = { components: [{ type: 'stage', children: method === 'absolute' ? [lead, host] : [host] }] };
  const opts = { mountChoices: { mount: { boreMm: 75 } } };
  const [preview] = previewMounts(tree, 2, opts);
  // The scaled shoulder bore is 76 mm. The mount adds 4 mm of wall to its
  // selected bore, so a 75 mm choice has a 79 mm OD and overlaps the shoulder.
  expect(preview!.maxBoreMm).toBeCloseTo(72, 9);
  expect(preview!.finalBoreMm).toBeGreaterThan(72);
  const result = scaleRocket(tree, 2, opts);
  expect(result.tree).toBe(tree);
  expect(result).toMatchObject({ factor: 1, needsAttention: true });
});

it.each([
  ['stops at the shoulder joint', 0.16, 0.001, false, 92],
  ['crosses an unknown shoulder wall', 0.18, 0, false, null],
  ['reaches the distal cap', 0.2, 0.001, true, 0],
] as const)('checks a mount that %s', (_case, offset, aftShoulderThickness, aftShoulderCapped, maxBoreMm) => {
  const tree: RocketTree = { components: [{ type: 'stage', children: [{
    type: 'transition', shape: 'conical', length: 0.2, foreRadius: 0.025, aftRadius: 0.025, thickness: 0.001,
    aftShoulderLength: 0.04, aftShoulderRadius: 0.02, aftShoulderThickness, aftShoulderCapped,
    children: [{ type: 'innertube', id: 'mount', length: 0.04, outerRadius: 0.01, thickness: 0.001,
      position: { method: 'top', offset }, motorMount: true }],
  }] }] };
  const preview = previewMounts(tree, 2)[0]!;
  if (maxBoreMm === null) expect(preview.maxBoreMm).toBeNull();
  else expect(preview.maxBoreMm).toBeCloseTo(maxBoreMm, 9);
});

it.each([
  ['single', 0, 1, 48],
  ['double', 0, 1, 22],
  ['double', Math.PI / 2, 1, 35],
  ['double', 0, 1.6, 16],
] as const)('sizes %s mount instances against the wall at rotation %f and spacing factor %f', (cluster, clusterRotation, clusterScale, maxBoreMm) => {
  const tree: RocketTree = { components: [{ type: 'stage', children: [
    { type: 'bodytube', outerRadius: 0.027, thickness: 0.001, length: 0.2,
      children: [{ type: 'innertube', id: 'mount', length: 0.07, outerRadius: 0.01, thickness: 0.001,
        radialPosition: 0.013, radialDirection: 0.6, cluster, clusterRotation, clusterScale, motorMount: true }] },
  ] }] };
  const preview = previewMounts(tree, 2)[0]!;
  expect(preview.maxBoreMm).toBeCloseTo(maxBoreMm, 9);
});

it('HF17 refuses a coordinate overflow even when the original outline crosses itself', () => {
  const tree: RocketTree = { components: [{ type: 'freeformfinset', name: 'Legacy fin',
    points: [[0, 0], [900, 100], [0, 100], [900, 0]] }] };
  expect(scaledFinProblems(tree, 2).join(' ')).toMatch(/Legacy fin.*coordinate limit/);
  expect(scaledFinProblems(tree, 1)).toEqual([]);
});

it.each(['', '  '])('HF17 r2 names a blank legacy fin and checks newly introduced simulator clamps (%j)', name => {
  const tree: RocketTree = { components: [{ type: 'freeformfinset', name,
    points: [[0, 0], [1.5, 0.2], [0, 0.2], [1.5, 0]] }] };
  expect(scaledFinProblems(tree, 1)).toEqual([]);
  expect(scaledFinProblems(tree, 2).join(' ')).toMatch(/Fin set “Freeform fins”.*simulator would change/);
  tree.components[0]!.points = [[0, 0], [600, 100], [700, 0]];
  expect(scaledFinProblems(tree, 2).join(' ')).toMatch(/Fin set “Freeform fins”.*coordinate limit/);
});

it.each([INITIAL_UNITS, IMPERIAL_UNITS])('pairs post-Scale dimensions and motor-fit notices (%j)', units => {
  const tree: RocketTree = { components: [{ type: 'bodytube', id: 'body', length: 0.5,
    outerRadius: 0.0254, thickness: 0.001, children: [{ type: 'innertube', id: 'mount',
      name: 'Mount', motorMount: true, length: 0.1, outerRadius: 0.016875, thickness: 0.001 }] }] };
  const text = scaleRocket(tree, 2, { units, snapMounts: true, assignedMotorDiameters: { mount: 0.064 } }).notes.join(' ');
  expect(text).toContain(units.length === 'mm'
    ? '500 mm (19.685 in) long and 50.8 mm (2 in) across becomes 1000 mm (39.37 in) and 101.6 mm (4 in)'
    : '19.685 in (500 mm) long and 2 in (50.8 mm) across becomes 39.37 in (1000 mm) and 4 in (101.6 mm)');
  expect(text).toContain(units.motorDimensions === 'mm'
    ? '31.75 mm (1.25 in) bore becomes 63.5 mm (2.5 in)'
    : '1.25 in (31.75 mm) bore becomes 2.5 in (63.5 mm)');
  expect(text).toContain(units.motorDimensions === 'mm'
    ? '64 mm (2.52 in) motor loaded in it no longer fits the 54 mm (2.126 in) bore'
    : '2.52 in (64 mm) motor loaded in it no longer fits the 2.126 in (54 mm) bore');
  expect(text).toContain(units.motorDimensions === 'mm'
    ? 'scaled 63.5 mm (2.5 in) bore still takes it' : 'scaled 2.5 in (63.5 mm) bore still takes it');
  expect(text).toContain('standard 54 mm'); // A class name keeps its fixed label.
  const chosen = scaleRocket(tree, 2, { units, mountChoices: { mount: { boreMm: 64 } } }).notes.join(' ');
  expect(chosen).toContain(units.motorDimensions === 'mm'
    ? '64 mm (2.52 in) mount you chose' : '2.52 in (64 mm) mount you chose');
});

describe('F2 scale regressions', () => {
  it.each(['__proto__', 'constructor', 'toString'])('uses no inherited mount choice for %s', id => {
    const tree: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'innertube', id, motorMount: true, outerRadius: 0.015, thickness: 0.0005, length: 0.1 },
    ] }] };
    const [preview] = previewMounts(tree, 2, { mountChoices: {} });
    expect(preview?.finalBoreMm).toBeCloseTo(58, 9);
    expect(preview?.targetBoreMm).toBeNull();
    expect(() => scaleRocket(tree, 2, { mountChoices: {} })).not.toThrow();
    expect(mountBore(findNode(scaleRocket(tree, 2).tree, id)!) * 1000).toBeCloseTo(58, 9);
  });
  it.each(['fore', 'aft'] as const)('keeps a mutually automatic %s transition bore unknown', (side) => {
    const mount: ComponentNode = { type: 'innertube', id: 'm', motorMount: true,
      outerRadius: 0.015, thickness: 0.0005, length: 0.15 };
    const host: ComponentNode = { type: 'transition', length: 0.2, thickness: 0.001,
      [side === 'fore' ? 'aftRadius' : 'foreRadius']: 0.05,
      children: [{ type: 'tubecoupler', thickness: 0.001, length: 0.2, children: [mount] }] };
    const neighbour: ComponentNode = { type: 'transition', length: 0.05,
      [side === 'fore' ? 'foreRadius' : 'aftRadius']: 0.03 };
    const tree: RocketTree = { components: [{ type: 'stage',
      children: side === 'fore' ? [neighbour, host] : [host, neighbour] }] };
    const preview = previewMounts(tree, 2, { snapMounts: true })[0]!;
    expect(preview.maxBoreMm).toBeNull();
    expect(preview.inSolidTube).toBe(false);
  });
  it('clamps a coupler span to a zero-length transition before measuring its bore', () => {
    const tree: RocketTree = { components: [{ type: 'stage', children: [{
      type: 'transition', length: 0, foreRadius: 0.01, aftRadius: 0.05, thickness: 0.001,
      children: [{ type: 'tubecoupler', thickness: 0.001, length: 0.05,
        position: { method: 'bottom', offset: 0 }, children: [{ type: 'innertube', id: 'm',
          motorMount: true, outerRadius: 0.015, thickness: 0.0005, length: 0.04 }] }],
    }] }] };
    // At x = 0 the shell radius is 50 mm, less 1 + 1 + 0.5 mm of walls.
    expect(previewMounts(tree, 1)[0]!.maxBoreMm).toBeCloseTo(95, 9);
  });
  it.each([
    [{ boreMm: 54 }, false, 48],
    [{ boreMm: 196 }, false, 190],
    ['nearest', false, 146],
    [undefined, true, 146],
  ] as const)('measures automatic couplers after enclosing mount choice %j (snap %s)', (outer, snapMounts, max) => {
    const tree: RocketTree = { components: [{ type: 'bodytube', outerRadius: 0.15, thickness: 0.001,
      children: [{ type: 'innertube', id: 'outer', motorMount: true, outerRadius: 0.04,
        thickness: 0.001, children: [{ type: 'tubecoupler', thickness: 0.001,
          children: [{ type: 'innertube', id: 'inner', motorMount: true, outerRadius: 0.015,
            thickness: 0.0005 }] }] }] }] };
    const original = structuredClone(tree);
    const opts = { snapMounts, mountChoices: { ...(outer === undefined ? {} : { outer }), inner: { boreMm: 98 } } };
    const preview = previewMounts(tree, 2, opts).find(m => m.id === 'inner')!;
    // Two scaled coupler walls (4 mm) plus two inner-mount walls (2 mm).
    expect(preview.maxBoreMm).toBeCloseTo(max, 9);
    expect(preview.finalBoreMm).toBe(98);
    const applied = scaleRocket(tree, 2, opts);
    if (max === 48) {
      expect(applied.tree).toBe(tree);
      expect(applied.notes.join(' ')).toContain('does not fit');
    } else {
      expect(mountBore(findNode(applied.tree, 'outer')!) * 1000 - 6).toBeCloseTo(max, 9);
      expect(mountBore(findNode(applied.tree, 'inner')!) * 1000).toBeCloseTo(98, 9);
    }
    expect(tree).toEqual(original);
  });
  it('uses every enclosing choice through successive automatic couplers', () => {
    const tree: RocketTree = { components: [{ type: 'bodytube', outerRadius: 0.15, thickness: 0.001,
      children: [{ type: 'innertube', id: 'outer', motorMount: true, outerRadius: 0.04, thickness: 0.001,
        children: [{ type: 'tubecoupler', thickness: 0.001, children: [{ type: 'innertube', id: 'middle',
          motorMount: true, outerRadius: 0.02, thickness: 0.0005, children: [{ type: 'tubecoupler',
            thickness: 0.0005, children: [{ type: 'innertube', id: 'inner', motorMount: true,
              outerRadius: 0.01, thickness: 0.0005 }] }] }] }] }] }] };
    const previews = previewMounts(tree, 2, { mountChoices: {
      outer: { boreMm: 54 }, middle: { boreMm: 38 }, inner: { boreMm: 29 },
    } });
    expect(previews.find(m => m.id === 'middle')!.maxBoreMm).toBeCloseTo(48, 9);
    expect(previews.find(m => m.id === 'inner')!.maxBoreMm).toBeCloseTo(34, 9);
  });
  it('does not report a repaired CG when a launch-weight override is discarded', () => {
    const result = scaleRocket({ components: [{ type: 'stage', name: 'Stage',
      [OVERRIDE_INCLUDES_MOTOR]: 'M787', overrideCGX: 15 }] }, 100);
    expect(result.tree.components[0]!['overrideCGX']).toBeUndefined();
    expect(result.notes.join(' ')).toContain('lost');
    expect(result.notes.join(' ')).not.toContain('1500');
  });
  it.each([
    ['solid airframe', { filled: true }, 0, true],
    ['zero bore', { thickness: 0.027 }, 0, false],
    ['sub-mm bore', { outerRadius: 0.0013, thickness: 0.001 }, 0.2, false],
  ] as const)('bounds an automatic coupler inside a %s without a print floor', (_name, fields, max, solid) => {
    const mount: ComponentNode = { type: 'innertube', id: 'mount', motorMount: true,
      outerRadius: 0.0002, thickness: 0.0001, length: 0.1 };
    const tree: RocketTree = { components: [{ type: 'bodytube', id: 'body', outerRadius: 0.027,
      thickness: 0.001, ...fields, children: [{ type: 'tubecoupler', id: 'coupler', thickness: 0.0001,
        children: [mount] }] }] };
    const preview = previewMounts(tree, 1)[0]!;
    expect(preview.maxBoreMm).not.toBeNull();
    expect(preview.maxBoreMm).toBeCloseTo(max, 9);
    expect(preview.inSolidTube).toBe(solid);
  });
  it('scales a neighbourless transition before resolving its automatic coupler bore', () => {
    const tree: RocketTree = { components: [{ type: 'transition', id: 'shell', length: 0.4,
      thickness: 0.001, children: [{ type: 'tubecoupler', id: 'coupler', length: 0.2,
        thickness: 0.001, children: [{ type: 'innertube', id: 'mount', motorMount: true,
          outerRadius: 0.015, thickness: 0.0005, length: 0.15 }] }] }] };
    expect(previewMounts(tree, 2)[0]!.maxBoreMm).toBeCloseTo(90, 9);
  });
  it('does not label a pod mount solid because its core airframe is filled', () => {
    const tree: RocketTree = { components: [{ type: 'bodytube', filled: true, outerRadius: 0.05,
      children: [{ type: 'podset', radialPosition: 0.1, children: [{ type: 'bodytube',
        outerRadius: 0.03, thickness: 0.001, children: [{ type: 'innertube', id: 'mount',
          motorMount: true, outerRadius: 0.015, thickness: 0.0005 }] }] }] }] };
    const preview = previewMounts(tree, 1)[0]!;
    expect(preview.maxBoreMm).toBeCloseTo(57, 9);
    expect(preview.inSolidTube).toBe(false);
  });
  it('clamps a scaled neighbourless automatic end through the same dimension limit', () => {
    const tree: RocketTree = { components: [{ type: 'stage', children: [{ id: 't', type: 'transition' }] }] };
    const result = scaleRocket(tree, 100_000);
    expect(findNode(result.tree, 't')!['aftRadius']).toBe(1000);
    expect(result.notes.join(' ')).toContain('2500');
  });
  it('measures the scaled bore around a mount inside an automatic coupler', () => {
    const tree: RocketTree = { components: [{ type: 'stage', children: [{
      type: 'bodytube', outerRadius: 0.027, thickness: 0.001, length: 0.4, children: [{
        type: 'tubecoupler', id: 'coupler', thickness: 0.001, length: 0.2, children: [{
          type: 'innertube', id: 'mount', motorMount: true, outerRadius: 0.015, thickness: 0.0005, length: 0.15,
        }],
      }],
    }] }] };
    const explicit = structuredClone(tree);
    findNode(explicit, 'coupler')!['outerRadius'] = 0.026;
    expect(previewMounts(tree, 2)[0]!.maxBoreMm).toBeCloseTo(98, 9);
    expect(previewMounts(tree, 2)).toEqual(previewMounts(explicit, 2));
  });
  it.each([-15, 15])('clamps scaled CG and position offsets of %s m before writing and reports them', (offset) => {
    const tree: RocketTree = { components: [{ type: 'masscomponent', id: 'mass', mass: 0.2,
      overrideCGX: offset, position: { method: 'top', offset } }] };
    const result = scaleRocket(tree, 100);
    const part = findNode(result.tree, 'mass')!;
    expect(part['overrideCGX']).toBe(Math.sign(offset) * 1000);
    expect(part.position!.offset).toBe(Math.sign(offset) * 1000);
    expect(result.notes.join(' ')).toContain('1500');
    expect(result.notes.join(' ')).toContain('1000');
    expect(result.needsAttention).toBe(true);
  });

  it.each([0.01, 100])('a scaled tree needs no load-boundary repair (S4a-g7 class guard) at %s×', k => {
    const components = Object.entries(FIELDS).filter(([type]) => type !== 'freeformfinset').map(([type, defs]) => {
      const node: ComponentNode = { type: type as ComponentNode['type'], id: type, name: type, mass: 0.2,
        overrideCGX: 15, radialPosition: 15, instanceSeparation: 15, radiusOffset: 15,
        position: { method: 'top', offset: -15 } };
      for (const field of defs) {
        if (!field.options && !field.bool && (field.unit === 'mm' || field.unit === 'm')) node[field.key] = 15;
      }
      return node;
    });
    // A non-solid mount exercises the snap writer too, including its radius.
    components.push({ type: 'bodytube', id: 'mount-host', length: 0.5, outerRadius: 0.1, thickness: 0.001,
      children: [{ type: 'innertube', id: 'snap-mount', motorMount: true, length: 0.2,
        outerRadius: 0.015, thickness: 0.0005 }] });
    components.push({ type: 'innertube', id: 'limit-mount', motorMount: true,
      outerRadius: 30, thickness: 15, length: 30, children: [{ type: 'innertube',
        id: 'limit-child', motorMount: true, outerRadius: 0.015, thickness: 0.000001 }] });
    const input = sanitizeTree({ components });
    const result = scaleRocket(input, k, { snapMounts: true,
      // Keep the geometrically scaled child in the zero-room host at 100×.
      mountChoices: k === 100 ? { 'limit-child': 'scaled' } : undefined });
    const notes: string[] = [];
    expect(sanitizeTree(result.tree, notes)).toBe(result.tree);
    expect(notes).toEqual([]);
    if (k === 100) {
      expect(previewMounts(input, k, { snapMounts: true }).find(m => m.id === 'limit-child')!.maxBoreMm).toBe(0);
      const blocked = scaleRocket(input, k, { snapMounts: true });
      expect(blocked.tree).toBe(input);
      expect(blocked.notes.join(' ')).toContain('does not fit');
      expect(result.notes.join(' ')).toContain('CG override');
      expect(result.notes.join(' ')).toContain('position');
    }
  });

  it('round 2 bounds a custom bore without a known host and reports the radius clamp', () => {
    const tree: RocketTree = { components: [{ type: 'innertube', id: 'm', name: 'Mount',
      motorMount: true, outerRadius: 0.015, thickness: 0.0005 }] };
    const result = scaleRocket(tree, 2, { mountChoices: { m: { boreMm: 2_500_000 } } });
    expect(findNode(result.tree, 'm')!['outerRadius']).toBe(1000);
    expect(result.needsAttention).toBe(true);
    expect(result.notes.join(' ')).toMatch(/Mount.*[Oo]uter radius.*limit/);
    expect(sanitizeTree(result.tree)).toBe(result.tree);
  });

  it('a scaled freeform tree needs no load-boundary repair when its planform is allowed', () => {
    // Freeform points have a separate refusal in scaledFinProblems, before Apply.
    const input = sanitizeTree({ components: [{ type: 'freeformfinset', id: 'freeform',
      points: [[0, 0], [0.1, 0.05], [0.2, 0]], thickness: 0.001,
      overrideCGX: 0.1, position: { method: 'top', offset: -0.1 } }] });
    expect(scaledFinProblems(input, 2)).toEqual([]);
    const result = scaleRocket(input, 2);
    const notes: string[] = [];
    expect(sanitizeTree(result.tree, notes)).toBe(result.tree);
    expect(notes).toEqual([]);
  });
  it('S4a-3 measures and scales only neighbourless automatic transition ends', () => {
    const tree: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'bodytube', id: 'body', outerRadius: 0.019, length: 0.2 },
      { type: 'transition', id: 'transition', length: 0.1 },
    ] }] };
    expect(maxBodyDiameter(tree)).toBeCloseTo(0.05, 12);
    const next = scaleRocket(tree, 2).tree;
    expect(findNode(next, 'transition')!['foreRadius']).toBeUndefined();
    expect(findNode(next, 'transition')!['aftRadius']).toBeCloseTo(0.05, 12);
    // A neighbour whose stated radius happens to be DEFAULT_RADIUS stays automatic.
    const neighbour = { ...tree, components: [{ type: 'stage', children: [
      { type: 'bodytube', outerRadius: 0.025, length: 0.2 },
      { type: 'transition', id: 't', length: 0.1 },
      { type: 'bodytube', outerRadius: 0.025, length: 0.2 },
    ] }] } as RocketTree;
    expect(findNode(scaleRocket(neighbour, 2).tree, 't')!['aftRadius']).toBeUndefined();
    const lone = scaleRocket({ components: [{ type: 'stage', children: [
      { type: 'transition', id: 'lone', length: 0.1 },
    ] }] }, 2).tree;
    expect(findNode(lone, 'lone')!['foreRadius']).toBeCloseTo(0.05, 12);
    expect(findNode(lone, 'lone')!['aftRadius']).toBeCloseTo(0.05, 12);
  });

  it.each([['tubehole', 'holeDiameter', 'Diameter'], ['tubefinset', 'length', 'Length']] as const)(
    'S4a-4 keeps the positive floor and names a clamped %s field', (type, key, label) => {
      const tree: RocketTree = { components: [{ type, id: 'part', name: 'Tiny part', [key]: MIN_POSITIVE_DIMENSION_M } as ComponentNode] };
      const scaled = scaleRocket(tree, 0.5);
      expect(findNode(scaled.tree, 'part')![key]).toBe(MIN_POSITIVE_DIMENSION_M);
      expect(scaled.notes.join(' ')).toContain('Tiny part');
      expect(scaled.notes.join(' ').toLowerCase()).toContain(label.toLowerCase());
      expect(scaled.notes.join(' ')).toContain('0.1 mm');
      expect(scaled.needsAttention).toBe(true);
    },
  );

  it('S4a-g4 counts a mass component whose mass is the kernel default', () => {
    const scaled = scaleRocket({ components: [{ type: 'masscomponent', id: 'mass' }] }, 2);
    expect(findNode(scaled.tree, 'mass')!['mass']).toBeCloseTo(0.08, 12);
    expect(scaled.notes.join(' ')).toContain('1 pinned mass');
    expect(scaled.notes.join(' ')).toContain('re-weigh it');
  });
});

/**
 * A design carrying EVERY component type, with every length-valued key on each
 * one set to a distinct, recognisable number. The completeness guard below
 * scales this and checks key by key what moved — which is the only way to
 * catch a key the scaler forgot AND a key it should not have touched.
 */
const kitchenSink = (): RocketTree => ({
  name: 'sink',
  components: [{
    type: 'stage', id: 'st', nozzleExitDiameter: 0.03, separationAltitude: 300,
    children: [
      {
        type: 'nosecone', id: 'nc', length: 0.3, aftRadius: 0.05, thickness: 0.002,
        shape: 'ogive', shapeParameter: 0.6, finish: 'polished', density: 680,
        shoulderRadius: 0.048, shoulderLength: 0.04, shoulderThickness: 0.0015,
        overrideMass: 0.2, overrideCGX: 0.12,
      } as ComponentNode,
      {
        type: 'transition', id: 'tr', length: 0.1, foreRadius: 0.05, aftRadius: 0.038,
        thickness: 0.002, shapeParameter: 0.5,
        foreShoulderRadius: 0.048, foreShoulderLength: 0.03, foreShoulderThickness: 0.0015,
        aftShoulderRadius: 0.036, aftShoulderLength: 0.03, aftShoulderThickness: 0.0015,
        position: { method: 'top', offset: 0.01 },
      } as ComponentNode,
      {
        type: 'bodytube', id: 'bt', length: 0.9, outerRadius: 0.05, thickness: 0.0015,
        motorOverhang: 0.006, density: 1850, finish: 'normal',
        children: [
          { type: 'tubehole', id: 'holes', holeDiameter: 0.003, holePosition: 0.1, holeCount: 4, angleOffset: 0.3 } as unknown as ComponentNode,
          {
            type: 'trapezoidfinset', id: 'tf', finCount: 4, rootChord: 0.2, tipChord: 0.08,
            sweep: 0.12, height: 0.11, thickness: 0.004, cant: 0.02, rotation: 0.5,
            crossSection: 'rounded', airfoilLeDiamond: 0.02, airfoilTeDiamond: 0.03,
            finLeRadius: 0.001, tabHeight: 0.01, tabLength: 0.06, tabOffset: 0.005,
            filletRadius: 0.003, position: { method: 'bottom', offset: -0.02 },
          } as ComponentNode,
          {
            type: 'freeformfinset', id: 'ff', finCount: 3, thickness: 0.003,
            points: [[0, 0], [0.02, 0.03], [0.045, 0.03], [0.05, 0]],
            tabHeight: 0.008, tabLength: 0.03, tabOffset: 0.002, filletRadius: 0.002,
            airfoilLeDiamond: 0.01, airfoilTeDiamond: 0.012, finLeRadius: 0.0008,
            position: { method: 'middle', offset: 0.03 },
          } as ComponentNode,
          {
            type: 'ellipticalfinset', id: 'ef', finCount: 3, rootChord: 0.09, height: 0.05,
            thickness: 0.003, cant: 0.01, tabHeight: 0.006, tabLength: 0.02, tabOffset: 0.001,
            filletRadius: 0.001, airfoilLeDiamond: 0.008, airfoilTeDiamond: 0.009,
            finLeRadius: 0.0005, position: { method: 'top', offset: 0.4 },
          } as ComponentNode,
          {
            type: 'tubefinset', id: 'tu', finCount: 6, length: 0.12, outerRadius: 0.02,
            thickness: 0.001, position: { method: 'bottom', offset: 0 },
          } as ComponentNode,
          {
            type: 'innertube', id: 'mm', length: 0.42, outerRadius: 0.0285, thickness: 0.0008,
            motorMount: true, motorOverhang: 0.006, maxMotorLength: 0.5,
            radialPosition: 0.01, radialDirection: 1.2, cluster: 'single',
            clusterScale: 1.5, clusterRotation: 0.3,
            position: { method: 'bottom', offset: 0 },
          } as ComponentNode,
          {
            type: 'tubecoupler', id: 'tc', length: 0.1, thickness: 0.0015,
            outerRadius: 0.047, innerRadius: 0.045,
            position: { method: 'top', offset: 0.2 },
          } as ComponentNode,
          {
            type: 'centeringring', id: 'cr', length: 0.005, outerRadius: 0.047,
            innerRadius: 0.0285, instanceSeparation: 0.15,
            position: { method: 'top', offset: 0.3 },
          } as ComponentNode,
          {
            type: 'bulkhead', id: 'bh', length: 0.006, outerRadius: 0.047,
            instanceSeparation: 0.2, position: { method: 'top', offset: 0.5 },
          } as ComponentNode,
          {
            type: 'engineblock', id: 'eb', length: 0.005, thickness: 0.002,
            outerRadius: 0.028, position: { method: 'top', offset: 0.6 },
          } as ComponentNode,
          {
            type: 'launchlug', id: 'll', length: 0.05, outerRadius: 0.005, thickness: 0.0008,
            instanceSeparation: 0.3, angleOffset: 3.14,
            position: { method: 'top', offset: 0.7 },
          } as ComponentNode,
          {
            type: 'railbutton', id: 'rb', outerDiameter: 0.0102, instanceCount: 2,
            // v0.103 gave the button its other five dimensions. They are
            // catalogue hardware like the diameter, so none of them scales.
            innerDiameter: 0.0058, totalHeight: 0.00756,
            baseHeight: 0.00185, flangeHeight: 0.00185, screwHeight: 0.0018,
            instanceSeparation: 0.4, angleOffset: 3.14,
            position: { method: 'top', offset: 0.75 },
          } as ComponentNode,
          {
            type: 'parachute', id: 'pc', diameter: 0.9, cd: 0.8, spillHoleDiameter: 0.1,
            lineCount: 8, lineLength: 0.7, deployEvent: 'altitudedescending',
            deployAltitude: 150, deployDelay: 1, packedLength: 0.15, packedRadius: 0.03,
            position: { method: 'top', offset: 0.1 },
          } as ComponentNode,
          {
            type: 'streamer', id: 'sm', stripLength: 0.8, stripWidth: 0.08, cd: 0.6,
            deployAltitude: 120, packedLength: 0.06, packedRadius: 0.015,
            position: { method: 'top', offset: 0.15 },
          } as ComponentNode,
          {
            type: 'shockcord', id: 'sc', cordLength: 3, packedLength: 0.04, packedRadius: 0.02,
            position: { method: 'top', offset: 0.2 },
          } as ComponentNode,
          {
            type: 'masscomponent', id: 'mc', mass: 0.12, length: 0.06, radius: 0.02,
            radialPosition: 0.005, radialDirection: 0.7,
            position: { method: 'top', offset: 0.25 },
          } as ComponentNode,
          {
            type: 'fairing', id: 'fa', length: 0.11, width: 0.041, height: 0.033,
            mass: 0.09, angleOffset: 1.57, conformal: true,
            position: { method: 'top', offset: 0.35 },
          } as ComponentNode,
          {
            type: 'protuberance', id: 'pr', width: 0.02, height: 0.01, length: 0.03,
            count: 2, mass: 0.01, cdFrontal: 0.6, angleOffset: 0.8,
            position: { method: 'top', offset: 0.45 },
            // 'protuberance' is app-only — the kernel never sees it (engineTree
            // lowers it), so it is not in the engine's ComponentType union.
          } as unknown as ComponentNode,
          {
            type: 'podset', id: 'pd', instanceCount: 2, radiusOffset: 0.02,
            angleOffset: 1.0, position: { method: 'top', offset: 0.55 },
            children: [
              { type: 'bodytube', id: 'pdt', length: 0.2, outerRadius: 0.02, thickness: 0.001 } as ComponentNode,
            ],
          } as ComponentNode,
          {
            // A parallel booster as well as a pod. The schema-coverage check
            // matches a key on ANY type, so without a real parallelstage node
            // here a scaler that forgot it would still pass that guard.
            type: 'parallelstage', id: 'ps', instanceCount: 2, radiusOffset: 0.03,
            angleOffset: 0.5, separationAltitude: 250,
            position: { method: 'top', offset: 0.65 },
            children: [
              { type: 'bodytube', id: 'pst', length: 0.25, outerRadius: 0.022, thickness: 0.001 } as ComponentNode,
            ],
          } as ComponentNode,
        ],
      } as ComponentNode,
    ],
  } as ComponentNode],
});

const K = 2.5;

describe('scaleRocket — preserved radial placement', () => {
  const types = [
    'tubecoupler', 'centeringring', 'bulkhead', 'engineblock',
    'parachute', 'streamer', 'shockcord',
  ] as const;

  it.each(types)('scales %s offsets in both directions without rotating the part', (type) => {
    const tree: RocketTree = {
      name: 'offset',
      components: [{ type: 'stage', children: [{
        type: 'bodytube', outerRadius: 0.025, children: [{
          type, id: 'part', radialPosition: 0.02, radialDirection: Math.PI / 2,
        }],
      }] }],
    };
    for (const factor of [0.5, 2]) {
      const part = findNode(scaleRocket(tree, factor).tree, 'part')!;
      expect(part['radialPosition']).toBeCloseTo(0.02 * factor, 12);
      expect(part['radialDirection']).toBe(Math.PI / 2);
    }
    expect(findNode(tree, 'part')!['radialPosition']).toBe(0.02);
  });

  it.each(types)('does not invent a %s offset when it is absent or zero', (type) => {
    const tree: RocketTree = {
      name: 'centered',
      components: [{ type: 'stage', children: [
        { type, id: 'absent' },
        { type, id: 'zero', radialPosition: 0, radialDirection: Math.PI / 2 },
      ] }],
    };
    for (const factor of [0.5, 2]) {
      const scaled = scaleRocket(tree, factor).tree;
      expect(findNode(scaled, 'absent')).not.toHaveProperty('radialPosition');
      expect(findNode(scaled, 'absent')).not.toHaveProperty('radialDirection');
      expect(findNode(scaled, 'zero')!['radialPosition']).toBe(0);
      expect(findNode(scaled, 'zero')!['radialDirection']).toBe(Math.PI / 2);
    }
  });
});

/** Every numeric leaf in the tree, addressed as "<id>.<key>" (+ position offsets, points). */
function numericLeaves(tree: RocketTree): Map<string, number> {
  const out = new Map<string, number>();
  const walk = (nodes: ComponentNode[]) => {
    for (const n of nodes) {
      const id = n.id ?? '?';
      for (const [k, v] of Object.entries(n)) {
        if (typeof v === 'number') out.set(`${id}.${k}`, v);
      }
      // eslint-disable-next-line mmr/compound-number-guard -- lists every number, NaN included, as the loop above does
      if (n.position && typeof n.position.offset === 'number') {
        out.set(`${id}.position.offset`, n.position.offset);
      }
      const pts = n['points'];
      if (Array.isArray(pts)) {
        pts.forEach((p, i) => {
          if (Array.isArray(p)) {
            out.set(`${id}.points[${i}][0]`, p[0] as number);
            out.set(`${id}.points[${i}][1]`, p[1] as number);
          }
        });
      }
      walk(n.children ?? []);
    }
  };
  walk(tree.components);
  return out;
}

/**
 * A node's type is file text (audit 2026-09-30): the per-type tables here were
 * plain object literals, so a node typed `constructor` read Object's
 * constructor function as its list of length keys and `for…of` threw — the
 * Scale dialog died on a corrupt or hand-edited autosave instead of leaving
 * the part it does not know alone, as it leaves any other unknown type.
 */
describe('scaleRocket — a part of an unknown type is left alone, whatever its name', () => {
  it('a node typed after Object.prototype scales like any unknown part', () => {
    for (const type of ['constructor', 'toString', '__proto__', 'not-a-part']) {
      const tree = {
        name: 'R',
        components: [{ id: 's1', type: 'stage', children: [
          { id: 'b', type: 'bodytube', length: 0.3, outerRadius: 0.02, children: [
            { id: 'x', type, length: 0.05 },
          ] },
        ] }],
      } as unknown as RocketTree;
      let out: RocketTree | undefined;
      expect(() => { out = scaleRocket(tree, 2).tree; }, type).not.toThrow();
      expect(findNode(out!, 'x')!['length'], type).toBe(0.05);
      expect(findNode(out!, 'b')!['length'], type).toBeCloseTo(0.6, 12);
    }
  });
});

describe('scaleRocket — the completeness guard', () => {
  const before = numericLeaves(kitchenSink());
  const after = numericLeaves(scaleRocket(kitchenSink(), K).tree);

  /**
   * The exhaustive expectation. Anything scaled must be here; anything here
   * must be scaled. Written out rather than derived from the same LENGTH_KEYS
   * table the implementation uses — a test that reads its own subject's
   * configuration cannot catch a wrong entry in it.
   */
  const SCALED = new Set([
    'holes.holeDiameter', 'holes.holePosition',
    'nc.length', 'nc.aftRadius', 'nc.thickness',
    'nc.shoulderRadius', 'nc.shoulderLength', 'nc.shoulderThickness',
    'nc.overrideCGX',
    'tr.length', 'tr.foreRadius', 'tr.aftRadius', 'tr.thickness',
    'tr.foreShoulderRadius', 'tr.foreShoulderLength', 'tr.foreShoulderThickness',
    'tr.aftShoulderRadius', 'tr.aftShoulderLength', 'tr.aftShoulderThickness',
    'tr.position.offset',
    'bt.length', 'bt.outerRadius', 'bt.thickness',
    'tf.rootChord', 'tf.tipChord', 'tf.sweep', 'tf.height', 'tf.thickness',
    'tf.airfoilLeDiamond', 'tf.airfoilTeDiamond', 'tf.finLeRadius',
    'tf.tabHeight', 'tf.tabLength', 'tf.tabOffset', 'tf.filletRadius', 'tf.position.offset',
    'ff.thickness', 'ff.tabHeight', 'ff.tabLength', 'ff.tabOffset', 'ff.filletRadius',
    'ff.airfoilLeDiamond', 'ff.airfoilTeDiamond', 'ff.finLeRadius', 'ff.position.offset',
    'ff.points[0][0]', 'ff.points[0][1]', 'ff.points[1][0]', 'ff.points[1][1]',
    'ff.points[2][0]', 'ff.points[2][1]', 'ff.points[3][0]', 'ff.points[3][1]',
    'ef.rootChord', 'ef.height', 'ef.thickness', 'ef.tabHeight', 'ef.tabLength',
    'ef.tabOffset', 'ef.filletRadius', 'ef.airfoilLeDiamond', 'ef.airfoilTeDiamond',
    'ef.finLeRadius', 'ef.position.offset',
    'tu.length', 'tu.outerRadius', 'tu.thickness',
    'mm.length', 'mm.outerRadius', 'mm.thickness', 'mm.radialPosition', 'mm.maxMotorLength',
    'tc.length', 'tc.thickness', 'tc.outerRadius', 'tc.innerRadius', 'tc.position.offset',
    'cr.length', 'cr.outerRadius', 'cr.innerRadius', 'cr.instanceSeparation', 'cr.position.offset',
    'bh.length', 'bh.outerRadius', 'bh.instanceSeparation', 'bh.position.offset',
    'eb.length', 'eb.thickness', 'eb.outerRadius', 'eb.position.offset',
    'll.length', 'll.instanceSeparation', 'll.position.offset',
    'rb.instanceSeparation', 'rb.position.offset',
    'pc.diameter', 'pc.spillHoleDiameter', 'pc.lineLength', 'pc.position.offset',
    'pc.packedLength', 'pc.packedRadius',
    'sm.stripLength', 'sm.stripWidth', 'sm.position.offset',
    'sm.packedLength', 'sm.packedRadius',
    'sc.cordLength', 'sc.position.offset',
    'sc.packedLength', 'sc.packedRadius',
    'mc.length', 'mc.radius', 'mc.radialPosition', 'mc.position.offset',
    'fa.position.offset',
    'pr.width', 'pr.height', 'pr.length', 'pr.position.offset',
    'pd.radiusOffset', 'pd.position.offset',
    'pdt.length', 'pdt.outerRadius', 'pdt.thickness',
    'ps.radiusOffset', 'ps.position.offset',
    'pst.length', 'pst.outerRadius', 'pst.thickness',
  ]);
  /** Masses go as the CUBE — they are lengths cubed, not lengths. */
  const CUBED = new Set(['nc.overrideMass', 'mc.mass', 'pr.mass']);

  it('scales exactly the keys it should, and nothing else', () => {
    const movedLinear: string[] = [];
    const movedCubed: string[] = [];
    const unchanged: string[] = [];
    for (const [key, v0] of before) {
      const v1 = after.get(key)!;
      if (v0 === 0) continue; // 0 scales to 0; carries no information either way
      const ratio = v1 / v0;
      if (Math.abs(ratio - K) < 1e-9) movedLinear.push(key);
      else if (Math.abs(ratio - K ** 3) < 1e-9) movedCubed.push(key);
      else if (v1 === v0) unchanged.push(key);
      else throw new Error(`${key} moved by an unexpected ratio ${ratio} (${v0} -> ${v1})`);
    }
    expect(movedLinear.sort()).toEqual([...SCALED].filter((k) => before.get(k) !== 0).sort());
    expect(movedCubed.sort()).toEqual([...CUBED].sort());
    // Everything else stayed put — spot the ones that would be defects.
    for (const key of [
      'st.nozzleExitDiameter', 'st.separationAltitude',
      'nc.shapeParameter', 'nc.density', 'tf.cant', 'tf.rotation', 'tf.finCount',
      'mm.clusterScale', 'mm.clusterRotation', 'mm.radialDirection', 'mm.motorOverhang',
      'bt.motorOverhang', 'bt.density', 'pc.cd', 'pc.deployAltitude', 'pc.deployDelay',
      'pc.lineCount', 'sm.deployAltitude', 'sm.cd', 'll.outerRadius', 'll.thickness',
      'll.angleOffset', 'rb.outerDiameter', 'rb.instanceCount', 'rb.angleOffset',
      'rb.innerDiameter', 'rb.totalHeight', 'rb.baseHeight', 'rb.flangeHeight',
      'rb.screwHeight',
      'fa.length', 'fa.width', 'fa.height', 'fa.mass', 'fa.angleOffset',
      'pr.count', 'pr.cdFrontal', 'pr.angleOffset', 'mc.radialDirection',
      'pd.instanceCount', 'pd.angleOffset', 'ef.cant', 'ff.finCount',
      'ps.instanceCount', 'ps.angleOffset', 'ps.separationAltitude',
    ]) {
      expect(unchanged, key).toContain(key);
    }
  });

  it('leaves every AUTOMATIC dimension absent — absence is a value in this tree', () => {
    // An absent transition radius means "copy the neighbour", an absent ring
    // radius means "size yourself off the parent", an absent tube-fin radius
    // means the touching-circle formula. `k × (v ?? default)` would freeze all
    // three into explicit numbers and change the design.
    const autos: RocketTree = {
      name: 'auto',
      components: [{
        type: 'stage', id: 's', children: [{
          type: 'bodytube', id: 'b', length: 0.5, outerRadius: 0.04, children: [
            { type: 'centeringring', id: 'c', length: 0.005 } as ComponentNode,
            { type: 'tubefinset', id: 'u', finCount: 6, length: 0.1 } as ComponentNode,
          ],
        } as ComponentNode,
        { type: 'transition', id: 't', length: 0.05 } as ComponentNode,
        { type: 'bodytube', id: 'after', length: 0.1, outerRadius: 0.03 } as ComponentNode],
      } as ComponentNode],
    };
    const out = scaleRocket(autos, 3).tree;
    for (const [id, key] of [['t', 'foreRadius'], ['t', 'aftRadius'],
      ['c', 'outerRadius'], ['c', 'innerRadius'], ['u', 'outerRadius']] as const) {
      expect(findNode(out, id)![key], `${id}.${key}`).toBeUndefined();
    }
    expect(findNode(out, 't')!['length']).toBeCloseTo(0.15, 12);
  });

  it('covers every mm/m field the schema declares, or names why not', () => {
    // Drift alarm: if a new length field is added to schema.ts and not to the
    // scaler, this fails and names it. The exemptions are the four lengths
    // that are not rocket geometry.
    const EXEMPT = new Set([
      'deployAltitude',   // an altitude AGL, not a dimension
      'separationAltitude', // FC-5 exposes this existing flight trigger, also AGL
      'motorOverhang',    // how far the MOTOR sticks out — motor-referenced
      'nozzleExitDiameter', // the motor's nozzle
    ]);
    const missing: string[] = [];
    for (const [type, defs] of Object.entries(FIELDS)) {
      for (const f of defs) {
        if (f.unit !== 'mm' && f.unit !== 'm') continue;
        if (EXEMPT.has(f.key)) continue;
        // fairing is fixed-size hardware; launchlug's radius is the rod's.
        if (type === 'fairing') continue;
        if (type === 'launchlug' && f.key !== 'length' && f.key !== 'instanceSeparation') continue;
        // A rail button is a CATALOGUE part — micro / mini / 1010 / 1515 /
        // unistrut — and the rail it rides does not scale with the airframe, so
        // none of its six dimensions does either (railbutton is in FIXED_SIZE).
        // Only the SPAN between a pair is an airframe dimension. This clause
        // replaced a bare 'outerDiameter' exemption when v0.103 gave the button
        // its other five dimensions; stating the rule once is what keeps the
        // next five from being exempted one at a time without anyone deciding.
        if (type === 'railbutton' && f.key !== 'instanceSeparation') continue;
        const hit = [...SCALED].some((s) => s.endsWith(`.${f.key}`));
        if (!hit) missing.push(`${type}.${f.key}`);
      }
    }
    expect(missing).toEqual([]);
  });
});

describe('scaleRocket — what Eric ruled does not scale', () => {
  it('a camera shroud keeps its size and its mass, and only moves', () => {
    const out = scaleRocket(kitchenSink(), K).tree;
    const fa = findNode(out, 'fa')!;
    expect(fa['length']).toBe(0.11);
    expect(fa['width']).toBe(0.041);
    expect(fa['height']).toBe(0.033);
    expect(fa['mass']).toBe(0.09); // same part, same weight
    expect(fa.position!.offset).toBeCloseTo(0.35 * K, 12);
  });

  it('a rail button keeps ALL SIX of its dimensions; only the pair spacing scales', () => {
    const out = scaleRocket(kitchenSink(), K).tree;
    const rb = findNode(out, 'rb')!;
    expect(rb['outerDiameter']).toBe(0.0102); // 1010 stays 1010
    // v0.103: the other five are catalogue hardware too. A scaled airframe
    // still bolts to the same rail, so a 1010 button on a 2x rocket is still a
    // 1010 button — the drag and mass this now drives must not grow with it.
    expect(rb['innerDiameter']).toBe(0.0058);
    expect(rb['totalHeight']).toBe(0.00756);
    expect(rb['baseHeight']).toBe(0.00185);
    expect(rb['flangeHeight']).toBe(0.00185);
    expect(rb['screwHeight']).toBe(0.0018);
    expect(rb['instanceCount']).toBe(2);
    expect(rb['instanceSeparation']).toBeCloseTo(0.4 * K, 12);
  });

  it('a launch lug keeps its bore — that is the rod — but its length scales', () => {
    const out = scaleRocket(kitchenSink(), K).tree;
    const ll = findNode(out, 'll')!;
    expect(ll['outerRadius']).toBe(0.005);
    expect(ll['thickness']).toBe(0.0008);
    expect(ll['length']).toBeCloseTo(0.05 * K, 12);
  });
});

describe('scaleRocket — the geometry really is similar', () => {
  /** Absolute station of a child's leading edge, in the parent's frame. */
  const station = (tree: RocketTree, parentId: string, childId: string): number => {
    const p = findNode(tree, parentId)!;
    const c = findNode(tree, childId)!;
    const pLen = p['length'] as number;
    // axialLength, not `length`: a freeform fin is anchored by its root chord
    // (the last point's x, the kernel's length), and using the wrong one here
    // would let a broken `points` scale pass.
    const cLen = axialLength(c);
    return startFromPosition(c.position!, cLen, pLen);
  };

  it('every part lands at k× its old station, in all four position methods', () => {
    const base = kitchenSink();
    const out = scaleRocket(base, K).tree;
    // 'top' (eb), 'middle' (ff), 'bottom' (tf) — the three the fixture uses on
    // parts that carry a length the scaler also moved.
    for (const id of ['eb', 'tc', 'cr', 'bh']) {
      expect(station(out, 'bt', id), id).toBeCloseTo(K * station(base, 'bt', id), 12);
    }
    for (const id of ['tf', 'ff']) {
      expect(station(out, 'bt', id), id).toBeCloseTo(K * station(base, 'bt', id), 12);
    }
  });

  it('scaling by k then by 1/k returns the original design', () => {
    const base = kitchenSink();
    const round = scaleRocket(scaleRocket(base, 4).tree, 0.25).tree;
    const a = numericLeaves(base);
    const b = numericLeaves(round);
    expect([...b.keys()].sort()).toEqual([...a.keys()].sort());
    for (const [k, v] of a) {
      expect(b.get(k)!, k).toBeCloseTo(v, 10);
    }
  });

  it('recovery gear is fabric and line, so it does NOT go as the cube', () => {
    // The app's own default rocket, and the reason the claim above has to be
    // qualified. Every solid part goes as k^3 because its density is unchanged;
    // a canopy is a SURFACE density and shroud lines are a LINE density, so
    // they go as k^2 and k. Measured against the real kernel, not asserted from
    // this module's arithmetic.
    const dflt: RocketTree = {
      name: 'default', components: [{
        type: 'stage', id: 's', children: [
          { type: 'nosecone', id: 'n', length: 0.14, aftRadius: 0.024, thickness: 0.004 } as ComponentNode,
          {
            type: 'bodytube', id: 'b', length: 0.6, outerRadius: 0.024, thickness: 0.0006,
            density: 950,
            children: [
              {
                type: 'trapezoidfinset', id: 'f', finCount: 3, rootChord: 0.1, tipChord: 0.06,
                sweep: 0.04, height: 0.06, thickness: 0.006,
                position: { method: 'bottom', offset: 0 },
              } as ComponentNode,
              {
                type: 'innertube', id: 'm', length: 0.14, outerRadius: 0.019, thickness: 0.001,
                motorMount: true, position: { method: 'bottom', offset: 0 },
              } as ComponentNode,
              { type: 'parachute', id: 'p', diameter: 0.3, position: { method: 'top', offset: 0.1 } } as ComponentNode,
            ],
          } as ComponentNode,
        ],
      } as ComponentNode],
    };
    const massOf = (t: RocketTree, id: string) =>
      OrkRocket.buildTree(engineTree(t)).componentInfo(id).mass;
    const two = scaleRocket(dflt, 2).tree;
    // Solid structure: exactly the cube.
    for (const id of ['n', 'b', 'f', 'm']) {
      expect(massOf(two, id) / massOf(dflt, id), id).toBeCloseTo(8, 9);
    }
    // The canopy is not, and this is the number that makes the point.
    const chute = massOf(two, 'p') / massOf(dflt, 'p');
    expect(chute).toBeGreaterThan(2);
    expect(chute).toBeLessThan(4);
    expect(massOf(dflt, 'p') * 1000).toBeCloseTo(7.976, 2);
    // The canopy x4 and its six 0.3 m lines x2. This chute states no line
    // length, as no chute the Add menu makes does, and its lines stayed 0.3 m
    // through a scale until 2026-10-01: 22.184 g.
    expect(massOf(two, 'p') * 1000).toBeCloseTo(25.424, 2);
    // …so the margin moves, a little, and the notes say so.
    const notes = scaleRocket(dflt, 2).notes.join(' ');
    expect(notes).toContain('does NOT go as the cube');
    expect(notes).toContain('If landing mass scaled with the cube of the factor, descent speed would be about 1.41× as high.');
  });

  it('preserves stability in calibers — the invariant a scale model is defined by', () => {
    // Chuck Rogers' own definition of a scale model, and the Apogee article's:
    // photographically scaled, with CG and CP at the same percentage of body
    // length. That falls out of geometry + constant density, and it is the
    // strongest end-to-end check available — it goes through the real kernel,
    // not through this module's arithmetic.
    //
    // NOTE THE FIXTURE HAS NO PARACHUTE, and that is not an accident: recovery
    // gear is fabric, breaks exact similarity, and is pinned by the test above.
    // Structure alone is where the invariant is exact.
    const simple: RocketTree = {
      name: 'simple',
      components: [{
        type: 'stage', id: 's', children: [
          { type: 'nosecone', id: 'n', length: 0.25, aftRadius: 0.026, thickness: 0.002, shape: 'ogive' } as ComponentNode,
          {
            type: 'bodytube', id: 'b', length: 0.8, outerRadius: 0.026, thickness: 0.0015,
            children: [
              {
                type: 'trapezoidfinset', id: 'f', finCount: 4, rootChord: 0.18, tipChord: 0.07,
                sweep: 0.1, height: 0.09, thickness: 0.004, crossSection: 'rounded',
                position: { method: 'bottom', offset: 0 },
              } as ComponentNode,
              {
                type: 'innertube', id: 'm', length: 0.3, outerRadius: 0.0145, thickness: 0.0008,
                motorMount: true, position: { method: 'bottom', offset: 0 },
              } as ComponentNode,
            ],
          } as ComponentNode,
        ],
      } as ComponentNode],
    };
    const statOf = (t: RocketTree) => {
      const r = OrkRocket.buildTree(engineTree(t));
      const info = r.staticInfo();
      return info;
    };
    const a = statOf(simple);
    const b = statOf(scaleRocket(simple, 3).tree);

    // CP and CG both scale by exactly 3 …
    // Relative, not absolute: these are metres on a 2 m rocket, so 9 decimal
    // places is a tolerance the kernel's own summation order cannot meet. 1e-8
    // RELATIVE is the real claim, and it is ~10^5 tighter than the last digit
    // any screen in the app prints.
    const ratio = (x: number, y: number) => Math.abs(x / y - 1);
    expect(ratio(b.cp, a.cp * 3)).toBeLessThan(1e-8);
    expect(ratio(b.cgEmpty, a.cgEmpty * 3)).toBeLessThan(1e-8);
    expect(ratio(b.length, a.length * 3)).toBeLessThan(1e-8);
    expect(ratio(b.refDiameter, a.refDiameter * 3)).toBeLessThan(1e-8);
    // … so the margin in calibers is unchanged, and CNa (dimensionless) too.
    expect(Math.abs(b.cna / a.cna - 1)).toBeLessThan(1e-8);
    // Stated as a RELATIVE tolerance: the two calibers figures come out of the
    // kernel through different-sized arithmetic, so they agree to 9 significant
    // figures rather than to 9 decimal places. 1e-8 relative is still ~4000x
    // tighter than any change a user could notice.
    const cal = (s: typeof a) => (s.cp - s.cgEmpty) / s.refDiameter;
    expect(Math.abs(cal(b) / cal(a) - 1)).toBeLessThan(1e-8);
    // CP as a percentage of body length — Chuck Rogers' own wording.
    expect(ratio(b.cp / b.length, a.cp / a.length)).toBeLessThan(1e-8);
    // Mass goes as the cube, because density did not move.
    expect(ratio(b.massEmpty, a.massEmpty * 27)).toBeLessThan(1e-8);
  });
});

describe('scaleRocket — motor mounts', () => {
  const withMount = (bore: number): RocketTree => ({
    name: 'm',
    components: [{
      type: 'stage', id: 's', children: [{
        type: 'bodytube', id: 'b', length: 0.5, outerRadius: 0.03, thickness: 0.0015,
        children: [{
          type: 'innertube', id: 'mt', length: 0.2, outerRadius: bore / 2 + 0.0008,
          thickness: 0.0008, motorMount: true, position: { method: 'bottom', offset: 0 },
        } as ComponentNode],
      } as ComponentNode],
    } as ComponentNode],
  });

  it('reports the Apogee case: 18 mm scaled 2.27× is not a motor you can buy', () => {
    const [p] = previewMounts(withMount(0.018), 2.27);
    expect(p!.boreMm).toBeCloseTo(18, 6);
    expect(p!.scaledBoreMm).toBeCloseTo(40.86, 2);
    expect(p!.nearestMm).toBe(38);
  });

  it('knows the widest bore that still fits inside the tube around the mount', () => {
    // Audit 2026-09-22: nothing bounded a chosen size, so a mount could be
    // resized wider than the airframe it sits in. The 57 mm bore of this body
    // tube, less the mount's two 0.8 mm walls, both scaled ×2.
    const [p] = previewMounts(withMount(0.018), 2);
    expect(p!.maxBoreMm).toBeCloseTo((57 - 1.6) * 2, 9);
    // A mount that IS the airframe has no tube around it to measure.
    const md: RocketTree = { name: 'md', components: [{ type: 'stage', id: 's', children: [{
      type: 'bodytube', id: 'b', length: 0.5, outerRadius: 0.0145, thickness: 0.001, motorMount: true,
    } as ComponentNode] } as ComponentNode] };
    expect(previewMounts(md, 2)[0]!.maxBoreMm).toBeNull();
  });

  it('a mount inside a SOLID tube has no room at all, never a negative one', () => {
    // A tube ticked Solid (filled) has no bore (mountBore 0), so the room
    // around a mount listed inside it is none. It came out as 0 less the
    // mount's two scaled walls, -3.2 mm here: the dialog printed "at most
    // -3.2 mm", seeded Custom… with -4 mm, and Apply wrote the mount a
    // NEGATIVE outer radius.
    const t = withMount(0.018);
    t.components[0]!.children![0]!['filled'] = true;
    const [p] = previewMounts(t, 2);
    expect(p!.maxBoreMm).toBe(0);
    expect(p!.inSolidTube).toBe(true);
    // Hollow, the room it always had.
    const [h] = previewMounts(withMount(0.018), 2);
    expect(h!.maxBoreMm).toBeCloseTo((57 - 1.6) * 2, 9);
    expect(h!.inSolidTube).toBe(false);
  });

  it('a SOLID mount says it has no bore, not "nearest is 6 mm" or a lost motor', () => {
    // mountBore is 0 for a tube ticked Solid (filled). The mount then read
    // "0.0 mm bore becomes 0.0 mm, which is not a standard motor size (nearest
    // is 6 mm)" and, with a 24 mm motor loaded, "no longer fits the 0.0 mm
    // bore. Choose another motor on Motors & Configuration": a motor that never fitted
    // it, sent to a browser that lists none for it. The remedy is the tick box.
    const rod = (filled: boolean): RocketTree => ({
      name: 'rod', components: [{
        type: 'stage', id: 's', children: [
          { type: 'nosecone', id: 'n', length: 0.2, aftRadius: 0.03 } as ComponentNode,
          {
            type: 'bodytube', id: 'b', name: 'Mount', length: 0.8, outerRadius: 0.03, thickness: 0.001,
            motorMount: true, ...(filled ? { filled: true } : {}),
          } as ComponentNode,
        ],
      } as ComponentNode],
    });
    const motor = { assignedMotorDiameters: { b: 0.024 } };
    expect(previewMounts(rod(true), 1.5, motor)[0]!.verdict).toBe('solid');
    const res = scaleRocket(rod(true), 1.5, motor);
    const notes = res.notes.join(' ');
    expect(notes).toContain('Mount: solid (filled), so it has no bore and no motor fits it, scaled or not.'
      + ' Untick Solid (filled) on it to make it a tube.');
    expect(notes).not.toContain('nearest is 6 mm');
    expect(notes).not.toContain('Choose another motor');
    expect(res.needsAttention).toBe(true);
    // With nothing loaded in it, it still wants the reader's attention.
    expect(scaleRocket(rod(true), 1.5).needsAttention).toBe(true);
    // Hollow, what it always was: a 58 mm bore scaled to 87 mm, off-class.
    expect(previewMounts(rod(false), 1.5, motor)[0]!.verdict).toBe('off-class');
  });

  it('snapping keeps the wall and puts the bore exactly on the standard size', () => {
    const t = withMount(0.018);
    const out = scaleRocket(t, 2.27, { snapMounts: true }).tree;
    const mt = findNode(out, 'mt')!;
    expect(mountBore(mt) * 1000).toBeCloseTo(38, 9);
    expect(mt['thickness']).toBeCloseTo(0.0008 * 2.27, 12); // wall scaled, then kept
  });

  it('without snapping the mount is the true geometric scale', () => {
    const out = scaleRocket(withMount(0.018), 2.27).tree;
    expect(mountBore(findNode(out, 'mt')!) * 1000).toBeCloseTo(40.86, 6);
  });

  it('never snaps a MIN-DIAMETER mount, because that mount IS the airframe', () => {
    // A body tube with motorMount is the case-is-the-airframe build. Snapping
    // its outer radius resizes the rocket's skin and leaves it discontinuous
    // with the nose cone above it, which the kernel then warns about.
    const t: RocketTree = {
      name: 'md', components: [{
        type: 'stage', id: 's', children: [
          { type: 'nosecone', id: 'n', length: 0.2, aftRadius: 0.0145 } as ComponentNode,
          {
            type: 'bodytube', id: 'b', length: 0.5, outerRadius: 0.0145, thickness: 0.0008,
            motorMount: true,
          } as ComponentNode,
        ],
      } as ComponentNode],
    };
    const res = scaleRocket(t, 1.5, { snapMounts: true });
    const tube = findNode(res.tree, 'b')!;
    const nose = findNode(res.tree, 'n')!;
    // Scaled, not snapped - and still continuous with the nose cone.
    expect(tube['outerRadius']).toBeCloseTo(0.0145 * 1.5, 12);
    expect(tube['outerRadius']).toBeCloseTo(nose['aftRadius'] as number, 12);
    expect(res.notes.join(' ')).toContain('it was NOT snapped');
    expect(res.needsAttention).toBe(true);
  });

  it('does NOT cry "no longer fits" when snapping is what restores the fit', () => {
    // The check has to describe the bore the user will really get. A 27.4 mm
    // mount at 1.9x lands on 52.1 mm, which a 54 will not enter - but snapped
    // it becomes exactly 54 and the motor fits again. Warning anyway is how a
    // warning gets trained out of people.
    const t = withMount(0.0274);
    const unsnapped = previewMounts(t, 1.9, { assignedMotorDiameters: { mt: 0.054 }, snapMounts: false });
    const snapped = previewMounts(t, 1.9, { assignedMotorDiameters: { mt: 0.054 }, snapMounts: true });
    expect(unsnapped[0]!.motorStillFits).toBe(false);
    expect(snapped[0]!.motorStillFits).toBe(true);
    expect(snapped[0]!.finalBoreMm).toBeCloseTo(54, 9);
    // …and the note follows the same setting.
    expect(scaleRocket(t, 1.9, { snapMounts: true, assignedMotorDiameters: { mt: 0.054 } })
      .notes.join(' ')).not.toContain('no longer fits');
    expect(scaleRocket(t, 1.9, { assignedMotorDiameters: { mt: 0.054 } })
      .notes.join(' ')).toContain('no longer fits');
  });

  it('previews the bore the SCALED TREE really has, blank wall included', () => {
    // While scaleNode multiplied a thickness only when it was PRESENT, an
    // absent wall stayed the kernel's 0.5 mm on the bigger tube, and a preview
    // multiplying the whole bore by k disagreed with the applied tree by
    // 2 x 0.0005 x (k-1) - the same reader/writer split the snap path closed.
    // The preview runs scaleNode itself, so it agrees whatever scaleNode does;
    // since 2026-10-01 that is to scale the 0.5 mm wall the kernel flies.
    const blank: RocketTree = {
      name: 'blank', components: [{
        type: 'stage', id: 's', children: [{
          type: 'bodytube', id: 'b', length: 0.5, outerRadius: 0.03, children: [{
            type: 'innertube', id: 'mt', length: 0.2, outerRadius: 0.0145,
            motorMount: true, position: { method: 'bottom', offset: 0 },
          } as ComponentNode],
        } as ComponentNode],
      } as ComponentNode],
    };
    const preview = previewMounts(blank, 2)[0]!;
    const applied = findNode(scaleRocket(blank, 2).tree, 'mt')!;
    expect(applied['thickness']).toBeCloseTo(0.001, 12); // the kernel's 0.5 mm, x2
    expect(preview.scaledBoreMm).toBeCloseTo(mountBore(applied) * 1000, 9);
    // 0.029 outer less a 1 mm wall: 56.0 mm, 28.0 x 2. It was 57.0 while the
    // wall stayed 0.5 mm.
    expect(preview.scaledBoreMm).toBeCloseTo(56, 9);
  });

  it('a min-diameter mount is never counted as snappable, motor and all', () => {
    // The !isAirframe term in finalBoreMm had no test: the min-diameter case
    // passed no motor, so motorStillFits was unconditionally true and the
    // guard never ran. With a motor loaded the mutation is visible - snapping
    // would report a fit for a bore the transform then refuses to change.
    const md: RocketTree = {
      name: 'md', components: [{
        type: 'stage', id: 's', children: [{
          type: 'bodytube', id: 'b', length: 0.5, outerRadius: 0.0145, thickness: 0.0008,
          motorMount: true,
        } as ComponentNode],
      } as ComponentNode],
    };
    // Bore 27.4 x 1.9 = 52.1 mm; a 54 will not enter it, and snapping is
    // refused because this tube IS the airframe.
    const p = previewMounts(md, 1.9, { assignedMotorDiameters: { b: 0.054 }, snapMounts: true })[0]!;
    expect(p.isAirframe).toBe(true);
    expect(p.snappable).toBe(false);
    expect(p.finalBoreMm).toBeCloseTo(p.scaledBoreMm, 9);
    expect(p.motorStillFits).toBe(false);
  });

  it('names the FINAL bore when a motor stops fitting, not the pre-snap one', () => {
    // 27.4 mm bore at 1.9x is 52.1 mm and a 54 will not enter it; snapped, the
    // bore is exactly 54 and it does. Whichever way the user leaves the tick
    // box, the note has to name the bore they are getting.
    const t = withMount(0.0274);
    const unsnapped = scaleRocket(t, 1.9, { assignedMotorDiameters: { mt: 0.054 } });
    expect(unsnapped.notes.join(' ')).toContain('no longer fits the 52.06 mm (2.05 in) bore');
    const snapped = scaleRocket(t, 1.9, {
      snapMounts: true, assignedMotorDiameters: { mt: 0.054 },
    });
    expect(snapped.notes.join(' ')).not.toContain('no longer fits');

    // And the case where the two bores DIFFER and the motor fits neither:
    // 27.4 mm halved is 13.7 mm, snapped to the standard 13. The note must
    // name 13.0 — the bore the user gets — not the 13.7 it passed through.
    const shrunk = scaleRocket(t, 0.5, {
      snapMounts: true, assignedMotorDiameters: { mt: 0.029 },
    }).notes.join(' ');
    expect(shrunk).toContain('no longer fits the 13 mm (0.512 in) bore');
    expect(shrunk).not.toContain('fits the 13.7 mm');
  });

  it('counts a protuberance’s typed weight in the re-weigh note too', () => {
    // Same gap as the mass component one, one type over: scaleNode cubes a
    // protuberance's `mass` exactly the same way, so naming only
    // 'masscomponent' in the count left it silent.
    const t: RocketTree = {
      name: 'bump', components: [{
        type: 'stage', id: 's', children: [{
          type: 'bodytube', id: 'b', length: 0.5, outerRadius: 0.03, children: [{
            type: 'protuberance', id: 'pr', width: 0.02, height: 0.01, mass: 0.04,
            position: { method: 'top', offset: 0.1 },
          } as unknown as ComponentNode],
        } as ComponentNode],
      } as ComponentNode],
    };
    expect(scaleRocket(t, 2).notes.join(' ')).toContain('1 pinned mass');
    expect(findNode(scaleRocket(t, 2).tree, 'pr')!['mass']).toBeCloseTo(0.32, 12);
  });

  it('a protuberance at its DEFAULT mass of 0 is not a pinned mass', () => {
    // The sibling of the test above, and the case it created: a protuberance is
    // born with `mass: 0` (schema.ts), the .ork reader always writes the key,
    // and the field's own label reads "0 = not counted". Counting `!== null`
    // made every design holding a stock protuberance tell the user to go and
    // re-weigh a part that weighs nothing.
    const bump = (mass: number): RocketTree => ({
      name: 'bump', components: [{
        type: 'stage', id: 's', children: [{
          type: 'bodytube', id: 'b', length: 0.5, outerRadius: 0.03, children: [{
            type: 'protuberance', id: 'pr', width: 0.02, height: 0.01, mass,
            position: { method: 'top', offset: 0.1 },
          } as unknown as ComponentNode],
        } as ComponentNode],
      } as ComponentNode],
    });
    expect(scaleRocket(bump(0), 2).notes.join(' ')).not.toContain('pinned mass');
    // Not a blanket "protuberances never count" — a typed weight still does.
    expect(scaleRocket(bump(0.04), 2).notes.join(' ')).toContain('1 pinned mass');
    // Same for a deliberate overrideMass of 0: 0 · k³ is 0, so there is
    // nothing for the reader to go and check.
    const zeroOverride: RocketTree = {
      name: 'z', components: [{
        type: 'stage', id: 's', children: [{
          type: 'bodytube', id: 'b', length: 0.5, outerRadius: 0.03, overrideMass: 0,
        } as ComponentNode],
      } as ComponentNode],
    };
    expect(scaleRocket(zeroOverride, 2).notes.join(' ')).not.toContain('pinned mass');
  });

  it('flags an assigned motor that no longer fits', () => {
    const t = withMount(0.038);
    const shrunk = previewMounts(t, 0.5, { assignedMotorDiameters: { mt: 0.038 } });
    expect(shrunk[0]!.motorStillFits).toBe(false);
    const grown = previewMounts(t, 2, { assignedMotorDiameters: { mt: 0.038 } });
    expect(grown[0]!.motorStillFits).toBe(true);
  });

  it('CR-4 tests an off-catalogue EX motor against the scaled bore', () => {
    const tree = withMount(0.040);
    expect(previewMounts(tree, 1.5, { assignedMotorDiameters: { mt: 0.040 } })[0]!.motorStillFits).toBe(true);
    expect(previewMounts(tree, 0.95, { assignedMotorDiameters: { mt: 0.040 } })[0]!.motorStillFits).toBe(false);
    expect(scaleRocket(tree, 1.5, { assignedMotorDiameters: { mt: 0.040 } }).notes.join(' ')).not.toContain('no longer fits');
  });

  it('the SNAP can lose a motor the scaled bore kept, and says so', () => {
    // The branch that was left out on the reasoning that snapping goes to the
    // NEAREST class, so anything the scaled bore accepted the snapped bore
    // accepts too. False: `nearestCommonClass` only ever answers with a COMMON
    // class, and the motor database really holds 10.5, 20, 32, 64, 81 and
    // 161 mm ones. The earlier attempt to build this case used a 45 mm motor,
    // which is not a class the database has — which is why it looked unreachable.
    //
    // 31.75 mm bore x2 = 63.5 mm, which takes a 64 mm motor (bores run 1 mm
    // oversize). Nearest COMMON class to 63.5 is 54, and 64 does not go in 54.
    const t = withMount(0.03175);
    const unsnapped = previewMounts(t, 2, { assignedMotorDiameters: { mt: 0.064 }, snapMounts: false })[0]!;
    expect(unsnapped.scaledBoreMm).toBeCloseTo(63.5, 9);
    expect(unsnapped.nearestMm).toBe(54);
    expect(unsnapped.motorStillFits).toBe(true);

    const snapped = previewMounts(t, 2, { assignedMotorDiameters: { mt: 0.064 }, snapMounts: true })[0]!;
    expect(snapped.motorStillFits).toBe(false);
    // The discriminant that separates "the scale lost it" from "the snap lost
    // it" — the second is undone by clearing a checkbox.
    expect(snapped.motorFitsUnsnapped).toBe(true);

    const notes = scaleRocket(t, 2, { snapMounts: true, assignedMotorDiameters: { mt: 0.064 } })
      .notes.join(' ');
    expect(notes).toContain('Snapping to the standard size is what lost it');
    expect(notes).toContain('63.5 mm (2.5 in) bore still takes it');
  });

  it('does NOT blame the snap when the scale is what lost the motor', () => {
    // The other half: shrinking loses the motor whatever the checkbox says, and
    // telling the user to untick a box that will not help is worse than silence.
    const t = withMount(0.038);
    const p = previewMounts(t, 0.5, { assignedMotorDiameters: { mt: 0.038 }, snapMounts: true })[0]!;
    expect(p.motorStillFits).toBe(false);
    expect(p.motorFitsUnsnapped).toBe(false);
    const notes = scaleRocket(t, 0.5, { snapMounts: true, assignedMotorDiameters: { mt: 0.038 } })
      .notes.join(' ');
    expect(notes).toContain('no longer fits');
    expect(notes).not.toContain('what lost it');
  });

  it('one verdict drives the list, the notes and the notice', () => {
    // These three used to be re-derived independently and two had already
    // drifted: an off-class AIRFRAME mount with the snap OFF was told by the
    // dialog it was "left for you to resize" — an explanation of a snap that
    // was never going to happen — and by the notes that it simply was not a
    // standard size.
    // NOT factor 1 — scaleRocket short-circuits k === 1 to no notes at all, so
    // a fixture built on it cannot reach the branches this pins.
    // 20 mm bore x2 = 40 mm, nearest class 38: off-class after scaling.
    const airframe: RocketTree = {
      name: 'min', components: [{
        type: 'stage', id: 's', children: [{
          type: 'bodytube', id: 'b', length: 0.5, outerRadius: 0.0105, thickness: 0.0005,
          motorMount: true,
        } as ComponentNode],
      } as ComponentNode],
    };
    expect(previewMounts(airframe, 2, { assignedMotorDiameters: {}, snapMounts: false })[0]!.scaledBoreMm).toBeCloseTo(40, 9);
    expect(previewMounts(airframe, 2, { assignedMotorDiameters: {}, snapMounts: false })[0]!.verdict).toBe('off-class');
    expect(previewMounts(airframe, 2, { assignedMotorDiameters: {}, snapMounts: true })[0]!.verdict).toBe('airframe-left');
    // Only the snap-on case may talk about being left for the user to resize.
    expect(scaleRocket(airframe, 2, { snapMounts: false }).notes.join(' '))
      .not.toContain('NOT snapped');
    expect(scaleRocket(airframe, 2, { snapMounts: true }).notes.join(' '))
      .toContain('NOT snapped');
    // needsAttention is the third consumer and must agree with both.
    expect(scaleRocket(airframe, 2, { snapMounts: false }).needsAttention).toBe(true);
    expect(scaleRocket(airframe, 2, { snapMounts: true }).needsAttention).toBe(true);
    // …and a mount that lands ON a class needs no attention under either
    // setting. 27 mm bore x2 = 54 mm exactly.
    const onClass = withMount(0.027);
    expect(previewMounts(onClass, 2, { assignedMotorDiameters: {}, snapMounts: false })[0]!.verdict).toBe('on-class');
    expect(scaleRocket(onClass, 2, { snapMounts: false }).needsAttention).toBe(false);
    expect(scaleRocket(onClass, 2, { snapMounts: true }).needsAttention).toBe(false);
  });

  it('says UP when the snap goes up, DOWN when it goes down', () => {
    // Both directions, because a hard-coded word and an INVERTED comparison
    // fail differently and only one fixture sees each. The app's own default
    // design is the up case (18 mm bore x2 = 36, snapped up to 38) and every
    // fixture the suite had before was a down case, which is how "snapped up
    // from" survived on a mount that shrank.
    const up = scaleRocket(withMount(0.018), 2, { snapMounts: true }).notes.join(' ');
    expect(up).toContain('snapped up to the standard 38 mm');

    // 27.4 x2 = 54.8, snapped down to 54.
    const down = scaleRocket(withMount(0.0274), 2, { snapMounts: true }).notes.join(' ');
    expect(down).toContain('snapped down to the standard 54 mm');
  });

  it('the owner’s LOC IV case: 75 is the arithmetic, 98 is what you build', () => {
    // His 2026-09-01a report, measured rather than taken on trust. A LOC IV is
    // a 4 in (101.6 mm) airframe on a 38 mm mount; LOC's BT 7.51 is 190.75 mm,
    // so the factor is 1.8775 and the mount scales to 71.34 mm, whose nearest
    // common class is 75. "which is the proper scale, but most people would
    // choose a 98mm motor mount in a rocket that large."
    const t = withMount(0.038);
    const k = (7.51 * 25.4) / (4.0 * 25.4);
    const arithmetic = previewMounts(t, k)[0]!;
    expect(arithmetic.scaledBoreMm).toBeCloseTo(71.345, 2);
    expect(arithmetic.nearestMm).toBe(75);

    // Choosing 98 overrides both the scaled size and the nearest.
    const chosen = previewMounts(t, k, { mountChoices: { mt: { boreMm: 98 } } })[0]!;
    expect(chosen.targetBoreMm).toBe(98);
    expect(chosen.finalBoreMm).toBe(98);
    expect(chosen.verdict).toBe('resized');

    const out = scaleRocket(t, k, { mountChoices: { mt: { boreMm: 98 } } });
    // The applied tube really has a 98 mm bore, wall preserved.
    expect(mountBore(findNode(out.tree, 'mt')!) * 1000).toBeCloseTo(98, 9);
    expect(out.notes.join(' ')).toContain('resized to the standard 98 mm mount you chose');
    // A size he asked for is not a complaint.
    expect(out.needsAttention).toBe(false);
  });

  it('a per-mount choice overrides the global snap toggle, both ways', () => {
    const t = withMount(0.0274); // 54.8 mm at 2x -> snaps down to 54
    // Toggle on, no choice: snapped.
    expect(previewMounts(t, 2, { snapMounts: true })[0]!.verdict).toBe('snapped');
    // Toggle on, but this mount asked to be left alone.
    const left = previewMounts(t, 2, { snapMounts: true, mountChoices: { mt: 'scaled' } })[0]!;
    expect(left.targetBoreMm).toBeNull();
    expect(left.finalBoreMm).toBeCloseTo(54.8, 9);
    // Toggle OFF, but this mount asked for the nearest.
    const snapped = previewMounts(t, 2, { snapMounts: false, mountChoices: { mt: 'nearest' } })[0]!;
    expect(snapped.targetBoreMm).toBe(54);
    expect(snapped.verdict).toBe('snapped');
  });

  it('a custom bore that is not a standard size is applied and named as itself', () => {
    // For the EX builders: "allow those users that fabricate their own EX motor
    // sizes to input a number."
    const t = withMount(0.038);
    const p = previewMounts(t, 2, { mountChoices: { mt: { boreMm: 64 } } })[0]!;
    expect(p.finalBoreMm).toBe(64);
    expect(p.verdict).toBe('resized');
    const out = scaleRocket(t, 2, { mountChoices: { mt: { boreMm: 64 } } });
    expect(mountBore(findNode(out.tree, 'mt')!) * 1000).toBeCloseTo(64, 9);
    // Named as a plain number, NOT dressed up as a standard class.
    expect(out.notes.join(' ')).toContain('resized to the 64 mm (2.52 in) mount you chose');
    expect(out.notes.join(' ')).not.toContain('standard 64');
  });

  it('an on-class mount is still choosable, and a body-tube mount is not', () => {
    // The measured hole in gating on `snappable`: a mount already sitting on a
    // class has nothing for the TOGGLE to do, but "my scaled 75 should be a 98"
    // is exactly the owner's case, so the pulldown must still be offered.
    const onClass = previewMounts(withMount(0.027), 2)[0]!; // 27 -> 54 exactly
    expect(onClass.verdict).toBe('on-class');
    expect(onClass.snappable).toBe(false);
    expect(onClass.choosable).toBe(true);

    // A mount that IS the airframe is never resized, whatever is asked.
    const airframe: RocketTree = {
      name: 'min', components: [{
        type: 'stage', id: 's', children: [{
          type: 'bodytube', id: 'b', length: 0.5, outerRadius: 0.0105, thickness: 0.0005,
          motorMount: true,
        } as ComponentNode],
      } as ComponentNode],
    };
    const af = previewMounts(airframe, 2, { mountChoices: { b: { boreMm: 98 } } })[0]!;
    expect(af.choosable).toBe(false);
    expect(af.targetBoreMm).toBeNull();
    expect(mountBore(findNode(
      scaleRocket(airframe, 2, { mountChoices: { b: { boreMm: 98 } } }).tree, 'b')!) * 1000)
      .toBeCloseTo(40, 9); // the scaled bore, untouched
  });

  it('the notes name a class the way the dialog does — 75/76, not 75', () => {
    // classLabel exists because the 75 class covers both 75 and 76 mm casings.
    // The dialog used it and the notes interpolated the raw number, so the same
    // mount in the same sitting was "75/76 mm" in one place and "75 mm" in the
    // other — which reads to a 76 mm casing owner as though their size was not
    // the one being targeted.
    const t = withMount(0.038); // 38 mm bore x2 = 76 mm -> class 75
    const p = previewMounts(t, 2, { assignedMotorDiameters: {}, snapMounts: true })[0]!;
    expect(p.nearestMm).toBe(75);
    expect(scaleRocket(t, 2, { snapMounts: true }).notes.join(' ')).toContain('75/76 mm');
  });

  it('snapping a case-airframe mount writes the bore mountBore will read back', () => {
    // `outerRadiusForBore` is the inverse of `mountBore`, caseAirframe branch
    // included. Nothing in the UI makes a caseAirframe INNER tube today — which
    // is exactly why the writer's hard-coded `bore/2 + wall` looked safe — so
    // this builds one directly: a split held shut by call-site geometry is one
    // wrong assumption away from opening.
    const t: RocketTree = {
      name: 'case', components: [{
        type: 'stage', id: 's', children: [{
          type: 'bodytube', id: 'b', length: 0.5, outerRadius: 0.04, children: [{
            type: 'innertube', id: 'mt', length: 0.2, outerRadius: 0.0175,
            thickness: 0.0008, motorMount: true, caseAirframe: true,
            position: { method: 'bottom', offset: 0 },
          } as unknown as ComponentNode],
        } as ComponentNode],
      } as ComponentNode],
    };
    // caseAirframe: the bore IS the outer diameter. 17.5 mm radius -> 35 mm,
    // x2 = 70 mm, nearest common class 75.
    const p = previewMounts(t, 2, { assignedMotorDiameters: {}, snapMounts: true })[0]!;
    expect(p.scaledBoreMm).toBeCloseTo(70, 9);
    expect(p.nearestMm).toBe(75);
    expect(p.finalBoreMm).toBeCloseTo(75, 9);
    const applied = scaleRocket(t, 2, { snapMounts: true }).tree;
    // The promise the preview made, read back through the reader. With the old
    // writer this came out at 75 + 2x1.6 = 78.2 mm.
    expect(mountBore(findNode(applied, 'mt')!) * 1000).toBeCloseTo(75, 9);
  });

  it('a SOLID tube has no bore, whatever wall it states', () => {
    // Solid (filled): BodyTube.getInnerRadius, and so getMotorMountDiameter,
    // is 0. Read through its wall, a solid 60 mm rod with a 1 mm wall
    // previewed a 58 mm bore, and the .ork reader's solid tube, which states
    // no wall, the kernel's 0.3 mm one: 59.4 mm.
    const rod = { type: 'bodytube', id: 'b', length: 0.3, motorMount: true, outerRadius: 0.03, thickness: 0.001 };
    const solid = { ...rod, filled: true };
    expect(mountBore(solid as ComponentNode)).toBe(0);
    expect(mountBore({ ...solid, thickness: undefined } as ComponentNode)).toBe(0);
    expect(mountBore({ ...rod, filled: false } as ComponentNode) * 1000).toBeCloseTo(58, 9);
    // A case airframe's bore is its outside, which no reading of the wall moves.
    expect(mountBore({ ...solid, caseAirframe: true } as ComponentNode) * 1000).toBeCloseTo(60, 9);
    const t = { name: 'rod', components: [{ type: 'stage', id: 's', children: [
      { type: 'nosecone', id: 'n', length: 0.1, aftRadius: 0.03 }, solid,
    ] }] } as unknown as RocketTree;
    const [m] = previewMounts(t, 2);
    expect(m!.boreMm).toBe(0);
    expect(m!.scaledBoreMm).toBe(0);
  });
});

describe('scaleRocket — guardrails and reporting', () => {
  it('a pinned mass scales the way the SAME part’s computed mass does', () => {
    // Densities are untouched, so a COMPUTED canopy goes as k^2 and a computed
    // cord as k. A PINNED one has to match, or a design where the user typed a
    // weight behaves differently from one where they did not - and a preset
    // pins one automatically, since most catalogue chutes carry a mass that
    // presetPatch writes as overrideMass. Under a flat cube a catalogued 85 g
    // chute came out at 680 g, while the summary printed beside it said
    // recovery gear does not go as the cube.
    const t: RocketTree = {
      name: 'pinned', components: [{
        type: 'stage', id: 's', children: [{
          type: 'bodytube', id: 'b', length: 0.5, outerRadius: 0.03, children: [
            { type: 'parachute', id: 'pc', diameter: 0.6, overrideMass: 0.08505,
              position: { method: 'top', offset: 0.1 } } as ComponentNode,
            { type: 'streamer', id: 'sm', stripLength: 0.8, stripWidth: 0.08, overrideMass: 0.01,
              position: { method: 'top', offset: 0.2 } } as ComponentNode,
            { type: 'shockcord', id: 'sc', cordLength: 2, overrideMass: 0.02,
              position: { method: 'top', offset: 0.3 } } as ComponentNode,
            { type: 'masscomponent', id: 'mc', mass: 0.025, length: 0.05, radius: 0.02,
              position: { method: 'top', offset: 0.4 } } as ComponentNode,
          ],
        } as ComponentNode],
      } as ComponentNode],
    };
    const out = scaleRocket(t, 2).tree;
    expect(findNode(out, 'pc')!['overrideMass']).toBeCloseTo(0.08505 * 4, 12);  // area
    expect(findNode(out, 'sm')!['overrideMass']).toBeCloseTo(0.01 * 4, 12);     // area
    expect(findNode(out, 'sc')!['overrideMass']).toBeCloseTo(0.02 * 2, 12);     // length
    expect(findNode(out, 'mc')!['mass']).toBeCloseTo(0.025 * 8, 12);            // volume
  });

  it('a fixed-size part keeps its CG override too, not just its dimensions', () => {
    // A rail button that is still 9.7 mm across must keep a CG station measured
    // within it. Scaling the override alone points it outside the part.
    const t: RocketTree = {
      name: 'cg', components: [{
        type: 'stage', id: 's', children: [{
          type: 'bodytube', id: 'b', length: 0.5, outerRadius: 0.03, children: [
            { type: 'railbutton', id: 'rb', outerDiameter: 0.0102, overrideCGX: 0.004,
              position: { method: 'top', offset: 0.2 } } as ComponentNode,
            { type: 'fairing', id: 'fa', length: 0.1, width: 0.04, height: 0.03,
              overrideCGX: 0.05, position: { method: 'top', offset: 0.3 } } as ComponentNode,
            { type: 'masscomponent', id: 'mc', mass: 0.02, length: 0.05, overrideCGX: 0.02,
              position: { method: 'top', offset: 0.4 } } as ComponentNode,
          ],
        } as ComponentNode],
      } as ComponentNode],
    };
    const out = scaleRocket(t, 3).tree;
    expect(findNode(out, 'rb')!['overrideCGX']).toBe(0.004);            // unscaled part
    expect(findNode(out, 'fa')!['overrideCGX']).toBe(0.05);             // unscaled part
    expect(findNode(out, 'mc')!['overrideCGX']).toBeCloseTo(0.06, 12);  // scaled part
  });

  it('a factor of 1, 0 or NaN is a no-op that returns the same tree', () => {
    const t = kitchenSink();
    for (const f of [1, 0, -2, NaN, Infinity]) {
      const r = scaleRocket(t, f);
      expect(r.tree).toBe(t);
      expect(r.notes).toEqual([]);
    }
  });

  it('does not mutate the tree it was given', () => {
    const t = kitchenSink();
    const snapshot = JSON.stringify(t);
    scaleRocket(t, K);
    expect(JSON.stringify(t)).toBe(snapshot);
  });

  it.each([[0.03, 'x'], [0.03, NaN], [Infinity, 0.03]])('copies an unreadable freeform point [%s, %s] and position without scaling them', (x, y) => {
    // The JSON snapshot above cannot see this: it proves the INPUT unchanged,
    // not that the output is separate from it. `{ ...n }` left a position
    // whose offset is not a number, and a malformed `points` row, shared by
    // reference between the two trees (audit 2026-09-22, from the 8 September
    // record) — one in-place edit away from "scaling changed my original".
    const row = [x, y];
    const pos = { method: 'top', offset: 'auto' };
    const t: RocketTree = {
      name: 'alias', components: [{
        type: 'stage', id: 's', children: [{
          type: 'bodytube', id: 'b', length: 0.3, outerRadius: 0.02, children: [
            { type: 'freeformfinset', id: 'ff', finCount: 3, points: [[0, 0], row, [0.05, 0]] } as unknown as ComponentNode,
            { type: 'launchlug', id: 'lug', length: 0.03, outerRadius: 0.003, position: pos } as unknown as ComponentNode,
          ],
        } as ComponentNode],
      } as ComponentNode],
    };
    const out = scaleRocket(t, K).tree;
    const outRow = (findNode(out, 'ff')!['points'] as unknown[])[1];
    expect(outRow).toEqual(row);
    expect(outRow).not.toBe(row);
    expect(findNode(out, 'lug')!.position).toEqual(pos);
    expect(findNode(out, 'lug')!.position).not.toBe(pos);
  });

  it('counts a mass component in the re-weigh note, not just an overrideMass', () => {
    // A mass component's `mass` IS its pinned weight - there is no geometry to
    // compute one from - so a design whose ballast is all mass components used
    // to get no "re-weigh it" note at all.
    const t: RocketTree = {
      name: 'ballast', components: [{
        type: 'stage', id: 's', children: [{
          type: 'bodytube', id: 'b', length: 0.5, outerRadius: 0.03, children: [
            { type: 'masscomponent', id: 'mc', mass: 0.025, length: 0.05, radius: 0.02,
              position: { method: 'top', offset: 0.1 } } as ComponentNode,
          ],
        } as ComponentNode],
      } as ComponentNode],
    };
    const notes = scaleRocket(t, 2).notes.join(' ');
    expect(notes).toContain('1 pinned mass');
    expect(notes).toContain('re-weigh it');
    expect(findNode(scaleRocket(t, 2).tree, 'mc')!['mass']).toBeCloseTo(0.2, 12);
  });

  it('drops a RASAero stated LAUNCH weight rather than cubing the motor inside it', () => {
    // A stage marked by the RASAero importer carries the file's stated launch
    // weight with a motor still inside it (services/statedLaunchWeight.ts).
    // Scaling multiplied that motor's weight by k³ along with the airframe and
    // KEPT the mark, so the reconcile then subtracted an UNSCALED motor from a
    // scaled figure. MEASURED on MESOS at 2x: the sustainer's 10.573 kg became
    // 84.59 kg and loading the M787 wrote 77.61 kg as “airframe” against a true
    // 28.81 (2026-09-08, from review). This handler already drops the measured
    // mass and the weighed pad mass for the same reason; the mark was missed.
    const t: RocketTree = {
      name: 'mesos-ish',
      components: [{
        type: 'stage',
        id: 'st',
        name: 'Sustainer',
        overrideMass: 10.573,
        overrideSubcomponentsMass: true,
        overrideCGX: 1.168,
        overrideSubcomponentsCG: true,
        overrideIncludesMotor: 'M787',
        children: [{ type: 'bodytube', id: 'bt', length: 2.4, outerRadius: 0.04, thickness: 0.002 }],
      } as unknown as ComponentNode],
    };
    const out = scaleRocket(t, 2);
    const st = out.tree.components[0]!;
    expect(st['overrideIncludesMotor']).toBeUndefined();
    expect(st['overrideMass']).toBeUndefined();
    expect(st['overrideSubcomponentsMass']).toBeUndefined();
    expect(st['overrideCGX']).toBeUndefined();
    expect(st['overrideSubcomponentsCG']).toBeUndefined();
    // The number this replaces, stated so the regression is named.
    expect(10.573 * 8).toBeCloseTo(84.584, 3);
    const notes = out.notes.join(' ');
    expect(notes).toContain('“Sustainer”');
    expect(notes).toContain('“M787”');
    expect(notes).toContain('lost the mass and CG the RASAero file stated');
    expect(notes).toContain('back on its computed geometry');
    // A mass that just changed by 23 lb must not sit in a collapsed bar.
    expect(out.needsAttention).toBe(true);
    // And it is not counted as a pinned mass that survived the scale — that
    // note tells the reader to go and re-weigh something that is still there.
    expect(notes).not.toContain('pinned mass');
  });

  it('leaves an ordinary stage mass override alone', () => {
    const t: RocketTree = {
      name: 'plain',
      components: [{
        type: 'stage', id: 'st', name: 'Sustainer',
        overrideMass: 10.573, overrideSubcomponentsMass: true, overrideCGX: 1.168,
        children: [{ type: 'bodytube', id: 'bt', length: 2.4, outerRadius: 0.04, thickness: 0.002 }],
      } as unknown as ComponentNode],
    };
    const st = scaleRocket(t, 2).tree.components[0]!;
    expect(st['overrideMass']).toBeCloseTo(10.573 * 8, 9);
    expect(st['overrideCGX']).toBeCloseTo(1.168 * 2, 9);
  });

  it('Dec21:S3a-b1 scales a user mass normally while dropping a motor-inclusive CG', () => {
    const launch: ComponentNode = { type: 'stage', id: 's', overrideMass: 0.4, overrideCGX: 0.1,
      [OVERRIDE_INCLUDES_MOTOR]: 'M787', children: [{ type: 'bodytube', length: 0.5, outerRadius: 0.02 }] };
    const edited = { ...launch, ...retireIncludedMotorFigure(launch, 'mass'), overrideMass: 0.2 };
    const scaled = scaleRocket({ components: [edited] }, 2);
    expect(scaled.tree.components[0]?.['overrideMass']).toBeCloseTo(1.6, 9);
    expect(scaled.tree.components[0]?.['overrideCGX']).toBeUndefined();
    expect(scaled.notes.join(' ')).toContain('lost the CG');
    expect(scaled.notes.join(' ')).toContain('1 pinned mass scaled');
  });

  it('Dec21:S3a-b1 scales a typed CG while retiring the marked mass', () => {
    const launch: ComponentNode = { id: 's', type: 'stage', overrideMass: 0.4, overrideCGX: 0.2,
      [OVERRIDE_INCLUDES_MOTOR]: 'M787', children: [{ type: 'bodytube', length: 0.5, outerRadius: 0.02 }] };
    const edited = { ...launch, ...retireIncludedMotorFigure(launch, 'cg'), overrideCGX: 0.15 };
    const scaled = scaleRocket({ components: [edited] }, 2);
    const stage = scaled.tree.components[0]!;
    expect(stage['overrideCGX']).toBeCloseTo(0.3, 9);
    expect('overrideMass' in stage).toBe(false);
    expect(OVERRIDE_INCLUDES_MOTOR in stage).toBe(false);
    expect(scaled.notes.join(' ')).toContain('lost the mass');
  });

  it('measures the rocket for the headline', () => {
    const t = kitchenSink();
    expect(maxBodyDiameter(t)).toBeCloseTo(0.1, 12);
    // The CORE chain only: nose + transition + body tube. The pod's 0.2 m tube
    // and the booster's 0.25 m tube hang off the side and are not length.
    expect(rocketLength(t)).toBeCloseTo(0.3 + 0.1 + 0.9, 12);
    const notes = scaleRocket(t, 2).notes;
    expect(notes[0]).toContain('200.0 %');
    expect(notes.join(' ')).toContain('camera shrouds and rail buttons');
    expect(notes.join(' ')).toContain('Reynolds');
  });
});

describe('scaleRocket — a parachute with no diameter', () => {
  it('scales it from the 0.3 m it flies, so its vent ratio and its flown Cd hold', () => {
    // Review of board Tier 1 row 31 (2026-09-24): an absent canopy diameter
    // flies 0.3 m, it does not size itself. Scaled present-only, the canopy
    // stayed 0.3 m while its spill hole doubled: Cd 1.5 with a 0.1 m hole flew
    // 1.33 before a 2x scale and 0.83 after.
    const t = {
      name: 'p', components: [{
        type: 'stage', id: 's', children: [{
          type: 'bodytube', id: 'b', length: 0.5, outerRadius: 0.03, thickness: 0.001,
          children: [{ type: 'parachute', id: 'pc', cd: 1.5, spillHoleDiameter: 0.1 }],
        }],
      }],
    } as unknown as RocketTree;
    const out = scaleRocket(t, 2).tree;
    const pc = findNode(out, 'pc')!;
    expect(pc['diameter']).toBeCloseTo(0.6, 12);
    expect(pc['spillHoleDiameter']).toBeCloseTo(0.2, 12);
    const flownCd = (tree: RocketTree): number => findNode(engineTree(tree), 'pc')!['cd'] as number;
    expect(flownCd(t)).toBeCloseTo(1.5 * (1 - (0.1 / 0.3) ** 2), 12);
    expect(flownCd(out)).toBeCloseTo(flownCd(t), 12);
  });
});

/**
 * A DIMENSION LEFT TO THE KERNEL IS STILL A DIMENSION (audit 2026-09-30, on
 * review). An absent `length`, `outerRadius`, `thickness`, `rootChord`, …
 * flies the bridge's constant (ComponentFactory.java: a 300 mm tube of 12 mm
 * radius, a 70 mm nose, a 10 g mass component, a 0.3 m line). The walk scaled
 * present keys only, so such a part kept its size while the rest of the rocket
 * grew round it: a nose, tube and transition with no length came out of a 2x
 * scale 420 mm long, as they went in, under a dialog promising 840 mm; a tube
 * with no radius kept 12 mm under a nose grown to 24.
 */
describe('scaleRocket — a dimension the design leaves to the kernel', () => {
  /** Every type that defaults a dimension, each bare or with the bridge's defaults written in. */
  const design = (stated: boolean): RocketTree => {
    const d = (type: string, id: string, dims: Record<string, number>, extra: Record<string, unknown> = {}) =>
      ({ type, id, ...(stated ? dims : {}), ...extra } as unknown as ComponentNode);
    return {
      name: stated ? 'stated' : 'bare',
      components: [{
        type: 'stage', id: 's', children: [
          d('nosecone', 'n', { length: 0.07, aftRadius: 0.012, thickness: 0.002 }, { shape: 'ogive' }),
          {
            ...d('bodytube', 'b', { length: 0.3, outerRadius: 0.012, thickness: 0.0003 }),
            children: [
              d('trapezoidfinset', 'tf', { rootChord: 0.05, tipChord: 0.03, sweep: 0.02, height: 0.03, thickness: 0.003 }),
              d('ellipticalfinset', 'ef', { rootChord: 0.05, height: 0.03, thickness: 0.003 },
                { position: { method: 'top', offset: 0.05 } }),
              d('tubefinset', 'tu', { length: 0.1 }, { position: { method: 'top', offset: 0.1 } }),
              d('innertube', 'mm', { length: 0.07, outerRadius: 0.0095, thickness: 0.0005 }, { motorMount: true }),
              d('tubecoupler', 'tc', { length: 0.05, thickness: 0.0005 }, { position: { method: 'top', offset: 0 } }),
              d('centeringring', 'cr', { length: 0.002 }, { position: { method: 'top', offset: 0.2 } }),
              d('bulkhead', 'bh', { length: 0.002 }, { position: { method: 'top', offset: 0.06 } }),
              d('engineblock', 'eb', { length: 0.005, thickness: 0.00095 }, { position: { method: 'top', offset: 0.22 } }),
              d('launchlug', 'll', { length: 0.05 }, { position: { method: 'top', offset: 0.1 } }),
              d('masscomponent', 'mc', { length: 0.02, radius: 0.005, mass: 0.01 }, { position: { method: 'top', offset: 0.07 } }),
              d('parachute', 'pc', { diameter: 0.3, lineLength: 0.3, packedLength: 0.025, packedRadius: 0.0125 },
                { position: { method: 'top', offset: 0.09 } }),
              d('streamer', 'sm', { stripLength: 0.5, stripWidth: 0.05, packedLength: 0.025, packedRadius: 0.0125 },
                { position: { method: 'top', offset: 0.11 } }),
              d('shockcord', 'sc', { cordLength: 0.3, packedLength: 0.025, packedRadius: 0.0125 },
                { position: { method: 'top', offset: 0.13 } }),
            ],
          } as ComponentNode,
          // A boat tail: the fore radius is AUTOMATIC (no constant), the aft one stated in both.
          d('transition', 't', { length: 0.05, thickness: 0.002 }, { aftRadius: 0.008 }),
        ],
      } as ComponentNode],
    };
  };
  const IDS = ['n', 'b', 'tf', 'ef', 'tu', 'mm', 'tc', 'cr', 'bh', 'eb', 'll', 'mc', 'pc', 'sm', 'sc', 't'];

  it('a part that leaves its dimensions to the kernel scales to what the same part stating them does', () => {
    const k = 2.5;
    const bare = OrkRocket.buildTree(engineTree(scaleRocket(design(false), k).tree));
    const stated = OrkRocket.buildTree(engineTree(scaleRocket(design(true), k).tree));
    const rel = (x: number, y: number) => Math.abs(x / y - 1);
    // Mass and station part by part: each one's size, as the kernel flies it.
    for (const id of IDS) {
      const a = bare.componentInfo(id);
      const b = stated.componentInfo(id);
      expect(rel(a.mass, b.mass), `${id} mass`).toBeLessThan(1e-9);
      expect(Math.abs(a.positionX - b.positionX), `${id} station`).toBeLessThan(1e-12);
    }
    const a = bare.staticInfo();
    const b = stated.staticInfo();
    for (const key of ['length', 'refDiameter', 'cp', 'cgEmpty', 'massEmpty', 'cna'] as const) {
      expect(rel(a[key], b[key]), key).toBeLessThan(1e-9);
    }
  });

  it('the dialog\'s headline numbers are the applied design\'s', () => {
    // The Scale dialog prints rocketLength x factor and maxBodyDiameter x
    // factor; both must be what the scaled tree measures. A tube with no
    // radius is 24 mm across, not 0.
    for (const stated of [false, true]) {
      const t = design(stated);
      expect(maxBodyDiameter(t), t.name).toBeCloseTo(0.024, 12);
      const out = scaleRocket(t, 2).tree;
      expect(rocketLength(out), t.name).toBeCloseTo(2 * rocketLength(t), 12);
      expect(maxBodyDiameter(out), t.name).toBeCloseTo(2 * maxBodyDiameter(t), 12);
    }
  });

  it('the reviewer\'s case: a nose, tube and transition with no length, 420 mm becomes 840', () => {
    const t = {
      name: 'r', components: [{ type: 'stage', id: 's', children: [
        { type: 'nosecone', id: 'n', aftRadius: 0.02 },
        { type: 'bodytube', id: 'b', outerRadius: 0.02, children: [
          { type: 'trapezoidfinset', id: 'f', rootChord: 0.05, tipChord: 0.03, sweep: 0.02, height: 0.03 },
        ] },
        { type: 'transition', id: 't', foreRadius: 0.02, aftRadius: 0.015 },
      ] }],
    } as unknown as RocketTree;
    expect(rocketLength(t)).toBeCloseTo(0.42, 12);
    const out = scaleRocket(t, 2).tree;
    expect(rocketLength(out)).toBeCloseTo(0.84, 12);
    for (const id of ['n', 'b', 't']) {
      expect(axialLength(findNode(out, id)!), id).toBeCloseTo(2 * axialLength(findNode(t, id)!), 12);
    }
    const flown = (tree: RocketTree) => OrkRocket.buildTree(engineTree(tree)).staticInfo().length;
    expect(Math.abs(flown(out) / flown(t) - 2)).toBeLessThan(1e-9);
  });

  it('a min-diameter mount with no radius or wall previews the bore it has and the one it gets', () => {
    // The body tube's own 12 mm radius and 0.3 mm wall: a 23.4 mm bore, not the
    // inner tube's 18 mm, and 46.8 mm at 2x.
    for (const stated of [false, true]) {
      const t = {
        name: 'md', components: [{ type: 'stage', id: 's', children: [
          { type: 'nosecone', id: 'n', length: 0.1, aftRadius: 0.012 },
          { type: 'bodytube', id: 'b', length: 0.3, motorMount: true,
            ...(stated ? { outerRadius: 0.012, thickness: 0.0003 } : {}) },
        ] }],
      } as unknown as RocketTree;
      const [m] = previewMounts(t, 2);
      expect(m!.boreMm, String(stated)).toBeCloseTo(23.4, 9);
      expect(m!.scaledBoreMm, String(stated)).toBeCloseTo(46.8, 9);
      const b = findNode(scaleRocket(t, 2).tree, 'b')!;
      expect(mountBore(b) * 1000, String(stated)).toBeCloseTo(46.8, 9);
    }
  });
});

it('B6 a pinned lug mass follows its computed mass ratio', () => {
  const t = kitchenSink();
  const lug = findNode(t, 'll')!;
  lug['overrideMass'] = 0.0067;
  const scaled = scaleRocket(t, 2);
  const out = findNode(scaled.tree, 'll')!;
  const volume = (n: ComponentNode) => {
    const r = n['outerRadius'] as number, wall = n['thickness'] as number;
    return Math.PI * (r ** 2 - (r - wall) ** 2) * (n['length'] as number);
  };
  expect((out['overrideMass'] as number) / 0.0067).toBeCloseTo(volume(out) / volume(lug), 12);
  expect(out['overrideMass']).toBeCloseTo(0.0134, 12);
  const computed = structuredClone(t);
  delete findNode(computed, 'll')!['overrideMass'];
  const mass = (tree: RocketTree) => OrkRocket.buildTree(engineTree(tree)).componentInfo('ll').mass;
  expect((out['overrideMass'] as number) / 0.0067).toBeCloseTo(mass(scaleRocket(computed, 2).tree) / mass(computed), 9);
  expect(scaled.notes.join(' ')).toContain('cord or launch lug');
});
it('B6 scales the implicit freeform outline as well as its thickness', () => {
  const t = kitchenSink();
  delete findNode(t, 'ff')!['points'];
  const scaled = findNode(scaleRocket(t, 2).tree, 'ff')!;
  expect(scaled['points']).toEqual([[0, 0], [0.05, 0.1], [0.15, 0.1], [0.1, 0]]);
  expect(findNode(t, 'ff')!['points']).toBeUndefined();
});

it('only attributes newly introduced freeform problems to scaling', () => {
  const t = kitchenSink();
  const fin = findNode(t, 'ff')!;
  fin['points'] = [[0, 0], [3, 1], [3.2, 0]];
  expect(scaledFinProblems(t, 1.1)).toEqual([]);
  expect(scaledFinProblems(t, 0.5)).toEqual([]);
  fin['points'] = [[0, 0], [1.3, 0.5], [1.35, 1], [1.5, 0]];
  expect(scaledFinProblems(t, 2).join(' ')).toContain('2500 mm (98.425 in)');
  expect(scaledFinProblems(t, 1.1)).toEqual([]);
});


it.each([INITIAL_UNITS, IMPERIAL_UNITS])('pairs the freeform scaling limit in selected units (%j)', units => {
  const t = kitchenSink();
  findNode(t, 'ff')!['points'] = [[0, 0], [1.3, 0.5], [1.35, 1], [1.5, 0]];
  expect(scaledFinProblems(t, 2, units).join(' ')).toContain(units.length === 'in' ? '98.425 in (2500 mm)' : '2500 mm (98.425 in)');
  findNode(t, 'ff')!['points'] = [[0, 0], [1.4, 0.4], [1.5, 0]];
  expect(scaledFinProblems(t, 2, units).join(' ')).toContain(units.length === 'in' ? '98.425 in (2500 mm)' : '2500 mm (98.425 in)');
});

it.each([
  ['absolute', { method: 'absolute', offset: 0.23 }],
  ['relative', { method: 'top', offset: 0.08 }],
] as const)('treats a %s mount ending exactly at the shoulder joint as clear of the shoulder (W3H merge review)', (_l, position) => {
  const tree: RocketTree = { components: [{ type: 'stage', children: [
    { type: 'bodytube', id: 'lead', length: 0.15, outerRadius: 0.025, thickness: 0.001 },
    { type: 'transition', id: 'host', shape: 'conical', length: 0.1, foreRadius: 0.025, aftRadius: 0.025, thickness: 0.001,
      aftShoulderLength: 0.04, aftShoulderRadius: 0.02, aftShoulderThickness: 0.001,
      children: [{ type: 'innertube', id: 'mount', length: 0.02, outerRadius: 0.01, thickness: 0.001,
        position, motorMount: true }] },
  ] }] };
  expect(previewMounts(tree, 2)[0]!.maxBoreMm).toBeCloseTo(92, 9);
  const result = scaleRocket(tree, 2, { mountChoices: { mount: { boreMm: 75 } } });
  expect(result.needsAttention).toBe(false);
});
