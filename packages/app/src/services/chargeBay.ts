import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { num, numOrNull } from '../tree/nodeNum.js';
import { absoluteStations, axialLength, type AbsoluteStation } from '../tree/position.js';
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
  /** Plain text for the user when a value is missing or doubtful. */
  note?: string;
}

const TUBES = new Set(['bodytube', 'innertube', 'tubecoupler']);
const AIRFRAME = new Set(['bodytube', 'nosecone', 'transition']);
const PLATES = new Set(['bulkhead', 'engineblock', 'centeringring']);
// Match joints that differ only by roundoff in the whole-stack stations.
const EPS = 1e-9;

interface End {
  name: string;
  nose?: ComponentNode;
  hollow?: boolean;
  beyondJoint?: boolean;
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
const BORE_UNKNOWN = 'The design does not give a usable inner diameter. Enter the measured inner diameter.';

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

function partEnd(node: ComponentNode): End {
  // Return the design name as entered. The caller wraps file text with noteField.
  return { name: nameOr(node, DISPLAY_NAME[node.type] ?? node.type) };
}

function solid(node: ComponentNode): boolean {
  return node['filled'] === true && node['caseAirframe'] !== true;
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

function internalParts(root: ComponentNode): ComponentNode[] {
  return (root.children ?? []).flatMap(part => part.type === 'tubecoupler' ? [part, ...internalParts(part)]
    : PLATES.has(part.type) || part.type === 'innertube' ? [part] : []);
}

function partSpans(
  bounds: Span, parts: AbsoluteStation[], neighboringSeals: readonly Blocker[],
  motorLengthM: (id: string) => number | null,
): Blocker[] | null {
  const closures: Blocker[] = [];
  const couplers: AbsoluteStation[] = [];
  const rings = parts.filter(({ node }) => node.type === 'centeringring' && node['holedBulkhead'] !== true);
  for (const part of parts) {
    const { node, start, end } = part;
    const face = partEnd(node);
    if (node.type === 'tubecoupler') {
      couplers.push(part);
    } else if (PLATES.has(node.type)) {
      closures.push({ start, end, foreFace: face, aftFace: face });
    } else if (node['motorMount'] === true || rings.some(ring => ring.parent === part.parent
      && ring.start < end - EPS && ring.end > start + EPS)) {
      const length = node['motorMount'] === true ? motorLengthM(node.id!) : null;
      const motor = length === null ? null : motorSpan(part, length);
      if (length !== null && !motor) return null;
      const motorFront = motor && motor.start < start;
      const motorBack = motor && motor.end > end;
      closures.push({ start: motorFront ? motor.start : start, end: motorBack ? motor.end : end,
        foreFace: motorFront ? { name: 'Motor' } : face, aftFace: motorBack ? { name: 'Motor' } : face });
    }
  }

  // A reaching coupler with plates is bounded by the closest plate. Without
  // one, its near edge counts only if the coupler or the far edge is closed.
  const baseClosures = [...closures, ...neighboringSeals];
  const closedAt = (x: number) => baseClosures.some(part => part.start <= x + EPS && part.end >= x - EPS);
  for (const coupler of couplers) {
    const { start, end, node } = coupler;
    const fromFront = start <= bounds.start + EPS && end > bounds.start + EPS;
    const fromBack = end >= bounds.end - EPS && start < bounds.end - EPS;
    if (fromFront || fromBack) {
      const children = new Set(internalParts(node));
      const plates = parts.filter(part => children.has(part.node) && part.start <= end + EPS && part.end >= start - EPS
        && (part.node.type === 'bulkhead' || part.node['holedBulkhead'] === true));
      if (plates.length) {
        // A plate beyond the tube still names that end. The tube joint caps the measured span.
        const ahead = fromFront ? plates.filter(p => p.end < bounds.start - EPS).sort((a, b) => b.end - a.end)[0] : undefined;
        const behind = fromBack ? plates.filter(p => p.start > bounds.end + EPS).sort((a, b) => a.start - b.start)[0] : undefined;
        if (ahead && !bounds.front) bounds.front = { ...partEnd(ahead.node), beyondJoint: true };
        if (behind && !bounds.back) bounds.back = { ...partEnd(behind.node), beyondJoint: true };
        continue;
      }
    }
    if (solid(node) || (fromFront && closedAt(start)) || (fromBack && closedAt(end))) {
      const face = partEnd(node);
      closures.push({ start, end, foreFace: face, aftFace: face });
    }
  }
  return closures;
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
  const measuredBore = num(parent, 'outerRadius', 0) > 0 && !hasAssumedMotorBore(parent)
    && (parent['caseAirframe'] === true || num(parent, 'thickness', -1) >= 0);
  const bore = measuredBore ? recoveryBayBore(tree, device) : null;
  const boreM = Number.isFinite(bore) ? bore : null;
  if (measuredBore && boreM === null) return unreadable(BORE_UNKNOWN);

  const notes: string[] = boreM === null ? [BORE_UNKNOWN] : [];
  const bounds: Span = { start: bay.start, end: bay.end, front: null, back: null };
  const parts = internalParts(parent);
  const neighboringSeals: Blocker[] = [];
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
    for (const [side, neighbor] of [['front', members[index - 1]], ['back', members[index + 1]]] as const) {
      if (index < 0 || !neighbor) continue;
      const station = stationOf(stations, neighbor);
      if (!station) return unreadable(INVALID);
      if (!sameColumn(neighbor)) continue;
      const prefix = shoulderPrefix(neighbor, side === 'back');
      if (prefix && ['Length', 'Radius'].some(suffix => neighbor[`${prefix}${suffix}`] !== undefined
        && num(neighbor, `${prefix}${suffix}`, -1) < 0)) return unreadable(INVALID);
      bounds[side] = jointEnd(bay, station, side);
      const face = partEnd(neighbor);
      if (solid(neighbor)) {
        const seal = { start: station.start, end: station.end, foreFace: face, aftFace: face };
        solidNeighbors.push(seal);
        neighboringSeals.push(seal);
      } else if (prefix && neighbor[`${prefix}Capped`] === true) {
        const reach = shoulderReach(neighbor, prefix);
        if (reach > 0) {
          const tip = side === 'front' ? station.end + reach : station.start - reach;
          neighboringSeals.push({ start: tip, end: tip, foreFace: face, aftFace: face });
        }
      }
      parts.push(...internalParts(neighbor));
    }
  }

  const located: AbsoluteStation[] = [];
  for (const part of parts) {
    const station = stationOf(stations, part);
    if (!station) return unreadable(INVALID);
    located.push(station);
  }
  const blockers = partSpans(bounds, located, neighboringSeals, motorLengthM);
  if (!blockers) return unreadable(INVALID);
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
  const free = nearestSpan(bounds, blockers, center);
  if (!free) return unreadable([...notes, 'No free span was found in this tube. Enter the bay length.'].join(' '), boreM);
  const { front, back, start, end } = free.span;
  if (!front || !back) {
    const endLabel = !front && !back ? 'either end' : !front ? 'the front end' : 'the rear end';
    notes.push(`Nothing in the design closes ${endLabel}. Check the bay length.`);
  }
  if (front?.hollow || back?.hollow) {
    const both = front?.hollow && back?.hollow;
    const part = both ? 'hollow end parts' : front?.hollow ? 'hollow front part' : 'hollow rear part';
    notes.push(`The gas also fills the ${part}, which the length does not count, so the charge can come out too small. Close it off, or type a longer bay.`);
  }
  if (front?.beyondJoint || back?.beyondJoint) notes.push('A coupler closes beyond the tube joint. Check the bay length.');
  if (free.distance > EPS) notes.push('The device centre lies outside the free space. Check the nearest free span.');
  return { boreM, lengthM: end - start, front: front?.name ?? null, back: back?.name ?? null, nose: front?.nose ?? null,
    ...(notes.length ? { note: notes.join(' ') } : {}) };
}
