/**
 * solidMesh invariants: every mesh a slicer will see must be watertight and
 * outward-wound (positive signed volume), and where an analytic volume
 * exists the mesh must hit it — 1% for 96-segment revolves (faceting error
 * is ~0.07%), exact for extrusions (divergence theorem is exact on prisms).
 */
import { describe, expect, it } from 'vitest';
import type { ComponentNode } from '@online-openrocket/engine';
import { flatMount } from './finRoot.js';
import {
  collapseLoop, componentLoop, componentSolid, extrudePolygon, finCutOutline, finPrintShape, isWatertight,
  revolveProfile, solidVolume, type SolidMesh,
} from './solidMesh.js';

const node = (type: string, params: Record<string, unknown>): ComponentNode =>
  ({ type, ...params } as unknown as ComponentNode);

/** Watertight + positive volume, returning the volume for anchors. */
const check = (mesh: SolidMesh): number => {
  expect(isWatertight(mesh)).toBe(true);
  const v = solidVolume(mesh);
  expect(v).toBeGreaterThan(0);
  return v;
};

const relErr = (v: number, expected: number): number => Math.abs(v - expected) / expected;

// async because componentSolid loads the polygon triangulator on demand —
// that dynamic import is what keeps three.js out of the initial bundle.
const solid = async (n: ComponentNode, ctx: Record<string, number> = {}) => {
  const s = await componentSolid(n, ctx);
  expect(s).not.toBeNull();
  return s!;
};

it.each([
  ['nosecone', ''],
  ['transition', 'fore'],
  ['transition', 'aft'],
])('S4b-6 omits a zero-wall %s %s shoulder without leaving coincident edges', async (type, end) => {
  const shoulder = end ? `${end}Shoulder` : 'shoulder';
  const n = node(type, {
    shape: 'conical', length: 0.15, foreRadius: 0.025, aftRadius: 0.027, thickness: 0.002,
    [`${shoulder}Length`]: 0.03, [`${shoulder}Radius`]: 0.023,
    [`${shoulder}Thickness`]: 0, [`${shoulder}Capped`]: true,
  });
  const { mesh } = await solid(n);
  check(mesh);
  const indexByPosition = new Map<string, number>();
  const welded = Uint32Array.from(mesh.triangles, index => {
    const xyz = Array.from(mesh.positions.subarray(3 * index, 3 * index + 3)).join(',');
    if (!indexByPosition.has(xyz)) indexByPosition.set(xyz, index);
    return indexByPosition.get(xyz)!;
  });
  expect(isWatertight({ positions: mesh.positions, triangles: welded })).toBe(true);
  expect(mesh.positions.every((value, i) => i % 3 !== 0 || (value >= 0 && value <= 0.15))).toBe(true);
});

it('S4b-b5 refuses an STL where seated fin lobes share only an extrusion edge', async () => {
  const fin = node('freeformfinset', { thickness: 0.003, crossSection: 'square',
    points: [[0, 0], [0.025, 0.03], [0.05, 0], [0.075, 0.03], [0.1, 0]] });
  const ctx = { finMount: flatMount(0.027, 0.2) };
  expect(await componentSolid(fin, ctx) === null).toBe(true);
  expect(finPrintShape(fin, ctx)).toEqual({ kind: 'refused', reason: 'touching-lobes' });
  // A tab that spans the pinch connects both lobes.
  const tabbed = { ...fin, tabLength: 0.04, tabHeight: 0.005, tabOffsetMethod: 'middle' };
  expect(isWatertight((await componentSolid(tabbed, ctx))!.mesh)).toBe(true);
});

it('S4b-b6 prints the clipped zero-power flare at its kernel fore-face radius', () => {
  const flare = node('transition', { shape: 'power', shapeParameter: 0, length: 0.1,
    foreRadius: 0.015, aftRadius: 0.03, thickness: 0.002 });
  const outerAtFore = componentLoop(flare, {})!.loop.filter(([x]) => x === 0).map(([, r]) => r);
  expect(Math.max(...outerAtFore)).toBe(0.03);
});

describe('revolveProfile', () => {
  it('refuses automatic and stated centered ring bores for unresolved mount layouts', async () => {
    const ring = node('centeringring', { length: 0.003 });
    const ctx = { parentInnerRadius: 0.029, mountOuterRadius: 0.01, mountLayoutUnresolved: true };
    expect(componentLoop(ring, ctx)).toBeNull();
    expect(await componentSolid(ring, ctx)).toBeNull();
    expect(componentLoop({ ...ring, innerRadius: 0.012 }, ctx)).toBeNull();
    expect(await componentSolid({ ...ring, innerRadius: 0.012 }, ctx)).toBeNull();
  });
  it('cuts a stated zero ring ID as a watertight solid disc despite an overlapping mount', async () => {
    const ring = node('centeringring', { outerRadius: 0.04, innerRadius: 0, length: 0.003 });
    const ctx = { mountOuterRadius: 0.01 };
    const loop = componentLoop(ring, ctx)!;
    expect(loop.boreAssumed).not.toBe(true);
    const mesh = (await componentSolid(ring, ctx))!.mesh;
    expect(relErr(check(mesh), Math.PI * 0.04 ** 2 * 0.003)).toBeLessThan(0.01);
  });
  it('annular rectangle profile hits the tube volume within 1%', async () => {
    const v = check(revolveProfile([[0, 0.01], [0, 0.02], [0.1, 0.02], [0.1, 0.01]]));
    expect(relErr(v, Math.PI * (0.02 ** 2 - 0.01 ** 2) * 0.1)).toBeLessThan(0.01);
  });

  it('winding-normalizes: the reversed profile gives the same positive volume', async () => {
    const pts: Array<[number, number]> = [[0, 0.01], [0, 0.02], [0.1, 0.02], [0.1, 0.01]];
    const v1 = check(revolveProfile(pts));
    const v2 = check(revolveProfile(pts.slice().reverse()));
    expect(relErr(v2, v1)).toBeLessThan(1e-12);
  });
});

