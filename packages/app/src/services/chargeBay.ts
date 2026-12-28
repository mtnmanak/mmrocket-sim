import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { num, numOrNull } from '../tree/nodeNum.js';
import { absoluteStations, axialLength, type AbsoluteStation } from '../tree/position.js';
import { clusterCount } from '../tree/cluster.js';
import { DISPLAY_NAME } from '../tree/schema.js';
import { isTailCone } from '../tree/tailCone.js';
import { nameOr } from '../tree/treeModel.js';
import { hasAssumedMotorBore } from './assumedBore.js';
import { recoveryBayBore, recoveryBayColumn } from './recoverySizing.js';

/** RECOVERY-CHARGES-1: the space one deployment charge has to fill, read from the design. */
export interface ChargeBay {
  /** Inner diameter (m); null when the design does not say. */
  boreM: number | null;
  /** Free length (m) between the parts that close the bay; null when it cannot be read. */
  lengthM: number | null;
  /** What closes each end, as shown to the user ("Nose cone", "Bulkhead"); null = nothing in the design does. */
  front: string | null;
  back: string | null;
  /** The nose cone that closes the front and is pushed off, when that is what the design shows. */
  nose: ComponentNode | null;
  /** How much of the length the closed shoulder of a nose cone or transition fills (m). It is counted, as the BP Calculator does. */
  closedShoulderM?: number;
  /** What the motor tube adds to the space (+) or a motor takes from it (-), as a length of this bay (m), when over 10 %. */
  motorSpaceM?: number;
  /** Plain text for the user when a value is missing or doubtful. */
  note?: string;
}

const TUBES = new Set(['bodytube', 'innertube', 'tubecoupler']);
const AIRFRAME = new Set(['bodytube', 'nosecone', 'transition']);
const PLATES = new Set(['bulkhead', 'engineblock', 'centeringring']);
// Match joints that differ only by roundoff in the whole-stack stations.
const EPS = 1e-9;
/** Rings and tubes that belong together are often drawn a few millimetres apart (m). */
const DRAWN_GAP = 0.01;

interface End {
  name: string;
  nose?: ComponentNode;
  hollow?: boolean;
  /** A motor tube without a loaded motor: the motor may reach further forward. */
  emptyMount?: boolean;
  /** Length of a closed shoulder inside the bay (m). */
  closedShoulder?: number;
}

interface Span {
  start: number;
  end: number;
  front: End | null;
  back: End | null;
}

interface Blocker {
  start: number;
  end: number;
  foreFace: End;
  aftFace: End;
}

const INVALID = 'The design is missing a part or has an invalid size or position. Enter the bay dimensions.';
const INSIDE_UNKNOWN = 'The design does not describe the inside of this tube. Enter the measured bay length and inner diameter.';

function unreadable(note: string, boreM: number | null = null): ChargeBay {
  return { boreM, lengthM: null, front: null, back: null, nose: null, note };
}

function validLength(node: ComponentNode): boolean {
  // The station reader falls back for a cleared field. An explicit broken
  // dimension must not become a plausible measurement from that fallback.
  return (node['length'] === undefined || num(node, 'length', 0) > 0)
    && (node['packedLength'] === undefined || num(node, 'packedLength', 0) > 0)
    && axialLength(node) > 0;
}

function stationOf(stations: ReadonlyMap<string, AbsoluteStation>, node: ComponentNode): AbsoluteStation | null {
  const station = node.id ? stations.get(node.id) : undefined;
  return station?.node === node && Number.isFinite(station.start) && Number.isFinite(station.end)
    && validLength(node) ? station : null;
}

/** The design states the bore: its own radius and wall, or for a coupler without a radius those of the tube around it. */
function hasMeasuredBore(stations: ReadonlyMap<string, AbsoluteStation>, { node, parent }: AbsoluteStation): boolean {
  if (hasAssumedMotorBore(node) || (node['caseAirframe'] !== true && !(num(node, 'thickness', -1) >= 0))) return false;
  if (num(node, 'outerRadius', 0) > 0) return true;
  if (node.type !== 'tubecoupler' || node['outerRadius'] !== undefined || !parent || !TUBES.has(parent.type)) return false;
  const host = stationOf(stations, parent);
  return !!host && hasMeasuredBore(stations, host);
}

