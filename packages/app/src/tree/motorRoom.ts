import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { isAssembly } from './assembly.js';
import { clusterOffsets } from './cluster.js';
import { lineInstanceCount } from './counts.js';
import { frameContaining } from './mountAngle.js';
import { num, numOpt } from './nodeNum.js';
import { absoluteStations, axialLength, type AbsoluteStation } from './position.js';
import { mountBore } from './scaleRocket.js';
import { solidContextFor } from './solidContext.js';
import { profileRadius } from './shapeProfile.js';
import { noseEnds } from './tailCone.js';
import { resolveTransitionRadii } from './transitionRadii.js';
import { ancestorsOf, findNode, nameOr } from './treeModel.js';
import { lookupTable } from '../services/xmlUtil.js';

/**
 * How long a motor this mount has room for — the estimate behind the
 * "Max motor length" field's ⌾ button (owner, 2026-08-30: *"the length from
 * the aft of the motor tube to whatever the first obstruction would be — a
 * bulkhead in an ebay, a baffle, the nosecone, etc."*).
 *
 * It measures forward from the mount's AFT end, because that is where a motor
 * seats (the 2D view draws it flush there, and `motorOverhang` is how far it
 * is allowed to stick out past it).
 *
 * **THE MOUNT TUBE IS NOT A LIMIT** (owner ruling, 2026-09-01b): *"motors are
 * allowed to be longer than the motor mount tube. The motor mount tube merely
 * provides a framework for the motor to sit in — motors are frequently longer
 * than the motor mount tube. In most dual deploy rockets, the first real
 * obstruction that stops a motor is the aft bulkhead on the electronics bay."*
 * So the search walks forward out of the mount and on up the stage, and it
 * stops at the first thing a motor case cannot pass:
 *
 * - an **engine block** or **bulkhead** forward in the same stage and the
 *   same airframe that is IN THIS MOTOR'S WAY — the two components that exist
 *   to stop a motor, and the ebay's aft bulkhead is the one he means. One
 *   inside the mount always is; anywhere else its section has to cover part
 *   of the motor's (`inTheWay`), so a thrust ring in an outboard tube BESIDE
 *   the mount stops only the outboard motor. A bulkhead with a hole through
 *   it — an eyebolt's, a baffle's — is one too, though a `.rkt` opens it as a
 *   centering ring with that bore (`holedBulkhead`, `isBulkhead`): its hole
 *   counts, so it stops a motor the hole is too small for;
 * - the aft end of a **nose cone**, which a motor cannot enter;
 * - the aft end of a **transition that narrows going forward**, which closes
 *   down below the tube the motor is travelling up — an AUTOMATIC (absent)
 *   radius read the way the kernel reads it, off the chain member beside it;
 * - failing all of those, the stage's own forward end, or the forward end of
 *   the pod set or strap-on the mount is in. It never crosses a STAGE
 *   boundary: stages separate, so a booster's motor cannot run up into the
 *   sustainer.
 *
 * "The same airframe" is the mount's own angular frame (mountAngle.ts
 * `frameContaining`): the core's inline stack, or the pod set or strap-on it
 * sits in (audit 2026-09-22, row 359). A pod is a separate tube beside the
 * core; its nose cone and bulkheads are no more in a core motor's way than the
 * core's are in a pod motor's. The search used to span every frame in the
 * stage, so a pod's nose cone "limited" the core motor — and a mount's figure
 * feeds that mount's Room for and ⌾ Estimate, whose Max motor length filters
 * that mount's motor browser and Batch candidates.
 *
 * Deliberately NOT an obstruction:
 *
 * - a **centering ring** or **tube coupler** around or inside the mount. A
 *   ring's bore is the motor tube's outside — the motor passes through it —
 *   and treating it as a stop would return a few millimetres on almost every
 *   high-power rocket. (The holed bulkhead above is the one ring that stops.)
 * - a **mass component** (owner ruling, 2026-09-01). This used to block, on
 *   the reasoning that a mass component is how an altimeter sled gets
 *   modelled. That was wrong, and his own 4" Wildman Extreme is the
 *   counter-example: he models the **motor retainer** as a mass component near
 *   the aft end to get the CG right, and *"a motor retainer is designed to
 *   keep a motor in place, not block it from being installed"*. Blocking on it
 *   measured the room from the retainer forward and reported a few centimetres
 *   on a rocket that takes a 74mm case.
 *
 *   The general point, and it is why this is the right rule rather than a
 *   special case: a mass component is a **mass abstraction with no bore and no
 *   radius**, so nothing about it says whether a motor can pass. Guessing that
 *   it cannot is the guess that breaks a real design. Anything genuinely in
 *   the way has a component type that says so — an engine block or a bulkhead.
 *
 * - a **parachute**, **streamer** or **shock cord** in the mount, which have
 *   never blocked and must not start: they move out of the way when a motor is
 *   loaded (owner, same ruling).
 *
 * It is an ESTIMATE and the UI says so. It cannot know about a baffle modelled
 * as something else, wadding, or a chute packed hard against the block.
 *
 * **Read `limitedBy` before trusting the number.** Since the mount stopped
 * being a limit, a design that models no internal structure at all can measure
 * most of its own airframe — and it will say so, naming the nose cone or the
 * front of the airframe rather than a bulkhead. That is the honest answer to
 * "nothing is in the way", and it is the cue to model the ebay bulkhead if a
 * real number is wanted.
 */
