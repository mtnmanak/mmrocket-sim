import { describe, expect, it } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { OrkRocket } from '@online-openrocket/engine';
import { mountBore } from './scaleRocket.js';
import { addStage, bodyDragReference, clearStageNozzles, defaultTree, duplicateNode, engineTree, flownRecoveryDevices, isPristineDefault, stageDefaultName, fairingDeliveredCd, fairingFrontalArea, findNode, findParent, mountName, mountPlacementAndCount, mountRadiusOf, mountsTie, hasParallelStage, inheritDefaults, isOnLaunchStage, makeNode, motorMounts, mountsIn, normalizeTree, primaryMountOf, protuberanceCd, protuberanceDeliveredCd, protuberanceFrontalArea, PROTUBERANCE_REF_MACH, referenceArea, resetBodyDragCache, splitClusterPairsTree, splitClusterTree, stageIdByNode, kernelStageIdByNode, motorisedStagesWithNozzle, stagesWithNozzle, stagesWithRecoveryDevice, updateAllNodes } from './treeModel.js';

import { kernelDefault } from './kernelDefaults.js';
import { clusterOffsets } from './cluster.js';
import { allowedChildren, defaultParams, DISPLAY_NAME, FIELDS } from './schema.js';

it.each([
  { type: 'podset', inPod: true, inStrapOn: false },
  { type: 'parallelstage', inPod: false, inStrapOn: true },
] as const)('marks a one-copy $type on the mount path', ({ type, inPod, inStrapOn }) => {
  const tree: RocketTree = { components: [{ type: 'stage', children: [{ type: 'bodytube', children: [{
    type, instanceCount: 1, children: [{ type: 'bodytube', id: 'motor', motorMount: true }],
  }] }] }] };
  const { placement, count } = mountPlacementAndCount(tree, 'motor');
  expect(placement).toMatchObject({ inPod, inStrapOn, podCopies: 1, strapOnCopies: 1 });
  expect(count).toBe(1);
  expect(placement.motorsPerTube * placement.podCopies * placement.strapOnCopies * placement.enclosingClusterCopies).toBe(count);
});

describe('S4a-g2 new tube wall inheritance', () => {
  it('copies density and material name as a pair, clearing an old name for an unnamed density', () => {
    const next = inheritDefaults({ ...makeNode('bodytube'), materialName: 'Paper' }, null,
      { ...makeNode('bodytube'), density: 1850 });
    expect(next['density']).toBe(1850);
    expect(next['materialName']).toBeUndefined();
  });
  it('keeps a coupler wall when the parent wall would fill its automatic radius', () => {
    const coupler = makeNode('tubecoupler');
    const parent = { ...makeNode('bodytube'), outerRadius: 0.015, thickness: 0.008 };
    expect(inheritDefaults(coupler, parent, null)['thickness']).toBe(coupler['thickness']);
  });
  it('does not inherit the hidden wall of a filled tube', () => {
    const tube = makeNode('bodytube');
    expect(inheritDefaults(tube, null, { ...makeNode('bodytube'), filled: true, thickness: 0.003 })['thickness'])
      .toBe(tube['thickness']);
  });
  it.each([undefined, NaN, Infinity])('does not inherit an orphan material name with density %s', (density) => {
    const tube = makeNode('bodytube');
    const next = inheritDefaults(tube, null, { ...makeNode('bodytube'), materialName: 'G10', density });
    expect(next['density']).toBe(tube['density']);
    expect(next['materialName']).toBe(tube['materialName']);
  });
  it.each(['trapezoidfinset', 'engineblock', 'launchlug', 'nosecone', 'transition'] as const)(
    'keeps the new inner tube wall after a %s', (type) => {
      const tube = makeNode('innertube');
      const next = inheritDefaults(tube, makeNode('bodytube'), { ...makeNode(type), thickness: 0.003 });
      expect(next['thickness']).toBe(tube['thickness']);
      expect(mountBore(next)).toBeCloseTo(0.018, 12);
    },
  );
  it('inherits a tube wall only when it leaves a positive bore', () => {
    const tube = makeNode('innertube');
    expect(inheritDefaults(tube, null, { ...makeNode('bodytube'), thickness: 0.001 })['thickness']).toBe(0.001);
    expect(inheritDefaults(tube, null, { ...makeNode('bodytube'), thickness: 0.0095 })['thickness']).toBe(tube['thickness']);
  });
});

describe('normalizeTree repair notices', () => {
  it.each(['nodes', 'children', 'points', 'depth', 'components'])('deduplicates repeated %s repairs', (kind) => {
    let bad: unknown = null;
    if (kind === 'children') bad = { type: 'stage', name: 'Damaged', children: {} };
    if (kind === 'points') bad = { type: 'freeformfinset', name: 'Damaged', points: [null] };
    if (kind === 'depth') {
      bad = { type: 'stage', name: 'Damaged', children: [] };
      for (let i = 0; i < 130; i++) bad = { type: 'stage', name: 'Damaged', children: [bad] };
    }
    const tree = { components: kind === 'components' ? null : [bad, bad] } as unknown as RocketTree;
    const notes: string[] = [];
    normalizeTree(tree, notes);
    normalizeTree(tree, notes); // Includes a note already supplied by an importer.
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/removed|outline was not used/);
  });

  it('preserves clean tree identity and copies only ancestors of a shape repair', () => {
    const good: ComponentNode = { type: 'bodytube', id: 'good', children: [] };
    const damaged = { type: 'bodytube', id: 'bad', children: [null] } as unknown as ComponentNode;
    const tree: RocketTree = { components: [{ type: 'stage', id: 's', children: [good, damaged] }] };
    const fixed = normalizeTree(tree);
    expect(fixed).not.toBe(tree);
    expect(fixed.components[0]).not.toBe(tree.components[0]);
    expect(fixed.components[0]!.children![0]).toBe(good);
    expect(fixed.components[0]!.children![1]).not.toBe(damaged);
    expect(damaged.children).toEqual([null]);
    expect(fixed.components[0]!.children![1]!.children).toEqual([]);
    expect(normalizeTree(fixed)).toBe(fixed);
    const clean = defaultTree();
    expect(normalizeTree(clean)).toBe(clean);
  });

  it('keeps distinct named repairs', () => {
    const notes: string[] = [];
    normalizeTree({ components: ['First', 'Second'].map((name) => ({
      type: 'freeformfinset', name, points: [null],
    })) } as unknown as RocketTree, notes);
    expect(notes).toHaveLength(2);
    expect(notes[0]).toContain('First');
    expect(notes[1]).toContain('Second');
  });
});

describe('engineTree — spill-hole Cd reduction at the engine boundary', () => {
  const chuteTree = (params: Record<string, unknown>): RocketTree => ({
    name: 's',
    components: [{
      type: 'stage', id: 's1',
      children: [{
        type: 'bodytube', id: 'b1', length: 0.3, outerRadius: 0.02,
        children: [{ type: 'parachute', id: 'p1', diameter: 0.6, ...params } as ComponentNode],
      } as ComponentNode],
    } as ComponentNode],
  });

  it('reduces cd by the hole/canopy area ratio (explicit cd)', () => {
    const out = engineTree(chuteTree({ cd: 2.2, spillHoleDiameter: 0.15 }));
    const chute = findNode(out, 'p1')!;
    // 2.2 · (1 − (0.15/0.6)²) = 2.2 · 0.9375
    expect(chute['cd']).toBeCloseTo(2.0625, 9);
  });

  it('applies the reduction to the kernel default 0.8 when cd is auto', () => {
    const out = engineTree(chuteTree({ spillHoleDiameter: 0.3 }));
    expect(findNode(out, 'p1')!['cd']).toBeCloseTo(0.8 * 0.75, 9);
  });

  /**
   * A canopy diameter STORED as a literal 0 (the schema's smin is 0, and
   * PropertyPanel's `commit` clamps only the maximum, so one drag of the
   * diameter slider writes it) used to make `hole/D` = 0/0 = NaN and hand the
   * kernel `cd: NaN`. That crosses the JSON boundary as null, comes back as
   * NaN, and `setCD` is then never called — so a vented chute silently flew the
   * kernel's automatic coefficient instead of the 2.2 the user typed, with
   * nothing on screen saying so.
   */
  it('leaves cd finite when the canopy diameter is a stored zero', () => {
    const out = engineTree(chuteTree({ diameter: 0, cd: 2.2, spillHoleDiameter: 0.15 }));
    const chute = findNode(out, 'p1')!;
    expect(Number.isNaN(chute['cd'] as number)).toBe(false);
    expect(chute['cd']).toBe(2.2);
    // No vent arithmetic happened at all, so no `cdNominal` claim either.
    expect(chute['cdNominal']).toBeUndefined();
  });

  it('leaves cd finite for a negative diameter, which arrives the same way', () => {
    const chute = findNode(engineTree(chuteTree({ diameter: -0.6, cd: 1.5, spillHoleDiameter: 0.1 })), 'p1')!;
    expect(chute['cd']).toBe(1.5);
  });

  it('vents a NaN or infinite diameter as an absent one: the 0.3 m the kernel flies (audit row 522)', () => {
    // JSON.stringify hands the kernel null for a non-finite diameter, and
    // ComponentFactory flies 0.3 m. The typeof read used to skip the vent for
    // NaN (cd 1.5 as typed) and dent nothing for Infinity.
    const noDiameter = findNode(engineTree(chuteTree({ diameter: undefined, cd: 1.5, spillHoleDiameter: 0.1 })), 'p1')!;
    expect(noDiameter['cd']).toBeCloseTo(1.5 * (1 - (0.1 / 0.3) ** 2), 12);
    for (const diameter of [NaN, Infinity]) {
      const chute = findNode(engineTree(chuteTree({ diameter, cd: 1.5, spillHoleDiameter: 0.1 })), 'p1')!;
      expect(chute['cd'], `diameter ${diameter}`).toBe(noDiameter['cd']);
    }
  });

  it('leaves the editing tree untouched and no-hole chutes alone', () => {
    const src = chuteTree({ cd: 1.5 });
    const out = engineTree(src);
    expect(findNode(out, 'p1')!['cd']).toBe(1.5);
    const withHole = chuteTree({ cd: 1.5, spillHoleDiameter: 0.1 });
    engineTree(withHole);
    expect(findNode(withHole, 'p1')!['cd']).toBe(1.5); // source unmodified
  });
});

describe('splitClusterTree — symmetric group split for combination batching', () => {
  const clusterTree = (cluster: string, extra: Record<string, unknown> = {}): RocketTree => ({
    name: 'c',
    components: [{
      type: 'stage', id: 's1',
      children: [{
        type: 'bodytube', id: 'b1', length: 0.4, outerRadius: 0.05,
        children: [{
          type: 'innertube', id: 'm1', length: 0.1, outerRadius: 0.015,
          motorMount: true, cluster, ...extra,
        } as ComponentNode],
      } as ComponentNode],
    } as ComponentNode],
  });

  /** Union of the split groups must occupy the ORIGINAL cluster's positions. */
  const positionsMatch = (cluster: string, scale: number, rotation: number) => {
    const split = splitClusterTree(clusterTree(cluster, { clusterScale: scale, clusterRotation: rotation }), 'm1')!;
    expect(split).not.toBeNull();
    const r = 0.015;
    const original = clusterOffsets(cluster, r, scale, rotation);
    const got = split.mountIds.flatMap((id) => {
      const m = findNode(split.tree, id)!;
      return clusterOffsets(m['cluster'] as string, r,
        m['clusterScale'] as number, m['clusterRotation'] as number);
    });
    expect(got.length).toBe(original.length);
    for (const o of original) {
      const hit = got.find((g) => Math.hypot(g.y - o.y, g.z - o.z) < 1e-9);
      expect(hit, `original tube at (${o.y}, ${o.z}) missing from split`).toBeDefined();
    }
  };

  it('4-ring → two doubles on the diagonals (exact positions)', () => {
    positionsMatch('4-ring', 1, 0);
    positionsMatch('4-ring', 1.3, Math.PI / 5);
  });

  it('6-ring → two 3-rings on alternating tubes (exact positions)', () => {
    positionsMatch('6-ring', 1, 0);
    positionsMatch('6-ring', 1.15, -Math.PI / 7);
  });

  it('6-ring PAIR split → three doubles on the diagonals (exact positions)', () => {
    for (const [scale, rotation] of [[1, 0], [1.2, Math.PI / 5]] as const) {
      const split = splitClusterPairsTree(
        clusterTree('6-ring', { clusterScale: scale, clusterRotation: rotation }), 'm1')!;
      expect(split).not.toBeNull();
      expect(split.mountIds.length).toBe(3);
      expect(split.groupSize).toBe(2);
      const r = 0.015;
      const original = clusterOffsets('6-ring', r, scale, rotation);
      const got = split.mountIds.flatMap((id) => {
        const m = findNode(split.tree, id)!;
        return clusterOffsets(m['cluster'] as string, r,
          m['clusterScale'] as number, m['clusterRotation'] as number);
      });
      expect(got.length).toBe(6);
      for (const o of original) {
        expect(got.find((g) => Math.hypot(g.y - o.y, g.z - o.z) < 1e-9),
          `tube at (${o.y}, ${o.z}) missing`).toBeDefined();
      }
    }
    expect(splitClusterPairsTree(clusterTree('4-ring'), 'm1')).toBeNull();
  });

  it('returns null for non-splittable mounts', () => {
    expect(splitClusterTree(clusterTree('3-ring'), 'm1')).toBeNull();
    expect(splitClusterTree(clusterTree('single'), 'm1')).toBeNull();
    expect(splitClusterTree(clusterTree('4-ring'), 'nope')).toBeNull();
  });

  it('keeps the original tree untouched and both groups carry children', () => {
    const src = clusterTree('4-ring');
    const split = splitClusterTree(src, 'm1')!;
    expect(findNode(src, 'm1')).not.toBeNull(); // source intact
    expect(findNode(split.tree, 'm1')).toBeNull(); // replaced in the copy
    expect(split.groupSize).toBe(2);
  });

  /**
   * THE SPLIT IS THE SAME ROCKET, read back from the kernel (audit 2026-09-22,
   * row 357). A mount's `overrideMass` is the WHOLE cluster's mass —
   * `MassCalculation.calculateStructure` sets the component's own CG weight to
   * it once, where a cluster's geometric mass is per tube times the count
   * (`RingComponent.getComponentMass`) — so spreading `...mount` onto every
   * group flew it once PER GROUP: a 100 g override flew 200 g on a 4-ring's
   * two pairs and 300 g on a 6-ring's three, in every combination row. Each
   * group now carries its share. Mass, CG and both empty figures must equal the
   * unsplit mount's, with and without the subcomponents flag and with a CG
   * override riding along, and with no override at all.
   */
  describe('flies the same mass and CG as the mount it replaces', () => {
    /** A 98 mm airframe (clusterTree's 0.05 m tubes are the wrong fit for a kernel build). */
    const flyable = (cluster: string, mount: Record<string, unknown>): RocketTree => ({
      name: 'c',
      components: [{
        type: 'stage', id: 's1',
        children: [
          { type: 'nosecone', id: 'n1', length: 0.3, aftRadius: 0.049, thickness: 0.002 } as ComponentNode,
          {
            type: 'bodytube', id: 'b1', length: 0.9, outerRadius: 0.049, thickness: 0.001, density: 1200,
            children: [{
              type: 'innertube', id: 'm1', length: 0.2, outerRadius: 0.0155, thickness: 0.0005, density: 1200,
              motorMount: true, cluster, position: { method: 'bottom', offset: 0 },
              children: [{
                type: 'engineblock', id: 'eb', length: 0.005, outerRadius: 0.015, thickness: 0.003,
                density: 1200, position: { method: 'top', offset: 0 },
              } as ComponentNode],
              ...mount,
            } as ComponentNode],
          } as ComponentNode,
        ],
      } as ComponentNode],
    });
    const massAndCg = (t: RocketTree) => {
      const info = OrkRocket.buildTree(engineTree(t)).staticInfo();
      return { mass: info.massEmpty, cg: info.cgEmpty };
    };
    const splits: [string, string, (t: RocketTree) => ReturnType<typeof splitClusterTree>][] = [
      ['4-ring into pairs', '4-ring', (t) => splitClusterTree(t, 'm1')],
      ['6-ring into trios', '6-ring', (t) => splitClusterTree(t, 'm1')],
      ['6-ring into pairs', '6-ring', (t) => splitClusterPairsTree(t, 'm1')],
    ];
    const overrides: [string, Record<string, unknown>][] = [
      ['a 100 g mass override', { overrideMass: 0.1 }],
      ['an override for the whole subtree', { overrideMass: 0.1, overrideSubcomponentsMass: true }],
      ['a mass and a CG override', { overrideMass: 0.1, overrideCGX: 0.05 }],
      ['no override at all', {}],
    ];
    for (const [splitLabel, cluster, split] of splits) {
      for (const [overLabel, mount] of overrides) {
        it(`${splitLabel}, ${overLabel}`, () => {
          const whole = flyable(cluster, mount);
          const s = split(whole)!;
          const before = massAndCg(whole);
          const after = massAndCg(s.tree);
          expect(after.mass).toBeCloseTo(before.mass, 12);
          expect(after.cg).toBeCloseTo(before.cg, 12);
        });
      }
    }

    it('gives each group its share of the override and leaves the source alone', () => {
      const whole = flyable('6-ring', { overrideMass: 0.3 });
      const s = splitClusterPairsTree(whole, 'm1')!;
      for (const id of s.mountIds) expect(findNode(s.tree, id)!['overrideMass']).toBeCloseTo(0.1, 15);
      expect(findNode(whole, 'm1')!['overrideMass']).toBe(0.3);
      // No override: none is invented.
      const plain = splitClusterTree(flyable('4-ring', {}), 'm1')!;
      for (const id of plain.mountIds) expect('overrideMass' in findNode(plain.tree, id)!).toBe(false);
    });
  });
});

