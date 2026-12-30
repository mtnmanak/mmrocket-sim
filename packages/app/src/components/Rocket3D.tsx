import { effectiveSafetyLimits } from '../services/safetyLimits.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import type { RocketTree, StaticInfo } from '@online-openrocket/engine';
import { buildPieces, isShellPiece, pieceMaterial, type MotorDims, type Piece } from '../tree/pieces.js';
import { hiddenPartIds } from '../tree/partVisibility.js';
import { FIN_DRAWING_OMISSION_NOTE, hasOversizedFinOutline } from '../tree/finOutline.js';
import { combinedFinOutlineProblem } from '../tree/sanitize.js';
import {
  downloadImage, IMAGE_FORMAT_EXT, snapshotWithHeader,
  type ExportData, type ImageFormat,
} from '../services/schematicExport.js';
import { captureExportDownloadFallback } from '../services/saveFile.js';
import { noteText } from '../services/noteField.js';
import { useExportAttempt } from '../hooks/useExportFeedback.js';
import { rocketFileStem } from '../services/fileName.js';
import { surfaceOmissionNotes } from '../services/meshExportNotes.js';
import { usePrefs } from '../prefs/PrefsContext.js';
import {
  formatStability, hasAerodynamicForce, hasLoadedCg, shownCp, shownStability, stabilityState,
  type DesignStaticInfo, type StabilityState, type StabilityUnit,
} from '../services/simReport.js';
import { stabilityReadout } from './stabilityWording.js';
import { ImageExportMenu, type ImageExportOptions } from './ImageExportMenu.js';
import tokens from 'virtual:mmr-brand-tokens';

/**
 * 3D rocket view (react-three-fiber). Geometry is generated from the
 * component tree: lathe profiles for nose cones and transitions (kernel-exact
 * shape math), cylinders for tubes, fins placed at their instance angles —
 * shaped by their cross-section, with any root fillets (tree/finSurface.ts) —
 * each part's material following its surface finish. The external shell is slightly translucent so motor mounts
 * and loaded motors read inside (S5), and a floating CG/CP callout hangs
 * beside the hull (2026-08-21c).
 * Rocket axis = +X (nose tip at x=0, aft increasing), matching the engine.
 *
 * THE GEOMETRY ITSELF LIVES IN `tree/pieces.ts`, not here. It is shared with
 * File > Save STL and the OBJ/glTF exporters, none of which mount a canvas —
 * leaving it in this module made those three paths download @react-three/fiber
 * and @react-three/drei (3.6 MB) to write a file. The re-exports below keep
 * the old import path working while callers move.
 */

/**
 * The identity position/rotation for a piece that carries none of its own:
 * ONE shared tuple rather than two fresh `[0, 0, 0]` arrays per mesh per render
 * (audit 2026-09-22). R3F copies the values out and never writes to the array.
 */
const ZERO3: [number, number, number] = [0, 0, 0];

/** One size rule for the on-axis marker spheres AND the callout gadget. */
const markerRadius = (totalLen: number, maxR: number): number =>
  Math.max(totalLen * 0.015, maxR * 0.35);

/**
 * Brand colours for the 3D scene (three.js takes colour strings, not CSS
 * variables), read from the vendored brand/tokens.json at build time — no
 * hex copy here, so a brand re-sync moves them (mmr-brand 1.0.3 lightened
 * danger-dark to #FF9EA5, which the under-stable readout follows). Rocket3D.test
 * holds which primitive each role takes.
 *
 * The scene has NO background of its own: the canvas is transparent over
 * `.rocket-stage`, which is mist #E5F0F8 in light, white under Daylight and
 * navy #03254F in dark. So no single marker fill clears 3:1 everywhere (the
 * brand orange is 2.55 on mist, 2.95 on white), and the CP can also sit over
 * the orange motor (drawn on top, depthTest off). Each marker therefore
 * carries a navy RING and a paper HALO behind its fill (MarkerBall): on mist
 * or white the navy ring separates it (13.1 / 15.0), on navy the paper halo
 * does (14.5), and over the #BB4100 motor the paper halo does (5.18). The
 * fill reads against the ring: CP orange 5.15 on navy, CG paper 14.5.
 *
 * The margin readout is TEXT drawn with its own navy halo (labelTexture), so
 * its ground is that halo in every theme, and the brand's DARK status values
 * (success-dark, warning-dark, danger-dark) are the legible set.
 */
const BRAND = tokens.color;
export const SCENE_INK = {
  margin: {
    ok: BRAND['success-dark'],
    over: BRAND['warning-dark'],
    'short-ok': BRAND['warning-dark'],
    // 7.74:1 on the navy halo (the 1.0.2 #FF8A93 was 6.74).
    under: BRAND['danger-dark'],
  } satisfies Record<StabilityState, string>,
  /** CP: the brand orange (CHECKLIST: orange marks the CP); its glow is the Launch ramp's darkest step. */
  cp: BRAND.orange,
  cpGlow: BRAND['action-active'],
  /** CG: brand paper, so the two never read as one; its glow and the gadget connector are control slate. */
  cg: BRAND.paper,
  cgGlow: BRAND.control,
  /** Behind every marker: the navy ring, then the paper halo (see above). */
  ring: BRAND.navy,
  halo: BRAND.paper,
} as const;
const MARGIN_COLOR: Record<StabilityState, string> = SCENE_INK.margin;
const { cg: CG_COLOR, cgGlow: CG_GLOW, cp: CP_COLOR, cpGlow: CP_GLOW } = SCENE_INK;

/**
 * A marker sphere drawn on top of the hull, with the navy ring and paper halo
 * behind it (SCENE_INK). Spheres project to discs from every angle, so two
 * larger flat-shaded spheres drawn first read as rings around the fill.
 */
function MarkerBall({ position, r, color, glow, order }: {
  position: [number, number, number]; r: number; color: string; glow: string; order: number;
}) {
  return (
    <group position={position}>
      <mesh renderOrder={order}>
        <sphereGeometry args={[r * 1.36, 24, 24]} />
        <meshBasicMaterial color={SCENE_INK.halo} depthTest={false} transparent />
      </mesh>
      <mesh renderOrder={order + 0.1}>
        <sphereGeometry args={[r * 1.2, 24, 24]} />
        <meshBasicMaterial color={SCENE_INK.ring} depthTest={false} transparent />
      </mesh>
      <mesh renderOrder={order + 0.2}>
        <sphereGeometry args={[r, 24, 24]} />
        <meshStandardMaterial color={color} emissive={glow} depthTest={false} transparent />
      </mesh>
    </group>
  );
}