export interface MotorRoom {
  /** Metres, including any motorOverhang the mount allows. */
  lengthM: number;
  /** What set the limit, for the note under the field. */
  limitedBy: string;
}

/** Why a mount has no bore: ticked Solid (filled), or a wall at least as thick as its radius. */
export type NoBore = 'solid' | 'wall';

/**
 * Why this mount has no bore (`mountBore` 0), or null when it has one. A mount
 * with none holds no motor and `estimateMotorRoom` answers null for it, as it
 * does for a mount it cannot place — and the Max motor length field, told only
 * that, blamed the mount's length, position and overhang. A case airframe's
 * bore is its outside, so it always has one.
 */
export function noBoreReason(mount: ComponentNode): NoBore | null {
  if (mountBore(mount) > 0) return null;
  return mount.type === 'bodytube' && mount['filled'] === true ? 'solid' : 'wall';
}


/**
 * A solid bulkhead or a BULKHEAD WITH A HOLE: a `.rkt` bulkhead the file gives a
 * hole opens as a centering ring with that bore, so that it weighs what RockSim
 * weighs (rocksimFile.ts, `holedBulkhead`), and it is still a wall. Read as a
 * plain ring, LifeProof Rocket Upward.rkt's aft e-bay bulkhead, with a 6.35 mm
 * eyebolt hole, let this run on to the nose cone: 2.397 m of room where
 * 0.994 m is true, across 6 mounts in the RockSim corpus. Its hole counts in
 * `inTheWay`, so Glencoe Jupiter C's base plate, a 19.1 mm hole over an 18 mm
 * mount, stops nothing.
 */
function isBulkhead(n: ComponentNode): boolean {
  return n.type === 'bulkhead' || (n.type === 'centeringring' && n['holedBulkhead'] === true);
}

const DISPLAY: Record<string, string> = lookupTable({
  engineblock: 'engine block',
  bulkhead: 'bulkhead',
  nosecone: 'the nose cone',
  transition: 'the transition',
});

/** Chain members stack nose-to-tail; everything else sits inside its parent. */
const CHAIN = new Set(['nosecone', 'bodytube', 'transition']);

// Same 1 nm length tolerance as motorFitWarnings.
const STATION_TOLERANCE_M = 1e-9;

/**
 * Every component in one stage, with its axial extent measured from that
 * stage's FORE end and increasing aft: `position.absoluteStations` asked of
 * that stage alone (audit 2026-09-22, row 360). This was a copy of that walk,
 * and like it placed every child of a pod set at the pod's start instead of
 * stacking the pod's own chain — so a pod mount measured from a tube-length
 * away. One walk now, one placement rule.
 */
function stationsInStage(stage: ComponentNode): Map<string, AbsoluteStation> {
  return absoluteStations({ name: '', components: [stage] } as RocketTree);
}