describe('engineTree — camera shroud (fairing) lowering', () => {
  const fairingTree = (params: Record<string, unknown>): RocketTree => ({
    name: 'f',
    components: [{
      type: 'stage', id: 's1',
      children: [{
        type: 'bodytube', id: 'b1', length: 0.6, outerRadius: 0.05,
        children: [{
          type: 'fairing', id: 'f1', length: 0.08, width: 0.025, height: 0.02,
          mass: 0.045, position: { method: 'middle', offset: 0 }, ...params,
        } as ComponentNode],
      } as ComponentNode],
    } as ComponentNode],
  });

  it('lowers to a 1-fin strake with mass + CD overrides, same id', () => {
    const out = engineTree(fairingTree({ fairingShape: 'halfround' }));
    const strake = findNode(out, 'f1')!;
    expect(strake.type).toBe('freeformfinset');
    expect(strake['finCount']).toBe(1);
    expect(strake['thickness']).toBeCloseTo(0.025, 9);
    expect(strake['overrideMass']).toBeCloseTo(0.045, 9);
    expect(strake['overrideCDReferenceRadius']).toBe(0.05);
    expect(strake['overrideCDBodyNormalized']).toBe(true);
    // Hoerner half-round 0.55 on the area the shroud really blocks, over the
    // rocket reference area π·0.05². The area is W·H PLUS the crescent between
    // the shroud's tangent underside and the R = 0.05 arc it sits on:
    //   a = W/2 = 0.0125
    //   gap = 2aR − R²·asin(a/R) − a·√(R²−a²) = 1.314571429989e-5
    //   area = 5.0e-4 + 1.314571429989e-5 = 5.131457142999e-4 m²
    // The literal is written out rather than calling surfaceBumpFrontalArea:
    // using the helper as its own oracle would make this assertion pass
    // against a sign error inside it.
    expect(strake['overrideCD']).toBeCloseTo(0.035934657861190, 12);
    const pts = strake['points'] as [number, number][];
    expect(pts[2]).toEqual([0.08, 0.02]);
  });

  it('streamlined shape ramps the profile and drops the CD', () => {
    const out = engineTree(fairingTree({ fairingShape: 'streamlined' }));
    const strake = findNode(out, 'f1')!;
    const pts = strake['points'] as [number, number][];
    expect(pts[1]![0]).toBeCloseTo(0.024, 9); // 0.3·L ramp
    expect(strake['overrideCD']).toBeCloseTo(0.016333935391450, 12); // cd 0.25, same area
  });

  /**
   * v0.090 — the body-curvature frontal-area correction (Eric, 2026-08-31c:
   * "if it is waiting on my call, fix it").
   *
   * These are written to fail on THREE separate mutations, because the first
   * two are the implementations somebody reaches for first:
   *   (M1) drop the correction entirely — `cdFrontal * W * H`;
   *   (M2) keep it but feed it the REFERENCE radius √(aRef/π), which is
   *        already in scope two lines above, instead of the mounting parent's;
   *   (M3) gate it on `conformal`, which reads plausible and is wrong.
   */
  describe('the frontal area is measured from the tube surface', () => {
    it('charges the crescent as well as width × height', () => {
      const out = engineTree(fairingTree({ fairingShape: 'halfround' }));
      const strake = findNode(out, 'f1')!;
      // The RATIO is the assertion that names mutation M1: reverting to W·H
      // makes this exactly 1.
      const flat = (0.55 * 0.025 * 0.02) / (Math.PI * 0.05 * 0.05);
      expect((strake['overrideCD'] as number) / flat).toBeCloseTo(1.0262914286, 9);
    });

    it('uses the MOUNTING tube radius, not the rocket reference radius', () => {
      // aRef is set by the fat tube; the shroud sits on the thin one. Both
      // radii are therefore in scope, and only the parent's is correct.
      //   parent R = 0.025 → 0.036913099383697   (correct)
      //   ref    R = 0.050 → 0.035934657861190   (mutation M2)
      //   flat W·H        → 0.035014087480217   (mutation M1)
      const out = engineTree({
        name: 'two', components: [{
          type: 'stage', id: 's1', children: [
            { type: 'bodytube', id: 'fat', length: 0.3, outerRadius: 0.05 } as ComponentNode,
            {
              type: 'bodytube', id: 'thin', length: 0.3, outerRadius: 0.025,
              children: [{
                type: 'fairing', id: 'f1', length: 0.08, width: 0.025, height: 0.02,
                mass: 0.045, fairingShape: 'halfround',
                position: { method: 'middle', offset: 0 },
              } as ComponentNode],
            } as ComponentNode,
          ],
        } as ComponentNode],
      });
      expect(findNode(out, 'f1')!['overrideCD']).toBeCloseTo(0.036913099383697, 12);
    });

    it('is not gated on the conformal tick — dead air blocks as well as material', () => {
      // The guide promises the conformal tick "changes the drawing and the
      // printed shape, not the numbers". Strict equality, because a gate on
      // isConformal() makes exactly one of these three differ.
      const cd = (params: Record<string, unknown>) =>
        findNode(engineTree(fairingTree({ fairingShape: 'halfround', ...params })), 'f1')!['overrideCD'];
      expect(cd({ conformal: false })).toBe(cd({ conformal: true }));
      expect(cd({})).toBe(cd({ conformal: true }));
    });

    it('falls back to width × height when there is no tube to be curved', () => {
      // A shroud whose parent is the stage: no mounting surface, so no
      // crescent — and, importantly, no NaN.
      const out = engineTree({
        name: 'bare', components: [{
          type: 'stage', id: 's1', children: [{
            type: 'fairing', id: 'f1', length: 0.08, width: 0.025, height: 0.02,
            mass: 0.045, fairingShape: 'halfround',
            position: { method: 'middle', offset: 0 },
          } as ComponentNode],
        } as ComponentNode],
      });
      // aRef falls back to the kernel's 0.01 m reference length here, so pin
      // the AREA rather than the ratio: cd·W·H / aRef with no crescent term.
      const cdOut = findNode(out, 'f1')!['overrideCD'] as number;
      expect(Number.isFinite(cdOut)).toBe(true);
      expect(cdOut).toBeCloseTo((0.55 * 0.025 * 0.02) / (Math.PI * 0.005 * 0.005), 9);
    });

    it('the panel helper and the engine lowering read the SAME area', () => {
      // engineTree threads the parent down its walk; fairingFrontalArea looks
      // it up with findParent. Two routes to one number is exactly how the
      // panel once printed a third of the real drag as fact, so pin that they
      // agree — on a tree where a wrong radius WOULD show, i.e. one whose
      // reference tube is not the tube the shroud is mounted on.
      const t: RocketTree = {
        name: 'two', components: [{
          type: 'stage', id: 's1', children: [
            { type: 'bodytube', id: 'fat', length: 0.3, outerRadius: 0.05 } as ComponentNode,
            {
              type: 'bodytube', id: 'thin', length: 0.3, outerRadius: 0.025,
              children: [{
                type: 'fairing', id: 'f1', length: 0.08, width: 0.025, height: 0.02,
                mass: 0.045, fairingShape: 'halfround',
                position: { method: 'middle', offset: 0 },
              } as ComponentNode],
            } as ComponentNode,
          ],
        } as ComponentNode],
      };
      const shroud = findNode(t, 'f1')!;
      expect(fairingDeliveredCd(t, shroud))
        .toBeCloseTo(findNode(engineTree(t), 'f1')!['overrideCD'] as number, 15);
      // …and it is the thin tube's number, not the fat one's.
      expect(fairingFrontalArea(t, shroud)).toBeCloseTo(5.271178265684e-4, 15);
      expect(mountRadiusOf(findParent(t, 'f1') as ComponentNode)).toBe(0.025);
    });

    it('reads a NOSE CONE and a TRANSITION parent, not just a body tube', () => {
      // Neither is offered in the Add menu, but both are reachable: the shroud
      // CONVERTER replaces a 1-fin freeform set in place at any depth, and the
      // .ork reader accepts <fairing> wherever it appears. Before this, the
      // whole non-bodytube half of mountRadiusOf was unguarded.
      expect(mountRadiusOf({ type: 'nosecone', aftRadius: 0.03 } as ComponentNode)).toBe(0.03);
      // A nose cone contributes its BASE radius - engineTree computes no axial
      // stations, and erring to the larger radius UNDER-charges the crescent,
      // which is the conservative direction.
      expect(mountRadiusOf({ type: 'nosecone' } as ComponentNode)).toBe(0.012);
      // A transition takes the wider end.
      expect(mountRadiusOf(
        { type: 'transition', foreRadius: 0.05, aftRadius: 0.02 } as ComponentNode)).toBe(0.05);
      expect(mountRadiusOf(
        { type: 'transition', foreRadius: 0.02, aftRadius: 0.05 } as ComponentNode)).toBe(0.05);
      // An ABSENT transition radius means AUTOMATIC in the kernel; 0 here
      // degrades to the uncorrected flat area rather than inventing a radius.
      expect(mountRadiusOf({ type: 'transition' } as ComponentNode)).toBe(0);
      // Anything else carries no mounting surface.
      expect(mountRadiusOf({ type: 'innertube', outerRadius: 0.02 } as ComponentNode)).toBe(0);
      expect(mountRadiusOf(null)).toBe(0);

      // …and end to end: a shroud on a nose cone is charged that radius.
      const out = engineTree({
        name: 'onnose', components: [{
          type: 'stage', id: 's1', children: [{
            type: 'nosecone', id: 'nc', length: 0.3, aftRadius: 0.05,
            children: [{
              type: 'fairing', id: 'f1', length: 0.08, width: 0.025, height: 0.02,
              mass: 0.045, fairingShape: 'halfround',
              position: { method: 'middle', offset: 0 },
            } as ComponentNode],
          } as ComponentNode],
        } as ComponentNode],
      });
      // Same R = 0.05 and same aRef as the base fixture, so the same number.
      expect(findNode(out, 'f1')!['overrideCD']).toBeCloseTo(0.035934657861190, 12);
    });

    it('saturates rather than going NaN when the shroud is wider than the tube', () => {
      // a = min(W/2, R) clamps at the tube radius; without the clamp this is
      // asin(1.25) = NaN and the design loses its whole drag curve.
      //   gap = R²(2 − π/2) = 0.012²·0.4292036732 = 6.180532894153e-5
      //   area = 6.0e-4 + 6.180532894153e-5 = 6.61805328942e-4
      //   aRef = π·0.012² = 4.523893421169e-4
      const out = engineTree({
        name: 'wide', components: [{
          type: 'stage', id: 's1', children: [{
            type: 'bodytube', id: 'b1', length: 0.3, outerRadius: 0.012,
            children: [{
              type: 'fairing', id: 'f1', length: 0.08, width: 0.03, height: 0.02,
              mass: 0.045, fairingShape: 'halfround',
              position: { method: 'middle', offset: 0 },
            } as ComponentNode],
          } as ComponentNode],
        } as ComponentNode],
      });
      const cdOut = findNode(out, 'f1')!['overrideCD'] as number;
      expect(Number.isNaN(cdOut)).toBe(false);
      expect(cdOut).toBeCloseTo((0.55 * 6.61805328942e-4) / (Math.PI * 0.012 * 0.012), 9);
    });
  });

  /**
   * v0.103 gave the shroud a Mach-tracking override and v0.104 gave it the
   * guard it needed. The key is `todayCd / bodyCd(M0.3)` — a NORMALISATION, not
   * the protuberance's pure area ratio — so it is only meaningful against a
   * body CD MEASURED from this design. When the stripped-body probe throws or
   * returns no drag, `bodyDragReference` hands back PROTUBERANCE_FALLBACK_BODY_CD
   * (`measured: false`, the ARCAS-Long fixture's 0.354), and dividing by that
   * normalises this rocket's shroud against a different rocket: the kernel then
   * delivers `todayCd · bodyCd_real(M) / 0.354` at every Mach — around +27 % on
   * a small model — while `fairingDeliveredCd` and the property panel keep
   * printing the unscaled figure. This whole v0.103 path shipped with no test.
   */
  describe('the Mach-tracking ratio is emitted only against a MEASURED body CD', () => {
    it('emits todayCd / bodyCd(M0.3) when the probe measured', () => {
      resetBodyDragCache();
      const t = fairingTree({ fairingShape: 'halfround' });
      const strake = findNode(engineTree(t), 'f1')!;
      const body = bodyDragReference(t);
      expect(body.measured).toBe(true);
      expect(body.mach).toBe(PROTUBERANCE_REF_MACH);
      expect(strake['overrideCDBodyRatio'] as number)
        .toBeCloseTo((strake['overrideCD'] as number) / body.withBase, 15);
      // A shroud has a base whatever its end shapes.
      expect(strake['overrideCDBodyIncludesBase']).toBe(true);
    }, 60000);

    it('emits NO ratio when the probe fell back, leaving the M0.3 scalar to stand', () => {
      resetBodyDragCache();
      // The fixture bodyDragReference's own cache test uses: a stage that
      // strips to nothing, so the body-only sweep has no drag and the fallback
      // pair stands in. The shroud rides along — `fairing` is in
      // BODY_CD_APPENDAGES, so it is stripped out of the probe either way.
      const t: RocketTree = {
        name: 'unmeasured', components: [{
          type: 'stage', id: 's1',
          children: [
            { type: 'trapezoidfinset', id: 'fin', finCount: 3, rootChord: 0.1, tipChord: 0.05, sweep: 0.03, height: 0.05, thickness: 0.003 },
            {
              type: 'fairing', id: 'f1', length: 0.08, width: 0.025, height: 0.02,
              mass: 0.045, fairingShape: 'halfround',
              position: { method: 'middle', offset: 0 },
            },
          ],
        } as unknown as ComponentNode],
      };
      expect(bodyDragReference(t).measured).toBe(false);
      const strake = findNode(engineTree(t), 'f1')!;
      expect(strake['overrideCDBodyRatio']).toBeUndefined();
      expect(strake['overrideCDBodyIncludesBase']).toBeUndefined();
      // The scalar override — v0.102 behaviour, frozen at M0.3 — still stands,
      // so the shroud keeps its drag; it just stops tracking a foreign curve.
      expect(Number.isFinite(strake['overrideCD'] as number)).toBe(true);
      expect(strake['overrideCD'] as number).toBeGreaterThan(0);
    }, 60000);
  });
});

