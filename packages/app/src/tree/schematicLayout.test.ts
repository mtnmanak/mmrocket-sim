import { describe, expect, it } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { layoutSchematic, schematicFrame, type SchematicFrameOptions } from './schematicLayout.js';
import { outerProfile, profileRadius } from './shapeProfile.js';
import { updateNode } from './treeModel.js';

/**
 * The side view's layout as DATA (audit 2026-09-22). Until the extraction the
 * only way to test a drawn coordinate was to render the component and parse it
 * back out of an SVG attribute; these read it straight off the shapes. What
 * the drawing looks like is pinned in TreeSchematic.golden.test.tsx — these
 * pin the properties the drag preview and the renderer depend on.
 */

const R = 0.012;
const rocket = (children: Record<string, unknown>[]): RocketTree => ({
  name: 'Rocket',
  components: [{
    id: 's1', type: 'stage',
    children: [
      { id: 'n1', type: 'nosecone', shape: 'ogive', length: 0.1, aftRadius: R },
      { id: 'b1', type: 'bodytube', length: 0.3, outerRadius: R, children },
    ],
  }],
} as unknown as RocketTree);

const FRAME: SchematicFrameOptions = {
  cw: 640, chPx: 480, maxHeight: 480, rulers: true, rollW: 26, rollBar: 0, lanes: true, topReserve: 0,
};
const lay = (tree: RocketTree, roll = 0) => {
  const f = schematicFrame(tree, FRAME);
  return { f, l: layoutSchematic(tree, { scale: f.scale, cy: f.cy, x0: f.x0, roll, idPrefix: 't' }) };
};

it.each([5_001, 140_001])('omits a retained %i-point fin from both the side frame and rolled layout', length => {
  const points = [[0, 0], ...Array.from({ length: length - 2 }, (_, i) => [0.01 + i / length * 0.05, 0.4]), [0.08, 0]];
  const tree = rocket([{ id: 'oversized', type: 'freeformfinset', points }]);
  expect.soft(schematicFrame(tree, FRAME)).toEqual(schematicFrame(rocket([]), FRAME));
  const layout = layoutSchematic(tree, { scale: 1000, cy: 100, x0: 0, roll: 0.4, idPrefix: 't' });
  expect(layout.extents.has('oversized')).toBe(false);
  expect(layout.shapes.some(s => s.key.startsWith('oversized:'))).toBe(false);
  expect(points).toHaveLength(length);
});

it('S4a-2 omits zero-radius tube fins from the rolled side view', () => {
  const tubes = { id: 'tf', type: 'tubefinset', outerRadius: 0, length: 0.05, finCount: 6 };
  const { l } = lay(rocket([tubes]), 0.4);
  expect(l.shapes.filter(s => s.key.startsWith('tf:'))).toEqual([]);
  expect(l.extents.has('tf')).toBe(false);
  // Positive tubes in the same wire mode really do produce tubes and axes.
  const visible = lay(rocket([{ ...tubes, outerRadius: 0.005 }]), 0.4).l;
  expect(visible.shapes.some(s => s.key.startsWith('tf:tube'))).toBe(true);
  expect(visible.shapes.some(s => s.key.startsWith('tf:axis'))).toBe(true);
});

const busy = rocket([
  { id: 'f1', type: 'trapezoidfinset', finCount: 3, rootChord: 0.05, tipChord: 0.03, sweep: 0.02,
    height: 0.03, tabHeight: 0.004, tabLength: 0.03, position: { method: 'bottom', offset: 0 } },
  { id: 'mt', type: 'innertube', length: 0.08, outerRadius: 0.004, cluster: '3-ring',
    position: { method: 'bottom', offset: 0 } },
  { id: 'rb', type: 'railbutton', outerDiameter: 0.01, instanceCount: 2, instanceSeparation: 0.1,
    position: { method: 'top', offset: 0.05 } },
  { id: 'p1', type: 'podset', instanceCount: 2, radiusOffset: 0.02,
    children: [{ id: 'pb', type: 'bodytube', length: 0.1, outerRadius: 0.006,
      children: [{ id: 'pf', type: 'trapezoidfinset', finCount: 3, rootChord: 0.02, height: 0.01 }] }] },
]);