describe('extrudePolygon', () => {
  it('rectangle volume is exact, either input winding', async () => {
    const rect: Array<[number, number]> = [[0, 0], [0.04, 0], [0.04, 0.02], [0, 0.02]];
    const vCCW = check(await extrudePolygon(rect, 0.003));
    const vCW = check(await extrudePolygon(rect.slice().reverse(), 0.003));
    expect(relErr(vCCW, 0.04 * 0.02 * 0.003)).toBeLessThan(1e-9);
    expect(relErr(vCW, 0.04 * 0.02 * 0.003)).toBeLessThan(1e-9);
  });
});

describe('collapseLoop', () => {
  // Exported for the DXF writer, which has no other dedup on its path — a
  // duplicated vertex there becomes a zero-length POLYLINE segment with no
  // defined edge normal for CAM cutter compensation.
  it('drops consecutive duplicates AND the closing wrap', async () => {
    expect(collapseLoop([[0, 0], [1, 0], [1, 0], [1, 1], [0, 0]]))
      .toEqual([[0, 0], [1, 0], [1, 1]]);
  });

  it('leaves a clean loop untouched and never returns a degenerate edge', async () => {
    const clean: Array<[number, number]> = [[0, 0], [1, 0], [1, 1], [0, 1]];
    expect(collapseLoop(clean)).toEqual(clean);
    const out = collapseLoop([[0, 0], [0, 0], [2, 0], [2, 0], [2, 3], [0, 0]]);
    for (let i = 0; i < out.length; i++) {
      const a = out[i]!;
      const b = out[(i + 1) % out.length]!;
      expect(Math.hypot(b[0] - a[0], b[1] - a[1])).toBeGreaterThan(1e-9);
    }
  });
});

describe('componentSolid: tubes, rings, discs', () => {
  it('S4a-2 declines a zero-radius tube fin rather than printing an automatic tube', async () => {
    expect(await componentSolid(node('tubefinset', { outerRadius: 0, length: 0.05, finCount: 6 }),
      { bodyRadius: 0.027, bodyThickness: 0.002 })).toBeNull();
  });
  it('body tube annulus hits PI*(R^2-r^2)*L within 1%', async () => {
    const v = check((await solid(node('bodytube', { outerRadius: 0.02, thickness: 0.002, length: 0.3 }))).mesh);
    expect(relErr(v, Math.PI * (0.02 ** 2 - 0.018 ** 2) * 0.3)).toBeLessThan(0.01);
  });

  it('wall thicker than radius collapses to a solid rod: PI*R^2*L', async () => {
    const v = check((await solid(node('bodytube', { outerRadius: 0.01, thickness: 0.02, length: 0.1 }))).mesh);
    expect(relErr(v, Math.PI * 0.01 ** 2 * 0.1)).toBeLessThan(0.01);
  });

  it('tube coupler and engine block size from the parent bore', async () => {
    const ctx = { parentInnerRadius: 0.0165 };
    const expected = Math.PI * (0.0165 ** 2 - 0.015 ** 2) * 0.05;
    for (const t of ['tubecoupler', 'engineblock']) {
      const v = check((await solid(node(t, { thickness: 0.0015, length: 0.05 }), ctx)).mesh);
      expect(relErr(v, expected)).toBeLessThan(0.01);
    }
  });

  it('launch lug is its own annulus', async () => {
    const v = check((await solid(node('launchlug', { outerRadius: 0.003, thickness: 0.0007, length: 0.045 }))).mesh);
    expect(relErr(v, Math.PI * (0.003 ** 2 - 0.0023 ** 2) * 0.045)).toBeLessThan(0.01);
  });

  it('centering ring with a real bore', async () => {
    const s = await solid(node('centeringring', { length: 0.003 }), { parentInnerRadius: 0.0165, mountOuterRadius: 0.009 });
    expect(s.label).toBe('Centering ring');
    const v = check(s.mesh);
    expect(relErr(v, Math.PI * (0.0165 ** 2 - 0.009 ** 2) * 0.003)).toBeLessThan(0.01);
  });

  it('centering ring that STATES its bore is cut to it, as the kernel flies it', async () => {
    // Every .ork and .rkt ring that states an ID carries innerRadius, and the
    // kernel flies it (CenteringRing.getInnerRadius: a stated inner radius is
    // not automatic, so the sibling mount is not consulted). Measured: OD 40 /
    // ID 29 mm in a tube with no inner tube printed a 20 mm "assumed bore".
    const ring = node('centeringring', { outerRadius: 0.02, innerRadius: 0.0145, length: 0.003 });
    const ctxs: Record<string, number>[] = [{ parentInnerRadius: 0.0245 }, { parentInnerRadius: 0.0245, mountOuterRadius: 0.009 }];
    for (const ctx of ctxs) {
      const s = await solid(ring, ctx);
      expect(s.label).toBe('Centering ring');
      const v = check(s.mesh);
      expect(relErr(v, Math.PI * (0.02 ** 2 - 0.0145 ** 2) * 0.003)).toBeLessThan(0.01);
    }
  });

  it('centering ring without a mount assumes a bore and says so', async () => {
    const s = await solid(node('centeringring', { length: 0.003 }), { parentInnerRadius: 0.012 });
    expect(s.label).toBe('Centering ring (assumed bore)');
    const v = check(s.mesh);
    expect(relErr(v, Math.PI * (0.012 ** 2 - 0.006 ** 2) * 0.003)).toBeLessThan(0.01);
  });

  it('bulkhead is a solid disc: PI*R^2*L', async () => {
    const v = check((await solid(node('bulkhead', { length: 0.004 }), { parentInnerRadius: 0.0165 })).mesh);
    expect(relErr(v, Math.PI * 0.0165 ** 2 * 0.004)).toBeLessThan(0.01);
  });

  it('tube fin: one auto-sized tube (6 fins touch at the body radius)', async () => {
    const v = check((await solid(node('tubefinset', { finCount: 6, thickness: 0.001, length: 0.05 }), { bodyRadius: 0.012 })).mesh);
    expect(relErr(v, Math.PI * (0.012 ** 2 - 0.011 ** 2) * 0.05)).toBeLessThan(0.01);
  });
});

