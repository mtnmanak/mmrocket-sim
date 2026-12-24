/**
 * A fin set's own planform outline, in its own module so that the flight path (tree/mountAngle.ts's rail check)
 * can read it without importing solidMesh.ts and, through it, the fin-section drawing law
 * (finSection.test.ts's isolation test, N062 hard rule 1). solidMesh.ts re-exports it.
 */
import type { ComponentNode } from '@online-openrocket/engine';
import { kernelNum } from './kernelDefaults.js';

/**
 * The fin's own planform points (x aft of the leading root corner, y outward,
 * root on y = 0), BEFORE any seating or tab: the outline finCutContours cuts,
 * and the outline the shaped printable fin (shapedFinSolid) takes its chords
 * from. Null when the outline is unreadable or has fewer than three points.
 */
export function finPlanformPoints(node: ComponentNode): Array<[number, number]> | null {
  let pts: Array<[number, number]>;
  // An absent dimension is the kernel's (tree/kernelDefaults.ts): the tip here
  // was 25 mm where the kernel, the 3D view and the paper template had 30
  // (audit 2026-09-30).
  if (node.type === 'trapezoidfinset') {
    const root = kernelNum(node, 'rootChord');
    const tip = Math.max(kernelNum(node, 'tipChord'), 0);
    const sweep = kernelNum(node, 'sweep');
    const height = kernelNum(node, 'height');
    pts = [[0, 0], [sweep, height], [sweep + tip, height], [root, 0]];
  } else if (node.type === 'ellipticalfinset') {
    const root = kernelNum(node, 'rootChord');
    const height = kernelNum(node, 'height');
    // A TRUE half-ellipse, not a sine hump. The kernel's own planform is
    // EllipticalFinSet.java lines 17-25 (OpenRocket 24.12):
    //   POINT_X[i] = (Math.cos(a) + 1) / 2;  POINT_Y[i] = Math.sin(a);
    // i.e. x sweeps as cos and y as sin over the SAME parameter, which is what
    // makes it an ellipse. Walking x linearly while y goes sinusoidal (the
    // shape this used to emit) encloses (2/PI)*root*height instead of the
    // ellipse's (PI/4)*root*height — 19% small, and visibly the wrong curve
    // near the leading and trailing edges. The form below is the a -> PI - t
    // relabelling of the kernel's, chosen so the walk still runs leading root
    // -> tip -> trailing root; it is byte-for-byte the expression
    // finTemplate.ts's finOutline() already used for the printable SVG, so the
    // cut template, the DXF and the printed prism now describe one curve.
    // STEPS matches finOutline()'s so the two agree vertex-for-vertex.
    //
    // This CHANGES previously-shipped STL geometry — deliberately, it is a bug
    // fix. It is app-side mesh generation only: fin aerodynamics are computed
    // by the Java kernel from rootChord/height, never from these points, so
    // there is no simulation or differential-test impact.
    const steps = 64;
    pts = [];
    for (let i = 0; i <= steps; i++) {
      const t = (Math.PI * i) / steps;
      pts.push([(root / 2) * (1 - Math.cos(t)), height * Math.sin(t)]);
    }
  } else {
    const raw = node['points'];
    if (!Array.isArray(raw) || raw.length < 3) return null;
    pts = [];
    for (const p of raw as unknown[]) {
      // A NaN or infinite row is as unreadable as a string one (audit row
      // 522): it passed the typeof test and cut a NaN outline into the DXF.
      if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return null;
      pts.push([p[0], p[1]]);
    }
  }

  // An explicitly closed point list (last point repeating the first) would
  // make the tab merge retrace the root edge — treat it as open.
  while (pts.length > 1) {
    const a = pts[0]!;
    const b = pts[pts.length - 1]!;
    if (node.type === 'freeformfinset' ? a[0] === b[0] && a[1] === b[1]
      : Math.abs(a[0] - b[0]) <= 1e-7 && Math.abs(a[1] - b[1]) <= 1e-7) pts.pop();
    else break;
  }
  if (pts.length < 3) return null;
  return pts;
}