describe('motor label fit', () => {
  it.each([
    ['F115SN-8', 59.9, false],
    ['F115SN-8', 60, true],
    ['F115SN-8', 60.1, true],
    ['BB-54-2550-P', 60.1, false],
    ['BB-54-2550-P', 87.9, false],
    ['BB-54-2550-P', 88.1, true],
    // The width fits at 32.1 px, but the 0.029 m case is then only 9.3 px
    // tall: under the 12 px (font 10 + 2) height gate the label is not drawn,
    // because a white label spilling off the case fails contrast on the stage.
    ['C6-5', 32.1, false],
    // 41.4 px long → 12.0 px tall: both gates clear.
    ['C6-5', 41.4, true],
  ])('fits %s in a %s px case: %s', (label, caseWidth, fits) => {
    const shapes = layoutSchematic(rocket([]), {
      scale: caseWidth / 0.1, cy: 100, x0: 10, roll: 0, idPrefix: 't',
      motors: { b1: { length: 0.1, diameter: 0.029, label } },
    }).shapes;
    const motor = shapes.find(s => s.key === 'b1:motor')!;
    expect(motor.attrs['width']).toBeCloseTo(caseWidth, 9);
    const text = shapes.find(s => s.key === 'b1:motor-label');
    expect(Boolean(text)).toBe(fits);
    if (fits) {
      expect(text?.text).toBe(label);
      expect(text?.attrs['fontSize']).toBe('10');
    }
  });

  // Nose-up the motor label turns with the drawing and runs along the case
  // (no counter-rotation), so the case length is still its room.
  it.each([
    ['F115SN-8', 0.124, 600, true],
    ['F115SN-8', 0.124, 480, false],
    ['C6-5', 0.07, 400, false],
    ['C6-5', 0.07, 500, true],
  ])('nose-up: %s on a %s m case at %s px/m fits: %s', (label, length, scale, fits) => {
    const shapes = layoutSchematic(rocket([]), {
      scale, cy: 100, x0: 10, roll: 0, idPrefix: 't', vertical: true,
      motors: { b1: { length, diameter: 0.029, label } },
    }).shapes;
    const text = shapes.find(s => s.key === 'b1:motor-label');
    expect(Boolean(text)).toBe(fits);
    if (text) expect(text.attrs['transform']).toBeUndefined();
  });
});