describe('componentSolid: nose cones', () => {
  it('filled conical nose hits PI*R^2*L/3 within 1%', async () => {
    const v = check((await solid(node('nosecone', { shape: 'conical', filled: true, length: 0.1, aftRadius: 0.02 }))).mesh);
    expect(relErr(v, (Math.PI * 0.02 ** 2 * 0.1) / 3)).toBeLessThan(0.01);
  });

  it('hollow ogive with capped shoulder: watertight and lighter than filled', async () => {
    const params = {
      shape: 'ogive', length: 0.12, aftRadius: 0.025, thickness: 0.002,
      shoulderRadius: 0.022, shoulderLength: 0.03, shoulderThickness: 0.002, shoulderCapped: true,
    };
    const vHollow = check((await solid(node('nosecone', params))).mesh);
    const vFilled = check((await solid(node('nosecone', { ...params, filled: true }))).mesh);
    expect(vHollow).toBeLessThan(vFilled);
  });

  it('shoulder wider than the base is clamped and stays watertight', async () => {
    const v = check((await solid(node('nosecone', {
      shape: 'ogive', length: 0.1, aftRadius: 0.02, thickness: 0.002,
      shoulderRadius: 0.03, shoulderLength: 0.025, shoulderThickness: 0.002,
    }))).mesh);
    expect(v).toBeGreaterThan(0);
  });

  it('wall thicker than the base radius degrades to the filled cone', async () => {
    const v = check((await solid(node('nosecone', { shape: 'conical', length: 0.1, aftRadius: 0.02, thickness: 0.05 }))).mesh);
    expect(relErr(v, (Math.PI * 0.02 ** 2 * 0.1) / 3)).toBeLessThan(0.01);
  });

  it('shoulder bore wider than the cavity mouth: analytic hollow-cone + tube anchor', async () => {
    // rsi = 0.0185 > innerR = 0.018 — the mouth clamp must not distort the cavity.
    const L = 0.1, R = 0.02, wall = 0.002, rs = 0.019, st = 0.0005, len = 0.03;
    const v = check((await solid(node('nosecone', {
      shape: 'conical', length: L, aftRadius: R, thickness: wall,
      shoulderRadius: rs, shoulderLength: len, shoulderThickness: st,
    }))).mesh);
    const rsi = rs - st;
    const expected = (Math.PI * R * R * L) / 3 - (Math.PI * L * (R - wall) ** 3) / (3 * R)
      + Math.PI * (rs * rs - rsi * rsi) * len;
    expect(relErr(v, expected)).toBeLessThan(0.01);
  });

  it('capped shoulder adds exactly the cap disc volume', async () => {
    const L = 0.1, R = 0.02, wall = 0.002, rs = 0.019, st = 0.0005, len = 0.03;
    const v = check((await solid(node('nosecone', {
      shape: 'conical', length: L, aftRadius: R, thickness: wall,
      shoulderRadius: rs, shoulderLength: len, shoulderThickness: st, shoulderCapped: true,
    }))).mesh);
    const rsi = rs - st;
    const expected = (Math.PI * R * R * L) / 3 - (Math.PI * L * (R - wall) ** 3) / (3 * R)
      + Math.PI * (rs * rs - rsi * rsi) * len + Math.PI * rsi * rsi * st;
    expect(relErr(v, expected)).toBeLessThan(0.01);
  });

  it.each([['nosecone', 0.025], ['nosecone', 0.005], ['transition', 0.025]] as const)(
    'Dec21:S4b-g2 welds the solid shoulder on a hollow %s with shoulder radius %s m', async (type, radius) => {
    const prefix = type === 'nosecone' ? 'shoulder' : 'foreShoulder';
    const part = node(type, {
      shape: 'conical', length: 0.1, foreRadius: 0.027, aftRadius: 0.027, thickness: 0.002,
      [`${prefix}Radius`]: radius, [`${prefix}Length`]: 0.02,
      [`${prefix}Thickness`]: 0.02, [`${prefix}Capped`]: true,
    });
    const { mesh } = await solid(part);
    check(mesh);
    const positions = new Map<string, number>();
    const welded = new Uint32Array(mesh.positions.length / 3);
    for (let i = 0; i < welded.length; i++) {
      const key = Array.from(mesh.positions.subarray(i * 3, i * 3 + 3), x => Math.round(x * 1e9)).join(',');
      if (!positions.has(key)) positions.set(key, positions.size);
      welded[i] = positions.get(key)!;
    }
    expect(isWatertight({ ...mesh, triangles: mesh.triangles.map(i => welded[i]!) })).toBe(true);
    const mouth = componentLoop(part, {})!.loop
      .filter(([x, r]) => x === (type === 'nosecone' ? 0.1 : 0) && r > 0).map(([, r]) => r);
    expect(Math.min(...mouth)).toBeCloseTo(radius - 0.002, 9);
  });

  it('zero-length shoulder is ignored', async () => {
    const base = { shape: 'ogive', length: 0.1, aftRadius: 0.02, thickness: 0.002 };
    const vNone = check((await solid(node('nosecone', base))).mesh);
    const vZero = check((await solid(node('nosecone', { ...base, shoulderRadius: 0.018, shoulderLength: 0 }))).mesh);
    expect(relErr(vZero, vNone)).toBeLessThan(1e-12);
  });
});