export interface CalloutGadget {
  /** Radial (z) offset of the gadget column, clear of the hull. */
  off: number;
  /** Gadget sphere radius — smaller than the on-axis markers. */
  r: number;
  cg: { pos: [number, number, number]; text: string; color: string } | null;
  /** Null when the design generates no aerodynamic normal force — see
   *  hasAerodynamicForce: there is no CP to mark, only the kernel's 0. */
  cp: { pos: [number, number, number]; text: string; color: string } | null;
  /** Margin readout between the spheres; null when stability is unknown. */
  margin: { pos: [number, number, number]; text: string; color: string } | null;
}

/**
 * Floating CG/CP callout beside the rocket (the owner, 2026-08-21c: "RocketForge
 * also uses callouts in 3D and it looks slick"): the two spheres sit at the
 * TRUE axial stations, offset radially clear of the hull, with the static
 * margin between them. Pure so the numbers are provable — the R3F canvas
 * cannot mount in tests.
 */
/**
 * Which of the 3D view's two marker systems to draw. Pure and exported
 * because the R3F canvas cannot be mounted in this test environment (see the
 * note at the top of this file) — the decision is testable, the scene is not.
 *
 * Absent means BOTH: a stored preferences blob written before this existed
 * must keep the view it has always had.
 */
export function markerVisibility(pref: string | undefined): { axis: boolean; callout: boolean } {
  switch (pref) {
    case 'off': return { axis: false, callout: false };
    case 'axis': return { axis: true, callout: false };
    case 'callout': return { axis: false, callout: true };
    default: return { axis: true, callout: true };
  }
}

export function calloutGadget(
  info: DesignStaticInfo | null,
  maxR: number,
  totalLen: number,
  stabilityUnit: StabilityUnit = 'cal',
  omittedMotors?: readonly string[],
): CalloutGadget | null {
  if (omittedMotors?.length || !info || !Number.isFinite(info.cg) || !Number.isFinite(info.cp)) return null;
  const markerR = markerRadius(totalLen, maxR);
  const off = maxR + markerR * 2.2;
  // No aerodynamic normal force -> no meaningful CP to mark, and no margin.
  // See hasAerodynamicForce; the kernel reports cp 0 there, which would draw
  // the marker on the nose tip as though that were a measurement. Until audit
  // 2026-09-22 this dropped only the margin and still drew that CP sphere —
  // a violently unstable-looking rocket while the tiles said "no lift yet".
  const aero = hasAerodynamicForce(info);
  const cg = hasLoadedCg(info);
  if (!aero && !cg) return null;
  const state = aero && cg ? stabilityState(shownStability(info), info.stabilityFloorCal, effectiveSafetyLimits(info.safetyLimits)) : null;
  return {
    off,
    r: markerR * 0.55,
    cg: cg ? { pos: [info.cg, 0, off], text: 'CG', color: CG_COLOR } : null,
    cp: aero ? { pos: [shownCp(info), 0, off], text: 'CP', color: CP_COLOR } : null,
    // Glyph and word, not colour alone — the same string the 2D schematic
    // builds (TreeSchematic's marginText). `formatStability` returns a bare
    // number ("1.85 cal", or a percentage), so before v0.105 the whole
    // under/over/ok verdict rode on MARGIN_COLOR and vanished for a
    // colour-blind reader. See components/stabilityWording.ts.
    margin: state === null ? null : {
      pos: [(info.cg + shownCp(info)) / 2, 0, off],
      text: stabilityReadout(state, formatStability(info, stabilityUnit)),
      color: MARGIN_COLOR[state],
    },
  };
}

/**
 * Axial stations of the two ON-AXIS marker spheres, null for one with nothing
 * to mark. Pure for the same reason as calloutGadget: the canvas cannot mount
 * in tests. The CP needs a finite kernel CP AND some aerodynamic normal force —
 * without the second it is the kernel's cp 0, and the sphere sat on the nose
 * tip (audit 2026-09-22), the same artefact the gadget above now skips.
 */
export function axisMarkers(info: StaticInfo | null): { cg: number | null; cp: number | null } {
  if (!info) return { cg: null, cp: null };
  return {
    cg: hasLoadedCg(info) ? info.cg : null,
    cp: Number.isFinite(info.cp) && hasAerodynamicForce(info) ? shownCp(info) : null,
  };
}

/**
 * World-space bounds of the rendered rocket, straight off the Piece list.
 * `Box3.setFromObject(scene)` would also work, but the pieces ARE what the
 * scene is built from, so this needs no world matrices to be up to date, is
 * deterministic outside a mounted canvas (hence testable), and leaves out the
 * CG/CP marker spheres — annotations, not rocket. Pieces carrying a bake-in
 * transform already have it applied to their geometry; the rest get their
 * position/rotation applied here as T·R, exactly as <mesh> composes it. A
 * rotated piece contributes the AABB of its rotated box: conservative, so the
 * framing can only ever be roomy, never clipped.
 */
export function piecesBounds(pieces: Piece[]): THREE.Box3 {
  const box = new THREE.Box3();
  const one = new THREE.Box3();
  for (const p of pieces) {
    if (!p.geometry.boundingBox) p.geometry.computeBoundingBox();
    if (!p.geometry.boundingBox) continue;
    one.copy(p.geometry.boundingBox);
    if (p.position || p.rotation) {
      const r = p.rotation ?? [0, 0, 0];
      const t = p.position ?? [0, 0, 0];
      one.applyMatrix4(new THREE.Matrix4()
        .makeRotationFromEuler(new THREE.Euler(r[0], r[1], r[2]))
        .setPosition(t[0], t[1], t[2]));
    }
    box.union(one);
  }
  return box;
}

/** Diameter about the rocket axis that encloses the exterior shell. */
export function shellCrossSpan(pieces: readonly Piece[]): number {
  let radiusSquared = 0;
  const vertex = new THREE.Vector3();
  const matrix = new THREE.Matrix4();
  const rotation = new THREE.Euler();
  for (const piece of pieces) {
    if (!isShellPiece(piece)) continue;
    const positions = piece.geometry.getAttribute('position');
    matrix.makeRotationFromEuler(rotation.set(...(piece.rotation ?? [0, 0, 0])))
      .setPosition(...(piece.position ?? [0, 0, 0]));
    for (let i = 0; i < positions.count; i++) {
      vertex.fromBufferAttribute(positions, i).applyMatrix4(matrix);
      radiusSquared = Math.max(radiusSquared, vertex.y ** 2 + vertex.z ** 2);
    }
  }
  return Number.isFinite(radiusSquared) ? 2 * Math.sqrt(radiusSquared) : 0;
}

