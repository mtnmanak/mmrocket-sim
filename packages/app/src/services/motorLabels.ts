import type { MountMotor, SavedConfig } from '../model/design.js';
import { designFileMotorIdPrefix, getExMotor, type ExMotor } from './exMotors.js';
import { applyOverlay, configurationMotorLabel, displayMotorManufacturer, getCatalogue, isCatalogueOverlayInitialized, isHighPower, flownMotorLabel, legacyLabelBase, motorLabel, withoutLabelDelay } from './motorDb.js';
import { loadStoredOverlay } from './catalogueOverlay.js';
import { stripDelay } from './designationText.js';
import { fileImpulseNs, type RepairedMotorSpec } from './thrustcurve.js';
import { delayPolicy, fixedPluggedOnly, isCombinedG80T, policyDelayOptions, type DelayPolicyMotor } from './motorDelayPolicy.js';
import { noteText } from './noteField.js';

let startupCatalogue: { base: ReturnType<typeof getCatalogue>; overlay: string; motors: ReturnType<typeof getCatalogue> } | undefined;

export function labelCatalogue() {
  // Only startup may look ahead to storage; later writes can belong to another tab.
  const base = getCatalogue();
  if (isCatalogueOverlayInitialized()) return base;
  const overlay = loadStoredOverlay();
  const key = JSON.stringify(overlay);
  // Preserve snapshot identity so startup labels share the clash index too
  // (board row 63, Eric 2026-10-06), until the stored overlay changes.
  if (startupCatalogue?.base !== base || startupCatalogue.overlay !== key) {
    startupCatalogue = { base, overlay: key, motors: applyOverlay(base, overlay) };
  }
  return startupCatalogue.motors;
}

function exLabelEntry(ex: ExMotor | undefined, fallback: string) {
  // Autosaved definitions may be incomplete. Naming a motor must not repair
  // its curve or assume that samples/snapshot arrays survived storage.
  const designation = ex?.flightSnapshot?.designation ?? ex?.designation;
  return { designation: typeof designation === 'string' && designation ? designation : fallback,
    manufacturerAbbrev: 'EX', realManufacturer: typeof ex?.realManufacturer === 'string' ? ex.realManufacturer : undefined };
}

function resolvedMotorEntry(mm: Pick<MountMotor, 'spec' | 'meta'>, catalogue: ReturnType<typeof getCatalogue>) {
  const exId = mm.meta.exMotorId ?? (mm.meta.motorId?.startsWith('ex:') ? mm.meta.motorId : undefined);
  const ex = exId ? (mm.spec as RepairedMotorSpec).exDefinition ?? getExMotor(exId) : undefined;
  const matches = exId ? [] : catalogue.filter(m => mm.meta.motorId
    ? m.motorId === mm.meta.motorId
    : m.designation === mm.spec.designation && m.manufacturerAbbrev === mm.meta.manufacturer);
  return ex ? { ...exLabelEntry(ex, mm.spec.designation), motorId: exId }
    : matches.length === 1 ? matches[0] : undefined;
}

/** Labels follow catalogue updates without replacing the loaded flight data. */
export function motorLabelEntry(mm: Pick<MountMotor, 'spec' | 'meta'>, catalogue = labelCatalogue()) {
  return resolvedMotorEntry(mm, catalogue)
    ?? { designation: mm.spec.designation, manufacturerAbbrev: mm.meta.manufacturer,
      motorId: mm.meta.exMotorId ?? mm.meta.motorId };
}

function savedDelayEntry(mm: Pick<MountMotor, 'spec' | 'meta'>): DelayPolicyMotor | undefined {
  const stored = mm.meta.delayPolicyMotor;
  if (stored && stored.designation === mm.spec.designation && stored.motorId === mm.meta.motorId
    && stored.manufacturerAbbrev === mm.meta.manufacturer
    && (stored.delays === undefined || typeof stored.delays === 'string')
    && (stored.delayAdjustable === undefined || typeof stored.delayAdjustable === 'boolean')
    && (stored.type === undefined || typeof stored.type === 'string')
    && (stored.caseInfo === undefined || typeof stored.caseInfo === 'string')
    && (stored.diameter === undefined || Number.isFinite(stored.diameter))) return stored;
  return undefined;
}