describe('componentSolid: transitions', () => {
  const fwd = {
    shape: 'conical', length: 0.08, foreRadius: 0.012, aftRadius: 0.025, thickness: 0.0015,
    foreShoulderRadius: 0.010, foreShoulderLength: 0.02, foreShoulderThickness: 0.0015,
    aftShoulderRadius: 0.022, aftShoulderLength: 0.025, aftShoulderThickness: 0.002,
  };
  const rev = {
    shape: 'conical', length: 0.08, foreRadius: 0.025, aftRadius: 0.012, thickness: 0.0015,
    foreShoulderRadius: 0.022, foreShoulderLength: 0.025, foreShoulderThickness: 0.002,
    aftShoulderRadius: 0.010, aftShoulderLength: 0.02, aftShoulderThickness: 0.0015,
  };

  it('filled frustum hits PI*L*(R1^2+R1*R2+R2^2)/3 within 1%', async () => {
    const v = check((await solid(node('transition', { shape: 'conical', filled: true, length: 0.08, foreRadius: 0.012, aftRadius: 0.025 }))).mesh);
    const expected = (Math.PI * 0.08 * (0.012 ** 2 + 0.012 * 0.025 + 0.025 ** 2)) / 3;
    expect(relErr(v, expected)).toBeLessThan(0.01);
  });

  it('hollow with both shoulders is watertight, and the reversed (fore > aft) twin matches its volume', async () => {
    const v1 = check((await solid(node('transition', fwd))).mesh);
    const v2 = check((await solid(node('transition', rev))).mesh);
    expect(relErr(v2, v1)).toBeLessThan(1e-9);
  });

  it('fore-capped shoulder mirrors aft-capped: the cap is not dropped', async () => {
    const v1 = check((await solid(node('transition', {
      shape: 'conical', length: 0.08, foreRadius: 0.012, aftRadius: 0.025, thickness: 0.0015,
      aftShoulderRadius: 0.022, aftShoulderLength: 0.025, aftShoulderThickness: 0.002, aftShoulderCapped: true,
    }))).mesh);
    const v2 = check((await solid(node('transition', {
      shape: 'conical', length: 0.08, foreRadius: 0.025, aftRadius: 0.012, thickness: 0.0015,
      foreShoulderRadius: 0.022, foreShoulderLength: 0.025, foreShoulderThickness: 0.002, foreShoulderCapped: true,
    }))).mesh);
    // The cap disc is PI*rsi^2*t = 2.5e-7 m^3, ~1.1% of the part — a dropped
    // fore cap fails this at 0.11 relative error.
    expect(relErr(v2, v1)).toBeLessThan(1e-9);
  });

  it('filled with a capped fore shoulder encloses the bore as an inner void shell', async () => {
    const v = check((await solid(node('transition', {
      shape: 'conical', filled: true, length: 0.08, foreRadius: 0.025, aftRadius: 0.012,
      foreShoulderRadius: 0.022, foreShoulderLength: 0.025, foreShoulderThickness: 0.002, foreShoulderCapped: true,
    }))).mesh);
    const frustum = (Math.PI * 0.08 * (0.012 ** 2 + 0.012 * 0.025 + 0.025 ** 2)) / 3;
    const rsi = 0.02;
    const expected = frustum + Math.PI * (0.022 ** 2 - rsi ** 2) * 0.025 + Math.PI * rsi ** 2 * 0.002;
    expect(relErr(v, expected)).toBeLessThan(0.01);
  });
});

