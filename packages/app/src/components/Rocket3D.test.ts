// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { ComponentNode, RocketTree, StaticInfo } from '@online-openrocket/engine';
// buildPieces moved to tree/pieces.ts so Save STL/OBJ/glTF stop pulling in
// react-three-fiber and drei; the camera and marker helpers stay with the view.
import { buildPieces } from '../tree/pieces.js';
import {
  axisMarkers, calloutGadget, cameraBoxExit, cameraFitDistance, exportCamera, fitCameraToBox, FIT_MARGIN, isFittableBox,
  markerVisibility, piecesBounds, shellCrossSpan, SCENE_INK,
} from './Rocket3D.js';

it('S7c-b4 measures asymmetric 3D geometry across the model axis', () => {
  const body = { key: 'body', color: '', geometry: new THREE.BoxGeometry(0.3, 0.1, 0.1) };
  const protrusion = { key: 'fin', color: '', geometry: new THREE.BoxGeometry(0.1, 0.02, 0.02),
    position: [0, 0.07, 0] as [number, number, number] };
  const inner = { key: 'inner', color: '', geometry: new THREE.BoxGeometry(1, 1, 1), innerGlass: true };
  expect(shellCrossSpan([body, protrusion, inner])).toBeCloseTo(2 * Math.hypot(0.08, 0.01), 8);
});

/** The vendored brand primitives (mmr-brand tokens.json `color`). */
const BRAND_COLOR = (JSON.parse(readFileSync(resolve(__dirname, '../../public/brand/tokens.json'), 'utf8')) as {
  color: Record<string, string>;
}).color;

const centerY = (geo: THREE.BufferGeometry): number => {
  geo.computeBoundingBox();
  const c = new THREE.Vector3();
  geo.boundingBox!.getCenter(c);
  return c.y;
};

const base = (extra: ComponentNode[] = []): RocketTree => ({
  name: 't',
  components: [{
    type: 'stage', id: 's', name: 'Sustainer',
    children: [
      { type: 'nosecone', id: 'n', length: 0.07, aftRadius: 0.024, shape: 'ogive' } as ComponentNode,
      {
        type: 'bodytube', id: 'b', length: 0.3, outerRadius: 0.024,
        children: extra,
      } as ComponentNode,
    ],
  } as ComponentNode],
});

// issue 2026-08-11a: shapes drew as fixed ogive/cone regardless of selection.
describe('buildPieces — nose/transition shapes drive the geometry', () => {
  const verts = (tree: RocketTree, keyPrefix: string): Float32Array => {
    const { pieces } = buildPieces(tree);
    const p = pieces.find((pc) => pc.key.startsWith(keyPrefix))!;
    return p.geometry.getAttribute('position').array as Float32Array;
  };
  const maxDiff = (a: Float32Array, b: Float32Array): number => {
    let d = 0;
    for (let i = 0; i < a.length; i++) d = Math.max(d, Math.abs(a[i]! - b[i]!));
    return d;
  };
  const noseTree = (shape: string, param?: number): RocketTree => ({
    name: 't',
    components: [{
      type: 'stage', id: 's',
      children: [
        { type: 'nosecone', id: 'n', length: 0.07, aftRadius: 0.024, shape,
          ...(param !== undefined ? { shapeParameter: param } : {}) } as ComponentNode,
        { type: 'bodytube', id: 'b', length: 0.3, outerRadius: 0.024 } as ComponentNode,
      ],
    } as ComponentNode],
  });
  const transTree = (shape: string): RocketTree => ({
    name: 't',
    components: [{
      type: 'stage', id: 's',
      children: [
        { type: 'bodytube', id: 'b1', length: 0.2, outerRadius: 0.012 } as ComponentNode,
        { type: 'transition', id: 'tr', length: 0.05, foreRadius: 0.012, aftRadius: 0.024, shape } as ComponentNode,
        { type: 'bodytube', id: 'b2', length: 0.2, outerRadius: 0.024 } as ComponentNode,
      ],
    } as ComponentNode],
  });

  it('nose cone: conical differs from ogive', () => {
    expect(maxDiff(verts(noseTree('ogive'), 'nose'), verts(noseTree('conical'), 'nose')))
      .toBeGreaterThan(0.001);
  });

  it('nose cone: shapeParameter changes a power-series profile', () => {
    expect(maxDiff(verts(noseTree('power', 0.25), 'nose'), verts(noseTree('power', 0.75), 'nose')))
      .toBeGreaterThan(0.001);
  });

  it('transition: ogive differs from conical (was always a straight cone)', () => {
    expect(maxDiff(verts(transTree('conical'), 'trans'), verts(transTree('ogive'), 'trans')))
      .toBeGreaterThan(0.0005);
  });

  it('transition lathe spans its fore/aft radii and axial slot', () => {
    const { pieces } = buildPieces(transTree('ogive'));
    const tr = pieces.find((p) => p.key.startsWith('trans'))!;
    tr.geometry.computeBoundingBox();
    const bb = tr.geometry.boundingBox!;
    // Lathe local frame before rotation: axis +Y (0..len), radius in XZ.
    expect(bb.min.y).toBeCloseTo(0, 6);
    expect(bb.max.y).toBeCloseTo(0.05, 6);
    expect(bb.max.x).toBeCloseTo(0.024, 3);
    expect(tr.position![0]).toBeCloseTo(0.2, 9); // fore end at the joint
  });
});

/**
 * Export auto-fit (12 Aug 2026). The R3F canvas cannot be mounted headlessly
 * in this repo, so the framing maths is proven here against numbers derived by
 * hand. fov 40° → tan(20°) = 0.36397023426620234, cot(20°) = 2.747477419454622.
 */