/**
 * Is `box` safe to aim a camera at? `!box.isEmpty()` is NOT enough on its own.
 * `Box3.isEmpty()` is `max.x < min.x || max.y < min.y || max.z < min.z`, and
 * every comparison involving NaN is false — so a box poisoned by a NaN
 * dimension cheerfully reports itself NON-empty and walks straight into the
 * fit. One NaN field on one component is all it takes (a nosecone `length` of
 * NaN reaches the lathe profile, the geometry's bounding box, then this union),
 * and the payoff is a NaN camera position, a NaN centre, and a blank export
 * with nothing logged. Demand six finite components; the caller then falls back
 * to the live camera, which is precisely the un-fitted export the user got
 * before auto-fit existed.
 */
export function isFittableBox(box: THREE.Box3): boolean {
  return !box.isEmpty() && [
    box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z,
  ].every((v) => Number.isFinite(v));
}

/** Breathing room around the fitted subject — 6 % keeps the nose tip and the
 *  fin tips off the border without visibly wasting frame. */
export const FIT_MARGIN = 1.06;
/** Fallback distance for a degenerate (empty/zero-size) box: any finite,
 *  non-zero number will do — the point is that no NaN/Infinity reaches the
 *  camera, which would blank the export. */
const MIN_FIT_DIST = 1e-3;

/**
 * Reframe a camera so `box` fills the frame, KEEPING the caller's viewing
 * direction — only distance and target move, so a user who rotated to a
 * three-quarter view gets that same view, filled.
 *
 * Extracted as a pure function because the R3F canvas cannot be mounted
 * headlessly here (this @react-three/fiber v8 build does not expose
 * canvas.__r3f, and monkeypatching rAF breaks its mounting), so this is where
 * the export framing is actually proven.
 *
 * @param direction where the camera LOOKS (camera → subject), i.e. exactly
 *                  what `camera.getWorldDirection()` returns.
 * @param aspect    the EXPORT aspect (width/height), not the on-screen one.
 */
export function fitCameraToBox(
  box: THREE.Box3,
  direction: THREE.Vector3,
  fovDeg: number,
  aspect: number,
  margin: number = FIT_MARGIN,
  up: THREE.Vector3 = new THREE.Vector3(0, 1, 0),
): { position: THREE.Vector3; target: THREE.Vector3 } {
  const target = box.getCenter(new THREE.Vector3());
  const { back, distance } = cameraFitDistance(box, direction, fovDeg, aspect, target, margin, up);
  return { position: target.clone().addScaledVector(back, distance), target };
}

/** Dec21:S3a-b6: the shared snapshot and live fit, around a caller-supplied target. */
export function cameraFitDistance(
  box: THREE.Box3, direction: THREE.Vector3, fovDeg: number, aspect: number, target: THREE.Vector3,
  margin = FIT_MARGIN, up = new THREE.Vector3(0, 1, 0),
): { back: THREE.Vector3; distance: number } {
  const center = box.getCenter(new THREE.Vector3()).sub(target);
  const half = box.getSize(new THREE.Vector3()).multiplyScalar(0.5);

  // Camera-space basis. `back` runs subject → camera, so the returned position
  // is target + back·dist and the view direction survives bit-exactly.
  const back = new THREE.Vector3().copy(direction).negate();
  if (!Number.isFinite(back.lengthSq()) || back.lengthSq() === 0) back.set(0, 0, 1);
  back.normalize();
  if (!isFittableBox(box)) return { back, distance: MIN_FIT_DIST };
  const upv = new THREE.Vector3().copy(up);
  if (!Number.isFinite(upv.lengthSq()) || upv.lengthSq() === 0) upv.set(0, 1, 0);
  // Dead overhead (view parallel to `up`): the cross degenerates, and whatever
  // basis we invent here is a GUESS about roll around the view axis. It has to
  // be the same guess three makes, because exportCamera feeds this position to
  // `cam.lookAt(target)` and Matrix4.lookAt does NOT substitute an axis — it
  // nudges its own z (our `back`) by 1e-4 and re-crosses. Substituting (1,0,0)
  // gave a basis rotated 90° from the camera that actually renders, so a
  // straight-down view measured the rocket's LENGTH as frame height and its
  // diameter as frame width — exactly backwards, and the fit was sized to the
  // wrong pair. Mirror three's nudge instead (`=== 0` is three's own test, so
  // the two agree on WHEN to nudge as well as HOW), then derive `right` the
  // normal way. Nudging `back` — not `right` — is what makes this airtight:
  // the returned position lies along the NUDGED axis, so lookAt sees a
  // non-degenerate case, skips its own nudge, and rebuilds this very basis.
  const right = new THREE.Vector3().crossVectors(upv, back);
  if (right.lengthSq() === 0) {
    if (Math.abs(upv.z) === 1) back.x += 1e-4; else back.z += 1e-4;
    back.normalize();
    right.crossVectors(upv, back);
  }
  right.normalize();
  const trueUp = new THREE.Vector3().crossVectors(back, right).normalize();

  // Support function of an AABB along an axis: the box's half-extent as seen
  // along that axis, whatever the viewing angle.
  const extent = (a: THREE.Vector3) =>
    Math.abs(half.x * a.x) + Math.abs(half.y * a.y) + Math.abs(half.z * a.z);

  const tanHalfFov = Math.tan((fovDeg * Math.PI) / 360);
  const m = Number.isFinite(margin) && margin > 0 ? margin : 1;
  // Fit CORNER BY CORNER, not extent-plus-extent. A corner sitting at
  // camera-space (u, v, w) — w measured along `back`, i.e. TOWARDS the lens —
  // is in frame when m·|u| <= tan·aspect·(d − w) and m·|v| <= tan·(d − w),
  // so that one corner demands
  //     d >= max( m·|u|/(tan·aspect), m·|v|/tan ) + w
  // and the fit is the max of that over all eight. The horizontal half-angle
  // is the vertical one WIDENED by the aspect ratio, hence the /aspect on the
  // width term: a rocket is long and thin, so it is nearly always width that
  // wins, and using the height term alone is what chops the nose and the fins
  // off a 16:9 export.
  //
  // The previous form — max(widthTerm, heightTerm) + halfD — summed two maxima
  // that are reached at DIFFERENT corners: the widest corner is rarely the
  // nearest one, so it charged the full depth to a corner that does not have
  // it. On a stubby subject the slack swamps the fit: a 0.37 m rocket of
  // maxR 0.05 on a 16:9 panel came out framed SMALLER than with no fit at all
  // (0.83 of frame vs 0.91), and the fit is ON by default, so that was a
  // straight downgrade for every short design. The per-corner max is the exact
  // bound — every corner satisfied, at least one tight against the edge.
  const rel = new THREE.Vector3();
  let raw = 0;
  for (let i = 0; i < 8; i++) {
    // Corners as centre ± half, not box.min/max: an EMPTY Box3 carries
    // ±Infinity extremes but reports a (0,0,0) size, so going through `half`
    // keeps this loop finite and lets the degenerate guard below do its job.
    rel.set(i & 1 ? half.x : -half.x, i & 2 ? half.y : -half.y, i & 4 ? half.z : -half.z).add(center);
    const u = rel.dot(right), v = rel.dot(trueUp), w = rel.dot(back);
    raw = Math.max(raw, Math.max(
      (m * Math.abs(u)) / (tanHalfFov * aspect),
      (m * Math.abs(v)) / tanHalfFov,
    ) + w);
  }
  const distance = Number.isFinite(raw) && raw > 0 ? raw : Math.max(extent(back), MIN_FIT_DIST);
  return { back, distance };
}