describe('off-axis assemblies (pods / parallel stages) — Phase 1 foundation', () => {
  const withPod = (): RocketTree => ({
    name: 'p',
    components: [{
      type: 'stage', id: 'c1', name: 'Sustainer',
      children: [
        { type: 'nosecone', id: 'c2', length: 0.07, aftRadius: 0.012 } as ComponentNode,
        {
          type: 'bodytube', id: 'c3', length: 0.3, outerRadius: 0.024,
          children: [
            { type: 'innertube', id: 'c4', outerRadius: 0.0095, motorMount: true } as ComponentNode,
            {
              type: 'parallelstage', id: 'c5', instanceCount: 2, radiusOffset: 0, angleOffset: 0,
              children: [{
                type: 'bodytube', id: 'c6', length: 0.2, outerRadius: 0.012,
                children: [{ type: 'innertube', id: 'c7', outerRadius: 0.0095, motorMount: true } as ComponentNode],
              } as ComponentNode],
            } as ComponentNode,
          ],
        } as ComponentNode,
      ],
    } as ComponentNode],
  });

  it('schema tables are total over the new types', () => {
    for (const t of ['podset', 'parallelstage'] as const) {
      expect(DISPLAY_NAME[t]).toBeTruthy();
      expect(FIELDS[t].length).toBeGreaterThan(0);
      expect(defaultParams(t).instanceCount).toBe(2);
    }
    // Assemblies attach to body components and hold an axial chain.
    expect(allowedChildren('bodytube')).toContain('podset');
    expect(allowedChildren('bodytube')).toContain('parallelstage');
    expect(allowedChildren('podset')).toEqual(['nosecone', 'bodytube', 'transition']);
    // parallelstage carries the separation fields; podset does not.
    expect(FIELDS.parallelstage.some((f) => f.key === 'separationEvent')).toBe(true);
    expect(FIELDS.podset.some((f) => f.key === 'separationEvent')).toBe(false);
  });

  it('exposes pod-internal motor mounts to motorMounts() (pods now build in the engine)', () => {
    const full = withPod();
    expect(motorMounts(full).map((m) => m.id).sort()).toEqual(['c4', 'c7']);
  });

  it('mountsIn scopes to a subtree and keeps the tube-type filter', () => {
    // The subtree form is what the file importers use to resolve one stage's
    // engine slot; it must honour the same filter motorMounts always had —
    // the .CDX1 importer's private copy had dropped the type check, so a
    // motorMount flag landing on any other component type would have made
    // that importer disagree with the motor panel about what a mount is.
    const full = withPod();
    const stage = full.components[0]!;
    const flaggedChute = {
      type: 'parachute', id: 'c8', motorMount: true,
    } as ComponentNode;
    stage.children!.push(flaggedChute);
    expect(mountsIn(stage.children ?? []).map((m) => m.id).sort()).toEqual(['c4', 'c7']);
    // Scoped: the pod's own subtree sees only its internal mount.
    expect(mountsIn(findNode(full, 'c5')!.children ?? []).map((m) => m.id)).toEqual(['c7']);
  });

  it('hasParallelStage detects a nested booster (drives the batch-sim gate)', () => {
    expect(hasParallelStage(withPod())).toBe(true);
    const podOnly: RocketTree = {
      name: 'p',
      components: [{
        type: 'stage', id: 's',
        children: [{ type: 'bodytube', id: 'b', length: 0.3, children: [{ type: 'podset', id: 'pd' } as ComponentNode] } as ComponentNode],
      } as ComponentNode],
    };
    // A non-separating pod is NOT a parallel stage.
    expect(hasParallelStage(podOnly)).toBe(false);
  });

  it('normalizeTree leaves a nested pod nested (top-level stage invariant holds)', () => {
    const out = normalizeTree(withPod());
    expect(out.components.every((n) => n.type === 'stage')).toBe(true);
    // The parallelstage is still nested under the body tube, never promoted.
    const booster = findNode(out, 'c5');
    expect(booster?.type).toBe('parallelstage');
    expect(out.components.some((n) => n.type === 'parallelstage')).toBe(false);
  });
});

describe('isOnLaunchStage — the launch stage is the LAST one', () => {
  // The auto-aero Mach probe's cutoff turns entirely on this flag: only
  // launch-stage motors fire off the clock. Launch and the batch runner each
  // used to hand-roll the index compare; this is the one definition now.
  const staged: RocketTree = {
    name: 'two-stage',
    components: [
      {
        type: 'stage', id: 's0', name: 'Sustainer',
        children: [{ type: 'bodytube', id: 'b0', length: 0.3, children: [{ type: 'innertube', id: 'm0', motorMount: true } as ComponentNode] } as ComponentNode],
      } as ComponentNode,
      {
        type: 'stage', id: 's1', name: 'Booster',
        children: [{ type: 'bodytube', id: 'b1', length: 0.2, motorMount: true } as ComponentNode],
      } as ComponentNode,
    ],
  };

  it('is true only for the bottom stage — stage 0 is the sustainer', () => {
    expect(isOnLaunchStage(staged, 'm0')).toBe(false);
    expect(isOnLaunchStage(staged, 'b1')).toBe(true);
  });

  it('a single-stage design launches its own (only) stage', () => {
    const single: RocketTree = { name: 's', components: [staged.components[0]!] };
    expect(isOnLaunchStage(single, 'm0')).toBe(true);
  });
});

describe('primaryMountOf — the mount the weighed hardware is carried on', () => {
  // The sustainer carries a central mount and a ring mount (same stage); the
  // booster carries one. App's primaryMountId, the pad-mass field's gate, the
  // export gate, the .ork attach-on-open and the session migration all take
  // this one definition of "the primary" (v0.118).
  const staged: RocketTree = {
    name: 'two-stage',
    components: [
      {
        type: 'stage', id: 's0', name: 'Sustainer',
        children: [{
          type: 'bodytube', id: 'b0', length: 0.3, children: [
            { type: 'innertube', id: 'central', motorMount: true } as ComponentNode,
            { type: 'innertube', id: 'ring', motorMount: true, cluster: '3-ring' } as ComponentNode,
          ],
        } as ComponentNode],
      } as ComponentNode,
      {
        type: 'stage', id: 's1', name: 'Booster',
        children: [{ type: 'bodytube', id: 'b1', length: 0.2, motorMount: true } as ComponentNode],
      } as ComponentNode,
    ],
  };

  it('picks the topmost stage’s mount and keeps the given order on a same-stage tie', () => {
    expect(primaryMountOf(staged, ['b1', 'central'])).toBe('central');
    expect(primaryMountOf(staged, ['central', 'b1'])).toBe('central');
    expect(primaryMountOf(staged, ['b1'])).toBe('b1');
    // A same-stage tie keeps assignment order: whichever was given first —
    // unchanged behaviour, stated in the guide.
    expect(primaryMountOf(staged, ['ring', 'central', 'b1'])).toBe('ring');
    expect(primaryMountOf(staged, ['central', 'ring', 'b1'])).toBe('central');
    expect(primaryMountOf(staged, [])).toBeNull();
  });

  /**
   * A pod set and a strap-on ring sit INSIDE the core's stage, so the stage
   * index ties them with the core, and assignment order used to pick: a
   * strap-on motor picked first became the primary, took the auto delay and
   * carried the weighed pad mass away when it separated (audit 2026-09-22,
   * row 356).
   */
  it('ranks the core’s mounts before a pod set’s, and a pod set’s before a strap-on’s', () => {
    const ring = (type: 'podset' | 'parallelstage', id: string, mountId: string): ComponentNode => ({
      type, id, instanceCount: 2,
      children: [{
        type: 'bodytube', id: `${id}-bt`, length: 0.2,
        children: [{ type: 'innertube', id: mountId, motorMount: true } as ComponentNode],
      } as ComponentNode],
    } as ComponentNode);
    const withRings: RocketTree = {
      name: 'rings',
      components: [
        {
          type: 'stage', id: 's0', name: 'Sustainer',
          children: [{
            type: 'bodytube', id: 'b0', length: 0.3, children: [
              ring('parallelstage', 'straps', 'strap'),
              ring('podset', 'pods', 'pod'),
              { type: 'innertube', id: 'central', motorMount: true } as ComponentNode,
              { type: 'innertube', id: 'ring', motorMount: true, cluster: '3-ring' } as ComponentNode,
            ],
          } as ComponentNode],
        } as ComponentNode,
        {
          type: 'stage', id: 's1', name: 'Booster',
          children: [{
            type: 'bodytube', id: 'b1', length: 0.2, motorMount: true,
            children: [ring('parallelstage', 'bstraps', 'bstrap')],
          } as ComponentNode],
        } as ComponentNode,
      ],
    };
    // Whatever order they were assigned in, the core wins its stage…
    expect(primaryMountOf(withRings, ['strap', 'pod', 'central'])).toBe('central');
    expect(primaryMountOf(withRings, ['pod', 'strap', 'central'])).toBe('central');
    // …a pod set beats a strap-on…
    expect(primaryMountOf(withRings, ['strap', 'pod'])).toBe('pod');
    expect(primaryMountOf(withRings, ['strap'])).toBe('strap');
    // …and the stage still comes first: a sustainer strap-on outranks the booster.
    expect(primaryMountOf(withRings, ['b1', 'bstrap', 'strap'])).toBe('strap');
    expect(primaryMountOf(withRings, ['bstrap', 'b1'])).toBe('b1');
    // Two CORE mounts still tie on assignment order, as the guide says.
    expect(primaryMountOf(withRings, ['strap', 'ring', 'central'])).toBe('ring');
    expect(primaryMountOf(withRings, ['strap', 'central', 'ring'])).toBe('central');
  });

  it('ignores a mount id the tree no longer has', () => {
    // stageIndexOf returns −1 for a deleted mount, and nothing prunes a
    // mountMotors record when its mount is removed — unfiltered, the stale id
    // would sort FIRST and a pad mass could attach to, or export from, a mount
    // that no longer exists.
    expect(primaryMountOf(staged, ['gone', 'b1'])).toBe('b1');
    expect(primaryMountOf(staged, ['gone', 'b1', 'central'])).toBe('central');
    expect(primaryMountOf(staged, ['gone'])).toBeNull();
    // The caller's array is not reordered.
    const ids = ['b1', 'central'];
    primaryMountOf(staged, ids);
    expect(ids).toEqual(['b1', 'central']);
  });
});

describe('normalizeTree id reseeding', () => {
  it('mints ids past the ones in a restored tree (no duplicates after reload)', () => {
    // Simulate a restored session whose previous page load minted c500/c501.
    const restored: RocketTree = {
      name: 'r',
      components: [{
        type: 'stage', id: 'c500', name: 'Sustainer',
        children: [{ type: 'bodytube', id: 'c501', length: 0.3 } as ComponentNode],
      } as ComponentNode],
    };
    normalizeTree(restored);
    const fresh = makeNode('bodytube');
    expect(Number(fresh.id!.slice(1))).toBeGreaterThan(501);
  });
});

describe('normalizeTree mixed lists', () => {
  it('folds loose nodes into the nearest preceding stage (never nests stages)', () => {
    const mixed: RocketTree = {
      name: 'm',
      components: [
        { type: 'stage', id: 'c1', name: 'Sustainer', children: [] } as ComponentNode,
        { type: 'bodytube', id: 'c2', length: 0.3 } as ComponentNode,
      ],
    };
    const out = normalizeTree(mixed);
    expect(out.components.every((n) => n.type === 'stage')).toBe(true);
    expect(out.components).toHaveLength(1);
    expect(out.components[0]!.children!.map((c) => c.id)).toEqual(['c2']);
  });
});

describe('normalizeTree absolute positions', () => {
  it('rewrites rocket-origin absolute offsets into parent-relative top offsets', () => {
    const tree: RocketTree = {
      name: 'a',
      components: [{
        type: 'stage', id: 's', name: 'Sustainer',
        children: [
          { type: 'bodytube', id: 'b1', length: 0.2 } as ComponentNode,
          {
            type: 'bodytube', id: 'b2', length: 0.3,
            children: [{
              type: 'launchlug', id: 'l', length: 0.05,
              position: { method: 'absolute', offset: 0.25 },
            } as ComponentNode],
          } as ComponentNode,
        ],
      } as ComponentNode],
    };
    const out = normalizeTree(tree);
    const lug = findNode(out, 'l')!;
    // b2 starts at 0.2 from the nose tip → absolute 0.25 = 0.05 into b2.
    expect(lug.position?.method).toBe('top');
    expect(lug.position?.offset).toBeCloseTo(0.05, 12);
  });
});

/**
 * The Add menu must never offer a child the kernel refuses — doing so builds a
 * design that throws on build, which kills mass, CG, CP, drag, the 3D stats and
 * Simulate at once and autosaves the broken tree. Transition.isCompatible
 * (24.12) accepts InternalComponent or FreeformFinSet only, and NoseCone
 * inherits it, so neither takes a pod set or a booster.
 */
describe('containment matches the kernel', () => {
  it('offers no off-axis assembly on a nose cone or transition', () => {
    for (const parent of ['nosecone', 'transition'] as const) {
      const allowed = allowedChildren(parent);
      expect(allowed).not.toContain('podset');
      expect(allowed).not.toContain('parallelstage');
    }
  });

  it('still offers them on a body tube, which the kernel does accept', () => {
    expect(allowedChildren('bodytube')).toContain('podset');
    expect(allowedChildren('bodytube')).toContain('parallelstage');
  });

  it('keeps freeform fins on a transition (the one fin type it takes)', () => {
    expect(allowedChildren('transition')).toContain('freeformfinset');
    expect(allowedChildren('transition')).not.toContain('trapezoidfinset');
  });
});

/**
 * The protuberance component (§7.5e): RASAero's discrete drag bump — rail
 * guide, launch shoe, cable tunnel, camera housing, fin-root anchor. The
 * kernel has no such component, so it is lowered here onto a RailButton
 * carrying a CD override, which BarrowmanCalculator adds to total CD after
 * skipping the carrier's own friction, pressure and base drag.
 *
 * The 60 s timeouts below are on exactly the tests that build a rocket and take
 * a drag sweep through bodyDragReference; the pure ones beside them run under
 * vitest's 5 s default. They are headroom for the first kernel call in a cold
 * CI worker (deploy.yml runs `npm test` on every push), NOT a measurement of
 * these tests: this file's 40 tests take 445 ms (measured 2026-08-25b in the full
 * app suite).
 */