describe('fitCameraToBox — export framing', () => {
  const FOV = 40, TAN20 = Math.tan((40 * Math.PI) / 360);
  const boxOf = (hx: number, hy: number, hz: number, c: [number, number, number] = [0, 0, 0]) =>
    new THREE.Box3(
      new THREE.Vector3(c[0] - hx, c[1] - hy, c[2] - hz),
      new THREE.Vector3(c[0] + hx, c[1] + hy, c[2] + hz),
    );
  const VIEW_Z = new THREE.Vector3(0, 0, -1); // camera on +Z looking at the origin
  const dist = (f: { position: THREE.Vector3; target: THREE.Vector3 }) => f.position.distanceTo(f.target);

  it('Dec21:S3a-b6 fits relative to the live target and aspect', () => {
    const box = boxOf(0.5, 0.025, 0.025, [0.5, 0, 0]);
    const target = new THREE.Vector3(0.4, 0, 0);
    const fitAt = (aspect: number) => cameraFitDistance(box, VIEW_Z, FOV, aspect, target).distance;
    expect(fitAt(1)).toBeCloseTo(FIT_MARGIN * 0.6 / TAN20 + 0.025, 10);
    expect(fitAt(2)).toBeCloseTo(FIT_MARGIN * 0.6 / (2 * TAN20) + 0.025, 10);
  });

  it('Dec21:S3a-14 finds the ray exit even when the orbit target has panned outside the hull', () => {
    const box = boxOf(0.15, 0.06, 0.06);
    const target = new THREE.Vector3(0.2, 0, 0);
    const position = new THREE.Vector3(0.1, 0, 0.05);
    const exit = cameraBoxExit(box, position, target, 0.004)!;
    expect(exit.x).toBeCloseTo(0.07, 10);
    expect(exit.z).toBeCloseTo(0.065, 10);
    expect(cameraBoxExit(box, new THREE.Vector3(0, 0, 0.066), target, 0.004)).toBeNull();
  });
  // How much of the frame the box actually occupies, through a REAL camera:
  // the largest |NDC| any of the eight corners reaches. 1 = touching the edge,
  // 0.5 = filling half the frame. This is the only honest way to compare a
  // fitted camera against an unfitted one — distance alone says nothing.
  const ndcFill = (box: THREE.Box3, cam: THREE.PerspectiveCamera) => {
    let mx = 0, my = 0;
    for (let i = 0; i < 8; i++) {
      const p = new THREE.Vector3(
        i & 1 ? box.max.x : box.min.x,
        i & 2 ? box.max.y : box.min.y,
        i & 4 ? box.max.z : box.min.z,
      ).project(cam);
      mx = Math.max(mx, Math.abs(p.x));
      my = Math.max(my, Math.abs(p.y));
    }
    return { mx, my, max: Math.max(mx, my) };
  };

  it('frames a long thin box on its WIDTH at 16:9, not its height', () => {
    // halfW 5, halfH 0.5, halfD 0.5. Width term: 5 / (tan20 · 16/9) = 7.7272803;
    // height term would be only 0.5 / tan20 = 1.3737387. Camera sits at the
    // larger of the two, plus halfD so the near face is the one that fits.
    const f = fitCameraToBox(boxOf(5, 0.5, 0.5), VIEW_Z, FOV, 16 / 9, 1);
    expect(dist(f)).toBeCloseTo(8.2272802, 5);
    expect(dist(f)).not.toBeCloseTo(1.3737387 + 0.5, 2); // the height-limited answer
    expect(f.position.x).toBe(0);
    expect(f.position.y).toBe(0);
    expect(f.position.z).toBeCloseTo(8.2272802, 5);
  });

  it('frames a tall narrow box on its HEIGHT at the same aspect', () => {
    // halfH 5 → 5 · cot20 = 13.7373871, well past the 0.7727280 width term.
    const f = fitCameraToBox(boxOf(0.5, 5, 0.5), VIEW_Z, FOV, 16 / 9, 1);
    expect(dist(f)).toBeCloseTo(14.2373871, 5);
    expect(dist(f)).not.toBeCloseTo(0.7727280 + 0.5, 2);
  });

  it('a wider export aspect pulls the camera IN, a narrower one pushes it OUT', () => {
    const at = (aspect: number) => dist(fitCameraToBox(boxOf(5, 0.5, 0.5), VIEW_Z, FOV, aspect, 1));
    expect(at(4 / 3)).toBeCloseTo(10.8030403, 5);  // 5 · 3/(4·tan20) + 0.5
    expect(at(16 / 9)).toBeCloseTo(8.2272802, 5);
    expect(at(21 / 9)).toBeCloseTo(6.3874516, 5);  // 5 · 9/(21·tan20) + 0.5
    expect(at(21 / 9)).toBeLessThan(at(16 / 9));
    expect(at(4 / 3)).toBeGreaterThan(at(16 / 9));
  });

  it('preserves the viewing direction exactly and targets the box centre', () => {
    const dir = new THREE.Vector3(1, -2, 3).normalize();
    const f = fitCameraToBox(boxOf(1, 0.2, 0.2, [0.5, 0, 0]), dir, FOV, 16 / 9);
    const back = new THREE.Vector3().subVectors(f.target, f.position).normalize();
    expect(back.x).toBeCloseTo(dir.x, 12);
    expect(back.y).toBeCloseTo(dir.y, 12);
    expect(back.z).toBeCloseTo(dir.z, 12);
    expect(f.target.x).toBeCloseTo(0.5, 12);
    expect(f.target.y).toBeCloseTo(0, 12);
    expect(f.target.z).toBeCloseTo(0, 12);
    // A non-unit direction must frame identically to its normalised twin.
    const scaled = fitCameraToBox(boxOf(1, 0.2, 0.2, [0.5, 0, 0]), dir.clone().multiplyScalar(37), FOV, 16 / 9);
    expect(scaled.position.distanceTo(f.position)).toBeCloseTo(0, 12);
  });

  it('leaves no corner outside the frame — including from a three-quarter view', () => {
    // The regression that matters: project all eight corners through a real
    // camera built from the fit and check the NDC box. margin 1 makes the
    // width-limited corners land exactly on the frame edge.
    const box = boxOf(0.6, 0.05, 0.05, [0.6, 0, 0]);
    const aspect = 16 / 9;
    for (const dir of [VIEW_Z, new THREE.Vector3(-0.6, -0.45, -0.8).normalize()]) {
      const f = fitCameraToBox(box, dir, FOV, aspect, 1);
      const cam = new THREE.PerspectiveCamera(FOV, aspect, 0.001, 100);
      cam.position.copy(f.position);
      cam.lookAt(f.target);
      cam.updateMatrixWorld();
      let maxX = 0, maxY = 0;
      for (let i = 0; i < 8; i++) {
        const p = new THREE.Vector3(
          i & 1 ? box.max.x : box.min.x,
          i & 2 ? box.max.y : box.min.y,
          i & 4 ? box.max.z : box.min.z,
        ).project(cam);
        maxX = Math.max(maxX, Math.abs(p.x));
        maxY = Math.max(maxY, Math.abs(p.y));
      }
      expect(maxX).toBeLessThanOrEqual(1 + 1e-9);
      expect(maxY).toBeLessThanOrEqual(1 + 1e-9);
    }
    // Head-on, the long axis touches the left/right edges exactly.
    const head = fitCameraToBox(box, VIEW_Z, FOV, aspect, 1);
    const cam = new THREE.PerspectiveCamera(FOV, aspect, 0.001, 100);
    cam.position.copy(head.position);
    cam.lookAt(head.target);
    cam.updateMatrixWorld();
    expect(new THREE.Vector3(box.max.x, 0, box.max.z).project(cam).x).toBeCloseTo(1, 9);
  });

  it('applies the margin as pure padding: 1.06 leaves the subject at 1/1.06 of the frame', () => {
    const box = boxOf(0.6, 0.05, 0.05, [0.6, 0, 0]);
    const f = fitCameraToBox(box, VIEW_Z, FOV, 16 / 9, FIT_MARGIN);
    const cam = new THREE.PerspectiveCamera(FOV, 16 / 9, 0.001, 100);
    cam.position.copy(f.position);
    cam.lookAt(f.target);
    cam.updateMatrixWorld();
    expect(new THREE.Vector3(box.max.x, 0, box.max.z).project(cam).x).toBeCloseTo(1 / FIT_MARGIN, 9);
    // 0.6/(tan20·16/9)·1.06 + 0.05
    expect(dist(f)).toBeCloseTo(0.6 * 1.06 / (TAN20 * 16 / 9) + 0.05, 12);
  });

  it('frames a STUBBY rocket larger than doing nothing at all', () => {
    // The regression that would have shipped. 0.37 m long, maxR 0.05, 16:9
    // export, live camera exactly where <Canvas> places it. The old
    // max(widthTerm, heightTerm) + halfD form charged the full depth extent to
    // the widest corner — but the widest corner is not the nearest one — and
    // pushed the camera out to 0.456 m when the live camera already sat at
    // 0.425 m. Net effect of switching the DEFAULT-ON fit on: the rocket got
    // smaller (0.83 of frame vs 0.91). The per-corner bound sits at 0.413 m.
    const len = 0.37, maxR = 0.05, aspect = 16 / 9;
    const box = new THREE.Box3(
      new THREE.Vector3(0, -maxR, -maxR), new THREE.Vector3(len, maxR, maxR));
    const live = new THREE.PerspectiveCamera(FOV, aspect, 0.1, 1000);
    const d = Math.max(len * 1.1, maxR * 6, 0.25); // Rocket3D's own camDist
    live.position.set(len / 2 + d * 0.5, d * 0.45, d * 0.8);
    live.lookAt(len / 2, 0, 0);
    live.updateMatrixWorld();

    const fitted = exportCamera(box, live, aspect);
    const c = box.getCenter(new THREE.Vector3());
    expect(fitted.position.distanceTo(c)).toBeLessThan(live.position.distanceTo(c));
    expect(ndcFill(box, fitted).max).toBeGreaterThan(ndcFill(box, live).max);
    // ...and it is TIGHT, not merely better: the limiting corner lands exactly
    // on the margin, which is what "fit" is supposed to mean.
    expect(ndcFill(box, fitted).max).toBeCloseTo(1 / FIT_MARGIN, 6);
  });

  it('measures a dead-overhead view in the SAME basis three.lookAt builds', () => {
    // Looking straight down `up`, up × back is zero and the roll about the view
    // axis is a free choice — but fitCameraToBox only chooses the MEASURING
    // basis, while cam.lookAt() chooses the rendering one. Substituting an axis
    // put those 90° apart, so a 1 m rocket had its LENGTH measured as frame
    // height and its 4 cm diameter as frame width, filling ~55 % of the frame.
    // Mirroring three's nudge, the length lands across the WIDE screen axis.
    const box = boxOf(0.5, 0.02, 0.02, [0.5, 0, 0]);
    const aspect = 16 / 9;
    const f = fitCameraToBox(box, new THREE.Vector3(0, -1, 0), FOV, aspect, 1);
    const cam = new THREE.PerspectiveCamera(FOV, aspect, 0.001, 100);
    cam.position.copy(f.position);
    cam.lookAt(f.target);
    cam.updateMatrixWorld();
    const fill = ndcFill(box, cam);
    expect(fill.mx).toBeCloseTo(1, 9); // the 1 m length fills the width
    expect(fill.my).toBeLessThan(0.2); // the 4 cm diameter barely uses the height
    expect(f.position.y).toBeGreaterThan(0); // camera overhead, still looking down
  });

  it('never returns NaN or Infinity for a degenerate box or camera', () => {
    const finite = (f: { position: THREE.Vector3; target: THREE.Vector3 }) =>
      [...f.position.toArray(), ...f.target.toArray()].every(Number.isFinite);
    const point = new THREE.Box3(new THREE.Vector3(1, 2, 3), new THREE.Vector3(1, 2, 3));
    const flat = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0, 0));
    expect(finite(fitCameraToBox(point, VIEW_Z, FOV, 16 / 9))).toBe(true);
    expect(dist(fitCameraToBox(point, VIEW_Z, FOV, 16 / 9))).toBeGreaterThan(0);
    expect(finite(fitCameraToBox(new THREE.Box3().makeEmpty(), VIEW_Z, FOV, 16 / 9))).toBe(true);
    expect(finite(fitCameraToBox(flat, VIEW_Z, FOV, 16 / 9))).toBe(true);
    // Hostile camera parameters: zero fov, zero/NaN aspect, zero direction,
    // up parallel to the view (dead overhead), zero margin.
    expect(finite(fitCameraToBox(boxOf(1, 1, 1), VIEW_Z, 0, 16 / 9))).toBe(true);
    expect(finite(fitCameraToBox(boxOf(1, 1, 1), VIEW_Z, FOV, 0))).toBe(true);
    expect(finite(fitCameraToBox(boxOf(1, 1, 1), VIEW_Z, FOV, NaN))).toBe(true);
    expect(finite(fitCameraToBox(boxOf(1, 1, 1), new THREE.Vector3(0, 0, 0), FOV, 16 / 9))).toBe(true);
    expect(finite(fitCameraToBox(boxOf(1, 1, 1), new THREE.Vector3(0, -1, 0), FOV, 16 / 9))).toBe(true);
    expect(finite(fitCameraToBox(boxOf(1, 1, 1), VIEW_Z, FOV, 16 / 9, 0))).toBe(true);
  });
});

