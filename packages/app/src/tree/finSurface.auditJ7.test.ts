import { expect, it } from 'vitest';
import type { ComponentNode } from '@online-openrocket/engine';
import { finOnMount, profileMount } from './finRoot.js';
import { seatedChordPoints, sectionMacGeometry } from './finChords.js';
import { finPlanformPoints } from './finPlanform.js';
import { finMacFromOutline, finSectionSpec, sectionHalfThickness } from './finSection.js';
import { shapedFin, type FinMesh } from './finSurface.js';
import { componentSolid, isWatertight, solidVolume } from './solidMesh.js';
import { solidContextFor } from './solidContext.js';
import { buildPieces } from './pieces.js';

it.each(['rounded', 'airfoil'])('r4 preserves the %s section at a stepped leading edge', crossSection => {
  const points: [number, number][] = [[0, 0], [0, 0.03], [0.05, 0.03], [0.05, 0.05], [0.08, 0.05], [0.1, 0]];
  const node: ComponentNode = { type: 'freeformfinset', points, thickness: 0.004, crossSection };
  const mesh = shapedFin(node, points, [points], 0.004)!.mesh;
  const step = mesh.pos.filter((_, i) => i % 3 === 2 && Math.abs(mesh.pos[i - 2]! - 0.05) < 1e-12 && Math.abs(mesh.pos[i - 1]! - 0.03) < 1e-12);
  expect(step.some(z => Math.abs(z) < 1e-12)).toBe(true);
  expect(step.some(z => z > 0.001)).toBe(true);
  // Measured from 83a04223's display mesh for this exact fixture (m³).
  const baseVolume = crossSection === 'rounded' ? 1.3821165708246058e-5 : 9.500921836805389e-6;
  const volume = solidVolume({ positions: Float64Array.from(mesh.pos), triangles: Uint32Array.from(mesh.tri) });
  expect(Math.abs(volume - baseVolume) / baseVolume).toBeLessThan(1e-6);
  expect(isWatertight({ positions: Float64Array.from(mesh.pos), triangles: Uint32Array.from(mesh.tri) })).toBe(true);
  expect(opposingCapOverlap(mesh), 'opposing cap overlap (m²)').toBeLessThan(1e-12);
});

it.each(['rounded', 'airfoil'])('r4 preserves a stepped %s leading edge above a tapered mount', crossSection => {
  const points: [number, number][] = [[0, 0], [0, 0.03], [0.05, 0.03], [0.05, 0.05], [0.08, 0.05], [0.1, 0]];
  const mount = profileMount('conical', undefined, 0.1, 0.03, 0.02);
  const node: ComponentNode = { type: 'freeformfinset', points, thickness: 0.004, crossSection };
  const mesh = shapedFin(node, seatedChordPoints(points, 0, mount), finOnMount(points, 0, mount).lobes, 0.004)!.mesh;
  const step = mesh.pos.filter((_, i) => i % 3 === 2 && Math.abs(mesh.pos[i - 2]! - 0.05) < 1e-12 && Math.abs(mesh.pos[i - 1]! - 0.03) < 1e-12);
  expect(step.length).toBeGreaterThan(0);
  expect(step.some(z => Math.abs(z) < 1e-12)).toBe(true);
  expect(step.some(z => z > 0.001)).toBe(true);
  expect(opposingCapOverlap(mesh), 'opposing cap overlap (m²)').toBeLessThan(1e-12);
});

it.each(['rounded', 'airfoil'])('S4b-7 joins crossing %s profiles at a two-sided ledge', crossSection => {
  const points: [number, number][] = [
    [0, 0], [0, 0.03], [0.035, 0.03], [0.035, 0.05],
    [0.09, 0.05], [0.09, 0.03], [0.07, 0.03], [0.07, 0],
  ];
  const node: ComponentNode = { type: 'freeformfinset', points, thickness: 0.004, crossSection, airfoilSection: 'hexbluntbase' };
  const mesh = shapedFin(node, points, [points], 0.004)!.mesh;
  expect(isWatertight({ positions: Float64Array.from(mesh.pos), triangles: Uint32Array.from(mesh.tri) })).toBe(true);
  expect(opposingCapOverlap(mesh), 'opposing cap overlap (m²)').toBeLessThan(1e-12);
});

it('S4b-9 includes the trailing root drop in the chamfer MAC span', () => {
  const points: [number, number][] = [[0, 0], [0.035, 0.025], [0.060, 0.025], [0.100, 0]];
  const mount = profileMount('conical', undefined, 0.1, 0.027, 0.019);
  const n: ComponentNode = { type: 'freeformfinset', points, crossSection: 'airfoil',
    airfoilSection: 'hexagonal', thickness: 0.004, airfoilLeDiamond: 0.01 };
  const fin = finOnMount(points, 0, mount);
  const own = seatedChordPoints(points, 0, mount);
  const geometry = sectionMacGeometry(points, 0, mount);
  const mac = finMacFromOutline(geometry.outline, geometry.span);
  // 48 strips over a 33 mm span, from the 8 mm root drop to the 25 mm tip.
  expect(mac).toBeCloseTo(0.064444, 6);
  const shaped = shapedFin(n, own, fin.lobes, 0.004, undefined, geometry)!;
  expect(shaped.halfAt(0.04, 0.025)).toBeCloseTo(sectionHalfThickness(finSectionSpec(n, mac), 0.025, 0.2), 10);
  const flush: [number, number][] = [[0, 0], [0.020, 0], [0.060, 0], [0.100, 0]];
  const strake = sectionMacGeometry(flush, 0, mount);
  expect(finMacFromOutline(strake.outline, strake.span)).toBeCloseTo(0.060, 10);
});

