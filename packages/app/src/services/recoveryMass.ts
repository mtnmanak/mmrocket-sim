import type { ComponentNode, FlightEvent, FlightResult, IgnitionEvent, MotorSpec, RocketTree, StaticInfo } from '@online-openrocket/engine';
import { num } from '../tree/nodeNum.js';
import { noticeQuantity } from '../prefs/units.js';
import { ancestorsOf, hasSeparatingParallelStage, kernelStageIdByNode, mountMotorCount, nameOr, nozzleStages, stageIndexOf, stages } from '../tree/treeModel.js';
import { isNonemptySerialStage } from './ignitionDefault.js';
import { knownIgnitionEvent } from './ignitionEvent.js';
import { abortBeforeLanding, branchLandings } from './flightAdvisories.js';

/**
 * RECOVERY WEIGHT — the mass that actually comes down under the recovery
 * device, which is neither of the two masses this app used to show.
 *
 * "Mass (empty)" is the bare structure and "Mass (loaded)" is what sits on the
 * pad; the number a parachute is sized against is between them — dry structure
 * PLUS the SPENT motor casing, because the propellant is gone by apogee.
 *
 * This is not a rounding-error distinction. The owner's Wildman only
 * reproduced its measured drogue descent rate at the simulation's own landing
 * mass of 8.786 kg, not at the 11.7 kg pad weight he had loaded — a 33 %
 * error in the one number a chute is chosen on, and descent rate goes as
 * sqrt(m), so that is ~15 % on the rate itself. Sizing a main off pad weight
 * buys a canopy that is too small in exactly the direction that breaks
 * airframes.
 *
 * Kernel facts this rests on, all re-measured against the shipped
 * orkengine.mjs rather than assumed (see recoveryMass.test.ts, which asserts
 * every one of them through the real kernel):
 *
 *  - `StaticInfo.mass` is the LOADED mass and is cluster-aware: a 4-ring mount
 *    with one motor spec adds four motors' worth of mass — and so is every
 *    enclosing pod set and strap-on, whose instances multiply it again. So the
 *    propellant we subtract has to be multiplied by the same count
 *    (`mountMotorCount`), or the two halves of the subtraction disagree.
 *  - `componentInfo(stageId).mass` is exactly 0 — a stage carries no mass of
 *    its own — but `componentInfo(stageId).sectionMass` is the stage's whole
 *    DRY subtree, motors excluded, and the per-stage sectionMasses sum to
 *    `massEmpty` to the last bit. That is what makes the multi-stage answer
 *    computable at all.
 *  - `sectionMass` walks the tree structurally, so an off-axis assembly with
 *    instanceCount > 1 is counted ONCE while `massEmpty` counts every instance.
 *    Deriving the sustainer as `massEmpty − Σ(booster sectionMass)` rather than
 *    as `sectionMass(sustainer)` puts that discrepancy where it can only bite a
 *    design with an instanced assembly on a BOOSTER stage — the sustainer's own
 *    pods come out right. That case is refused, not weighed (`holdsInstanced`):
 *    it used to be weighed, and a ring of two pods on a booster read the
 *    booster 11 % LIGHT and the sustainer 15 % heavy (audit 2026-09-22 review).
 *
 * ONE WEIGHT PER OBJECT THAT COMES DOWN, not one per rocket (2026-09-07). The
 * original note here said "the boosters are on the ground by apogee, so the
 * sustainer comes down alone" and stopped. That is true of the sustainer and
 * false as a general statement: a spent booster separates and comes down under
 * its OWN parachute, so the flyer has a second canopy to size and the app gave
 * them no number for it. `recoveryMassByStage` answers per separating object;
 * `recoveryMass` is the sustainer's entry, unchanged to the bit.
 */

/** What to put on screen. Never a bare number: the absent cases have reasons. */
export type RecoveryMass =
  /** A motor is loaded and the number is trustworthy. `mass` is kg. */
  | {
    state: 'ok'; mass: number; multiStage: boolean; note?: string; estimate?: true;
    /** A retained motor counted at its full loaded mass. */
    loadedWithoutBurnout?: true;
    /** A retained motor was still burning at landing: counted at its curve's mass then. */
    burningAtLanding?: true;
  }
  /** No motor anywhere — the owner's explicit rule: show no figure at all. */
  | { state: 'no-motor' }
  /** We know the number would be the mass of no real object. `reason` is UI copy. */
  | { state: 'unavailable'; reason: string };

/**
 * Propellant burned over the whole curve (kg): the motor's first mass sample
 * minus its last. Zero — not an error — for a curve with fewer than two
 * samples or a flat mass column, so a motor whose published file carries no
 * mass data falls back to counting its FULL mass as coming down. That errs
 * heavy, which is the safe direction for choosing a canopy.
 */
export function motorPropellantMass(spec: Pick<MotorSpec, 'masses'>): number {
  const m = spec.masses;
  if (!Array.isArray(m) || m.length < 2) return 0;
  const first = m[0]!;
  const last = m[m.length - 1]!;
  if (!Number.isFinite(first) || !Number.isFinite(last)) return 0;
  return Math.max(0, first - last);
}

