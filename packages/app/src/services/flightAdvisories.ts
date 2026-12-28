import type { NoteType } from './noteTypes.js';
import { noteField } from './noteField.js';
import type { ComponentNode, FlightEvent, FlightResult, FlightSeries, RocketTree } from '@online-openrocket/engine';
import { boosterBranches } from '@online-openrocket/engine';
import type { MountMotor } from '../model/design.js';
import { normalizeFlightAdvisories, type FlightAdvisories } from '../prefs/flightAdvisories.js';
import { INITIAL_UNITS, noticeEqual, noticeComparison, noticeQuantity, type UnitSelection } from '../prefs/units.js';
import { flownDeployEvent } from '../tree/deployEvent.js';
import { hasIgnitionSourceStage, ignitionChargeContext, missingIgnitionCharge, motorMounts, nameOr, stages } from '../tree/treeModel.js';
import { separationEventOrDefault } from '../tree/sanitize.js';
import type { DelayResolution } from './autoDelaySolver.js';
import { mountNamesOf } from './batchLoadout.js';
import { hasNoMotorsFiredAbort, knownIgnitionEvent, knownUnlitIgnition } from './ignitionEvent.js';
import { recordedPeak } from './flightPeak.js';

/** Read landings in branch order so a branch can inherit its parent's touchdown. */
export function branchLandings<T extends { events?: readonly FlightEvent[] }>(branches: readonly T[]) {
  const landings = new Map<T, { time: number; inherited: boolean }>();
  for (const [index, branch] of branches.entries()) {
    const ground = branch.events?.find(e => e.type === 'GROUND_HIT')?.time;
    if (ground !== undefined) {
      landings.set(branch, { time: ground, inherited: false });
      continue;
    }
    const split = branch.events?.find(e => e.type === 'STAGE_SEPARATION');
    if (!split) continue;
    // The birth separation is on the parent and child. The child inherits
    // landed=true, but the source-less GROUND_HIT event is not copied.
    const parents = branches.slice(0, index).filter(parent => parent.events?.some(e =>
      e.type === 'STAGE_SEPARATION' && e.time === split.time
      && (split.sourceId !== undefined ? e.sourceId === split.sourceId
        : split.source !== undefined && e.source === split.source)));
    if (parents.length > 0 && parents.every(parent => {
      const time = landings.get(parent)?.time;
      return time !== undefined && time <= split.time;
    })) {
      // Dec21:S7a-b7: the child can also copy events between touchdown and separation.
      landings.set(branch, { time: Math.max(...parents.map(parent => landings.get(parent)!.time)), inherited: true });
    }
  }
  return landings;
}

/** An abort after touchdown cannot invalidate the completed flight. */
export function abortBeforeLanding(events: readonly FlightEvent[],
  landing = events.find(event => event.type === 'GROUND_HIT')?.time) {
  return events.find(event => event.type === 'SIM_ABORT' && (landing === undefined || event.time < landing));
}

// N004: NAR Model Rocket Safety Code §9 (Launch Site), NAR High Power Rocket
// Safety Code §9 (Flight Safety): no launch above 20 mph. Tripoli Unified
// Safety Code §9-3: no launch when sustained surface winds exceed 20 MPH.
// https://www.nar.org/ModelRocketSafetyCode
// https://www.nar.org/content.aspx?page_id=22&club_id=114127&module_id=669238 (the bare page_id=22 redirects to the home page)
// https://www.tripoli.org/safetycode (checked 2026-10-13)
export const SURFACE_WIND_LIMIT_MS = 20 * 0.44704;

export function groundWindAdvice(wind: number, units: UnitSelection = INITIAL_UNITS): string | null {
  if (!Number.isFinite(wind) || wind <= SURFACE_WIND_LIMIT_MS || noticeEqual(wind, SURFACE_WIND_LIMIT_MS)) return null;
  const windText = noticeQuantity('windspeed', wind, units, { digits: 3, otherDigits: 3, against: SURFACE_WIND_LIMIT_MS });
  const limitText = noticeQuantity('windspeed', SURFACE_WIND_LIMIT_MS, units,
    { digits: 3, otherDigits: 3,
      defined: { value: 20, symbol: 'mph' } });
  // N004: finite display precision must not turn an exceedance into equality.
  const measurement = !windText.startsWith('just above')
    ? `Surface wind average ${windText} exceeds ${limitText}. `
    : `Surface wind average is just above ${limitText}. `;
  return measurement
    + `NAR model and high-power codes apply that limit to launch wind; Tripoli applies this limit to sustained surface wind. `
    + 'Wind can carry the rocket outside the recovery area. Check wind at the pad, including gusts; the app does not block Launch.';
}