describe('engineTree — protuberance lowering', () => {
  it('S6-2 strips stored private drag metadata before probes and keeps generated carriers', () => {
    const source = defaultTree();
    const body = source.components[0]!.children!.find(n => n.type === 'bodytube')!;
    body.children!.push({ type: 'protuberance', id: 'private-bump', dragClass: 'streamlinedbase',
      width: 0.005, height: 0.002, length: 0.01 } as unknown as ComponentNode,
    { type: 'fairing', id: 'private-shroud', width: 0.005, height: 0.002, length: 0.01 });
    body['overrideCD'] = 0.5;
    const clean = engineTree(source);
    const privateFields = { overrideCDReferenceRadius: 1000, overrideCDBodyRatio: 1e9,
      overrideCDBodyNormalized: true, overrideCDBodyIncludesBase: true };
    const inject = (nodes: ComponentNode[]): void => {
      for (const n of nodes) { Object.assign(n, privateFields); inject(n.children ?? []); }
    };
    inject(source.components);
    const projected = engineTree(source);
    expect(projected).toEqual(clean);
    expect(body).toMatchObject(privateFields); // Input stays available to undo/save.
    expect(findNode(projected, body.id!)!['overrideCD']).toBe(0.5);
    for (const id of ['private-bump', 'private-shroud']) {
      expect(findNode(projected, id)!['overrideCDReferenceRadius']).toBeGreaterThan(0);
      expect(findNode(projected, id)!['overrideCDBodyRatio']).toBeGreaterThan(0);
      expect(findNode(projected, id)!['overrideCDBodyIncludesBase']).toBe(true);
    }
    expect(findNode(projected, 'private-shroud')!['overrideCDBodyNormalized']).toBe(true);
    const drag = (t: RocketTree) => OrkRocket.buildTree(t).dragSweep({ machMin: 0.3, machMax: 0.8, machStep: 0.5 });
    expect(drag(projected)).toEqual(drag(clean));
  }, 60_000);

  const protTree = (params: Record<string, unknown>): RocketTree => ({
    name: 'p',
    components: [{
      type: 'stage', id: 's1',
      children: [
        { type: 'nosecone', id: 'n1', length: 0.4, aftRadius: 0.1, thickness: 0.002, shape: 'ogive' },
        {
          // 100 mm radius body ⇒ reference area π·0.1² = 0.0314159 m².
          type: 'bodytube', id: 'b1', length: 0.5, outerRadius: 0.1,
          children: [
            {
              type: 'protuberance', id: 'x1', name: 'Bump',
              width: 0.05, height: 0.02, length: 0.1, count: 1, mass: 0,
              position: { method: 'middle', offset: 0.02 },
              ...params,
            } as unknown as ComponentNode,
            {
              type: 'trapezoidfinset', id: 'f1', finCount: 3, rootChord: 0.15, tipChord: 0.08,
              sweep: 0.06, height: 0.09, thickness: 0.004,
              position: { method: 'bottom', offset: 0 },
            } as ComponentNode,
          ],
        } as ComponentNode,
      ],
    } as ComponentNode],
  });
  const aRef = Math.PI * 0.1 * 0.1;

  it('carries the whole design reference radius on every generated bump class', () => {
    for (const params of [
      { dragClass: 'plate' }, { cdFrontal: 0.7 },
      { dragClass: 'streamlined' }, { dragClass: 'streamlinedbase' },
    ]) {
      const tree = protTree(params);
      expect(findNode(engineTree(tree), 'x1')!['overrideCDReferenceRadius']).toBe(0.1);
      expect(findNode(engineTree(tree), 'x1')!).not.toHaveProperty('overrideCDBodyNormalized');
    }
  }, 60_000);

  it('marks every K9 protuberance carrier as a non-guide and leaves real guides unmarked', () => {
    const source = protTree({});
    const body = findNode(source, 'b1')!;
    const bump = findNode(source, 'x1')!;
    const bumps = ['streamlined', 'streamlinedbase', 'plate', 'explicit'].map((kind, i) => ({
      ...bump, id: `bump-${kind}`, count: i + 1,
      ...(kind === 'explicit' ? { cdFrontal: 0.7 } : { dragClass: kind }),
    }));
    body.children = [
      ...bumps,
      { type: 'railbutton', id: 'real-button', instanceCount: 2, overrideMass: 0, overrideCD: 0 },
      { type: 'launchlug', id: 'real-lug', length: 0.02, overrideMass: 0, overrideCD: 0 },
    ];

    const out = engineTree(source);
    for (const node of bumps) {
      const carrier = findNode(out, node.id!)!;
      expect(carrier.type).toBe('railbutton');
      expect(carrier).toHaveProperty('launchGuide', false);
      expect(findNode(source, node.id!)!).not.toHaveProperty('launchGuide');
    }
    for (const id of ['real-button', 'real-lug']) {
      expect(findNode(out, id)!).not.toHaveProperty('launchGuide');
      expect(findNode(out, id)!).not.toHaveProperty('overrideCDReferenceRadius');
    }
  }, 60000);

  /**
   * The body-CD reference this design measures — the WHOLE model for the two
   * streamlined classes (RASAero's Streamlined Protuberance Method, TRF 197641
   * #1). Pinned so a silent change in the kernel's body drag, or in what
   * "the body" means here, shows up as a failing number rather than as a
   * quietly different protuberance drag.
   *
   * MEASURED 2026-08-25, sea level, Mach 0.3, classic aero: this 0.4 m ogive +
   * 0.5 m tube of 200 mm diameter with its 3 fins stripped. RE-MEASURED 2026-10-08
   * after OpenRocket #3237 (the body friction's fineness correction divides by the
   * DIAMETER, eq. 3.85; decision 70): 0.0783270 / 0.2100270 -> 0.0823252 / 0.2140252.
   */
  it('measures the design\'s own body CD, fins and appendages stripped', () => {
    const body = bodyDragReference(protTree({}));
    expect(body.measured).toBe(true);
    expect(body.mach).toBe(PROTUBERANCE_REF_MACH);
    expect(body.noBase).toBeCloseTo(0.0823252, 6);
    expect(body.withBase).toBeCloseTo(0.2140252, 6);
    // The difference IS the kernel's own base CD — `noBase` is `total − base`,
    // so that much holds by construction — and this airframe's base area
    // equals its reference area (no boat tail), so it must land on the
    // kernel's base-drag law 0.12 + 0.13·M² exactly. What this pins is the law
    // itself, and that the pair is wired to the right two kernel numbers.
    expect(body.withBase - body.noBase).toBeCloseTo(0.12 + 0.13 * PROTUBERANCE_REF_MACH ** 2, 9);
    // The fins are NOT in it: the same tree with fins deleted measures the same.
    const finless: RocketTree = {
      ...protTree({}),
      components: [{
        ...protTree({}).components[0]!,
        children: [
          protTree({}).components[0]!.children![0]!,
          { ...protTree({}).components[0]!.children![1]!, children: [] } as ComponentNode,
        ],
      } as ComponentNode],
    };
    const bare = bodyDragReference(finless);
    expect(bare.noBase).toBeCloseTo(body.noBase, 12);
    expect(bare.withBase).toBeCloseTo(body.withBase, 12);
  }, 60000);

  /**
   * REGRESSION (2026-08-25): a BODY component carrying a CD override has to
   * land in BOTH halves of the pair. BarrowmanCalculator skips an overridden
   * component in the friction, pressure and base loops (carved
   * BarrowmanCalculator.java ll. 623, 871, 950) while the kernel's `total`
   * still carries its overrideCD (ibid. :348), so the old
   * `noBase = friction + pressure` put the override in `withBase` only and
   * `withBase − noBase` stopped being the base-drag law. `<overridecd>` is
   * imported onto any component by orkFile.ts and survives the appendage
   * strip, so this is reachable from a plain .ork.
   *
   * The boat tail is load-bearing: with the tube as the aft-most symmetric
   * component, an override on it zeroes the whole base term and the bug hides.
   *
   * MEASURED 2026-08-25, M0.3, sea level, classic aero: without the override
   * 0.1583143 / 0.2057263; with a 0.05 override on the tube 0.1606667 /
   * 0.2080787. The old form gave noBase 0.1106667 there — a "base drag" of
   * 0.0974120 against the kernel's own 0.0474120.
   *
   * RE-MEASURED 2026-10-08 after OpenRocket #3237 (body friction fineness on the
   * DIAMETER; decision 70): 0.1622286 / 0.2096406 without the override, 0.1623123 /
   * 0.2097243 with it (the old form's noBase would now read 0.1123123; the base-drag
   * figures above do not move - base drag is not friction).
   */
  it('keeps a component CD override in BOTH halves of the body-CD pair', () => {
    const boatTail = (over: boolean): RocketTree => ({
      name: 'ov',
      components: [{
        type: 'stage', id: 's1',
        children: [
          { type: 'nosecone', id: 'n1', length: 0.4, aftRadius: 0.1, thickness: 0.002, shape: 'ogive' },
          {
            type: 'bodytube', id: 'b1', length: 0.5, outerRadius: 0.1,
            ...(over ? { overrideCD: 0.05 } : {}),
            children: [
              {
                type: 'trapezoidfinset', id: 'f1', finCount: 3, rootChord: 0.15, tipChord: 0.08,
                sweep: 0.06, height: 0.09, thickness: 0.004,
                position: { method: 'bottom', offset: 0 },
              } as ComponentNode,
            ],
          } as ComponentNode,
          {
            type: 'transition', id: 't1', shape: 'conical', length: 0.1,
            foreRadius: 0.1, aftRadius: 0.06, thickness: 0.002,
          } as ComponentNode,
        ],
      } as ComponentNode],
    });

    // The kernel's base CD for this boat tail: 0.12 + 0.13·M² over the base
    // area (120 mm), referenced to the airframe's frontal area (200 mm).
    const baseCd = (0.12 + 0.13 * PROTUBERANCE_REF_MACH ** 2) * (0.06 / 0.1) ** 2;

    const plain = bodyDragReference(boatTail(false));
    expect(plain.measured).toBe(true);
    expect(plain.noBase).toBeCloseTo(0.1622286, 6);
    expect(plain.withBase).toBeCloseTo(0.2096406, 6);
    expect(plain.withBase - plain.noBase).toBeCloseTo(baseCd, 9);

    const over = bodyDragReference(boatTail(true));
    expect(over.measured).toBe(true);
    expect(over.noBase).toBeCloseTo(0.1623123, 6);
    expect(over.withBase).toBeCloseTo(0.2097243, 6);
    // withBase − noBase IS the base-drag law, override or no override.
    expect(over.withBase - over.noBase).toBeCloseTo(baseCd, 9);
    // …and the override moved BOTH halves by the same amount (it replaces the
    // tube's own friction, so the net move is small — but equal on both).
    expect(over.withBase - plain.withBase).toBeCloseTo(over.noBase - plain.noBase, 12);
    // The retired `friction + pressure` reading, pinned as the thing that must
    // never come back: it put the whole 0.05 override into the difference.
    expect(over.withBase - over.noBase).not.toBeCloseTo(baseCd + 0.05, 3);
  }, 60000);

  it('becomes a rail button whose CD override IS frontal area × Cd ÷ reference area', () => {
    const out = engineTree(protTree({ dragClass: 'streamlinedbase' }));
    const carrier = findNode(out, 'x1')!;
    expect(carrier.type).toBe('railbutton');
    expect(carrier.name).toBe('Bump');
    // Cd = the body CD INCLUDING base drag, on 0.05 × 0.02 m² of frontal area.
    const body = bodyDragReference(protTree({}));
    expect(carrier['overrideCD']).toBeCloseTo((body.withBase * 0.001) / aRef, 12);
    expect(carrier['overrideMass']).toBe(0);
    expect(carrier.position).toEqual({ method: 'middle', offset: 0.02 });
  }, 60000);

  it('scales linearly with count — n identical bumps are n times the area', () => {
    const one = findNode(engineTree(protTree({})), 'x1')!['overrideCD'] as number;
    const four = findNode(engineTree(protTree({ count: 4 })), 'x1')!['overrideCD'] as number;
    expect(four).toBeCloseTo(4 * one, 12);
  }, 60000);

  it('drops the base-drag term for the streamlined class', () => {
    const body = bodyDragReference(protTree({}));
    const cd = findNode(engineTree(protTree({ dragClass: 'streamlined' })), 'x1')!['overrideCD'] as number;
    expect(cd).toBeCloseTo((body.noBase * 0.001) / aRef, 12);
    // …which is strictly LESS than the with-base class, by the base drag.
    const withBase = findNode(engineTree(protTree({ dragClass: 'streamlinedbase' })), 'x1')!['overrideCD'] as number;
    expect(cd).toBeLessThan(withBase);
    expect(withBase - cd).toBeCloseTo(((body.withBase - body.noBase) * 0.001) / aRef, 12);
  }, 60000);

  /**
   * The change that motivated v0.069: the streamlined classes used to be the
   * flat constants 0.10 and 0.22 regardless of the rocket. They are now the
   * design's own body CD, so the SAME bump on a different airframe gets a
   * different Cd — which is the entire content of RASAero's method and the
   * thing a constant cannot express.
   */
  it('the streamlined Cd is the design\'s body CD, so it moves with the airframe', () => {
    const fat = protTree({});
    const body = bodyDragReference(fat);
    expect(protuberanceCd(fat, findNode(fat, 'x1')!)).toBeCloseTo(body.withBase, 12);

    // A slender 60 mm sport airframe: more wetted area per unit reference
    // area, so a markedly higher body CD than the 200 mm tub above.
    const slim: RocketTree = {
      name: 'slim',
      components: [{
        type: 'stage', id: 's1',
        children: [
          { type: 'nosecone', id: 'n1', length: 0.25, aftRadius: 0.03, thickness: 0.002, shape: 'ogive' },
          { type: 'bodytube', id: 'b1', length: 1.35, outerRadius: 0.03, thickness: 0.001 } as ComponentNode,
        ],
      } as ComponentNode],
    };
    const slimBody = bodyDragReference(slim);
    expect(slimBody.measured).toBe(true);
    expect(slimBody.noBase).toBeGreaterThan(body.noBase * 1.5);
    // …and on that airframe the method lands WELL above the retired 0.10/0.22
    // constants, which is the 2–3× shortfall the TRF 197641 #1 method exposed.
    expect(slimBody.noBase).toBeGreaterThan(0.10);
    expect(slimBody.withBase).toBeGreaterThan(0.22);
  }, 60000);

  it('follows 1.17·sin²θ for an inclined flat plate, θ in RADIANS', () => {
    const at = (deg: number) => findNode(
      engineTree(protTree({ dragClass: 'plate', plateAngle: (deg * Math.PI) / 180 })), 'x1',
    )!['overrideCD'] as number;
    expect(at(90)).toBeCloseTo((1.17 * 0.001) / aRef, 12);
    expect(at(45)).toBeCloseTo((1.17 * 0.5 * 0.001) / aRef, 12);
    expect(at(30)).toBeCloseTo((1.17 * 0.25 * 0.001) / aRef, 12);
    expect(at(0)).toBe(0);
    // Out-of-range angles clamp instead of producing nonsense.
    expect(at(200)).toBeCloseTo(at(90), 12);
    expect(at(-30)).toBe(0);
  });

  it('lets an explicit frontal Cd beat the class', () => {
    const cd = findNode(engineTree(protTree({ dragClass: 'plate', cdFrontal: 0.5 })), 'x1')!['overrideCD'] as number;
    expect(cd).toBeCloseTo((0.5 * 0.001) / aRef, 12);
  });

  /**
   * THE TWO STREAMLINED CLASSES ALSO HAND THE KERNEL THE AREA RATIO (v0.103), so it
   * can re-evaluate them against the body CD at the Mach being flown instead of the
   * one frozen at PROTUBERANCE_REF_MACH. `overrideCD` stays beside it as the M0.3
   * fallback and as the number the property panel quotes.
   *
   * WHICH CLASSES MAY HAVE IT is the load-bearing half of this test. Rogers' method
   * is a fraction of the body CD; `plate` is 1.17·sin²θ, modified-Newtonian ramp
   * pressure, which carries no Mach term CORRECTLY; and a typed `cdFrontal` is the
   * user's own constant. The last two must never gain a ratio — bending them to the
   * body's curve would be inventing physics for one and overruling the user for the
   * other. Absence is what the kernel reads as "plain scalar" (the field defaults to
   * NaN), so an accidental emit here is a silent numbers change on a design that
   * asked for a constant.
   */
  it('emits the area ratio for the streamlined classes and for nothing else', () => {
    const ratio = 0.001 / aRef;                       // 0.05 × 0.02 m² of frontal area
    const carrierFor = (params: Record<string, unknown>) =>
      findNode(engineTree(protTree(params)), 'x1')!;

    const withBase = carrierFor({ dragClass: 'streamlinedbase' });
    expect(withBase['overrideCDBodyRatio']).toBeCloseTo(ratio, 15);
    expect(withBase['overrideCDBodyIncludesBase']).toBe(true);
    // The ratio and the scalar describe the SAME number at the quoting Mach: the
    // kernel multiplies the ratio by the body CD, which is what the scalar already is.
    const body = bodyDragReference(protTree({}));
    expect((withBase['overrideCDBodyRatio'] as number) * body.withBase)
      .toBeCloseTo(withBase['overrideCD'] as number, 12);

    const noBase = carrierFor({ dragClass: 'streamlined' });
    expect(noBase['overrideCDBodyRatio']).toBeCloseTo(ratio, 15);
    expect(noBase['overrideCDBodyIncludesBase']).toBe(false);
    expect((noBase['overrideCDBodyRatio'] as number) * body.noBase)
      .toBeCloseTo(noBase['overrideCD'] as number, 12);

    // It is a pure AREA ratio, so it scales with count exactly as the override does…
    expect(carrierFor({ count: 4 })['overrideCDBodyRatio']).toBeCloseTo(4 * ratio, 15);

    // …and it is ABSENT — not zero, not NaN — for the two flat cases.
    for (const flat of [
      { dragClass: 'plate' as const, plateAngle: Math.PI / 4 },
      { dragClass: 'plate' as const },
      { dragClass: 'streamlinedbase' as const, cdFrontal: 0.5 },
      { dragClass: 'streamlined' as const, cdFrontal: 0.37 },
    ]) {
      const c = carrierFor(flat);
      expect('overrideCDBodyRatio' in c).toBe(false);
      expect('overrideCDBodyIncludesBase' in c).toBe(false);
    }

    // A typed 0 is NOT an override (protuberanceExplicitCd), so the class still owns
    // the Cd — and therefore still gets the ratio. Same rule, one place.
    const zeroed = carrierFor({ dragClass: 'streamlinedbase', cdFrontal: 0 });
    expect(zeroed['overrideCDBodyRatio']).toBeCloseTo(ratio, 15);
  }, 60000);

  it('bills a typed mass and nothing when it is left at zero', () => {
    expect(findNode(engineTree(protTree({ mass: 0.12 })), 'x1')!['overrideMass']).toBeCloseTo(0.12, 12);
    expect(findNode(engineTree(protTree({})), 'x1')!['overrideMass']).toBe(0);
  });

  it('leaves the editing tree untouched', () => {
    const src = protTree({});
    engineTree(src);
    expect(findNode(src, 'x1')!.type as string).toBe('protuberance');
  });

  it('is offered on a body tube and carries a full schema entry', () => {
    expect(allowedChildren('bodytube')).toContain('protuberance');
    expect(DISPLAY_NAME.protuberance).toBeTruthy();
    expect(FIELDS.protuberance.length).toBeGreaterThan(0);
    // A fresh one is a sane cable tunnel, not a zero-area no-op.
    const fresh = makeNode('protuberance');
    expect(fresh['dragClass']).toBe('streamlinedbase');
    expect(fresh['width'] as number).toBeGreaterThan(0);
    expect(fresh['height'] as number).toBeGreaterThan(0);
    expect(fresh['mass']).toBe(0);
  });
});