describe('componentSolid: fins', () => {
  it('trapezoid fin with tab: volume is exactly (planform + tab) * thickness', async () => {
    const v = check((await solid(node('trapezoidfinset', {
      rootChord: 0.06, tipChord: 0.03, sweep: 0.02, height: 0.05, thickness: 0.003,
      tabHeight: 0.008, tabLength: 0.02, tabOffset: 0, tabOffsetMethod: 'middle',
    }))).mesh);
    const area = ((0.06 + 0.03) / 2) * 0.05 + 0.02 * 0.008;
    expect(relErr(v, area * 0.003)).toBeLessThan(1e-9);
  });

  it('tab wider than the root is clamped to the root chord', async () => {
    const v = check((await solid(node('trapezoidfinset', {
      rootChord: 0.04, tipChord: 0.02, sweep: 0.01, height: 0.03, thickness: 0.002,
      tabHeight: 0.01, tabLength: 0.1, tabOffset: 0, tabOffsetMethod: 'middle',
    }))).mesh);
    const area = ((0.04 + 0.02) / 2) * 0.03 + 0.04 * 0.01;
    expect(relErr(v, area * 0.002)).toBeLessThan(1e-9);
  });

  it('elliptical fin volume is the TRUE half-ellipse: (PI/4)*root*height*thickness', async () => {
    // Semi-axes root/2 and height, half the ellipse: PI*(root/2)*height/2 =
    // (PI/4)*root*height. This test used to enshrine (2/PI)*root*height, the
    // area of the SINE HUMP the planform builder emitted before the kernel
    // parametrisation went in (EllipticalFinSet.java lines 17-25) — 19% small.
    const v = check((await solid(node('ellipticalfinset', { rootChord: 0.05, height: 0.04, thickness: 0.002 }))).mesh);
    expect(relErr(v, (Math.PI / 4) * 0.05 * 0.04 * 0.002)).toBeLessThan(0.01);
    // ...and is nowhere near the old value, so a silent revert cannot pass.
    expect(relErr(v, (2 / Math.PI) * 0.05 * 0.04 * 0.002)).toBeGreaterThan(0.1);
  });

  it('elliptical planform vertices lie exactly on the ellipse', async () => {
    const outline = finCutOutline(node('ellipticalfinset', { rootChord: 0.09, height: 0.04 }))!;
    expect(outline.length).toBeGreaterThan(8);
    const a = 0.09 / 2;
    for (const [x, y] of outline) {
      expect(((x - a) / a) ** 2 + (y / 0.04) ** 2).toBeCloseTo(1, 9);
    }
    // Root corners land on the chord ends, apex at mid-chord and full span.
    expect(outline[0]).toEqual([0, 0]);
    expect(outline[outline.length - 1]![0]).toBeCloseTo(0.09, 12);
    expect(Math.max(...outline.map((p) => p[1]))).toBeCloseTo(0.04, 12);
  });

  it('freeform concave (L-shaped) fin is watertight with exact volume', async () => {
    const pts = [[0, 0], [0, 0.04], [0.02, 0.04], [0.02, 0.01], [0.05, 0.01], [0.05, 0]];
    const v = check((await solid(node('freeformfinset', { points: pts, thickness: 0.003 }))).mesh);
    expect(relErr(v, (0.02 * 0.04 + 0.03 * 0.01) * 0.003)).toBeLessThan(1e-9);
  });

  it('freeform fin merges the tab along the root edge', async () => {
    const pts = [[0, 0], [0, 0.04], [0.02, 0.04], [0.02, 0.01], [0.05, 0.01], [0.05, 0]];
    const v = check((await solid(node('freeformfinset', {
      points: pts, thickness: 0.003, tabHeight: 0.005, tabLength: 0.02, tabOffset: 0.005, tabOffsetMethod: 'top',
    }))).mesh);
    expect(relErr(v, (0.02 * 0.04 + 0.03 * 0.01 + 0.02 * 0.005) * 0.003)).toBeLessThan(1e-9);
  });

  it('tabOffsetMethod top/middle/bottom each clamp into the root', async () => {
    const base = { rootChord: 0.05, tipChord: 0.02, sweep: 0.01, height: 0.04, thickness: 0.003, tabHeight: 0.008, tabLength: 0.02 };
    const planform = ((0.05 + 0.02) / 2) * 0.04;
    const cases: Array<[string, number, number]> = [
      ['top', -0.01, 0.01],     // front clamps 0 -> tab spans [0, 0.01]
      ['middle', 0.02, 0.015],  // aft end clamps 0.05 -> [0.035, 0.05]
      ['bottom', 0.01, 0.01],   // aft end clamps 0.05 -> [0.04, 0.05]
    ];
    for (const [method, offset, tabSpan] of cases) {
      const v = check((await solid(node('trapezoidfinset', { ...base, tabOffset: offset, tabOffsetMethod: method }))).mesh);
      expect(relErr(v, (planform + tabSpan * 0.008) * 0.003)).toBeLessThan(1e-9);
    }
  });

  it('tab pushed entirely off the root is dropped, not smeared', async () => {
    const v = check((await solid(node('trapezoidfinset', {
      rootChord: 0.05, tipChord: 0.02, sweep: 0.01, height: 0.04, thickness: 0.003,
      tabHeight: 0.008, tabLength: 0.02, tabOffset: 0.2, tabOffsetMethod: 'top',
    }))).mesh);
    expect(relErr(v, ((0.05 + 0.02) / 2) * 0.04 * 0.003)).toBeLessThan(1e-9);
  });

  it('explicitly closed freeform outline (last point repeats first) still merges the tab watertight', async () => {
    const v = check((await solid(node('freeformfinset', {
      points: [[0, 0], [0.01, 0.03], [0.05, 0.02], [0.05, 0], [0, 0]],
      thickness: 0.002, tabHeight: 0.005, tabLength: 0.02, tabOffset: 0.01, tabOffsetMethod: 'top',
    }))).mesh);
    // Shoelace area 0.00115 + tab 0.02*0.005
    expect(relErr(v, (0.00115 + 0.0001) * 0.002)).toBeLessThan(1e-9);
  });

  it('freeform fin whose outline never returns to the root exports without a tab', async () => {
    const pts = [[0, 0], [0.01, 0.03], [0.04, 0.02]];
    const v = check((await solid(node('freeformfinset', {
      points: pts, thickness: 0.002, tabHeight: 0.01, tabLength: 0.02,
    }))).mesh);
    expect(relErr(v, 5e-4 * 0.002)).toBeLessThan(1e-9);
  });
});