/** N003: mirror DeploymentConfiguration.EJECTION's assembly ownership (#2092).
 * Pods, parallel stages and axial stages have separate ejection-charge spaces. */
export function recoveryAssembly(tree: RocketTree, id: string): ComponentNode[] {
  let found: ComponentNode | undefined;
  const walk = (nodes: ComponentNode[], assembly?: ComponentNode): void => {
    for (const node of nodes) {
      const owner = ['stage', 'parallelstage', 'podset'].includes(node.type) ? node : assembly;
      if (node.id === id) found = owner;
      walk(node.children ?? [], owner);
    }
  };
  walk(tree.components);
  return found ? [found] : [];
}

export function zeroDelayRecoveryAdvice(
  tree: RocketTree, mountId: string, delay: number, autoDelay = false,
): string | null {
  if (delay !== 0 || autoDelay) return null;
  const devices: string[] = [];
  const walk = (nodes: ComponentNode[], root = false): void => {
    for (const node of nodes) {
      if (!root && ['stage', 'parallelstage', 'podset'].includes(node.type)) continue;
      if (['parachute', 'streamer'].includes(node.type) && flownDeployEvent(node['deployEvent']) === 'ejection') {
        const extra = typeof node['deployDelay'] === 'number' && Number.isFinite(node['deployDelay']) && node['deployDelay'] > 0 ? ` after another ${node['deployDelay']} s` : '';
        devices.push(`${noteField(nameOr(node, 'Recovery device'))}${extra}`);
      }
      walk(node.children ?? []);
    }
  };
  walk(recoveryAssembly(tree, mountId), true);
  return devices.length ? `This motor's zero-second delay is set to fire its ejection charge at burnout. It can trigger ${devices.join(', ')} `
    + 'if the charge and any deployment delay complete before landing or a simulation abort and that device has not already deployed. '
    + 'Recovery can open while the rocket is still moving fast, which can tear the device or damage the airframe. Check the delay and deployment settings; selection remains allowed.' : null;
}

type ChargeMotor = readonly [string, MountMotor];
type ChargeTarget = { id: string; name: string; kind: 'recovery' | 'ignition' | 'separation'; scope: string; automatic?: boolean };
type MotorSeparation = { id: string; name: string; trigger: 'ignition' | 'burnout' | 'ejection' };
type SeparationCause = 'empty' | 'unlit' | 'plugged';

const SEPARATION_TRIGGER: Record<MotorSeparation['trigger'], string> = {
  ignition: 'its own motor ignition', burnout: 'its own motor burnout', ejection: 'its own motor ejection charge',
};
const SEPARATION_CAUSE: Record<SeparationCause, string> = {
  empty: 'no motor is loaded in that stage', unlit: 'its motors never ignite', plugged: 'its motors that can ignite are plugged',
};

export function stageSeparationCause(trigger: MotorSeparation['trigger'], cause: SeparationCause): string {
  return `waits for ${SEPARATION_TRIGGER[trigger]}, but ${SEPARATION_CAUSE[cause]}.`;
}