function partEnd(node: ComponentNode): End {
  // Return the design name as entered. The caller wraps file text with noteField.
  return { name: nameOr(node, DISPLAY_NAME[node.type] ?? node.type) };
}

const innerRadius = (tube: ComponentNode): number => num(tube, 'outerRadius', NaN) - num(tube, 'thickness', 0);

function solid(node: ComponentNode, host?: ComponentNode): boolean {
  const outer = numOrNull(node, 'outerRadius') ?? (host && node.type === 'tubecoupler' ? innerRadius(host) : 0);
  return node['caseAirframe'] !== true && (node['filled'] === true
    || ((node.type === 'tubecoupler' || node.type === 'innertube') && outer > 0 && num(node, 'thickness', 0) >= outer));
}

function shoulderPrefix(part: ComponentNode, foreFace: boolean): string | null {
  if (part.type === 'transition') return foreFace ? 'foreShoulder' : 'aftShoulder';
  return part.type === 'nosecone' && isTailCone(part) === foreFace ? 'shoulder' : null;
}

function shoulderReach(part: ComponentNode, prefix: string | null): number {
  return prefix && num(part, `${prefix}Radius`, 0) > 0 ? num(part, `${prefix}Length`, 0) : 0;
}

function jointEnd(bay: AbsoluteStation, neighbor: AbsoluteStation, side: 'front' | 'back'): End | null {
  const part = neighbor.node;
  const front = side === 'front';
  const joint = front ? bay.start : bay.end;
  const face = front ? neighbor.end : neighbor.start;
  const prefix = shoulderPrefix(part, !front);
  const shoulder = shoulderReach(part, prefix);
  const reaches = front ? face <= joint + EPS && face + shoulder >= joint - EPS
    : face >= joint - EPS && face - shoulder <= joint + EPS;
  if (!reaches || (!prefix && !solid(part))) return null;
  return { ...partEnd(part), ...(front && prefix && part.type === 'nosecone' ? { nose: part } : {}),
    hollow: !!prefix && !solid(part) && !(shoulder > 0 && part[`${prefix}Capped`] === true) };
}

function motorSpan(mount: AbsoluteStation, length: number): { start: number; end: number } | null {
  const part = mount.node;
  if (!(length > 0) || !Number.isFinite(length)
    || (part['motorOverhang'] !== undefined && numOrNull(part, 'motorOverhang') === null)) return null;
  const end = mount.end + num(part, 'motorOverhang', 0);
  const start = end - length;
  return Number.isFinite(start) && Number.isFinite(end) ? { start, end } : null;
}

/** A coupler, or an inner tube that fills the airframe like one: a common way to draw an avionics bay. */
function isCoupler(part: ComponentNode, host: ComponentNode): boolean {
  return part.type === 'tubecoupler' || (part.type === 'innertube' && part['motorMount'] !== true
    && num(part, 'outerRadius', 0) >= 0.9 * innerRadius(host));
}

function internalParts(root: ComponentNode, host = root): ComponentNode[] {
  return (root.children ?? []).flatMap(part => isCoupler(part, host) ? [part, ...internalParts(part, host)]
    : part.type === 'innertube' ? [part, ...(part.children ?? []).filter(ring => ring.type === 'centeringring'
      // Rings are often drawn on the motor tube; one that reaches the airframe holds it there.
      && num(ring, 'outerRadius', 0) >= 0.9 * innerRadius(host))]
      : PLATES.has(part.type) ? [part] : []);
}