/**
 * Motor mass at burnout (kg) — the casing, liner and closures that stay
 * bolted in. Null when the curve carries no mass column at all, which the
 * multi-stage path treats as "cannot answer" rather than guessing zero: zero
 * would understate the sustainer, and understating is the unsafe direction.
 */
export function motorBurnoutMass(spec: Pick<MotorSpec, 'masses'>): number | null {
  const m = spec.masses;
  if (!Array.isArray(m) || m.length === 0) return null;
  const last = m[m.length - 1]!;
  return Number.isFinite(last) ? Math.max(0, last) : null;
}

/**
 * Motor mass as loaded (kg) — the first mass sample: what a motor that never
 * lights still weighs when it comes down, and what the pad-mass arithmetic
 * subtracts per motor (hardwareMass.ts `catalogueMotorMass`). ONE reader for
 * both: hardwareMass.ts had its own copy, unclamped beside this one's clamp,
 * so the two figures could read one motor two ways (audit 2026-09-30).
 *
 * Null under the same rule as `motorBurnoutMass`, for the same reason — and
 * also when the first sample is not a weight at all. A negative one is a
 * malformed curve the engine refuses at setMotorById (assertFiniteCurve), so
 * no mount App hands either caller carries one; read as zero it would lighten
 * what comes down, and read as itself it would hand the motor's weight to the
 * pad-mass hardware. Zero itself is kept: it is what the kernel would fly.
 */
export function motorLoadedMass(spec: Pick<MotorSpec, 'masses'>): number | null {
  const m = spec.masses;
  if (!Array.isArray(m) || m.length === 0) return null;
  const first = m[0]!;
  return Number.isFinite(first) && first >= 0 ? first : null;
}

/**
 * Motor mass `motorTime` seconds after ignition (kg), read off the curve the
 * kernel flies: linear between samples, as ThrustCurveMotor.getTotalMass
 * interpolates, loaded before the first and the burnout mass after the last.
 * Null under the same rule as `motorBurnoutMass`. Used for a motor that was
 * still burning when its object landed (`RecoveryEvent.burningAtLandingS`).
 */
export function motorMassAt(spec: Pick<MotorSpec, 'times' | 'masses'>, motorTime: number): number | null {
  const loaded = motorLoadedMass(spec);
  const burnout = motorBurnoutMass(spec);
  if (loaded === null || burnout === null) return null;
  const { times, masses } = spec;
  if (!Array.isArray(times) || times.length !== masses.length || !(motorTime > (times[0] ?? 0))) return loaded;
  for (let i = 1; i < times.length; i++) {
    if (!(times[i]! >= motorTime)) continue;
    const t0 = times[i - 1]!;
    const t1 = times[i]!;
    const f = t1 > t0 ? (motorTime - t0) / (t1 - t0) : 1;
    const m = masses[i - 1]! + f * (masses[i]! - masses[i - 1]!);
    // Never outside the loaded-to-burnout range, whatever the curve holds.
    return Number.isFinite(m) ? Math.min(loaded, Math.max(burnout, m)) : loaded;
  }
  return burnout;
}

/**
 * Does anything under these nodes fly more than once — a pod set, or a strap-on
 * ring (on Never: a separating one is refused before this is asked)? Those are
 * what `sectionMass` counts ONCE and `massEmpty` counts per instance (header
 * note). An absent count is the kernel's own default of 2
 * (ComponentFactory.applyAssembly), truncated as it truncates — so a node the
 * app cannot read a count off errs toward refusing, never toward a light weight.
 */
function holdsInstanced(nodes: readonly ComponentNode[]): boolean {
  return nodes.some((n) => ((n.type === 'podset' || n.type === 'parallelstage')
    && Math.trunc(num(n, 'instanceCount', 2)) > 1) || holdsInstanced(n.children ?? []));
}

export interface RecoveryMassInput {
  /** Display unit for separation-altitude assumptions. */
  distanceUnit?: string;
  /** Events from a completed flight matching the current design and conditions. */
  flightEvents?: readonly RecoveryEvent[];
  tree: RocketTree;
  /** Whole-rocket static analysis for the CURRENT motor set. */
  info: Pick<StaticInfo, 'mass' | 'massEmpty'>;
  /**
   * [mount node id, motor] for every mount that currently holds a motor, with
   * its ignition and Auto delay selection where available (App passes its
   * `MountMotor`). A motor whose ignition cannot fire is counted loaded.
   */
  motors: ReadonlyArray<readonly [string, RecoveryMotor]>;
  /**
   * `OrkRocket.componentInfo(id).sectionMass`, or null when the kernel cannot
   * answer for that id. A callback so this stays a pure function and the
   * caller owns the kernel handle and its try/catch.
   */
  sectionMass: (componentId: string) => number | null;
}

type RecoveryMotor = { spec: MotorSpec; ignition?: { event?: IgnitionEvent; delay?: number }; meta?: { autoDelay?: boolean } };

/**
 * Recovery evidence: a flight's STAGE_SEPARATION and BURNOUT events. A BURNOUT
 * that came after its object landed carries `burningAtLandingS`, the seconds
 * that motor had burned when it touched down. Saved runs from earlier versions
 * lack it and read as they always did.
 */