it('S4b-b1 measures section MAC with the sampled root, independently of exposed chords', () => {
  const points: [number, number][] = [[0, 0], [0, 0.021], [0.1, 0.021], [0.1, 0]];
  const mount = profileMount('ogive', 1, 0.1, 0.01, 0.03);
  const n: ComponentNode = { type: 'freeformfinset', points, crossSection: 'airfoil', airfoilSection: 'hexagonal', thickness: 0.004, airfoilLeDiamond: 0.01 };
  const geometry = sectionMacGeometry(points, 0, mount);
  const mac = finMacFromOutline(geometry.outline, geometry.span);
  // FinSetCalc's 48 strips over the physics-resolution root: about 59.660 mm.
  expect(mac).toBeCloseTo(0.059660, 6);
  const own = seatedChordPoints(points, 0, mount);
  expect(finMacFromOutline(own)).toBeGreaterThan(mac + 0.01);
  const shaped = shapedFin(n, own, finOnMount(points, 0, mount).lobes, 0.004, undefined, geometry)!;
  expect(shaped.halfAt(0.005, 0.0205)).toBeCloseTo(sectionHalfThickness(finSectionSpec(n, mac), 0.1, 0.05), 12);
});

it('S4b-9 uses the canted boat-tail MAC for the display and print chamfers', async () => {
  const cant = Math.PI / 12;
  const points: [number, number][] = [[0, 0], [0.035, 0.025], [0.060, 0.025], [0.100, 0]];
  const fin: ComponentNode = { type: 'freeformfinset', id: 'fin', points, cant, finCount: 1, rotation: 0,
    crossSection: 'airfoil', airfoilSection: 'hexagonal', thickness: 0.004, airfoilLeDiamond: 0.01 };
  const tree = { components: [{ type: 'stage', id: 'stage', children: [{
    type: 'transition', id: 'tail', length: 0.1, shape: 'conical', foreRadius: 0.027, aftRadius: 0.019, children: [fin],
  } satisfies ComponentNode] } satisfies ComponentNode] };
  const display = buildPieces(tree).pieces.find(p => p.key.startsWith('fin'))!.geometry.getAttribute('position');
  const printed = await componentSolid(fin, solidContextFor(tree, fin));
  expect(printed).not.toBeNull();
  const displayShoulder = [];
  const printShoulder = [];
  for (let i = 0; i < display.count; i++) {
    const dx = display.getX(i) - 0.05;
    const z = display.getZ(i);
    const stockZ = dx * Math.sin(cant) + z * Math.cos(cant);
    if (Math.abs(display.getY(i) - 0.052) < 1e-8 && Math.abs(stockZ - 0.002) < 1e-8) {
      displayShoulder.push(0.05 + dx * Math.cos(cant) - z * Math.sin(cant));
    }
  }
  const { positions } = printed!.mesh;
  for (let i = 0; i < positions.length; i += 3) {
    if (Math.abs(positions[i + 1]! - 0.025) < 1e-8 && Math.abs(positions[i + 2]!) > 0.00199999) {
      printShoulder.push(positions[i]!);
    }
  }
  // The 48-strip MAC is about 60.0 mm at 15°, versus 64.4 mm with the flat root.
  // At the 25 mm tip chord, full stock starts 25 × 10 / 60 mm behind its LE.
  const expected = 0.035 + 0.025 * 0.01 / 0.060;
  expect.soft(Math.min(...displayShoulder)).toBeCloseTo(expected, 4);
  expect(Math.min(...printShoulder)).toBeCloseTo(expected, 4);
});