/** Dec21:S3a-14: move to the nearest padded face on the ray from the target. */
export function cameraBoxExit(box: THREE.Box3, position: THREE.Vector3, target: THREE.Vector3, near: number): THREE.Vector3 | null {
  if (!isFittableBox(box)) return null;
  const padding = near + MIN_FIT_DIST;
  const bounds = box.clone().expandByScalar(padding);
  if (!bounds.containsPoint(position)) return null;
  const ray = position.clone().sub(target).normalize();
  if (ray.lengthSq() === 0) ray.z = 1;
  let entry = -Infinity;
  let exit = Infinity;
  for (const axis of ['x', 'y', 'z'] as const) {
    const d = ray[axis];
    if (d === 0) continue;
    const a = (bounds.min[axis] - position[axis]) / d;
    const b = (bounds.max[axis] - position[axis]) / d;
    entry = Math.max(entry, Math.min(a, b));
    exit = Math.min(exit, Math.max(a, b));
  }
  const distance = !bounds.containsPoint(target) && -entry < exit ? entry : exit;
  return position.clone().addScaledVector(ray, distance);
}

function KeepCameraOutside({ check }: { check: () => void }) {
  // Run after OrbitControls' -1 update, including damping steps below its change-event threshold.
  useFrame(check, -0.5);
  return null;
}

/**
 * A throwaway camera that frames `box` the way `src` is currently looking.
 * Kept out of the snapshot handler so the whole export view — framing AND
 * clipping planes — is provable without a mounted canvas.
 */
export function exportCamera(
  box: THREE.Box3, src: THREE.PerspectiveCamera, aspect: number,
): THREE.PerspectiveCamera {
  const { position, target } = fitCameraToBox(
    box, src.getWorldDirection(new THREE.Vector3()), src.fov, aspect, FIT_MARGIN, src.up);
  const cam = new THREE.PerspectiveCamera(src.fov, aspect);
  cam.up.copy(src.up);
  cam.position.copy(position);
  cam.lookAt(target);
  cam.updateMatrixWorld();
  // Near/far must bracket the subject at its NEW distance: fitting a small
  // rocket can pull the camera inside the live camera's near
  // plane, which would export an empty frame. Camera space looks down -Z, so
  // the box's z range there is exactly the depth span to cover.
  const view = box.clone().applyMatrix4(cam.matrixWorldInverse);
  cam.near = Math.max(1e-4, -view.max.z * 0.9);
  cam.far = Math.max(cam.near * 16, -view.min.z * 1.1);
  cam.updateProjectionMatrix();
  return cam;
}

/**
 * Canvas-texture for a billboard label. Drawn at 3× the nominal glyph size so
 * it stays devicePixel-sharp when zoomed; the navy outline is the label's own
 * ground, so the ink stays legible on the light stage and over the hull.
 */
function labelTexture(text: string, color: string): { texture: THREE.CanvasTexture; aspect: number } {
  const px = 96;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const font = `700 ${px}px 'Archivo', 'Helvetica Neue', Arial, sans-serif`; // brand display face
  ctx.font = font;
  const w = Math.ceil(ctx.measureText(text).width + px * 0.3);
  const h = Math.ceil(px * 1.25);
  canvas.width = w;
  canvas.height = h; // resizing resets the 2D context state — restyle below
  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = px * 0.14;
  ctx.strokeStyle = 'rgba(3, 37, 79, 0.9)'; // brand navy halo
  ctx.strokeText(text, px * 0.15, h / 2);
  ctx.fillStyle = color;
  ctx.fillText(text, px * 0.15, h / 2);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return { texture, aspect: w / h };
}

/**
 * Billboard text beside a gadget sphere. The sprite `center` shifts it in
 * SCREEN space by `gap` (world units), so every label hangs the same distance
 * from its anchor at any camera angle — a world-space offset would swing
 * around with the orbit. `place` splits the three labels vertically: CG and
 * CP sit almost on one line, so hanging all three to the right piles them up
 * exactly when the margin is small — the case that matters most.
 */
function CalloutLabel({ text, color, position, height, gap, place = 'right' }: {
  text: string; color: string; position: [number, number, number];
  height: number; gap: number; place?: 'right' | 'above' | 'below';
}) {
  const { texture, aspect } = useMemo(() => labelTexture(text, color), [text, color]);
  // The JSX-declared material is R3F-disposed on unmount; its map is ours.
  useEffect(() => () => texture.dispose(), [texture]);
  const center = useMemo(
    () => place === 'above' ? new THREE.Vector2(0.5, -(gap / height))
      : place === 'below' ? new THREE.Vector2(0.5, 1 + gap / height)
      : new THREE.Vector2(-(gap / (height * aspect)), 0.5),
    [place, gap, height, aspect]);
  return (
    <sprite position={position} scale={[height * aspect, height, 1]}
      center={center} renderOrder={13}>
      <spriteMaterial map={texture} depthTest={false} transparent />
    </sprite>
  );
}