export type RecoveryEvent = FlightEvent & { burningAtLandingS?: number };

/**
 * An unfinished branch cannot prove that a scheduled separation never happened.
 *
 * A BURNOUT after its own branch's ground hit is not one the recovery device
 * carried (R2, 2026-10-11). The kernel queues a motor's burnout when it lights
 * and runs on after landing until it fires, so a motor that lit under the
 * canopy or on the ground still records one — and was counted burned, lighter
 * than anything that came down: measured, a C6 lighting after landing read
 * 12 g light. Lit before the landing, it now carries how long it had burned,
 * and weighs what the curve says at that moment, as the kernel lands it; lit
 * after, it is left out and counts loaded. So in this evidence a motor with no
 * burnout never lit: the kernel records one for every motor that lights in a
 * completed flight.
 */
export function completedRecoveryEvents(result: FlightResult): RecoveryEvent[] | undefined {
  const branches = [result, ...(result.branches ?? [])];
  const landings = branchLandings(branches);
  if (branches.some(b => !landings.has(b) || abortBeforeLanding(b.events, landings.get(b)?.time))) return undefined;
  const ignitions = branches.flatMap((b) => b.events).filter((e) => e.type === 'IGNITION');
  const events = branches.flatMap((b) => {
    const ground = landings.get(b)!.time;
    return b.events.flatMap((e): RecoveryEvent[] => {
      // Dec21:S7b-1: a separation on the ground did not split the descending stack.
      if (e.type === 'STAGE_SEPARATION') return e.time < ground ? [e] : [];
      if (e.type === 'BURNOUT' && e.time <= ground) return [e];
      if (e.type !== 'BURNOUT') return [];
      const id = e.motorMountId ?? e.sourceId;
      if (!id) return [e]; // Refused below, as an unidentified burnout always was.
      const lit = Math.min(...ignitions.filter((i) => (i.motorMountId ?? i.sourceId) === id).map((i) => i.time));
      return lit < ground ? [{ ...e, burningAtLandingS: ground - lit }] : [];
    });
  });
  if (events.some((e) => e.type === 'STAGE_SEPARATION' ? !e.sourceId : !(e.motorMountId ?? e.sourceId))) {
    return undefined;
  }
  return events;
}

/**
 * Does this stage come off the stack above it?
 *
 * Separation is a property of the LOWER stage — it separates FROM the stack
 * above (`schema.ts:376-377`, which is desktop's own rule) — and `'never'` is
 * a real shipped option on that field (`schema.ts:191`). The kernel honours it
 * (`StageSeparationConfiguration.isSeparationEvent` returns false), the `.ork`
 * reader imports it, and real files use it: `LEM-IV.ork` declares `ejection`
 * on the stage and then overrides SEVEN of its eight flight configurations to
 * `never`. Applying a configuration writes the value onto the stage node
 * (`App.tsx:2317-2337`), so the live tree already carries the answer for the
 * configuration the user is looking at.
 *
 * Absent means `'ejection'` — the kernel default, and the same fallback the
 * `.ork` writer applies (`orkFile.ts:1566`).
 */
function separatesFromStackAbove(stage: ComponentNode): boolean {
  const ev = stage['separationEvent'];
  return (typeof ev === 'string' ? ev : 'ejection') !== 'never';
}

/**
 * The stack partitioned into the objects that actually come down SEPARATELY,
 * each group top-most first, the sustainer's group first.
 *
 * A cut is made above every stage that separates; a stage that never separates
 * stays joined to the stage above it. So an ordinary two-stage rocket gives
 * `[[sustainer], [booster]]` — two canopies to buy — while the same design
 * with its booster set to `never` gives `[[sustainer, booster]]`, one object
 * of the full stack weight. A preflight estimate can also supply stages
 * whose separation cannot fire.
 *
 * Empty stages do not contribute a recovery object. Callers fall back to the
 * whole tree for legacy flat trees without stage nodes.
 */
export function recoveryGroups(
  tree: RocketTree, flightEvents?: readonly FlightEvent[], stayingAttached?: ReadonlySet<ComponentNode>,
): ComponentNode[][] {
  const stageList = tree.components.filter(isNonemptySerialStage);
  if (stageList.length === 0) return [];
  const groups: ComponentNode[][] = [[stageList[0]!]];
  for (let i = 1; i < stageList.length; i++) {
    const stage = stageList[i]!;
    const separated = flightEvents
      ? flightEvents.some((e) => e.type === 'STAGE_SEPARATION' && e.sourceId === stage.id)
      : separatesFromStackAbove(stage) && !stayingAttached?.has(stage);
    if (separated) groups.push([stage]);
    else groups[groups.length - 1]!.push(stage);
  }
  return groups;
}

/**
 * The stage nodes that come down with the sustainer — the scope anything
 * describing "the rocket that lands" has to be read over.
 *
 * It is STAGE nodes, and a strap-on lives inside one: a walk over this scope
 * reaches every parallel stage in it, including one that separates and comes
 * down on its own. Such a walk has to stop there (`isSeparatingParallelStage`);
 * recoverySizing.ts's two walks do (audit 2026-09-22).
 *
 * A legacy flat tree (no stage nodes) is its own scope.
 */