/** A ring or holed plate closes the tube unless its hole is wide and nothing sits in it. */
function ringCloses(ring: AbsoluteStation, parts: AbsoluteStation[], host: ComponentNode): boolean {
  const hole = ring.node.type === 'centeringring' ? numOrNull(ring.node, 'innerRadius') : null;
  return hole === null || !(hole > 0.5 * innerRadius(host)) || parts.some(({ node, start, end }) => node.type === 'innertube'
    && start < ring.end + DRAWN_GAP && end > ring.start - DRAWN_GAP
    // Around a motor tube it is a centering ring, whatever hole was typed.
    && ((node['motorMount'] === true && start < ring.start + EPS && end > ring.end - EPS) || num(node, 'outerRadius', hole) >= 0.8 * hole));
}

/** A motor tube beside the bay: the part of it ahead of its motor fills with gas too. */
interface OpenMount { closure: number; area: number; motorFront: number | null; start: number; end: number }

function partSpans(
  bounds: Span, host: ComponentNode, parts: AbsoluteStation[], motorLengthM: (id: string) => number | null,
): { closures: Blocker[]; mounts: OpenMount[]; open: { front?: string; back?: string } } | null {
  const closures: Blocker[] = [];
  const mounts: OpenMount[] = [];
  const open: { front?: string; back?: string } = {};
  const couplers: AbsoluteStation[] = [];
  const joint = { front: bounds.start, back: bounds.end };
  const rings = parts.filter(part => part.node.type === 'centeringring' && part.node['holedBulkhead'] !== true && ringCloses(part, parts, host));
  for (const part of parts) {
    const { node, start, end } = part;
    const face = partEnd(node);
    if (isCoupler(node, host)) {
      couplers.push(part);
    } else if (PLATES.has(node.type)) {
      if (ringCloses(part, parts, host)) closures.push({ start, end, foreFace: face, aftFace: face });
    } else if (node['motorMount'] === true) {
      const length = motorLengthM(node.id!);
      const motor = length === null ? null : motorSpan(part, length);
      if (length !== null && !motor) return null;
      if (num(node, 'outerRadius', 0) >= 0.9 * innerRadius(host)) {
        // It fills the airframe, so the motor closes the bay where it sticks out.
        const motorFront = motor && motor.start < start;
        const motorBack = motor && motor.end > end;
        closures.push({ start: motorFront ? motor.start : start, end: motorBack ? motor.end : end,
          foreFace: motorFront ? { name: 'Motor' } : { ...face, emptyMount: length === null }, aftFace: motorBack ? { name: 'Motor' } : face });
        continue;
      }
      // A narrower one does not: the gas goes around it to the ring that holds it. Without a ring its own front counts.
      const held = rings.filter(ring => ring.start < end + DRAWN_GAP && ring.end > start - DRAWN_GAP).sort((a, b) => a.start - b.start)[0];
      if (!held) closures.push({ start, end, foreFace: face, aftFace: face });
      mounts.push({ closure: held?.start ?? start, start, end, motorFront: motor ? motor.start : null,
        area: (Math.max(0, innerRadius(node)) || 0) ** 2 * clusterCount(node['cluster'] as string | undefined) });
    }
  }

  for (const coupler of couplers) {
    const { start, end, node } = coupler;
    // Only a coupler that crosses the joint comes from the next section. One flush inside the tube is a sleeve.
    const fromFront = start < joint.front - EPS && end > joint.front + EPS;
    const fromBack = end > joint.back + EPS && start < joint.back - EPS;
    if (solid(node, host)) {
      const face = partEnd(node);
      closures.push({ start, end, foreFace: face, aftFace: face });
    } else if (fromFront || fromBack) {
      // Whoever holds it in the design: a plate inside the coupler closes it. One past the joint closes the bay
      // there, because the gas fills the coupler up to it. Without a plate the coupler is open.
      const plates = parts.filter(part => part.start <= end + EPS && part.end >= start - EPS
        && (part.node.type === 'bulkhead' || part.node['holedBulkhead'] === true));
      const ahead = fromFront ? plates.filter(p => p.end < joint.front - EPS).sort((a, b) => b.end - a.end)[0] : undefined;
      const behind = fromBack ? plates.filter(p => p.start > joint.back + EPS).sort((a, b) => a.start - b.start)[0] : undefined;
      if (ahead && !bounds.front) { bounds.front = partEnd(ahead.node); bounds.start = ahead.end; }
      if (behind && !bounds.back) { bounds.back = partEnd(behind.node); bounds.end = behind.start; }
      if (fromFront) open.front = partEnd(node).name;
      if (fromBack) open.back = partEnd(node).name;
    }
  }
  return { closures, mounts, open };
}