/** Recovery uses the nearest assembly. Ignition uses the source stage's upper stage. */
function chargeDependencies(tree: RocketTree, motors: readonly ChargeMotor[], names?: Record<string, string>) {
  const core = stages(tree);
  const stageOrder = new Map<string, number>();
  const upperStages = new Map<string, string>();
  const owners = new Map<string, { stage: string; assembly: string }>();
  const targets: ChargeTarget[] = [];
  const separations: MotorSeparation[] = [];
  // Dec21:BX-2: the kernel skips stage zero and compares the charge source's
  // stage number with the separating stage's, including for parallel stages.
  const addSeparation = (node: ComponentNode, id: string) => {
    if (!node.children?.length) return;
    const trigger = separationEventOrDefault(String(node['separationEvent'] ?? ''));
    if (trigger === 'ignition' || trigger === 'burnout' || trigger === 'ejection') {
      const name = noteField(nameOr(node, 'Stage'));
      separations.push({ id, name, trigger });
      if (trigger === 'ejection') targets.push({ id, name, kind: 'separation', scope: id });
    }
  };
  const walk = (nodes: ComponentNode[], stage: string, assembly: string): void => {
    for (const node of nodes) {
      const ownerStage = node.type === 'parallelstage' && node.id ? node.id : stage;
      const ownerAssembly = node.type === 'podset' && node.id ? node.id : ownerStage === stage ? assembly : ownerStage;
      if (ownerStage !== stage) {
        stageOrder.set(ownerStage, stageOrder.size);
        upperStages.set(ownerStage, stage);
        addSeparation(node, ownerStage);
      }
      if (node.id) {
        owners.set(node.id, { stage: ownerStage, assembly: ownerAssembly });
        if ((node.type === 'parachute' || node.type === 'streamer') && flownDeployEvent(node['deployEvent']) === 'ejection') {
          targets.push({ id: node.id, name: noteField(nameOr(node, 'Recovery device')), kind: 'recovery', scope: ownerAssembly });
        }
      }
      walk(node.children ?? [], ownerStage, ownerAssembly);
    }
  };
  for (const [i, stage] of core.entries()) {
    if (!stage.id) continue;
    stageOrder.set(stage.id, stageOrder.size);
    owners.set(stage.id, { stage: stage.id, assembly: stage.id });
    if (i > 0) addSeparation(stage, stage.id);
    const upper = core[i - 1]?.id;
    if (upper) upperStages.set(stage.id, upper);
    walk(stage.children ?? [], stage.id, stage.id);
  }
  const upperCoreIds = new Set(core.slice(0, -1).map(stage => stage.id));
  names ??= mountNamesOf(motorMounts(tree), noteField);
  for (const [id, motor] of motors) {
    const stage = owners.get(id)?.stage;
    if (!stage) continue;
    const ignition = knownIgnitionEvent(motor.ignition.event);
    if (ignition === 'ejectioncharge' || (ignition === 'automatic' && upperCoreIds.has(stage))) {
      targets.push({ id, name: Object.hasOwn(names, id) ? names[id]! : 'Motor mount',
        kind: 'ignition', scope: stage, automatic: ignition === 'automatic' });
    }
  }
  const sourceScope = (id: string, kind: ChargeTarget['kind']): string | undefined => {
    const owner = owners.get(id);
    if (kind === 'recovery') return owner?.assembly;
    return kind === 'separation' ? owner?.stage : owner && upperStages.get(owner.stage);
  };
  return { targets, separations, sourceScope, owners, stageOrder, core };
}

export function pluggedMotorPickAdvice(tree: RocketTree, id: string, motors: readonly ChargeMotor[]): string | null {
  const { targets, sourceScope } = chargeDependencies(tree, motors);
  const affected = targets.filter(target => target.id !== id && sourceScope(id, target.kind) === target.scope);
  if (!affected.length) return null;
  const actions = affected.filter(target => target.kind !== 'separation')
    .map(target => `${target.kind === 'recovery' ? 'deploy' : 'ignite the motor in'} “${target.name}”`);
  const separation = affected.find(target => target.kind === 'separation');
  return 'This motor is plugged and has no ejection charge.'
    + (actions.length ? ` Without another charge, the rocket cannot ${actions.join(' or ')}. Check deployment and ignition settings before flying.` : '')
    + (separation ? ` “${separation.name}” will not separate by itself unless another motor in that stage fires a charge. Check the separation setting before flying.` : '');
}

/** Dec21:BX26-2. One finding for a stage whose own motor event cannot happen. */
export function missingSeparationTriggers(tree: RocketTree, motors: readonly ChargeMotor[]) {
  if (!motors.length) return [];
  return separationTriggerFailures(tree, motors, chargeDependencies(tree, motors).separations);
}

function separationTriggerFailures(tree: RocketTree, motors: readonly ChargeMotor[], separations: readonly MotorSeparation[]) {
  if (!separations.length) return [];
  const context = ignitionChargeContext(tree, motors);
  return separations.flatMap(stage => {
    const assigned = context.byStage.get(stage.id) ?? [];
    const canLight = assigned.filter(([id, motor]) => !knownUnlitIgnition(motor.ignition.event, !hasIgnitionSourceStage(tree, id))
      && !missingIgnitionCharge(tree, id, motor.ignition.event, motors, undefined, context));
    const cause: SeparationCause | undefined = !assigned.length ? 'empty' : !canLight.length ? 'unlit'
      : stage.trigger === 'ejection' && canLight.every(([, motor]) => !motor.meta.autoDelay && motor.spec.ejectionDelay === Infinity)
        ? 'plugged' : undefined;
    return cause ? [{ ...stage, cause }] : [];
  });
}