/**
 * A transition closes down going forward, so a motor cannot continue past it.
 *
 * An ABSENT radius is AUTOMATIC in the kernel (`Transition.getAutoForeRadius`
 * / `getAutoAftRadius`): the fore end takes the chain member in front's aft
 * radius, the aft end the member behind's fore radius, and 25 mm with no
 * neighbour. This read an absent radius as 0 (audit 2026-09-22, row 371), so
 * a reducer whose aft end follows the wider tube behind it read as opening
 * forward and was walked straight past — measured 1.05 m of room where 0.60 m
 * is true — and a boat tail with an automatic fore end read as a reducer and
 * cut the room short. An end with no number either way (two transitions
 * sharing a blank face) counts as a stop: an estimate that cannot size a
 * transition should not promise the motor gets past it.
 */
function narrowsForward(n: ComponentNode): boolean {
  const fore = numOpt(n, 'foreRadius');
  const aft = numOpt(n, 'aftRadius');
  return fore === undefined || aft === undefined || fore < aft;
}

/** A point in an airframe's cross-section, metres; angle 0 is +y, as in every view. */
interface SectionPoint { y: number; z: number }

/**
 * Where a part's axis crosses its airframe's cross-section, one point per
 * instance, in its own frame (the core's, or the pod's or strap-on's). A chain
 * member is on that frame's axis. An inner tube moves what it holds by
 * `radialPosition` along `radialDirection` and spreads it by its cluster
 * pattern — the kernel's `InnerTube.getClusterPoints`, which `clusterOffsets`
 * mirrors for the aft and 3D views. Every other part is coaxial with what it
 * sits in: the bridge gives a ring, block or bulkhead no radial offset.
 */
function axisCentres(tree: RocketTree, node: ComponentNode): SectionPoint[] {
  const outward = [node, ...ancestorsOf(tree, node.id ?? '')];
  const root = outward.findIndex((n) => CHAIN.has(n.type) || isAssembly(n.type) || n.type === 'stage');
  let points: SectionPoint[] = [{ y: 0, z: 0 }];
  for (const n of outward.slice(0, root < 0 ? outward.length : root).reverse()) {
    if (n.type !== 'innertube') continue;
    const rp = num(n, 'radialPosition', 0);
    const rd = num(n, 'radialDirection', 0);
    const pattern = clusterOffsets(n['cluster'] as string | undefined, num(n, 'outerRadius', 0.0095),
      num(n, 'clusterScale', 1), num(n, 'clusterRotation', 0), { radialDirection: rd });
    points = points.flatMap((p) => pattern.map((o) => ({
      y: p.y + rp * Math.cos(rd) + o.y,
      z: p.z + rp * Math.sin(rd) + o.z,
    })));
  }
  return points;
}

/**
 * Whether an engine block or bulkhead is in this mount's motor's way: whether
 * its solid section — a full disc for a bulkhead, a ring for an engine block or
 * a bulkhead with a hole (`stopsMotor`) — covers any part of the motor's (audit
 * 2026-09-30).
 *
 * One INSIDE the mount always is: it is there to stop this motor. This used to
 * be the rule for every stop in the mount's airframe, so a thrust ring inside
 * a shorter OUTBOARD tube beside a core mount stopped the core motor too —
 * 0.175 m "to engine block" on a 0.6 m airframe whose core has 0.6 m, which
 * hid motors that fit from the browser's fit filter and from Batch. A part
 * inside a tube is confined to that tube's bore, and a tube beside the mount
 * never overlaps the motor; a tube IN LINE ahead of it does, and the motor
 * runs on into it, so a block there still counts. That is why this compares
 * sections rather than asking which tube a part is listed under.
 *
 * The same test settles an engine block hung on the AIRFRAME: the kernel
 * sizes it to the airframe's bore and makes it a ring `thickness` deep
 * (`ThicknessRingComponent.getInnerRadius`), so a thin ring at the wall lets a
 * motor through its hole and one deep enough to reach the motor's section
 * stops it. (No view draws that hole — the side view boxes the block at full
 * height — which is why `limitedBy` names the stop that did count.) A part
 * with an automatic radius that cannot be sized is counted, as an unsized
 * transition is.
 */