/**
 * The mass field is in the mass/CG path — deliberately, because it is trivially
 * right: the lowering sets it as an ordinary mass override on the carrier, so
 * the kernel bills it in full at the component's own station. MEASURED on the
 * ARCAS Long fixture (2026-08-25): 45 g typed → rocket mass 0.251720724 kg
 * becomes 0.296720724 (exactly +0.045), CG 0.7835511475 → 0.7846934114, which
 * is the closed-form weighted average to the last bit.
 */
describe('engineTree — a protuberance mass is billed exactly, at its own station', () => {
  it('adds the typed mass and moves CG by the weighted average', async () => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const design = (mass: number): RocketTree => ({
      name: 'M',
      components: [{
        type: 'stage', id: 's1',
        children: [
          { type: 'nosecone', id: 'n1', length: 0.15, aftRadius: 0.026, thickness: 0.002, shape: 'ogive', density: 680 },
          {
            type: 'bodytube', id: 'b1', length: 0.6, outerRadius: 0.026, thickness: 0.001, density: 680,
            children: [{
              type: 'protuberance', id: 'x1', dragClass: 'streamlinedbase',
              width: 0.02, height: 0.01, length: 0.06, count: 1, mass,
              position: { method: 'middle', offset: 0 },
            } as unknown as ComponentNode],
          } as ComponentNode,
        ],
      } as ComponentNode],
    });
    const info = (mass: number) => {
      resetEngine();
      return OrkRocket.buildTree(engineTree(design(mass))).staticInfo();
    };
    const a = info(0);
    const b = info(0.045);
    expect(b.mass - a.mass).toBeCloseTo(0.045, 12);
    // Its station: the same one the kernel reports for the carrier component.
    resetEngine();
    const rocket = OrkRocket.buildTree(engineTree(design(0.045)));
    const x = rocket.componentInfo('x1').positionX;
    expect((a.mass * a.cg + 0.045 * x) / (a.mass + 0.045)).toBeCloseTo(b.cg, 12);
    // A zero mass bills nothing at all — the default, and what an imported
    // RASAero protuberance always has (the file carries no mass data).
    expect(info(0).mass).toBe(a.mass);
  }, 60000);

  /**
   * AT ITS CENTRE, whatever it is anchored by (audit 2026-09-22, row 372). The
   * carrier is a rail button, which the kernel gives length 0, and it used to
   * inherit the bump's own position — right for 'middle', but a 'top' bump's
   * mass then flew at its leading edge and a 'bottom' one's at its trailing
   * edge, L/2 from the drawn centre; with no position at all the kernel put it
   * at the tube's middle (RailButton's MIDDLE default) where the app draws it
   * from the top. Checked on the kernel's own station for the carrier.
   */
  it('flies the mass at the bump’s drawn centre for every anchoring', async () => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const { absoluteStations } = await import('./position.js');
    const L = 0.1;
    const design = (position: unknown): RocketTree => ({
      name: 'M',
      components: [{
        type: 'stage', id: 's1',
        children: [
          { type: 'nosecone', id: 'n1', length: 0.15, aftRadius: 0.026, thickness: 0.002, shape: 'ogive' },
          {
            type: 'bodytube', id: 'b1', length: 0.6, outerRadius: 0.026, thickness: 0.001,
            children: [{
              type: 'protuberance', id: 'x1', dragClass: 'streamlinedbase',
              width: 0.02, height: 0.01, length: L, count: 1, mass: 0.05,
              ...(position === undefined ? {} : { position }),
            } as unknown as ComponentNode],
          } as ComponentNode,
        ],
      } as ComponentNode],
    });
    for (const position of [
      { method: 'top', offset: 0.1 },
      { method: 'bottom', offset: -0.05 },
      { method: 'middle', offset: 0.02 },
      { method: 'absolute', offset: 0.4 },
      undefined,
    ]) {
      const t = design(position);
      const drawnCentre = absoluteStations(t).get('x1')!.start + L / 2;
      resetEngine();
      const flown = OrkRocket.buildTree(engineTree(t)).componentInfo('x1').positionX;
      expect(flown, JSON.stringify(position)).toBeCloseTo(drawnCentre, 12);
    }
  }, 60000);
});

/**
 * THE REFERENCE AREA IS THE KERNEL'S, NOT THE TREE'S FATTEST RADIUS.
 *
 * A CD override arrives at the kernel ALREADY referenced to the kernel's own
 * reference area and is summed into total CD untouched
 * (BarrowmanCalculator.calculateOverrideCD l. 1141, added at l. 348), so
 * treeModel.referenceArea has to be the area the kernel picked, exactly.
 *
 * The kernel's is ReferenceType.MAXIMUM (Rocket.java l. 64): the greatest
 * SymmetricComponent diameter and nothing else (ReferenceType.java ll. 24–40).
 * A TubeFinSet is not a SymmetricComponent — it extends Tube extends
 * ExternalComponent (TubeFinSet.java l. 20) — so tube fins fatter than the
 * airframe do not widen it, and neither do launch lugs, inner tubes, couplers,
 * centering rings, bulkheads or engine blocks, every one of which nevertheless
 * carries an `outerRadius` in this app's tree.
 *
 * This design is that trap: a 24 mm airframe wearing 40 mm tube fins. MEASURED
 * 2026-08-25 — the kernel reports refDiameter 0.024 m with the tube fins in
 * place, so the reference area is π·0.012² = 0.000452389 m² and this 200 mm²
 * bump's own method calls for +0.2030053 CD (body CD 0.459187 with base drag at
 * Mach 0.3). Taking the tube fin's 20 mm instead — what a scan of every node's
 * `outerRadius` does — is 2.7778× the area and delivers +0.0730819: a third of
 * the drag, with the property panel printing the third as fact.
 *
 * RE-MEASURED 2026-10-08 after OpenRocket #3237 (body friction fineness on the
 * DIAMETER; decision 70): body CD 0.459187 -> 0.464385, +0.2030053 -> +0.2053033,
 * the tube-fin third 0.0730819 -> 0.0739092; the per-Mach increment below now spans
 * 0.0933375 (M3.0) to 0.2560497 (M1.05, was 0.0924524 to 0.2540888 at M1.10).
 */
describe('engineTree — the protuberance reference area is the kernel\'s own', () => {
  // 3 tubes of 40 mm cannot touch each other on a 24 mm body, so the kernel
  // raises TUBE_SEPARATION here. That is honest and beside the point: the
  // subject is which components feed the reference area.
  const tubeFinTree = (): RocketTree => ({
    name: 'tf',
    components: [{
      type: 'stage', id: 's1',
      children: [
        {
          type: 'nosecone', id: 'n1', length: 0.07, aftRadius: 0.012,
          thickness: 0.002, shape: 'ogive', density: 680,
        },
        {
          type: 'bodytube', id: 'b1', length: 0.3, outerRadius: 0.012,
          thickness: 0.0005, density: 680,
          children: [
            {
              type: 'tubefinset', id: 'tf1', finCount: 3, length: 0.08, outerRadius: 0.02,
              thickness: 0.0005, density: 680, position: { method: 'bottom', offset: 0 },
            } as ComponentNode,
            {
              type: 'protuberance', id: 'x1', name: 'Bump', dragClass: 'streamlinedbase',
              width: 0.02, height: 0.01, length: 0.06, count: 1, mass: 0,
              position: { method: 'middle', offset: 0 },
            } as unknown as ComponentNode,
          ],
        } as ComponentNode,
      ],
    } as ComponentNode],
  });

  it('takes the body diameter, not the tube fins — and delivers what it asks', async () => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const tree = tubeFinTree();

    // The area itself: the body's, not the 40 mm tube fins'.
    expect(referenceArea(tree)).toBeCloseTo(Math.PI * 0.012 ** 2, 12);

    const body = bodyDragReference(tree);
    expect(body.measured).toBe(true);
    expect(body.withBase).toBeCloseTo(0.464385, 6);
    const asked = protuberanceDeliveredCd(tree, findNode(tree, 'x1')!);
    expect(asked).toBeCloseTo(0.2053033, 7);
    // The bug this pins: referencing to the tube fin instead of the body was
    // (12/20)² of the CD — 0.0739092, which is what used to be delivered.
    expect(asked * (0.012 ** 2 / 0.02 ** 2)).toBeCloseTo(0.0739092, 7);

    const dropIds = (ns: ComponentNode[], ids: string[]): ComponentNode[] => ns
      .filter((n) => !ids.includes(n.id as string))
      .map((n) => (n.children ? { ...n, children: dropIds(n.children, ids) } : n));
    // The same rocket with the bump removed — what the delta is measured against.
    const without: RocketTree = { ...tree, components: dropIds(tree.components, ['x1']) };
    // Rogers' "Rocket Body Only": bump AND tube fins gone. This is the reference the
    // kernel now accumulates IN PLACE (the SymmetricComponent half of friction +
    // pressure + base). MEASURED against the committed kernel: the in-place sum and
    // this separate stripped rocket agree to 1.1e-16 absolute at every Mach on this
    // airframe, so the cheap one stands in for it. (Both tube fins and bump end at the
    // tube bottom, so getLengthAerodynamic() — and therefore Re — is the same either
    // way; that is what makes the two identical rather than merely close.)
    const bodyOnly: RocketTree = { ...tree, components: dropIds(tree.components, ['x1', 'tf1']) };

    const opts = { machMin: 0.05, machMax: 3, machStep: 0.05, aoaDeg: 0 };
    const run = (t: RocketTree) => {
      resetEngine();
      const rocket = OrkRocket.buildTree(engineTree(t));
      return { info: rocket.staticInfo(), sweep: rocket.dragSweep(opts) };
    };
    const a = run(tree);
    const b = run(without);
    const bodyRun = run(bodyOnly);

    // The kernel agrees on the area everything is referenced to…
    expect(a.info.refDiameter).toBeCloseTo(0.024, 12);
    expect(referenceArea(tree)).toBeCloseTo(Math.PI * (a.info.refDiameter / 2) ** 2, 12);
    expect(b.info.refDiameter).toBe(a.info.refDiameter);

    // …and the delivered drag is Rogers' method at EVERY Mach, not the M0.3 reading
    // held for the whole flight (v0.103). `asked` is still exactly what arrives at
    // M0.3 — it is the number the property panel quotes — and the increment then
    // follows this airframe's own drag curve: measured here it spans 0.0933375 (M3.0)
    // to 0.2560497 (M1.05), a 2.74x swing that the old frozen 0.2053033 flattened away.
    const ratio = protuberanceFrontalArea(findNode(tree, 'x1')!) / referenceArea(tree);
    const delivered = a.sweep.machs.map((_, i) =>
      a.sweep.powerOff.total[i]! - b.sweep.powerOff.total[i]!);
    const i03 = a.sweep.machs.findIndex((m) => Math.abs(m - 0.3) < 1e-9);
    expect(delivered[i03]!).toBeCloseTo(asked, 9);
    for (let i = 0; i < a.sweep.machs.length; i++) {
      expect(delivered[i]!).toBeCloseTo(ratio * bodyRun.sweep.powerOff.total[i]!, 9);
      // Still ALL override: a CD-overridden carrier is skipped by all three computed
      // loops, so none of them moves. That half was true before and stays true.
      expect(a.sweep.powerOff.friction[i]!).toBeCloseTo(b.sweep.powerOff.friction[i]!, 12);
      expect(a.sweep.powerOff.pressure[i]!).toBeCloseTo(b.sweep.powerOff.pressure[i]!, 12);
      expect(a.sweep.powerOff.base[i]!).toBeCloseTo(b.sweep.powerOff.base[i]!, 12);
    }
    expect(Math.max(...delivered) / Math.min(...delivered)).toBeGreaterThan(2.5);
    expect(Math.min(...delivered)).toBeCloseTo(0.0933375, 7);
    expect(Math.max(...delivered)).toBeCloseTo(0.2560497, 7);
  }, 60000);

  it('ignores every other outerRadius in the tree — lug, mount, coupler', () => {
    // LaunchLug and TubeFinSet extend Tube; InnerTube and TubeCoupler are
    // RingComponents. None is a SymmetricComponent, and the kernel reports
    // refDiameter 0.024 for this airframe with each of them added (measured
    // 2026-08-25) — so none may move this number either.
    const base = tubeFinTree();
    const stage = base.components[0]!;
    const body = stage.children![1]!;
    const fat: RocketTree = {
      ...base,
      components: [{
        ...stage,
        children: [stage.children![0]!, {
          ...body,
          children: [
            ...body.children!,
            {
              type: 'launchlug', id: 'lg', length: 0.05, outerRadius: 0.01,
              thickness: 0.0003, position: { method: 'middle', offset: 0 },
            } as ComponentNode,
            {
              type: 'innertube', id: 'it', length: 0.07, outerRadius: 0.03,
              thickness: 0.0005, position: { method: 'bottom', offset: 0 },
            } as ComponentNode,
            { type: 'tubecoupler', id: 'tc', length: 0.05, outerRadius: 0.03, thickness: 0.0005 } as ComponentNode,
          ],
        } as ComponentNode],
      } as ComponentNode],
    };
    expect(referenceArea(fat)).toBe(referenceArea(base));
    expect(referenceArea(fat)).toBeCloseTo(Math.PI * 0.012 ** 2, 12);
  });
});

describe('referenceArea — an automatic transition radius with no neighbour', () => {
  /**
   * An absent transition radius means AUTOMATIC. With a symmetric neighbour on
   * that side the kernel copies ITS radius, which the scan has already counted,
   * so contributing 0 is right. With NO neighbour the kernel substitutes
   * SymmetricComponent.DEFAULT_RADIUS = 0.025 m instead — a radius nothing else
   * in the tree carries — and scanning the stated radii alone silently misses
   * it. Found by verification 2026-08-25b: on this 38 mm airframe the kernel
   * flies a 19 → 25 mm flare and reports refDiameter 0.050 m, where the scan
   * returned 0.038 m — 0.578x of the area, so a protuberance there under-asked
   * by 1.73x while the docblock promised "EXACTLY the kernel's own".
   */
  const airframe = (aft?: number): RocketTree => ({
    name: 'r',
    components: [{
      type: 'stage', id: 's1',
      children: [
        { type: 'nosecone', id: 'n1', length: 0.2, aftRadius: 0.019, thickness: 0.002, shape: 'ogive' },
        { type: 'bodytube', id: 'b1', length: 0.5, outerRadius: 0.019, thickness: 0.001 },
        {
          type: 'transition', id: 't1', length: 0.05, foreRadius: 0.019, thickness: 0.001,
          shape: 'conical', ...(aft === undefined ? {} : { aftRadius: aft }),
        } as unknown as ComponentNode,
      ],
    } as ComponentNode],
  });

  it('takes the kernel\'s DEFAULT_RADIUS when the automatic side has nothing to copy', () => {
    // Last component, aft side automatic ⇒ 0.025 m, which beats the 0.019 body.
    expect(referenceArea(airframe())).toBeCloseTo(Math.PI * 0.025 ** 2, 12);
  });

  it('still contributes nothing when the automatic side HAS a neighbour', () => {
    // Stated aft radius: the transition can only lower the max, never raise it.
    expect(referenceArea(airframe(0.01))).toBeCloseTo(Math.PI * 0.019 ** 2, 12);
  });

  it('matches what the kernel actually builds', async () => {
    const { OrkRocket } = await import('@online-openrocket/engine');
    for (const aft of [undefined, 0.01]) {
      const tree = airframe(aft);
      const info = OrkRocket.buildTree(engineTree(tree)).staticInfo();
      expect(referenceArea(tree)).toBeCloseTo(Math.PI * (info.refDiameter / 2) ** 2, 12);
    }
  }, 60000);
});