export const BURNOUT_CUTOFF = 'The lower stage separates before its motor burnout can trigger ignition.';

/** Dec21:S4a-b5. On a completed flight require evidence of the cut as well. */
export function ignitionCutOffBySeparation(tree: RocketTree, motors: readonly ChargeMotor[], events?: readonly FlightEvent[]) {
  if (!motors.some(([, motor]) => knownIgnitionEvent(motor.ignition.event) === 'burnout')) return [];
  const ignitions = new Map<string, number>();
  const separations = new Map<string, number>();
  for (const event of events ?? []) {
    if (!Number.isFinite(event.time)) continue;
    if (event.type === 'IGNITION' && event.motorMountId !== undefined && !ignitions.has(event.motorMountId)) {
      ignitions.set(event.motorMountId, event.time);
    }
    if (event.type === 'STAGE_SEPARATION' && event.sourceId !== undefined && !separations.has(event.sourceId)) {
      separations.set(event.sourceId, event.time);
    }
  }
  if (events && separations.size === 0) return [];
  const context = ignitionChargeContext(tree, motors, undefined, events ? { ignitions, separations } : undefined);
  return motors.flatMap(([id, motor]) => {
    if (knownIgnitionEvent(motor.ignition.event) !== 'burnout'
        || missingIgnitionCharge(tree, id, 'burnout', motors, undefined, context) !== 'separated') return [];
    return [id];
  });
}