/** Prefer the live row, with the loaded catalogue facts available offline. */
export function mountedDelayEntry(mm: Pick<MountMotor, 'spec' | 'meta'>, catalogue = labelCatalogue()): DelayPolicyMotor {
  return resolvedMotorEntry(mm, catalogue) ?? savedDelayEntry(mm) ?? {
    designation: mm.spec.designation, manufacturerAbbrev: mm.meta.manufacturer,
    motorId: mm.meta.exMotorId ?? mm.meta.motorId, type: mm.meta.type };
}

/** Configuration pickers show a known setting and keep pending Auto visible. */
export function configuredMountMotorLabel(mm: MountMotor): string {
  if (!mm.spec || !mm.meta) return mm.label;
  const catalogue = labelCatalogue();
  return knownMountedMotorLabel(mm, mountedDelayEntry(mm, catalogue), catalogue) ?? mm.label;
}

function knownMountedMotorLabel(mm: MountMotor, entry: DelayPolicyMotor, catalogue: ReturnType<typeof getCatalogue>) {
  if (mm.meta.autoDelay && !fixedPluggedOnly(delayPolicy(entry))) return undefined;
  return configurationMotorLabel(entry, mm.meta.autoDelay ? Infinity : mm.spec.ejectionDelay, catalogue);
}

/** The label on the hardware, with any adjustable or simulation-only setting removed. */
export function mountedMotorName(mm: Pick<MountMotor, 'label' | 'spec' | 'meta'>, catalogue = labelCatalogue()): string {
  const entry = mountedDelayEntry(mm, catalogue);
  const delay = mm.meta.autoDelay ? NaN : mm.spec.ejectionDelay;
  const name = flownMotorLabel(entry, delay, catalogue);
  return name && !isCombinedG80T(entry) ? name : stripDelay(name ?? mm.label);
}

/** One frozen loadout uses bare names unless different identities would collide.
 * EX realManufacturer is display-only and must never reach stored/exported names.
 */
export function loadoutMotorNames(entries: readonly (Parameters<typeof flownMotorLabel>[0] & { motorId?: string; flownDelay?: number; displayName?: string })[],
  catalogue = labelCatalogue()): string[] {
  const catalogueById = new Map(catalogue.map(m => [m.motorId, m]));
  // Catalogue and EX ids identify curves. Legacy maker/designation evidence
  // names a motor regardless of delay; its serialization is never display text.
  const ids = entries.map(e => e.motorId && (catalogueById.has(e.motorId) || e.motorId.startsWith('ex:')
    || e.designation === 'unknown motor') ? e.motorId
    : JSON.stringify([e.manufacturerAbbrev, withoutLabelDelay(e.designation)]));
  const clashes = (names: string[]) => {
    const groups = new Map<string, Set<string>>();
    names.forEach((name, i) => groups.set(name, (groups.get(name) ?? new Set()).add(ids[i]!)));
    return groups;
  };
  const purchased = entries.map(e => e.displayName ?? (e.flownDelay === undefined ? undefined : flownMotorLabel(e, e.flownDelay, catalogue)));
  const bare = entries.map((e, i) => noteText(purchased[i] ?? (e.motorId === e.designation && e.manufacturerAbbrev === undefined
    ? e.designation : legacyLabelBase(e, catalogue))));
  const bareGroups = clashes(bare);
  const prefix = entries.map((e, i) => bareGroups.get(bare[i]!)!.size > 1 ? noteText(e.manufacturerAbbrev ?? '') : '');
  const prefixed = (name: string, i: number) => `${prefix[i]!} ${name}`.trim();
  let names = bare.map(prefixed);
  const makerGroups = clashes(names);
  // Keep raw case/impulse names before considering an ordinal. Strip delays
  // only when the remaining designation still tells these identities apart.
  const raw = entries.map(e => noteText(withoutLabelDelay(e.designation)));
  const rawGroups = clashes(raw.map(prefixed));
  names = names.map((name, i) => {
    const e = entries[i]!;
    const motor = e.motorId ? catalogueById.get(e.motorId) : undefined;
    // A one-motor label also needs D5-P versus D5 for stale weighing evidence.
    const suffixClash = motor && catalogue.some(m => m.motorId !== motor.motorId
      && m.manufacturerAbbrev === motor.manufacturerAbbrev && m.designation !== motor.designation
      && withoutLabelDelay(m.designation) === withoutLabelDelay(motor.designation));
    if (suffixClash && purchased[i] === undefined) return prefixed(noteText(motor.designation), i);
    if (makerGroups.get(name)!.size === 1 || purchased[i] !== undefined) return name;
    return prefixed(rawGroups.get(prefixed(raw[i]!, i))!.size === 1 || !motor ? raw[i]! : noteText(motor.designation), i);
  });
  const groups = clashes(names);
  const reserved = new Set(names);
  const allocated = new Map<string, string>();
  const collisions = new Map(names.flatMap((name, i) => groups.get(name)!.size > 1
    ? [[JSON.stringify([name, ids[i]]), name] as const] : []));
  // Allocate by stable name/identity keys, never by the caller's vector order.
  for (const key of [...collisions.keys()].sort()) {
    const name = collisions.get(key)!;
    let index = 1;
    let unique = `${name} (${index})`;
    while (reserved.has(unique)) unique = `${name} (${++index})`;
    allocated.set(key, unique);
    reserved.add(unique);
  }
  return names.map((name, i) => allocated.get(JSON.stringify([name, ids[i]])) ?? name);
}