export function sustainerScope(tree: RocketTree): readonly ComponentNode[] {
  const groups = recoveryGroups(tree);
  return groups.length > 0 ? groups[0]! : tree.components;
}

/** One object that comes down on its own recovery device. */
export interface StageRecovery {
  /** The stage ids that stay joined, top-most first. */
  stageIds: string[];
  /** Their names, for the readout label — e.g. `['Sustainer']`, `['Booster']`. */
  stageNames: string[];
  /** True for the group carrying stage 0. Exactly one group has this. */
  isSustainer: boolean;
  /**
   * Resolved INDEPENDENTLY of the other groups: a booster whose motor
   * publishes no mass curve must not blank the sustainer's figure, which is
   * the number most users are actually reading.
   */
  mass: RecoveryMass;
}

/** Per-object recovery weights, or the one reason there are none. */
export type RecoveryByStage =
  | { state: 'ok'; groups: StageRecovery[] }
  | { state: 'no-motor' }
  | { state: 'unavailable'; reason: string };

// Bounds in seconds from launch. A possible event may never happen, so its
// latest bound is Infinity. A guaranteed Auto charge also has no upper bound.
type EventInterval = { earliest: number; latest: number; guaranteed: boolean };
type EventTime = EventInterval | 'missing' | 'cut-off';
type IgnitionSources = { burnout: EventTime; ejectioncharge: EventTime };

const fixedEvent = (time: number): EventInterval => ({ earliest: time, latest: time, guaranteed: true });
const possibleEvent = (earliest = 0): EventInterval => ({ earliest, latest: Infinity, guaranteed: false });

function earliestEvent(times: readonly EventTime[]): EventTime {
  const candidates = times.filter((time): time is EventInterval => typeof time === 'object');
  if (candidates.length) {
    return {
      earliest: Math.min(...candidates.map(time => time.earliest)),
      latest: Math.min(...candidates.map(time => time.latest)),
      guaranteed: candidates.some(time => time.guaranteed),
    };
  }
  return times.includes('cut-off') ? 'cut-off' : 'missing';
}

function afterDelay(event: EventTime, delay: number): EventTime {
  if (typeof event === 'string') return event;
  const earliest = event.earliest + delay;
  if (!Number.isFinite(earliest)) return possibleEvent(event.earliest);
  return { ...event, earliest, latest: event.latest + delay };
}