describe('componentSolid: unsupported types', () => {
  it('returns null for non-printable components', async () => {
    expect(await componentSolid(node('railbutton', {}), {})).toBeNull();
    expect(await componentSolid(node('parachute', {}), {})).toBeNull();
  });
});

describe('poles', () => {
  it('filled cone has exactly two axis vertices (tip + base center), no duplicates', async () => {
    const mesh = (await solid(node('nosecone', { shape: 'conical', filled: true, length: 0.1, aftRadius: 0.02 }))).mesh;
    let onAxis = 0;
    for (let i = 0; i < mesh.positions.length; i += 3) {
      if (Math.abs(mesh.positions[i + 1]!) < 1e-12 && Math.abs(mesh.positions[i + 2]!) < 1e-12) onAxis++;
    }
    expect(onAxis).toBe(2);
    check(mesh);
  });
});

describe('isWatertight', () => {
  const tet = (flipFirst: boolean): SolidMesh => ({
    positions: new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
    triangles: Uint32Array.from([
      ...(flipFirst ? [0, 2, 1] : [0, 1, 2]),
      0, 3, 1, 1, 3, 2, 2, 3, 0,
    ]),
  });

  it('accepts a consistently wound tetrahedron', async () => {
    expect(isWatertight(tet(false))).toBe(true);
  });

  it('rejects a same-direction shared edge even when every edge count is 2', async () => {
    // One flipped face: every undirected edge is still used exactly twice,
    // but three pairs run the SAME direction — count-only checks pass this.
    expect(isWatertight(tet(true))).toBe(false);
  });

  it('rejects an open surface', async () => {
    const bad: SolidMesh = {
      positions: new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      triangles: Uint32Array.from([0, 1, 2]),
    };
    expect(isWatertight(bad)).toBe(false);
  });

  it('rejects NaN positions', async () => {
    const box = await extrudePolygon([[0, 0], [0.01, 0], [0.01, 0.01], [0, 0.01]], 0.01);
    box.positions[0] = NaN;
    expect(isWatertight(box)).toBe(false);
  });
});

describe('transition: the stored clipped flag reaches the PRINTED solid', () => {
  /**
   * componentLoop used to stop at outerProfile()'s 7th argument, so the STL /
   * DXF / split-pack path always built the CLIPPED continuation while
   * Rocket3D and TreeSchematic drew (and the kernel flew) whatever
   * node['clipped'] said. One node, two shapes.
   *
   * The fixture is the case a desktop .ork actually carries: a 76.2 mm ->
   * 38.1 mm power (p = 0.5) reducer, 100 mm long, with
   * <shapeclipped>false</shapeclipped>. Both volumes below are analytic, not
   * regression captures:
   *   clipped   r(x) = R*sqrt((c + L - x)/(c + L)), c = L/3 solves r(L) = R/2
   *             V = PI*R^2*L*(c + L/2)/(c + L)      = 285.03 cm^3
   *   unclipped r(x) = a*(1 + sqrt((L - x)/L)), a = R/2
   *             V = PI*a^2*L*17/6                    = 323.02 cm^3
   */
  const R = 0.0381;
  const base = {
    shape: 'power', shapeParameter: 0.5, length: 0.1,
    foreRadius: R, aftRadius: R / 2, filled: true,
  };
  const V_CLIPPED = Math.PI * R * R * 0.1 * 0.625;
  const V_UNCLIPPED = Math.PI * (R / 2) ** 2 * 0.1 * (17 / 6);

  it('an unclipped transition prints the unclipped curve, 13% more solid', async () => {
    const vDefault = check((await solid(node('transition', base))).mesh);
    const vUnclipped = check((await solid(node('transition', { ...base, clipped: false }))).mesh);
    const vExplicit = check((await solid(node('transition', { ...base, clipped: true }))).mesh);
    expect(relErr(vDefault, V_CLIPPED)).toBeLessThan(0.01);
    expect(relErr(vExplicit, V_CLIPPED)).toBeLessThan(0.01);
    expect(relErr(vUnclipped, V_UNCLIPPED)).toBeLessThan(0.01);
    // 285.0 vs 323.0 cm^3 — 13% of the filament, and the reason a printed
    // reducer did not mate with the airframe it was designed against. Without
    // the flag both readings were 285.0.
    expect(vUnclipped / vDefault).toBeCloseTo(V_UNCLIPPED / V_CLIPPED, 2);
  });

  it('the two profiles differ by 3.49 mm in RADIUS at their worst station', async () => {
    const clipped = componentLoop(node('transition', base), {})!.loop;
    const unclipped = componentLoop(node('transition', { ...base, clipped: false }), {})!.loop;
    expect(unclipped.length).toBe(clipped.length); // same x ladder, only r moves
    let worst = 0;
    let worstX = 0;
    for (let i = 0; i < clipped.length; i++) {
      expect(unclipped[i]![0]).toBeCloseTo(clipped[i]![0], 12);
      const d = Math.abs(unclipped[i]![1] - clipped[i]![1]);
      if (d > worst) {
        worst = d;
        worstX = clipped[i]![0];
      }
    }
    expect(worst).toBeCloseTo(0.003495, 4); // 3.49 mm radius = 7.0 mm on diameter
    expect(worstX).toBeCloseTo(0.0828, 3);
  });

  it('non-clippable shapes ignore the flag, and a nose cone never clips', async () => {
    // Transition.isClipped() returns false outright for conical/ogive/parabolic,
    // and NoseCone.isClipped() is always false — so neither may move here.
    for (const shape of ['conical', 'ogive', 'parabolic']) {
      const p = { shape, length: 0.08, foreRadius: 0.012, aftRadius: 0.025, filled: true };
      const a = check((await solid(node('transition', p))).mesh);
      const b = check((await solid(node('transition', { ...p, clipped: false }))).mesh);
      expect(relErr(b, a)).toBeLessThan(1e-12);
    }
    const cone = { shape: 'power', shapeParameter: 0.5, length: 0.1, aftRadius: 0.02, filled: true };
    const n1 = check((await solid(node('nosecone', cone))).mesh);
    const n2 = check((await solid(node('nosecone', { ...cone, clipped: false }))).mesh);
    expect(relErr(n2, n1)).toBeLessThan(1e-12);
  });
});

