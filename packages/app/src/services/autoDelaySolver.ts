import type { FlightResult, RocketTree } from '@online-openrocket/engine';
import { noteField } from './noteField.js';
import { throwIfAborted } from './abortSignal.js';
import type { FlightOverrides, MountMotor } from '../model/design.js';
import { motorIdentity } from './hardwareMass.js';
import { knownUnlitIgnition } from './ignitionEvent.js';
import { hasIgnitionSourceStage, ignitionChargeContext, missingIgnitionCharge, type MissingCharge } from '../tree/treeModel.js';
import { delayConstraint, delayOptions, delayPolicy, fixedPluggedOnly, isCustomMotorDelay, recommendedMotorDelay, type DelayConstraint, type DelayPolicyMotor } from './motorDelayPolicy.js';
import { stableJson } from './dirtyState.js';
import { mountedDelayEntry } from './motorLabels.js';
import { flownMotorLabel, type MotorDbEntry } from './motorDb.js';

export const DELAY_POLICY = 'carrier-ballistic-v1';
const FRACTIONAL_DELAY_POLICY = 'carrier-ballistic-v2';
const CATALOGUE_DELAY_POLICY = 'carrier-ballistic-v3';
export const LATE_BURNOUT_CAUTION = "Burnout comes after this branch's ballistic apogee, so 0 s — the earliest possible charge — is used.";
export type StoredDelay = number | 'plugged';
export const storeDelay = (n: number): StoredDelay => n === Infinity ? 'plugged' : n;
export const readDelay = (n: StoredDelay): number => n === 'plugged' ? Infinity : n;

export interface DelayMount {
  mountId: string;
  mountName: string;
  motorIdentity: string;
  mode: 'auto' | 'manual' | 'plugged';
  delay: number;
  constraint?: DelayConstraint;
  entry?: DelayPolicyMotor;
  adviseFixed?: boolean;
  /** An eligible stored Auto selection superseded by a plugged-only policy. */
  legacyAuto?: true;
  /** v0.290 checked the source stage's existence but did not check for a charge. */
  autoBeforeChargeCheck?: true;
}
export interface MountDelayRecord extends Omit<DelayMount, 'delay' | 'entry' | 'adviseFixed' | 'legacyAuto' | 'autoBeforeChargeCheck'> {
  mountPath?: string;
  group?: number;
  motorId?: string;
  count?: number;
  flownDelay: StoredDelay;
  rawOptimum: number | null;
  recommendedDelay: number | null;
  recommendedName?: string;
  customDelay?: true;
  pluggedOnly?: true;
  burnoutTime: number | null;
  apogeeTime: number | null;
  branchId: string | null;
  branchName: string | null;
  status: 'resolved' | 'fixed';
  caution?: string;
  /** Hypothetical charge on a sold-plugged Auto motor, on Launch or Batch. */
  exception?: 'plugged-on-charge';
}
export interface DelayResolution {
  policy: typeof DELAY_POLICY | typeof FRACTIONAL_DELAY_POLICY | typeof CATALOGUE_DELAY_POLICY;
  mounts: MountDelayRecord[];
  probes: number;
  elapsedMs: number;
}

export interface MountDelayContext {
  tree: RocketTree;
  mountId: string;
  ignitionEvent?: MountMotor['ignition']['event'];
  missingCharge?: MissingCharge;
}

/** Provisional delay and Auto eligibility used by flight and file export. */
export function mountedDelaySelection(mm: MountMotor, context?: MountDelayContext, overrideEntry?: DelayPolicyMotor) {
  const entry = overrideEntry ?? (mm.meta && mm.spec ? mountedDelayEntry(mm) : undefined);
  const policy = entry && delayPolicy(entry);
  const constraint = entry && delayConstraint(entry);
  const pluggedAuto = mm.meta?.autoDelay === true && !!policy && fixedPluggedOnly(policy);
  const autoSelected = mm.meta?.autoDelay === true && !pluggedAuto;
  const eligibleBeforeChargeCheck = mm.meta?.autoDelay === true && !knownUnlitIgnition(context?.ignitionEvent ?? mm.ignition?.event,
    context !== undefined && !hasIgnitionSourceStage(context.tree, context.mountId));
  const autoEligible = eligibleBeforeChargeCheck && !context?.missingCharge;
  const autoBeforeChargeCheck = autoSelected && eligibleBeforeChargeCheck && !autoEligible;
  const auto = autoSelected && autoEligible;
  const selected = mm.spec?.ejectionDelay ?? Infinity;
  // A motor sold only plugged has no charge, also while the stage below cannot light it.
  const listed = mm.meta?.availableDelays;
  const unlitPlugged = autoSelected && !!context?.missingCharge && !!listed?.length && listed.every(d => !Number.isFinite(d));
  const delay = pluggedAuto || unlitPlugged ? Infinity
    : auto && constraint?.kind === 'adjustable' && Number.isFinite(selected)
      ? recommendedMotorDelay(selected, constraint) : selected;
  return { entry, policy, constraint, legacyAuto: pluggedAuto && autoEligible, autoSelected, auto, delay, autoBeforeChargeCheck };
}