function recoveryTimeline(tree: RocketTree, serial: readonly ComponentNode[], motors: RecoveryMassInput['motors']) {
  const owners = kernelStageIdByNode(tree);
  const stageList = nozzleStages(tree).filter(stage => stage.type === 'parallelstage' || isNonemptySerialStage(stage));
  const mounts = new Map<string | undefined, Array<RecoveryMassInput['motors'][number]>>();
  for (const motor of motors) {
    const owner = owners.get(motor[0]);
    const list = mounts.get(owner) ?? [];
    list.push(motor);
    mounts.set(owner, list);
  }
  const signals = new Map<ComponentNode, IgnitionSources>();
  const burned = new Set<string>();
  const stayingAttached = new Map<ComponentNode, string>();
  const uncertainMotors = new Set<string>();
  let unavailable: string | undefined;
  const ignitionEvent = (stage: ComponentNode | undefined, motor: RecoveryMotor): Exclude<IgnitionEvent, 'automatic'> | null => {
    const raw = motor.ignition?.event;
    const event = raw == null ? 'automatic' : knownIgnitionEvent(raw);
    if (event !== 'automatic') return event;
    return !stage || stage === serial.at(-1) || stage.type === 'parallelstage' ? 'launch' : 'ejectioncharge';
  };
  const ignitionTime = (stage: ComponentNode | undefined, motor: RecoveryMotor, sources?: IgnitionSources): EventTime => {
    const event = ignitionEvent(stage, motor);
    if (event === null) return possibleEvent();
    if (event === 'never') return 'missing';
    const time = event === 'launch' ? fixedEvent(0) : sources?.[event] ?? 'missing';
    return afterDelay(time, num(motor.ignition ?? {}, 'delay', motor.ignition?.delay === undefined ? 0 : NaN));
  };
  const motorEvents = (stage: ComponentNode | undefined) => (stage && !stage.id ? [] : mounts.get(stage?.id) ?? []).map(([id, motor]) => {
    const ignition = ignitionTime(stage, motor, stage && signals.get(stage));
    const burnTime = motor.spec.times.at(-1) ?? NaN;
    const burnout = afterDelay(ignition, burnTime > 0 ? burnTime : NaN);
    const delay = motor.spec.ejectionDelay;
    const ejectioncharge = motor.meta?.autoDelay ? (typeof burnout === 'object' ? { ...burnout, latest: Infinity } : burnout)
      : delay === Infinity ? 'missing' : afterDelay(burnout, delay);
    if (typeof burnout === 'object') (burnout.guaranteed ? burned : uncertainMotors).add(id);
    return { ignition, burnout, ejectioncharge } as const;
  });
  motorEvents(undefined); // Legacy flat trees have no owning stage.

  for (let index = stageList.length - 1; index >= 0; index--) {
    const stage = stageList[index]!;
    const local = motorEvents(stage);
    const coreIndex = serial.indexOf(stage);
    const upper = stage.type === 'parallelstage'
      ? ancestorsOf(tree, stage.id ?? '').find(node => node.type === 'stage' || node.type === 'parallelstage')
      : serial[coreIndex - 1];
    if (!upper) continue;

    const previous = stageList[index - 1];
    const trigger = stage.type === 'parallelstage' ? 'never' : stage['separationEvent'] ?? 'ejection';
    const delay = num(stage, 'separationDelay', stage['separationDelay'] === undefined ? 0 : NaN);
    const raw: IgnitionSources = {
      burnout: earliestEvent(local.map(event => event.burnout)),
      ejectioncharge: earliestEvent(local.map(event => event.ejectioncharge)),
    };
    const existing = signals.get(upper);
    const withLocalSources: IgnitionSources = {
      burnout: earliestEvent([existing?.burnout ?? 'missing', raw.burnout]),
      ejectioncharge: earliestEvent([existing?.ejectioncharge ?? 'missing', raw.ejectioncharge]),
    };
    const priorMounts = previous?.id ? mounts.get(previous.id) ?? [] : [];
    // Preview the next stage with this stage still attached. Its own earliest
    // ignition can queue this cut. The signals stored below then obey the cut.
    const upperIgnitions = trigger === 'upperignition' ? priorMounts.map(([, motor]) => ({
      event: ignitionEvent(previous, motor),
      time: ignitionTime(previous, motor, previous === upper ? withLocalSources : previous && signals.get(previous)),
      independent: ignitionTime(previous, motor, previous && signals.get(previous)),
    })) : [];
    const separationCandidates: EventTime[] = trigger === 'launch' ? [fixedEvent(0)]
      : trigger === 'ignition' ? local.map(event => event.ignition)
      : trigger === 'burnout' ? local.map(event => event.burnout)
      : trigger === 'ejection' ? local.map(event => event.ejectioncharge)
      : trigger === 'upperignition' ? upperIgnitions.map(event => event.time)
      : trigger === 'never' ? [] : [possibleEvent()];
    const cut = afterDelay(earliestEvent(separationCandidates), delay);
    const flightTrigger = trigger === 'altitudeascending' || trigger === 'altitudedescending' || trigger === 'apogee';
    if (cut === 'cut-off') {
      stayingAttached.set(stage, 'a lower stage separates before the signal needed for separation can reach its motor');
    } else if (typeof cut === 'object' && !cut.guaranteed && !flightTrigger) {
      stayingAttached.set(stage, 'the time of its separation trigger cannot be determined');
    } else if (trigger !== 'never' && cut === 'missing') {
      if (trigger === 'upperignition' && previous?.type === 'parallelstage') {
        stayingAttached.set(stage, 'the strap-on that triggers its separation has no motor that can ignite');
      } else {
        unavailable = `the ${noteField(nameOr(stage, 'booster'))} ${noteField(String(trigger))} separation cannot fire with these motors; the attached stack needs a recovery weight`;
      }
    }

    const reached = (time: EventTime): EventTime => {
      if (typeof time === 'string' || typeof cut === 'string' || time.latest < cut.earliest) return time;
      return time.earliest >= cut.latest ? 'cut-off' : possibleEvent(time.earliest);
    };
    const reachedFromStage = (source: keyof IgnitionSources): EventTime => {
      const first = raw[source];
      if (typeof first === 'string' || typeof cut === 'string') return first;
      // The first local signal arrives before a cut it causes, even at zero
      // delay. The first burnout also precedes the first charge from these motors.
      if (delay >= 0) {
        if (trigger === 'ejection' || trigger === 'burnout' && source === 'burnout') return first;
        if (trigger === 'upperignition' && previous === upper) {
          const independentCut = afterDelay(earliestEvent(upperIgnitions.map(event =>
            event.event === source ? event.independent : event.time)), delay);
          if (typeof independentCut === 'string' || first.latest < independentCut.earliest) return first;
        }
      }
      // One overlapping candidate must not mask another that is sure to arrive.
      return earliestEvent(local.map(event => reached(event[source])));
    };
    signals.set(upper, {
      burnout: earliestEvent([existing?.burnout ?? 'missing', reachedFromStage('burnout')]),
      ejectioncharge: earliestEvent([existing?.ejectioncharge ?? 'missing', reachedFromStage('ejectioncharge')]),
    });
  }
  return { burned, stayingAttached, uncertainMotors, unavailable };
}