describe('keys are identities', () => {
  it('every shape has a distinct key', () => {
    for (const roll of [0, 0.7]) {
      const keys = lay(busy, roll).l.shapes.map((s) => s.key);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it('a part drawn once per pod instance is keyed per instance', () => {
    const keys = lay(busy).l.shapes.map((s) => s.key);
    expect(keys).toContain('p1#0/pb:body');
    expect(keys).toContain('p1#1/pb:body');
  });

  it('moving a part moves its shapes and renames nothing', () => {
    // The drag preview re-lays the design out on every move, so a move must
    // rename nothing and redraw nothing but the part. (A move adds and removes
    // no shape, so a list-position key would pass this too — the case after
    // it is the one that tells an identity key from a counter.)
    const before = lay(busy).l;
    const moved = updateNode(busy, 'f1', { position: { method: 'bottom', offset: -0.04 } });
    const after = lay(moved).l;
    expect(after.shapes.map((s) => s.key)).toEqual(before.shapes.map((s) => s.key));
    const fin = (l: typeof before) => l.shapes.find((s) => s.key === 'f1:fin0')!;
    const xs = (pts: unknown) => String(pts).split(' ').map((p) => Number(p.split(',')[0]));
    const { f } = lay(busy);
    const dx = xs(fin(after).attrs['points'])[0]! - xs(fin(before).attrs['points'])[0]!;
    expect(dx).toBeCloseTo(-0.04 * f.scale, 9);
    // …and nothing else moved.
    const others = (l: typeof before) => l.shapes.filter((s) => !s.key.startsWith('f1:'))
      .map((s) => JSON.stringify(s.attrs));
    expect(others(after)).toEqual(others(before));
  });

  it('a shape that appears ahead of a part renames nothing drawn after it', () => {
    // A motor loaded into b1 draws its case right after the tube — ahead of
    // the tube's fins, inner tubes and lugs. The counter the old render body
    // keyed with renumbered every one of those, and React remounted them all.
    const f = schematicFrame(busy, FRAME);
    const at = (motors?: Record<string, { length: number; diameter: number; label?: string }>) =>
      layoutSchematic(busy, { scale: f.scale, cy: f.cy, x0: f.x0, roll: 0, idPrefix: 't', motors }).shapes;
    const plain = at();
    const loaded = at({ b1: { length: 0.07, diameter: 0.018, label: 'F42' } });
    const added = loaded.filter((s) => !plain.some((p) => p.key === s.key)).map((s) => s.key);
    expect(added.length).toBeGreaterThan(0);
    for (const k of added) expect(k).toMatch(/^b1:motor/);
    const idx = (k: string) => loaded.findIndex((s) => s.key === k);
    expect(idx(added[0]!)).toBeLessThan(idx('f1:fin0'));
    // Every shape already drawn keeps its key AND what that key draws.
    const byKey = new Map(loaded.map((s) => [s.key, s]));
    for (const s of plain) {
      expect(JSON.stringify(byKey.get(s.key)?.attrs), s.key).toBe(JSON.stringify(s.attrs));
    }
  });

  it('a duplicated id still gets distinct keys', () => {
    const twin = rocket([
      { id: 'd', type: 'launchlug', length: 0.03, outerRadius: 0.002, position: { method: 'top', offset: 0 } },
      { id: 'd', type: 'launchlug', length: 0.03, outerRadius: 0.002, position: { method: 'top', offset: 0.1 } },
    ]);
    const keys = lay(twin).l.shapes.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

/**
 * A fin on a transition is drawn ON the transition (audit 2026-09-30): rooted
 * at the profile's radius at its leading edge (FinSet.getFinFront), with both
 * root corners on the body and the root following the profile between them —
 * not at max(fore, aft) radius along the whole chord.
 */
describe('a freeform fin on a transition sits on the transition', () => {
  const RF = 0.027, RA = 0.019, TL = 0.08;
  const boatTail = (shape: string): RocketTree => ({
    name: 'Rocket',
    components: [{
      id: 's1', type: 'stage',
      children: [
        { id: 'n1', type: 'nosecone', shape: 'ogive', length: 0.1, aftRadius: RF },
        { id: 'b1', type: 'bodytube', length: 0.3, outerRadius: RF },
        { id: 't1', type: 'transition', shape, length: TL, foreRadius: RF, aftRadius: RA,
          children: [{ id: 'ff', type: 'freeformfinset', finCount: 1, thickness: 0.003,
            points: [[0, 0], [0.02, 0.04], [0.05, 0.04], [0.06, 0]],
            position: { method: 'bottom', offset: 0 } }] },
      ],
    }],
  } as unknown as RocketTree);
  const surface = (shape: string, x: number): number =>
    outerProfile(shape, undefined, TL, RF, RA, 1, [x]).find((p) => Math.abs(p[0] - x) < 1e-12)![1];
  /** The fin's polygon at rest, as [x, y] in layout px; and the frame it was laid out in. */
  const finAt = (shape: string) => {
    const { f, l } = lay(boatTail(shape));
    const fin = l.shapes.find((s) => s.key === 'ff:fin0')!;
    const pts = String(fin.attrs['points']).split(' ').map((p) => p.split(',').map(Number) as [number, number]);
    return { f, pts };
  };
  /** The innermost drawn point at layout x (the root), as a radius in metres. */
  const rootRadius = (f: ReturnType<typeof finAt>['f'], pts: [number, number][], xM: number): number => {
    const px = f.x0 + xM * f.scale;
    const ys = pts.filter(([x]) => Math.abs(x - px) < 1e-6).map(([, y]) => y);
    expect(ys.length).toBeGreaterThan(0);
    return (f.cy - Math.max(...ys)) / f.scale;
  };

  it('both root corners sit on the boat tail, at its radius at each edge', () => {
    const { f, pts } = finAt('conical');
    // Leading edge 0.42 m from the tip, 20 mm into the boat tail: 25.0 mm.
    // The old drawing put the whole root at the 27.0 mm fore radius.
    expect(rootRadius(f, pts, 0.42)).toBeCloseTo(surface('conical', 0.02), 9);
    expect(rootRadius(f, pts, 0.48)).toBeCloseTo(surface('conical', 0.08), 9);
  });

  it('on a curved boat tail the root follows the profile between the corners', () => {
    const { f, pts } = finAt('ogive');
    expect(rootRadius(f, pts, 0.42)).toBeCloseTo(surface('ogive', 0.02), 9);
    expect(rootRadius(f, pts, 0.48)).toBeCloseTo(surface('ogive', 0.08), 9);
    const onProfile = pts.filter(([x, y]) => {
      const xm = (x - f.x0) / f.scale;
      return xm > 0.42 + 1e-9 && xm < 0.48 - 1e-9
        && Math.abs((f.cy - y) / f.scale - surface('ogive', xm - 0.4)) < 1e-9;
    });
    expect(onProfile.length).toBeGreaterThanOrEqual(10);
  });

  it('on a flare, a lower fin that clears the thin end is still drawn', () => {
    // 12.5 -> 25 mm. The two lower fins of a three-fin set project their tips
    // to (12.5 + 30) * 0.5 = 21.25 mm: inside the 25 mm aft end, outside the
    // body under the tip (18.0 mm at 35 mm aft). Measured against the
    // largest radius under the fin alone, both vanished.
    const flare = {
      name: 'Rocket',
      components: [{
        id: 's1', type: 'stage',
        children: [
          { id: 'n1', type: 'nosecone', shape: 'ogive', length: 0.1, aftRadius: 0.0125 },
          { id: 't1', type: 'transition', shape: 'conical', length: TL, foreRadius: 0.0125, aftRadius: 0.025,
            children: [{ id: 'ff', type: 'freeformfinset', finCount: 3, thickness: 0.003,
              points: [[0, 0], [0.035, 0.03], [0.07, 0.03], [0.075, 0]],
              position: { method: 'top', offset: 0 } }] },
          { id: 'b1', type: 'bodytube', length: 0.3, outerRadius: 0.025 },
        ],
      }],
    } as unknown as RocketTree;
    const fins = lay(flare).l.shapes.filter((s) => s.key.startsWith('ff:fin'));
    expect(fins.map((s) => s.key).sort()).toEqual(['ff:fin0', 'ff:fin1', 'ff:fin2']);
  });

  it('on a flare, a point the planform keeps inside the body is drawn on its surface', () => {
    // 12.5 -> 25 mm. The third point keeps 4 mm off the root 60 mm in, where
    // the flare has climbed 9.4 mm: the kernel raises it to the surface
    // (FreeformFinSet.clampInteriorPoint). Drawn where it was stored, the near
    // fin dipped into the body there.
    const FORE = 0.0125, AFT = 0.025;
    const flare = {
      name: 'Rocket',
      components: [{
        id: 's1', type: 'stage',
        children: [
          { id: 'n1', type: 'nosecone', shape: 'ogive', length: 0.1, aftRadius: FORE },
          { id: 't1', type: 'transition', shape: 'conical', length: TL, foreRadius: FORE, aftRadius: AFT,
            children: [{ id: 'ff', type: 'freeformfinset', finCount: 1, thickness: 0.003,
              points: [[0, 0], [0.02, 0.03], [0.06, 0.004], [0.075, 0]],
              position: { method: 'top', offset: 0 } }] },
          { id: 'b1', type: 'bodytube', length: 0.3, outerRadius: AFT },
        ],
      }],
    } as unknown as RocketTree;
    const { f, l } = lay(flare);
    const fin = l.shapes.find((s) => s.key === 'ff:fin0')!;
    const pts = String(fin.attrs['points']).split(' ').map((p) => p.split(',').map(Number) as [number, number]);
    const flareR = profileRadius('conical', undefined, TL, FORE, AFT);
    const below = pts.map(([x, y]) => flareR((x - f.x0) / f.scale - 0.1) - (f.cy - y) / f.scale);
    // The low point sat 5.4 mm inside the flare.
    expect(Math.max(...below)).toBeLessThan(1e-9);
    expect(pts.some(([x, y]) => Math.abs((x - f.x0) / f.scale - 0.16) < 1e-9
      && Math.abs((f.cy - y) / f.scale - flareR(0.06)) < 1e-9)).toBe(true);
  });
});

it.each([-0.15, 0.25])('S3a-b4 fits a pod at station offset %s past the core', offset => {
  const { f, l } = lay(rocket([{
    id: 'extending-pod', type: 'podset', radiusOffset: 0.025,
    position: { method: 'top', offset },
    children: [{ id: 'pod-tube', type: 'bodytube', length: 0.2, outerRadius: 0.01 }],
  }]));
  const pod = l.extents.get('pod-tube')!;
  expect(f.axialLen).toBeCloseTo(0.4, 12);
  expect(pod.x0).toBeGreaterThanOrEqual(f.gutX);
  expect(pod.x1).toBeLessThan(f.w);
});

it.each([false, true])('S3a-b4 fits a pod fin overhanging 70 mm aft (nested: %s)', nested => {
  const pod = {
    id: 'fin-pod', type: 'podset', radiusOffset: 0.025,
    position: { method: 'top', offset: 0.25 },
    children: [{ id: 'fin-pod-tube', type: 'bodytube', length: 0.2, outerRadius: 0.01, children: [{
      id: 'pod-fin', type: 'trapezoidfinset', finCount: 1, rootChord: 0.05, tipChord: 0.04, sweep: 0.08, height: 0.01,
    }] }],
  };
  const tree = rocket([nested ? {
    id: 'outer-pod', type: 'podset', radiusOffset: 0.025, position: { method: 'top', offset: 0 },
    children: [{ type: 'bodytube', length: 0.1, outerRadius: 0.01, children: [pod] }],
  } : pod]);
  const { f, l } = lay(tree);
  const fin = l.extents.get('pod-fin')!;
  expect((fin.x1 - l.extents.get('fin-pod-tube')!.x1) / f.scale).toBeCloseTo(0.07, 10);
  expect(fin.x1).toBeLessThan(f.w);
});

it('Dec21:S4b-b3 fits core fin overhang without changing the airframe length', () => {
  const { f, l } = lay(rocket([{
    id: 'core-fin', type: 'trapezoidfinset', finCount: 1, rootChord: 0.1, tipChord: 0.1, sweep: 0.15, height: 0.025,
  }]));
  const fin = l.extents.get('core-fin')!;
  expect(f.axialLen).toBeCloseTo(0.4, 10);
  expect((fin.x1 - l.extents.get('b1')!.x1) / f.scale).toBeCloseTo(0.15, 10);
  expect(fin.x1).toBeLessThan(f.w);
});

it('Dec21:S4b-b3 fits an exposed core shoulder without counting it in the airframe length', () => {
  const tree: RocketTree = { components: [{ type: 'transition', id: 'tail', length: 0.15,
    foreRadius: 0.025, aftRadius: 0.02, aftShoulderRadius: 0.017, aftShoulderLength: 0.045 }] };
  const { f, l } = lay(tree);
  const { x, width } = l.shapes.find(s => s.key.endsWith(':shoulder-aft'))!.attrs;
  const edge = Number(x) + Number(width);
  expect(f.axialLen).toBeCloseTo(0.15, 10);
  expect((edge - f.x0) / f.scale).toBeCloseTo(0.195, 10);
  expect(edge).toBeLessThan(f.w);
});

it.each(['bodytube', 'innertube'] as const)('S3a-b4 fits a pod motor overhanging 60 mm from a %s', type => {
  const mount = { id: 'pod-mount', type, length: 0.2, outerRadius: 0.009, motorOverhang: 0.06,
    position: { method: 'bottom', offset: 0 } };
  const tree = rocket([{
    id: 'motor-pod', type: 'podset', radiusOffset: 0.025, position: { method: 'top', offset: 0.25 },
    children: [type === 'bodytube' ? mount : { type: 'bodytube', length: 0.2, outerRadius: 0.01, children: [mount] }],
  }]);
  const motors = { 'pod-mount': { length: 0.1, diameter: 0.018 } };
  const options = { ...FRAME, motors };
  const f = schematicFrame(tree, options);
  const l = layoutSchematic(tree, { ...f, roll: 0, idPrefix: 't', motors });
  const { x, width } = l.shapes.find(s => s.tag === 'rect' && s.attrs.fill === 'var(--launch)')!.attrs;
  const motorAft = Number(x) + Number(width);
  expect((motorAft - f.x0) / f.scale).toBeCloseTo(0.1 + 0.25 + 0.2 + 0.06, 10);
  expect(motorAft).toBeLessThan(f.w);
  const hiddenIds = new Set(['motor-pod']);
  expect(schematicFrame(tree, { ...options, hiddenIds })).toEqual(schematicFrame(tree, { ...FRAME, hiddenIds }));
});

it('S3a-b4 a hidden pod leaves the visible core width unchanged', () => {
  const tree = rocket([{
    id: 'hidden-pod', type: 'podset', radiusOffset: 0.4, position: { method: 'top', offset: 0.25 },
    children: [{ type: 'bodytube', length: 0.2, outerRadius: 0.01 }],
  }]);
  const hiddenIds = new Set(['hidden-pod']);
  const frame = schematicFrame(tree, { ...FRAME, hiddenIds });
  const core = layoutSchematic(tree, { ...frame, roll: 0, idPrefix: 'hidden', hiddenIds }).extents.get('b1')!;
  const base = lay(rocket([])).l.extents.get('b1')!;
  expect(core.x1 - core.x0).toBeCloseTo(base.x1 - base.x0, 10);
});

describe('the frame is stable when internal details move', () => {
  it('a moved part leaves the frame exactly as it was', () => {
    const moved = updateNode(busy, 'rb', { position: { method: 'top', offset: 0.22 } });
    expect(schematicFrame(moved, FRAME)).toEqual(schematicFrame(busy, FRAME));
  });

  /**
   * PODS ON PODS (allowed: a pod's body tube takes a pod set like any other).
   * The renderer draws a nested set at its outer pod's offset PLUS its own;
   * the frame measured it from the outer pod's axis alone, so its vertical
   * fit was short and the nested pods were clipped or drawn over the CG/CP
   * callout lanes (audit 2026-09-30).
   */
  it('measures a nested pod set from the core axis, as it is drawn', () => {
    // Core 20 mm. Outer pod: 10 mm tube touching the core, centre at 30 mm.
    // Nested pod: 5 mm tube touching the outer pod, centre 15 mm further out,
    // so its tube reaches 30 + 15 + 5 = 50 mm from the core axis.
    const nested = {
      name: 'Rocket',
      components: [{
        id: 's1', type: 'stage',
        children: [
          { id: 'n1', type: 'nosecone', shape: 'ogive', length: 0.1, aftRadius: 0.02 },
          { id: 'b1', type: 'bodytube', length: 0.3, outerRadius: 0.02, children: [
            { id: 'p1', type: 'podset', instanceCount: 1, radiusOffset: 0, position: { method: 'top', offset: 0 },
              children: [{ id: 'pb', type: 'bodytube', length: 0.2, outerRadius: 0.01, children: [
                { id: 'p2', type: 'podset', instanceCount: 1, radiusOffset: 0, position: { method: 'top', offset: 0 },
                  children: [{ id: 'qb', type: 'bodytube', length: 0.1, outerRadius: 0.005 }] },
              ] }] },
          ] },
        ],
      }],
    } as unknown as RocketTree;
    const { f, l } = lay(nested);
    expect(f.vHalf).toBeCloseTo(0.05, 12);
    // …and the nested tube, drawn straight up at rest, lies inside the frame.
    const tube = l.shapes.find((s) => s.key === 'p1#0/p2#0/qb:body')!;
    expect(Number(tube.attrs['y'])).toBeGreaterThanOrEqual(f.cy - f.vHalf * f.scale - 1e-9);
  });
});

describe('parts, grips and extents', () => {
  const { l } = lay(busy, 0.7);

  it('a child is a grip in its parent\'s frame; the axial chain is not', () => {
    expect(l.grips.get('f1')?.parent.id).toBe('b1');
    expect(l.grips.get('f1')?.pLen).toBe(0.3);
    expect(l.grips.get('pf')?.parent.id).toBe('pb');
    expect(l.grips.has('b1')).toBe(false);
    expect(l.grips.has('n1')).toBe(false);
    const body = l.shapes.find((s) => s.key === 'b1:body')!;
    expect(body.part).toEqual({ id: 'b1', name: 'Body tube', grip: false });
  });

  it('a rolled fin is an outline plus a hit surface that never takes the keyboard', () => {
    const wires = l.shapes.filter((s) => s.part?.id === 'f1' && s.layer === 'wires');
    expect(wires.filter((s) => s.attrs['data-fin'] === 'wire')).toHaveLength(3);
    const hits = wires.filter((s) => 'data-fin-hit' in s.attrs);
    expect(hits).toHaveLength(3);
    expect(hits.every((s) => s.part?.hit === true && s.sel !== true)).toBe(true);
  });

  it('a clustered tube\'s extent is the union of every copy', () => {
    const copies = l.shapes.filter((s) => s.key.startsWith('mt:inner'));
    expect(copies).toHaveLength(3);
    const ys = copies.map((s) => Number(s.attrs['y']));
    const hs = copies.map((s) => Number(s.attrs['height']));
    const ext = l.extents.get('mt')!;
    expect(ext.y0).toBeCloseTo(Math.min(...ys), 9);
    expect(ext.y1).toBeCloseTo(Math.max(...ys.map((y, i) => y + hs[i]!)), 9);
    expect(ext.name).toBe('Inner tube');
  });

  it('decoration belongs to no part', () => {
    const tabs = l.shapes.filter((s) => s.key.startsWith('f1:tab'));
    expect(tabs.length).toBeGreaterThan(0);
    expect(tabs.every((s) => s.part === undefined)).toBe(true);
  });

  it('a part with no id is drawn but cannot be hovered, selected or dragged', () => {
    const anon = rocket([{ type: 'launchlug', length: 0.03, outerRadius: 0.002 } as Partial<ComponentNode>]);
    const { l: a } = lay(anon);
    const lug = a.shapes.find((s) => s.key.includes(':lug0'))!;
    expect(lug.part).toBeUndefined();
    expect(a.grips.size).toBe(0);
  });
});

it('does not fit the frame to a pod shroud the drawing omits for its zero-radius tube (W3I merge review)', () => {
  const pod = (withShroud: boolean) => rocket([{
    id: 'thin-pod', type: 'podset', radiusOffset: 0.025, position: { method: 'top', offset: 0 },
    children: [{ id: 'thin-tube', type: 'bodytube', length: 0.01, outerRadius: 0, children: withShroud ? [{
      id: 'omitted-shroud', type: 'fairing', length: 0.08, width: 0.02, height: 0.01,
      position: { method: 'top', offset: 0.7 },
    }] : [] }],
  }]);
  const without = lay(pod(false));
  const withShroud = lay(pod(true));
  expect(withShroud.l.extents.has('omitted-shroud')).toBe(false);
  expect(withShroud.f.axialLen).toBeCloseTo(without.f.axialLen, 12);
  expect(withShroud.f.scale).toBeCloseTo(without.f.scale, 12);
});

it('S4b-g2 fits the visible body after hiding tall fins and bumps', () => {
  const tree = rocket([
    { id: 'fin', type: 'trapezoidfinset', rootChord: 0.05, height: 0.15 },
    { id: 'bump', type: 'protuberance', length: 0.02, width: 0.01, height: 0.15 },
  ]);
  expect(schematicFrame(tree, FRAME).vHalf).toBeGreaterThan(0.15);
  expect(schematicFrame(tree, { ...FRAME, hiddenIds: new Set(['fin', 'bump']) }).vHalf).toBe(R);
});

it('S4b-g2 excludes a hidden wide body from radial framing and retains its axial station', () => {
  const bodies: RocketTree = { components: [
    { type: 'bodytube', id: 'wide', outerRadius: 0.35, length: 0.1 },
    { type: 'bodytube', id: 'slim', outerRadius: 0.03, length: 0.3 },
  ] };
  const frame = schematicFrame(bodies, { ...FRAME, hiddenIds: new Set(['wide']) });
  expect(frame.vHalf).toBeCloseTo(0.03, 10);
  expect(frame.axialLen).toBeCloseTo(0.4, 10);
});

it.each(['innertube', 'tubecoupler', 'bulkhead'])('S4b-g3 fits a protruding %s beyond the aft end', type => {
  const { f, l } = lay(rocket([{ id: 'mount', type, length: 0.15, outerRadius: 0.01,
    position: { method: 'bottom', offset: 0.08 } }]));
  expect(f.axialLen).toBeCloseTo(0.4);
  expect(l.extents.get('mount')!.x1).toBeLessThan(f.w);
});

it('S4b-b4 fits a nested offset inner tube', () => {
  const tree = rocket([{ id: 'outer', type: 'innertube', length: 0.15, outerRadius: 0.01, radialPosition: 0.03,
    children: [{ id: 'inner', type: 'innertube', length: 0.1, outerRadius: 0.01, radialPosition: 0.02 }] }]);
  expect(schematicFrame(tree, FRAME).vHalf).toBeCloseTo(0.06);
});

it.each([
  { type: 'trapezoidfinset', rootChord: 0.05, tipChord: 0.03, sweep: -0.05, height: 0.04 },
  { type: 'freeformfinset', points: [[0, 0], [-0.05, 0.04], [0.01, 0.04], [0.05, 0]] },
])('S4b-g4 includes the forward-swept blade in the $type hover extent', fin => {
  const { f, l } = lay(rocket([{ ...fin, id: 'swept', position: { method: 'top', offset: 0.10 } }]));
  expect(l.extents.get('swept')!.x0).toBeCloseTo(f.x0 + 0.15 * f.scale);
});
