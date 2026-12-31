import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { hasAssumedMotorBore } from '../services/assumedBore.js';
import { nearestCommonClass } from '../services/motorDb.js';
import { isAssembly } from './assembly.js';
import { clusterOffsets } from './cluster.js';
import { assemblyInstanceCount, lineInstanceCount } from './counts.js';
import { kernelNum } from './kernelDefaults.js';
import { frameContainingResolved } from './mountAngle.js';
import { num, numOpt } from './nodeNum.js';
import { absoluteStations, axialLength, type AbsoluteStation } from './position.js';
import { mountBore } from './scaleRocket.js';
import { resolvedParentBore } from './solidContext.js';
import { profileRadius } from './shapeProfile.js';
import { isTailCone, noseEnds } from './tailCone.js';
import { resolveTransitionRadii } from './transitionRadii.js';
import { ancestorsOf, findNode, nameOr } from './treeModel.js';
import { lookupTable } from '../services/xmlUtil.js';

/**
 * How long a motor this mount has room for — the estimate behind the
 * "Max motor length" field's ⌾ button (owner, 2026-08-30: *"the length from
 * the aft of the motor tube to whatever the first obstruction would be — a
 * bulkhead in an ebay, a baffle, the nosecone, etc."*).
 *
 * It measures forward from the motor's seated aft face, which the mount's
 * aft station and signed `motorOverhang` determine.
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
 * - the first solid or undersized section of a **transition or body tube**
 *   ahead of the mount. A transition's automatic radius comes from the
 *   adjoining airframe;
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
  bodytube: 'the body tube',
  engineblock: 'engine block',
  innertube: 'inner tube',
  bulkhead: 'bulkhead',
  nosecone: 'the nose cone',
  transition: 'the transition',
});

/** Chain members stack nose-to-tail; everything else sits inside its parent. */
const CHAIN = new Set(['nosecone', 'bodytube', 'transition']);

// Same 1 nm length tolerance as motorFitWarnings.
const STATION_TOLERANCE_M = 1e-9;
const RADIAL_TOLERANCE_M = 1e-9;