/**
 * A recovery weight for every object that comes down under its own canopy.
 *
 * Nothing separates (single stage, or every booster set to `never`): the whole
 * rocket lands as one object and the exact answer is pad weight less what
 * burned — the same arithmetic this file has always used for a single stage,
 * now reached by the case that describes it rather than by counting stage
 * nodes. That is the fix for the `never` case: counting nodes subtracted every
 * booster's mass from a rocket that never dropped one, reporting a weight
 * LIGHTER than what comes down, which is the direction that undersizes a
 * canopy.
 *
 * Something separates: the sustainer's group is `massEmpty − Σ(sectionMass of
 * every stage that leaves)` plus its own motors' burnout mass — bit-for-bit
 * what shipped — and every other group is `Σ(its own sectionMass)` plus its
 * own motors' burnout mass, because a booster separates carrying its spent
 * casing.
 *
 * Separating strap-on boosters (`parallelstage`) are refused rather than
 * guessed: they live INSIDE the sustainer stage's subtree, so no stage-level
 * mass can separate them out, and their instanceCount is counted once by
 * `sectionMass` and N times by `massEmpty`. A strap-on set to separate NEVER is
 * not refused: it comes down bolted on, so it is structure like a pod set and
 * the arithmetic below already weighs it — measured through the kernel, a ring
 * of two such strap-ons with a C6 in each (and one in the core) lands at
 * 149.5 g, which is what this returns. It used to be refused with "strap-on
 * boosters separate", which was false for it (audit 2026-09-22).
 *
 * "Like a pod set" includes a pod set's one limit: on a BOOSTER stage of a
 * design that separates, either kind is counted once by `sectionMass`, so that
 * booster's group is unavailable rather than weighed light, and the sustainer
 * is summed from its own stages instead of subtracted from `massEmpty` —
 * unavailable too if it holds one of its own (`holdsInstanced`).
 */