describe('exportCamera — the camera the snapshot actually renders through', () => {
  // The live camera as the Canvas sets it up: fov 40, looking at the rocket
  // from a three-quarter angle, near 0.1 (R3F's default).
  const liveCam = (len: number) => {
    const c = new THREE.PerspectiveCamera(40, 4 / 3, 0.1, 1000);
    const d = Math.max(len * 1.1, 0.25);
    c.position.set(len / 2 + d * 0.5, d * 0.45, d * 0.8);
    c.lookAt(len / 2, 0, 0);
    c.updateMatrixWorld();
    return c;
  };
  const rocketBox = (len: number, r: number) =>
    new THREE.Box3(new THREE.Vector3(0, -r, -r), new THREE.Vector3(len, r, r));
  const cornersInside = (box: THREE.Box3, cam: THREE.PerspectiveCamera) => {
    const f = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    for (let i = 0; i < 8; i++) {
      const p = new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y,
        i & 4 ? box.max.z : box.min.z);
      if (!f.containsPoint(p)) return false;
    }
    return true;
  };

  it('keeps a 5 cm rocket in frame — the fit distance falls inside the live near plane', () => {
    const box = rocketBox(0.05, 0.006);
    const src = liveCam(0.05);
    const cam = exportCamera(box, src, 7680 / 4320);
    // The fit pulls in to ~4 cm, well inside the live camera's 0.1 m near
    // plane: without the recomputed planes this export would have been blank.
    expect(cam.position.distanceTo(new THREE.Vector3(0.025, 0, 0))).toBeLessThan(0.1);
    expect(cam.near).toBeLessThan(0.1);
    expect(cam.near).toBeGreaterThan(0);
    expect(cam.far).toBeGreaterThan(cam.near);
    expect(cornersInside(box, cam)).toBe(true);
  });

  it('keeps a 4 m rocket in frame and preserves the live viewing angle', () => {
    const box = rocketBox(4, 0.08);
    const src = liveCam(4);
    const cam = exportCamera(box, src, 7680 / 4320);
    expect(cornersInside(box, cam)).toBe(true);
    const before = src.getWorldDirection(new THREE.Vector3());
    const after = cam.getWorldDirection(new THREE.Vector3());
    expect(after.x).toBeCloseTo(before.x, 12);
    expect(after.y).toBeCloseTo(before.y, 12);
    expect(after.z).toBeCloseTo(before.z, 12);
    // ...and the live camera is untouched: the export uses a throwaway.
    expect(src.position.toArray()).toEqual(liveCam(4).position.toArray());
    expect(src.near).toBe(0.1);
    expect(src.aspect).toBe(4 / 3);
  });

  it('fills the export aspect, not the on-screen one', () => {
    // Same rocket, same live camera, two export shapes: the 21:9 frame must
    // sit closer than the 4:3 one or the extra width is wasted.
    const box = rocketBox(1.2, 0.03);
    const src = liveCam(1.2);
    const wide = exportCamera(box, src, 21 / 9);
    const square = exportCamera(box, src, 4 / 3);
    const c = box.getCenter(new THREE.Vector3());
    expect(wide.aspect).toBeCloseTo(21 / 9, 12);
    expect(wide.position.distanceTo(c)).toBeLessThan(square.position.distanceTo(c));
    expect(cornersInside(box, wide)).toBe(true);
    expect(cornersInside(box, square)).toBe(true);
  });
});