/** First obstruction while moving forward through a shell interval. */
function shellStop(fore: number, aft: number, reach: number, boreAt?: (station: number) => number): number {
  if (aft - fore <= STATION_TOLERANCE_M) return -Infinity;
  if (!boreAt || boreAt(aft) + RADIAL_TOLERANCE_M < reach) return aft;
  if (boreAt(fore) + RADIAL_TOLERANCE_M >= reach) return -Infinity;
  let lo = fore, hi = aft;
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2;
    if (boreAt(mid) < reach) lo = mid; else hi = mid;
  }
  return hi;
}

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
function axisCentres(node: ComponentNode, ancestors: readonly ComponentNode[]): SectionPoint[] {
  const outward = [node, ...ancestors];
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

function stopRadii(tree: RocketTree, stop: ComponentNode): { outer: number; inner: number } | undefined {
  // If no radius is stated, size the part to the bore it sits in, as for STL and DXF.
  const outer = stop.type === 'innertube' ? kernelNum(stop, 'outerRadius')
    : numOpt(stop, 'outerRadius') ?? resolvedParentBore(tree, stop);
  if (outer === undefined) return undefined;
  const inner = stop.type === 'innertube' ? Math.max(0, outer - kernelNum(stop, 'thickness'))
    : stop.type === 'engineblock'
    ? Math.max(outer - num(stop, 'thickness', 0.00095), 0) // the bridge's default wall
    : stop.type === 'centeringring' ? num(stop, 'innerRadius', 0) // a holed bulkhead's own hole
    : 0;
  return { outer, inner };
}

/**
 * Whether an engine block or bulkhead is in this mount's motor's way: whether
 * its solid section — a full disc for a bulkhead, a ring for an engine block or
 * a bulkhead with a hole (`stopsMotor`) — covers any part of the motor's (audit
 * 2026-09-30).
 *
 * An engine block that overlaps its own mount counts as a stop. This used to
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
  mount: ComponentNode, stop: ComponentNode,
  motor: { centres: SectionPoint[]; r: number }, overlapsMount: boolean, geometry: StopGeometry,
): boolean {
  const { radii } = geometry;
  if (!radii) return true;
  const intersects = sectionIntersects(motor, radii, geometry.centres);
  // Preserve the in-mount stop rule. A holed bulkhead or a stop wholly outside
  // the mount can clear the case regardless of where it sits in the tree.
  return intersects || (overlapsMount && stop.type !== 'centeringring'
    && geometry.ancestors.some((a) => a.id === mount.id));
}

function sectionIntersects(motor: { centres: SectionPoint[]; r: number },
  { outer, inner }: { outer: number; inner: number }, centres: SectionPoint[], tolerance = RADIAL_TOLERANCE_M): boolean {
  return outer > inner + RADIAL_TOLERANCE_M && centres.some(s => motor.centres.some(m => {
    const d = Math.hypot(m.y - s.y, m.z - s.z);
    return d - motor.r < outer && d + motor.r > inner + tolerance;
  }));
}

/** A constant ring or disc occupies this whole interval. */
function stockContact(fore: number, aft: number, motor: { centres: SectionPoint[]; r: number },
  radii: { outer: number; inner: number }, centres: SectionPoint[]): number {
  return aft - fore > STATION_TOLERANCE_M && sectionIntersects(motor, radii, centres) ? aft : -Infinity;
}

const AIRFRAME_AXIS = [{ y: 0, z: 0 }];

/** The bore and outside of a tapered wall move together along its profile. */
function taperedContact(fore: number, aft: number, motor: { centres: SectionPoint[]; r: number },
  outerAt: (station: number) => number, boreAt: (station: number) => number): number {
  if (aft - fore <= STATION_TOLERANCE_M) return -Infinity;
  let contact = -Infinity;
  for (const centre of motor.centres) {
    const reach = Math.hypot(centre.y, centre.z) + motor.r;
    const edge = reach - 2 * motor.r;
    const hits = (x: number, tolerance?: number) => sectionIntersects({ centres: [centre], r: motor.r },
      { outer: outerAt(x), inner: Math.max(0, boreAt(x)) }, AIRFRAME_AXIS, tolerance);
    if (hits(aft)) return aft;
    // Enter the stock either through its bore or from outside the part.
    const fromOutside = outerAt(aft) <= edge;
    if (!fromOutside && boreAt(fore) + RADIAL_TOLERANCE_M >= reach) continue;
    const reached = fromOutside
      ? (x: number) => outerAt(x) > edge
      : (x: number) => boreAt(x) < reach;
    if (!reached(fore)) continue;
    let lo = fore, hi = aft;
    for (let i = 0; i < 48; i++) {
      const mid = (lo + hi) / 2;
      if (reached(mid)) lo = mid; else hi = mid;
    }
    if (hits(lo, 0)) contact = Math.max(contact, hi);
  }
  return contact;
}

interface StopGeometry {
  radii: ReturnType<typeof stopRadii>;
  centres: SectionPoint[];
  ancestors: ComponentNode[];
}

export function estimateMotorRoom(tree: RocketTree, mountId: string, selectedDiameterM?: number): MotorRoom | null {
  const room = measureMotorRoom(tree, mountId, selectedDiameterM);
  return room?.lengthM ? room : null;
}

/** Fit advisories need to distinguish a known zero clearance from an unavailable estimate. */
export function measureMotorRoom(tree: RocketTree, mountId: string, loadedDiameterM?: number): MotorRoom | null {
  return motorRoomMeasurer(tree)(mountId, loadedDiameterM);
}

/** Reuse the same geometry for measurements made on one tree. */
export function motorRoomMeasurer(source: RocketTree): (mountId: string, loadedDiameterM?: number) => MotorRoom | null {
  const tree = resolveTransitionRadii(source);
  // The frame and the blocker bore used to resolve the measurement snapshot
  // again. Preserve that second pass for automatic ends that depend on it.
  const resolved = tree === source ? tree : resolveTransitionRadii(tree);
  const stages = new Map<ComponentNode, Map<string, AbsoluteStation>>();
  const stageStations = (stage: ComponentNode) => {
    let stations = stages.get(stage);
    if (!stations) stages.set(stage, stations = stationsInStage(stage));
    return stations;
  };
  // Legacy flat trees have one unwrapped nose-to-tail chain.
  const flat: ComponentNode = { type: 'stage', children: tree.components.filter(c => c.type !== 'stage') };
  const stops = new Map<ComponentNode, StopGeometry>();
  const blockerGeometry = (stop: ComponentNode): StopGeometry => {
    let geometry = stops.get(stop);
    if (!geometry) {
      const radii = stopRadii(resolved, stop);
      let ancestors: ComponentNode[] | undefined;
      let centres: SectionPoint[] | undefined;
      geometry = {
        radii,
        get ancestors() {
          ancestors ??= ancestorsOf(tree, stop.id ?? '');
          return ancestors;
        },
        get centres() {
          centres ??= axisCentres(stop, this.ancestors);
          return centres;
        },
      };
      stops.set(stop, geometry);
    }
    return geometry;
  };
  return (mountId, loadedDiameterM) => measureRoom(tree, resolved, mountId, loadedDiameterM, stageStations, flat, blockerGeometry);
}

function measureRoom(tree: RocketTree, resolved: RocketTree, mountId: string, loadedDiameterM: number | undefined,
  stageStations: (stage: ComponentNode) => Map<string, AbsoluteStation>, flat: ComponentNode,
  blockerGeometry: (stop: ComponentNode) => StopGeometry): MotorRoom | null {
  const mount = findNode(tree, mountId);
  if (!mount) return null;
  if (!(axialLength(mount) > 0)) return null;

  // The mount's own stage. The walk never leaves it: stages separate, so a
  // booster's motor cannot run forward into the sustainer.
  let stations: Map<string, AbsoluteStation> | null = null;
  for (const c of tree.components ?? []) {
    if (c.type !== 'stage') continue;
    const s = stageStations(c);
    if (s.has(mountId)) { stations = s; break; }
  }
  if (!stations) {
    const s = stageStations(flat);
    if (s.has(mountId)) stations = s;
  }
  if (!stations) return null;

  const mine = stations.get(mountId);
  if (!mine) return null;
  const mountAft = mine.end;
  const motorAft = mountAft + num(mount, 'motorOverhang', 0);
  const ancestors = ancestorsOf(tree, mountId);
  const mountAncestors = new Set(ancestors.map(n => n.id));

  // The mount's own airframe: the core's inline stack, or the pod set or
  // strap-on it sits in — nothing in another frame can be in its way.
  const frame = new Set((frameContainingResolved(resolved, mountId) ?? []).map((n) => n.id));
  const assembly = ancestors.find((a) => isAssembly(a.type));

  // The forward limit, as a station. With nothing in the way at all it is the
  // front of the mount's airframe: the stage's own fore end (0), or the pod
  // set's or strap-on's own front.
  let limit = assembly?.id ? stations.get(assembly.id)?.start ?? 0 : 0;
  let limitedBy: string | null = null;

  const mountRadius = mountBore(mount) / 2;
  // A mount with no bore holds no motor — a SOLID tube (BodyTube
  // .getMotorMountDiameter is 0 when filled), or a wall as thick as the tube —
  // so there is no room to estimate. Measured anyway, a section of radius 0
  // slipped past a bulkhead on the axis and the room ran on to the nose cone.
  if (!(mountRadius > 0)) return null;
  const loadedRadius = loadedDiameterM !== undefined && Number.isFinite(loadedDiameterM) && loadedDiameterM > 0
    ? loadedDiameterM / 2 : undefined;
  const centres = axisCentres(mount, ancestors);
  const offset = Math.max(...centres.map(m => Math.hypot(m.y, m.z)));
  const exposedMotor = { centres, r: loadedRadius ?? mountRadius };
  const exposedReach = offset + exposedMotor.r;
  const assumedMount = mount.type === 'bodytube' && hasAssumedMotorBore(mount);
  const assumedCan = mount['rasaeroPart'] === 'fincan' && assumedMount;
  const assumedWall = kernelNum(mount, 'thickness');
  const usesAssumedWall = (node: ComponentNode) => node['boreAssumed'] !== false
    && (node['boreAssumed'] === true || Math.abs(kernelNum(node, 'thickness') - assumedWall) <= RADIAL_TOLERANCE_M);
  // In the legacy pod form the mount already is the host bore. Keep the
  // same estimate when an external fin can covers the aft end of that tube.
  const hostsCan = assumedMount && loadedRadius === undefined && mount.children?.some(pod =>
    pod.type === 'podset' && assemblyInstanceCount(pod) === 1
    && (pod['radiusMethod'] === 'coaxial' || (pod['radiusMethod'] === 'free' && num(pod, 'radiusOffset', 0) === 0))
    && pod.children?.some(tube => {
      const span = tube.id ? stations.get(tube.id) : undefined;
      return tube.type === 'bodytube' && kernelNum(tube, 'outerRadius') >= kernelNum(mount, 'outerRadius')
        && span !== undefined && span.start < mountAft && span.end >= mountAft - STATION_TOLERANCE_M;
    }));
  // Dec21:BX-4. Judge a loaded case by its own width along the path, but never
  // as wider than the mount that holds it: a case over the mount's bore has its
  // own caution, and the app accepts one up to 1 mm over without any.
  // For Estimate on an imported mount with an assumed bore, the tube ahead
  // can size the case more accurately than the seat's assumed wall alone.
  let forwardRadius = assumedCan ? exposedMotor.r : Math.min(exposedMotor.r, mountRadius);
  let assumedShoulder: ComponentNode | undefined;
  if (assumedMount && (loadedRadius === undefined || assumedCan)) {
    const orderedStations = Array.from(stations.values());
    const precedingShell = (station: number) => orderedStations.find(s => s.parent === mine.parent
      && CHAIN.has(s.node.type) && s.end - s.start > STATION_TOLERANCE_M
      && Math.abs(s.end - station) <= STATION_TOLERANCE_M);
    const previous = precedingShell(mine.start);
    const shoulder = previous?.node.type === 'transition' ? previous : undefined;
    const host = (shoulder ? precedingShell(shoulder.start) : previous)?.node;
    if (host?.type === 'bodytube') {
      const hostBore = mountBore(host) / 2;
      if (loadedRadius === undefined && assumedCan && hostBore > 0) {
        forwardRadius = Math.min(mountRadius, hostBore);
      } else if (loadedRadius === undefined && !assumedCan && !hostsCan && hostBore < mountRadius) {
        // A case of the mount's motor size that fits the narrower tube ahead
        // is what Estimate asks about, as if that motor were loaded. When it
        // does not fit, the mount's own bore stands and the step stops it.
        const caseRadius = nearestCommonClass(mountRadius * 2000) / 2000;
        if (caseRadius <= hostBore + RADIAL_TOLERANCE_M) forwardRadius = Math.min(mountRadius, caseRadius);
      }
      if (assumedCan && shoulder) {
        const { node } = shoulder;
        const aft = numOpt(node, 'aftRadius');
        if (node['shape'] === 'conical' && aft !== undefined && num(node, 'foreRadius', Infinity) <= aft
          && Math.abs(aft - kernelNum(mount, 'outerRadius')) <= RADIAL_TOLERANCE_M
          && usesAssumedWall(node)) assumedShoulder = node;
      }
    }
  }
  const forwardMotor = { centres, r: forwardRadius };
  const forwardReach = offset + forwardRadius;
  const loadedAssumedCan = assumedCan && loadedRadius !== undefined;

  // A longer motor grows forward from the same seated aft face. Open parts
  // around the overhang can be retainers, so only closed geometry there counts.
  const exposedContact = (fore: number, aft: number, boreAt?: (station: number) => number) => {
    const bandFore = Math.max(fore, mountAft);
    const bandAft = Math.min(aft, motorAft);
    const span = bandAft - bandFore;
    if (span <= STATION_TOLERANCE_M) return -Infinity;
    if (boreAt && boreAt(bandFore) > 0 && boreAt(bandAft) > 0) {
      // The clipped profile solver can give a different radius just inside a
      // profile end. Uniform samples alone can miss that narrow closure.
      const inset = Math.min(STATION_TOLERANCE_M, span / 2);
      const samples = [bandFore + inset, bandAft - inset];
      for (let i = 1; i <= 16; i++) samples.push(bandFore + span * (i / 17));
      const closedAt = Math.max(...samples.filter((station) => boreAt(station) <= 0));
      if (closedAt === -Infinity) return -Infinity;
      // A closed sample stops the motor even where the profile's stated end
      // radius would let the endpoint test in shellStop pass it.
      return Math.max(shellStop(bandFore, bandAft, exposedReach, boreAt), closedAt);
    }
    return shellStop(bandFore, bandAft, exposedReach, boreAt);
  };
  const tubeMotor = { centres, r: Math.min(mountRadius, nearestCommonClass(mountRadius * 2000) / 2000) };
  for (const { start, end, node } of stations.values()) {
    if (node.id === mountId || !frame.has(node.id)) continue;
    const ahead = end - mine.start <= STATION_TOLERANCE_M;
    const tapered = node.type === 'nosecone' || node.type === 'transition';
    const bulkhead = isBulkhead(node);
    let contact: number;
    if (tapered) {
      const filled = node['filled'] === true;
      const wall = Math.max(0, kernelNum(node, 'thickness'));
      // A zero-wall tapered profile can stand in for an aerodynamic base cone.
      // It has no stock in the exposed overhang.
      const reachesOverhang = (filled || wall > 0)
        && Math.min(end, motorAft) - Math.max(start, mountAft) > STATION_TOLERANCE_M;
      const reachesForward = mine.start - start > STATION_TOLERANCE_M;
      const transition = node.type === 'transition';
      const openForward = transition || mountAncestors.has(node.id);
      const measuredReducer = transition && assumedMount && loadedRadius !== undefined && !usesAssumedWall(node);
      const profileMotor = measuredReducer ? exposedMotor : forwardMotor;
      contact = Math.max(
        reachesOverhang ? exposedContact(start, end) : -Infinity,
        shellStop(start, Math.min(end, mine.start), forwardReach),
      );
      if (!filled && (reachesOverhang || (reachesForward && openForward))) {
        const { fore: foreRadius, aft: aftRadius } = node.type === 'nosecone' ? noseEnds(node, kernelNum(node, 'aftRadius'))
          : { fore: numOpt(node, 'foreRadius'), aft: numOpt(node, 'aftRadius') };
        if (foreRadius === undefined || aftRadius === undefined) {
          if (!ahead) return null;
        } else {
          const shape = typeof node['shape'] === 'string' ? node['shape'] : node.type === 'nosecone' ? 'ogive' : 'conical';
          const radiusAt = profileRadius(shape, numOpt(node, 'shapeParameter'), end - start, foreRadius, aftRadius,
            typeof node['clipped'] === 'boolean' ? node['clipped'] : undefined);
          const boreAt = (station: number) => radiusAt(station - start) - wall;
          // CDX1 does not give the wall thickness for this manufactured step.
          const outerAt = (station: number) => radiusAt(station - start);
          const forwardBore = loadedAssumedCan && node === assumedShoulder ? outerAt : boreAt;
          contact = Math.max(reachesOverhang ? exposedContact(start, end, boreAt) : -Infinity,
            openForward ? taperedContact(start, Math.min(end, mine.start, motorAft), profileMotor, outerAt, forwardBore)
              : shellStop(start, Math.min(end, mine.start), forwardReach));
        }
      }
      // A shoulder is stock of its own: checked whether or not the body is
      // filled or lies in the motor's path, and on nose cones too (W3G r3).
      // A nose cone's one shoulder sits at its base: the front of a tail cone.
      const shoulders = node.type === 'nosecone'
        ? [{ side: isTailCone(node) ? 'fore' as const : 'aft' as const, key: 'shoulder', body: kernelNum(node, 'aftRadius') }]
        : (['aft', 'fore'] as const).map(side => ({ side, key: `${side}Shoulder`, body: numOpt(node, `${side}Radius`) }));
      for (const { side, key, body } of shoulders) {
        const length = num(node, `${key}Length`, 0);
        const radius = Math.min(body ?? Infinity, num(node, `${key}Radius`, 0));
        if (length <= 0 || radius <= 0) continue;
        // A mount tube that runs through the shoulder of a tail cone shows that the cone is bored for it. The
        // catalogue lists such cones as solid.
        if (side === 'fore' && mount.type === 'innertube' && start > mine.start && start - length < mountAft) continue;
        const thickness = Math.max(0, num(node, `${key}Thickness`, 0));
        const fore = side === 'aft' ? end : start - length;
        const aft = fore + length;
        const shoulderContact = (from: number, to: number, inner: number) => {
          // Keep an open tail shoulder around the exposed seat as clearance.
          const cutoff = inner > 0 && start >= mountAft - STATION_TOLERANCE_M ? mine.start : motorAft;
          return stockContact(from, Math.min(to, cutoff), forwardMotor, { outer: radius, inner }, AIRFRAME_AXIS);
        };
        contact = Math.max(contact, shoulderContact(fore, aft, Math.max(0, radius - thickness)));
        if (node[`${key}Capped`] === true) {
          // A cap closes the free end of its shoulder.
          const cap = Math.min(length, Math.max(thickness, 2 * STATION_TOLERANCE_M));
          const capFore = side === 'aft' ? aft - cap : fore;
          const capAft = side === 'aft' ? aft : fore + cap;
          contact = Math.max(contact, shoulderContact(capFore, capAft, 0));
        }
      }
    } else if (node.type === 'bodytube') {
      const outer = kernelNum(node, 'outerRadius');
      const bore = outer - kernelNum(node, 'thickness');
      const boreAt = node['filled'] === true ? undefined : () => bore;
      const assumedBore = hasAssumedMotorBore(node);
      // The mount's own bore is a guess here, so a MEASURED tube ahead is the
      // better evidence: the whole width of the loaded case has to pass it.
      const reach = assumedMount && loadedRadius !== undefined && !assumedBore ? exposedReach : forwardReach;
      contact = Math.max(exposedContact(start, end, boreAt),
        shellStop(start, Math.min(end, mine.start), reach, loadedAssumedCan && assumedBore ? () => outer : boreAt));
    } else if (node.type === 'innertube') {
      // A tube that reaches the motor's seat lines the mount (a sleeve, or the liner of a RASAero fin can).
      // Whether the case fits through it is a question of diameter, not of length.
      if (mountAncestors.has(node.id) || end >= Math.min(mountAft, motorAft) - STATION_TOLERANCE_M) continue;
      const { radii, centres: tubeCentres } = blockerGeometry(node);
      if (!radii) continue;
      // As for a body tube ahead: a loaded case counts as no wider than its mount, unless the
      // mount's bore is a guess and this tube's is measured.
      const section = loadedRadius === undefined ? tubeMotor
        : assumedMount && !hasAssumedMotorBore(node) ? exposedMotor : forwardMotor;
      contact = stockContact(start, end, section, radii, tubeCentres);
    } else if (bulkhead || node.type === 'engineblock') {
      contact = -Infinity;
      // The station map holds instance zero. Preserve the flush bulkhead
      // convention at the tube's aft rim while checking each real obstruction
      // from the seated motor, including one spanning its aft face.
      const count = bulkhead ? lineInstanceCount(node) : 1;
      const separation = num(node, 'instanceSeparation', 0);
      const geometry = blockerGeometry(node);
      const { radii } = geometry;
      for (let i = 0; i < count; i++) {
        const shift = i * separation;
        const face = end + shift;
        const fore = start + shift;
        if (radii && radii.inner > 0 && fore >= mountAft - STATION_TOLERANCE_M) continue;
        const flushBulkhead = bulkhead && face >= mountAft - STATION_TOLERANCE_M && face <= mountAft + STATION_TOLERANCE_M
          && motorAft >= mountAft - STATION_TOLERANCE_M;
        if (flushBulkhead || fore >= motorAft - STATION_TOLERANCE_M) continue;
        // The aft face meets the case first, even on a plate straddling the rim.
        const section = face >= mountAft - STATION_TOLERANCE_M ? exposedMotor : forwardMotor;
        const overlapsMount = Math.min(face, mountAft) - Math.max(fore, mine.start) > STATION_TOLERANCE_M;
        if (!inTheWay(mount, node, section, overlapsMount, geometry)) continue;
        contact = Math.max(contact, face);
      }
    } else {
      continue;
    }
    if (contact - limit <= STATION_TOLERANCE_M) continue;
    limit = contact;
    limitedBy = nameOr(node, DISPLAY[bulkhead ? 'bulkhead' : node.type] ?? node.type);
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
  const room = motorAft - limit;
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