export function recoveryMassByStage(input: RecoveryMassInput): RecoveryByStage {
  const { tree, info, motors, sectionMass } = input;
  const flightEvents = input.flightEvents;
  if (motors.length === 0) return { state: 'no-motor' };
  if (!Number.isFinite(info.mass) || !Number.isFinite(info.massEmpty)) {
    return { state: 'unavailable', reason: 'the design has no mass yet' };
  }
  if (hasSeparatingParallelStage(tree)) {
    // A strap-on set to Never stays bolted on and is weighed with its core.
    return {
      state: 'unavailable',
      reason: 'strap-on boosters separate — the app cannot yet say what stays with the sustainer',
    };
  }
  const serial = tree.components.filter(isNonemptySerialStage);
  // The kernel asks the ADJACENT stage for a burnout or a charge, also when that stage has no parts: nothing
  // passes an empty stage in the middle, so what comes down together is known only after a flight.
  const kernelStages = stages(tree);
  if (!flightEvents && serial.length > 1
      && kernelStages.indexOf(serial.at(-1)!) - kernelStages.indexOf(serial[0]!) !== serial.length - 1) {
    return { state: 'unavailable', reason: 'a stage without parts lies between two other stages; remove it, or fly the design once' };
  }
  const timeline = flightEvents ? undefined : recoveryTimeline(tree, serial, motors);
  const unburned = (id: string): boolean => flightEvents
    ? !flightEvents.some((e) => e.type === 'BURNOUT' && (e.motorMountId ?? e.sourceId) === id)
    : !timeline?.burned.has(id);
  /**
   * Seconds a motor had burned when its object landed, if it was still burning
   * then (`completedRecoveryEvents`). Dec21:S7b-b12: saved runs without a
   * positive finite elapsed burn read as burned out.
   */
  const burningAtLanding = (id: string): number | undefined => {
    const s = flightEvents?.find((e) => e.type === 'BURNOUT' && (e.motorMountId ?? e.sourceId) === id)
      ?.burningAtLandingS;
    return s !== undefined && Number.isFinite(s) && s > 0 ? s : undefined;
  };
  if (timeline?.unavailable) return { state: 'unavailable', reason: timeline.unavailable };
  const stayingAttached = timeline?.stayingAttached ?? new Map<ComponentNode, string>();

  const configuredSeparations = serial.slice(1).filter(separatesFromStackAbove);
  const assumptions = configuredSeparations.map((s) => {
    const attachedReason = stayingAttached.get(s);
    if (attachedReason) {
      return `${noteField(nameOr(s, 'Booster'))} staying attached because ${attachedReason}`;
    }
    const trigger = s['separationEvent'];
    return trigger === 'altitudeascending' || trigger === 'altitudedescending'
      ? `${noteField(nameOr(s, 'Booster'))} separation at ${noticeQuantity('altitude', num(s, 'separationAltitude', 200), input.distanceUnit ?? 'm')} above the pad (${trigger === 'altitudeascending' ? 'ascending' : 'descending'})`
      : `${noteField(nameOr(s, 'Booster'))} separation on its configured trigger and delay`;
  });
  const estimate = !flightEvents && configuredSeparations.length > 0;
  const note = configuredSeparations.length === 0 ? undefined : flightEvents
    ? 'Uses the separations and motor burnouts recorded in the matching flight.'
    : `Estimate assuming ${assumptions.join('; ')} and ignition as configured. `
      + (configuredSeparations.length > stayingAttached.size ? 'If stages stay attached, the canopy must carry the larger stack. ' : '')
      + 'Launch to confirm.';
  // Disclose only motors retained by this group. Flight evidence can also show
  // a partial burn at landing, which is weighed from the motor's curve.
  const finishGroup = (mass: number, multiStage: boolean, stageIdx?: ReadonlySet<number>): RecoveryMass => {
    const retained = (id: string) => !stageIdx || stageIdx.has(stageIndexOf(tree, id));
    const loadedWithoutBurnout = motors.some(([id]) => retained(id) && unburned(id));
    const burning = motors.some(([id]) => retained(id) && burningAtLanding(id) !== undefined);
    const assumesDelayedBurnout = !flightEvents && motors.some(([id, motor]) =>
      retained(id) && timeline?.burned.has(id) && (motor.ignition?.delay ?? 0) > 0);
    const groupNote = [note,
      assumesDelayedBurnout && 'This estimate assumes that each retained motor’s scheduled burnout after an ignition delay happens before landing.',
      loadedWithoutBurnout && (flightEvents
        ? 'The app counts each retained motor that did not light before landing at its full loaded mass.'
        : 'The estimate counts retained motors without a reachable burnout at full loaded mass.'),
      motors.some(([id]) => retained(id) && timeline?.uncertainMotors.has(id))
        && 'When event timing cannot be determined, the estimate treats that source as out of reach.',
      burning && 'A retained motor still burning at landing is counted at its mass on landing, read from its curve.',
    ].filter(Boolean).join(' ') || undefined;
    const result = finish(mass, info, multiStage, groupNote, estimate || assumesDelayedBurnout);
    return result.state === 'ok' && (loadedWithoutBurnout || burning)
      ? { ...result, ...(loadedWithoutBurnout ? { loadedWithoutBurnout: true } : {}),
        ...(burning ? { burningAtLanding: true } : {}) }
      : result;
  };
  /**
   * Motors the kernel flies on this mount: its cluster count times every
   * enclosing pod set's and strap-on's instance count (`mountMotorCount`) —
   * the multiplicity `info.mass` carries. The cluster alone under-subtracted a
   * motor inside a ring of never-separating strap-ons, the case the refusal
   * above now lets through: measured, a two-instance ring read 161.5 g where
   * the flight lands at 149.5 g (audit 2026-09-22; the same count row 351
   * names for pod sets).
   */
  const countAt = (mountId: string): number => mountMotorCount(tree, mountId);

  const groups = recoveryGroups(tree, flightEvents, new Set(stayingAttached.keys()));
  const label = (g: ComponentNode[]): Pick<StageRecovery, 'stageIds' | 'stageNames'> => ({
    stageIds: g.map((s) => s.id ?? ''),
    stageNames: g.map((s) => nameOr(s, `Stage ${stages(tree).indexOf(s) + 1}`)),
  });

  if (groups.length <= 1) {
    // Nothing separates: everything on the pad, less what burned.
    let mass = info.mass;
    for (const [mountId, mm] of motors) {
      if (unburned(mountId)) continue;
      const burning = burningAtLanding(mountId);
      const left = burning === undefined ? null : motorMassAt(mm.spec, burning);
      const loaded = motorLoadedMass(mm.spec);
      mass -= (left !== null && loaded !== null ? loaded - left : motorPropellantMass(mm.spec)) * countAt(mountId);
    }
    // Cannot come down lighter than the bare structure. This is the guard for
    // a motor the kernel REFUSED (see App's motorFailures): the mass we are
    // subtracting propellant from would then never have included that motor,
    // and the answer would come out below the dry rocket — light, which is the
    // direction that undersizes a canopy.
    if (mass < info.massEmpty - 1e-9) {
      return { state: 'unavailable', reason: 'a loaded motor’s mass is not in the design' };
    }
    const only = groups[0] ?? [];
    return {
      state: 'ok',
      groups: [{ ...label(only), isSustainer: true, mass: finishGroup(mass, false) }],
    };
  }

  /**
   * Burnout mass of every motor mounted inside this group of stages — its
   * LOADED mass for a motor that stays unburned. `null` when
   * one of them publishes no mass column — "cannot answer" rather than a
   * guessed zero, because zero understates and understating is the unsafe
   * direction.
   */
  const burnoutIn = (stageIdx: ReadonlySet<number>): number | null => {
    let sum = 0;
    for (const [mountId, mm] of motors) {
      if (!stageIdx.has(stageIndexOf(tree, mountId))) continue;
      const burning = burningAtLanding(mountId);
      const burnout = unburned(mountId) ? motorLoadedMass(mm.spec)
        : burning !== undefined ? motorMassAt(mm.spec, burning) : motorBurnoutMass(mm.spec);
      if (burnout === null) return null;
      sum += burnout * countAt(mountId);
    }
    return sum;
  };

  /** Flat stage index of every stage node, so mounts can be attributed. */
  const indexOfStage = new Map<ComponentNode, number>();
  stages(tree).forEach((s, i) => indexOfStage.set(s, i));

  /**
   * A booster group holding a pod set or a never-separating strap-on ring has
   * a `sectionMass` that counts the ring once where the kernel flies every
   * instance — measured, two pods on a booster read it 11 % light (the unsafe
   * direction for ITS canopy) and the sustainer 15 % heavy (audit 2026-09-22
   * review). Such a group is not weighed.
   */
  const instancedGroup = groups.map((g, gi) => gi > 0 && holdsInstanced(g));
  const boosterInstanced = instancedGroup.some(Boolean);

  const out: StageRecovery[] = [];
  for (let gi = 0; gi < groups.length; gi++) {
    const group = groups[gi]!;
    const isSustainer = gi === 0;
    const idx = new Set(group.map((s) => indexOfStage.get(s) ?? -1));

    if (instancedGroup[gi] || (isSustainer && boosterInstanced && holdsInstanced(group))) {
      out.push({
        ...label(group),
        isSustainer,
        mass: {
          state: 'unavailable',
          reason: isSustainer
            ? 'pod sets or strap-ons ride on both this stage and a booster — the app cannot yet weigh them per pod'
            : 'a pod set or strap-on on this stage is counted once, not per pod — the app cannot yet weigh it',
        },
      });
      continue;
    }

    // The sustainer is derived by SUBTRACTING what leaves rather than by
    // summing its own sections — see the header note on instanced pods: that
    // keeps its own pods right. Every other group is summed, which is the only
    // thing available for it — and so is the sustainer when a booster holds a
    // ring, since subtracting that booster's once-counted ring would leave the
    // extra instances on the sustainer (it holds none of its own, or the branch
    // above has already refused it).
    const subtract = isSustainer && !boosterInstanced;
    let dry = subtract ? info.massEmpty : 0;
    let dryKnown = true;
    const contributing = subtract
      ? groups.slice(1).flat()
      : group;
    for (const stage of contributing) {
      const sm = stage.id ? sectionMass(stage.id) : null;
      if (sm === null || !Number.isFinite(sm)) { dryKnown = false; break; }
      dry += subtract ? -sm : sm;
    }
    if (!dryKnown) {
      out.push({
        ...label(group),
        isSustainer,
        mass: {
          state: 'unavailable',
          reason: subtract
            ? 'the booster stages’ masses are unavailable'
            : 'this stage’s mass is unavailable',
        },
      });
      continue;
    }

    const burnout = burnoutIn(idx);
    if (burnout === null) {
      out.push({
        ...label(group),
        isSustainer,
        mass: {
          state: 'unavailable',
          reason: isSustainer
            ? 'the sustainer motor carries no mass curve'
            : 'this stage’s motor carries no mass curve',
        },
      });
      continue;
    }

    out.push({ ...label(group), isSustainer, mass: finishGroup(dry + burnout, true, idx) });
  }
  return { state: 'ok', groups: out };
}