describe('piecesBounds — what the export frames', () => {
  it('spans the whole rocket in world space, fins and all', () => {
    const withFins = base([{
      type: 'trapezoidfinset', id: 'f', finCount: 3, rootChord: 0.04, tipChord: 0.02,
      sweep: 0.02, height: 0.03, position: { method: 'bottom', offset: 0 },
    } as ComponentNode]);
    const { pieces, totalLen, maxR } = buildPieces(withFins);
    const box = piecesBounds(pieces);
    // Nose tip at x=0, aft end at nose 0.07 + tube 0.3.
    expect(box.min.x).toBeCloseTo(0, 6);
    expect(box.max.x).toBeCloseTo(totalLen, 6);
    // Radially: body 0.024 + fin height 0.03 = maxR, on the +Y fin at angle 0.
    expect(box.max.y).toBeCloseTo(maxR, 4);
    expect(box.min.y).toBeGreaterThanOrEqual(-maxR - 1e-9);
    expect(box.isEmpty()).toBe(false);
  });

  it('grows to cover an off-axis booster', () => {
    const withBooster = base([{
      type: 'parallelstage', id: 'ps', instanceCount: 2, radiusOffset: 0,
      radiusMethod: 'relative', angleOffset: 0,
      position: { method: 'bottom', offset: 0 },
      children: [{ type: 'bodytube', id: 'bb', length: 0.2, outerRadius: 0.012 } as ComponentNode],
    } as ComponentNode]);
    const core = piecesBounds(buildPieces(base()).pieces);
    const box = piecesBounds(buildPieces(withBooster).pieces);
    // Booster centres sit at ±0.036, so the box reaches 0.036 + 0.012.
    expect(box.max.y).toBeCloseTo(0.048, 4);
    expect(box.min.y).toBeCloseTo(-0.048, 4);
    expect(box.max.y).toBeGreaterThan(core.max.y);
  });

  it('is empty for an empty rocket (the caller must not fit to it)', () => {
    expect(piecesBounds([]).isEmpty()).toBe(true);
  });
});