/** Split the tube on the closing parts and pick the free span closest to the device. */
function nearestSpan(bounds: Span, blockers: Blocker[], center: number): { span: Span; distance: number } | null {
  let nearest: { span: Span; distance: number } | null = null;
  const offer = (span: Span) => {
    if (span.end - span.start <= EPS) return;
    const distance = Math.max(span.start - center, center - span.end, 0);
    if (!nearest || distance < nearest.distance - EPS) nearest = { span, distance };
  };
  let start = bounds.start;
  let front = bounds.front;
  for (const stop of blockers.sort((a, b) => a.start - b.start)) {
    if (stop.end < start - EPS || stop.start > bounds.end + EPS) continue;
    offer({ start, end: Math.min(stop.start, bounds.end), front, back: stop.foreFace });
    if (stop.end > start || (Math.abs(stop.end - start) <= EPS && front === null)) {
      start = Math.max(start, stop.end);
      front = stop.aftFace;
    }
    if (stop.start >= bounds.end - EPS) return nearest;
  }
  offer({ start, end: bounds.end, front, back: bounds.back });
  return nearest;
}

/** `motorLengthM`: length of the motor loaded in a mount, or null when none is loaded. */
export function chargeBay(
  tree: RocketTree, device: ComponentNode, motorLengthM: (mountId: string) => number | null,
): ChargeBay {
  // RECOVERY-CHARGES-1: measure the rear closure to the forward separation point.
  const stations = absoluteStations(tree);
  const deviceStation = stationOf(stations, device);
  if (!deviceStation) return unreadable(INVALID);
  const parent = deviceStation.parent;
  if (!parent || !TUBES.has(parent.type)) {
    if (parent && !stationOf(stations, parent)) return unreadable(INVALID);
    const bore = recoveryBayBore(tree, device);
    return unreadable('Enter the bay length for a device outside a tube.', Number.isFinite(bore) ? bore : null);
  }
  const bay = stationOf(stations, parent);
  if (!bay || bay.end <= bay.start) return unreadable(INVALID);
  if (solid(parent)) {
    return unreadable('This tube is solid. Enter the measured bay length and inner diameter.');
  }
  const measuredBore = hasMeasuredBore(stations, bay);
  // A file without walls (RASAero) says nothing about bulkheads either: no length from it.
  if (!measuredBore) return unreadable(INSIDE_UNKNOWN);
  const bore = recoveryBayBore(tree, device);
  const boreM = Number.isFinite(bore) ? bore : null;
  if (boreM === null) {
    return unreadable('The wall of this tube leaves no opening in the design. Enter the measured bay length and inner diameter.');
  }

  const notes: string[] = [];
  const opensInto = { front: false, back: false };
  const bounds: Span = { start: bay.start, end: bay.end, front: null, back: null };
  const parts = internalParts(parent);
  const solidNeighbors: Blocker[] = [];
  const sameColumn = recoveryBayColumn(tree, stations, parent);
  let host: AbsoluteStation | null = bay;
  while (host && !AIRFRAME.has(host.node.type) && host.parent) {
    host = stationOf(stations, host.parent);
    if (!host) return unreadable(INVALID);
  }
  if (host && AIRFRAME.has(host.node.type)) {
    const members = (host.parent?.children ?? tree.components.flatMap(top => top.type === 'stage' ? top.children ?? [] : [top]))
      .filter(part => AIRFRAME.has(part.type));
    const index = members.indexOf(host.node);
    // Sections further away, past a switch band: an avionics bay or a motor can still reach into this tube.
    for (const [i, member] of members.entries()) {
      if (i === index || member.type !== 'bodytube' || !sameColumn(member)) continue;
      const station = stationOf(stations, member);
      if (!station) return unreadable(INVALID);
      const motor = member['motorMount'] === true ? motorSpan(station, motorLengthM(member.id!) ?? NaN) : null;
      if (motor && motor.start < bay.end - EPS && motor.end > bay.start + EPS) {
        solidNeighbors.push({ ...motor, foreFace: { name: 'Motor' }, aftFace: { name: 'Motor' } });
      }
      if (Math.abs(i - index) > 1) parts.push(...internalParts(member));
    }
    for (const [side, neighbor] of [['front', members[index - 1]], ['back', members[index + 1]]] as const) {
      if (index < 0 || !neighbor) continue;
      const station = stationOf(stations, neighbor);
      if (!station) return unreadable(INVALID);
      if (!sameColumn(neighbor)) continue;
      const prefix = shoulderPrefix(neighbor, side === 'back');
      if (prefix && ['Length', 'Radius'].some(suffix => neighbor[`${prefix}${suffix}`] !== undefined
        && num(neighbor, `${prefix}${suffix}`, -1) < 0)) return unreadable(INVALID);
      bounds[side] = jointEnd(bay, station, side);
      opensInto[side] = neighbor.type === 'bodytube';
      const face = partEnd(neighbor);
      if (solid(neighbor)) {
        solidNeighbors.push({ start: station.start, end: station.end, foreFace: face, aftFace: face });
      }
      // What a nose cone or transition holds within its shoulder leaves with it, so the bay still runs to the joint.
      const reach = shoulderReach(neighbor, prefix);
      const joint = side === 'front' ? bay.start : bay.end;
      const own = internalParts(neighbor, parent);
      const leaves = (part: ComponentNode) => {
        const at = part.type === 'tubecoupler' ? null : stationOf(stations, part);
        return at !== null && (side === 'front' ? at.end <= joint + reach + EPS : at.start >= joint - reach - EPS);
      };
      parts.push(...prefix ? own.filter(part => !leaves(part)) : own);
      // A plate near the joint keeps the gas out of a hollow nose cone or transition.
      const closing = bounds[side];
      if (closing?.hollow && own.some(part => {
        const at = part.type === 'bulkhead' || part['holedBulkhead'] === true ? stationOf(stations, part) : null;
        return at !== null && Math.min(Math.abs(at.start - joint), Math.abs(at.end - joint)) <= reach + 2 * num(parent, 'outerRadius', 0);
      })) closing.hollow = false;
      if (closing && !closing.hollow) closing.closedShoulder = reach;
    }
  }

  const located: AbsoluteStation[] = [];
  for (const part of parts) {
    const station = stationOf(stations, part);
    if (!station) return unreadable(INVALID);
    located.push(station);
  }
  const spans = partSpans(bounds, parent, located, motorLengthM);
  if (!spans) return unreadable(INVALID);
  const blockers = spans.closures;
  blockers.push(...solidNeighbors.filter(part => part.end > bay.start + EPS && part.start < bay.end - EPS));
  if (parent['motorMount'] === true) {
    const length = motorLengthM(parent.id!);
    if (length === null) return unreadable([...notes, 'Load the motor or enter the bay length.'].join(' '), boreM);
    const motor = motorSpan(bay, length);
    if (!motor) return unreadable(INVALID);
    const face = { name: 'Motor' };
    blockers.push({ start: motor.start, end: Math.max(bay.end, motor.end), foreFace: face, aftFace: face });
  }

  const center = deviceStation.start + (deviceStation.end - deviceStation.start) / 2;
  // Drawn more than a tube diameter outside its tube, it does not ride in that tube ("8 in Goblin": a drogue in
  // the nose cone that the design lists under the switch band).
  if (Math.max(bay.start - center, center - bay.end) > 2 * num(parent, 'outerRadius', 0)) {
    return unreadable([...notes, 'The design draws this parachute or streamer outside its tube. Enter the length of the bay it is in.'].join(' '), boreM);
  }
  const free = nearestSpan(bounds, blockers, center);
  if (!free) return unreadable([...notes, 'No free span was found in this tube. Enter the bay length.'].join(' '), boreM);
  const { front, back, start, end } = free.span;
  // Between the plates of a coupler that joins two sections is the avionics bay, not a place for a parachute.
  const avBay = located.find(part => isCoupler(part.node, parent) && part.start <= start + EPS && part.end >= end - EPS
    && (part.start < bay.start - EPS || part.end > bay.end + EPS));
  // The same when the design lists it in that coupler.
  const outer = bay.parent && isCoupler(parent, bay.parent) ? stationOf(stations, bay.parent) : null;
  const inAvBay = outer !== null && (bay.start < outer.start - EPS || bay.end > outer.end + EPS);
  if ((avBay || inAvBay) && front && back) {
    return unreadable([...notes, 'The design draws this parachute or streamer inside the coupler between two sections. Enter the length of the bay it is in.'].join(' '), boreM);
  }
  for (const [side, face, word] of [['front', front, 'front'], ['back', back, 'rear']] as const) {
    if (face) continue;
    const coupler = spans.open[side];
    notes.push(coupler !== undefined
      ? `A coupler (${coupler}) crosses the ${word} end of this tube, and the design shows no bulkhead in it. If it is closed, the bay is shorter; if it is open, the bay is longer. Measure the bay.`
      : opensInto[side] ? `The ${word} end of this tube is open to the next tube, so the bay can be longer. Measure the bay.`
      : `Nothing in the design closes the ${word} end. Check the bay length.`);
  }
  if (front?.hollow || back?.hollow) {
    const both = front?.hollow && back?.hollow;
    const part = both ? 'hollow end parts' : front?.hollow ? 'hollow front part' : 'hollow rear part';
    notes.push(`The gas also fills the ${part}, which the length does not count, so the charge can come out too small. Close it off, or type a longer bay.`);
  }
  if (back?.emptyMount) notes.push('No motor is loaded there. A motor longer than its tube makes the bay shorter.');
  if (free.distance > EPS) notes.push('The parachute or streamer is not drawn in this space, only next to it. Check that this is its bay.');
  // The motor tubes that open into this bay. Ahead of its motor a tube fills with gas; a motor that sticks out takes space.
  const beside = spans.mounts.filter(mount => Math.abs(mount.closure - end) <= EPS);
  const share = (volume: number) => volume / ((boreM / 2) ** 2 * (end - start));
  const extra = share(beside.reduce((sum, m) => sum + m.area * ((m.motorFront ?? m.closure) - m.closure), 0));
  const unknown = share(beside.reduce((sum, m) => sum + (m.motorFront === null ? m.area * (m.end - m.closure) : 0), 0));
  const motorSpaceM = Math.abs(extra) > 0.1 ? extra * (end - start) : 0;
  if (extra > 0.1) notes.push('The motor tube is empty ahead of the motor and fills with gas too, so the charge can come out too small.');
  else if (extra < -0.1) notes.push('The motor reaches into this bay and takes some of its space, so the charge can come out larger than needed.');
  else if (unknown > 0.1) notes.push('No motor is loaded, so the app cannot tell how much of the motor tube fills with gas too. Load the motor.');
  const closedShoulderM = Math.min(end - start, (front?.closedShoulder ?? 0) + (back?.closedShoulder ?? 0));
  return { boreM, lengthM: end - start, front: front?.name ?? null, back: back?.name ?? null, nose: front?.nose ?? null,
    ...(closedShoulderM > EPS ? { closedShoulderM } : {}), ...(motorSpaceM ? { motorSpaceM } : {}),
    ...(notes.length ? { note: notes.join(' ') } : {}) };
}