it.each([
  { type: 'trapezoidfinset', height: 0.025, span: 0.025, leading: 0.035, chord: 0.025 },
  { type: 'ellipticalfinset', height: 0.005, span: 0.005 * Math.SQRT1_2, leading: 0.05 * (1 - Math.SQRT1_2), chord: 0.1 * Math.SQRT1_2 },
] as const)('S4b-9 uses the canted $type MAC for display and print chamfers', async ({ type, height, span, leading, chord }) => {
  const cant = Math.PI / 12;
  const fin: ComponentNode = { type, id: 'fin', rootChord: 0.1, tipChord: 0.025, sweep: 0.035, height,
    cant, finCount: 1, rotation: 0, crossSection: 'airfoil', airfoilSection: 'hexagonal', thickness: 0.004, airfoilLeDiamond: 0.01 };
  const tree = { components: [{ type: 'bodytube', id: 'body', length: 0.1, outerRadius: 0.027, children: [fin] } satisfies ComponentNode] };
  const ctx = solidContextFor(tree, fin);
  const planform = finPlanformPoints(fin)!;
  const geometry = sectionMacGeometry(planform, ctx.finFront, ctx.finMount, cant);
  const mac = finMacFromOutline(geometry.outline, geometry.span);
  const expected = leading + chord * 0.01 / mac;
  expect(Math.abs(expected - (leading + chord * 0.01 / finMacFromOutline(planform)))).toBeGreaterThan(1e-6);

  const display = buildPieces(tree).pieces.find(p => p.key.startsWith('fin'))!.geometry.getAttribute('position');
  const displayShoulder = [];
  for (let i = 0; i < display.count; i++) {
    const dx = display.getX(i) - 0.05;
    const z = display.getZ(i);
    const stockZ = dx * Math.sin(cant) + z * Math.cos(cant);
    if (Math.abs(display.getY(i) - (0.027 + span)) < 1e-8 && Math.abs(stockZ - 0.002) < 1e-8) {
      displayShoulder.push(0.05 + dx * Math.cos(cant) - z * Math.sin(cant));
    }
  }
  const printed = await componentSolid(fin, ctx);
  expect(printed).not.toBeNull();
  const printShoulder = [];
  const { positions } = printed!.mesh;
  for (let i = 0; i < positions.length; i += 3) {
    if (Math.abs(positions[i + 1]! - span) < 1e-8 && Math.abs(positions[i + 2]!) > 0.00199999) {
      printShoulder.push(positions[i]!);
    }
  }
  expect.soft(Math.min(...displayShoulder)).toBeCloseTo(expected, 7);
  expect(Math.min(...printShoulder)).toBeCloseTo(expected, 7);
});

it('S4b-2 seats a flush rounded strake without a knife edge or overlapping opposing caps', () => {
  const points: [number, number][] = [[0, 0], [0.05, 0], [0.08, 0.04], [0.1, 0.04], [0.12, 0]];
  const mount = profileMount('conical', undefined, 0.12, 0.027, 0.019);
  const n: ComponentNode = { type: 'freeformfinset', points, thickness: 0.004, crossSection: 'rounded' };
  const loops = finOnMount(points, 0, mount).lobes;
  const shaped = shapedFin(n, seatedChordPoints(points, 0, mount), loops, 0.004)!;
  expect(shaped).not.toBeNull();
  expect.soft(shaped.halfAt(0.025, -0.001)).toBeGreaterThan(0.001);
  const { pos, tri } = shaped.mesh;
  const solid = { positions: Float64Array.from(pos), triangles: Uint32Array.from(tri) };
  expect.soft(isWatertight(solid)).toBe(true);
  expect.soft(solidVolume(solid)).toBeGreaterThan(0);
  expect(opposingCapOverlap(shaped.mesh), 'opposing cap overlap (m²)').toBeLessThan(1e-12);
});

function opposingCapOverlap({ pos, tri, group }: FinMesh): number {
  type V = [number, number];
  const cross = (a: V, b: V, c: V) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const area = (poly: V[]) => Math.abs(poly.reduce((s, p, i) => s + p[0] * poly[(i + 1) % poly.length]![1] - p[1] * poly[(i + 1) % poly.length]![0], 0)) / 2;
  const caps: { y: number; sign: number; poly: V[] }[] = [];
  for (let t = 0; t < group.length; t++) {
    if (group[t] !== 2) continue;
    const indices = tri.slice(3 * t, 3 * t + 3);
    const poly = indices.map(i => [pos[3 * i]!, pos[3 * i + 2]!] as V);
    const signed = cross(poly[0]!, poly[1]!, poly[2]!);
    if (Math.abs(signed) > 1e-16) caps.push({ y: pos[3 * indices[0]! + 1]!, sign: Math.sign(signed), poly });
  }
  let overlap = 0;
  for (let i = 0; i < caps.length; i++) for (let j = i + 1; j < caps.length; j++) {
    const a = caps[i]!, b = caps[j]!;
    if (a.sign === b.sign || Math.abs(a.y - b.y) > 1e-10) continue;
    let clipped = a.poly;
    for (let k = 0; k < 3 && clipped.length; k++) {
      const p = b.poly[k]!, q = b.poly[(k + 1) % 3]!;
      const out: V[] = [];
      for (let h = 0; h < clipped.length; h++) {
        const r = clipped[h]!, s = clipped[(h + 1) % clipped.length]!;
        const dr = b.sign * cross(p, q, r), ds = b.sign * cross(p, q, s);
        if (dr >= 0) out.push(r);
        if ((dr >= 0) !== (ds >= 0)) {
          const u = dr / (dr - ds);
          out.push([r[0] + u * (s[0] - r[0]), r[1] + u * (s[1] - r[1])]);
        }
      }
      clipped = out;
    }
    if (clipped.length >= 3) overlap += area(clipped);
  }
  return overlap;
}