export function pluggedChargeFlightAdvice(tree: RocketTree, motors: readonly ChargeMotor[],
  result: FlightResult, delayResolution?: DelayResolution, names?: Record<string, string>,
): { cause: string | null; consequences: { type: NoteType; text: string }[]; recoveryIds: string[];
  missingStageTriggers: { caution: string; danger: string }[] } | null {
  if (hasNoMotorsFiredAbort(result.events)) return null;
  const flownDelays = new Map(delayResolution?.mounts.map(m => [m.mountId, m.flownDelay]));
  const plugged = new Set(motors.filter(([id, motor]) =>
    flownDelays.has(id) ? flownDelays.get(id) === 'plugged' : !motor.meta.autoDelay && motor.spec.ejectionDelay === Infinity,
  ).map(([id]) => id));
  const { targets, separations, sourceScope, owners, stageOrder, core } = chargeDependencies(tree, motors, names);
  if (!plugged.size && !separations.length) return null;
  const stageOf = (id: string) => stageOrder.get(owners.get(id)?.stage ?? '');
  const coreRanks = core.flatMap(stage => stage.id ? [stageOrder.get(stage.id)!] : []).reverse();
  // The kernel writes each parent branch before its detached branches. Save
  // the parent's current lower boundary before splitting it at a separation.
  const endAtSeparation = new Map<number, number | undefined>();
  type ChargeEvent = 'BURNOUT' | 'EJECTION_CHARGE';
  const chargeKey = (kind: ChargeTarget['kind'], scope: string, type: ChargeEvent) => JSON.stringify([kind, scope, type]);
  const candidateEvents = new Map<string, ((target: ChargeTarget, requireTrigger: boolean) => boolean)[]>();
  const deployed = new Set<string>();
  const ignited = new Set<string>();
  const litStages = new Set<string>();
  const separated = new Set<string>();
  const unnamedSeparations = new Set<string>();
  let anyUnnamedSeparation = false;
  let firstSeparatedRank = Infinity;
  const tracks = [result, ...boosterBranches(result)];
  const landings = branchLandings(tracks);
  const branches = tracks.map((track, index) => {
    const { events } = track;
    const cuts = events.flatMap((event, i) => event.type === 'STAGE_SEPARATION'
      ? [{ event, i, stage: stageOrder.get(event.sourceId ?? '') }] : []);
    // The detached branch records its own separation first. Earlier events
    // copied from its parent do not establish a charge on the detached branch.
    const entry = index === 0 ? undefined : cuts[0];
    const exits = index === 0 ? cuts : cuts.slice(1);
    const start = index === 0 ? 0 : entry?.stage;
    const initialEnd = index === 0 ? stageOrder.size : start === undefined ? undefined : endAtSeparation.get(start);
    let end = initialEnd;
    const endBeforeEvent = events.map(event => {
      const activeEnd = end;
      if (event.type === 'STAGE_SEPARATION' && event !== entry?.event) {
        const stage = stageOrder.get(event.sourceId ?? '');
        if (stage !== undefined) endAtSeparation.set(stage, end);
        end = stage === undefined || end === undefined ? undefined : Math.min(end, stage);
      }
      return activeEnd;
    });
    const autoUsesCharge = (target: ChargeTarget, event: FlightEvent, i: number) => {
      if (!target.automatic) return true;
      const activeEnd = endBeforeEvent[i];
      if (start === undefined || activeEnd === undefined || coreRanks.length !== core.length) return false;
      const bottom = (limit: number) => coreRanks.find(stage => stage >= start && stage < limit);
      const targetStage = stageOrder.get(target.scope);
      const current = bottom(activeEnd);
      if (current === undefined || current === targetStage) return false;
      // A hypothetical charge can be processed after a separation queued at
      // the same time as burnout. Only attribute it if both orders agree.
      return event.type !== 'BURNOUT' || !exits.some(cut => cut.i > i && cut.event.time === event.time
        && (cut.stage === undefined || bottom(Math.min(activeEnd, cut.stage)) === targetStage));
    };
    const carries = (source: string, target: string, event: FlightEvent, i: number) => {
      const a = stageOf(source), b = stageOf(target);
      if (a === undefined || b === undefined || !Number.isFinite(event.time)) return false;
      if (index !== 0 && (entry?.stage === undefined || i <= entry.i || event.time < entry.event.time
        || a < entry.stage || b < entry.stage)) return false;
      // The kernel numbers stages depth-first and removes this stage and all
      // higher numbers from the continuing branch. At simultaneous burnout
      // and separation, the missing charge has no recorded queue position.
      let known = true;
      for (const cut of exits) {
        if (cut.event.time > event.time) continue;
        if (cut.event.time === event.time && cut.i > i && (event.type === 'EJECTION_CHARGE'
          || (cut.stage !== undefined && a >= cut.stage && b >= cut.stage))) continue;
        if (cut.stage === undefined) known = false;
        // Dec21:BX26-3. A hypothetical charge at burnout could be on either
        // side of a simultaneous split when the source leaves the target behind.
        else if (event.type === 'BURNOUT' && cut.event.time === event.time && a >= cut.stage && b < cut.stage) known = false;
        else if (a >= cut.stage || b >= cut.stage) return false;
      }
      return known ? true : undefined;
    };
    return { events, carries, autoUsesCharge, abort: abortBeforeLanding(events, landings.get(track)?.time) };
  });
  for (const { events, carries, autoUsesCharge, abort } of branches) {
    for (const [i, event] of events.entries()) {
      const { type, sourceId, motorMountId } = event;
      if (type === 'RECOVERY_DEVICE_DEPLOYMENT' && sourceId !== undefined) deployed.add(sourceId);
      if (type === 'IGNITION' && motorMountId !== undefined) ignited.add(motorMountId);
      const motorStage = motorMountId === undefined ? undefined : owners.get(motorMountId)?.stage;
      if (motorStage && (type === 'IGNITION' || type === 'BURNOUT')) litStages.add(motorStage);
      if (type === 'STAGE_SEPARATION') {
        if (sourceId !== undefined) separated.add(sourceId);
        if (!sourceId) {
          if (event.source) unnamedSeparations.add(noteField(event.source));
          else anyUnnamedSeparation = true;
        }
        firstSeparatedRank = Math.min(firstSeparatedRank, stageOrder.get(sourceId ?? '') ?? Infinity);
      }
      if (motorMountId === undefined || !(type === 'EJECTION_CHARGE'
        || (type === 'BURNOUT' && !abort && plugged.has(motorMountId)))) continue;
      for (const kind of ['recovery', 'separation', 'ignition'] as const) {
        const scope = sourceScope(motorMountId, kind);
        if (scope === undefined) continue;
        const key = chargeKey(kind, scope, type);
        const candidates = candidateEvents.get(key) ?? [];
        candidates.push((target, requireTrigger) => {
          const shared = carries(motorMountId, target.id, event, i);
          return requireTrigger ? shared === true && autoUsesCharge(target, event, i) : shared !== false;
        });
        candidateEvents.set(key, candidates);
      }
    }
  }
  const reachAnswers = new Map<string, boolean>();
  const reaches = (target: ChargeTarget, type: ChargeEvent, requireTrigger = true) => {
    const key = chargeKey(target.kind, target.scope, type);
    // At a given source scope, carrier ownership depends on the target's
    // stage and automatic setting. Its name and individual part ID do not enter it.
    const answerKey = JSON.stringify([key, stageOf(target.id), !!target.automatic, requireTrigger]);
    let answer = reachAnswers.get(answerKey);
    if (answer === undefined) {
      answer = candidateEvents.get(key)?.some(check => check(target, requireTrigger)) ?? false;
      reachAnswers.set(answerKey, answer);
    }
    return answer;
  };
  // "It stayed attached" is only known once the whole flight is in: a recording that stops early can still have a
  // charge to come, and a stage dropped above this one takes it along (the kernel cuts every higher stage number).
  const landed = result.events.some(event => event.type === 'GROUND_HIT');
  const recordedSeparation = (target: { id: string; name: string }) => separated.has(target.id)
    || anyUnnamedSeparation || unnamedSeparations.has(target.name);
  const stayedAttached = (target: { id: string; name: string }) => landed && firstSeparatedRank >= stageOrder.get(target.id)!
    && !recordedSeparation(target);
  const affected = targets.filter(target => {
    const missed = target.kind === 'separation' ? stayedAttached(target)
      : target.kind === 'recovery' ? !deployed.has(target.id) : !ignited.has(target.id);
    // The missed action is observed, so it is reported whenever a plugged burnout could have been its trigger (a branch
    // known to exclude the target never counts). Naming the plug as the cause needs affirmative ownership, below.
    return missed && reaches(target, 'BURNOUT', false) && !reaches(target, 'EJECTION_CHARGE');
  });
  const missingStageTriggers = separations.length && landed && !branches[0]?.abort
    ? separationTriggerFailures(tree, motors, separations).flatMap(stage => {
      // A recorded ignition (or evidence of a burn) takes precedence over the static prediction.
      if (stage.cause === 'plugged' || litStages.has(stage.id) || !stayedAttached(stage)) return [];
      return [{ caution: `“${stage.name}” ${stageSeparationCause(stage.trigger, stage.cause)} Check the separation setting.`,
        danger: `“${stage.name}” did not separate. It remained attached, adding weight and drag.` }];
    }) : [];
  if (!affected.length && !missingStageTriggers.length) return null;
  const attributed = affected.filter(target => reaches(target, 'BURNOUT'));
  return {
    cause: attributed.length ? `Plugged motors produced no ejection charge for ${attributed.map(target => `“${target.name}”`).join(', ')}.` : null,
    consequences: affected.map(target => target.kind === 'recovery'
      ? { type: 'plugged-recovery-consequence', text: `“${target.name}” did not deploy. The rocket can descend too fast.` }
      : target.kind === 'ignition'
        ? { type: 'plugged-ignition-consequence', text: `The motor in “${target.name}” did not ignite. The rocket carried that motor unburned.` }
        : { type: 'plugged-separation-consequence', text: `“${target.name}” did not separate. It remained attached, adding weight and drag.` }),
    // The devices reported as not deployed: the report's generic "did not open in flight" caution skips them,
    // so one missed device is not reported twice (v0.227 corpus check: 38-54 2-stage.ork, goblin-256.ork).
    recoveryIds: affected.flatMap(target => target.kind === 'recovery' ? [target.id] : []),
    missingStageTriggers,
  };
}