/** Reject the whole resolved vector rather than publishing partial evidence. */
export function boundedLoadoutMotorNames(entries: Parameters<typeof loadoutMotorNames>[0], catalogue = labelCatalogue()): string[] | null {
  const names = loadoutMotorNames(entries, catalogue);
  return names.every(name => name.length <= 1024 && noteText(name).trim()) ? names : null;
}

/** Resolve settings before grouping and keep the names frozen with the run. */
export function recordedLoadoutMotorNames(entries: Parameters<typeof loadoutMotorNames>[0], catalogue = labelCatalogue()): string[] | null {
  return boundedLoadoutMotorNames(entries.map(entry => ({
    ...entry,
    displayName: entry.displayName ?? (entry.flownDelay === undefined ? undefined
      : configurationMotorLabel(entry, entry.flownDelay, catalogue)),
  })), catalogue);
}

/** Preserve resolved identities so a whole historical loadout can share clash handling. */
export function motorEntryForIdentity(identity: string, catalogue = labelCatalogue()) {
  const motor = catalogue.find(m => m.motorId === identity);
  if (motor) return motor;
  if (identity.startsWith('ex:')) {
    const ex = getExMotor(identity);
    const fallback = designFileMotorIdPrefix(identity) ? 'motor from a design file' : 'experimental motor (no longer in your library)';
    return { ...exLabelEntry(ex, fallback), motorId: identity };
  }
  if (/^[a-f0-9]{24}$/i.test(identity)) return { designation: 'unknown motor', motorId: identity };
  const slash = identity.indexOf('/');
  if (slash < 0 || slash === identity.length - 1 || identity.startsWith('[') || identity.startsWith('{')) {
    return { designation: 'unknown motor', motorId: identity };
  }
  const maker = identity.slice(0, slash), designation = identity.slice(slash + 1);
  const matches = catalogue.filter(m => m.manufacturerAbbrev === maker && m.designation === designation);
  return matches.length === 1 ? matches[0]! : { designation, manufacturerAbbrev: maker, motorId: identity };
}

/** Resolve recorded identities; raw unknown evidence belongs in identity fields. */
export function designationForMotorIdentity(identity: string, catalogue = labelCatalogue()): string {
  return loadoutMotorNames([motorEntryForIdentity(identity, catalogue)], catalogue)[0]!;
}

type MotorRestoreOptions = { repairHighPower?: boolean };

/**
 * The power class of the curve a stored motor still flies: total impulse by
 * the trapezoid rule, average thrust over the curve's span. Null when the
 * stored samples cannot give one.
 */
function storedCurveHighPower(spec: MountMotor['spec']): boolean | null {
  const { times, thrusts } = spec;
  if (!Array.isArray(times) || !Array.isArray(thrusts) || times.length < 2 || times.length !== thrusts.length) return null;
  const span = times[times.length - 1]! - times[0]!;
  const samples = Array.from(times, (time, index) => ({ time, thrust: thrusts[index]! }));
  const impulse = fileImpulseNs({ samples });
  if (!Number.isFinite(impulse) || impulse <= 0 || !Number.isFinite(span) || span <= 0) return null;
  return isHighPower({ avgThrustN: impulse / span, totImpulseNs: impulse });
}

