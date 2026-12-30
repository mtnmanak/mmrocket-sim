import { overrideFor } from '../services/flightState.js';
import * as THREE from 'three';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { lookupTable } from '../services/xmlUtil.js';
import {
  isAssembly,
  resolveAssemblyRadius, ringInstanceOffsets,
} from './assembly.js';
import { clusterOffsets } from './cluster.js';
import { finOutlineIntersection, finOutlineProblem, oversizedFinOutline } from './finOutline.js';
import { finOnMount, flatMount, profileMount, type MountSurface } from './finRoot.js';
import { kernelNum } from './kernelDefaults.js';
import { num, numOpt } from './nodeNum.js';
import { enclosesArea } from './polygon.js';
import { assemblyInstanceCount, finCountOf, lineInstanceCount } from './counts.js';
import { tubeFinRadius, tubeFinWall } from './tubefins.js';
import { outerProfile } from './shapeProfile.js';
import { isConformal, shroudEnds, shroudHalfWidth } from './shroud.js';
import { shroudGeometry } from './shroudMesh.js';
import { noseEnds } from './tailCone.js';
import { axialLength, axialStart } from './position.js';
import { displayTransitionEnds, resolveTransitionRadii } from './transitionRadii.js';
import { hiddenPartIds } from './partVisibility.js';
import { combinedFinOutlineProblem } from './sanitize.js';
import { hasSurfaceSize } from './mountAngle.js';
import {
  cantRootY, cantMesh, filletMesh, finGeometry, onRoot, planformReach, rootRuns, shapedFin,
  type FinPlacement,
} from './finSurface.js';
import { seatedChordPoints, sectionMacGeometry } from './finChords.js';

/**
 * THE APP'S 3D GEOMETRY, and nothing else.
 *
 * This is `buildPieces` and the helpers it needs: three.js BufferGeometry
 * built from the component tree — lathe profiles for nose cones and
 * transitions (kernel-exact shape math), cylinders for tubes, fins at their
 * instance angles — a square section as the extruded prism, a rounded or
 * airfoil one shaped by its section law, with any root fillets
 * (tree/finSurface.ts) — and each part's surface finish as a material.
 * No React, no hooks, no renderer.
 *
 * It lives here rather than in `components/Rocket3D.tsx` because FOUR
 * consumers are not the 3D view: File > Save STL, the OBJ exporter, the glTF
 * exporter and the 3D tab. App.tsx deliberately `lazy()`-loads Rocket3D to
 * keep @react-three/fiber (969 KB) and @react-three/drei (2.7 MB) out of the
 * initial bundle — and then the STL path used to `import()` that same module
 * just to reach this function, pulling 3.6 MB of renderer over the network to
 * write a file that never mounts a canvas. Nothing below imports either
 * package, so importing THIS module costs `three` alone.
 */

const nodeColor = (n: ComponentNode, dflt: string): string => typeof n['color'] === 'string' ? (n['color'] as string) : dflt;

/**
 * Lathe points for a nose/transition outer profile (kernel-exact shapes from
 * shapeProfile.ts). Lathe geometry revolves around +Y; the radius floor keeps
 * the tip from degenerating.
 */
function lathePoints(
  shape: string, param: number | undefined, length: number,
  foreR: number, aftR: number, clipped?: boolean,
): THREE.Vector2[] {
  // `clipped` = the node's stored flag; absent keeps the kernel default
  // (clipped), so the drawn transition matches the geometry the engine flies.
  return outerProfile(shape, param, length, foreR, aftR, undefined, undefined, clipped)
    .map(([x, r]) => new THREE.Vector2(Math.max(0.0001, r), x));
}

const MAT = {
  nose: '#c9c2b5',
  body: '#e2ded6',
  transition: '#c9c2b5',
  fin: '#a98f6f',
  lug: '#9a978f',
  inner: '#6b6862',
  // The brand Launch fill (--mmr-btn-primary-bg, light): the same orange the
  // side view's loaded case is filled with in the light theme. The CP marker,
  // also orange, can sit over the motor (drawn on top); its paper halo is
  // what separates the two there (5.18:1), not the fill (1.84) — see
  // Rocket3D SCENE_INK. Rocket3D.test holds this value to tokens.json.
  motor: '#bb4100',
};

export interface Piece {
  key: string;
  geometry: THREE.BufferGeometry;
  color: string;
  position?: [number, number, number];
  rotation?: [number, number, number];
  /** External shell (nose/tube/transition) — drawn see-through so mounts and
   *  motors read inside (S5, 2026-08-21c). */
  translucent?: boolean;
  /** Inner tubes — glassier still, so the loaded motor INSIDE them shows
   *  (batch 08-21d: an opaque mount hid the motor entirely). */
  innerGlass?: boolean;
  motorCase?: boolean;
  /** The part's surface finish (the node's `finish`), for its material only —
   *  `pieceMaterial` maps it. Absent on parts with no finish field. */
  finish?: string;
}