/** N007: kernel Mach is air-relative. Vs is local sound speed from the flown
 * atmosphere. Ground-relative maxVelocity cannot measure this limit in wind. */
export function peakAirspeed(series: Pick<FlightSeries, 'time' | 'mach'> & Record<string, (number | null)[] | undefined>): {
  value: number | null; complete: boolean;
} {
  let value: number | null = null;
  let complete = (series.time?.length ?? 0) > 0;
  for (let i = 0; i < (series.time?.length ?? 0); i++) {
    const mach = series.mach?.[i], sound = series['Vs']?.[i];
    if (typeof mach !== 'number' || !Number.isFinite(mach) || mach < 0
      || typeof sound !== 'number' || !Number.isFinite(sound) || sound <= 0) { complete = false; continue; }
    const speed = mach * sound;
    if (Number.isFinite(speed)) value = Math.max(value ?? 0, speed);
    else complete = false;
  }
  return { value, complete };
}

/** N007/N010: compare recorded evidence; limits never reach simulation options.
 * Reaching an arming height does not establish that hardware actually armed. */
export function flightLimitAdvice(result: FlightResult, rawLimits: FlightAdvisories | undefined,
  configuration: string, tree?: RocketTree, units: UnitSelection = INITIAL_UNITS): { type: NoteType; text: string; level: 'info' | 'caution' }[] {
  const limits = normalizeFlightAdvisories(rawLimits, { recorded: true });
  if (!limits) return [];
  const notes: { type: NoteType; text: string; level: 'info' | 'caution' }[] = [];
  const quantity = (kind: 'velocity' | 'altitude', si: number, digits = 3, parenthesized = false): string => {
    return noticeQuantity(kind, si, units, { digits: 3, otherDigits: digits, parenthesized, grouped: true });
  };
  const comparison = (kind: 'velocity' | 'altitude', actual: number, limit: number) => {
    const [actualText, limitText] = noticeComparison(kind, actual, limit, units, {
      digits: 3, otherDigits: 1, grouped: true,
    });
    return { actual: actualText, limit: limitText, digits: 1, indistinguishable: actualText.startsWith('just ') };
  };
  const nodes: ComponentNode[] = [];
  const walk = (parts: ComponentNode[]): void => {
    for (const part of parts) { nodes.push(part); walk(part.children ?? []); }
  };
  walk(tree?.components ?? []);
  const peak = (values: (number | null)[] | undefined): number | null => {
    const valid = (values ?? []).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    return valid.length ? valid.reduce((max, v) => Math.max(max, v)) : null;
  };
  const flights = [{ name: 'Flight', series: result.series, events: result.events, split: undefined,
    mach: result.summary.maxMachNumber },
  ...boosterBranches(result).map(b => ({ name: b.name, series: b.series, events: b.events,
    split: b.events.find(e => e.type === 'STAGE_SEPARATION'), mach: peak(b.series.mach) }))];
  const landings = branchLandings(flights);
  for (const [index, flight] of flights.entries()) {
    const context = `${noteField(configuration)} — ${noteField(flight.name)}`;
    if (limits.maxAirspeedMs !== undefined) {
      const peak = peakAirspeed(flight.series);
      if (peak.value !== null && peak.value > limits.maxAirspeedMs && !noticeEqual(peak.value, limits.maxAirspeedMs)) {
        const pair = comparison('velocity', peak.value, limits.maxAirspeedMs);
        const measurement = pair.indistinguishable ? 'is just above' : `${pair.actual} exceeded`;
        notes.push({ type: 'airspeed-limit-exceeded', text: `${context}: recorded airspeed ${measurement} your maximum of ${pair.limit}. This is your limit, not a structural rating.`, level: 'caution' });
      } else if (!peak.complete) {
        notes.push({ type: 'airspeed-limit-unavailable', text: `${context}: the app cannot check your airspeed limit of ${quantity('velocity', limits.maxAirspeedMs)} because airspeed telemetry is incomplete. Ground speed is not a substitute.`, level: 'info' });
      }
    }
    if (limits.maxMach !== undefined) {
      if (typeof flight.mach === 'number' && Number.isFinite(flight.mach) && flight.mach > limits.maxMach) {
        const recorded = flight.mach.toFixed(3);
        const measurement = Number(recorded) <= limits.maxMach ? 'is just above' : `${recorded} exceeded`;
        notes.push({ type: 'mach-limit-exceeded', text: `${context}: maximum Mach ${measurement} your maximum of Mach ${limits.maxMach}. This is your limit, not a structural rating.`, level: 'caution' });
      } else if (!Number.isFinite(flight.mach)) {
        notes.push({ type: 'mach-limit-unavailable', text: `${context}: the app cannot check your Mach limit because the maximum Mach is unavailable.`, level: 'info' });
      }
    }
    if (limits.armingAltitudeM === undefined) continue;
    const height = limits.armingAltitudeM;
    const band = limits.armingCautionBandM ?? 0;
    const check = (kind: 'apogee' | 'deployment', label: string, altitude: number | null, unavailable = 'AGL altitude is unavailable'): void => {
      if (altitude === null || !Number.isFinite(altitude)) {
        notes.push({ type: `arming-${kind}-unavailable`, text: `${context}: the app cannot check ${label} against your electronics arming altitude; ${unavailable}.`, level: 'info' });
      } else if (altitude <= height + band || noticeEqual(altitude, height + band)) {
        const below = altitude < height && !noticeEqual(altitude, height);
        const pair = noticeEqual(altitude, height) ? null : comparison('altitude', altitude, height);
        const measurement = !pair ? 'is at your arming altitude, within your arming caution band' : pair.indistinguishable ? `is just ${below ? 'below' : 'above'} your arming altitude`
          : `at ${pair?.actual ?? quantity('altitude', altitude)} AGL is ${below ? 'below your arming altitude' : 'within your arming caution band'}`;
        notes.push({ type: `arming-${kind}-low`, text: `${context}: ${label} ${measurement} (arming ${quantity('altitude', height, pair?.digits ?? 3, true)} AGL, band ${quantity('altitude', band, 3, true)}). `
          + 'If recovery depends on these electronics, they may not be armed when needed and recovery may fail. This comparison does not prove the electronics armed.', level: 'caution' });
      }
    };
    const landing = landings.get(flight);
    const groundTime = landing?.time;
    const since = flight.split?.time ?? -Infinity;
    const aborted = abortBeforeLanding(flight.events, groundTime);
    const apogee = recordedPeak(flight, since, groundTime !== undefined);
    const recordedApogee = flight.events.some(e => e.type === 'APOGEE');
    const completedBooster = !!flight.split && !!landing && !landing.inherited;
    // N010: an incomplete flight cannot establish its final maximum, even
    // when finite AGL samples and an apogee event were recorded before abort.
    if (aborted) check('apogee', 'Apogee', null, 'the simulation aborted, so the final flight maximum is not established');
    else if (apogee.stillClimbing && recordedApogee) {
      check('apogee', 'Apogee', null, 'the recording ended while the rocket was still climbing. Check Maximum flight time and fly again');
    } else if (!recordedApogee && !completedBooster) {
      check('apogee', 'Apogee', null, 'no apogee event was recorded, so the flight maximum is not established');
    } else {
      // Electronics in a booster rode up with the stack: what can arm them is the highest the stage has been, attached or not (branchReach).
      check('apogee', 'Apogee', index === 0 ? result.summary.maxAltitude : peak(flight.series.altitude));
    }
    for (const event of flight.events.filter(e => e.type === 'RECOVERY_DEVICE_DEPLOYMENT' && e.time >= since
      && (groundTime === undefined || e.time < groundTime))) {
      const matches = nodes.filter(n => ['parachute', 'streamer'].includes(n.type)
        && (event.sourceId ? n.id === event.sourceId : n.name === event.source));
      // Duplicate names and unknown ownership cannot establish electronics.
      if (matches.length !== 1 || ['ejection', 'never'].includes(flownDeployEvent(matches[0]!['deployEvent']))) continue;
      const i = flight.series.time?.findIndex(t => t === event.time) ?? -1;
      let altitude: number | null = i >= 0 ? flight.series.altitude?.[i] ?? null : null;
      if (i < 0) {
        const hi = flight.series.time?.findIndex(t => t !== null && t > event.time) ?? -1;
        if (hi > 0) {
          const t0 = flight.series.time[hi - 1], t1 = flight.series.time[hi];
          const h0 = flight.series.altitude?.[hi - 1], h1 = flight.series.altitude?.[hi];
          if (typeof t0 === 'number' && typeof t1 === 'number' && t0 >= since && t1 > t0
            && typeof h0 === 'number' && typeof h1 === 'number' && Number.isFinite(h0) && Number.isFinite(h1)) {
            altitude = h0 + (h1 - h0) * (event.time - t0) / (t1 - t0);
          }
        }
      }
      check('deployment', `${noteField(nameOr(matches[0]!, 'Recovery device'))} deployment`, altitude);
    }
  }
  return notes;
}
