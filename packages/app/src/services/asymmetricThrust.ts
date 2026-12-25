import type { ComponentNode, EngineWarning, FlightEvent, FlightResult, MotorSpec, RocketTree } from '@online-openrocket/engine';
import { boosterBranches } from '@online-openrocket/engine';
import type { MountMotor } from '../model/design.js';
import { aftLayout } from '../tree/aftLayout.js';
import { findNode, motorMounts, mountName, nameOr, stages } from '../tree/treeModel.js';
import { noteField } from './noteField.js';
import { fmtSig } from '../prefs/units.js';
import { knownIgnitionEvent } from './ignitionEvent.js';
import { namedBatchMounts } from './batchLoadout.js';
import { branchLandings } from './flightAdvisories.js';

export interface ThrustSite {
  mountId: string;
  name: string;
  y: number;
  z: number;
  spec: MotorSpec;
  /** null means an airstart whose time is not yet known. */
  ignition: number | null;
  /** A detached parallel stage no longer balances thrust on its carrying core. */
  separation?: number;
}

/** Linear interpolation of the loaded curve, with no thrust outside its burn. */
function thrust(site: ThrustSite, time: number, side = 0): number {
  if (site.ignition === null) return 0;
  if (site.separation !== undefined && (time > site.separation || time === site.separation && side > 0)) return 0;
  const t = time - site.ignition, { times, thrusts } = site.spec;
  const start = site.ignition + times[0]!, end = site.ignition + times.at(-1)!;
  if (!times.length || time < start || time > end
    || (time === start && side < 0) || (time === end && side > 0)) return 0;
  let lo = 0, hi = times.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (times[mid]! <= t) lo = mid; else hi = mid;
  }
  if (hi === lo) return thrusts[lo] ?? 0;
  const span = times[hi]! - times[lo]!;
  return span > 0 ? thrusts[lo]! + (thrusts[hi]! - thrusts[lo]!) * (t - times[lo]!) / span : 0;
}

/** Include every jump as well as every linear curve endpoint. */
function burnGrid(sites: readonly ThrustSite[]) {
  return [...new Set(sites.filter(s => s.ignition !== null && s.spec.times.length)
    .flatMap(s => [...s.spec.times.map(t => t + s.ignition!),
    ...(s.separation === undefined ? [] : [s.separation])]))].sort((a, b) => a - b);
}

/** The moment is linear between samples; its norm reaches its maximum at an endpoint. */
export function thrustImbalance(sites: readonly ThrustSite[], peakFloor = 0, radiusFloor = 0) {
  const lit = sites.filter(s => s.ignition !== null && s.spec.times.length);
  const grid = burnGrid(lit);
  const radius = lit.reduce((r, s) => Math.max(r, Math.hypot(s.y, s.z)), radiusFloor);
  let peak = peakFloor, moment = 0, time = 0, worstSide = 0;
  for (const t of grid) {
    // A nonzero first/last sample is a jump: evaluate both limits, not an epsilon step.
    // A cutoff and an ignition at the same instant do not overlap. The two
    // one-sided limits include every physical endpoint without summing jumps.
    for (const side of [-1, 1]) {
      let total = 0, y = 0, z = 0;
      for (const site of lit) {
        const f = thrust(site, t, side);
        total += f; y += f * site.y; z += f * site.z;
      }
      peak = Math.max(peak, total);
      const m = Math.hypot(y, z);
      if (m > moment) { moment = m; time = t; worstSide = side; }
    }
  }
  const raw = peak > 0 && radius > 0 ? moment / (peak * radius) : 0;
  // Trigonometric roundoff in a symmetric ring is not a physical imbalance.
  const fraction = raw < 1e-12 ? 0 : raw;
  const firing = [...new Set(lit.filter(s => thrust(s, time, worstSide) > 0).map(s => s.name))];
  return { fraction, time, firing, peak, offset: peak > 0 ? moment / peak : 0 };
}

// Normalizing by radius makes even a lone motor 0.5 mm off-axis read 100%.
const MIN_THRUST_OFFSET_M = 0.001;