describe('bodyDragReference caches', () => {
  const body = (radius: number): RocketTree => ({
    name: 'r',
    components: [{
      type: 'stage', id: 's1',
      children: [
        { type: 'nosecone', id: 'n1', length: 0.3, aftRadius: radius, thickness: 0.002, shape: 'ogive' },
        { type: 'bodytube', id: 'b1', length: 0.5, outerRadius: radius, thickness: 0.001 },
      ],
    } as unknown as ComponentNode],
  });

  it('is keyed on SHAPE, so a rename is free and a resize is not', () => {
    resetBodyDragCache();
    const first = bodyDragReference(body(0.05));
    expect(first.measured).toBe(true);
    // A different tree OBJECT with the same stripped shape: the WeakMap misses
    // and the shape key hits, so the answer is the identical object.
    const renamed = body(0.05);
    (renamed.components[0] as ComponentNode).name = 'Renamed stage';
    expect(bodyDragReference(renamed)).toBe(first);
    // A real geometry change must NOT hit.
    expect(bodyDragReference(body(0.06))).not.toBe(first);
  }, 60000);

  it('promotes on a hit, so the airframe in use is not the one evicted', () => {
    resetBodyDragCache();
    const hot = bodyDragReference(body(0.05));
    // Fill past the 8-entry cap, touching `hot` between each insert. Under the
    // old insert-ordered eviction the entry being asked for repeatedly was the
    // first one out; with promotion it is the last.
    for (let i = 0; i < 12; i++) {
      bodyDragReference(body(0.06 + i * 0.001));
      expect(bodyDragReference(body(0.05))).toBe(hot);
    }
  }, 60000);

  it('never caches an unmeasured probe, so one kernel failure is not permanent', () => {
    resetBodyDragCache();
    // A stage that strips to nothing: no symmetric component survives, the
    // sweep has no drag, and the fallback pair stands in.
    const empty: RocketTree = {
      name: 'r',
      components: [{
        type: 'stage', id: 's1',
        children: [{ type: 'trapezoidfinset', id: 'f1', finCount: 3, rootChord: 0.1, tipChord: 0.05, sweep: 0.03, height: 0.05, thickness: 0.003 }],
      } as unknown as ComponentNode],
    };
    // Fill the 8-slot shape cache with real airframes first, so that a cached
    // failure would have to EVICT one of them — which is how "was it cached?"
    // becomes observable at all (the fallback is a shared constant, so its
    // identity says nothing).
    const shapes = Array.from({ length: 8 }, (_, i) => 0.05 + i * 0.001);
    const before = shapes.map((r) => bodyDragReference(body(r)));
    expect(before.every((b) => b.measured)).toBe(true);

    const miss = bodyDragReference(empty);
    expect(miss.measured).toBe(false);

    // Fresh tree objects, so the WeakMap cannot answer and the SHAPE cache has
    // to. All eight must still be there: under the old code the failure was
    // written into the cache and pushed the oldest airframe out.
    shapes.forEach((r, i) => {
      expect(bodyDragReference(body(r)), `airframe ${r} was evicted by a failed probe`)
        .toBe(before[i]);
    });
  }, 60000);
});

/**
 * v0.089 — the shroud's mounting angle steers its strake's lift.
 *
 * The lowering passes `angleOffset` through as the kernel fin-set `rotation`
 * (FinSet.setBaseRotation). The physics consequence is pinned END TO END below
 * against the real kernel: at the design tab's theta = 0 a side-mounted shroud
 * (±90°) contributes its full strake CNa and a top/bottom one contributes
 * none — cna·sin²(theta − angle), the kernel's own one-fin arithmetic.
 */
describe('camera shroud mounting angle reaches the kernel', () => {
  const withShroud = (angle?: number): RocketTree => ({
    name: 'R',
    components: [{
      type: 'stage', id: 's1', children: [
        { id: 'n1', type: 'nosecone', shape: 'ogive', length: 0.1, aftRadius: 0.025, thickness: 0.002 },
        {
          id: 'b1', type: 'bodytube', length: 0.5, outerRadius: 0.025, thickness: 0.001,
          children: [
            { id: 'f1', type: 'trapezoidfinset', finCount: 3, rootChord: 0.08, tipChord: 0.04,
              sweep: 0.03, height: 0.05, thickness: 0.003, position: { method: 'bottom', offset: 0 } },
            { id: 'sh', type: 'fairing', length: 0.08, width: 0.025, height: 0.02, mass: 0.03,
              ...(angle === undefined ? {} : { angleOffset: angle }),
              position: { method: 'middle', offset: 0 } },
          ],
        },
      ],
    }],
  } as unknown as RocketTree);

  const strakeOf = (t: RocketTree) => {
    const lowered = engineTree(t);
    const body = lowered.components[0]!.children!.find((c) => c.type === 'bodytube')!;
    return body.children!.find((c) => c.type === 'freeformfinset' && c.id === 'sh')!;
  };

  it('passes angleOffset through as the kernel rotation, radians, no sign flip', () => {
    expect(strakeOf(withShroud())['rotation']).toBe(0);
    expect(strakeOf(withShroud(Math.PI / 2))['rotation']).toBeCloseTo(Math.PI / 2, 12);
  });

  it('a side-mounted shroud moves CP/CNa; a top-mounted one does not (theta = 0)', () => {
    const at = (angle: number) => OrkRocket.buildTree(engineTree(withShroud(angle))).staticInfo();
    const top = at(0);
    const side = at(Math.PI / 2);
    const opposite = at(Math.PI);

    // Top and bottom mounts are bit-identical in the static figures: the
    // strake's sin² factor is zero in the measured plane for both.
    expect(opposite.cna).toBe(top.cna);
    expect(opposite.cp).toBe(top.cp);

    // A side mount adds the strake's own CNa and pulls CP forward — the
    // full-strength case, and the one the owner cares about (a camera pointed
    // between the fins is a side mount).
    expect(side.cna).toBeGreaterThan(top.cna + 0.1);
    expect(side.cp).toBeLessThan(top.cp - 1e-4);

    // Drag does not care about the angle: the CD override is frontal-area
    // based. (Compare at fixed Mach through the sweep.)
    const sweepTop = OrkRocket.buildTree(engineTree(withShroud(0)))
      .dragSweep({ machMin: 0.3, machMax: 0.3, machStep: 1 }).powerOff.total[0]!;
    const sweepSide = OrkRocket.buildTree(engineTree(withShroud(Math.PI / 2)))
      .dragSweep({ machMin: 0.3, machMax: 0.3, machStep: 1 }).powerOff.total[0]!;
    expect(sweepSide).toBe(sweepTop);
  });
});

/**
 * C6 — mounting angle steers LIFT and must NOT steer DRAG. This is the answer to a
 * reported defect, and the answer is that the behaviour is correct.
 *
 * `angleOffset` (schema.ts:270-272, "Angle around body") is the CLOCK angle around
 * the body axis. It is not an inclination to the flow — the only such parameter in
 * the app is a protuberance's `plateAngle` (schema.ts:570), which DOES drive drag
 * (treeModel.ts:683-686, Cd = 1.17 sin^2 theta).
 *
 * AT ZERO ANGLE OF ATTACK the flow around an axisymmetric body is axisymmetric, so
 * rotating a surface bump about the flight axis maps the flow field onto itself and
 * the frontal projected area is exactly invariant. The "obvious" frontal-area
 * projection has nothing to project: cos(clock angle) projects no area. So the
 * identity below is physics, not an oversight — and it is desktop 24.12's behaviour
 * too: LaunchLugCalc.java:16-25, TubeCalc.java:39-76 and RailButtonCalc.java:37-120
 * are byte-identical to upstream and none of them reads an angle.
 *
 * THE COUNTERFACTUAL IS WHY THIS IS LOCKED DOWN. If drag scaled with cos(clock
 * angle), one click of the app's own "between fins" button (PropertyPanel.tsx:505,
 * 60 degrees on a 3-fin rocket) would add 2.6 % to apogee with no other edit, and a
 * side-mounted shroud would lose its drag entirely (+5.4 %).
 *
 * What IS genuinely angle-dependent, and is modelled by nobody: a bump directly
 * upstream of a fin sheds a wake onto it. That is open-items.md piece 2, a research
 * problem with no defensible calibration.
 */
describe('mounting angle steers lift, never drag (four components)', () => {
  const ANGLES = [0, Math.PI / 12, Math.PI / 6, Math.PI / 4, Math.PI / 2, Math.PI];

  /** The same fixture as above, with one appendage on the body tube. */
  const withPart = (part: Record<string, unknown> | null): RocketTree => ({
    name: 'R',
    components: [{
      type: 'stage', id: 's1', children: [
        { id: 'n1', type: 'nosecone', shape: 'ogive', length: 0.1, aftRadius: 0.025, thickness: 0.002 },
        {
          id: 'b1', type: 'bodytube', length: 0.5, outerRadius: 0.025, thickness: 0.001,
          children: [
            { id: 'f1', type: 'trapezoidfinset', finCount: 3, rootChord: 0.08, tipChord: 0.04,
              sweep: 0.03, height: 0.05, thickness: 0.003, position: { method: 'bottom', offset: 0 } },
            ...(part ? [part] : []),
          ],
        },
      ],
    }],
  } as unknown as RocketTree);

  const drag = (part: Record<string, unknown> | null) => {
    const sweep = OrkRocket.buildTree(engineTree(withPart(part)))
      .dragSweep({ machMin: 0.3, machMax: 0.3, machStep: 1 }).powerOff;
    return { total: sweep.total[0]!, pressure: sweep.pressure[0]! };
  };

  const PARTS: Array<{
    name: string; make: (a: number) => Record<string, unknown>;
    /** Where this part's contribution actually lands — see the comment in each case. */
    bucket: 'total' | 'pressure';
    minDelta: number;
  }> = [
    {
      // A CD override rides OUTSIDE the pressure/base/friction buckets, so its whole
      // contribution shows up in `total` and pressure is unchanged from the bare rocket.
      name: 'camera shroud',
      make: (a) => ({ id: 'sh', type: 'fairing', length: 0.08, width: 0.025, height: 0.02,
        mass: 0.03, angleOffset: a, position: { method: 'middle', offset: 0 } }),
      bucket: 'total', minDelta: 0.1,
    },
    {
      name: 'protuberance',
      make: (a) => ({ id: 'pr', type: 'protuberance', dragClass: 'streamlinedbase',
        width: 0.02, height: 0.01, length: 0.06, count: 1, plateAngle: Math.PI / 4, mass: 0,
        angleOffset: a, position: { method: 'middle', offset: 0 } }),
      bucket: 'total', minDelta: 0.02,
    },
    {
      // A lug's and a button's drag is real Barrowman pressure drag, so it lands there.
      name: 'launch lug',
      make: (a) => ({ id: 'lg', type: 'launchlug', length: 0.05, outerRadius: 0.0022,
        thickness: 0.0003, angleOffset: a, position: { method: 'middle', offset: 0 } }),
      bucket: 'pressure', minDelta: 0.003,
    },
    {
      name: 'rail button',
      make: (a) => ({ id: 'rb', type: 'railbutton', outerDiameter: 0.0097,
        angleOffset: a, position: { method: 'middle', offset: 0 } }),
      bucket: 'pressure', minDelta: 0.01,
    },
  ];

  const bare = drag(null);

  for (const p of PARTS) {
    it(`charges a ${p.name} the same drag at every clock angle`, () => {
      const ref = drag(p.make(0));
      for (const a of ANGLES) {
        const got = drag(p.make(a));
        // toBe, not toBeCloseTo: this must be BIT-identical, or something is
        // steering an axial force by an azimuth.
        expect(got.total, `${p.name} total at ${a} rad`).toBe(ref.total);
        expect(got.pressure, `${p.name} pressure at ${a} rad`).toBe(ref.pressure);
      }
      // ...and the identity must not be vacuous: the part has to be doing something.
      // Without this every angle test still passes if a component silently stops
      // contributing at all.
      expect(ref[p.bucket] - bare[p.bucket]).toBeGreaterThan(p.minDelta);
    });
  }

  it('dragSweep’s angle of attack is inert for CD, so it cannot stand in for a roll term', () => {
    // Barrowman carries no AoA term in friction, pressure or base drag, so any
    // AoA-crossed drag assertion compares a constant with itself. Recorded here so
    // the next session does not write that grid believing it proves something.
    const built = OrkRocket.buildTree(engineTree(withPart(null)));
    const at = (aoaDeg: number) =>
      built.dragSweep({ machMin: 0.3, machMax: 0.3, machStep: 1, aoaDeg }).powerOff.total[0]!;
    expect(at(20)).toBe(at(0));
  });
});

/**
 * C8 — a rail button's SIX dimensions reach the kernel, not just its diameter.
 *
 * Until v0.103 `ComponentFactory` read `outerDiameter` and nothing else, so
 * every rail button in every design flew and weighed as the kernel
 * constructor's generic part (RailButton.java:58-64: OD 9.7, total height 9.7,
 * ID 8.0, base 2.0, flange 2.0 mm) whatever the user typed or the file said.
 * The five dimensions are ONE FACT, not five: total height x OD sizes the drag
 * reference area and (OD - ID) x inner height cuts the waist notch out of it
 * (RailButtonCalc.java:57-60), all four are in the mass formula
 * (RailButton.java:301-308), and screw height is in the mass formula alone.
 *
 * Total height enters the drag a SECOND time at RailButtonCalc.java:85-92,
 * where it is compared against the local boundary-layer thickness to set the
 * velocity the button actually sees — so CD is SUPERLINEAR in height, which is
 * why the numbers below spread further than the reference areas do.
 *
 * THE EXPECTED VALUES ARE AN ORACLE, not a snapshot: they come from an exact
 * JS replication of calculatePressureCD (Gowen-Perkins table, MathUtil
 * interpolate/map, calculateStagnationCD, the kernel's own 293.15 K / 101325 Pa
 * conditions), validated against this same engine at the kernel-default
 * geometry to 1e-17. On THIS fixture the button sits at x = 0.35 m.
 */
describe('rail button geometry reaches the kernel', () => {
  const withButton = (over: Record<string, unknown> | null): RocketTree => ({
    name: 'R',
    components: [{
      type: 'stage', id: 's1', children: [
        { id: 'n1', type: 'nosecone', shape: 'ogive', length: 0.1, aftRadius: 0.025, thickness: 0.002 },
        {
          id: 'b1', type: 'bodytube', length: 0.5, outerRadius: 0.025, thickness: 0.001,
          children: [
            { id: 'f1', type: 'trapezoidfinset', finCount: 3, rootChord: 0.08, tipChord: 0.04,
              sweep: 0.03, height: 0.05, thickness: 0.003, position: { method: 'bottom', offset: 0 } },
            ...(over ? [{ id: 'rb', type: 'railbutton', position: { method: 'middle', offset: 0 }, ...over }] : []),
          ],
        },
      ],
    }],
  } as unknown as RocketTree);

  const measure = (over: Record<string, unknown> | null) => {
    const r = OrkRocket.buildTree(engineTree(withButton(over)));
    const sweep = r.dragSweep({ machMin: 0.3, machMax: 0.3, machStep: 1 }).powerOff;
    const info = r.staticInfo();
    return { cd: sweep.total[0]!, mass: info.massEmpty, iyy: info.longitudinalInertiaEmpty };
  };

  /** Kernel-constructor geometry with only the total height varied. */
  const atHeight = (h: number) => ({
    outerDiameter: 0.0097, innerDiameter: 0.008, totalHeight: h,
    baseHeight: 0.002, flangeHeight: 0.002, screwHeight: 0,
  });

  const bare = measure(null);

  it('charges drag for the height the button actually is', () => {
    // Measured on this fixture, single button, M0.3, whole-rocket CD delta.
    // BEFORE the bridge carried height, all three of these read 0.0189781219 —
    // the 9.7 mm default — because the other two values never left the app.
    const dCd = (h: number) => measure(atHeight(h)).cd - bare.cd;
    expect(dCd(0.006)).toBeCloseTo(0.0055967772, 9);
    expect(dCd(0.0097)).toBeCloseTo(0.0189781219, 9);
    expect(dCd(0.015)).toBeCloseTo(0.0409910618, 9);
    // The spread is 7.3x across a 2.3x spread of reference area: that gap is
    // the boundary-layer term, and it is the reason height cannot be treated
    // as a cosmetic dimension.
    expect(dCd(0.015) / dCd(0.006)).toBeGreaterThan(7);
  });

  it('weighs the button the height and waist make it', () => {
    // getComponentVolume: flange and base are OD-wide discs, the waist is an
    // ID-wide cylinder of (total - flange - base). Delrin 1420 (the kernel
    // constructor's material) with no density stated.
    const g = (h: number) => (measure(atHeight(h)).mass - bare.mass) * 1000;
    expect(g(0.006)).toBeCloseTo(0.562495, 5);
    expect(g(0.0097)).toBeCloseTo(0.826590, 5);
    expect(g(0.015)).toBeCloseTo(1.204888, 5);
  });

  it('cuts the waist notch with the stated inner diameter, not the default 8 mm', () => {
    // @Buckeye's vb38 drag-study button: OD 9.5, ID 6.0, H 8.0 mm. Height alone
    // gets about 60 % of the way to the truth; the rest is his 6 mm waist
    // against the 8 mm default, which is why the two must move together.
    const his = { outerDiameter: 0.0095, innerDiameter: 0.006, totalHeight: 0.008,
      baseHeight: 0.002, flangeHeight: 0.002, screwHeight: 0 };
    const heightOnly = { ...his, innerDiameter: 0.008 };
    expect(measure(his).cd).not.toBe(measure(heightOnly).cd);
  });

  it('flies the same rail-button mass, inertia and drag after load repair', () => {
    const over = { totalHeight: 0.006, baseHeight: 0.005, flangeHeight: 0.006,
      outerDiameter: 0.006, innerDiameter: 0.008 };
    const raw = withButton(over);
    const repaired = findNode(normalizeTree(raw), 'rb')!;
    expect(repaired).toMatchObject({ totalHeight: 0.006, outerDiameter: 0.006, innerDiameter: 0.006 });
    expect(repaired['baseHeight']).toBeCloseTo(0.004, 12);
    expect(repaired['flangeHeight']).toBeCloseTo(0.002, 12);
    const before = measure(over);
    const after = measure(repaired);
    expect(after.mass).toBeCloseTo(before.mass, 12);
    expect(after.iyy).toBeCloseTo(before.iyy, 12);
    expect(after.cd).toBeCloseTo(before.cd, 12);
  });

  it('keeps a button that states no geometry bit-identical to the old kernel default', () => {
    // The guard that protects every old localStorage design and the
    // protuberance carrier below: a node with no geometry keys must still be
    // the constructor's own part.
    const none = measure({ outerDiameter: 0.0097 });
    expect(none.cd).toBeCloseTo(bare.cd + 0.0189781219, 9);
    expect((none.mass - bare.mass) * 1000).toBeCloseTo(0.826590, 5);
  });

  it('screw height is mass-only — it is in no drag term at all', () => {
    const noScrew = measure(atHeight(0.0097));
    const screwed = measure({ ...atHeight(0.0097), screwHeight: 0.002921 });
    expect(screwed.cd).toBe(noScrew.cd);
    expect(screwed.mass).toBeGreaterThan(noScrew.mass);
  });
});