export function Rocket3D(props: Parameters<typeof Rocket3DScene>[0]) {
  const { tree, hiddenIds } = props;
  const outlineProblem = useMemo(() => combinedFinOutlineProblem(tree, hiddenIds), [tree, hiddenIds]);
  return outlineProblem ? <p className="hero-fallback">{outlineProblem}.</p> : <Rocket3DScene {...props} />;
}

function Rocket3DScene({ tree, info, motors, hiddenIds, exportData, onError, beginExportFeedback }: {
  hiddenIds?: ReadonlySet<string>;
  tree: RocketTree;
  info: DesignStaticInfo | null;
  /** Loaded motor cases keyed by mount node id — rendered seated at the
   *  mount's aft end, showing through the translucent shell (S5). */
  motors?: MotorDims;
  /** When set, a 📷 PNG snapshot button appears (issue 2026-08-11a). */
  exportData?: Omit<ExportData, 'spanM'>;
  /** Where a failed image export is reported — the same channel as the 2D view's. */
  onError?: (message: string) => void;
  beginExportFeedback?: () => (message: string) => void;
}) {
  const { prefs, editPrefs } = usePrefs();
  const markers = markerVisibility(prefs.markers3d);
  const { pieces, totalLen, maxR } = useMemo(() => buildPieces(tree, motors, hiddenIds), [tree, motors, hiddenIds]);
  const hull = useMemo(() => piecesBounds(pieces), [pieces]);
  const surfaceOmissions = useMemo(() => surfaceOmissionNotes(tree, hiddenIds, true), [tree, hiddenIds]);
  const hidden = useMemo(() => hiddenPartIds(tree, hiddenIds), [tree, hiddenIds]);
  const omittedFins = useMemo(() => hasOversizedFinOutline(tree.components, hidden), [tree, hidden]);
  const hiddenParts = hidden.size;
  const exportInput = useMemo(() => ({ pieces, exportData, hiddenParts, omittedFins, surfaceOmissions, info, markers: prefs.markers3d, stabilityUnit: prefs.stabilityUnit }),
    [pieces, exportData, hiddenParts, omittedFins, surfaceOmissions, info, prefs.markers3d, prefs.stabilityUnit]);
  const startLocalExport = useExportAttempt(exportInput);
  const beginExport = beginExportFeedback ?? (() => {
    const current = startLocalExport();
    return (message: string) => { if (current()) onError?.(message); };
  });
  const r3f = useRef<{ gl: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.Camera } | null>(null);

  // Hi-res snapshot (issue 2026-08-11b): re-render the SAME scene/camera at
  // the export width (updateStyle=false keeps the on-screen CSS size), grab
  // the buffer, then restore — preserveDrawingBuffer makes the read reliable.
  const snapshot = async (format: ImageFormat, widthPx: number, opts?: ImageExportOptions) => {
    const st = r3f.current;
    if (!st || !exportData) return;
    const reportFailure = beginExport();
    const receiveFallback = captureExportDownloadFallback();
    const el = st.gl.domElement;
    const cssW = el.clientWidth || el.width || 1;
    const cssH = el.clientHeight || el.height || 1;
    const pr = st.gl.getPixelRatio();
    const outH = Math.max(1, Math.round(widthPx * (cssH / cssW)));

    // Auto-fit (the owner, 12 Aug 2026). His real 8K export has the rocket filling
    // roughly a fifth of the frame, so four fifths of those pixels are
    // background. Trimming to content AFTER the render cannot fix that — it
    // throws pixels away, so an "8K" export of a small on-screen rocket yields
    // far fewer than 8K pixels OF ROCKET. Moving the camera in BEFORE the
    // hi-res render lands the full requested resolution on the subject; trim
    // is the weaker half of the same idea.
    //
    // The fit renders through a THROWAWAY camera instead of moving the live
    // one and restoring it. OrbitControls owns the on-screen camera and
    // re-derives its state from it every frame, so a mutate/restore pair risks
    // leaving the controls desynced if the capture throws between the two. (It
    // was also written to avoid flashing a jumped view during the seconds-long
    // encode; since audit 2026-09-22 the renderer is restored before that
    // encode is awaited, so no frame lands mid-capture either way.) A throwaway
    // cannot desync: there is nothing to put back. Building it fresh rather than
    // cloning also guarantees a clean projection (no inherited zoom or view
    // offset). The measured model span is independent of the camera.
    const src = st.camera as THREE.PerspectiveCamera;
    const box = opts?.fit && src.isPerspectiveCamera ? hull : null;
    const cam: THREE.Camera = box && isFittableBox(box)
      ? exportCamera(box, src, widthPx / outH)
      : st.camera;

    // The renderer goes back to the view's own size BEFORE the encode is
    // awaited, not after it (audit 2026-09-22). snapshotWithHeader copies the
    // frame into a canvas of its own (drawImage) before it returns, so the
    // pixels are safe the moment the call returns; restoring only after the
    // multi-second encode kept the live view rendering at up to 8K — ~33 Mpx a
    // frame, the size that costs a mobile GPU its context.
    //
    // It also retires the "still mounted?" flag the old after-the-await restore
    // needed (2026-09-08 audit: switch tabs mid-encode and R3F has disposed the
    // renderer). Nothing here touches the renderer once an await has passed, so
    // there is no unmount left to race — and the flag had a bug of its own: its
    // effect only ever cleared it, so under StrictMode's mount-unmount-mount it
    // was false from the first commit and every `npm run dev` export skipped the
    // restore and left the view at export size.
    //
    // A failure anywhere — the hi-res render, a GPU that cannot hand back an 8K
    // frame, the encode — used to reject a promise the menu never awaits: a
    // pick that silently did nothing (audit 2026-09-22). It is reported the way
    // the 2D image menu reports its own, and the renderer is still put back.
    try {
      let encoding: Promise<Blob>;
      const figures = st.scene.getObjectByName('loadout-figures');
      const figuresVisible = figures?.visible;
      try {
        if (figures && (exportData.omittedMotors?.length || exportData.unresolvedMotors?.length)) figures.visible = false;
        st.gl.setPixelRatio(1);
        st.gl.setSize(widthPx, outH, false);
        const context = st.gl.getContext?.();
        if (context && (context.drawingBufferWidth < widthPx || context.drawingBufferHeight < outH)) {
          throw new Error('The browser provided a smaller drawing buffer than requested');
        }
        st.gl.render(st.scene, cam);
        encoding = snapshotWithHeader(el, { ...exportData, spanM: shellCrossSpan(pieces), hiddenParts, omittedFins, surfaceOmissions: surfaceOmissions.details }, format);
      } finally {
        if (figures && figuresVisible !== undefined) figures.visible = figuresVisible;
        st.gl.setPixelRatio(pr);
        st.gl.setSize(cssW, cssH, false);
        st.gl.render(st.scene, st.camera);
      }
      const blob = await encoding;
      // safeName, not an inline copy of its regex: the copy had no fallback,
      // so a design named in Cyrillic saved "_-3d.png" and an empty name
      // "-3d.png" (AUDIT row 399, the last of the three copies).
      await downloadImage(blob, `${rocketFileStem(exportData.name)}-3d.${IMAGE_FORMAT_EXT[format]}`, receiveFallback);
    } catch (e) {
      reportFailure(`Image export failed: ${noteText(e instanceof Error ? e.message : String(e))} — try a smaller width.`);
    }
  };
  // Mesh keys are stable across rebuilds, so R3F never unmounts/auto-disposes
  // the swapped-out geometries — release them ourselves or every edit leaks
  // a full set of GPU buffers.
  useEffect(() => () => {
    for (const p of pieces) p.geometry.dispose();
  }, [pieces]);
  const center = totalLen / 2;
  const camDist = Math.max(totalLen * 1.1, maxR * 6, 0.25);
  const near = Math.min(0.1, camDist * 0.01);
  const far = Math.max(1000, camDist * 8);
  const orbitTarget = useMemo(() => new THREE.Vector3(center, 0, 0), [center]);
  const minDistance = camDist * 0.12;
  const markerR = markerRadius(totalLen, maxR);
  const gadget = markers.callout ? calloutGadget(info, maxR, totalLen, prefs.stabilityUnit, exportData?.omittedMotors) : null;
  const axis = axisMarkers(exportData?.omittedMotors?.length ? null : info);

  // View presets + recovery (batch 08-21d): a pan or deep zoom could lose the
  // rocket with no way back — these jump the camera to known-good stations.
  // OrbitControls re-derives its state from the camera, so setting position +
  // target + update() is the whole move.
  // Derive from the declared drei API, not its hoisted dependency (audit 2026-10-11, S5-1).
  const controls = useRef<React.ComponentRef<typeof OrbitControls> | null>(null);
  const fittedDistance = useRef(0);
  const previousAspect = useRef<number | undefined>(undefined);
  const backedOut = useRef<{ distance: number; offset: THREE.Vector3 } | undefined>(undefined);
  // The zoom-out limit follows everything drawn: a strap-on can be much longer than the core that sets the scale.
  // Fit can still exceed it on a narrow canvas.
  const zoomOut = useMemo(() => Math.max(camDist * 5,
    isFittableBox(hull) ? hull.getBoundingSphere(new THREE.Sphere()).radius * 8 : 0), [camDist, hull]);
  const syncMaxDistance = useCallback((distance = fittedDistance.current) => {
    fittedDistance.current = distance;
    if (controls.current) controls.current.maxDistance = Math.max(zoomOut, distance);
  }, [zoomOut]);
  // Canvas and its controls can become ready after a document replacement.
  // Retry the pending centre delta on either mount; consume it only once both exist.
  const [controlsReady, setControlsReady] = useState(false);
  const [canvasReady, setCanvasReady] = useState(false);
  const [contextLost, setContextLost] = useState(false);
  useEffect(() => {
    const canvas = r3f.current?.gl.domElement;
    if (!canvasReady || !canvas) return;
    const onLost = () => setContextLost(true);
    const onRestored = () => setContextLost(false);
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);
    return () => {
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
    };
  }, [canvasReady]);
  useEffect(() => {
    // Canvas applies the camera options when it creates the camera.
    const camera = r3f.current?.camera;
    if (!(camera instanceof THREE.PerspectiveCamera)) return;
    camera.near = near;
    camera.far = far;
    camera.updateProjectionMatrix();
  }, [camDist, near, far, canvasReady]);
  const attachControls = useCallback((value: React.ComponentRef<typeof OrbitControls> | null) => {
    controls.current = value;
    setControlsReady(value !== null);
  }, []);
  useEffect(() => { syncMaxDistance(); }, [syncMaxDistance, controlsReady]);
  const syncOrbitLimit = useCallback(() => {
    const camera = r3f.current?.camera;
    const c = controls.current;
    if (!camera || !c) return;
    const exit = cameraBoxExit(hull, camera.position, c.target, near);
    if (exit) camera.position.copy(exit);
  }, [hull, near]);
  const initialTarget = useRef<[number, number, number]>([center, 0, 0]);
  const previousCenter = useRef(center);
  const cameraCenter = useRef(center);
  useEffect(() => {
    const delta = center - previousCenter.current;
    const st = r3f.current;
    const c = controls.current;
    if (!st || !c || delta === 0) return;
    previousCenter.current = center;
    st.camera.position.x += center - cameraCenter.current;
    cameraCenter.current = center;
    c.target.x += delta;
    c.update();
  }, [center, canvasReady, controlsReady]);
  const jumpTo = useCallback((offset: THREE.Vector3) => {
    const camera = r3f.current?.camera;
    const c = controls.current;
    if (!(camera instanceof THREE.PerspectiveCamera) || !c) return;
    const { back, distance } = cameraFitDistance(hull, offset.clone().negate(), camera.fov, camera.aspect, orbitTarget, FIT_MARGIN, camera.up);
    const standOff = Math.max(offset.length(), distance, minDistance);
    c.target.copy(orbitTarget);
    c.minDistance = minDistance;
    syncMaxDistance(standOff);
    backedOut.current = undefined;
    camera.position.copy(orbitTarget).addScaledVector(back, standOff);
    c.update();
    syncOrbitLimit();
  }, [hull, orbitTarget, minDistance, syncMaxDistance, syncOrbitLimit]);
  const resetView = useCallback(() => jumpTo(new THREE.Vector3(camDist * 0.5, camDist * 0.45, camDist * 0.8)), [jumpTo, camDist]);
  const fittedCamera = useRef<THREE.Camera | null>(null);
  useEffect(() => {
    const camera = r3f.current?.camera;
    if (!canvasReady || !controlsReady || !camera || fittedCamera.current === camera || !isFittableBox(hull)) return;
    fittedCamera.current = camera;
    previousAspect.current = camera instanceof THREE.PerspectiveCamera ? camera.aspect : undefined;
    resetView();
  }, [canvasReady, controlsReady, hull, resetView]);
  useEffect(() => { syncOrbitLimit(); }, [syncOrbitLimit, canvasReady, controlsReady]);
  useEffect(() => {
    const camera = r3f.current?.camera;
    const canvas = r3f.current?.gl.domElement;
    const c = controls.current;
    if (!canvasReady || !controlsReady || !c || !(camera instanceof THREE.PerspectiveCamera)
      || !(canvas instanceof HTMLCanvasElement) || !isFittableBox(hull)) return;
    const clearAfterViewChange = () => {
      if (backedOut.current && backedOut.current.offset.distanceToSquared(camera.position.clone().sub(c.target)) > 1e-18) {
        backedOut.current = undefined;
      }
    };
    c.addEventListener('change', clearAfterViewChange);
    const observer = new ResizeObserver(() => {
      const aspect = canvas.clientWidth / canvas.clientHeight;
      const lastAspect = previousAspect.current ?? camera.aspect;
      if (!Number.isFinite(aspect) || aspect <= 0 || aspect === lastAspect) return;
      const offset = camera.position.clone().sub(c.target);
      const direction = offset.clone().negate();
      const distance = offset.length();
      const oldFit = cameraFitDistance(hull, direction, camera.fov, lastAspect, c.target, FIT_MARGIN, camera.up).distance;
      const newFit = cameraFitDistance(hull, direction, camera.fov, aspect, c.target, FIT_MARGIN, camera.up).distance;
      previousAspect.current = aspect;
      // Undo resize-only backing out while the user's point of view still matches.
      clearAfterViewChange();
      if (!backedOut.current && (distance + 1e-9 < oldFit || distance >= newFit)) return;
      const preferred = backedOut.current?.distance ?? distance;
      const next = Math.max(preferred, newFit);
      syncMaxDistance(next);
      backedOut.current = undefined;
      camera.position.copy(c.target).add(offset.setLength(next));
      c.update();
      syncOrbitLimit();
      if (next > preferred) backedOut.current = { distance: preferred, offset: camera.position.clone().sub(c.target) };
    });
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      c.removeEventListener('change', clearAfterViewChange);
    };
  }, [canvasReady, controlsReady, hull, syncMaxDistance, syncOrbitLimit]);

  return (
    <div className="rocket3d-wrap" style={{ position: 'relative' }}>
      {/* One control row, top-RIGHT (v0.076): at top-left the floating stats
          chip's default position buried Reset/Side/Aft/◉ — most users never
          learned they existed (owner report, issues-2026-08-26d). Top-right
          held only the Image menu, which now closes the row. */}
      <div style={{ position: 'absolute', top: 6, right: 6, zIndex: 2, display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
        <button className="file-btn" title="Reset the camera to the standard three-quarter view"
          onClick={resetView}>⟲ Reset</button>
        <button className="file-btn" title="Straight-on side profile"
          onClick={() => jumpTo(new THREE.Vector3(0, 0, camDist * 1.05))}>Side</button>
        <button className="file-btn" title="From behind — clusters and fin count as they really sit"
          onClick={() => jumpTo(new THREE.Vector3(center + camDist * 0.9, 0, 0))}>Aft</button>
        {/* A tester asked for the CG/CP markers to be optional — the shell is
            what he wanted to look at. This is a plain on/off; Preferences has
            the four-way (spheres and callout are independent). */}
        <button className="file-btn" aria-pressed={markers.axis || markers.callout}
          title="Show or hide the CG / CP markers and the floating callout. Preferences → Display can keep one and drop the other."
          onClick={() => editPrefs(latest => ({
            ...latest, markers3d: latest.markers3d === 'off' ? 'both' : 'off',
          }))}>
          {(markers.axis || markers.callout) ? '◉ CG/CP' : '○ CG/CP'}
        </button>
        {exportData && (
          <ImageExportMenu label="📷 Image" fitOption
            title="Snapshot the current 3D view with design data — rotate to the angle you want, then pick PNG or JPG and a width (re-rendered at that resolution)"
            onPick={snapshot} />
        )}
      </div>
      <Canvas camera={{ position: [center + camDist * 0.5, camDist * 0.45, camDist * 0.8], fov: 40,
        near, far }}
        // Snapshot export reads the drawing buffer after the frame — without
        // this flag WebGL may have discarded it and toDataURL returns black.
        gl={{ preserveDrawingBuffer: true }}
        // A name for the canvas (audit 2026-09-22): a screen reader met an
        // unlabelled canvas here. R3F spreads HTML props onto its wrapper div,
        // so the role and name land on the element that holds the <canvas>.
        role="application"
        tabIndex={0}
        aria-label="3D view of the rocket. Arrow keys rotate, Shift with arrow keys pans, plus and minus zoom. Drag to rotate, scroll to zoom; the Reset, Side and Aft buttons above move the camera."
        onKeyDown={(event) => {
          const c = controls.current;
          const camera = r3f.current?.camera;
          if (!c || !camera || event.altKey || event.ctrlKey || event.metaKey) return;
          const horizontal = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
          const vertical = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
          if (horizontal || vertical) {
            if (event.shiftKey) {
              const step = camera.position.distanceTo(c.target) * 0.05;
              const delta = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 0).multiplyScalar(horizontal * step)
                .addScaledVector(new THREE.Vector3().setFromMatrixColumn(camera.matrix, 1), -vertical * step);
              camera.position.add(delta);
              c.target.add(delta);
            } else {
              c.setAzimuthalAngle(c.getAzimuthalAngle() + horizontal * Math.PI / 18);
              c.setPolarAngle(c.getPolarAngle() + vertical * Math.PI / 18);
            }
          } else if (event.key === '+' || event.key === '=') c.dollyIn();
          else if (event.key === '-') c.dollyOut();
          else return;
          event.preventDefault();
          c.update();
        }}
        onCreated={(state) => {
          // Canvas creates its camera from the current props, even if its
          // first nonzero measurement arrived after the document changed.
          if (!r3f.current) cameraCenter.current = center;
          r3f.current = { gl: state.gl, scene: state.scene, camera: state.camera };
          setCanvasReady(true);
        }}>
        {/* Soft studio setup (S5): warm-neutral key, cool fill, low rim —
            subtle and blueprint-serious, no shadows or environment maps. */}
        <ambientLight intensity={0.55} />
        <directionalLight position={[1.5, 2.5, 2]} intensity={0.95} color="#fff7ee" />
        <directionalLight position={[-2, 0.5, -1]} intensity={0.45} color="#e8eef8" />
        <directionalLight position={[-0.5, -1.5, -2.5]} intensity={0.35} />
        <group>
          {pieces.map((p) => (
            <mesh key={p.key} geometry={p.geometry}
              position={p.position ?? ZERO3}
              rotation={p.rotation ?? ZERO3}
              renderOrder={p.translucent ? 2 : p.innerGlass ? 1 : 0}>
              {/* See-through layering (batch 08-21d — 0.88 with depth writes
                  on looked opaque in practice): opaque pieces (motor, fins)
                  first, then glassy inner tubes, then the shell — depth writes
                  off for both see-through tiers so each layer shows through
                  the ones over it; DoubleSide draws far walls for depth. */}
              {/* Roughness and metalness follow the part's surface finish
                  (pieceMaterial, the one map the GLB shares). */}
              <meshStandardMaterial color={p.color} {...pieceMaterial(p)}
                transparent={!!p.translucent || !!p.innerGlass}
                opacity={p.translucent ? 0.55 : p.innerGlass ? 0.5 : 1}
                depthWrite={!p.translucent && !p.innerGlass}
                side={p.translucent || p.innerGlass ? THREE.DoubleSide : THREE.FrontSide} />
            </mesh>
          ))}
          {/* CG/CP sit on the rocket axis — inside the shell — so they must
              render ON TOP (depthTest off, high renderOrder) to be visible,
              exactly like the 2D markers. `transparent` puts them in the
              transparent queue AFTER the see-through shell, or the shell
              would wash over them. */}
          {/* 0.45× the shared size rule (batch 08-21d): full-size axis balls
              overwhelmed small rockets; the gadget keeps the size rule. */}
          <group name="loadout-figures">
          {markers.axis && axis.cg !== null && (
            <MarkerBall position={[axis.cg, 0, 0]} r={markerR * 0.45} color={CG_COLOR} glow={CG_GLOW} order={10} />
          )}
          {markers.axis && axis.cp !== null && (
            <MarkerBall position={[axis.cp, 0, 0]} r={markerR * 0.45} color={CP_COLOR} glow={CP_GLOW} order={11} />
          )}
          {/* Floating CG/CP callout beside the hull (2026-08-21c). Same
              always-on-top treatment as the axis markers; no pointer handlers,
              so it never swallows OrbitControls' events. */}
          {gadget && (
            <group>
              {gadget.cg && gadget.cp && Math.abs(gadget.cg.pos[0] - gadget.cp.pos[0]) > 1e-9 && (
                <mesh position={[(gadget.cg.pos[0] + gadget.cp.pos[0]) / 2, 0, gadget.off]}
                  rotation={[0, 0, -Math.PI / 2]} renderOrder={11}>
                  <cylinderGeometry args={[gadget.r * 0.12, gadget.r * 0.12,
                    Math.abs(gadget.cg.pos[0] - gadget.cp.pos[0]), 8]} />
                  <meshBasicMaterial color={CG_GLOW} depthTest={false} transparent />
                </mesh>
              )}
              {gadget.cg && <MarkerBall position={gadget.cg.pos} r={gadget.r} color={CG_COLOR} glow={CG_GLOW} order={12} />}
              {gadget.cp && (
                <MarkerBall position={gadget.cp.pos} r={gadget.r} color={CP_COLOR} glow={CP_GLOW} order={12.5} />
              )}
              {gadget.cg && <CalloutLabel text={gadget.cg.text} color={gadget.cg.color} place="above"
                position={gadget.cg.pos} height={markerR * 1.2} gap={gadget.r * 1.5} />}
              {gadget.cp && (
                <CalloutLabel text={gadget.cp.text} color={gadget.cp.color} place="below"
                  position={gadget.cp.pos} height={markerR * 1.2} gap={gadget.r * 1.5} />
              )}
              {gadget.margin && (
                <CalloutLabel text={gadget.margin.text} color={gadget.margin.color} place="right"
                  position={gadget.margin.pos} height={markerR * 1.1} gap={markerR * 1.1} />
              )}
            </group>
          )}
          </group>
        </group>
        {/* Distance limits (batch 08-21d): an unbounded zoom could bury the
            camera inside the hull or fling it to where the rocket is a pixel;
            the view buttons above are the recovery path either way. */}
        <OrbitControls ref={attachControls} target={initialTarget.current} enableDamping dampingFactor={0.1}
          onChange={syncOrbitLimit} minDistance={minDistance} />
        <KeepCameraOutside check={syncOrbitLimit} />
      </Canvas>
      <div role="status" style={{ position: 'absolute', bottom: 8, left: 8, right: 8, zIndex: 2, pointerEvents: 'none' }}>
        {contextLost && <p className="hint schematic-omission-note" style={{ margin: 0, textAlign: 'center', background: 'var(--surface-1)' }}>
          The 3D view stopped drawing. Switch to 2D and back to restart it.
        </p>}
        {surfaceOmissions.summary && <p className="hint schematic-omission-note" style={{ margin: 0, textAlign: 'center',
          background: 'var(--surface-1)', overflowWrap: 'anywhere' }}>
          {surfaceOmissions.summary}
        </p>}
        {omittedFins && <p className="hint" style={{ margin: 0, textAlign: 'center', pointerEvents: 'none' }}>
          {FIN_DRAWING_OMISSION_NOTE}
        </p>}
      </div>
      <p style={{ fontSize: 11, color: 'var(--text-muted)', margin: '4px 0 0', textAlign: 'center' }}>
        drag to rotate · scroll to zoom · focus view: arrows rotate · Shift + arrows pan · + / − zoom
        {/* The legend goes with the markers — a key for dots nobody is drawing
            is worse than no key. */}
        {markers.axis && (
          // The key sits on the page, not the scene: theme inks that clear 3:1
          // there (the CP dot is the orange graphic, not the 2.95:1 brand orange).
          <>
            {axis.cg !== null && <> · <span style={{ color: 'var(--text-muted)' }}>●</span> CG</>}
            {axis.cp !== null && <> · <span style={{ color: 'var(--accent-graphic)' }}>●</span> CP</>}
          </>
        )}
      </p>
    </div>
  );
}