/** Curves are linear between samples: a midpoint identifies each lit interval. */
export function longestLoneBurn(sites: readonly ThrustSite[], peak = thrustImbalance(sites).peak): { name: string; start: number; end: number } | null {
  const grid = burnGrid(sites);
  let longest: { name: string; start: number; end: number } | null = null;
  let current: { site: ThrustSite; start: number; end: number; impulse: number } | null = null;
  const finish = () => {
    if (!current) return;
    const duration = current.end - current.start;
    if (duration >= 0.5 && reaches(current.impulse / duration, peak * 0.05)
      && (!longest || duration > longest.end - longest.start)) {
      longest = { name: current.site.name, start: current.start, end: current.end };
    }
  };
  for (let i = 1; i < grid.length; i++) {
    const start = grid[i - 1]!, end = grid[i]!;
    const lit = sites.filter(s => thrust(s, (start + end) / 2) > 0);
    const site = lit.length === 1 && Math.hypot(lit[0]!.y, lit[0]!.z) >= MIN_THRUST_OFFSET_M ? lit[0]! : null;
    if (site) {
      const impulse = (thrust(site, start, 1) + thrust(site, end, -1)) * (end - start) / 2;
      if (current && current.site === site && current.end === start) {
        current.end = end;
        current.impulse += impulse;
      } else { finish(); current = { site, start, end, impulse }; }
    } else { finish(); current = null; }
  }
  finish();
  return longest;
}

/** Only absorb arithmetic roundoff at the defined inclusive thresholds. */
const reaches = (fraction: number, threshold: number) => fraction >= threshold * (1 - 1e-12);