/**
 * C6 §5 — the clock angle of a lug, a button and a protuberance reaches the
 * kernel. It changes NO drag (that identity is pinned above); what it changes
 * is where the part's mass sits around the body, and therefore the pitch/yaw
 * inertia and the 6DOF response to wind.
 *
 * The observable is `longitudinalInertiaEmpty`, i.e. the kernel's Iyy. A part
 * whose CG sits at (x, y, z) contributes m(x^2 + z^2) to Iyy
 * (RigidBody.java:126-131), and RailButton.java:389-390 / LaunchLug.java:236-237
 * put that CG at cos/sin of the mount angle times the parent radius — so a part
 * at 0 degrees (offset in +y) and the same part at 90 (offset in +z) give
 * DIFFERENT Iyy. Before v0.103 they did not: nothing called setAngleOffset for
 * either component, so every one flew at the constructor's PI regardless.
 */
describe('mounting angle reaches the kernel (inertia, never drag)', () => {
  const withPart = (part: Record<string, unknown> | null): RocketTree => ({
    name: 'R',
    components: [{
      type: 'stage', id: 's1', children: [
        { id: 'n1', type: 'nosecone', shape: 'ogive', length: 0.1, aftRadius: 0.025, thickness: 0.002 },
        {
          id: 'b1', type: 'bodytube', length: 0.5, outerRadius: 0.025, thickness: 0.001,
          children: [
            { id: 'f1', type: 'trapezoidfinset', finCount: 3, rootChord: 0.08, tipChord: 0.04,
              sweep: 0.03, height: 0.05, thickness: 0.003, position: { method: 'bottom', offset: 0 } },
            ...(part ? [part] : []),
          ],
        },
      ],
    }],
  } as unknown as RocketTree);

  const iyy = (part: Record<string, unknown>) =>
    OrkRocket.buildTree(engineTree(withPart(part))).staticInfo().longitudinalInertiaEmpty;

  // A Wildman 2052-LG pair — the biggest button in OpenRocket's own database,
  // chosen so the inertia term is well clear of float noise.
  const button = (a: number) => ({
    id: 'rb', type: 'railbutton', outerDiameter: 0.01577, totalHeight: 0.01739,
    innerDiameter: 0.008, baseHeight: 0.002, flangeHeight: 0.002,
    instanceCount: 2, instanceSeparation: 0.2,
    angleOffset: a, position: { method: 'middle', offset: 0 },
  });
  const lug = (a: number) => ({
    id: 'lg', type: 'launchlug', length: 0.05, outerRadius: 0.0022, thickness: 0.0003,
    angleOffset: a, position: { method: 'middle', offset: 0 },
  });
  const bump = (a: number) => ({
    id: 'pr', type: 'protuberance', dragClass: 'streamlinedbase',
    width: 0.02, height: 0.01, length: 0.06, count: 1, plateAngle: Math.PI / 4,
    mass: 0.05, angleOffset: a, position: { method: 'middle', offset: 0 },
  });

  it('a rail button at 90 degrees has a different pitch inertia from one at 0', () => {
    // Before the bridge, both read 3.165483257698e-3 kg m^2 — identical,
    // because both flew at the kernel's default of PI.
    expect(iyy(button(Math.PI / 2))).not.toBe(iyy(button(0)));
    // 0 and 180 put the mass on opposite sides of the SAME axis, so Iyy is
    // unchanged between them; that is the pair a naive test would compare and
    // wrongly call a pass.
    expect(iyy(button(Math.PI))).toBeCloseTo(iyy(button(0)), 12);
  });

  it('a launch lug does too', () => {
    // Before the bridge, both read 3.135905544176e-3 kg m^2.
    expect(iyy(lug(Math.PI / 2))).not.toBe(iyy(lug(0)));
  });

  it('and so does a protuberance, whose angle was dropped one layer earlier', () => {
    // engineTree lowers a protuberance to a carrier RailButton; that lowering
    // emitted no angle at all, so bridging ComponentFactory alone would still
    // never have reached it.
    expect(iyy(bump(Math.PI / 2))).not.toBe(iyy(bump(0)));
  });

  it('the protuberance carrier carries the angle onto the kernel node', () => {
    // The tree-level half of the same fix, and the one that fails fast if the
    // lowering ever drops the key again.
    const lowered = engineTree(withPart(bump(Math.PI / 3)));
    const carrier = lowered.components[0]!.children![1]!.children!
      .find((c) => c.id === 'pr')!;
    expect(carrier.type).toBe('railbutton');
    expect(carrier['angleOffset']).toBeCloseTo(Math.PI / 3, 12);
    // A protuberance that states no angle lowers as 0 — what every drawing
    // reads for a missing key, and what the bridge defaults to.
    const noAngle = { ...bump(0) } as Record<string, unknown>;
    delete noAngle['angleOffset'];
    const plain = engineTree(withPart(noAngle));
    expect(plain.components[0]!.children![1]!.children!.find((c) => c.id === 'pr')!['angleOffset'])
      .toBe(0);
  });
});

/**
 * The batch sweep's nozzle strip, and the "which stages spend the term"
 * question three callers ask (2026-09-08). Both matter because the same field
 * now buys thrust as well as trimming base drag: the batch must not credit a
 * candidate motor with a nozzle that belongs to the design's own motor.
 */
describe('clearStageNozzles / stagesWithNozzle', () => {
  const staged = (): RocketTree => ({
    name: 'Two stage',
    components: [
      {
        type: 'stage', id: 'sus', name: 'Sustainer', nozzleExitDiameter: 0.0215,
        children: [{ type: 'bodytube', id: 'bt0', length: 0.4 } as ComponentNode],
      } as ComponentNode,
      {
        type: 'stage', id: 'boo', name: 'Booster', nozzleExitDiameter: 0.0846,
        children: [{ type: 'bodytube', id: 'bt1', length: 0.6 } as ComponentNode],
      } as ComponentNode,
    ],
  });

  it('names every stage carrying a nozzle above zero, in tree order', () => {
    expect(stagesWithNozzle(staged())).toEqual([
      { id: 'sus', name: 'Sustainer', exitDiameterM: 0.0215 },
      { id: 'boo', name: 'Booster', exitDiameterM: 0.0846 },
    ]);
  });

  it('ignores 0, a negative, a non-number and a missing key — "no nozzle" is ABSENT', () => {
    const t = staged();
    t.components[0]!['nozzleExitDiameter'] = 0;
    delete t.components[1]!['nozzleExitDiameter'];
    expect(stagesWithNozzle(t)).toEqual([]);
    t.components[0]!['nozzleExitDiameter'] = -0.02;
    expect(stagesWithNozzle(t)).toEqual([]);
    t.components[0]!['nozzleExitDiameter'] = Number.NaN;
    expect(stagesWithNozzle(t)).toEqual([]);
    t.components[0]!['nozzleExitDiameter'] = '20' as unknown as number;
    expect(stagesWithNozzle(t)).toEqual([]);
  });

  it('falls back to a readable stage name rather than inventing an empty one', () => {
    const t: RocketTree = {
      name: 'x',
      components: [{ type: 'stage', id: 's', nozzleExitDiameter: 0.02 } as ComponentNode],
    };
    expect(stagesWithNozzle(t)[0]!.name).toBe('Stage 1');
  });

  it('DELETES the key rather than writing 0 — the kernel and the .ork reader both spell "none" as absent', () => {
    const out = clearStageNozzles(staged());
    for (const st of out.components) expect('nozzleExitDiameter' in st).toBe(false);
    expect(stagesWithNozzle(out)).toEqual([]);
  });

  it('leaves the rest of the design alone and does not mutate the input', () => {
    const t = staged();
    const out = clearStageNozzles(t);
    // The original still carries both — the batch flies a copy, not the design.
    expect(t.components[0]!['nozzleExitDiameter']).toBe(0.0215);
    expect(t.components[1]!['nozzleExitDiameter']).toBe(0.0846);
    expect(out.name).toBe('Two stage');
    expect(out.components.map((s) => s.id)).toEqual(['sus', 'boo']);
    expect(out.components[0]!.children![0]!.id).toBe('bt0');
  });

  it('returns the SAME tree by identity when there is nothing to clear', () => {
    const t = clearStageNozzles(staged());
    expect(clearStageNozzles(t)).toBe(t);
  });

  it('reaches a nested node too — the helper does not lean on stages being top-level', () => {
    const t: RocketTree = {
      name: 'x',
      components: [{
        type: 'stage', id: 's', name: 'Sustainer',
        children: [{ type: 'parallelstage', id: 'ps', nozzleExitDiameter: 0.03 } as ComponentNode],
      } as ComponentNode],
    };
    const out = clearStageNozzles(t);
    expect('nozzleExitDiameter' in out.components[0]!.children![0]!).toBe(false);
    // The parent is rebuilt only because its children changed; nothing else moved.
    expect(out.components[0]!.id).toBe('s');
  });

  // The whole point: the sweep's kernel tree must carry no nozzle, so a
  // candidate motor is never credited with the design motor's exit area.
  it('survives engineTree — the lowered tree the batch builds has no nozzle either', () => {
    const lowered = engineTree(clearStageNozzles(staged()));
    for (const st of lowered.components) expect(st['nozzleExitDiameter']).toBeUndefined();
  });
});

/**
 * The launch report used to name every stage with a nozzle as "corrected for
 * ambient pressure", motor or no motor — while the kernel's own gate is
 * `getThrust(t) > 0`, so an unmotorised stage bought exactly nothing
 * (2026-09-08, review). Common shape: a two-stage RASAero import whose booster
 * motor is not in the database.
 */
describe('motorisedStagesWithNozzle', () => {
  const staged = (): RocketTree => ({
    name: 'Two stage',
    components: [
      {
        type: 'stage', id: 'sus', name: 'Sustainer', nozzleExitDiameter: 0.0215,
        children: [{
          type: 'bodytube', id: 'bt0', length: 0.4,
          children: [{ type: 'innertube', id: 'ms', length: 0.2 } as ComponentNode],
        } as ComponentNode],
      } as ComponentNode,
      {
        type: 'stage', id: 'boo', name: 'Booster', nozzleExitDiameter: 0.0846,
        children: [{
          type: 'bodytube', id: 'bt1', length: 0.6,
          children: [{ type: 'innertube', id: 'mb', length: 0.4 } as ComponentNode],
        } as ComponentNode],
      } as ComponentNode,
    ],
  });
  const lit = { ignition: { event: 'automatic' } };

  it('names only the stages that actually carried a motor', () => {
    expect(motorisedStagesWithNozzle(staged(), [['ms', lit]]).map((s) => s.name))
      .toEqual(['Sustainer']);
    expect(motorisedStagesWithNozzle(staged(), [['ms', lit], ['mb', lit]]).map((s) => s.name))
      .toEqual(['Sustainer', 'Booster']);
    expect(motorisedStagesWithNozzle(staged(), [])).toEqual([]);
  });

  it('a motor set to never ignite is not a motor that burns', () => {
    expect(motorisedStagesWithNozzle(staged(), [['ms', lit], ['mb', { ignition: { event: 'never' } }]])
      .map((s) => s.name)).toEqual(['Sustainer']);
  });

  it('a stale record whose mount the tree no longer has names nothing', () => {
    expect(motorisedStagesWithNozzle(staged(), [['gone', lit]])).toEqual([]);
  });

  it('a motorised stage with no nozzle is still not named', () => {
    const t = staged();
    delete t.components[0]!['nozzleExitDiameter'];
    expect(motorisedStagesWithNozzle(t, [['ms', lit], ['mb', lit]]).map((s) => s.name))
      .toEqual(['Booster']);
  });

  /**
   * `ParallelStage extends AxialStage`, and `RocketComponent.getStage()`
   * returns the nearest one — so everything inside a strap-on belongs to the
   * strap-on as far as pressure thrust and power-on base drag go. The app's
   * own grouping deliberately claims it for the host airframe (the ignition
   * default and the branch report both want that); anything joining against
   * the kernel must use this one instead (2026-09-21).
   */
  it('kernelStageIdByNode stops at a parallel stage where stageIdByNode does not', () => {
    const t: RocketTree = {
      name: 'Strap-on',
      components: [{
        type: 'stage', id: 'sus', name: 'Sustainer', nozzleExitDiameter: 0.05,
        children: [{
          type: 'bodytube', id: 'bt', length: 0.5,
          children: [
            { type: 'innertube', id: 'core', length: 0.2 } as ComponentNode,
            {
              type: 'parallelstage', id: 'pod', name: 'Strap-on', instanceCount: 2,
              children: [{
                type: 'bodytube', id: 'pod-bt', length: 0.3,
                children: [{ type: 'innertube', id: 'strap', length: 0.2 } as ComponentNode],
              } as ComponentNode],
            } as ComponentNode,
          ],
        } as ComponentNode],
      } as ComponentNode],
    };
    expect(stageIdByNode(t).get('strap')).toBe('sus');
    expect(kernelStageIdByNode(t).get('strap')).toBe('pod');
    // The core is unaffected by either rule.
    expect(kernelStageIdByNode(t).get('core')).toBe('sus');
    // And a strap-on motor alone does not make the CORE stage's nozzle live.
    expect(motorisedStagesWithNozzle(t, [['strap', lit]])).toEqual([]);
    expect(motorisedStagesWithNozzle(t, [['core', lit]]).map((s) => s.name)).toEqual(['Sustainer']);
  });

  it('stageIdByNode joins by ID, so a non-normalized top level cannot shift the answer', () => {
    // `stages()` filters to type 'stage' while `stageIndexOf` does not, so an
    // extra top-level node moves one index space and not the other. Ids do not
    // move.
    const t = staged();
    t.components.unshift({ type: 'masscomponent', id: 'ballast' } as ComponentNode);
    expect(stageIdByNode(t).get('mb')).toBe('boo');
    expect(motorisedStagesWithNozzle(t, [['mb', lit]]).map((s) => s.name)).toEqual(['Booster']);
  });
});