function inTheWay(
  tree: RocketTree, mount: ComponentNode, stop: ComponentNode,
  motor: { centres: SectionPoint[]; r: number },
): boolean {
  // A holed bulkhead can pass the motor even when it sits inside the mount.
  if (stop.type !== 'centeringring' && ancestorsOf(tree, stop.id ?? '').some((a) => a.id === mount.id)) return true;
  // An explicit radius as the kernel bridge takes it, else the automatic one:
  // the bore it sits in, resolved as the STL and DXF exports size this part.
  const outer = numOpt(stop, 'outerRadius') ?? solidContextFor(tree, stop).parentInnerRadius;
  if (outer === undefined) return true;
  const inner = stop.type === 'engineblock'
    ? Math.max(outer - num(stop, 'thickness', 0.00095), 0) // the bridge's default wall
    : stop.type === 'centeringring' ? num(stop, 'innerRadius', 0) // a holed bulkhead's own hole
    : 0;
  return axisCentres(tree, stop).some((s) => motor.centres.some((m) => {
    const d = Math.hypot(m.y - s.y, m.z - s.z);
    return d - motor.r < outer && d + motor.r > inner;
  }));
}

export function estimateMotorRoom(tree: RocketTree, mountId: string): MotorRoom | null {
  const room = measureMotorRoom(tree, mountId);
  return room?.lengthM ? room : null;
}