/**
 * Refresh resolved stored motor labels and optionally repair a saved power flag. A motor stored as plugged only
 * that is now known to be sold with a charge gets its delays too: an Auto delay that has not flown is saved by that list.
 */
export function restoreMotorLabels(
  motors: Record<string, MountMotor>, catalogue = labelCatalogue(), options: MotorRestoreOptions = {},
): Record<string, MountMotor> {
  let result = motors;
  for (const [id, mm] of Object.entries(motors)) {
    // Crash recovery can preserve incomplete records for the writer's warning
    // (audit 2026-10-11, FC-4); labels must not prevent that download.
    if (!mm.spec || !mm.meta) continue;
    const entry = resolvedMotorEntry(mm, catalogue);
    const saved = entry ? undefined : savedDelayEntry(mm);
    if (!entry && !saved) continue;
    const label = entry ? motorLabel(entry, mm.spec.ejectionDelay, mm.meta, catalogue) : saved
      ? knownMountedMotorLabel(mm, saved, catalogue) ?? mm.label : mm.label;
    let highPower = mm.meta.highPower;
    // Repair a stale flag only when the catalogue row's class describes the
    // curve this motor still flies: a later catalogue correction must not
    // clear a valid flag (and the warnings it drives) for the old curve.
    if (options.repairHighPower && highPower !== undefined && entry && 'avgThrustN' in entry
        && Number.isFinite(entry.avgThrustN) && entry.avgThrustN > 0
        && Number.isFinite(entry.totImpulseNs) && entry.totImpulseNs > 0
        && storedCurveHighPower(mm.spec) === isHighPower(entry)) {
      highPower = isHighPower(entry);
    }
    const stored = mm.meta.availableDelays;
    const current = entry && stored?.length && !stored.some(Number.isFinite) ? policyDelayOptions(entry) : [];
    const relisted = current.some(Number.isFinite);
    if (!relisted && label === mm.label && label === mm.meta.label && highPower === mm.meta.highPower) continue;
    if (result === motors) result = { ...motors };
    result[id] = { ...mm, label, meta: { ...mm.meta, label, ...(highPower !== undefined ? { highPower } : {}),
      ...(relisted ? { availableDelays: current } : {}) } };
  }
  return result;
}

export function restoreConfigLabels(config: SavedConfig, catalogue = labelCatalogue(), options?: MotorRestoreOptions): SavedConfig {
  const motors = restoreMotorLabels(config.motors, catalogue, options);
  return motors === config.motors ? config : { ...config, motors };
}

/** The unabridged identity and delay remain available when the strip truncates. */
export function motorTooltip(mm: MountMotor, catalogue = labelCatalogue()): string {
  // Old EX sessions lack exDefinition; their loaded spec still names the file motor.
  // Rendering its identity must not parse the entire imported-motor library.
  const isEx = mm.meta.exMotorId || mm.meta.motorId?.startsWith('ex:');
  const entry = isEx
    ? exLabelEntry((mm.spec as RepairedMotorSpec).exDefinition, mm.spec.designation)
    : mountedDelayEntry(mm, catalogue);
  const manufacturer = displayMotorManufacturer(entry);
  const label = motorLabel(entry, mm.spec.ejectionDelay, mm.meta, catalogue);
  const policy = delayPolicy(entry);
  const legacyPluggedAuto = mm.meta.autoDelay && fixedPluggedOnly(policy);
  const auto = mm.meta.autoDelay && !legacyPluggedAuto;
  const setting = legacyPluggedAuto ? Infinity : mm.spec.ejectionDelay;
  const delay = auto ? 'automatic delay' : Number.isFinite(setting) ? `${setting} s delay`
    : setting === Infinity ? 'plugged' : 'unknown delay';
  const bought = policy.kind === 'fixed' ? flownMotorLabel(entry, auto ? NaN : setting, catalogue) : undefined;
  const designation = bought ?? entry.designation;
  return `${[manufacturer, designation].filter(Boolean).join(' ')}, ${delay} (${label})`;
}