describe('isFittableBox — the NaN box Box3.isEmpty() waves straight through', () => {
  // One NaN field on one component is enough: it survives the shape profile,
  // the lathe vertices, the geometry bounding box and the union.
  const nanNose = (): RocketTree => ({
    name: 't',
    components: [{
      type: 'stage', id: 's',
      children: [
        { type: 'nosecone', id: 'n', length: NaN, aftRadius: 0.024, shape: 'ogive' } as ComponentNode,
        { type: 'bodytube', id: 'b', length: 0.3, outerRadius: 0.024 } as ComponentNode,
      ],
    } as ComponentNode],
  });

  // three's computeBoundingBox() console.errors on NaN AND dumps the entire
  // geometry object with it — ~60 lines of noise per call, in the one suite
  // where producing that NaN is the whole point. Silenced here only.
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  /**
   * REWRITTEN 2026-09-08b. Both tests here used to reach the camera by putting
   * `length: NaN` on a nose cone, and that route is now CLOSED at the source:
   * `tree/nodeNum.ts` treats a non-finite field as absent, so `nanNose()` builds
   * a perfectly ordinary rocket at the default length. The old assertions
   * failed, which is the correct outcome and the reason the fix was worth
   * making — a NaN on a node used to reach three.js, the STL and the camera.
   *
   * `isFittableBox` STAYS and stays tested, because it guards the box rather
   * than the node: `pieces.ts` still casts `points` without validating its rows
   * (docs/AUDIT.md), and three's own bounding-box maths can produce a non-finite
   * result from finite input on a degenerate mesh. So the box is now poisoned
   * DIRECTLY, which is the honest way to test a guard on a box.
   */
  it('a NaN field on a node no longer reaches the geometry at all', () => {
    const box = piecesBounds(buildPieces(nanNose()).pieces);
    expect(Number.isNaN(box.min.x)).toBe(false);
    expect(isFittableBox(box)).toBe(true);
    // It fell back to the schema default rather than vanishing: the nose is
    // still drawn, so the user gets a rocket instead of a hole.
    expect(buildPieces(nanNose()).pieces.length).toBe(2);
  });

  it('catches a NaN box that reports itself NON-empty', () => {
    // Poisoned directly — see the note above.
    const box = new THREE.Box3(
      new THREE.Vector3(NaN, NaN, NaN), new THREE.Vector3(NaN, NaN, NaN));
    expect(Number.isNaN(box.min.x)).toBe(true);
    // The trap the old `!box.isEmpty()` guard fell into: isEmpty() is
    // `max.x < min.x || ...`, and every comparison against NaN is false, so a
    // thoroughly poisoned box swears it is a perfectly good one.
    expect(box.isEmpty()).toBe(false);
    expect(isFittableBox(box)).toBe(false);
  });

  it('is guarding against a real NaN camera, not a hypothetical one', () => {
    const box = new THREE.Box3(
      new THREE.Vector3(0, 0, 0), new THREE.Vector3(NaN, 0.048, 0.048));
    const f = fitCameraToBox(box, new THREE.Vector3(0, 0, -1), 40, 16 / 9);
    // Fit it anyway and the export renders through a camera at nowhere, with
    // nothing logged — a blank PNG is the only symptom the user ever sees.
    expect([...f.position.toArray(), ...f.target.toArray()].some((v) => Number.isNaN(v))).toBe(true);
    // Which is why the caller must ask first.
    expect(isFittableBox(box)).toBe(false);
  });

  it('passes a healthy rocket, rejects empty and infinite ones', () => {
    expect(isFittableBox(piecesBounds(buildPieces(base()).pieces))).toBe(true);
    expect(isFittableBox(piecesBounds([]))).toBe(false);
    expect(isFittableBox(new THREE.Box3().makeEmpty())).toBe(false);
    // Infinity is just as fatal to the camera as NaN, and — on the max side —
    // just as invisible to isEmpty().
    expect(isFittableBox(new THREE.Box3(
      new THREE.Vector3(0, 0, 0), new THREE.Vector3(Infinity, 1, 1)))).toBe(false);
  });
});

describe('buildPieces — off-axis pods (Phase 2)', () => {
  it('renders the core rocket unchanged when there are no pods', () => {
    const { pieces } = buildPieces(base());
    // nose + body, both on the centerline.
    expect(pieces.length).toBe(2);
    expect(pieces.every((p) => p.position && p.position[1] === 0)).toBe(true);
  });

  it('adds one off-axis chain per booster instance, ringed around the body', () => {
    const withBooster = base([{
      type: 'parallelstage', id: 'ps', instanceCount: 2, radiusOffset: 0,
      radiusMethod: 'relative', angleOffset: 0,
      position: { method: 'bottom', offset: 0 },
      children: [{ type: 'bodytube', id: 'bb', length: 0.2, outerRadius: 0.012 } as ComponentNode],
    } as ComponentNode]);
    const { pieces, maxR } = buildPieces(withBooster);

    // 2 core (nose+body) + 2 booster bodies (one per instance).
    expect(pieces.length).toBe(4);
    // Booster pieces are baked (no position field — geometry is in world space).
    const boosters = pieces.filter((p) => !p.position);
    expect(boosters.length).toBe(2);

    // RELATIVE radius: offset(0) + parentR(0.024) + podBoundingR(0.012) = 0.036.
    // The two instances (angle 0 and π) sit at +0.036 and -0.036 on the Y axis.
    const ys = boosters.map((p) => centerY(p.geometry)).sort((a, b) => a - b);
    expect(ys[0]).toBeCloseTo(-0.036, 4);
    expect(ys[1]).toBeCloseTo(0.036, 4);
    // Camera framing radius grows to include the off-axis booster.
    expect(maxR).toBeGreaterThanOrEqual(0.036);
  });

  it('draws fins on a booster (recurses the pod chain)', () => {
    const withFinnedBooster = base([{
      type: 'parallelstage', id: 'ps', instanceCount: 1, radiusOffset: 0.01,
      radiusMethod: 'relative', angleOffset: 0,
      position: { method: 'bottom', offset: 0 },
      children: [{
        type: 'bodytube', id: 'bb', length: 0.2, outerRadius: 0.012,
        children: [{
          type: 'trapezoidfinset', id: 'f', finCount: 3, rootChord: 0.04, tipChord: 0.02,
          sweep: 0.02, height: 0.03, position: { method: 'bottom', offset: 0 },
        } as ComponentNode],
      } as ComponentNode],
    } as ComponentNode]);
    const { pieces } = buildPieces(withFinnedBooster);
    // nose + body + 1 booster body + 3 booster fins.
    expect(pieces.filter((p) => p.key.startsWith('fin')).length).toBe(3);
  });
});