/** Fit advisories need to distinguish a known zero clearance from an unavailable estimate. */
export function measureMotorRoom(tree: RocketTree, mountId: string): MotorRoom | null {
  tree = resolveTransitionRadii(tree);
  const mount = findNode(tree, mountId);
  if (!mount) return null;
  if (!(axialLength(mount) > 0)) return null;

  // The mount's own stage. The walk never leaves it: stages separate, so a
  // booster's motor cannot run forward into the sustainer.
  let stations: Map<string, AbsoluteStation> | null = null;
  for (const c of tree.components ?? []) {
    if (c.type !== 'stage') continue;
    const s = stationsInStage(c);
    if (s.has(mountId)) { stations = s; break; }
  }
  if (!stations) {
    // A legacy flat tree has no stage wrappers: the component list is itself
    // one nose-to-tail chain, which is how the schematic reads it too.
    const flat = {
      type: 'stage',
      children: (tree.components ?? []).filter((c) => c.type !== 'stage'),
    } as ComponentNode;
    const s = stationsInStage(flat);
    if (s.has(mountId)) stations = s;
  }
  if (!stations) return null;

  const mine = stations.get(mountId);
  if (!mine) return null;
  const mountAft = mine.end;
  const mountAncestors = new Set(ancestorsOf(tree, mountId).map(n => n.id));

  // The mount's own airframe: the core's inline stack, or the pod set or
  // strap-on it sits in — nothing in another frame can be in its way.
  const frame = new Set((frameContaining(tree, mountId) ?? []).map((n) => n.id));
  const assembly = ancestorsOf(tree, mountId).find((a) => isAssembly(a.type));

  // The forward limit, as a station. With nothing in the way at all it is the
  // front of the mount's airframe: the stage's own fore end (0), or the pod
  // set's or strap-on's own front.
  let limit = assembly?.id ? stations.get(assembly.id)?.start ?? 0 : 0;
  let limitedBy: string | null = null;

  // The motor's own section, for `inTheWay`: as wide as the mount's bore —
  // `mountBore`, the reading the motor browser's fit filter uses — at every
  // place the mount's tubes sit.
  const motor = { centres: axisCentres(tree, mount), r: mountBore(mount) / 2 };
  // A mount with no bore holds no motor — a SOLID tube (BodyTube
  // .getMotorMountDiameter is 0 when filled), or a wall as thick as the tube —
  // so there is no room to estimate. Measured anyway, a section of radius 0
  // slipped past a bulkhead on the axis and the room ran on to the nose cone.
  if (!(motor.r > 0)) return null;

  for (const { start, end, node } of stations.values()) {
    if (node.id === mountId || !frame.has(node.id)) continue;
    // An open base is not a bulkhead; its taper can still stop the motor.
    if ((node.type === 'nosecone' || node.type === 'transition') && mountAft - start > STATION_TOLERANCE_M
      && (mountAncestors.has(node.id) || end - mine.start > STATION_TOLERANCE_M)) {
      // The tube protects the motor until its fore end. A shell the tube
      // merely passes through, or one wholly aft of that end, is no stop.
      if (mine.start - start <= STATION_TOLERANCE_M) continue;
      let contact = mine.start;
      // A motor cannot enter a nose cone from behind (rule above): a mount that
      // reaches into one from the airframe aft of it holds the motor as far as the
      // mount goes and no further, so 0.1 mm of overlap cannot let the room run on
      // into the nose. A mount carried INSIDE the nose (a saucer) keeps its profile.
      const fromBehind = node.type === 'nosecone' && !mountAncestors.has(node.id);
      if (!fromBehind && node['filled'] !== true) {
        const ends = node.type === 'nosecone' ? noseEnds(node, num(node, 'aftRadius', 0.012))
          : { fore: numOpt(node, 'foreRadius'), aft: numOpt(node, 'aftRadius') };
        if (ends.fore === undefined || ends.aft === undefined) return null;
        const radiusAt = profileRadius(typeof node['shape'] === 'string' ? node['shape'] : node.type === 'nosecone' ? 'ogive' : 'conical',
          numOpt(node, 'shapeParameter'), end - start, ends.fore, ends.aft,
          typeof node['clipped'] === 'boolean' ? node['clipped'] : undefined);
        const reach = Math.max(...motor.centres.map(m => Math.hypot(m.y, m.z) + motor.r));
        const required = reach + Math.max(0, num(node, 'thickness', 0.002));
        if (radiusAt(mine.start - start) >= required && radiusAt(0) < required) {
          let lo = 0, hi = mine.start - start;
          for (let i = 0; i < 48; i++) {
            const mid = (lo + hi) / 2;
            if (radiusAt(mid) < required) lo = mid; else hi = mid;
          }
          contact = start + hi;
        } else if (radiusAt(mine.start - start) >= required) {
          continue;
        }
      }
      if (contact - limit > STATION_TOLERANCE_M) {
        limit = contact;
        limitedBy = nameOr(node, DISPLAY[node.type] ?? node.type);
      }
      continue;
    }
    const bulkhead = isBulkhead(node);
    const blocks = ((bulkhead || node.type === 'engineblock') && inTheWay(tree, mount, node, motor))
      || node.type === 'nosecone'
      || (node.type === 'transition' && narrowsForward(node));
    if (!blocks) continue;
    // The station map holds instance zero. Bulkheads and holed bulkheads can
    // also have line copies at signed separations. Check each aft face and
    // treat bulkhead faces flush with the mount's aft end as outside it.
    const count = bulkhead ? lineInstanceCount(node) : 1;
    const separation = num(node, 'instanceSeparation', 0);
    for (let i = 0; i < count; i++) {
      const face = end + i * separation;
      const outside = bulkhead ? face >= mountAft - STATION_TOLERANCE_M : face > mountAft + STATION_TOLERANCE_M;
      if (outside || face - limit <= STATION_TOLERANCE_M) continue;
      limit = face;
      // A holed bulkhead is named as the bulkhead it is.
      limitedBy = nameOr(node, DISPLAY[node.type === 'centeringring' ? 'bulkhead' : node.type] ?? node.type);
    }
  }

  // THE OVERHANG IS SIGNED, and clamping it at 0 was an over-report. The motor
  // seats with its aft face at `mountAft + overhang` (that is what the field
  // means — schema.ts labels it "Motor overhang (past aft end)" and lets it run
  // to −50 mm on both mount types), so the room forward of that face is
  // `mountAft - limit + overhang`. A positive overhang lengthened the estimate
  // correctly; a NEGATIVE one — a motor recessed so a retainer cap can close
  // over it, the ordinary min-diameter build — was silently thrown away, so a
  // mount with `motorOverhang: -0.02` reported 20 mm more room than it has.
  // That number is what the "Max motor length" ⌾ button writes and what gates
  // the motor browser, so it offered cases that do not fit the airframe.
  const room = mountAft - limit + num(mount, 'motorOverhang', 0);
  // Still the guard that catches the other end: a recess deep enough to close
  // the gap entirely (or a limit aft of the mount) yields no room at all.
  if (!Number.isFinite(room)) return null;
  return {
    lengthM: room > STATION_TOLERANCE_M ? room : 0,
    limitedBy: limitedBy
      ?? (!assembly ? 'the front of the airframe'
        : assembly.type === 'podset' ? 'the front of the pod' : 'the front of the strap-on'),
  };
}
