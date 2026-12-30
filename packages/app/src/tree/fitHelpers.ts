import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { axialLength, positionOf, startFromPosition } from './position.js';
import { num } from './nodeNum.js';
import { applyFieldLimit, fieldLimit } from './schema.js';
import { isTailCone } from './tailCone.js';
import { kernelNum } from './kernelDefaults.js';
import { clusterCount } from './cluster.js';
import { innerTubeSections } from './tubeLayout.js';
import { finCountOf } from './counts.js';
import { finTabInterval } from './finTab.js';

/**
 * The property panel's two one-shot FIT buttons — "Fit tab to motor tube" and
 * "Fit shoulder to tube ⌀" — as rules: what each would write, or null where
 * the panel does not offer it (and a shoulder fit marked `solid` where the
 * panel refuses it, as railButtonPlacement marks an infeasible pair). Moved
 * out of PropertyPanel's render body (audit 2026-09-22, extractions carried
 * from 8 September) so they can be tested without a panel;
 * PropertyPanel.oneShots.test.tsx pins the buttons.
 *
 * The readers are nodeNum's (the house reader): identical to the inline
 * `typeof … === 'number'` reads they replace for every finite value, while a
 * NaN counts as a missing field, as audit row 522 asks. Omitted tube radii
 * use the kernel defaults, so neither omission nor NaN offers a NaN depth.
 */

/** A new fin tab spans this fraction of the root chord. */
const NEW_TAB_FRACTION = 0.6;

export interface FinTabFit {
  /** Tab depth (m) from the body tube's outside to the fitted tube or wall. */
  depth: number;
  /** The fitted tube is a motor mount or a holder around one. */
  toMount: boolean;
  /** Whether the fitted depth reaches a tube (false: the body tube wall). */
  toTube: boolean;
  /** The one write. */
  patch: Partial<ComponentNode>;
}

/**
 * Tab depth to a reachable motor tube, a centred inner tube, or the body wall.
 * Only on a fin set whose parent is a body tube, and only when that leaves a
 * depth to fill.
 *
 * A fin with no tab yet gets one 60 % of the ROOT chord — `axialLength`, the
 * kernel's length: rootChord for a trapezoid/ellipse, the last point's x for a
 * freeform fin. This used to take the outline's furthest-aft x, so on a fin
 * whose tip overhangs its root the "60 %" tab came out as 60 % of the overhang
 * span: 288 mm on the 361 mm root of `ninja_4in_54mm-MMT.ork`'s fin shape, 80 %
 * of the root it promised. A tab offset method already chosen is kept.
 *
 * The motor tube is one the cut tab can reach (`tabContactRadius`). This
 * took the first inner tube in the parent that stated a radius, wherever it
 * sat (audit 2026-09-30 review): with a forward payload tube listed before the
 * mount, a 3" airframe's aft fins got a 28.6 mm tab that ran 5.8 mm into the
 * 29 mm mount, and canards reached a mount at the other end of the tube.
 *
 * Not on a SOLID tube either (Solid (filled), a dowel): it has no wall for a
 * tab to pass through and no motor tube inside it, so there is nothing to fit
 * — withheld, as on a nose cone or transition, which can be solid too. Read
 * through the wall a solid tube states, it offered that wall as the depth.
 */
export function finTabFit(fin: ComponentNode, parent: ComponentNode | 'stage' | null): FinTabFit | { reason: string; depth?: never; patch?: never; toMount?: never; toTube?: never } | null {
  if (!parent || parent === 'stage' || parent.type !== 'bodytube') return null;
  if (parent['filled'] === true) return null;
  const outerR = kernelNum(parent, 'outerRadius');
  const root = axialLength(fin);
  const tabFields: Partial<ComponentNode> = {
    ...(num(fin, 'tabLength', 0) > 0 ? {} : {
      tabLength: applyFieldLimit(fieldLimit(fin.type, 'tabLength')!, root * NEW_TAB_FRACTION),
    }),
    ...(typeof fin['tabOffsetMethod'] === 'string' ? {} : { tabOffsetMethod: 'middle', tabOffset: 0 }),
  };
  const interval = finTabInterval({ ...fin, ...tabFields }, root);
  if (!interval) return null;
  const contact = tabContactRadius(parent, fin, root, interval);
  if (typeof contact === 'string') return { reason: contact };
  // One-shot sizes obey the typed field's limits too (open-items, 22–23
  // September: "Fit shoulder can still write what it repairs").
  const limit = fieldLimit(fin.type, 'tabHeight')!;
  const reachDepth = contact === null ? Infinity : outerR - contact.radius;
  const toTube = reachDepth <= (limit.hmax ?? Infinity) && contact !== null;
  const depth = applyFieldLimit(limit, toTube ? reachDepth : kernelNum(parent, 'thickness'));
  if (depth <= 0) return null;
  return {
    depth,
    toMount: toTube && contact.motorMount,
    toTube,
    patch: {
      tabHeight: depth,
      ...tabFields,
    },
  };
}