/**
 * Floating CG/CP callout beside the hull (2026-08-21c, after RocketForge).
 * The R3F canvas cannot mount here, so the gadget's numbers — the only part
 * with any logic — are pinned through the pure helper.
 */
describe('calloutGadget — the offset CG/CP gadget', () => {
  const MAX_R = 0.024, LEN = 0.37;
  // markerR = max(0.37·0.015, 0.024·0.35) = 0.0084 — the marker-sphere rule.
  const MARKER_R = 0.0084;
  const infoOf = (over: Partial<StaticInfo> = {}): StaticInfo => ({
    length: LEN, lengthAerodynamic: LEN, mass: 0.12, massEmpty: 0.1, cgEmpty: 0.21, cg: 0.2, cp: 0.28,
    rotationalInertia: 1.2e-4, longitudinalInertia: 3.4e-3,
    rotationalInertiaEmpty: 1.0e-4, longitudinalInertiaEmpty: 3.0e-3,
    cna: 10, stabilityCalibers: 1.67, refDiameter: 0.048, warnings: 0, warningTexts: [],
    ...over,
  });

  it('floats the spheres at the TRUE axial stations, clear of the hull', () => {
    const g = calloutGadget(infoOf(), MAX_R, LEN)!;
    expect(g.off).toBeCloseTo(MAX_R + MARKER_R * 2.2, 12);
    expect(g.r).toBeCloseTo(MARKER_R * 0.55, 12);
    expect(g.cg!.pos).toEqual([0.2, 0, g.off]);
    expect(g.cp!.pos).toEqual([0.28, 0, g.off]);
    // Margin readout sits midway between the spheres, on the same column.
    expect(g.margin!.pos[0]).toBeCloseTo(0.24, 12);
    expect(g.margin!.pos[2]).toBeCloseTo(g.off, 12);
  });

  it('J4 r2 S2-b1 withholds the reduced-loadout stability verdict when motors are omitted', () => {
    expect(calloutGadget(infoOf(), MAX_R, LEN, 'cal', ['Mount'])).toBeNull();
  });

  it('labels CG in neutral ink and CP in the brand orange', () => {
    const g = calloutGadget(infoOf(), MAX_R, LEN)!;
    expect(g.cg).toMatchObject({ text: 'CG', color: '#f6faff' });
    expect(g.cp).toMatchObject({ text: 'CP', color: '#ff6509' });
  });

  it('formats the margin and colors it by stability state (dark-theme hexes)', () => {
    // v0.105: the verdict is carried by a GLYPH and a WORD as well as the
    // colour — the same string the 2D schematic builds. It used to be the bare
    // number, so the whole under/over/ok distinction rode on three hexes and
    // vanished for a red-green colour-blind reader in the one view people
    // rotate to inspect a build.
    const at = (cal: number) => calloutGadget(infoOf({ stabilityCalibers: cal }), MAX_R, LEN)!.margin!;
    expect(at(1.67)).toMatchObject({ text: '✓ 1.67 cal — ok', color: '#6fd39a' });
    // Re-pinned for mmr-brand 1.0.3: danger-dark is #FF9EA5 (was #FF8A93).
    expect(at(0.42)).toMatchObject({ text: '⚠ 0.42 cal — under-stable', color: '#ff9ea5' });
    expect(at(0.42).color).toBe(BRAND_COLOR['danger-dark']);
    expect(at(3.5)).toMatchObject({ text: '△ 3.50 cal — over-stable', color: '#ffb23e' });
    expect(calloutGadget({ ...infoOf({ stabilityCalibers: 0.85 }), stabilityFloorCal: 0.67 }, MAX_R, LEN)!.margin)
      .toMatchObject({ text: '△ 0.85 cal — short-rocket caution', color: BRAND_COLOR['warning-dark'] });
  });

  it('skips the margin when stability is unknown, the whole gadget without CG+CP', () => {
    expect(calloutGadget(infoOf({ stabilityCalibers: NaN }), MAX_R, LEN)!.margin).toBeNull();
    expect(calloutGadget(null, MAX_R, LEN)).toBeNull();
    expect(calloutGadget(infoOf({ cg: NaN }), MAX_R, LEN)).toBeNull();
    expect(calloutGadget(infoOf({ cp: Infinity }), MAX_R, LEN)).toBeNull();
  });

  it('marks no CP for a design with no aerodynamic force (audit 2026-09-22)', () => {
    // The kernel's cp 0 on a bare body tube: the gadget dropped the margin
    // there and still hung a CP sphere level with the nose tip.
    const g = calloutGadget(infoOf({ cp: 0, cna: 0 }), MAX_R, LEN)!;
    expect(g.cg!.pos).toEqual([0.2, 0, g.off]);
    expect(g.cp).toBeNull();
    expect(g.margin).toBeNull();
  });

  it('S8-b1 keeps the CP callout and hides the CG and margin at zero mass', () => {
    const info = infoOf({ mass: 0 });
    const g = calloutGadget(info, MAX_R, LEN)!;
    expect(g.cg).toBeNull();
    expect(g.cp?.pos[0]).toBe(info.cp);
    expect(g.margin).toBeNull();
    expect(axisMarkers(info)).toEqual({ cg: null, cp: info.cp });
  });
});