/** Advice based on the recorded flight and motor curves, with no changes to engine inputs. */
export function asymmetricThrustWarnings(
  tree: RocketTree, motors: readonly (readonly [string, MountMotor])[], result?: FlightResult,
  displayMountNames?: Record<string, string>,
): EngineWarning[] {
  const mounts = new Set(motorMounts(tree).map(m => m.id));
  const installed = new Map(motors.filter(([id, m]) => {
    const event = knownIgnitionEvent(m.ignition.event);
    return mounts.has(id) && event !== null && event !== 'never';
  }));
  const dimensions = Object.fromEntries([...installed].map(([id, m]) => [id, m.spec]));
  const allSites: ThrustSite[] = [];
  const events = [...(result?.events ?? []), ...(result?.branches ?? []).flatMap(b => b.events)];
  if (events.some(e => e.type === 'SIM_ABORT' && e.cause === 'NO_MOTORS_FIRED')
    && !events.some(e => e.type === 'IGNITION')) return [];
  const serial = stages(tree);
  // ParallelStage.isLaunchStage is true even when attached to an upper core stage.
  const stageOf = new Map<string, ComponentNode | undefined>();
  const groupOf = new Map<string, ComponentNode | undefined>();
  const parent = new Map<ComponentNode, ComponentNode | undefined>();
  for (const [i, stage] of serial.entries()) parent.set(stage, serial[i - 1]);
  const walk = (nodes: ComponentNode[], stage?: ComponentNode, group?: ComponentNode) => {
    for (const node of nodes) {
      const owner = node.type === 'stage' || node.type === 'parallelstage' ? node : stage;
      const serialOwner = node.type === 'stage' ? node : group;
      if (node.type === 'parallelstage') parent.set(node, stage);
      if (node.id) { stageOf.set(node.id, owner); groupOf.set(node.id, serialOwner); }
      walk(node.children ?? [], owner, serialOwner);
    }
  };
  walk(tree.components);
  const trigger = (id: string) => {
    const event = knownIgnitionEvent(installed.get(id)!.ignition.event);
    const stage = stageOf.get(id);
    const launchStage = !serial.length || stage?.type === 'parallelstage' || stage === serial.at(-1);
    return event === 'automatic' ? launchStage ? 'launch' : 'ejectioncharge' : event;
  };
  const stageKeys = new Map([...new Set(stageOf.values())].map((stage, i) => [stage, i]));
  const triggerKey = (id: string) => {
    const owner = stageOf.get(id);
    // Burnout/ejection can activate only the immediately upper owning stage.
    // Include the source stages and mounts, not just the event's spelling.
    const sources = [...installed.keys()].filter(source => {
      const sourceStage = stageOf.get(source);
      return sourceStage !== undefined && parent.get(sourceStage) === owner;
    }).map(source => [stageKeys.get(stageOf.get(source)), source]);
    return JSON.stringify([stageKeys.get(owner), trigger(id), sources]);
  };
  const ignitions = new Map<string, number[]>();
  const ignitionTimes = new Map<string, number>();
  const burnouts = new Map<string, number>();
  const charges = new Map<string, number>();
  const earliestSeparation = new Map<string, number>();
  const separationSources = new Set<string | undefined>();
  const recordEarliest = (times: Map<string, number>, id: string, time: number) => {
    times.set(id, Math.min(times.get(id) ?? Infinity, time));
  };
  for (const event of events) {
    const { type, motorMountId, sourceId, time } = event;
    if (type === 'STAGE_SEPARATION') separationSources.add(sourceId);
    if (!Number.isFinite(time)) continue;
    if (type === 'STAGE_SEPARATION' && sourceId !== undefined) recordEarliest(earliestSeparation, sourceId, time);
    if (motorMountId === undefined) continue;
    if (type === 'BURNOUT') recordEarliest(burnouts, motorMountId, time);
    if (type === 'EJECTION_CHARGE') recordEarliest(charges, motorMountId, time);
    if (type === 'IGNITION') {
      recordEarliest(ignitionTimes, motorMountId, time);
      const times = ignitions.get(motorMountId) ?? [];
      times.push(time);
      ignitions.set(motorMountId, times);
    }
  }
  // The first separation on a detached branch created it. Later separations
  // create child branches, even if the stages have the same name.
  const boosters = result ? boosterBranches(result) : [];
  const landings = branchLandings(result ? [result, ...boosters] : []);
  const detached = new Map<string, typeof boosters[number] | undefined>();
  let unidentifiedBranch = false;
  for (const branch of boosters) {
    const sourceId = branch.events.find(e => e.type === 'STAGE_SEPARATION')?.sourceId;
    if (sourceId === undefined) unidentifiedBranch = true;
    else detached.set(sourceId, detached.has(sourceId) ? undefined : branch);
  }
  const carryingBranch = (stage: ComponentNode | undefined) => {
    for (let owner = stage; owner && owner !== serial[0]; owner = parent.get(owner)) {
      if (owner.id !== undefined && detached.has(owner.id)) return detached.get(owner.id);
      if (unidentifiedBranch || separationSources.has(owner.id)) return undefined;
    }
    return result;
  };
  const stopByBranch = new Map<readonly FlightEvent[], FlightEvent | undefined>();
  const flightBoundary = (stage: ComponentNode | undefined, id?: string) => {
    const probe = id === undefined ? undefined : result?.delayProbe?.branches.find(b => b.mountIds.includes(id));
    const carrier = carryingBranch(stage);
    const data = probe ?? carrier;
    const trace = data?.events;
    if (trace && !stopByBranch.has(trace)) {
      stopByBranch.set(trace, trace.find(e => (e.type === 'GROUND_HIT' || e.type === 'SIM_ABORT') && Number.isFinite(e.time)));
    }
    const stop = trace && stopByBranch.get(trace);
    const landing = carrier && landings.get(carrier);
    const inheritedLanding = landing?.inherited ? landing.time : undefined;
    const end = inheritedLanding ?? stop?.time ?? data?.series?.time?.at(-1)
      ?? (data === result || (probe && probe.parentId === undefined) ? result?.summary?.flightTime : undefined);
    return { end: Number.isFinite(end) ? end! : Infinity, landed: inheritedLanding !== undefined || stop?.type === 'GROUND_HIT', aborted: stop?.type === 'SIM_ABORT',
      unresolved: result !== undefined && data === undefined };
  };
  const boundaries = new Map([...installed.keys()].map(id => [id, flightBoundary(stageOf.get(id), id)]));
  // A pending ignition asks the mounts of the stage below, which ask the stage below them. Each mount is judged once:
  // without the answers kept here, three motors in each of 20 stages took 3 to the power of 18 steps after a flight.
  const endedAnswers = new Map<string, boolean>();
  const endedBeforeIgnition = (id: string): boolean => {
    const known = endedAnswers.get(id);
    if (known !== undefined) return known;
    const answer = judgeEndedBeforeIgnition(id);
    endedAnswers.set(id, answer);
    return answer;
  };
  const judgeEndedBeforeIgnition = (id: string): boolean => {
    const motor = installed.get(id)!, event = trigger(id);
    const { end } = boundaries.get(id)!;
    if (event === 'launch') return motor.ignition.delay > end;
    // Burnout/ejection in the stage immediately below can trigger this stage.
    // A recorded trigger is authoritative; otherwise use a lit motor's curve
    // to tell whether the flight stopped before that trigger was possible.
    const owner = stageOf.get(id), times: number[] = [];
    for (const [source, lower] of installed) {
      const lowerStage = stageOf.get(source);
      if (!lowerStage || parent.get(lowerStage) !== owner) continue;
      const recorded = (event === 'burnout' ? burnouts : charges).get(source);
      if (recorded !== undefined) { times.push(recorded); continue; }
      const burn = lower.spec.times.at(-1);
      const delay = event === 'burnout' ? 0 : lower.spec.ejectionDelay;
      if (burn === undefined || !Number.isFinite(delay)) continue;
      const ignition = ignitionTimes.get(source) ?? (trigger(source) === 'launch' ? lower.ignition.delay : undefined);
      if (ignition !== undefined) times.push(ignition + burn + delay);
      // A pending middle-stage ignition leaves its own burnout/ejection
      // pending too. Infinity marks an unchecked future trigger, not a
      // predicted absolute time; an earlier known trigger still takes priority.
      else if (endedBeforeIgnition(source)) times.push(Infinity);
    }
    return times.length > 0 && Math.min(...times) + motor.ignition.delay > end;
  };
  const mountNames = displayMountNames ?? Object.fromEntries(
    namedBatchMounts(motorMounts(tree).map(m => ({ id: m.id!, mountName: mountName(m) }))).map(m => [m.id, m.mountName]));
  aftLayout(tree, 0, dimensions, undefined, (id, y, z) => {
    const motor = installed.get(id)!;
    const { end, landed, aborted } = boundaries.get(id)!;
    const recorded = (ignitions.get(id) ?? []).filter(time => !landed || time <= end);
    const launchClock = trigger(id) === 'launch';
    // A pending stage trigger can still warrant unknown-timing advice. A
    // launch-clock ignition after a recorded landing contributes no burn.
    if (result && !recorded.length && (landed && launchClock || !aborted && !endedBeforeIgnition(id))) return;
    const ignition = recorded.length ? Math.min(...recorded)
      : launchClock && (!result || motor.ignition.delay > end) ? motor.ignition.delay : null;
    let separation = Infinity;
    // A parent strap-on takes every nested assembly with it when it separates.
    // Serial stages already have independent balance groups below.
    for (let owner = stageOf.get(id); owner?.type === 'parallelstage'; owner = parent.get(owner)) {
      if (owner.id) separation = Math.min(separation, earliestSeparation.get(owner.id) ?? Infinity);
    }
    allSites.push({ mountId: id, name: Object.hasOwn(mountNames, id) ? mountNames[id]! : mountName(findNode(tree, id)), y, z, spec: motor.spec, ignition,
      ...(separation === Infinity ? {} : { separation }) });
  });
  // One serial stage and all of its parallel stages share a whole-burn grid,
  // peak and radius. A separated strap-on stops contributing at separation.
  const groups = new Map<ComponentNode | undefined, ThrustSite[]>();
  for (const site of allSites) {
    const owner = groupOf.get(site.mountId), sites = groups.get(owner) ?? [];
    sites.push(site);
    groups.set(owner, sites);
  }
  const warnings: EngineWarning[] = [];
  const unknownText = result
    ? ' The flight ended before every motor\'s ignition could be checked. Check the ignition settings and fly again.'
    : ' Includes an airstart whose time the app cannot tell before you fly; it is checked again on the launch report.';
  for (const [stage, sites] of groups) {
    const prefix = serial.length > 1 ? `Stage ${noteField(nameOr(stage, 'Stage'))}: ` : '';
    const sets = new Map<string, ThrustSite[]>();
    for (const site of sites.filter(s => s.ignition === null)) {
      const key = triggerKey(site.mountId);
      const copies = sets.get(key) ?? [];
      copies.push(site);
      sets.set(key, copies);
    }
    // A common unknown trigger shifts the whole group without changing its
    // balance. This inference is pre-flight only: unrecorded motors after an
    // early-ended flight remain uncertain even when they had one trigger.
    const relative = !result && stage !== serial.at(-1) && sets.size === 1 && sites.every(s => s.ignition === null);
    const withDelay = (s: ThrustSite) => ({ ...s, ignition: installed.get(s.mountId)!.ignition.delay });
    const timedSets = [...sets.values()].map(copies => copies.map(withDelay));
    const measured = relative ? sites.map(withDelay) : sites;
    // An unknown set still contributes to the group's possible peak and
    // radius. Use the same denominator for known and unknown-time advice.
    const peakFloor = Math.max(thrustImbalance(measured).peak, ...timedSets.map(copies => thrustImbalance(copies).peak));
    const lone = measured.every(s => s.ignition !== null) ? longestLoneBurn(measured, peakFloor) : null;
    const radius = sites.reduce((r, s) => Math.max(r, Math.hypot(s.y, s.z)), 0);
    const measuredWorst = thrustImbalance(measured, peakFloor, radius);
    const unknownWorst = timedSets.map(copies => thrustImbalance(copies, peakFloor, radius));
    // With unknown relative timing, each set's largest moment could add to
    // the known motors' largest moment. Aligning those magnitudes bounds
    // every possible overlap; checking the sets separately can miss a warning.
    const boundOffset = measuredWorst.offset + unknownWorst.reduce((sum, worst) => sum + worst.offset, 0);
    const unknown = !relative && timedSets.length > 0 && radius > 0 && reaches(boundOffset / radius, 0.05)
      && reaches(boundOffset, MIN_THRUST_OFFSET_M);
    const { fraction, time, firing, offset } = measuredWorst;
    const carrier = sites.find(site => stageOf.get(site.mountId) === stage);
    const { end, unresolved } = carrier ? boundaries.get(carrier.mountId)! : flightBoundary(stage);
    const branchUnknown = 'The app cannot match this stage to a recorded flight branch.';
    // Relative samples include each mount's event delay. Name the first
    // motor's ignition as the origin, rather than the unknown trigger time.
    const origin = relative ? Math.min(...measured.map(s => s.ignition!)) : 0;
    const displayTime = time - origin;
    if (reaches(fraction, 0.05) && reaches(offset, MIN_THRUST_OFFSET_M)) {
      const danger = reaches(fraction, 0.20);
      // Round down within Caution rather than displaying Danger's 20% boundary.
      const percent = danger ? Math.max(20, fraction * 100) : Math.min(19.9, fraction * 100);
      warnings.push({ key: danger ? 'ASYMMETRIC_THRUST_DANGER' : 'ASYMMETRIC_THRUST_CAUTION',
        priority: danger ? 'HIGH' : 'NORMAL',
        message: `${prefix}At its worst, ${fmtSig(displayTime, 3, 2)} s after ${relative ? 'ignition' : 'launch'}, `
          + `the net thrust moment reaches ${fmtSig(percent, 3, 1)} % of peak total thrust times mount radius. Firing then: ${firing.map(name => noteField(name)).join(', ')}.`
          + (unresolved ? ` This peak is estimated from the motor curves. ${branchUnknown}`
            : time > end ? ' This peak is projected from the motor curves beyond the recorded flight.' : '')
          + (danger ? ' A real rocket turns toward the weaker side and can fly far off course or cartwheel.'
            : ' A real rocket can turn off course; check that the motors are matched.')
          + ' The simulation does not show this turn: it treats all thrust as acting along the centreline, so its flight path and apogee assume a straight climb.'
          + (unknown ? ` This timing comparison covers only motors with known ignition times.${unknownText}` : ''),
      });
    } else if (unknown) {
      warnings.push({ key: 'ASYMMETRIC_THRUST_UNKNOWN', priority: 'NORMAL',
        message: `${prefix}Thrust balance cannot be fully checked.${unknownText} A real rocket with unbalanced thrust can turn off course or cartwheel. The simulation does not show this turn: it treats all thrust as acting along the centreline.`,
      });
    }
    if (lone) {
      const name = `“${noteField(lone.name)}”`;
      const interval = (start: number, stop: number) => `${fmtSig(stop - start, 3, 2)} s `
        + `(${fmtSig(start - origin, 3, 2)}–${fmtSig(stop - origin, 3, 2)} s after ${relative ? 'ignition' : 'launch'})`;
      const flown = !unresolved && lone.start < end ? `${name} burns alone off-axis for ${interval(lone.start, Math.min(lone.end, end))}. ` : '';
      const projected = lone.end > end
        ? `Motor curves project ${name} firing alone off-axis for ${interval(Math.max(lone.start, end), lone.end)} beyond the recorded flight. ` : '';
      const uncertain = unresolved ? `Motor curves suggest ${name} could fire alone off-axis for ${interval(lone.start, lone.end)}. ${branchUnknown} ` : '';
      warnings.push({ key: 'ASYMMETRIC_THRUST_LONE', priority: 'NORMAL',
        message: prefix + flown + projected + uncertain
          + 'A real rocket can turn off course during this lone-burn phase. The simulation does not show this turn; check motor burn times and ignition settings.',
      });
    }
  }
  return warnings;
}