/**
 * The radial height (m) at which the tab stock first touches a centred tube and its role,
 * or null when it cannot reach one. A string explains why a common fit across
 * the fin set is unavailable.
 *
 * A tube that only touches an end of the tab does not overlap it.
 * Stations are in the parent's frame.
 *
 * Prefer reachable MOTOR tubes — one marked as a motor
 * mount, or holding one (a 38 mm tube around a 29 mm adapter). Desktop's rule
 * alone loses the motor tube to a wider tube beside it — measured on the
 * RockSim corpus, 25 fin sets: 20 in kits whose piston, insulator tube or
 * sleeve overlaps the fins' root (Hydra, Matrix, Pterodactyl, 1/2-scale
 * Patriot, Black Brant VC) fell from the motor tube's 12.8-68.5 mm to
 * 1.6-46.3 mm, and 5 whose full-width inner tube left no depth lost the button.
 * Black_Brant_VC.rkt's own 18.0 mm tab passes its sleeve to the motor tube.
 * Without a reachable motor tube, use the closest centred inner tube.
 */
function tabContactRadius(
  parent: ComponentNode, fin: ComponentNode, root: number, interval: { x0: number; x1: number },
): { radius: number; motorMount: boolean } | null | string {
  const pLen = axialLength(parent);
  const span = (n: ComponentNode): [number, number] => {
    const len = axialLength(n);
    const start = startFromPosition(positionOf(n), len, pLen);
    return [start, start + len];
  };
  const holdsMount = (n: ComponentNode): boolean => (n.children ?? [])
    .some((c) => (c.type === 'innertube' || c.type === 'tubecoupler') && (c['motorMount'] === true || holdsMount(c)));
  // Conservative radial bound in the containing tube's frame, including any
  // descendants. A contained offset mount cannot change the holder's exterior.
  const [finFore] = span(fin);
  const pivot = finFore + root / 2;
  const cant = Math.max(-Math.PI / 12, Math.min(Math.PI / 12, num(fin, 'cant', 0)));
  const c = Math.cos(cant), tangent = Math.tan(cant);
  // Either cant direction gives the same gap to a centred tube.
  const sin = Math.abs(Math.sin(cant));
  const halfStock = kernelNum(fin, 'thickness') / 2;
  const x0 = interval.x0 - root / 2, x1 = interval.x1 - root / 2;
  const tabFore = pivot + x0 * c - halfStock * sin;
  const tabAft = pivot + x1 * c + halfStock * sin;
  const lateralGap = (fore: number, aft: number): number => {
    if (sin === 0) return 0;
    const lo = Math.max(fore, tabFore) - pivot;
    const hi = Math.min(aft, tabAft) - pivot;
    // The lateral bounds of the turned rectangle come from its stock faces
    // or its cut ends. Their extrema lie at a corner or a tube face.
    const minAt = Math.min(hi, Math.max(lo, x1 * c - halfStock * sin));
    const maxAt = Math.min(hi, Math.max(lo, x0 * c + halfStock * sin));
    const minZ = Math.max((-halfStock - minAt * sin) / c, (minAt * c - x1) / sin);
    const maxZ = Math.min((halfStock - maxAt * sin) / c, (maxAt * c - x0) / sin);
    return Math.max(0, minZ, -maxZ);
  };
  const obstacles: ReturnType<typeof innerTubeSections> = [];
  let motorContact: number | null = null;
  let tubeContact: number | null = null;
  for (const tube of parent.children ?? []) {
    if (tube.type !== 'innertube' && tube.type !== 'tubecoupler') continue;
    const [fore, aft] = span(tube);
    const alongside = aft > tabFore && fore < tabAft;
    const isMount = tube['motorMount'] === true || holdsMount(tube);
    const sections = innerTubeSections(tube, pLen).filter(s => s.end > tabFore && s.start < tabAft);
    if (!alongside || tube.type === 'tubecoupler') {
      if (sections.length && isMount) return 'A tube around the motor mount crosses the tabs. Set the tab depth by hand.';
      obstacles.push(...sections);
      continue;
    }
    const r = kernelNum(tube, 'outerRadius');
    // The tab contacts this tube's exterior, not the mounts inside its holder.
    if (num(tube, 'radialPosition', 0) !== 0 || clusterCount(tube['cluster'] as string | undefined) > 1
      || sections.some(s => Math.hypot(s.y, s.z) + s.r > r + 1e-9)) {
      if (isMount) return 'An offset or clustered motor mount can require different depths for different fins. Set the tab depth by hand.';
      obstacles.push(...sections);
      continue;
    }
    const lateral = lateralGap(fore, aft);
    if (!(r > 0) || lateral > r) continue;
    const contact = Math.sqrt(r ** 2 - lateral ** 2);
    tubeContact = Math.max(tubeContact ?? contact, contact);
    if (isMount) motorContact = Math.max(motorContact ?? contact, contact);
  }
  const selected = motorContact ?? tubeContact;
  if (selected !== null) {
    const outer = kernelNum(parent, 'outerRadius');
    const count = finCountOf(fin);
    for (let i = 0; i < count; i++) {
      const angle = num(fin, 'rotation', 0) + 2 * Math.PI * i / count;
      for (const s of obstacles) {
        const fore = Math.max(s.start, tabFore);
        const aft = Math.min(s.end, tabAft);
        if (aft <= fore) continue;
        const along = s.y * Math.cos(angle) + s.z * Math.sin(angle);
        const across = s.z * Math.cos(angle) - s.y * Math.sin(angle);
        const z0 = -(fore - pivot) * tangent, z1 = -(aft - pivot) * tangent;
        const nearestAcross = Math.min(Math.max(z0, z1), Math.max(Math.min(z0, z1), across));
        const nearest = Math.min(outer, Math.max(selected, along));
        if (Math.hypot(along - nearest, across - nearestAcross) < s.r + halfStock / c) {
          return 'Another part crosses at least one tab. Set the tab depth by hand.';
        }
      }
    }
  }
  return selected === null ? null : { radius: selected, motorMount: motorContact !== null };
}