describe('axisMarkers — the two on-axis spheres', () => {
  const infoOf = (over: Partial<StaticInfo> = {}): StaticInfo => ({
    length: 0.37, lengthAerodynamic: 0.37, mass: 0.12, massEmpty: 0.1, cgEmpty: 0.21, cg: 0.2, cp: 0.28,
    rotationalInertia: 1.2e-4, longitudinalInertia: 3.4e-3,
    rotationalInertiaEmpty: 1.0e-4, longitudinalInertiaEmpty: 3.0e-3,
    cna: 10, stabilityCalibers: 1.67, refDiameter: 0.048, warnings: 0, warningTexts: [],
    ...over,
  });

  it('sits the spheres at the CG and the shown (swept) CP', () => {
    expect(axisMarkers(infoOf())).toEqual({ cg: 0.2, cp: 0.28 });
    expect(axisMarkers(infoOf({ cpWorst: 0.26, cnaWorst: 9 }))).toEqual({ cg: 0.2, cp: 0.26 });
  });

  it('puts no CP sphere on the nose tip when there is no aerodynamic force', () => {
    expect(axisMarkers(infoOf({ cp: 0, cna: 0 }))).toEqual({ cg: 0.2, cp: null });
  });

  it('draws nothing it has no finite number for', () => {
    expect(axisMarkers(null)).toEqual({ cg: null, cp: null });
    expect(axisMarkers(infoOf({ cg: NaN, cp: NaN }))).toEqual({ cg: null, cp: null });
  });
});

/**
 * S5 materials pass (2026-08-21c): inner tubes render as pieces, a loaded
 * motor case seats at its mount's aft end, and the external shell is flagged
 * translucent so both show through.
 */
describe('buildPieces — inner tubes and loaded motors (S5)', () => {
  // Inner tube seated at the bottom of the 0.3 m body tube that starts at the
  // nose joint (0.07): start = 0.07 + 0.3 − 0.07 = 0.3, centre 0.335.
  const mountTree = (extra: Partial<ComponentNode> = {}): RocketTree => base([{
    type: 'innertube', id: 'mt', length: 0.07, outerRadius: 0.012,
    position: { method: 'bottom', offset: 0 },
    ...extra,
  } as ComponentNode]);

  it('renders a motor mount tube inside the body', () => {
    const { pieces } = buildPieces(mountTree());
    const inner = pieces.filter((p) => p.key.startsWith('inner'));
    expect(inner.length).toBe(1);
    expect(inner[0]!.position![0]).toBeCloseTo(0.335, 9);
    expect(inner[0]!.position![1]).toBe(0);
    inner[0]!.geometry.computeBoundingBox();
    const bb = inner[0]!.geometry.boundingBox!;
    // Cylinder local frame before rotation: axis +Y, radius in XZ.
    expect(bb.max.x).toBeCloseTo(0.012, 6);
    expect(bb.max.y).toBeCloseTo(0.035, 6);
  });

  it("seats a loaded motor flush at the mount's aft end, launch orange", () => {
    const { pieces } = buildPieces(mountTree(), { mt: { length: 0.055, diameter: 0.018 } });
    const motor = pieces.filter((p) => p.key.startsWith('motor'));
    expect(motor.length).toBe(1);
    // Mount aft end at 0.37: motor spans 0.315..0.37, centre 0.3425.
    expect(motor[0]!.position![0]).toBeCloseTo(0.3425, 9);
    // The brand Launch fill (#bb4100), held to the vendored tokens.json.
    expect(motor[0]!.color).toBe(BRAND_COLOR.action);
    // No motors prop, or a motor on some other mount: no case drawn.
    expect(buildPieces(mountTree()).pieces.some((p) => p.key.startsWith('motor'))).toBe(false);
    expect(buildPieces(mountTree(), { other: { length: 0.055, diameter: 0.018 } })
      .pieces.some((p) => p.key.startsWith('motor'))).toBe(false);
  });

  it('draws one tube and one motor per cluster position', () => {
    const { pieces } = buildPieces(mountTree({ cluster: 'double' } as Partial<ComponentNode>),
      { mt: { length: 0.055, diameter: 0.018 } });
    const inner = pieces.filter((p) => p.key.startsWith('inner'));
    const motor = pieces.filter((p) => p.key.startsWith('motor'));
    expect(inner.length).toBe(2);
    expect(motor.length).toBe(2);
    // 'double' at separation 2·0.012: tube centres at y = ±0.012.
    const ys = inner.map((p) => p.position![1]).sort((a, b) => a - b);
    expect(ys[0]).toBeCloseTo(-0.012, 9);
    expect(ys[1]).toBeCloseTo(0.012, 9);
  });

  it('min-diameter: a motor keyed to a body tube seats at the tube aft end', () => {
    const { pieces } = buildPieces(base(), { b: { length: 0.07, diameter: 0.024 } });
    const motor = pieces.filter((p) => p.key.startsWith('motor'));
    expect(motor.length).toBe(1);
    // Tube spans 0.07..0.37: motor spans 0.3..0.37, centre 0.335.
    expect(motor[0]!.position![0]).toBeCloseTo(0.335, 9);
  });

  it('flags the external shell translucent, internals and fins opaque', () => {
    const withFins = base([
      { type: 'innertube', id: 'mt', length: 0.07, outerRadius: 0.012,
        position: { method: 'bottom', offset: 0 } } as ComponentNode,
      { type: 'trapezoidfinset', id: 'f', finCount: 3, rootChord: 0.04, tipChord: 0.02,
        sweep: 0.02, height: 0.03, position: { method: 'bottom', offset: 0 } } as ComponentNode,
    ]);
    const { pieces } = buildPieces(withFins, { mt: { length: 0.055, diameter: 0.018 } });
    const byPrefix = (pre: string) => pieces.filter((p) => p.key.startsWith(pre));
    expect(byPrefix('nose').every((p) => p.translucent === true)).toBe(true);
    expect(byPrefix('body').every((p) => p.translucent === true)).toBe(true);
    expect(byPrefix('inner').every((p) => !p.translucent)).toBe(true);
    expect(byPrefix('motor').every((p) => !p.translucent)).toBe(true);
    expect(byPrefix('fin').every((p) => !p.translucent)).toBe(true);
  });
});

/**
 * A tester asked for the CG/CP markers to be optional on the 3D view — the
 * shell is what he wanted to look at. The canvas cannot be mounted here (see
 * the note at the top of this file), so what is testable is the decision.
 */