describe('freeform root chord is the LAST point x, not the max x', () => {
  /**
   * FreeformFinSet.java:494/546 — `this.length = points.get(lastIndex).x` — and
   * FinSet.getTabFrontEdge() measures the tab from that length. Taking the max
   * over all points instead put the tab AFT of the root trailing corner on a
   * fin whose tip overhangs the root (FinPointsEditor's constrain() pins only
   * point 0 and the last point's y, so that planform is drawable), and the
   * closed contour then walked y = 0 twice in opposite directions.
   */
  const overhang = [[0, 0], [0.02, 0.03], [0.05, 0.03], [0.01, 0]];
  const tab = { tabHeight: 0.004, tabLength: 0.006, tabOffset: 0, tabOffsetMethod: 'middle' };

  it('places the tab inside the 10 mm root, not at the 50 mm tip station', async () => {
    const outline = finCutOutline(node('freeformfinset', { points: overhang, ...tab }))!;
    const below = outline.filter((p) => p[1] < 0);
    expect(below.length).toBe(2); // the tab's two outer corners
    // rootLen 0.010, tabLength 0.006, middle -> [0.002, 0.008]. With the old
    // max-x rootLen of 0.050 this was [0.022, 0.028] — past the root's own
    // trailing corner at x = 0.010, so the contour doubled back along y = 0.
    expect(Math.min(...below.map((p) => p[0]))).toBeCloseTo(0.002, 12);
    expect(Math.max(...below.map((p) => p[0]))).toBeCloseTo(0.008, 12);
  });

  it('the merged outline extrudes watertight with the exact planform volume', async () => {
    const v = check((await solid(node('freeformfinset', { points: overhang, thickness: 0.003, ...tab }))).mesh);
    // Shoelace of the fin quad is 6.00e-4 m^2; the tab adds 0.006*0.004.
    expect(relErr(v, (6e-4 + 0.006 * 0.004) * 0.003)).toBeLessThan(1e-9);
  });

  it('an ordinary freeform fin (last point IS the max x) is untouched', async () => {
    const pts = [[0, 0], [0, 0.04], [0.02, 0.04], [0.02, 0.01], [0.05, 0.01], [0.05, 0]];
    const withTab = { points: pts, thickness: 0.003, tabHeight: 0.005, tabLength: 0.02, tabOffset: 0.005, tabOffsetMethod: 'top' };
    const v = check((await solid(node('freeformfinset', withTab))).mesh);
    expect(relErr(v, (0.02 * 0.04 + 0.03 * 0.01 + 0.02 * 0.005) * 0.003)).toBeLessThan(1e-9);
    // ...and so is one whose point list is explicitly closed: the root chord
    // must be read AFTER the closing duplicate is trimmed, or it reads 0 and
    // the tab silently disappears.
    const closed = finCutOutline(node('freeformfinset', {
      points: [[0, 0], [0.01, 0.03], [0.05, 0.02], [0.05, 0], [0, 0]],
      tabHeight: 0.005, tabLength: 0.02, tabOffset: 0.01, tabOffsetMethod: 'top',
    }))!;
    expect(closed.filter((p) => p[1] < 0).length).toBe(2);
  });
});