export interface ShoulderFit {
  /** The fitted shoulder radius (m), bounded by the field's hard limits. */
  innerR: number;
  /** The one write. */
  patch: Partial<ComponentNode>;
  /**
   * The tube is SOLID (Solid (filled)): its bore is 0, and the panel refuses
   * the fit and says why instead of offering a zero shoulder.
   */
  solid?: true;
}

/**
 * Snap a nose cone's shoulder into the adjoining body tube
 * among the nose's SIBLINGS — the enclosing stage's children, or the rocket's
 * top level (`tree.components` holds only stage nodes since v0.009). Never a
 * tube forward of the nose; null when there is none.
 * A tube with no stated wall uses the kernel's default. A TAIL CONE's shoulder
 * is at its front (tailCone.ts), so it fits the nearest body tube AHEAD.
 *
 * A SOLID tube (Solid (filled)) has no bore — BodyTube.getInnerRadius is 0
 * when filled — so its fit is a zero shoulder marked `solid`, which the panel
 * refuses with its reason. Read through the wall a solid tube states, the fit
 * sized the shoulder to that wall, and to the tube's outside for the .ork
 * reader's solid tube, which states none.
 */
export function shoulderFit(
  tree: RocketTree, nose: ComponentNode, parent: ComponentNode | 'stage' | null,
): ShoulderFit | null {
  const siblings = parent && parent !== 'stage' ? (parent.children ?? []) : tree.components;
  const idx = siblings.findIndex((n) => n === nose || (nose.id !== undefined && n.id === nose.id));
  if (idx < 0) return null;
  const toward = isTailCone(nose) ? siblings.slice(0, idx).reverse() : siblings.slice(idx + 1);
  const tube = toward.find(n => n.type === 'bodytube' || n.type === 'transition' || n.type === 'nosecone');
  if (tube?.type !== 'bodytube') return null;
  if (tube['filled'] === true) return { innerR: 0, patch: { shoulderRadius: 0 }, solid: true };
  const outerR = kernelNum(tube, 'outerRadius');
  const innerR = applyFieldLimit(fieldLimit(nose.type, 'shoulderRadius')!, outerR - kernelNum(tube, 'thickness'));
  return { innerR, patch: { shoulderRadius: innerR } };
}