/**
 * Surface finish → material, for the 3D view and the GLB: the ONE map.
 * Desktop OR's 3D Figure view shows finish as OpenGL shininess
 * (FigureRenderer.getShine, FigureRenderer.java:131-142); its intent — the
 * rougher the finish, the duller the part — is kept, its quirk is not (any
 * finish it does not list falls to 100, so "Rough unfinished" drew shinier
 * than "Smooth paint"). Here roughness falls and metalness rises monotonically
 * from Rough (500 µm) to Mirror (0 µm). "Regular paint", the default, is the
 * 0.6 / 0.05 every part drew with before, and so is a part with no finish.
 * Metalness stays low: the view has no environment map, and a metallic
 * surface with nothing to reflect renders dark. Appearance only — the finish
 * feeds skin-friction drag through the kernel, as before.
 */
export const FINISH_MATERIAL: Readonly<Record<string, { roughness: number; metalness: number }>> = {
  rough: { roughness: 0.95, metalness: 0 },
  roughunfinished: { roughness: 0.88, metalness: 0 },
  unfinished: { roughness: 0.78, metalness: 0.02 },
  normal: { roughness: 0.6, metalness: 0.05 },
  smooth: { roughness: 0.45, metalness: 0.05 },
  optimum: { roughness: 0.35, metalness: 0.06 },
  polished: { roughness: 0.25, metalness: 0.15 },
  finishpolished: { roughness: 0.15, metalness: 0.2 },
  mirror: { roughness: 0.08, metalness: 0.25 },
};

/** The material a piece draws with: its finish's, else Regular paint's. */
export function pieceMaterial(p: Pick<Piece, 'finish'>): { roughness: number; metalness: number } {
  return (p.finish !== undefined && Object.prototype.hasOwnProperty.call(FINISH_MATERIAL, p.finish)
    ? FINISH_MATERIAL[p.finish] : undefined) ?? FINISH_MATERIAL['normal']!;
}

/** A node's finish, when it carries one. */
const finishOf = (n: ComponentNode): string | undefined =>
  typeof n['finish'] === 'string' && Object.prototype.hasOwnProperty.call(FINISH_MATERIAL, n['finish'])
    ? (n['finish'] as string) : undefined;

/**
 * Whether a piece belongs in a whole-rocket FILE export — the .obj, the .glb
 * and the display-shell .stl, which the guide and each exporter describe as
 * the EXTERNAL shell only. The 3D view draws the inner tubes too, as glass
 * through the translucent shell, and every export used to carry them: a motor
 * mount buried inside the body tube of a "shell" model (audit 2026-09-22).
 * The view passes `MotorDims` and uses this filter for its snapshot span.
 */
export const isShellPiece = (p: Piece): boolean => !p.innerGlass && !p.motorCase;

/** Loaded motor case dimensions (m) keyed by mount node id — the same shape
 *  TreeSchematic takes. */
export type MotorDims = Record<string, { length: number; diameter: number; label?: string }>;