describe('markerVisibility — what the 3D view draws on top of the rocket', () => {
  it('an unset preference draws BOTH, exactly as the view always has', () => {
    // Load-bearing: every stored preferences blob written before this existed
    // has no such field, and none of them may change what they show.
    expect(markerVisibility(undefined)).toEqual({ axis: true, callout: true });
    expect(markerVisibility('both')).toEqual({ axis: true, callout: true });
  });

  it('off clears the shell completely', () => {
    expect(markerVisibility('off')).toEqual({ axis: false, callout: false });
  });

  it('the two marker systems are independent', () => {
    // The spheres on the axis and the floating callout beside the hull are
    // separate drawings, and wanting one without the other is a real request.
    expect(markerVisibility('axis')).toEqual({ axis: true, callout: false });
    expect(markerVisibility('callout')).toEqual({ axis: false, callout: true });
  });

  it('an unrecognised stored value falls back to showing everything', () => {
    expect(markerVisibility('nonsense')).toEqual({ axis: true, callout: true });
  });
});

/**
 * v0.103 — a rail button stands off the tube by its OWN total height.
 *
 * This view carried the literal `const bh = 0.0097;` — the kernel
 * constructor's default — so every button drew the same height whatever the
 * user typed or the file said, while the side view used twice the radius and
 * the aft view used the outer diameter. All three now read `totalHeight`, the
 * dimension the kernel actually flies (RailButtonCalc.java:57-60 makes
 * totalHeight x OD the drag reference area).
 */
describe('buildPieces — rail button standoff is its own total height', () => {
  const btnTree = (extra: Partial<ComponentNode> = {}): RocketTree => base([{
    type: 'railbutton', id: 'rb', outerDiameter: 0.0097,
    angleOffset: 0, position: { method: 'middle', offset: 0 },
    ...extra,
  } as ComponentNode]);

  /** Cylinder axis is +Y before rotation, so bb.max.y is HALF the height. */
  const drawnHeight = (tree: RocketTree): number => {
    const { pieces } = buildPieces(tree);
    const rb = pieces.filter((p) => p.key.startsWith('rbtn'));
    expect(rb).toHaveLength(1);
    rb[0]!.geometry.computeBoundingBox();
    return 2 * rb[0]!.geometry.boundingBox!.max.y;
  };

  it('draws a tall button tall and a short one short', () => {
    // Std 1515 RB (11.42 mm) and Std 1010 RB (7.56 mm), both real parts from
    // OpenRocket's own RailButton_Database.orc. Under the old literal these two
    // drew identically, at 9.7 mm.
    expect(drawnHeight(btnTree({ totalHeight: 0.01142 }))).toBeCloseTo(0.01142, 9);
    expect(drawnHeight(btnTree({ totalHeight: 0.00756 }))).toBeCloseTo(0.00756, 9);
  });

  it('places the cylinder centre half its height off the surface', () => {
    // Body radius 0.024, mount angle 0 => +y. A button that stands 11.42 mm
    // proud has its centre 5.71 mm above the tube.
    const { pieces } = buildPieces(btnTree({ totalHeight: 0.01142 }));
    const rb = pieces.find((p) => p.key.startsWith('rbtn'))!;
    expect(rb.position![1]).toBeCloseTo(0.024 + 0.01142 / 2, 9);
    expect(rb.position![2]).toBeCloseTo(0, 9);
  });

  it('keeps the kernel constructor value when the button states no height', () => {
    expect(drawnHeight(btnTree())).toBeCloseTo(0.0097, 9);
  });
});

describe('the view draws each part with its surface finish (N062)', () => {
  it('takes roughness and metalness from pieceMaterial, the map the GLB shares', () => {
    // The material is JSX, which this suite does not mount: hold the source to
    // the shared map, so the view and the .glb cannot drift apart again.
    const src = readFileSync(resolve('src/components/Rocket3D.tsx'), 'utf8');
    expect(src).toMatch(/<meshStandardMaterial color=\{p\.color\} \{\.\.\.pieceMaterial\(p\)\}/);
    expect(src).not.toMatch(/roughness=\{0\.6\}/);
  });

  it('a fin with a shaped section and fillets still frames by maxR', () => {
    const { pieces, maxR } = buildPieces(base([{
      type: 'trapezoidfinset', id: 'f', finCount: 3, rootChord: 0.04, tipChord: 0.02, sweep: 0.02,
      height: 0.03, crossSection: 'airfoil', filletRadius: 0.004, position: { method: 'bottom', offset: 0 },
    } as ComponentNode]));
    expect(pieces.filter((p) => p.key.startsWith('fin'))).toHaveLength(3);
    const box = piecesBounds(pieces);
    expect(box.max.y).toBeCloseTo(maxR, 4);
  });
});

describe('3D scene inks are the vendored brand values', () => {
  // three.js takes colour strings; Rocket3D reads them from tokens.json (no
  // hex copy since mmr-brand 1.0.3, whose danger-dark the old literal had
  // missed). This holds which brand primitive each role takes.
  const c = BRAND_COLOR;

  it('markers, rings, glows and margin inks', () => {
    expect(SCENE_INK).toEqual({
      margin: { ok: c['success-dark'], over: c['warning-dark'], 'short-ok': c['warning-dark'], under: c['danger-dark'] },
      cp: c.orange, cpGlow: c['action-active'],
      cg: c.paper, cgGlow: c.control,
      ring: c.navy, halo: c.paper,
    });
  });

  // WCAG ratios behind the ring + halo design (SCENE_INK's comment): every
  // stage ground and the motor meet a marker edge at 3:1 or more.
  it('every marker meets every ground at 3:1 through its fill, ring or halo', () => {
    const lum = (h: string) => {
      const v = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
        .map((s) => s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
      return 0.2126 * v[0]! + 0.7152 * v[1]! + 0.0722 * v[2]!;
    };
    const ratio = (a: string, b: string) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return (x! + 0.05) / (y! + 0.05);
    };
    const grounds = [c.mist!, c.white!, c.navy!, c.action!]; // light stage, Daylight, dark stage, motor
    for (const fill of [SCENE_INK.cp, SCENE_INK.cg]) {
      for (const g of grounds) {
        const best = Math.max(ratio(fill, g), ratio(SCENE_INK.ring, g), ratio(SCENE_INK.halo, g));
        expect(best, `${fill} on ${g}`).toBeGreaterThanOrEqual(3);
      }
      // The fill itself reads against the ring right behind it.
      expect(ratio(fill, SCENE_INK.ring), fill).toBeGreaterThanOrEqual(3);
    }
  });
});