/** Build one ignition-source context for the complete loadout. */
export function mountDelayContexts(tree: RocketTree | undefined, assigned: readonly (readonly [string, MountMotor])[],
  overrides?: Pick<FlightOverrides, 'ignitions' | 'separations'>) {
  const charges = tree && assigned.some(([, motor]) => motor.meta?.autoDelay)
    ? ignitionChargeContext(tree, assigned, overrides) : undefined;
  return (id: string, motor: MountMotor): MountDelayContext | undefined => {
    if (!tree) return undefined;
    const ignitionEvent = overrides?.ignitions && Object.hasOwn(overrides.ignitions, id)
      ? overrides.ignitions[id]?.event : motor.ignition?.event;
    return { tree, mountId: id, ignitionEvent, missingCharge: charges && motor.meta?.autoDelay
      ? missingIgnitionCharge(tree, id, ignitionEvent, assigned, overrides, charges) : undefined };
  };
}

export function delayMountsOf(assigned: readonly (readonly [string, MountMotor])[], names: Record<string, string> = {},
  tree?: RocketTree, adviseFixed?: ReadonlySet<string>, overrideEntries?: ReadonlyMap<string, DelayPolicyMotor>): DelayMount[] {
  const contextOf = mountDelayContexts(tree, assigned);
  return assigned.map(([id, mm]) => {
    const { entry, policy, constraint, legacyAuto, auto, delay, autoBeforeChargeCheck } =
      mountedDelaySelection(mm, contextOf(id, mm), overrideEntries?.get(id));
    return {
      mountId: id, mountName: Object.hasOwn(names, id) ? names[id]! : id,
      motorIdentity: mm.meta.motorId ?? motorIdentity(mm.meta, mm.spec.designation),
      // Keep a motor that cannot ignite in the replay vector at its provisional delay.
      mode: auto ? 'auto' : delay === Infinity ? 'plugged' : 'manual',
      delay,
      ...(constraint ? { constraint } : {}),
      ...(policy && policy.kind !== 'unknown' ? { entry } : {}),
      ...(legacyAuto ? { legacyAuto: true } : {}),
      ...(autoBeforeChargeCheck ? { autoBeforeChargeCheck: true } : {}),
      ...(adviseFixed?.has(id) ? { adviseFixed: true } : {}),
    };
  });
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const validDelay = (n: unknown): n is StoredDelay => n === 'plugged' || (finite(n) && n >= 0);

function validConstraint(c: DelayConstraint): boolean {
  if (!c || typeof c !== 'object') return false;
  if (c.kind === 'fixed') return Array.isArray(c.soldDelays) && c.soldDelays.length > 0
    && c.soldDelays.every((d, i, all) => finite(d) && d >= 0 && (i === 0 || d > all[i - 1]!));
  return c.kind === 'adjustable' && finite(c.shippedDelay) && c.shippedDelay >= 0
    && (c.minimumDelay === undefined || (finite(c.minimumDelay) && c.minimumDelay >= 0 && c.minimumDelay <= c.shippedDelay))
    && (c.settings === undefined || (Array.isArray(c.settings) && c.settings.length > 0
      && c.settings[0] === c.minimumDelay && c.settings.at(-1) === c.shippedDelay
      && c.settings.every((d, i, all) => finite(d) && d >= 0 && (i === 0 || d > all[i - 1]!))));
}

export function delayRecommendation(optimum: number | null, constraint?: DelayConstraint, entry?: DelayPolicyMotor,
  catalogue?: readonly MotorDbEntry[]):
  Pick<MountDelayRecord, 'recommendedDelay' | 'recommendedName'> {
  if (optimum === null || !finite(optimum)) return { recommendedDelay: null };
  const recommendedDelay = recommendedMotorDelay(optimum, constraint);
  const recommendedName = constraint?.kind === 'fixed' && entry ? flownMotorLabel(entry, recommendedDelay, catalogue) : undefined;
  return { recommendedDelay, ...(recommendedName ? { recommendedName } : {}) };
}

export function catalogueDelayAdvice(record: MountDelayRecord): string | undefined {
  const { rawOptimum, recommendedDelay, recommendedName, constraint } = record;
  if (rawOptimum === null || recommendedDelay === null || !constraint) return undefined;
  if (constraint.kind === 'fixed') return `nearest delay sold: ${recommendedDelay} s${recommendedName ? ` (${recommendedName})` : ''}`;
  if (rawOptimum < (constraint.minimumDelay ?? 0)) return `${recommendedDelay} s (clamped to ${constraint.minimumDelay === undefined ? 'burnout' : 'the minimum delay'})`;
  if (rawOptimum > constraint.shippedDelay) return `${recommendedDelay} s (clamped to the shipped delay)`;
  return `${Number(recommendedDelay.toFixed(3))} s`;
}

function burnoutCaution(recommended: number): string {
  return recommended === 0 ? LATE_BURNOUT_CAUTION
    : "Burnout comes after this branch's ballistic apogee. The motor's delay policy sets the earliest selected charge.";
}

/** Validate persisted evidence before replay/export. A partial vector is not a flight. */
export function validDelayResolution(value: unknown): value is DelayResolution {
  if (!value || typeof value !== 'object') return false;
  const r = value as DelayResolution;
  if ((r.policy !== DELAY_POLICY && r.policy !== FRACTIONAL_DELAY_POLICY && r.policy !== CATALOGUE_DELAY_POLICY) || !Array.isArray(r.mounts) || r.mounts.length === 0
    || !Number.isInteger(r.probes) || r.probes < 0 || r.probes > 8 || !finite(r.elapsedMs) || r.elapsedMs < 0) return false;
  const seen = new Set<string>();
  return r.mounts.every((m) => {
    if (!m || typeof m !== 'object' || typeof m.mountId !== 'string' || !m.mountId
      || seen.has(m.mountId) || typeof m.mountName !== 'string' || typeof m.motorIdentity !== 'string'
      || !validDelay(m.flownDelay) || (m.caution !== undefined && typeof m.caution !== 'string')) return false;
    if (m.exception !== undefined && (m.exception !== 'plugged-on-charge' || m.mode !== 'auto')) return false;
    if (m.constraint !== undefined && (r.policy === DELAY_POLICY || !validConstraint(m.constraint))) return false;
    if (m.recommendedName !== undefined && (m.constraint?.kind !== 'fixed' || typeof m.recommendedName !== 'string'
      || !m.recommendedName || m.recommendedName.length > 1024)) return false;
    if (m.pluggedOnly !== undefined && (r.policy !== CATALOGUE_DELAY_POLICY || m.pluggedOnly !== true || m.constraint
      || m.mode === 'auto' || m.rawOptimum !== null || m.recommendedDelay !== null)) return false;
    if (m.customDelay !== undefined) {
      if (m.customDelay !== true || m.mode === 'auto') return false;
      const custom = m.flownDelay === 'plugged'
        ? !m.pluggedOnly && (m.constraint?.kind === 'fixed' || r.policy === CATALOGUE_DELAY_POLICY)
        : m.pluggedOnly || isCustomMotorDelay(undefined, m.constraint, m.flownDelay);
      if (!custom) return false;
    }
    const recommendationMatches = (optimum: number) => {
      const c = m.constraint;
      // v2 stored the unrounded target. Replay uses the accepted vector from
      // that receipt, while all new launches use whole seconds.
      const expected = r.policy === FRACTIONAL_DELAY_POLICY && c?.kind === 'adjustable'
        ? Math.min(c.shippedDelay, Math.max(c.minimumDelay ?? 0, optimum)) : recommendedMotorDelay(optimum, c);
      return m.recommendedDelay === expected;
    };
    seen.add(m.mountId);
    if (m.mode === 'auto') return m.status === 'resolved' && r.probes > 0
      && finite(m.rawOptimum) && finite(m.burnoutTime) && m.burnoutTime >= 0
      && finite(m.apogeeTime) && m.apogeeTime >= 0
      && Math.abs(m.rawOptimum - (m.apogeeTime - m.burnoutTime)) < 1e-9
      && recommendationMatches(m.rawOptimum)
      && m.flownDelay === m.recommendedDelay
      && typeof m.branchId === 'string' && typeof m.branchName === 'string'
      && (m.rawOptimum >= 0 || m.caution === burnoutCaution(m.recommendedDelay!));
    return m.status === 'fixed' && (m.mode === 'manual' ? finite(m.flownDelay) : m.mode === 'plugged' && m.flownDelay === 'plugged')
      && ((m.rawOptimum === null && m.recommendedDelay === null)
        || (finite(m.rawOptimum) && recommendationMatches(m.rawOptimum)))
      && m.burnoutTime === null && m.apogeeTime === null && m.branchId === null && m.branchName === null;
  });
}

/** Compare policy by mount after the caller has checked the run's motor provenance. */
export function resolutionMatchesPolicy(r: unknown, mounts: readonly DelayMount[],
  { allowLegacyAuto = false, ignoreMissingCharge = false }: { allowLegacyAuto?: boolean; ignoreMissingCharge?: boolean } = {}): r is DelayResolution {
  const policy = policyVersionFor(mounts);
  if (!validDelayResolution(r) || r.mounts.length !== mounts.length) return false;
  const recorded = new Map(r.mounts.map(m => [m.mountId, m]));
  return mounts.every((m) => {
    const flown = recorded.get(m.mountId);
    const mode = ignoreMissingCharge && m.autoBeforeChargeCheck ? 'auto' : m.mode;
    if (flown?.mode === 'auto') {
      // An unconstrained v1 target uses the same rounding as v3 even if
      // another mount now has a checked policy and advances the vector version.
      const sameVersion = r.policy === policy || (!m.constraint && r.policy === DELAY_POLICY);
      // A corrected mixed-delay listing needs explicit evidence that Auto
      // treated the charge as hypothetical. A plug-only listing establishes it.
      const retainedAuto = allowLegacyAuto && m.legacyAuto === true
        && (flown.exception === 'plugged-on-charge'
          || (m.entry !== undefined && delayOptions(m.entry)[0] === Infinity));
      return (mode === 'auto' || retainedAuto)
        && sameVersion && stableJson(flown.constraint) === stableJson(m.constraint);
    }
    return flown?.mode === mode && readDelay(flown.flownDelay) === m.delay;
  });
}

function policyVersionFor(mounts: readonly DelayMount[]): DelayResolution['policy'] {
  return mounts.some(m => {
    if (m.constraint) return true;
    if (!m.entry) return false;
    const policy = delayPolicy(m.entry);
    return fixedPluggedOnly(policy) || m.delay === Infinity && isCustomMotorDelay(policy, undefined, m.delay);
  })
    ? CATALOGUE_DELAY_POLICY : DELAY_POLICY;
}

/** Standalone evidence needs identity too when no run provenance has been checked. */
export function resolutionMatches(r: unknown, mounts: readonly DelayMount[]): r is DelayResolution {
  if (!resolutionMatchesPolicy(r, mounts)) return false;
  const identities = new Map(r.mounts.map(m => [m.mountId, m.motorIdentity]));
  return mounts.every(m => identities.get(m.mountId) === m.motorIdentity);
}

/**
 * Replay feasibility, not full currentness. Set motorIdentityVerified only after
 * checking the run's motor provenance; otherwise evidence identity must match.
 * Legacy scalar replay is unambiguous for one mount, or an unchanged fixed vector.
 */
export function canReplayDelays(
  resolution: unknown, assigned: readonly (readonly [string, MountMotor])[], primaryId: string, delayS: number,
  motorIdentityVerified = false, tree?: RocketTree, delayMounts?: readonly DelayMount[],
): boolean {
  if (!(delayS === Infinity || (finite(delayS) && delayS >= 0))) return false;
  if (resolution !== undefined) {
    if (!validDelayResolution(resolution) || resolution.mounts.length !== assigned.length) return false;
    if (delayMounts && delayMounts.length !== assigned.length) return false;
    const recorded = new Map(resolution.mounts.map(m => [m.mountId, m]));
    return recorded.has(primaryId) && readDelay(recorded.get(primaryId)!.flownDelay) === delayS
      && (delayMounts ?? delayMountsOf(assigned, undefined, tree)).every(m => {
        const flown = recorded.get(m.mountId);
        if (!flown || (!motorIdentityVerified && flown.motorIdentity !== m.motorIdentity)) return false;
        if (flown.mode === 'auto') return m.mode === 'auto' || m.legacyAuto === true;
        return flown.mode === m.mode && readDelay(flown.flownDelay) === m.delay;
      });
  }
  const primary = assigned.find(([id]) => id === primaryId)?.[1];
  return !!primary && (assigned.length === 1
    || (assigned.every(([, mm]) => mm.meta.autoDelay !== true) && delayS === primary.spec.ejectionDelay));
}

class AutoDelayTargetError extends Error {}

function refuse(mounts: readonly DelayMount[], reason: string): never {
  throw new AutoDelayTargetError(`Auto delay did not settle for ${mounts.map((m) => noteField(m.mountName)).join(', ')}: ${reason}. Choose a fixed delay and Launch again.`);
}

export class AutoDelayCarrierIncompleteError extends Error {
  readonly mountName: string;
  constructor(mountName: string) {
    super(`Auto delay did not settle for ${noteField(mountName)}: the carrier flight aborted or ended before landing; check Maximum flight time and increase it if the flight reached that limit. Choose a fixed delay and Launch again.`);
    this.name = 'AutoDelayCarrierIncompleteError';
    this.mountName = mountName;
  }
}

/** Highest completed altitude peak in the carrier's trace, including inherited ascent. */
function targetFor(result: FlightResult, mount: DelayMount, catalogue?: readonly MotorDbEntry[]): Omit<MountDelayRecord, keyof DelayMount | 'flownDelay'> {
  const branches = result.delayProbe?.version === 1 ? result.delayProbe.branches : undefined;
  if (!branches?.length) return refuse([mount], 'recovery-free telemetry is unavailable');
  const carriers = branches.filter((b) => b.mountIds.includes(mount.mountId));
  if (carriers.length !== 1) return refuse([mount], 'the carrier branch is missing or ambiguous');
  const b = carriers[0]!;
  const ground = b.events.find((e) => e.type === 'GROUND_HIT')?.time;
  if (!finite(ground) || b.events.some((e) => e.type === 'SIM_ABORT' || e.type === 'EXCEPTION')) {
    throw new AutoDelayCarrierIncompleteError(mount.mountName);
  }
  if (b.events.some((e) => e.type === 'RECOVERY_DEVICE_DEPLOYMENT')) return refuse([mount], 'recovery was active in the target probe');
  if ((branches.indexOf(b) > 0 && !b.parentId)
    || (b.parentId && !branches.some((p) => p.id === b.parentId && p !== b))) return refuse([mount], 'branch ancestry is unavailable');
  // Events inherited by a detached branch repeat the same absolute burnout.
  const burnouts = new Set(branches.flatMap((branch) => branch.events)
    .filter((e) => e.type === 'BURNOUT' && e.motorMountId === mount.mountId && finite(e.time))
    .map((e) => e.time));
  if (burnouts.size !== 1) return refuse([mount], 'actual motor burnout is missing or ambiguous');
  const burnout = [...burnouts][0]!;
  if (burnout > ground) return refuse([mount], 'motor burnout occurs after landing');
  const { time, altitude } = b.series;
  const vz = b.series['Vz'];
  if (!vz || time.length !== altitude.length || vz.length !== time.length) return refuse([mount], 'the vertical flight trace is incomplete');
  let apogee: number | null = null;
  let peak = -Infinity;
  for (let i = 1; i < time.length; i++) {
    const t0 = time[i - 1], t1 = time[i], h0 = altitude[i - 1], h1 = altitude[i], v0 = vz[i - 1], v1 = vz[i];
    if (![t0, t1, h0, h1, v0, v1].every(finite)) return refuse([mount], 'the vertical flight trace contains missing samples');
    if (t1! > ground || t1! <= t0!) continue;
    if (v0! > 0 && v1! <= 0) {
      const fraction = v0! / (v0! - v1!);
      const height = h0! + fraction * (h1! - h0!);
      if (height > peak) { peak = height; apogee = t0! + fraction * (t1! - t0!); }
    }
  }
  if (apogee === null) return refuse([mount], 'no completed ballistic apogee was recorded');
  const rawOptimum = apogee - burnout;
  const advice = delayRecommendation(rawOptimum, mount.constraint, mount.entry, catalogue);
  return {
    rawOptimum, ...advice, burnoutTime: burnout,
    apogeeTime: apogee, branchId: b.id, branchName: b.name, status: 'resolved',
    ...(rawOptimum < 0 ? { caution: burnoutCaution(advice.recommendedDelay!) } : {}),
  };
}

export interface DelayBudget { probes: number }

/** Simultaneous fixed-point iteration. The accepted vector is the one actually probed. */
export async function solveAutoDelays(input: {
  mounts: readonly DelayMount[];
  catalogue?: readonly MotorDbEntry[];
  probe: (delays: ReadonlyMap<string, number>) => FlightResult;
  budget: DelayBudget;
  signal?: AbortSignal;
  yieldToUi?: () => Promise<void>;
}): Promise<DelayResolution> {
  const start = performance.now();
  const autos = input.mounts.filter((m) => m.mode === 'auto');
  const advisory = input.mounts.filter((m) => m.adviseFixed && m.mode !== 'auto');
  const policy = policyVersionFor(input.mounts);
  let vector = new Map(input.mounts.map((m) => [m.mountId, m.delay]));
  const fixed = (): MountDelayRecord[] => input.mounts.map(({
    delay, entry, adviseFixed: _advice, legacyAuto: _legacyAuto, autoBeforeChargeCheck: _oldAuto, ...m
  }) => {
    const motorPolicy = entry ? delayPolicy(entry) : undefined;
    const pluggedOnly = !!motorPolicy && fixedPluggedOnly(motorPolicy);
    const custom = m.mode !== 'auto' && isCustomMotorDelay(motorPolicy, m.constraint, delay);
    return {
      ...m, flownDelay: storeDelay(delay), rawOptimum: null, recommendedDelay: null,
      ...(custom ? { customDelay: true } : {}),
      ...(pluggedOnly ? { pluggedOnly: true } : {}),
      burnoutTime: null, apogeeTime: null, branchId: null, branchName: null, status: 'fixed',
    };
  });
  if (!autos.length && !advisory.length) return { policy, mounts: fixed(), probes: input.budget.probes, elapsedMs: 0 };
  if (!autos.length && input.budget.probes >= 8) return { policy, mounts: fixed(), probes: input.budget.probes, elapsedMs: 0 };
  const seen = new Set<string>();
  while (input.budget.probes < 8) {
    throwIfAborted(input.signal);
    const key = JSON.stringify([...vector].map(([id, d]) => [id, storeDelay(d)]));
    if (seen.has(key)) return refuse(autos, 'the delay vector repeats without settling');
    seen.add(key);
    const result = input.probe(vector);
    input.budget.probes++;
    const records = fixed();
    const next = new Map(vector);
    for (const m of autos) {
      const target = targetFor(result, m, input.catalogue);
      next.set(m.mountId, target.recommendedDelay!);
      Object.assign(records.find((r) => r.mountId === m.mountId)!, target, { flownDelay: target.recommendedDelay });
    }
    await (input.yieldToUi ?? (() => new Promise<void>((resolve) => setTimeout(resolve, 0))))();
    throwIfAborted(input.signal);
    if (autos.every((m) => next.get(m.mountId) === vector.get(m.mountId))) {
      for (const m of advisory) {
        try {
          const { rawOptimum, recommendedDelay, recommendedName } = targetFor(result, m, input.catalogue);
          Object.assign(records.find(r => r.mountId === m.mountId)!, { rawOptimum, recommendedDelay,
            ...(recommendedName ? { recommendedName } : {}) });
        } catch (error) {
          if (!(error instanceof AutoDelayTargetError || error instanceof AutoDelayCarrierIncompleteError)) throw error;
          // A missing recommendation must not stop a fixed-delay candidate flying.
        }
      }
      return { policy, mounts: records, probes: input.budget.probes, elapsedMs: performance.now() - start };
    }
    vector = next;
  }
  return refuse(autos, 'eight target probes were exhausted');
}