/**
 * The predicate the Quick Picks now hang on (2026-09-21) and the share-link
 * loader has always hung on — and which had no test at all. It compares
 * stringified JSON, so it is key-order sensitive; the round trip below is the
 * part that matters, because the symptom of getting it wrong is quiet: the
 * picks vanish after a reload for a user who touched nothing.
 */
describe('isPristineDefault', () => {
  it('is true for a fresh default tree', () => {
    expect(isPristineDefault(defaultTree())).toBe(true);
  });

  it('survives a JSON round trip and normalizeTree, the way a restored session does', () => {
    const restored = normalizeTree(JSON.parse(JSON.stringify(defaultTree())) as RocketTree);
    expect(isPristineDefault(restored)).toBe(true);
  });

  it('is false once the rocket is renamed', () => {
    expect(isPristineDefault({ ...defaultTree(), name: 'Monster Mamba' })).toBe(false);
  });

  it('is false once a component changes', () => {
    const t = defaultTree();
    const tube = t.components[0]!.children!.find((c) => c.type === 'bodytube')!;
    tube['length'] = (tube['length'] as number) + 0.01;
    expect(isPristineDefault(t)).toBe(false);
  });

  it('is false once a component is added', () => {
    const t = defaultTree();
    t.components[0]!.children!.push({ type: 'masscomponent', id: 'x' } as ComponentNode);
    expect(isPristineDefault(t)).toBe(false);
  });
});

/**
 * The flown coefficient, resolved rather than left blank (2026-09-21). An
 * untyped canopy flies the kernel's automatic 0.80 — `ComponentFactory` calls
 * `setCD` only for a finite `cd`, so an absent key IS the automatic path — and
 * the report printed a dash for it while the landing verdict rested on it.
 */
describe('flownRecoveryDevices resolves the automatic parachute Cd', () => {
  const chute = (extra: Record<string, unknown> = {}, type = 'parachute'): RocketTree => ({
    name: 'r',
    components: [{
      type: 'stage', id: 's1',
      children: [{
        type: 'bodytube', id: 'b1', length: 0.3, outerRadius: 0.02,
        children: [{ type, id: 'p1', name: 'Main', diameter: 0.6, ...extra } as ComponentNode],
      } as ComponentNode],
    } as ComponentNode],
  } as RocketTree);

  it('reports 0.80, flagged automatic, when no Cd is typed', () => {
    const [d] = flownRecoveryDevices(engineTree(chute()));
    expect(d).toMatchObject({ name: 'Main', cd: 0.8, cdAutomatic: true });
  });

  it('leaves a typed coefficient alone and does not call it automatic', () => {
    const d = flownRecoveryDevices(engineTree(chute({ cd: 2.2 })))[0]!;
    expect(d.cd).toBe(2.2);
    expect(d.cdAutomatic).toBe(false);
  });

  it('scales the automatic value by a vent, and still says it was automatic', () => {
    const d = flownRecoveryDevices(engineTree(chute({ spillHoleDiameter: 0.12192 })))[0]!;
    // 0.8 * (1 - (0.12192/0.6)^2)
    expect(d.cd).toBeCloseTo(0.8 * (1 - (0.12192 / 0.6) ** 2), 12);
    expect(d.cdNominal).toBe(0.8);
    expect(d.cdAutomatic).toBe(true);
  });

  it('RECOV-DIAM reports the diameter the kernel flies a chute stating none at', () => {
    // ComponentFactory's dbl(node, "diameter", …): an absent or non-finite one
    // flies the kernel default, so the report carries that, not null.
    const flown = kernelDefault('parachute', 'diameter')!;
    expect(flown).toBeGreaterThan(0);
    expect(flownRecoveryDevices(engineTree(chute({ diameter: undefined })))[0]!.diameter).toBe(flown);
    expect(flownRecoveryDevices(engineTree(chute({ diameter: NaN })))[0]!.diameter).toBe(flown);
    // A stated one is what flies; a STREAMER has no diameter at all.
    expect(flownRecoveryDevices(engineTree(chute()))[0]!.diameter).toBe(0.6);
    expect(flownRecoveryDevices(engineTree(chute({ diameter: undefined }, 'streamer')))[0]!.diameter).toBeNull();
  });

  it('S4a-b6 reports an automatic streamer Cd computed from the strip and material', () => {
    const d = flownRecoveryDevices(engineTree(chute({}, 'streamer')))[0]!;
    expect(d.cd).toBeCloseTo(0.089, 3);
    expect(d.cdNominal).toBe(d.cd);
    expect(d.cdAutomatic).toBe(true);
    const typed = flownRecoveryDevices(engineTree(chute({ cd: 0.3 }, 'streamer')))[0]!;
    expect(typed).toMatchObject({ cd: 0.3, cdNominal: 0.3, cdAutomatic: false });
  });

  it('never writes the automatic value INTO the engine tree', () => {
    // Writing it would call setCD and turn cdAutomatic off in the kernel,
    // which is the same number today and a silently pinned one tomorrow.
    const eng = engineTree(chute());
    const node = findNode(eng, 'p1')!;
    expect(node['cd']).toBeUndefined();
  });
});

/**
 * Duplicating a STAGE used to call the copy "Sustainer (copy)" and drop it in
 * the booster slot (Eric, 18 September item 17) — the one node type whose name
 * is structural getting the one suffix that describes its origin instead of
 * its position. Neither `duplicateNode` nor `addStage` had any coverage at all
 * before this block.
 */
describe('duplicating a stage names it for where it lands', () => {
  const stacked = (...names: string[]): RocketTree => ({
    name: 'Stack',
    components: names.map((n, i) => ({
      type: 'stage', id: `s${i}`, name: n, children: [],
    } as unknown as ComponentNode)),
  } as RocketTree);
  const namesOf = (t: RocketTree) => t.components.map((c) => c.name);

  it('gives the positional name, and renumbers the stages below it', () => {
    const out = duplicateNode(stacked('Sustainer', 'Booster'), 's0');
    expect(namesOf(out.tree)).toEqual(['Sustainer', 'Booster', 'Booster 2']);
  });

  it('numbers a copy of the LAST stage as the next in the sequence', () => {
    const out = duplicateNode(stacked('Sustainer', 'Booster'), 's1');
    expect(namesOf(out.tree)).toEqual(['Sustainer', 'Booster', 'Booster 2']);
  });

  it('keeps going past Booster 2', () => {
    const out = duplicateNode(stacked('Sustainer', 'Booster', 'Booster 2'), 's1');
    expect(namesOf(out.tree)).toEqual(['Sustainer', 'Booster', 'Booster 2', 'Booster 3']);
  });

  it('leaves a stage YOU named alone — it gets "(copy)" like any other part', () => {
    const out = duplicateNode(stacked('Upper', 'Booster'), 's0');
    expect(namesOf(out.tree)).toEqual(['Upper', 'Upper (copy)', 'Booster']);
  });

  it('never renames a stage the user named, even while renumbering', () => {
    const out = duplicateNode(stacked('Sustainer', 'Kicker'), 's0');
    expect(namesOf(out.tree)).toEqual(['Sustainer', 'Booster', 'Kicker']);
  });

  it('still suffixes an ordinary part with (copy)', () => {
    const t: RocketTree = {
      name: 'r',
      components: [{
        type: 'stage', id: 's0', name: 'Sustainer',
        children: [{ type: 'bodytube', id: 'b1', name: 'Airframe', length: 0.3 } as ComponentNode],
      } as unknown as ComponentNode],
    } as RocketTree;
    const out = duplicateNode(t, 'b1');
    expect(out.tree.components[0]!.children!.map((c) => c.name))
      .toEqual(['Airframe', 'Airframe (copy)']);
  });

  it('is the same rule Add stage uses', () => {
    expect(stageDefaultName(0)).toBe('Sustainer');
    expect(stageDefaultName(1)).toBe('Booster');
    expect(stageDefaultName(2)).toBe('Booster 2');
    // addStage must go on giving the same names it always did.
    let t = stacked('Sustainer');
    t = addStage(t).tree;
    t = addStage(t).tree;
    expect(namesOf(t)).toEqual(['Sustainer', 'Booster', 'Booster 2']);
  });
});

/**
 * "APPLY TO ALL" (App.tsx, the property panel's onPatchAll) had no test of any
 * kind until audit 2026-09-30, which found it throwing on a node typed
 * `constructor`: FIELDS was a plain object literal, so `FIELDS['constructor']`
 * was Object's constructor FUNCTION — `?.` does not guard a function — and
 * `.some` threw out of the click handler instead of skipping the node. A
 * corrupt or hand-edited autosave restores such a node (the bridge refuses to
 * build it, but the design and its panel stay up).
 */
describe('updateAllNodes — "Apply to all"', () => {
  const tree = (extra: ComponentNode[] = []): RocketTree => ({
    name: 'R',
    components: [{ id: 's1', type: 'stage', children: [
      { id: 'n', type: 'nosecone', length: 0.1, aftRadius: 0.02, finish: 'normal' },
      { id: 'b', type: 'bodytube', length: 0.3, outerRadius: 0.02, finish: 'normal', children: [
        { id: 'p', type: 'parachute', diameter: 0.5 },
        ...extra,
      ] },
    ] }],
  } as unknown as RocketTree);
  const hasField = (type: string, key: string) => FIELDS[type as keyof typeof FIELDS]?.some((f) => f.key === key);

  it('patches every part whose type has every patched field, and leaves the rest', () => {
    const before = tree();
    const after = updateAllNodes(before, { finish: 'polished' } as Partial<ComponentNode>);
    for (const id of ['n', 'b', 'p']) {
      const node = findNode(after, id)!;
      expect(node['finish'], id).toBe(hasField(node.type, 'finish') ? 'polished' : findNode(before, id)!['finish']);
    }
    // The parachute has no finish field: it is not given one.
    expect(hasField('parachute', 'finish')).toBe(false);
    expect(findNode(after, 'p')!['finish']).toBeUndefined();
    // Pure: the tree it was handed is untouched.
    expect(findNode(before, 'n')!['finish']).toBe('normal');
  });

  it('skips a node whose type the schema does not know — even one named after Object.prototype', () => {
    for (const type of ['constructor', 'toString', 'hasOwnProperty', '__proto__', 'not-a-part']) {
      const odd = { id: 'x', type, finish: 'normal' } as unknown as ComponentNode;
      let after: RocketTree | undefined;
      expect(() => { after = updateAllNodes(tree([odd]), { finish: 'polished' } as Partial<ComponentNode>); }, type)
        .not.toThrow();
      expect(findNode(after!, 'x')!['finish'], type).toBe('normal');
      expect(findNode(after!, 'n')!['finish'], type).toBe('polished');
    }
  });

  it('inheritDefaults reads the same table, and a part it does not know inherits nothing', () => {
    const src = { id: 's', type: 'bodytube', density: 1200, materialName: 'G10', finish: 'smooth' } as unknown as ComponentNode;
    const odd = { id: 'x', type: 'constructor' } as unknown as ComponentNode;
    expect(() => inheritDefaults(odd, null, src)).not.toThrow();
    expect(inheritDefaults(odd, null, src)).toEqual(odd);
  });
});

describe('stagesWithRecoveryDevice (K3)', () => {
  it('names each stage, serial or strap-on, that carries a parachute or streamer', () => {
    const tree = {
      name: 'R', components: [
        { type: 'stage', id: 's1', name: 'Sustainer', children: [
          { type: 'bodytube', id: 'b1', children: [{ type: 'parachute', id: 'p1', name: 'Main' }] },
        ] },
        { type: 'stage', id: 's2', name: 'Booster', children: [
          { type: 'bodytube', id: 'b2', children: [
            { type: 'parallelstage', id: 'ps', name: 'Strap-on', children: [
              { type: 'bodytube', id: 'b3', children: [{ type: 'streamer', id: 'st', name: 'S' }] },
            ] },
          ] },
        ] },
      ],
    } as unknown as RocketTree;
    expect(stagesWithRecoveryDevice(tree)).toEqual(['Sustainer', 'Strap-on']);
  });
});

describe('stagesWithRecoveryDevice — names shared or missing', () => {
  it('reports a shared name only when every stage under it carries a device, and skips unnamed stages', () => {
    const tree = {
      name: 'R', components: [
        { type: 'stage', id: 's1', name: 'Sustainer', children: [
          { type: 'bodytube', id: 'b1', children: [
            { type: 'parallelstage', id: 'pa', name: 'Booster', children: [
              { type: 'bodytube', id: 'ba', children: [{ type: 'parachute', id: 'pc', name: 'C' }] }] },
            { type: 'parallelstage', id: 'pb', name: 'Booster', children: [{ type: 'bodytube', id: 'bb' }] },
          ] },
        ] },
        { type: 'stage', id: 's2', children: [
          { type: 'bodytube', id: 'b2', children: [{ type: 'streamer', id: 'st', name: 'S' }] }] },
      ],
    } as unknown as RocketTree;
    expect(stagesWithRecoveryDevice(tree)).toEqual([]);
  });
});

/**
 * EVERY LABEL NAMING A MOUNT (board Tier 2, v0.148): an emptied Name box stores
 * '', which `?? 'Motor mount'` let through, so the card, the delay boxes and the
 * launch report's delays table went blank. One helper, trim-aware.
 */
/** `t` with `f` applied to every node. */
const mapNodes = (t: RocketTree, f: (n: ComponentNode) => ComponentNode): RocketTree => {
  const walk = (ns: ComponentNode[]): ComponentNode[] => ns.map((n) => f(n.children ? { ...n, children: walk(n.children) } : n));
  return { ...t, components: walk(t.components) };
};

describe('mountName', () => {
  const mount = (name?: unknown) => ({ type: 'innertube', id: 'm', ...(name !== undefined ? { name } : {}) }) as ComponentNode;
  it('is the mount’s own name, or "Motor mount" for none, an emptied one or spaces', () => {
    expect(mountName(mount('Core MMT'))).toBe('Core MMT');
    for (const blank of [undefined, '', '   ']) expect(mountName(mount(blank)), JSON.stringify(blank)).toBe('Motor mount');
  });
  it('says what the caller asks for a mount the tree no longer has', () => {
    expect(mountName(null, 'a removed mount')).toBe('a removed mount');
    expect(mountName(undefined)).toBe('Motor mount');
    expect(mountName(mount(''), 'a removed mount')).toBe('Motor mount');
  });
  it('names a split cluster’s groups after it, blank or not', () => {
    const t = defaultTree();
    const mmt = motorMounts(t)[0]!;
    const blank = mapNodes(t, (n) => (n.id === mmt.id ? { ...n, name: '', cluster: '4-ring' } as ComponentNode : n));
    expect(motorMounts(splitClusterTree(blank, mmt.id!)!.tree).map((m) => m.name))
      .toEqual(['Motor mount (pair A)', 'Motor mount (pair B)']);
  });
});

describe('mountsTie', () => {
  it('is true only for two in-tree mounts of one stage and rank', () => {
    const t = defaultTree();
    const body = t.components[0]!.children!.find((n) => n.type === 'bodytube')!;
    const mmt = motorMounts(t)[0]!.id!;
    const two = mapNodes(t, (n) => (n.id === body.id ? { ...n, children: [...(n.children ?? []),
      { type: 'innertube', id: 'b', motorMount: true, length: 0.07, outerRadius: 0.0095, thickness: 0.0003 } as ComponentNode] } : n));
    expect(mountsTie(two, mmt, 'b')).toBe(true);
    expect(mountsTie(two, mmt, 'gone')).toBe(false);
    // A booster's mount, and a pod set's in the same stage, rank below: no tie.
    const { tree: staged, newId } = addStage(two);
    const withBooster = mapNodes(staged, (n) => (n.id === newId ? { ...n, children: [{
      type: 'bodytube', id: 'bt2', length: 0.2, outerRadius: 0.0125, thickness: 0.0005, children: [
        { type: 'innertube', id: 'm2', motorMount: true, length: 0.07, outerRadius: 0.0095, thickness: 0.0003 }],
    } as ComponentNode] } : n.id === body.id ? { ...n, children: [...(n.children ?? []), {
      type: 'podset', id: 'pods', instanceCount: 2, children: [{ type: 'bodytube', id: 'pbt', length: 0.1, outerRadius: 0.01,
        thickness: 0.0005, children: [{ type: 'innertube', id: 'pm', motorMount: true, length: 0.07, outerRadius: 0.0095, thickness: 0.0003 }] }],
    } as ComponentNode] } : n));
    expect(mountsTie(withBooster, mmt, 'b')).toBe(true);
    expect(mountsTie(withBooster, mmt, 'm2')).toBe(false);
    expect(mountsTie(withBooster, mmt, 'pm')).toBe(false);
  });
});