/**
 * The number to show beside "Mass (loaded)": the SUSTAINER's — the object the
 * rest of the app is describing when it says "the rocket".
 *
 * A thin read of `recoveryMassByStage` so the tile and the per-stage readout
 * can never disagree about the same rocket.
 */
export function recoveryMass(input: RecoveryMassInput): RecoveryMass {
  const byStage = recoveryMassByStage(input);
  if (byStage.state !== 'ok') return byStage;
  const sustainer = byStage.groups.find((g) => g.isSustainer);
  return sustainer
    ? sustainer.mass
    : { state: 'unavailable', reason: 'the design has no sustainer stage' };
}

/**
 * Last gate. A recovery weight that is not a positive number, or that exceeds
 * the pad weight, is arithmetic that has gone wrong somewhere upstream — show
 * nothing rather than a figure a user would size hardware against.
 */
function finish(
  mass: number, info: Pick<StaticInfo, 'mass'>, multiStage: boolean, note?: string, estimate = false,
): RecoveryMass {
  if (!Number.isFinite(mass) || mass <= 0 || mass > info.mass + 1e-9) {
    return { state: 'unavailable', reason: 'the masses in this design do not add up' };
  }
  return { state: 'ok', mass, multiStage, ...(note ? { note } : {}), ...(estimate ? { estimate: true } : {}) };
}

/**
 * The tooltip the tile carries, so the "why is this lighter than my pad
 * weight" question is answered in place rather than on the forum.
 */
export function recoveryMassTitle(r: RecoveryMass): string {
  switch (r.state) {
    case 'no-motor':
      return 'Load a motor — recovery weight is the dry rocket plus the spent motor casing, '
        + 'so it cannot be known until the motor is chosen.';
    case 'unavailable':
      return `Recovery weight is unavailable: ${r.reason}.`;
    default: {
      // `multiStage` now means "something separates", not "there is more than
      // one stage node" — a booster set to Never comes down attached, and the
      // single-object wording is the true one for it.
      const guidance = r.multiStage
        ? 'What comes down under the SUSTAINER’s recovery device: its dry mass plus its own '
          + (r.loadedWithoutBurnout || r.burningAtLanding ? 'retained motors. ' : 'motor casing at burnout. ')
          + 'Every stage that separates comes down under its own chute '
          + 'and has its own weight — size those separately. Size this chute on this figure, '
          + 'not on pad weight.'
        : 'What comes down under the recovery device: the dry rocket plus '
          + (r.loadedWithoutBurnout || r.burningAtLanding ? 'its retained motors. '
            : 'the spent motor casing (the propellant is gone by apogee). ')
          + 'Size the chute on this, not on pad weight.';
      return r.note ? `${guidance} ${r.note}` : guidance;
    }
  }
}
import { noteField } from './noteField.js';