describe('extrudePolygon refuses an outline it cannot triangulate', () => {
  /**
   * three's earcut (r169, mapbox 2.2.4) reports no error: on a self-crossing
   * or zero-area outline its cureLocalIntersections path deletes vertices and
   * returns FEWER than m-2 triangles, while the side-wall loop still emits a
   * quad per edge — an open, non-manifold shell that used to download as an
   * STL and that a slicer would silently "repair" into some other part.
   */
  it('a self-crossing planform yields nothing, not an open shell', async () => {
    const crossing: Array<[number, number]> = [[0, 0], [0.05, 0.03], [0, 0.03], [0.05, 0]];
    const mesh = await extrudePolygon(crossing, 0.003);
    expect(mesh.triangles.length).toBe(0);
    expect(mesh.positions.length).toBe(0);
    // ...and the export path declines rather than handing over the shell.
    expect(await componentSolid(node('freeformfinset', { points: crossing, thickness: 0.003 }), {})).toBeNull();
  });

  it('a zero-height (fully collinear) planform yields nothing', async () => {
    const flat: Array<[number, number]> = [[0, 0], [0.02, 0], [0.04, 0], [0.05, 0]];
    expect((await extrudePolygon(flat, 0.003)).triangles.length).toBe(0);
    expect(await componentSolid(node('freeformfinset', { points: flat, thickness: 0.003 }), {})).toBeNull();
    // A trapezoid fin whose height was typed to 0 is the same degenerate outline.
    expect(await componentSolid(node('trapezoidfinset', {
      rootChord: 0.05, tipChord: 0.02, sweep: 0.01, height: 0, thickness: 0.003,
    }), {})).toBeNull();
  });

  it('the guard is not over-eager: a collinear RUN inside a real planform still exports', async () => {
    // Three points on one straight leading edge — earcut keeps all four and
    // returns the full m-2 faces, so this must NOT be refused.
    const v = check((await solid(node('freeformfinset', {
      points: [[0, 0], [0.02, 0.02], [0.04, 0.04], [0.05, 0]], thickness: 0.002,
    }))).mesh);
    expect(relErr(v, 1e-3 * 0.002)).toBeLessThan(1e-9);
    // ...nor is the 65-vertex elliptical planform with its tab merged in.
    check((await solid(node('ellipticalfinset', {
      rootChord: 0.05, height: 0.04, thickness: 0.002,
      tabHeight: 0.006, tabLength: 0.02, tabOffset: 0, tabOffsetMethod: 'middle',
    }))).mesh);
  });

  it('a flat run along the root exports, closed, at its own volume', async () => {
    // A point ON the root: the outline runs along the root to the corner and
    // its closing edge runs back over that stretch, so the corner is the tip
    // of an out-and-back run, exactly in line with its neighbours. earcut drops
    // such a vertex when it runs out of ears, the face count came up one short,
    // and these two sound fins were refused as crossings (audit 2026-09-30, on
    // review). The 3D view draws both.
    const fins: Array<{ points: Array<[number, number]>; area: number }> = [
      // Trailing run 75 -> 80 mm: the trapezoid (50 + 75) / 2 x 20 mm.
      { points: [[0, 0], [0.02, 0.02], [0.07, 0.02], [0.075, 0], [0.08, 0]], area: 0.00125 },
      // Leading run 0 -> 5 mm: (75 + 60) / 2 x 20 mm.
      { points: [[0, 0], [0.005, 0], [0.02, 0.02], [0.08, 0.02], [0.08, 0]], area: 0.00135 },
    ];
    for (const { points, area } of fins) {
      const v = check(await extrudePolygon(points, 0.003));
      expect(relErr(v, area * 0.003)).toBeLessThan(1e-9);
      const printed = check((await solid(node('freeformfinset', { points, thickness: 0.003 }))).mesh);
      expect(relErr(printed, area * 0.003)).toBeLessThan(1e-9);
    }
  });

  it('still refuses what crosses itself once the in-line points are gone', async () => {
    // The out-and-back run's tip goes, and what is left is a bow-tie: dropping
    // in-line points must not let a crossing outline through.
    expect((await extrudePolygon([[0, 0], [0.05, 0.03], [0, 0.03], [0.02, 0], [0.05, 0]], 0.003))
      .triangles.length).toBe(0);
  });
});

it.each(['nosecone', 'transition'] as const)('Dec26 S4b-1 refuses a zero-length %s with a shoulder', type => {
  const node: ComponentNode = { type, length: 0, thickness: 0.002, aftRadius: 0.03, foreRadius: 0.03,
    shoulderRadius: 0.025, shoulderLength: 0.02, shoulderThickness: 0.002,
    aftShoulderRadius: 0.025, aftShoulderLength: 0.02, aftShoulderThickness: 0.002 };
  expect(componentLoop(node, {})?.loop).toEqual([]);
});

it.each([[undefined, true], [0, false], [0.001, false]])('Dec26 S4b-3 says when a shoulder with wall %s prints at the body wall', (thickness, said) => {
  const nose: ComponentNode = { type: 'nosecone', length: 0.1, thickness: 0.002, aftRadius: 0.03, shape: 'ogive',
    shoulderRadius: 0.025, shoulderLength: 0.02, shoulderThickness: thickness };
  const profile = componentLoop(nose, {})!;
  expect(profile.shoulderUsesBodyWall).toBe(said);
  expect(profile.zeroWallShouldersOmitted).toBe(thickness === 0);
  const inShoulder = profile.loop.filter(([x]) => x > 0.11).map(([, r]) => r);
  expect(inShoulder.length > 0).toBe(thickness !== 0);
  if (thickness !== 0) expect(Math.max(...inShoulder) - Math.min(...inShoulder)).toBeCloseTo(thickness ?? 0.002, 9);
});

it('Dec26 S4b-3 omits both open shoulders with an entered zero wall', () => {
  const thickness = 0;
  const node: ComponentNode = { type: 'transition', length: 0.1, thickness: 0.002, aftRadius: 0.03, foreRadius: 0.03,
    aftShoulderRadius: 0.025, aftShoulderLength: 0.02, aftShoulderThickness: thickness,
    foreShoulderRadius: 0.025, foreShoulderLength: 0.02, foreShoulderThickness: thickness };
  const profile = componentLoop(node, {})!;
  expect(profile.zeroWallShouldersOmitted).toBe(true);
  expect(profile.loop.every(([x]) => x >= 0 && x <= 0.1)).toBe(true);
});