/** Shared with the OBJ exporter — this IS the app's 3D geometry. */
export function buildPieces(tree: RocketTree, motors?: MotorDims, hiddenIds?: ReadonlySet<string>): {
  pieces: Piece[]; totalLen: number; maxR: number;
} {
  const outlineProblem = combinedFinOutlineProblem(tree, hiddenIds);
  if (outlineProblem) throw new Error(`${outlineProblem}.`);
  const validOutlines = new Map<ComponentNode, boolean>();
  const seated = new Set<ComponentNode>();
  if (motors) motors = lookupTable(motors);
  const hidden = hiddenPartIds(tree, hiddenIds);
  tree = resolveTransitionRadii(tree);
  const pieces: Piece[] = [];
  let maxR = 0.005;
  let k = 0;
  // The chain being built's axis, as a distance from the CORE axis: 0 on the
  // core, the instance offsets summed down to a child's chain. Every part below
  // measures its reach from its own chain's axis, and `maxR` is the reach from
  // the core's — the camera's and the markers' stand-off.
  // Measured from the pod's axis, a pod set on a pod read 40 mm where its
  // tube reaches 50, and a pod's fins read their own height off the pod
  // (audit 2026-09-30, on review). The sum bounds every instance angle, as the
  // side view's frame does (schematicLayout's scanRadial).
  let axisR = 0;
  const reach = (r: number) => { maxR = Math.max(maxR, axisR + r); };

  // Push a piece. For off-axis assemblies an instance transform `xform` is
  // baked into the geometry (like addFins already does), so the flat Piece[]
  // stays position/rotation-free there and the OBJ exporter needs no changes.
  const place = (
    key: string, geometry: THREE.BufferGeometry, color: string,
    position?: [number, number, number], rotation?: [number, number, number],
    xform?: THREE.Matrix4, appearance?: boolean | 'glass' | 'motor', node?: ComponentNode,
  ) => {
    const finish = node ? finishOf(node) : undefined;
    const flags = {
      translucent: appearance === true || undefined,
      innerGlass: appearance === 'glass' || undefined,
      ...(appearance === 'motor' ? { motorCase: true } : {}),
      ...(finish !== undefined ? { finish } : {}),
    };
    if (!xform) { pieces.push({ key, geometry, color, position, rotation, ...flags }); return; }
    const g = geometry.clone();
    const m = new THREE.Matrix4().copy(xform);
    if (position) m.multiply(new THREE.Matrix4().makeTranslation(position[0], position[1], position[2]));
    if (rotation) m.multiply(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rotation[0], rotation[1], rotation[2])));
    g.applyMatrix4(m);
    pieces.push({ key, geometry: g, color, ...flags });
  };

  const addFins = (
    child: ComponentNode, pStart: number, pLen: number, mount: MountSurface, xform?: THREE.Matrix4,
  ) => {
    if (oversizedFinOutline(child)) return;
    // finCountOf, not the raw count: never more fins than the kernel flies
    // (audit 2026-09-22 — see counts.ts).
    const count = finCountOf(child);
    // Rows VALIDATED, not cast (2026-09-08). The cast this replaces trusted
    // whatever was on the node, so one malformed row put non-finite vertices
    // into the display mesh and into every export that shares it: measured on
    // `[[0,0], 'oops', [0.05,0.03], [0.05,0]]`, buildPieces returned 792
    // vertices of which 156 were non-finite, while solidMesh's `finCutOutline`
    // — which checks each row (solidMesh.ts:413) — correctly returned null for
    // the same input. Two readers of one field, one of them checking. This is
    // the same class as the `num` fallback above and is fixed the same way:
    // unusable geometry falls back to none, and the guard below then draws the
    // fin from its chord and height instead.
    const rawPts = child.type === 'freeformfinset' ? child['points'] : undefined;
    const ffPoints: [number, number][] = Array.isArray(rawPts)
      && rawPts.every((r) => Array.isArray(r) && r.length >= 2
        && Number.isFinite(r[0]) && Number.isFinite(r[1]))
      ? (rawPts as [number, number][])
      : [];
    // A freeform fin needs THREE points to be a shape. The profile builder
    // used to drop the guard and index `raw[0]!` — but `??` substitutes its
    // default only for a MISSING key, so an EMPTY array walked straight into
    // that non-null assertion and threw a TypeError. rocksimFile.ts:580 writes
    // exactly that array: a <CustomFinSet> with an empty or absent <PointList>
    // parses to []. The throw happened inside buildPieces, which the design
    // screen has no error boundary around, so opening the 3D tab on such an
    // import blanked the whole app and lost unsaved work — and File > Save STL
    // reaches the same call without ever mounting the 3D view.
    //
    // Skip the set rather than substitute a made-up fin: >= 3 is the same test
    // schematicLayout.ts, orkFile.ts:533 and FinPointsEditor use, so all
    // four agree that a sub-3-point set draws nothing at all.
    if (child.type === 'freeformfinset' && ffPoints.length < 3) return;
    const root = kernelNum(child, 'rootChord');
    const height = kernelNum(child, 'height');
    // An absent dimension is the kernel's (tree/kernelDefaults.ts), here and
    // for every part below, as the printed part and the side view read it.
    const thickness = kernelNum(child, 'thickness');
    // A freeform fin stations by its ROOT CHORD, the last point's x. Using
    // max-x put every 'bottom'/'middle'-anchored fin with an overhanging tip
    // forward of where it flies in every STL/OBJ/glTF export — by 119.5 mm on
    // `ninja_4in_54mm-MMT.ork`. For the other two fin types the two are the
    // same number.
    const start = axialStart(child, axialLength(child), pStart, pLen);
    // The fin's y = 0 is the mount's radius at the LEADING EDGE, and a
    // freeform root follows the mount's surface (finRoot.ts) — on a transition
    // that is not the one radius it was drawn at, the larger end's (audit
    // 2026-09-30). On a body tube it is the tube radius, as before.
    // A self-intersecting planform is refused, not extruded. three's earcut
    // silently DELETES vertices it cannot triangulate, so the caps come out
    // holed while the side walls stay complete: measured on the exact fixture
    // solidMesh.test.ts:525 uses to prove the refusal, buildPieces returned 222
    // triangles against a sound 228. `finOutlineProblem` is the same check both
    // importers and the fin editor already run — this path inherited none of it
    // (2026-09-08 audit).
    if (child.type === 'freeformfinset') {
      let valid = validOutlines.get(child);
      if (valid === undefined) {
        valid = finOutlineProblem(ffPoints) === null;
        validOutlines.set(child, valid);
      }
      if (!valid) return;
    }
    const mounted = child.type === 'freeformfinset' ? finOnMount(ffPoints, start - pStart, mount) : null;
    const r0 = mounted ? mounted.r0 : mount.radiusAt(start - pStart);

    // The planform as closed loops in the fin's own frame (x aft of the
    // leading root corner, y off the root).
    let loops: [number, number][][];
    if (mounted) {
      // ffPoints, not a re-read with a default: the >= 3 guard at the top of
      // this function is what makes raw[0] safe, and reading the key twice is
      // how the two fell out of step in the first place. `mounted.lobes` is
      // those points with the root corners on the body, any point inside the
      // body raised to it and, on a transition, the root walked along it — on
      // a body tube the same points, unless one of them touches the tube.
      //
      // And the refusal above again, on what is extruded rather than on what
      // was typed: a loop can still cross its root where an edge cuts through
      // a curved body between two points that clear it, or past the mount's
      // end, where the kernel raises nothing. Each loop is closed here, so its
      // last edge is tested too.
      if (!seated.has(child)) {
        if (mounted.lobes.some((l) => finOutlineIntersection([...l, l[0]!]) !== null)) {
          validOutlines.set(child, false);
          return;
        }
        seated.add(child);
      }
      loops = mounted.lobes;
    } else if (child.type === 'ellipticalfinset') {
      // A TRUE half-ellipse: x as cos and y as sin over the SAME parameter.
      // Until 2026-09-21 this walked x linearly while y ran as sin(pi*t),
      // which is a sine hump, not an ellipse — it encloses (2/pi)*root*height
      // against the ellipse's (pi/4)*root*height, 18.94 % short, with the
      // wrong curve at both root corners. v0.044 fixed exactly this in
      // solidMesh.ts and stopped there, so the printable part and the shell
      // have disagreed since. This is byte-for-byte solidMesh.ts:410-415 and
      // finTemplate's finOutline(), STEPS included, so the shell, the printed
      // part, the DXF and the paper template now describe one curve.
      //
      // Display and export only: fin aerodynamics come from the kernel out of
      // rootChord/height, never from these points.
      const steps = 64;
      const ellipse: [number, number][] = [[0, 0]];
      for (let i = 1; i < steps; i++) {
        const t = (Math.PI * i) / steps;
        ellipse.push([(root / 2) * (1 - Math.cos(t)), height * Math.sin(t)]);
      }
      // Explicit, and the loop stops one short of it: at t = pi the parametric
      // point is (root, 1.2e-16*height), which would leave a degenerate sliver
      // for earcut to make a zero-area triangle out of before the loop closes.
      ellipse.push([root, 0]);
      loops = [ellipse];
    } else {
      const tip = kernelNum(child, 'tipChord');
      const sweep = kernelNum(child, 'sweep');
      loops = [[[0, 0], [sweep, height], [sweep + tip, height], [root, 0]]];
    }

    // A planform with NO AREA is not a fin: a trapezoid or elliptical set at
    // height 0, which the height field allows, or a freeform outline lying
    // along its root. ExtrudeGeometry gives it no caps and keeps the side
    // walls — an open sheet of coplanar quads, 18 triangles for a 3-fin set
    // against a sound 36 — and it went into the display-shell STL, OBJ and glTF
    // while solidMesh.extrudePolygon refuses the same outline (audit
    // 2026-09-30). Skipped as the zero-thickness set below is. The test is the
    // AREA, not extrudePolygon's face count: ear-clipping drops a corner lying
    // EXACTLY on a straight edge — a flat run along the root, say — so a sound
    // fin with one fails a count (extrudePolygon refuses that fin outright).
    const areaLoops = loops.filter((l) => enclosesArea(l));
    const shapes = areaLoops.map((l) => {
      const shape = new THREE.Shape();
      shape.moveTo(l[0]![0], l[0]![1]);
      for (let i = 1; i < l.length; i++) shape.lineTo(l[i]![0], l[i]![1]);
      shape.closePath();
      return shape;
    });
    if (!shapes.length) return;

    // A zero-or-negative depth extrudes to COINCIDENT caps: measured on a
    // 3-fin trapezoid at thickness 0, 228 triangles of which 24 had exactly
    // zero area, and the whole-rocket STL still wrote 11,484 bytes.
    // `solidMesh.extrudePolygon` refuses this outright; this path did not
    // (2026-09-08 audit). Skip the set rather than draw a fin with no
    // thickness — the same answer the >= 3 point guard above gives.
    if (!(thickness > 0)) return;

    // FinSet.getInstanceOffsets (FinSet.java:1762-1770) cants about length/2
    // before clocking. Use the ROOT chord, not a freeform tip's max-x. Our
    // frame matches the kernel's +Z, so rotate_y has the same positive sign.
    // Match setCantAngle's +/-15 degree clamp (FinSet.java:239).
    const cant = Math.max(-Math.PI / 12, Math.min(Math.PI / 12, num(child, 'cant', 0)));
    const front = start - pStart;
    const placement: FinPlacement = {
      front, r0, mount, seated: mounted !== null, cant, halfChord: axialLength(child) / 2,
      ...(mounted ? { rootLine: mounted.root } : {}),
    };
    // Root fillets meet the fin's side and the body. A trapezoidal or
    // elliptical root is still drawn straight at the leading edge's radius
    // (only a freeform root is seated on the mount — finRoot.ts; a limit
    // older than N062), so on a transition its fillet would hang above a
    // boat tail or sink into a flare: such a set draws none (N062 review,
    // round 4). The flight counts the fillet's mass either way.
    const filletR = mounted !== null || mount.flat ? num(child, 'filletRadius', 0) : 0;

    // A rounded or airfoil section is drawn by its section law (finSurface.ts);
    // the thickness at each point comes from the fin's OWN leading and trailing
    // edges AS SEATED (finChords.ts's seatedChordPoints: root corners on the
    // body, as the kernel flies the fin; root closing edge left out), not from
    // where a seated lobe is clipped — so a last point typed at y = 0 and one
    // stored on the body draw one mesh. Square — and a shaped section with no
    // single chord at some height, as seated on these lobes (finChords.ts's
    // sectionChordProblem, the predicate the print and the panel's note
    // share) — keeps the flat prism below, unchanged.
    const own = child.type === 'freeformfinset' ? seatedChordPoints(ffPoints, start - pStart, mount) : loops[0]!;
    const mac = mounted ? sectionMacGeometry(ffPoints, front, mount, cant)
      : cant !== 0 ? sectionMacGeometry(own, front, mount, cant, height) : undefined;
    const shaped = shapedFin(child, own, areaLoops, thickness, undefined, mac);
    const planformStations = filletR > 0 ? areaLoops.flatMap(loop => loop.map(([x]) => x)) : [];
    let geo: THREE.BufferGeometry;
    if (shaped) {
      cantMesh(shaped.mesh, placement);
      const fillet = filletR > 0
        ? filletMesh(placement, rootRuns(placement, areaLoops, [...shaped.rootStations, ...planformStations]), filletR, shaped.halfAt, shaped.reach)
        : null;
      geo = finGeometry([shaped.mesh, fillet]);
    } else {
      geo = new THREE.ExtrudeGeometry(shapes, { depth: thickness, bevelEnabled: false });
      geo.translate(0, 0, -thickness / 2);

      if (cant !== 0) {
        const halfChord = placement.halfChord;
        // Extend root vertices to the tube before canting, as FinSet's
        // getFinCantYOffset does (audit 2026-10-11, S4b-3). Tips stay put.
        const vertices = geo.getAttribute('position');
        for (let j = 0; j < vertices.count; j++) {
          const x = vertices.getX(j);
          if (!onRoot(placement, x, vertices.getY(j))) continue;
          vertices.setY(j, cantRootY(placement, x, vertices.getY(j)));
        }
        geo.translate(-halfChord, 0, 0);
        geo.rotateY(cant);
        geo.translate(halfChord, 0, 0);
        geo.computeVertexNormals();
      }
      // Root fillets against the prism's flat sides.
      const fillet = filletR > 0
        ? filletMesh(placement, rootRuns(placement, areaLoops, planformStations), filletR, () => thickness / 2, planformReach(areaLoops))
        : null;
      if (fillet) {
        const merged = finGeometry([fillet], geo);
        geo.dispose();
        geo = merged;
      }
    }

    let tipRadius = r0;
    for (const loop of areaLoops) {
      for (const [, y] of loop) tipRadius = Math.max(tipRadius, r0 + y);
    }
    reach(tipRadius);
    const finish = finishOf(child);
    for (let i = 0; i < count; i++) {
      const angle = num(child, 'rotation', 0) + (2 * Math.PI * i) / count;
      // Fin lies in the XY plane, root on the surface (+Y), then rotate about X.
      const g = geo.clone();
      g.translate(start, r0, 0);
      g.applyMatrix4(new THREE.Matrix4().makeRotationX(angle));
      if (xform) g.applyMatrix4(xform); // off-axis pod instance
      pieces.push({ key: `fin${k++}`, geometry: g, color: nodeColor(child, MAT.fin), ...(finish !== undefined ? { finish } : {}) });
    }
    geo.dispose();
  };

  // `mount` is the parent's outer surface, which a fin's root sits on; every
  // other child is placed by the one radius `pRadius`.
  const addChildren = (
    parent: ComponentNode, pStart: number, pLen: number, pRadius: number, xform?: THREE.Matrix4,
    mount: MountSurface = flatMount(pRadius, pLen),
  ) => {
    for (const child of parent.children ?? []) {
      if (child.id && hidden.has(child.id)) continue;
      if (!hasSurfaceSize(child)) continue;
      if (child.type === 'trapezoidfinset' || child.type === 'ellipticalfinset' || child.type === 'freeformfinset') {
        addFins(child, pStart, pLen, mount, xform);
      } else if (child.type === 'tubefinset') {
        // Ring of open tubes around the body, each tangent to the surface.
        const count = finCountOf(child);
        const len = axialLength(child);
        const rt = tubeFinRadius(child, pRadius);
        if (!(rt > 0 && len > 0)) continue;
        // No kernel constant for the wall: an absent one inherits the tube's.
        const wall = tubeFinWall(child, rt,
          parent['filled'] === true ? pRadius : kernelNum(parent, 'thickness'));
        if (!(wall > 0)) continue;
        const start = axialStart(child, len, pStart, pLen);
        reach(pRadius + 2 * rt);
        for (let i = 0; i < count; i++) {
          const angle = num(child, 'rotation', 0) + (2 * Math.PI * i) / count;
          // Open tube: an annulus extruded along the body axis.
          const ring = new THREE.Shape();
          ring.absarc(0, 0, rt, 0, 2 * Math.PI, false);
          if (wall < rt) {
            const bore = new THREE.Path();
            bore.absarc(0, 0, rt - wall, 0, 2 * Math.PI, true);
            ring.holes.push(bore);
          }
          const geo = new THREE.ExtrudeGeometry(ring, { depth: len, bevelEnabled: false, curveSegments: 24 });
          // Extrude runs along +Z; rotate so the tube runs along +X (body axis),
          // then lift to the surface (+Y) and spin about X for the ring position.
          geo.rotateY(Math.PI / 2);
          geo.translate(start, pRadius + rt, 0);
          geo.applyMatrix4(new THREE.Matrix4().makeRotationX(angle));
          if (xform) geo.applyMatrix4(xform);
          const tubeFinish = finishOf(child);
          pieces.push({
            key: `tubefin${k++}`, geometry: geo, color: nodeColor(child, MAT.fin),
            ...(tubeFinish !== undefined ? { finish: tubeFinish } : {}),
          });
        }
      } else if (child.type === 'fairing') {
        // External shroud — a real shell now (v0.088), not a box: its two ends
        // are shaped independently and its underside is cut to the tube unless
        // the owner says otherwise. `shroudGeometry` builds it already sitting
        // on the +y surface at the right radius, so unlike the box it needs no
        // radial offset — only the rotation to its mounting angle.
        const len = axialLength(child);
        const wid = kernelNum(child, 'width');
        const hgt = kernelNum(child, 'height');
        const conformal = isConformal(child);
        const halfWidth = shroudHalfWidth(pRadius, wid, conformal);
        if (!(halfWidth > 0)) continue;
        const start = axialStart(child, len, pStart, pLen);
        reach(Math.hypot(pRadius + hgt, halfWidth));
        const ends = shroudEnds(child);
        const geo = shroudGeometry({
          length: len, width: wid, height: hgt, bodyRadius: pRadius,
          conformal, fore: ends.fore, aft: ends.aft,
        });
        place(`fairing${k++}`, geo, nodeColor(child, MAT.lug),
          [start, 0, 0], [num(child, 'angleOffset', 0), 0, 0], xform, undefined, child);
      } else if ((child.type as string) === 'protuberance') {
        // Drag bump, drawn as the frontal box it IS aerodynamically — width x
        // height — so what the eye reads is the area feeding the drag. It sits
        // at its own mounting angle, same as every other surface part.
        const len = axialLength(child);
        const wid = kernelNum(child, 'width');
        const hgt = kernelNum(child, 'height');
        const start = axialStart(child, len, pStart, pLen);
        reach(Math.hypot(pRadius + hgt, wid / 2));
        const geo = new THREE.BoxGeometry(len, hgt, wid);
        const pa = num(child, 'angleOffset', 0);
        const pd = pRadius + hgt / 2;
        place(`prot${k++}`, geo, nodeColor(child, MAT.lug),
          [start + len / 2, pd * Math.cos(pa), pd * Math.sin(pa)], [pa, 0, 0], xform);
      } else if (child.type === 'launchlug') {
        const len = axialLength(child);
        const r = kernelNum(child, 'outerRadius');
        reach(pRadius + 2 * r);
        const start = axialStart(child, len, pStart, pLen);
        const geo = new THREE.CylinderGeometry(r, r, len, 16);
        // Euler order XYZ gives Rx*Ry*Rz, so the -pi/2 about Z still lays the
        // cylinder along the body and the X term then swings it round.
        const la = num(child, 'angleOffset', 0);
        const ld = pRadius + r;
        // Line instances (v0.089): copies march aft from the node's position.
        const lugN = lineInstanceCount(child);
        const lugSep = num(child, 'instanceSeparation', 0);
        for (let li = 0; li < lugN; li++) {
          place(`lug${k++}`, geo.clone(), nodeColor(child, MAT.lug),
            [start + li * lugSep + len / 2, ld * Math.cos(la), ld * Math.sin(la)], [la, 0, -Math.PI / 2], xform);
        }
        geo.dispose();
      } else if (child.type === 'railbutton') {
        // Rail buttons had NO 3D drawing at all until v0.089 — a part the app
        // simulated and warned about was simply absent from the one view
        // people rotate to inspect the build. A button is a squat cylinder
        // standing off the surface, its axis radial: one per line instance
        // marching aft.
        // THE STANDOFF IS THE BUTTON'S OWN TOTAL HEIGHT (v0.103). It was the
        // literal 9.7 mm until then — the kernel constructor's default — so a
        // 1515 button (14.2 mm) and a micro button (4.05 mm) drew identically,
        // and the aft view drew a third height again. Same key the kernel now
        // flies (RailButtonCalc.java:57-60 makes totalHeight x OD the drag
        // reference area), so the drawing and the number finally agree.
        // THE STATION IS THE BUTTON'S CENTRE, and it is resolved with an axial
        // length of ZERO (v0.105). This view used to resolve it with the outer
        // diameter and then draw the cylinder aft of that point, which put the
        // drawn button OD/2 = 4.85 mm aft of the flown one on a 'top'-anchored
        // button and 4.85 mm forward of it on a 'bottom'-anchored one. The
        // kernel has no third answer to consult: `RocketComponent.java:86`
        // declares `protected double length = 0` and RailButton never assigns
        // it, and `RailButton.getInstanceBoundingBox` extends ±OD/2 ABOUT the
        // station. `axialLength` is that zero, shared with the side view and
        // the property panel so the three cannot drift again.
        const bd = num(child, 'outerDiameter', 0.0097);
        const bh = num(child, 'totalHeight', 0.0097);
        const station = axialStart(child, axialLength(child), pStart, pLen);
        const bGeo = new THREE.CylinderGeometry(bd / 2, bd / 2, bh, 16);
        const ba = num(child, 'angleOffset', 0);
        const bdst = pRadius + bh / 2;
        const bN = lineInstanceCount(child);
        const bSep = num(child, 'instanceSeparation', 0);
        for (let li = 0; li < bN; li++) {
          // CylinderGeometry's axis is +y; rotating about X by the mount angle
          // swings that radial axis around the body — no -pi/2 here, unlike
          // the lug, whose axis must lie ALONG the body.
          place(`rbtn${k++}`, bGeo.clone(), nodeColor(child, MAT.lug),
            [station + li * bSep, bdst * Math.cos(ba), bdst * Math.sin(ba)], [ba, 0, 0], xform);
        }
        bGeo.dispose();
        reach(Math.hypot(pRadius + bh, bd / 2));
      } else if (child.type === 'innertube' || child.type === 'tubecoupler') {
        // Motor mount / inner tube, one per cluster position — visible through
        // the translucent shell. A loaded motor seats flush against the
        // mount's aft end (how motors actually load), same as the 2D view.
        // 70 mm when absent, as it flies — this drew 50 (audit 2026-09-30).
        const len = axialLength(child);
        const start = axialStart(child, len, pStart, pLen);
        const r = child.type === 'tubecoupler'
          ? num(child, 'outerRadius', parent['filled'] === true ? 0 : Math.max(0, Math.min(mount.radiusAt(start - pStart),
            mount.radiusAt(start - pStart + len)) - kernelNum(parent, 'thickness')))
          : kernelNum(child, 'outerRadius');
        // A tube can sit OFF the centreline on its own, independently of any
        // cluster pattern: desktop's "split cluster" makes each motor tube
        // exactly that, one radius and one angle apiece. Both fields are
        // editable here (schema RADIAL_PLACEMENT), read from <radialposition>
        // and written back by orkFile, and scaled by scaleRocket — but until
        // v0.105 only the AFT view drew them (AftView.tsx:215-217), so a split
        // cluster spread out end-on and stacked on the axis in the side and 3D
        // views. Angle 0 is +y, the same convention every radial part uses.
        const rp = child.type === 'innertube' ? num(child, 'radialPosition', 0) : 0;
        const rd = child.type === 'innertube' ? num(child, 'radialDirection', 0) : 0;
        const ry = rp * Math.cos(rd);
        const rz = rp * Math.sin(rd);
        const motor = child.id ? overrideFor(motors, child.id) : undefined;
        const parentAxisR = axisR;
        // The pattern turns with the tube's direction as well as sitting along
        // it — the kernel's getPoints(clusterRotation − radialDirection).
        for (const off of child.type === 'innertube' ? clusterOffsets(
          child['cluster'] as string | undefined, r,
          num(child, 'clusterScale', 1), num(child, 'clusterRotation', 0), { radialDirection: rd },
        ) : [{ y: 0, z: 0 }]) {
          const y = ry + off.y;
          const z = rz + off.z;
          axisR = parentAxisR + Math.hypot(y, z);
          if (child.type === 'innertube' && len > 0 && r > 0) {
            place(`inner${k++}`, new THREE.CylinderGeometry(r, r, len, 32), nodeColor(child, MAT.inner),
              [start + len / 2, y, z], [0, 0, -Math.PI / 2], xform, 'glass');
            reach(r);
          }
          if (motor && motor.length > 0 && motor.diameter > 0) {
            const mR = motor.diameter / 2;
            const mStart = start + len - motor.length + num(child, 'motorOverhang', 0);
            place(`motor${k++}`, new THREE.CylinderGeometry(mR, mR, motor.length, 32), MAT.motor,
              [mStart + motor.length / 2, y, z], [0, 0, -Math.PI / 2], xform, 'motor');
            reach(mR);
          }
          const local = new THREE.Matrix4().makeTranslation(0, y, z);
          addChildren(child, start, len, r, xform ? new THREE.Matrix4().copy(xform).multiply(local) : local);
        }
        axisR = parentAxisR;
      } else if (isAssembly(child.type)) {
        // Off-axis pod / booster: place its whole sub-chain at the instance's
        // radius + angle (the addFins rotate-about-X primitive, lifted from one
        // fin to a mini-rocket). Nested pods compose transforms.
        const podChain = child.children ?? [];
        const podLen = axialLength(child);
        const podRadius = resolveAssemblyRadius(child, pRadius);
        const podStart = axialStart(child, podLen, pStart, pLen);
        const count = assemblyInstanceCount(child);
        const angleOffset = num(child, 'angleOffset', 0);
        const parentAxisR = axisR;
        axisR = parentAxisR + Math.abs(podRadius);
        for (const off of ringInstanceOffsets(count, podRadius, angleOffset)) {
          const m = new THREE.Matrix4().makeRotationX(off.angle)
            .multiply(new THREE.Matrix4().makeTranslation(podStart, podRadius, 0));
          addChain(podChain, xform ? new THREE.Matrix4().copy(xform).multiply(m) : m);
        }
        axisR = parentAxisR;
      }
      // Other internal components are not rendered in 3D (invisible in tubes).
    }
  };

  // Builds an axial nose→tail chain in its local frame; `xform` (when present)
  // is baked into every piece to place an off-axis pod instance. Returns the
  // chain's axial length.
  const addChain = (nodes: ComponentNode[], xform?: THREE.Matrix4): number => {
    let x = 0;
    for (const n of nodes) {
      // The kernel's length — a cleared one is its type's default, not 0
      // (audit 2026-09-30, row 373 regressed: only position.ts had changed).
      const len = axialLength(n);
      if (n.id && hidden.has(n.id)) {
        // Keep the station of every following part even when this one is hidden (C-B20).
        if (n.type === 'nosecone' || n.type === 'bodytube' || n.type === 'transition') x += len;
        continue;
      }
      if (n.type === 'nosecone') {
        const R = kernelNum(n, 'aftRadius');
        // A tail cone (flipped) points aft: base forward (tailCone.ts).
        const { fore, aft } = noseEnds(n, R);
        const shapeName = typeof n['shape'] === 'string' ? (n['shape'] as string) : 'ogive';
        if (len > 0 && R > 0) {
          const pts = lathePoints(shapeName, numOpt(n, 'shapeParameter'), len, fore, aft);
          place(`nose${k++}`, new THREE.LatheGeometry(pts, 48), nodeColor(n, MAT.nose),
            [x, 0, 0], [0, 0, -Math.PI / 2], xform, true, n);
          reach(R);
        }
        addChildren(n, x, len, R, xform, profileMount(shapeName, numOpt(n, 'shapeParameter'), len, fore, aft));
        x += len;
      } else if (n.type === 'bodytube') {
        const R = kernelNum(n, 'outerRadius');
        if (len > 0 && R > 0) {
          place(`body${k++}`, new THREE.CylinderGeometry(R, R, len, 48), nodeColor(n, MAT.body),
            [x + len / 2, 0, 0], [0, 0, -Math.PI / 2], xform, true, n);
          reach(R);
        }
        // Min-diameter mount: a motor loaded directly in this body tube.
        const tubeMotor = n.id ? overrideFor(motors, n.id) : undefined;
        if (tubeMotor && tubeMotor.length > 0 && tubeMotor.diameter > 0) {
          const mR = tubeMotor.diameter / 2;
          const mStart = x + len - tubeMotor.length + num(n, 'motorOverhang', 0);
          place(`motor${k++}`, new THREE.CylinderGeometry(mR, mR, tubeMotor.length, 32), MAT.motor,
            [mStart + tubeMotor.length / 2, 0, 0], [0, 0, -Math.PI / 2], xform, 'motor');
          reach(mR);
        }
        addChildren(n, x, len, R, xform);
        x += len;
      } else if (n.type === 'transition') {
        const { fore: rf, aft: ra } = displayTransitionEnds(n);
        const shapeName = typeof n['shape'] === 'string' ? (n['shape'] as string) : 'conical';
        // Same lathe pattern as the nose: profile y runs fore→aft, and after
        // rotation.z = -π/2 the lathe's +Y axis points along +X (aft).
        // node['clipped'] (.ork <shapeclipped>) rides along so an unclipped
        // file draws the way it simulates.
        const clipped = typeof n['clipped'] === 'boolean' ? (n['clipped'] as boolean) : undefined;
        const R = Math.max(rf, ra);
        if (len > 0 && R > 0) {
          const pts = lathePoints(shapeName, numOpt(n, 'shapeParameter'), len, rf, ra, clipped);
          place(`trans${k++}`, new THREE.LatheGeometry(pts, 48), nodeColor(n, MAT.transition),
            [x, 0, 0], [0, 0, -Math.PI / 2], xform, true, n);
          reach(R);
        }
        // A fin roots on the profile it is drawn on, not at the larger end.
        addChildren(n, x, len, R, xform,
          profileMount(shapeName, numOpt(n, 'shapeParameter'), len, rf, ra, clipped));
        x += len;
      }
    }
    return x;
  };

  // Stages flatten into one nose-to-tail chain (sustainer first, boosters after).
  const chain = tree.components.flatMap((n) => (n.type === 'stage' ? n.children ?? [] : [n]));
  const totalLen = addChain(chain);

  return { pieces, totalLen: Math.max(totalLen, 0.05), maxR };
}
