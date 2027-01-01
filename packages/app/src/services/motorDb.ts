import { INITIAL_UNITS, noticeEqual, noticeQuantity, type UnitSelection } from '../prefs/units.js';
import { usableMotorMasses } from './motorMass.js';
import type { TcMotor } from './thrustcurve.js';
import { AEROTECH_G80T_DELAY, AEROTECH_MATRIX_LOADABLES, AEROTECH_PURCHASE_NAME_MODELS, LEGACY_AEROTECH_DELAY_POLICY, VERIFIED_FIXED_DELAY_SUFFIXES } from '../../scripts/aerotech-delay-policy.mjs';
import { canDrillToDelay, delayConstraint, delayPolicy, documentedDmsModel, fixedPluggedOnly, isCombinedG80T, isCustomMotorDelay, isSoldDelay, policyDelayOptions, type DelayPolicy, type DelayPolicyMotor } from './motorDelayPolicy.js';
import type { CatalogueSnapshotRef } from './catalogueClient.js';
import { lookupTable } from './xmlUtil.js';
import { IMPULSE_PREFIX, looseDesignation as loose, prefixWithoutSplit } from './designationText.js';
import rawDb from '../data/motors.json';
import { E31_CORROBORATED, equivalentG80, isE31Conflict, MOTOR_MATCH_POLICY, physicalEvidenceFits, type MotorMatchContext } from './motorMatchPolicy.js';

/**
 * Bundled ThrustCurve motor summary database (metadata only — thrust curves
 * download on demand). Regenerate with scripts/fetch-motor-db.mjs.
 *
 * Diameter-class model: motors are grouped into nominal diameter classes by
 * snapping to the closest common casing size within a tolerance. 75 mm and
 * 76 mm are THE SAME class — real cases fall between and manufacturers round
 * differently (AeroTech says 75, Loki says 76). A mount fits every class at
 * or below its own (smaller motors ride in adapters); larger never fits.
 */

export interface MotorDbEntry extends TcMotor {
  /** 'SU' | 'reload' | 'hybrid' */
  type: string;
  /** Imported maker for display; manufacturerAbbrev stays EX for identity and filters. */
  realManufacturer?: string;
  /** Original import file type, for EX browser filters only. */
  exSource?: 'eng' | 'rse' | 'snapshot';
}

export function displayMotorManufacturer(m: { manufacturerAbbrev?: string; realManufacturer?: string }): string {
  // @atestani, TRF #162, 2026-10-06: EX identifies the source, not the maker.
  // A stored row is not guaranteed to carry text here (closure audit of v0.194, row D).
  const real = typeof m.realManufacturer === 'string' ? m.realManufacturer.trim() : undefined;
  return m.manufacturerAbbrev === 'EX'
    ? real && real.toUpperCase() !== 'EX' ? `${real} (EX)` : 'EX'
    : m.manufacturerAbbrev ?? '';
}

const db = rawDb as { generated: string; count: number; motors: MotorDbEntry[] };

/** The SHIPPED catalogue — what motors.json holds. Tests and the diff read this. */
export const MOTOR_DB: MotorDbEntry[] = db.motors;
export const MOTOR_DB_DATE: string = db.generated;

// ------------------------------------------------------------ the live overlay

/**
 * One row the catalogue has changed since the shipped catalogue was
 * generated, with the fields that differ, so the user can be TOLD — a changed
 * certified impulse moves an apogee, and silence about it is the failure class
 * this project spent 4–5 September on.
 */
export interface CatalogueChange {
  motorId: string;
  before: MotorDbEntry;
  after: MotorDbEntry;
  fields: string[];
}

/**
 * The difference between the shipped catalogue and a newer one, kept in THIS
 * BROWSER only — motors.json is never written by the app. Since row 110
 * (2026-10-27) the newer catalogue is the curated snapshot at
 * catalogue.mountainmanrockets.com (catalogueClient.ts), checked by itself on
 * load six hours after a successful check or 15 minutes after a failed automatic check,
 * and on the motor browser's button; an overlay
 * stored before then came from a thrustcurve.org pull and still restores.
 *
 * Why an overlay and not a session flag (owner, 2026-09-05): a session-only
 * result means a design saved with a motor that exists only in the overlay
 * comes back "not in the database" the next morning. Persisted per browser,
 * and discarded automatically the moment a shipped motors.json is newer than
 * the base it was diffed against — a release supersedes it. Why not a second
 * permanent catalogue: the shipped file gets a human look at its diff at every
 * refresh; a snapshot the app reads does not, so every overlay row is screened
 * first and the rejects are reported rather than applied.
 */
export interface CatalogueOverlay {
  /** MOTOR_DB_DATE this overlay was diffed against. Any other date → discard. */
  baseGenerated: string;
  /** ISO timestamp of the check; the six-hour throttle runs from it. */
  fetchedAt: string;
  /** How many motors the catalogue listed. */
  liveCount: number;
  added: MotorDbEntry[];
  changed: CatalogueChange[];
  /** motorIds in the shipped catalogue that the catalogue no longer lists. */
  removed: string[];
  /** Rows that failed the plausibility screen, with the reason. Never applied. */
  rejected: { entry: Partial<MotorDbEntry>; reason: string }[];
  /**
   * The curated snapshot this overlay came from. Absent on an overlay from a
   * thrustcurve.org pull (before row 110). A check that finds the same id and
   * motors sha downloads nothing; thrustcurve.ts finds the curves file
   * through it. Re-validated on every restore (catalogueOverlay.ts rescreen).
   */
  snapshot?: CatalogueSnapshotRef;
  /** Previous curve source for retained motors missing from the current snapshot. */
  carriedCurveSnapshots?: Record<string, CatalogueSnapshotRef>;
  /** Same-snapshot provenance reconstruction is complete for this overlay. */
  carriedShippedCurveSourcesChecked?: true;
}

/**
 * The shipped catalogue with an overlay applied: changed rows replaced, added
 * rows appended, removed rows KEPT but marked out of production — a design may
 * still reference one, and "hidden by default but resolvable" is the honest
 * state for a motor the catalogue has dropped. With no overlay it returns
 * `base` itself; non-empty overlays get their own stable catalogue identity.
 * @internal Exported for services/catalogueOverlay.test.ts; no other module imports it.
 */
export function applyOverlay(base: MotorDbEntry[], overlay: CatalogueOverlay | null): MotorDbEntry[] {
  if (!overlay || (!overlay.added.length && !overlay.changed.length && !overlay.removed.length)) return base;
  const changed = new Map(overlay.changed.map((c) => [c.motorId, c.after]));
  const removed = new Set(overlay.removed);
  const out = base.map((m) => {
    const c = changed.get(m.motorId);
    if (c) return c;
    if (removed.has(m.motorId) && m.availability !== 'OOP') return { ...m, availability: 'OOP' };
    return m;
  });
  const have = new Set(out.map((m) => m.motorId));
  for (const a of overlay.added) if (!have.has(a.motorId)) out.push(removed.has(a.motorId) ? { ...a, availability: 'OOP' } : a);
  return out;
}

let activeOverlay: CatalogueOverlay | null = null;
let overlayInitialized = false;
let effective: MotorDbEntry[] = MOTOR_DB;
const listeners = new Set<() => void>();

/**
 * THE catalogue every lookup in this module defaults to — the shipped rows plus
 * whatever overlay is active. Read at call time (it is the default parameter
 * of every exported query), so the import matcher and the quick picks see the
 * same motors as everything else. The browser and the batch runner pass their
 * OWN list, this one plus the imported EX motors, and each builds it from
 * `useCatalogue()` so it follows an overlay too; the batch built it from the
 * static MOTOR_DB until the 2026-09-22 audit, and flew the stale rows.
 */
export function getCatalogue(): MotorDbEntry[] {
  return effective;
}

export function getCatalogueOverlay(): CatalogueOverlay | null {
  return activeOverlay;
}

/** After startup, another tab's stored overlay must not change this tab's labels. */
export function isCatalogueOverlayInitialized(): boolean {
  return overlayInitialized;
}

/** Installs (or clears) the overlay and tells every subscriber. */
export function setCatalogueOverlay(overlay: CatalogueOverlay | null): void {
  overlayInitialized = true;
  activeOverlay = overlay;
  effective = applyOverlay(MOTOR_DB, overlay);
  for (const fn of listeners) fn();
}

/** For useSyncExternalStore: fires after every setCatalogueOverlay. */
export function subscribeCatalogue(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/**
 * Is this motor something you can buy today? thrustcurve.org's availability
 * field has THREE values — 'regular', 'occasional' and 'OOP' — and until v0.108
 * every filter here tested `!== 'regular'`, which put the 26 'occasional' motors
 * (Jambol's whole line, and Ultra's) behind the "include out-of-production"
 * checkbox and labelled them as discontinued. 'occasional' means produced
 * intermittently, not gone; only 'OOP' is out of production.
 * Exported for motorMatch (the open's note names an out-of-production row) and
 * components/BatchSimulate.sweep.test.tsx.
 */
export const isAvailable = (m: Pick<MotorDbEntry, 'availability'>): boolean =>
  m.availability !== 'OOP';

/**
 * Display form of a motor designation (the owner's cleanup rules):
 * - Cesaroni catalogs the total impulse in front of the real designation
 *   ("381I224-15A" is the I224-15A) — strip the leading digits.
 * - AeroTech/Loki sometimes prepend "HP-" ("HP-I140W") — strip it.
 * The RAW designation stays the identity for .ork files and API calls;
 * this is a display/report transform only.
 */
export function displayDesignation(designation: string, manufacturer?: string): string {
  let d = designation.replace(/^HP-/i, '');
  if (manufacturer === 'Cesaroni') d = d.replace(/^\d+(?=[A-O]\d)/, '');
  return d;
}

const labelGroups = new WeakMap<readonly MotorDbEntry[], Map<string, boolean>>();

export function withoutLabelDelay(designation: string): string {
  // Three or more digits can be an AMW case's impulse, not a delay.
  return designation.replace(/-(?:\d{1,2}[A-Z]?|P)$/, '');
}

function labelKey(designation: string, manufacturer: string): string {
  return `${manufacturer}\0${withoutLabelDelay(displayDesignation(designation, manufacturer))}`;
}

function catalogueLabelGroups(catalogue: readonly MotorDbEntry[]): Map<string, boolean> {
  let groups = labelGroups.get(catalogue);
  if (!groups) {
    const rows = new Map<string, Map<string, string>>();
    for (const m of catalogue) {
      const key = labelKey(m.designation, m.manufacturerAbbrev);
      const designations = rows.get(key) ?? new Map<string, string>();
      designations.set(m.motorId, withoutLabelDelay(m.designation));
      rows.set(key, designations);
    }
    // Identical raw names cannot resolve a clash (board row 63, Eric 2026-10-06).
    // New overlay arrays get a new index; repeated labels reuse this snapshot's.
    groups = new Map([...rows].map(([key, designations]) => [key, new Set(designations.values()).size > 1]));
    labelGroups.set(catalogue, groups);
  }
  return groups;
}

export function legacyLabelBase(
  entry: { designation: string; manufacturerAbbrev?: string },
  catalogue: readonly MotorDbEntry[],
): string {
  const maker = entry.manufacturerAbbrev;
  // Keep prefixes only where tidying would hide another motor of this maker
  // (board row 63, Eric 2026-10-06). Browser and run-table names stay tidy.
  const clashes = maker && maker !== 'EX'
    && catalogueLabelGroups(catalogue).get(labelKey(entry.designation, maker));
  return withoutLabelDelay(clashes ? entry.designation : displayDesignation(entry.designation, maker));
}

/** Historical loaded-label spelling for records without a frozen purchase name. */
export function legacyMotorLabel(
  entry: { designation: string; manufacturerAbbrev?: string },
  delay: number,
  { autoDelay = false }: { autoDelay?: boolean } = {},
  catalogue: readonly MotorDbEntry[] = getCatalogue(),
): string {
  const base = legacyLabelBase(entry, catalogue);
  if (!autoDelay && delay !== Infinity && !Number.isFinite(delay)) return `${base} (unknown delay)`;
  if (!autoDelay && delay === Infinity && base.endsWith('-PS')) return base;
  return autoDelay ? `${base} (auto delay)` : `${base}-${Number.isFinite(delay) ? delay : 'P'}`;
}

function fixedNameParts(entry: DelayPolicyMotor): { stem: string; suffix: string; model: string } | undefined {
  const name = displayDesignation(entry.designation, entry.manufacturerAbbrev);
  if (entry.manufacturerAbbrev === 'AeroTech') {
    if (name === 'G33') return { stem: name, suffix: 'J', model: name };
    // Certified as G101T-S, -M and -L, never as G101-5T. The seconds follow the whole designation.
    if (name === 'G101T') return { stem: name, suffix: '', model: name };
    // The cited 2010 release includes HP- in this fixed family's name.
    const model = entry.designation === 'HP-G75M' ? entry.designation : name.replace(/\/L$/i, '');
    const match = /^((?:HP-)?[A-O]\d+(?:\.\d+)?)(?:-\d+(?:\.\d+)?)?([A-Z]+)(?:-\d+(?:\.\d+)?A?|-P)?$/i.exec(model);
    return match ? { stem: match[1]!, suffix: match[2]!, model: match[1]! + match[2]! }
      : { stem: withoutLabelDelay(model), suffix: '', model: withoutLabelDelay(model) };
  }
  const maker = entry.manufacturerAbbrev ?? '';
  if (!Object.hasOwn(VERIFIED_FIXED_DELAY_SUFFIXES, maker)) return undefined;
  const suffixes = VERIFIED_FIXED_DELAY_SUFFIXES[maker]!;
  if (!Object.hasOwn(suffixes, name)) return undefined;
  const suffix = suffixes[name]!;
  const stem = withoutLabelDelay(suffix && name.endsWith(suffix) ? name.slice(0, -suffix.length) : name);
  return { stem, suffix, model: stem + suffix };
}

function verifiedMotorName(entry: DelayPolicyMotor, delay: number, policy: DelayPolicy, legacyRktDefaults: boolean): string | undefined {
  if (policy.kind === 'unknown') return undefined;
  if (!legacyRktDefaults && isCombinedG80T(entry)) {
    const { adjustableName, fixed, settings } = AEROTECH_G80T_DELAY;
    return fixed.get(delay) ?? (settings.includes(delay) && delay !== settings.at(-1)
      ? `${adjustableName} set to ${delay} s` : adjustableName);
  }
  if (policy.kind === 'adjustable') return documentedDmsModel(entry);
  const parts = fixedNameParts(entry);
  if (!parts) return undefined;
  if (delay === Infinity && policy.plugged) {
    return policy.pluggedName ?? (/-PS$/i.test(parts.model) ? parts.model
      : entry.manufacturerAbbrev === 'AeroTech' ? `${parts.model}-P` : `${parts.stem}-P${parts.suffix}`);
  }
  if (!policy.soldDelays.includes(delay)) return parts.model;
  const designation = displayDesignation(entry.designation, entry.manufacturerAbbrev);
  if (!legacyRktDefaults && entry.manufacturerAbbrev === 'AeroTech' && designation.endsWith(`-${delay}`)) return designation;
  const loadableSuffix = !legacyRktDefaults && entry.manufacturerAbbrev === 'AeroTech' && AEROTECH_MATRIX_LOADABLES.has(designation) ? '/L' : '';
  return `${parts.stem}-${delay}${parts.suffix}${loadableSuffix}`;
}

const emittedMotorNames = new WeakMap<readonly MotorDbEntry[], Map<string, Map<string, string>>>();
const legacyEmittedMotorNames = new WeakMap<readonly MotorDbEntry[], Map<string, Map<string, string>>>();

function catalogueEmittedNames(catalogue: readonly MotorDbEntry[], legacyRktDefaults: boolean) {
  const cache = legacyRktDefaults ? legacyEmittedMotorNames : emittedMotorNames;
  let groups = cache.get(catalogue);
  if (!groups) {
    groups = new Map();
    for (const row of catalogue) {
      const policy = delayPolicy(row, legacyRktDefaults);
      const model = verifiedMotorName(row, NaN, policy, legacyRktDefaults);
      const names = [model ?? legacyLabelBase(row, catalogue)];
      if (policy.kind !== 'adjustable' || model === undefined) {
        const delays = [...policy.soldDelays, ...(policy.plugged ? [Infinity] : [])];
        names.push(...delays.map(delay => verifiedMotorName(row, delay, policy, legacyRktDefaults)
          ?? legacyMotorLabel(row, delay, {}, catalogue)));
      }
      for (const name of names) {
        const key = `${row.manufacturerAbbrev}\0${name}`;
        const rows = groups.get(key) ?? new Map<string, string>();
        rows.set(row.motorId, row.designation);
        groups.set(key, rows);
      }
    }
    cache.set(catalogue, groups);
  }
  return groups;
}

/** Verified purchase spelling or adjustable model name. Legacy labels handle other rows. */
export function flownMotorLabel(entry: DelayPolicyMotor, delay: number, catalogue: readonly MotorDbEntry[] = getCatalogue(),
  legacyRktDefaults = false): string | undefined {
  const policy = delayPolicy(entry, legacyRktDefaults);
  const name = verifiedMotorName(entry, delay, policy, legacyRktDefaults);
  if (name === undefined || name === entry.designation || !entry.manufacturerAbbrev) return name;
  const rows = catalogueEmittedNames(catalogue, legacyRktDefaults).get(`${entry.manufacturerAbbrev}\0${name}`);
  const loadable = /\/L$/i.test(entry.designation);
  const clash = rows && [...rows].some(([id, designation]) => id !== entry.motorId && designation !== entry.designation
    && (loadable || !/\/L$/i.test(designation)));
  if (!clash) return name;
  if (policy.kind === 'adjustable') return entry.designation;
  const qualifier = loadable ? 'Loadable' : entry.designation;
  return qualifier === name ? name : `${name} (${qualifier})`;
}

export function namedDelayChoices(entry: DelayPolicyMotor, catalogue: readonly MotorDbEntry[] = getCatalogue()) {
  if (delayPolicy(entry).kind !== 'fixed' && !isCombinedG80T(entry)) return [];
  return policyDelayOptions(entry).map(delay => ({ delay, label: motorLabel(entry, delay, {}, catalogue) }));
}

const purchaseAliases = new WeakMap<readonly MotorDbEntry[], Map<string, Map<MotorDbEntry, number>>>();
const g80tPurchases: readonly (readonly [number, string])[] = [
  ...AEROTECH_G80T_DELAY.fixed,
  [AEROTECH_G80T_DELAY.settings.at(-1)!, AEROTECH_G80T_DELAY.adjustableName],
];

function isQuestQJet(maker: string, designation: string): boolean {
  const suffixes = VERIFIED_FIXED_DELAY_SUFFIXES['Quest']!;
  return maker === 'Quest' && Object.hasOwn(suffixes, designation) && Boolean(suffixes[designation]);
}

/** The delay in a name such as F25-7W, when the motor it loads is neither sold with it nor adjustable to it. */
export function unsoldInfixDelay(entry: MotorDbEntry, designation: string): number | undefined {
  if (entry.designation.toLowerCase() === designation.toLowerCase()) return undefined;
  const written = /^(?:HP-)?[A-O]\d+(?:\.\d+)?-(\d+(?:\.\d+)?)[A-Z]+(?:\/L)?$/i.exec(designation);
  const delay = infixDelay(entry, designation) ?? (written ? Number(written[1]) : undefined);
  return delay !== undefined && offeredInfixDelay(entry, designation) === undefined ? delay : undefined;
}

/** The delay in a name such as H128-10W, when the motor is sold with it or adjustable to it. */
export function offeredInfixDelay(entry: MotorDbEntry, designation: string): number | undefined {
  const delay = infixDelay(entry, designation);
  return delay !== undefined && offersDelay(entry, delay) ? delay : undefined;
}

function offersDelay(entry: MotorDbEntry, delay: number): boolean {
  const policy = delayPolicy(entry);
  if (policy.kind === 'adjustable') return canDrillToDelay(entry, delay);
  return policy.kind === 'fixed' ? isSoldDelay(policy, delay) : policyDelayOptions(entry).includes(delay);
}

/** The number in front of the propellant letters, when the rest of the name is this motor's own. */
function infixDelay(entry: MotorDbEntry, designation: string): number | undefined {
  const parts = fixedNameParts(entry);
  const infix = /^(.+?)-(\d+(?:\.\d+)?)([a-z]+)$/i.exec(designation.replace(/\/L$/i, ''));
  if (!parts?.suffix || !infix || infix[1]!.toLowerCase() !== parts.stem.toLowerCase()
    || infix[3]!.toLowerCase() !== parts.suffix.toLowerCase()) return undefined;
  const delay = Number(infix[2]);
  return Number.isFinite(delay) ? delay : undefined;
}

function verifiedPurchaseAliases(catalogue: readonly MotorDbEntry[], name: string, legacyRktDefaults = false) {
  let aliases = purchaseAliases.get(catalogue);
  if (!aliases) {
    aliases = new Map();
    for (const row of catalogue) {
      const verified = (row.manufacturerAbbrev === 'AeroTech' && AEROTECH_PURCHASE_NAME_MODELS.has(row.designation))
        || isQuestQJet(row.manufacturerAbbrev, row.designation)
        || row.manufacturerAbbrev === 'Estes' && !!fixedNameParts(row)?.suffix;
      const legacyFixed = row.manufacturerAbbrev === 'AeroTech' && Object.hasOwn(LEGACY_AEROTECH_DELAY_POLICY, row.designation);
      const variants = isCombinedG80T(row) ? g80tPurchases
        : (verified || legacyFixed) && delayPolicy(row).kind === 'fixed'
          ? policyDelayOptions(row).map(delay => [delay, flownMotorLabel(row, delay, catalogue)] as const) : [];
      for (const [delay, name] of variants) {
        if (!name) continue;
        // Dec21:S1e-g2: add the checked legacy names with the delay before the propellant letters.
        if (legacyFixed && !verified && !/-(?:\d+(?:\.\d+)?|P)[A-Z]+(?:\/L)?(?: \([^)]*\))?$/i.test(name)) continue;
        const label = name.toLowerCase();
        const matches = aliases.get(label) ?? new Map<MotorDbEntry, number>();
        matches.set(row, delay);
        aliases.set(label, matches);
      }
    }
    purchaseAliases.set(catalogue, aliases);
  }
  const matches = aliases.get(name.trim().toLowerCase());
  // /describe preserves the old AeroTech alias behavior because a new match can
  // change the selected configuration, its delay defaults and staging. Quest
  // Q-Jet purchase names restore the matches lost in the catalogue rename.
  return legacyRktDefaults && matches
    ? new Map([...matches].filter(([row]) => isQuestQJet(row.manufacturerAbbrev, row.designation)))
    : matches;
}

/** Delay embedded in a verified maker spelling, for formats with no delay field. */
export function purchaseDelay(entry: MotorDbEntry, designation: string, catalogue: readonly MotorDbEntry[] = getCatalogue(),
  legacyRktDefaults = false): number | undefined {
  return verifiedPurchaseAliases(catalogue, designation, legacyRktDefaults)?.get(entry);
}

/** A known setting outside the motor's policy. */
function customSimulationMotorLabel(entry: DelayPolicyMotor, delay: number, policy: DelayPolicy,
  catalogue: readonly MotorDbEntry[]): string | undefined {
  if (!isCustomMotorDelay(policy, policy.kind === 'adjustable' ? delayConstraint(entry) : undefined, delay)) return undefined;
  // A plugged-only designation like Quest's D5-P identifies a different row from D5.
  const pluggedSuffix = fixedPluggedOnly(policy) && /-P$/i.test(entry.designation) ? '-P' : '';
  const model = flownMotorLabel(entry, delay, catalogue) ?? legacyLabelBase(entry, catalogue) + pluggedSuffix;
  if (policy.kind === 'fixed' || delay === Infinity) {
    return `${model} (Custom simulation, ${delay === Infinity ? 'plugged' : `${delay} s`})`;
  }
  return `${model} — Custom (simulation), ${delay} s`;
}

/** A mounted motor's name while its selected delay may still be awaiting Auto resolution. */
export function motorLabel(
  entry: DelayPolicyMotor,
  delay: number,
  { autoDelay = false, legacyRktDefaults = false }: { autoDelay?: boolean; legacyRktDefaults?: boolean } = {},
  catalogue: readonly MotorDbEntry[] = getCatalogue(),
): string {
  if (!legacyRktDefaults && !autoDelay && (Number.isFinite(delay) || delay === Infinity)) {
    const label = configurationMotorLabel(entry, delay, catalogue);
    if (label !== undefined) return label;
  }
  const policy = delayPolicy(entry, legacyRktDefaults);
  const legacyPluggedAuto = autoDelay && fixedPluggedOnly(policy);
  if (legacyPluggedAuto) return flownMotorLabel(entry, Infinity, catalogue, legacyRktDefaults) ?? legacyMotorLabel(entry, Infinity, {}, catalogue);
  const name = flownMotorLabel(entry, autoDelay ? NaN : delay, catalogue, legacyRktDefaults);
  if (name === undefined) return legacyMotorLabel(entry, delay, { autoDelay }, catalogue);
  if (autoDelay) return `${name} (auto delay)`;
  const fixed = policy.kind === 'fixed';
  if (fixed && isSoldDelay(policy, delay)) return name;
  const setting = Number.isFinite(delay) ? `${delay} s` : delay === Infinity ? 'plugged' : 'unknown delay';
  return `${name} (${fixed ? 'Custom simulation, ' : ''}${setting})`;
}

/**
 * An unnamed configuration's name for one flown motor (DLY-r8). Motors are named as bought and the
 * flown delay has its own field, but a setting the motor is not sold with stays in the name, as the
 * loaded label shows it: "K1499N (Custom simulation, 0 s)", "F25W (Custom simulation, plugged)",
 * "H182R — Custom (simulation), 3 s". Without that, a bare name reads as the motor as bought.
 */
export function configurationMotorLabel(entry: DelayPolicyMotor, delay: number,
  catalogue: readonly MotorDbEntry[] = getCatalogue()): string | undefined {
  if (!Number.isFinite(delay) && delay !== Infinity) return flownMotorLabel(entry, delay, catalogue);
  const policy = delayPolicy(entry);
  const name = customSimulationMotorLabel(entry, delay, policy, catalogue) ?? flownMotorLabel(entry, delay, catalogue);
  if (name !== undefined) return name;
  if (policy.kind === 'fixed' && isSoldDelay(policy, delay)) return legacyMotorLabel(entry, delay, {}, catalogue);
  if (policy.kind === 'adjustable') return legacyLabelBase(entry, catalogue);
  return undefined;
}

/**
 * Average thrust over 80 N, or total impulse over 160 Ns.
 *
 * ⚠ THIS NO LONGER DECIDES IGNITION, and the name it used to be given here —
 * "the G80 rule" — is struck. Eric, 2026-09-18: *"that is NOT a real rule and
 * doesn't exist … The differentiation is in the propellant of the motor, not
 * its classification."* See isBlackPowder below, which is what ignition keys
 * off now.
 *
 * It still drives the chuteless-booster warning, where a threshold on what the
 * motor delivers is the right shape. Note the limit of that too: power class is
 * a property of the WHOLE ROCKET's total impulse, not of one stage's motor, so
 * this tests the stage in front of it and nothing wider. No clause number is
 * quoted here on purpose — the certification standard is paywalled and unread
 * in this repo, so the code states what it tests and not what it conforms to.
 */
export function isHighPower(m: { avgThrustN: number; totImpulseNs: number }): boolean {
  return m.avgThrustN > 80 || m.totImpulseNs > 160;
}

/**
 * Whether a motor burns black powder, which is the real line for whether the
 * stage below can light it off its ejection charge. A black powder grain takes
 * from the charge; a composite or hybrid needs an igniter, whatever its size.
 *
 * ⚠ WHAT THIS CAN AND CANNOT PROVE. It proves "black powder"; it CANNOT prove
 * "composite". Measured on the shipped catalogue (1,156 rows, 2026-09-19): 58
 * say `black powder`, 13 say the literal `composite`, and the other 64 distinct
 * propellant values are trade names — White Lightning, Blue Thunder, Skidmark —
 * that happen to be composites but are not labelled as such. And 223 rows
 * record NO propellant at all, 97 of them still in production, most being
 * Contrail and Hypertek hybrids. So a false result means "not recorded as black
 * powder", never "known to be composite". The caller decides what an unrecorded
 * propellant defaults to; see services/ignitionDefault.ts, which takes the
 * conservative side deliberately and says why.
 *
 * Case-insensitive and whitespace-tolerant even though all 58 rows are exactly
 * `black powder` today, so a catalogue refresh that recapitalises the field
 * cannot silently flip 58 motors onto electronics.
 */
export function isBlackPowder(m: { propInfo?: string }): boolean {
  return /black\s*powder/i.test((m.propInfo ?? '').trim());
}

/** Common casing sizes (mm). 76 intentionally absent — it snaps to 75. */
/**
 * The casing sizes people actually build around. Exported since v0.091: the
 * Scale dialog offers them as the motor-mount choices, because the nearest
 * size to a scaled bore is a recommendation rather than an answer (the owner's
 * case: a 4 in LOC IV upscaled to 7.51 in wants 75 mm by arithmetic and most
 * people would build 98). The database also holds 10.5, 20, 32, 64, 81 and
 * 161 mm classes; those are deliberately NOT offered - his ruling was "just
 * use common classes and custom, people can use custom for that".
 */
export const COMMON_CLASSES = [6, 13, 18, 24, 29, 38, 54, 75, 98, 132, 152];

/** How far a cataloged diameter may sit from a common size and still be that class. */
const SNAP_TOLERANCE_MM = 1.5;

/** Extra bore clearance when checking what fits a mount (tube IDs run oversize). */
export const MOUNT_TOLERANCE_MM = 1.0;

/** Nominal diameter class for a cataloged motor diameter (mm). */
export function diameterClass(diameterMm: number): number {
  let best = -1;
  let bestDist = Infinity;
  for (const c of COMMON_CLASSES) {
    const d = Math.abs(diameterMm - c);
    if (d < bestDist) {
      best = c;
      bestDist = d;
    }
  }
  return bestDist <= SNAP_TOLERANCE_MM ? best : diameterMm;
}

/**
 * The nearest standard casing size to an arbitrary diameter (mm), with no
 * tolerance gate — unlike `diameterClass`, which answers "which class is this
 * CATALOGED motor in" and deliberately returns odd diameters unchanged so a
 * 10.5 mm or 161 mm motor keeps its own class.
 *
 * The Scale tool needs the other question: an 18 mm mount scaled by 2.27 has a
 * 40.9 mm bore, which is not a motor anybody sells, and the user has to be
 * offered the real size next to it (Apogee's own worked example — and their
 * answer there was 24 mm rather than the nearest 38, "quite a few engineering
 * decisions"). Ties round DOWN to the smaller class, since a mount that is
 * slightly too small can be opened out and one that is too big cannot.
 */
export function nearestCommonClass(diameterMm: number): number {
  let best = COMMON_CLASSES[0]!;
  let bestDist = Infinity;
  for (const c of COMMON_CLASSES) {
    const d = Math.abs(diameterMm - c);
    if (d < bestDist - 1e-9) {
      best = c;
      bestDist = d;
    }
  }
  return best;
}

/** Display label for a class — the 75 class covers both 75 and 76 mm casings. */
export function classLabel(cls: number): string {
  return cls === 75 ? '75/76' : String(cls);
}

/** Diameter classes cached for each immutable catalogue, overlays included. */
const classesCache = new WeakMap<MotorDbEntry[], number[]>();

/** All diameter classes present in the database, ascending. */
export function allClasses(motors: MotorDbEntry[] = getCatalogue()): number[] {
  let classes = classesCache.get(motors);
  if (!classes) {
    classes = [...new Set(motors.map((m) => diameterClass(m.diameter)))].sort((a, b) => a - b);
    classesCache.set(motors, classes);
  }
  // Callers may sort or splice their answer without corrupting the cache.
  return classes.slice();
}

function classFitsBore(classMm: number, boreMm: number): boolean {
  const limit = boreMm + MOUNT_TOLERANCE_MM;
  return classMm <= limit || noticeEqual(classMm, limit);
}

/** Classes that physically fit a mount with the given bore (inner diameter, mm). */
export function classesFittingMount(boreMm: number, motors: MotorDbEntry[] = getCatalogue()): number[] {
  return [...new Set(motors.filter(m => fitsMount(boreMm, m)).map(m => diameterClass(m.diameter)))].sort((a, b) => a - b);
}

/**
 * Does this motor fit a mount with that bore, including off-catalogue EX sizes? Exactly the test
 * `filterMotors` applies per row, exposed for a caller holding ONE motor —
 * rather than a fifth hand-rolled copy of the same arithmetic, which is how a
 * 24 mm D12 came to be offered on the starter rocket's 18 mm mount while the
 * browser had always refused it (2026-09-21).
 */
export function fitsMount(
  boreMm: number, m: Pick<MotorDbEntry, 'diameter'>, _motors?: MotorDbEntry[],
): boolean {
  return classFitsBore(diameterClass(m.diameter), boreMm) && classFitsBore(m.diameter, boreMm);
}

export interface MotorFilter {
  /** Selected EX import types; empty/absent = all. Catalogue rows are unaffected. */
  exSources?: Set<NonNullable<MotorDbEntry['exSource']>>;
  /** Selected manufacturer abbrevs; empty set = all. */
  manufacturers: Set<string>;
  /** Selected diameter classes; empty set = all fitting classes. */
  classes: Set<number>;
  /** Selected impulse classes ("A".."O"), uppercase; empty set = all. */
  impulse?: Set<string>;
  /** Selected propellant names; empty/absent = all. */
  propellants?: Set<string>;
  /** Mount bore (mm) — motors above this never show. */
  boreMm: number;
  /** Original file motors may bypass only the mount-bore exclusion. */
  fileMotorIds?: readonly string[];
  includeOOP: boolean;
  /**
   * Longest motor the airframe has room for (m), when the filter is asked to
   * enforce it. Null/absent = no length filtering; over-length motors are
   * flagged in the table either way.
   */
  maxLengthM?: number | null;
  /**
   * Inclusive windows on the catalog's own numbers; either end may be null for
   * "no bound". Burn time is seconds, impulse newton-seconds — the units the
   * table already shows, so a typed number means what it looks like.
   */
  burnS?: { min: number | null; max: number | null };
  impulseNs?: { min: number | null; max: number | null };
  /** Free-text match against designation / common name. */
  text: string;
}

/** Inclusive, and tolerant of a null bound. NaN in the data never passes. */
const inWindow = (v: number, w?: { min: number | null; max: number | null }): boolean => {
  if (!w || (w.min == null && w.max == null)) return true;
  if (!Number.isFinite(v)) return false;
  if (w.min != null && v < w.min - 1e-9) return false;
  if (w.max != null && v > w.max + 1e-9) return false;
  return true;
};

/** The burn-time and total-impulse span of the motors that fit this mount. */
export function rangesForMount(
  boreMm: number, includeOOP: boolean, motors: MotorDbEntry[] = getCatalogue(),
  fileMotorIds?: readonly string[],
): { burnS: [number, number]; impulseNs: [number, number] } | null {
  let b0 = Infinity; let b1 = -Infinity; let i0 = Infinity; let i1 = -Infinity;
  for (const m of mountFilterRows(boreMm, includeOOP, motors, fileMotorIds)) {
    if (Number.isFinite(m.burnTimeS)) { b0 = Math.min(b0, m.burnTimeS); b1 = Math.max(b1, m.burnTimeS); }
    if (Number.isFinite(m.totImpulseNs)) { i0 = Math.min(i0, m.totImpulseNs); i1 = Math.max(i1, m.totImpulseNs); }
  }
  if (!Number.isFinite(b0) || !Number.isFinite(i0)) return null;
  return { burnS: [b0, b1], impulseNs: [i0, i1] };
}

/** A motor's impulse letter, from the catalog's own class field. */
export function impulseLetter(m: MotorDbEntry): string {
  const c = (m.impulseClass ?? '').trim().toUpperCase();
  return c ? c[0]! : '';
}

/** The impulse letters present among motors offered for this mount, in order. */
export function impulseClassesForMount(
  boreMm: number, includeOOP: boolean, motors: MotorDbEntry[] = getCatalogue(),
  fileMotorIds?: readonly string[],
): { letter: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const m of mountFilterRows(boreMm, includeOOP, motors, fileMotorIds)) {
    const l = impulseLetter(m);
    if (!l) continue;
    counts.set(l, (counts.get(l) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([letter, count]) => ({ letter, count }))
    .sort((a, b) => a.letter.localeCompare(b.letter));
}

/** The propellant names present among motors offered for this mount. */
export function propellantsForMount(
  boreMm: number, includeOOP: boolean, motors: MotorDbEntry[] = getCatalogue(),
  fileMotorIds?: readonly string[],
): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const m of mountFilterRows(boreMm, includeOOP, motors, fileMotorIds)) {
    const p = (m.propInfo ?? '').trim();
    if (!p) continue;
    counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

const searchNamesByCatalogue = new WeakMap<readonly MotorDbEntry[], WeakMap<MotorDbEntry, { model: string[]; variants: string[] }>>();

function searchableMotorNames(motor: MotorDbEntry, catalogue: readonly MotorDbEntry[]) {
  let byMotor = searchNamesByCatalogue.get(catalogue);
  if (!byMotor) {
    byMotor = new WeakMap();
    searchNamesByCatalogue.set(catalogue, byMotor);
  }
  let names = byMotor.get(motor);
  if (!names) {
    const model = flownMotorLabel(motor, NaN, catalogue);
    names = {
      model: [motor.designation, displayDesignation(motor.designation, motor.manufacturerAbbrev), motor.commonName,
        model ?? legacyLabelBase(motor, catalogue)].map(name => name.toLowerCase()),
      variants: policyDelayOptions(motor).map(delay => motorLabel(motor, delay, {}, catalogue).toLowerCase()),
    };
    byMotor.set(motor, names);
  }
  return names;
}

export function matchesMotorModelText(motor: MotorDbEntry, text: string, catalogue: readonly MotorDbEntry[] = getCatalogue()): boolean {
  return searchableMotorNames(motor, catalogue).model.some(name => name.includes(text));
}

export function matchesMotorText(motor: MotorDbEntry, text: string, catalogue: readonly MotorDbEntry[] = getCatalogue()): boolean {
  return matchesMotorModelText(motor, text, catalogue)
    || searchableMotorNames(motor, catalogue).variants.some(name => name.includes(text));
}

export function filterMotors(filter: MotorFilter, motors: MotorDbEntry[] = getCatalogue()): MotorDbEntry[] {
  const text = filter.text.trim().toLowerCase();
  return motors.filter((m) => {
    const cls = diameterClass(m.diameter);
    if (!fitsMount(filter.boreMm, m) && !filter.fileMotorIds?.includes(m.motorId)) return false;
    if (filter.classes.size > 0 && !filter.classes.has(cls)) return false;
    if (filter.manufacturers.size > 0 && !filter.manufacturers.has(m.manufacturerAbbrev)) return false;
    if (m.manufacturerAbbrev === 'EX' && filter.exSources?.size
      && !filter.exSources.has(m.exSource ?? 'snapshot')) return false;
    if (!filter.includeOOP && !isAvailable(m)) return false;
    if (filter.impulse && filter.impulse.size > 0 && !filter.impulse.has(impulseLetter(m))) return false;
    if (filter.propellants && filter.propellants.size > 0
      && !filter.propellants.has((m.propInfo ?? '').trim())) return false;
    // Lengths are millimetres in the catalog, metres in the app.
    if (filter.maxLengthM != null && m.length / 1000 > filter.maxLengthM + 1e-9) return false;
    if (!inWindow(m.burnTimeS, filter.burnS)) return false;
    if (!inWindow(m.totImpulseNs, filter.impulseNs)) return false;
    if (text && !matchesMotorText(m, text, motors)) return false;
    return true;
  });
}

/** Base population shared by the browser table and its filter counts. */
function mountFilterRows(boreMm: number, includeOOP: boolean, motors: MotorDbEntry[], fileMotorIds?: readonly string[]): MotorDbEntry[] {
  return filterMotors({ boreMm, includeOOP, fileMotorIds, manufacturers: new Set(), classes: new Set(), text: '' }, motors);
}

export type MotorSortKey =
  | 'designation' | 'manufacturerAbbrev' | 'diameter' | 'length'
  | 'burnTimeS' | 'totImpulseNs' | 'avgThrustN' | 'totalWeightG';

export function sortMotors(
  motors: MotorDbEntry[],
  key: MotorSortKey,
  dir: 1 | -1,
): MotorDbEntry[] {
  // The Motor column shows the DISPLAY designation, so sort what's shown
  // (Cesaroni's raw "381I224" would otherwise order by impulse prefix).
  const val = (m: MotorDbEntry) => key === 'designation'
    ? displayDesignation(m.designation, m.manufacturerAbbrev)
    : key === 'manufacturerAbbrev' ? displayMotorManufacturer(m) : m[key];
  return [...motors].sort((a, b) => {
    const av = val(a);
    const bv = val(b);
    const cmp = typeof av === 'string' && typeof bv === 'string'
      ? av.localeCompare(bv)
      : (Number(av) || 0) - (Number(bv) || 0);
    return cmp !== 0 ? cmp * dir : a.designation.localeCompare(b.designation);
  });
}

/**
 * Desktop-file manufacturer names that are NOT a prefix of our thrustcurve
 * abbreviation, so the generic prefix rule in {@link manufacturerMatches}
 * cannot pair them. Keys are normalized (lower-case, alphanumerics only).
 *
 * Only names that actually appear in a writer's own maker table are listed —
 * OpenRocket's Manufacturer table, RockSim's EngineVendors.dat, RASAero's
 * engine codes: an alias nobody writes is a liability, because a wrong one
 * silently steers a match to the wrong vendor's curve.
 *
 * The second group is the rest of that table (24.12, Manufacturer.java), added
 * in audit 2026-09-23: the prefix rule cannot reach them either, and a name
 * that pairs with nothing cannot steer a match at all. RockSim files write some
 * of them: four of the owner's files have a simulation naming Cesaroni's I170
 * under “CSR”, which resolved to AeroTech's 54 mm I170G, and eight Public
 * Missiles 54 mm designs name Hypertek's J150 and J250 under “HT”, which
 * resolved to Cesaroni's 38 mm J150 and AeroTech's J250FJ. The one-letter
 * names (A, E, H, K, P, Q) are left to the prefix rule, where every maker they
 * begin already pairs; an alias would pick one of them.
 *
 * A lookupTable, because the key is a FILE's manufacturer text: on a plain
 * object `constructor` reads back as a function (audit 2026-09-22 — inert
 * here only because the read is an `===` compare).
 */
const MANUFACTURER_ALIASES: Record<string, string> = lookupTable({
  publicmissiles: 'pml',
  publicmissilesltd: 'pml',
  rcsrocketmotorcomponents: 'aerotech',
  aerotechrcs: 'aerotech',
  ctc: 'cesaroni',
  cti: 'cesaroni',
  westcoasthybrids: 'wch',
  propulsionpolymers: 'pp',
  rocketvision: 'rv',
  skyrippersystems: 'skyr',
  skyripper: 'skyr',
  animalmotorworks: 'amw',
  amwprox: 'amw',
  // The rest of OpenRocket's table (see above).
  at: 'aerotech',
  arms: 'aerotech',
  atrms: 'aerotech',
  aerorms: 'aerotech',
  aerotrms: 'aerotech',
  arcs: 'aerotech',
  atrcs: 'aerotech',
  aerorcs: 'aerotech',
  aerotrcs: 'aerotech',
  rcsa: 'aerotech',
  rcsat: 'aerotech',
  rcsaero: 'aerotech',
  rcsaerot: 'aerotech',
  rcsaerotech: 'aerotech',
  aapogee: 'aerotech',
  atapogee: 'aerotech',
  aeroapogee: 'aerotech',
  aerotapogee: 'aerotech',
  isp: 'aerotech',
  ahr: 'alpha',
  aw: 'amw',
  animal: 'amw',
  cs: 'cesaroni',
  csr: 'cesaroni',
  pro38: 'cesaroni',
  abc: 'cesaroni',
  cr: 'contrail',
  em: 'ellis',
  gr: 'gorilla',
  ht: 'hypertek',
  kat: 'kba',
  // “Kosdon by AeroTech” is not here, though thrustcurve.org calls KBA that:
  // it is OpenRocket's name for its ONE maker of both, the prefix rule pairs it
  // with Kosdon, and MAKER_FAMILIES with KBA. As an alias to KBA it named KBA
  // as firmly as Kosdon, and “I170” under it took KBA's I170S (374 Ns), where
  // v0.138 found Kosdon's I170DH (433 Ns) (third review of the audit).
  lr: 'loki',
  publicmissileslimited: 'pml',
  prop: 'pp',
  propulsion: 'pp',
  rt: 'ratt',
  rtw: 'ratt',
  rr: 'roadrunner',
  sr: 'skyr',
  srs: 'skyr',
  wcr: 'wch',
  westcoast: 'wch',
  westcoasthybrid: 'wch',
  // The writers' own tables (second review of the audit): most of the corpus
  // is RockSim files, and RockSim writes the codes in its EngineVendors.dat
  // (RockSim 11, Data/). Its Aerotech row is AT, A, Aero Tech, Aero, AEROT,
  // AT-SU, AT-RMS, AT-EJ, A-RMS, A-J, A-M, A-WL, AT-MWL; the ones below are the
  // ones nothing else paired. PK-12 Onyx.RKT's F25 under “A-WL” opened with a
  // note saying the file named another maker than AeroTech, and E15, H70 and
  // G40 under it loaded RV's E15, RATT's H70 hybrid and Estes's G40. A-M is
  // left out: it normalises to AMW's own “AM” in the same table. Kosdon's row
  // is TRM, K, KOS, KTRM, KOS-TRM. RASAero writes Gorilla as “GM”
  // (rasaeroFile.ts RASAERO_MFG), and ThreeCarbYen-2018.CDX1's M745WC opened
  // with the same false note. “Kosdon-by-Aerot”, RockSim's 15-character cut
  // of “Kosdon-by-Aerotech”, needs no alias, for the reason “Kosdon by
  // AeroTech” has none (above).
  atsu: 'aerotech',
  atej: 'aerotech',
  aj: 'aerotech',
  awl: 'aerotech',
  atmwl: 'aerotech',
  trm: 'kosdon',
  ktrm: 'kosdon',
  kostrm: 'kosdon',
  gm: 'gorilla',
});

const normName = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const longestMakerAlias = Math.max(...Object.keys(MANUFACTURER_ALIASES).map(alias => alias.length));

const exMakerKey = (name: string): string => name.normalize('NFC').toLowerCase().replace(/[\p{White_Space}\p{P}]/gu, '');

/**
 * Two spellings of one maker of an imported motor: equal apart from case, spaces and punctuation,
 * in any script. No alias, code or prefix: the curves are the user's own, and "Alpha Hybrids" is not
 * "Alpha Rocketry". (The catalogue's comparison, run per library entry, took 40 s for 900 motors.)
 */
export function sameExManufacturer(a: string, b: string): boolean {
  if (a.trim().toLowerCase() === b.trim().toLowerCase()) return true;
  const key = exMakerKey(a);
  return key !== '' && key === exMakerKey(b);
}

/**
 * Does the manufacturer a design file names refer to this catalog entry's
 * vendor?
 *
 * The file carries desktop OpenRocket's full name ("Public Missiles Ltd.") and
 * the bundled catalog carries thrustcurve.org's abbreviation ("PML"), so exact
 * equality answers almost nothing. The prefix rule covers the common shape
 * ("Estes Industries" → "Estes", "Cesaroni Technology" → "Cesaroni"); the
 * alias table above covers the ones it cannot reach.
 *
 * A mis-paired alias sends a flight to another vendor's thrust curve, which is
 * a wrong number, not a cosmetic slip. motorDb.test.ts holds the pairings
 * directly, and motorMatch.test.ts through findDbMotor (the Public Missiles
 * G80T, the 'unknown'/'custom' sentinels). Exported for motorMatch, which asks
 * it whether the row a reference loaded is the maker the file names.
 */
export function manufacturerMatches(fileName: string | undefined, abbrev: string, designation?: string): boolean {
  const name = normName(fileName ?? '');
  return makerStanding(name, normName(abbrev)) > 0 || matchesAeroTechQJet(name, abbrev, designation);
}

// Older files name AeroTech for Q-Jets now catalogued under Quest.
function matchesAeroTechQJet(name: string, abbrev: string, designation?: string): boolean {
  return designation !== undefined && isQuestQJet(abbrev, designation) && makerStanding(name, 'aerotech') === 2;
}

/** A weighing needs an unambiguous maker, even if the file matcher can rank several. */
export function sameMotorManufacturer(fileName: string, abbrev: string, designation?: string): boolean {
  const name = normName(fileName);
  const maker = matchesAeroTechQJet(name, abbrev, designation) ? 'aerotech' : normName(abbrev);
  if (maker && name === maker) return true;
  const matchesOther = (other: string) => other !== maker && makerStanding(name, other) > 0;
  // The documented merged makers compete even if a live snapshot lacks one.
  return makerStanding(name, maker) === 2
    && !MAKER_FAMILIES.some(family => family.some(matchesOther))
    && ![...new Set(getCatalogue().map(m => m.manufacturerAbbrev))].some(m => matchesOther(normName(m)));
}

/** A file spelling can leave more than one maker possible even with a ranked match. */
export function ambiguousMotorManufacturer(fileName: string): boolean {
  const name = normName(fileName);
  const abbrevs = new Set(getCatalogue().map(m => m.manufacturerAbbrev));
  const makers = new Set([...MAKER_FAMILIES.flat(), ...Array.from(abbrevs, normName)]);
  if (makers.has(name)) return false;
  let matches = 0;
  for (const maker of makers) {
    if (makerStanding(name, maker) > 0 && ++matches > 1) return true;
  }
  return false;
}

/**
 * {@link manufacturerMatches} with how: 2 the name pairs with this maker, 1
 * only with another of its {@link MAKER_FAMILIES}, 0 neither. The matcher
 * ranks 2 above 1 last of all, just before production status: “I170” under
 * Kosdon is Kosdon's I170DH, as in v0.138, with KBA's I170S named beside it,
 * where the family alone took KBA's on catalogue order (third review of the
 * audit).
 */
function makerStanding(a: string, b: string): 0 | 1 | 2 {
  // 'unknown' is our own reader's fallback and 'custom' our old writer's —
  // sentinels, not manufacturers, and they must never steer a match.
  if (!a || a === 'unknown' || a === 'custom') return 0;
  if (!b) return 0;
  const alias = a.length <= longestMakerAlias ? MANUFACTURER_ALIASES[a] : undefined;
  const pairs = (x: string): boolean => a.startsWith(x) || x.startsWith(a) || alias === x;
  if (pairs(b)) return 2;
  return MAKER_FAMILIES.find((f) => f.includes(b))?.some((o) => o !== b && pairs(o)) ? 1 : 0;
}

/**
 * Catalogue makers a design file cannot tell apart, so a name that pairs with
 * one pairs with all. thrustcurve.org keeps Kosdon's own motors (“Kosdon”) and
 * AeroTech's remakes of them (“KBA”) apart; desktop OpenRocket files K, KBA,
 * K-AT, KOS, KOSDON, KOSDON/AT and KOSDON/AEROTECH under the one maker
 * (Manufacturer.java, 24.12), and so do the files it writes. Kept apart here,
 * “I170S” under Kosdon opened on Kosdon's Dirty Harry I170DH (433 Ns) rather
 * than KBA's I170S (374 Ns), the designation the file wrote, and “I170DH”
 * under KBA the reverse (second review of audit 2026-09-23). Normalised names.
 */
const MAKER_FAMILIES: readonly (readonly string[])[] = [['kba', 'kosdon']];

/** The separators design files write a designation with. */
const SEPARATORS = /[-\s_/]+/;

/**
 * Propellant codes design files write after a common name — RockSim's
 * “G115-WT” and “L1395BS”, RASAero's “N2501-WH-P”, “M900LR” — mapped to the
 * propellants thrustcurve.org records for the rows (`propInfo`). Cesaroni's
 * catalogue designation carries the impulse and the delay (“141G115-13A”) but
 * not the propellant, so without this a file naming one matches nothing. A
 * code matches ANY maker's row catalogued with a propellant it names, so “CL”
 * also reads AeroTech's Classic and “SK” AMW's Skidmark (the owner's
 * “K1075-SK”, filed under Cesaroni, is AMW's 2245K1075-P: RockSim 11's own
 * motor list carries K1075SK under Animal Motor Works only, and neither it nor
 * thrustcurve.org has a Cesaroni K1075).
 *
 * CESARONI'S, pinned from the corpus, not from memory (audit 2026-09-23):
 * every code is written after a common name Cesaroni catalogues ONCE, so the
 * reference can mean only that row, and in every such reference the row's
 * propellant is the one listed here — bs 49 references, wh 48, rl 46, cl 45,
 * wt 43, sk 42, ss 41, im 31, vm 25, gr 17, my 13, cs 7, pk 6 (the owner's
 * RockSim collection and the tester uploads, 1,070 files). The references that
 * DISAGREE with their only row are left unmatched rather than flown on another
 * propellant: E31WH, F30WH, G65WH and G107WH name White where the row is White
 * Thunder, and M2505CL Classic where it is White Thunder.
 *
 * LOKI'S AND AMW'S, added in the review of that audit, are the codes their own
 * catalogue designations carry, and in every shipped row that has both the
 * code and a propellant the two agree: Loki's “G80-LW”, “H100-SF”, “M1650LC”
 * (20 Loki White rows, 11 Loki Red, 11 Spitfire, 9 Loki Blue, 7 Cocktail — one
 * of them LC — and 1 Ice Blue), AMW's “BB-54-1050”, “WT-54-1750” (White Wolf,
 * which AMW writes WT as well as WW, so “wt” names both). Without them a
 * common name the maker catalogues twice could only be guessed between, and
 * “M3000LR” under Loki, whose only M3000 is Loki White, would open on it.
 *
 * “G69-Classic” under Cesaroni is left unmatched too, though not by this
 * table: Cesaroni's only G69 is Skidmark, and findDbMotor keeps a reference
 * whose maker catalogues its common name to that maker (it resolved to SkyR's
 * 29 mm G69 hybrid until the review of the audit). “DT” (Dual Thrust) is read by
 * {@link namesPropellant}, not here: it is the second half of two catalogue
 * propellants, “Classic/Dual Thrust” and “Imax/Dual Thrust”, and no common
 * name carries both.
 *
 * Exported for the test that holds each name to the shipped catalogue — a
 * propellant thrustcurve.org renames would otherwise stop matching silently.
 */
export const PROPELLANT_CODES: Record<string, readonly string[]> = lookupTable({
  bs: ['Blue Streak'],
  cl: ['Classic'],
  cs: ['C-Star'],
  gr: ['Green3'],
  im: ['Imax'],
  my: ['Mellow'],
  pk: ['Pink'],
  rl: ['Red Lightning'],
  sk: ['Skidmark'],
  ss: ['Smoky Sam'],
  vm: ['Vmax'],
  wh: ['White'],
  wt: ['White Thunder', 'White Wolf'],
  // Loki's
  lw: ['Loki White'],
  lr: ['Loki Red'],
  lb: ['Loki Blue'],
  sf: ['Spitfire'],
  ct: ['Cocktail'],
  lc: ['Cocktail'],
  ib: ['Ice Blue'],
  // AMW's
  bb: ['Blue Baboon'],
  gg: ['Green Gorilla'],
  rr: ['Red Rhino'],
  st: ['Super Tiger'],
  ww: ['White Wolf'],
});

/**
 * Does `named` — what a file writes after a designation, lower-cased with its
 * separators gone — name this catalogue propellant? A code from
 * {@link PROPELLANT_CODES}, the name spelled out (“classic”, “vmax”, “c-star”),
 * or “dt” / “dual thrust” for either of Cesaroni's Dual Thrust propellants.
 */
function namesPropellant(named: string, propInfo: string): boolean {
  return (PROPELLANT_CODES[named]?.includes(propInfo) ?? false)
    || named === normName(propInfo)
    || ((named === 'dt' || named === 'dualthrust') && /\/dual thrust$/i.test(propInfo));
}

/** Every propellant name the catalogue carries, normalised; one set per catalogue array. */
const catalogPropellantNames = new WeakMap<MotorDbEntry[], Set<string>>();
function namesAnyPropellant(named: string, motors: MotorDbEntry[]): boolean {
  if (PROPELLANT_CODES[named] !== undefined || named === 'dt' || named === 'dualthrust') return true;
  let names = catalogPropellantNames.get(motors);
  if (!names) {
    names = new Set(motors.map((m) => normName(m.propInfo ?? '')).filter((n) => n !== ''));
    catalogPropellantNames.set(motors, names);
  }
  return names.has(named);
}

/** A delay token: “14a”, “7”, “p” (plugged). */
const isDelayToken = (t: string): boolean => t === 'p' || /^\d+[a-z]?$/.test(t);

function leftoverName(rest: string): string {
  const glued = rest !== '' && !SEPARATORS.test(rest.charAt(0));
  return rest.split(SEPARATORS)
    .filter((t, i) => t !== '' && !isDelayToken(t) && !(/^[sml]$/.test(t) && !(glued && i === 0)))
    .join('');
}

/**
 * What a file's designation adds after the part of it that is this row's
 * catalogue designation (“h128w” in “h128w-14a”): only a delay; the row's own
 * propellant; a propellant the row is NOT catalogued with; or letters this
 * cannot read. A row with no propellant recorded can neither confirm nor
 * contradict one — Cesaroni's old H153 and I205 are the Classic reloads the
 * owner's files name as “H153-Classic” and “I205-Classic” — so a propellant
 * after it reads as unread, except on a hybrid, which burns no solid
 * propellant to name (“G69-Classic” is not SkyR's G69 hybrid). AeroTech's
 * S/M/L delays count as delays only after a separator — glued, “J280SS” would
 * read Kosdon's J280S as a J280S at an S delay.
 */
function readLeftover(named: string, m: MotorDbEntry, motors: MotorDbEntry[]): 'delay' | 'agrees' | 'contradicts' | 'unread' {
  if (named === '') return 'delay';
  const prop = m.propInfo ?? '';
  // “white” agrees with AeroTech's White Lightning: a spelled-out word the
  // row's propellant begins with is the row's propellant written short.
  if (prop && (namesPropellant(named, prop) || (named.length >= 4 && normName(prop).startsWith(named)))) return 'agrees';
  if (!namesAnyPropellant(named, motors)) return 'unread';
  return prop || m.type === 'hybrid' ? 'contradicts' : 'unread';
}

/**
 * Does `want` name this row by its common name followed by the propellant the
 * row is catalogued with? “g115-wt” names Cesaroni's 141G115-13A (G115, White
 * Thunder); “h160-cl” names its 312H160-12A and not the 220H160-14A, both H160s
 * but Classic and Skidmark, 312 against 220 Ns. After the common name — which
 * may not be cut short of a digit — the delay tokens (“14a”, “p”) are dropped
 * and what is left must name the row's propellant ({@link namesPropellant}). A
 * suffix that names no propellant, or one this cannot read, matches nothing.
 * `'name'` when it is the propellant's own name written out (“I285Redline”),
 * `'code'` for a code or Dual Thrust's “dt” (“G115-WT”), null for no match.
 */
function namesByCommonAndPropellant(want: string, m: MotorDbEntry): 'name' | 'code' | null {
  const common = m.commonName.toLowerCase();
  if (!common || !m.propInfo || !prefixWithoutSplit(common, want)) return null;
  const named = want.slice(common.length).split(SEPARATORS)
    .filter((t) => t !== '' && !isDelayToken(t))
    .join('');
  if (named === '' || !namesPropellant(named, m.propInfo)) return null;
  return named === normName(m.propInfo) ? 'name' : 'code';
}

/** What {@link matchDbMotor} found, and how firmly. */
export interface DbMotorMatch {
  motor: MotorDbEntry;
  /** A narrow historical policy, surfaced by motorMatch beside the loaded row. */
  reason?: string;
  /** Only substituted after its curve has actually loaded successfully. */
  curveEquivalent?: MotorDbEntry;
  /**
   * How the designation matched (see findDbMotor): 0 exact, 1 a designation
   * with only a delay or the row's own propellant between them, or the common
   * name alone or with a delay, 2 the common name and the row's propellant, 3 a
   * designation followed by letters nothing could read, 4 the file's maker's
   * only row of that common name, followed by letters nothing could read.
   */
  tier: number;
  /** Length changed the otherwise tied pick; historical "kept" copy does not apply. */
  lengthPicked?: true;
  /** A unique digest owner established the row, so length adds no identity warning. */
  digestPicked?: true;
  /** Considered rows fitting the file length, even if another identity key ranks them lower. */
  lengthAlternatives?: MotorDbEntry[];
  /** Current versions of a loaded OOP row; disclosure only, never selection. */
  productionAlternatives?: MotorDbEntry[];
  /**
   * Other rows that matched exactly as well — same tier, same standing with the
   * file's manufacturer, same fit to the delay it names — and are a different
   * motor (materially different dimensions, impulse, mass or propellant/type).
   * A unique matching file length can settle an otherwise equal ranking;
   * otherwise production status and catalogue order decide, which is a guess,
   * and the open says so (motorMatch). The reviewed J360SK collision also includes a
   * plausible candidate from another tier, whose catalogue propellant is absent.
   */
  rivals: MotorDbEntry[];
}

/**
 * Does a catalogue row agree with the total impulse a file's designation
 * states before its common name (“217-H135-WH-12A”, {@link IMPULSE_PREFIX})?
 * Within 10 % of the row's total impulse, or equal to the row's own prefix:
 * the catalogue's prefixes stand up to 8.1 % off its own impulse figures (WCH's
 * 246H100-P, 266 Ns; Cesaroni's 266H125-12A, 285.6 Ns), and two rows of one
 * common name that the prefix has to tell apart are further apart than that —
 * Cesaroni's Skidmark H123s are 176 and 232 Ns, its H160s 220 and 312.
 */
function impulseAgrees(m: MotorDbEntry, ns: number): boolean {
  return Math.abs(m.totImpulseNs - ns) <= 0.1 * ns || impulsePrefixOf(m) === ns;
}

/** The total impulse a catalogue designation states before its common name (“381I224-15A”), if it does. */
function impulsePrefixOf(m: MotorDbEntry): number | undefined {
  const p = IMPULSE_PREFIX.exec(m.designation)?.[1];
  return p === undefined ? undefined : Number(p);
}

/** Historical names whose catalogue identity requires physical evidence. */
export function evidenceGatedMotorId(designation: string, manufacturer?: string): string | null {
  const want = designation.trim();
  return isE31Conflict(want) && manufacturerMatches(manufacturer ?? '', 'Cesaroni')
    ? MOTOR_MATCH_POLICY.whiteThunderE31
    : /^k700[- _]*bb$/i.test(want) && (manufacturerMatches(manufacturer ?? '', 'Cesaroni') || manufacturerMatches(manufacturer ?? '', 'AMW'))
      ? MOTOR_MATCH_POLICY.blackBearK700 : null;
}

/**
 * Our manufacturer names → RASAero's engine-file abbreviations, transcribed
 * from the desktop's RASAeroCommonConstants.OPENROCKET_TO_RASAERO_MANUFACTURER
 * (24.12, lines 419-468). Keys are matched against the desktop Manufacturer
 * registry's alternate names AND the thrustcurve.org abbrevs our motor
 * database uses (measured from the live metadata endpoint), normalized:
 * uppercase, periods/commas stripped, whitespace collapsed.
 */
const RASAERO_MFG: Array<[abbrev: string, names: string[]]> = [
  ['AT', ['AEROTECH', 'AT', 'ISP']],
  ['ES', ['ESTES', 'ESTES INDUSTRIES', 'ES', 'E']],
  ['AP', ['APOGEE', 'APOGEE COMPONENTS', 'AP']],
  ['QU', ['QUEST', 'QUEST AEROSPACE', 'QU', 'Q']],
  ['CTI', ['CESARONI', 'CESARONI TECHNOLOGY', 'CESARONI TECHNOLOGY INC',
    'CESARONI TECHNOLOGY INCORPORATED', 'CTI', 'CES', 'PRO38']],
  ['EM', ['ELLIS', 'ELLIS MOUNTAIN', 'EM']],
  ['Contrail', ['CONTRAIL', 'CONTRAIL ROCKETS', 'CONTRAIL ROCKET', 'CR']],
  ['RV', ['ROCKETVISION', 'ROCKETVISION FLIGHT-STAR', 'ROCKET VISION', 'RV']],
  ['RR', ['ROADRUNNER', 'ROADRUNNER ROCKETRY', 'RR']],
  ['SRS', ['SKYR', 'SKY RIPPER', 'SKYRIPPER', 'SKY RIPPER SYSTEMS', 'SRS']],
  ['LR', ['LOKI', 'LOKI RESEARCH', 'LR']],
  ['PML', ['PML', 'PUBLIC MISSILES', 'PUBLIC MISSILES LTD', 'PUBLIC MISSILES LIMITED']],
  ['KBA', ['KBA', 'KOSDON BY AEROTECH', 'KOSDON/AT', 'KOSDON/AEROTECH', 'K-AT']],
  ['GM', ['GORILLA', 'GORILLA ROCKET MOTORS', 'GORILLA MOTORS', 'GM']],
  ['RTW', ['RATT', 'RATT WORKS', 'RTW', 'RT']],
  ['HT', ['HYPERTEK', 'HT']],
  ['AMW', ['AMW', 'ANIMAL MOTOR WORKS', 'ANIMAL']],
  ['AMW/ProX', ['AMW PROX', 'AMW/PROX']],
  ['WCH', ['WCH', 'WEST COAST HYBRIDS']],
  ['LR-EX', ['LR-EX', 'LOKI RESEARCH EX']],
  ['DEAP-EX', ['DEAP-EX', 'DEREK DEVILLE DEAP EX']],
  ['Hist', ['HIST', 'HISTORICAL']],
  ['NoThrust', ['NOTHRUST']],
];
const RASAERO_MFG_LOOKUP: Record<string, string> = lookupTable(Object.fromEntries(
  RASAERO_MFG.flatMap(([abbrev, names]) => names.map((n) => [n, abbrev]))));

/**
 * The RASAero abbreviation for one of our manufacturer strings (thrustcurve
 * abbrev, .ork/.eng full name, or an already-RASAero abbreviation), or null
 * when RASAero doesn't document the maker.
 */
export function rasaeroManufacturerAbbrev(mfg: string | undefined): string | null {
  if (!mfg) return null;
  const n = mfg.trim().toUpperCase().replace(/[.,]/g, '').replace(/\s+/g, ' ');
  // The desktop registers AeroTech under A/AT/AERO/AEROTECH × -RMS/-RCS/RCS-/
  // -APOGEE combinations; a prefix test covers them without enumerating.
  if (n.startsWith('AEROTECH') || n.startsWith('AT-') || n.startsWith('RCS-')) return 'AT';
  return RASAERO_MFG_LOOKUP[n] ?? null;
}

interface RasaeroMotorName {
  maker: string;
  name: string;
  diameterMm: number;
  lengthMm: number;
  common: string;
}
export interface RasaeroMotorNames {
  byMaker: ReadonlyMap<string, readonly RasaeroMotorName[]>;
  written: WeakMap<MotorDbEntry[], Map<string, Map<string, MotorDbEntry[]>>>;
}
export let rasaeroNames: RasaeroMotorNames | undefined;
let loadingRasaeroNames: Promise<void> | undefined;
/** The last attempt failed. A list that is still loading, or that nobody asked for yet, is no reason for a warning. */
export let rasaeroNamesFailed = false;

export function rasaeroMotorNamesReady(): boolean { return rasaeroNames !== undefined; }

/** Load on the first .CDX1 open, save or preview. The reader and writer stay synchronous. */
export function loadRasaeroMotorNames(): Promise<void> {
  loadingRasaeroNames ??= import('../data/rasaeroMotorNames.json').then(({ default: data }) => {
    const byMaker = new Map<string, RasaeroMotorName[]>();
    for (const [maker, name, diameterMm, lengthMm] of data.motors as [string, string, number, number][]) {
      const rows = byMaker.get(maker) ?? [];
      rows.push({ maker, name, diameterMm, lengthMm, common: commonRasaeroDesignation(name, maker) });
      byMaker.set(maker, rows);
    }
    rasaeroNames = { byMaker, written: new WeakMap() };
    rasaeroNamesFailed = false;
  }).catch(cause => {
    loadingRasaeroNames = undefined;
    rasaeroNamesFailed = true;
    throw new Error('The RASAero motor list could not be loaded.', { cause });
  });
  return loadingRasaeroNames;
}

// CDX1-NAMES-1: OpenRocket's common designation, with the catalogue's maker-specific spellings.
function withoutHighPowerPrefix(name: string, maker: string): string {
  return maker === 'AT' || maker === 'LR' ? name.replace(/^HP-/i, '') : name;
}

function commonRasaeroDesignation(name: string, maker: string): string {
  let normalized = withoutHighPowerPrefix(name.trim(), maker).replace(/-(?:[0-9]+|[Pp])$/, '').replace(/\s+/g, '').toUpperCase();
  if (maker === 'HT' && /^\d+CC[A-Z0-9]+-[A-Z]\d+[A-Z]*$/.test(normalized)) {
    normalized = normalized.slice(normalized.lastIndexOf('-') + 1);
  }
  return /^[0-9]*[ -]*([A-Z][0-9]+)/.exec(normalized)?.[1] ?? normalized;
}

type RasaeroNameMatch = { kind: 'exact' | 'common'; entry: RasaeroMotorName }
  | { kind: 'missing' } | { kind: 'ambiguous'; entries: RasaeroMotorName[] };

// CDX1-NAMES-2: use the writer's OpenRocket motorDimensionsMatch tolerance in both directions (mm).
export function fitsRasaeroCase(entry: RasaeroMotorName, diameterMm: number, lengthMm: number): boolean {
  return Math.abs(diameterMm - entry.diameterMm) <= Math.max(1, diameterMm * 0.02)
    && Math.abs(lengthMm - entry.lengthMm) <= Math.max(3, lengthMm * 0.02);
}

export function rasaeroCatalogueMotor(motor: { designation: string; manufacturer?: string }, maker: string, catalogue: MotorDbEntry[]): MotorDbEntry | undefined {
  return catalogue.find(row => row.designation === motor.designation && rasaeroManufacturerAbbrev(row.manufacturerAbbrev) === maker);
}

export function cdx1MotorName(
  motor: { designation: string; manufacturer?: string; diameter?: number; length?: number; exMotorId?: string },
  names = rasaeroNames,
  row?: MotorDbEntry,
): RasaeroNameMatch {
  const maker = rasaeroManufacturerAbbrev(motor.manufacturer);
  if (!maker) return { kind: 'missing' };
  const rows = names?.byMaker.get(maker);
  if (!rows) return { kind: 'missing' };
  const exact = rows.find(row => row.name === motor.designation);
  if (exact) return { kind: 'exact', entry: exact };
  const diameter = (motor.diameter ?? 0) * 1000, length = (motor.length ?? 0) * 1000;
  if (!Number.isFinite(diameter) || diameter <= 0 || !Number.isFinite(length) || length <= 0) return { kind: 'missing' };
  const fits = (row: RasaeroMotorName) => fitsRasaeroCase(row, diameter, length);
  const withoutPrefix = withoutHighPowerPrefix(motor.designation, maker);
  if (withoutPrefix !== motor.designation) {
    const unprefixed = rows.find(row => row.name === withoutPrefix && fits(row));
    if (unprefixed) return { kind: 'common', entry: unprefixed };
  }
  const own = motor.exMotorId === undefined
    ? rasaeroCatalogueMotor(motor, maker, MOTOR_DB) ?? row ?? rasaeroCatalogueMotor(motor, maker, getCatalogue())
    : undefined;
  // CDX1-NAMES-1: AMW case codes name the propellant. White Wolf is WW in this
  // construction, so a legacy WT code still has to pass the common-name rule.
  const amwCode = maker === 'AMW' ? /^([A-Z]{2})-\d+-\d+$/.exec(motor.designation)?.[1] : undefined;
  const common = amwCode && own ? commonRasaeroDesignation(own.commonName, maker)
    : commonRasaeroDesignation(motor.designation, maker);
  const propellant = own?.propInfo;
  if (amwCode && propellant && PROPELLANT_CODES[amwCode.toLowerCase()]?.includes(propellant)
    && !(amwCode === 'WT' && propellant === 'White Wolf')) {
    const coded = rows.filter(row => row.name === common + amwCode && fits(row));
    if (coded.length === 1) return { kind: 'common', entry: coded[0]! };
  }
  const matches = rows.filter(row => row.common === common && fits(row));
  if (matches.length === 1) {
    const entry = matches[0]!;
    // CDX1-NAMES-1: a live update or reduced lookup must not hide a shipped propellant conflict.
    const sibling = MOTOR_DB.some(row => row.motorId !== own?.motorId && row.commonName === (own?.commonName ?? common)
      && row.propInfo !== own?.propInfo && rasaeroManufacturerAbbrev(row.manufacturerAbbrev) === maker
      && fitsRasaeroCase(entry, row.diameter, row.length));
    return sibling ? { kind: 'missing' } : { kind: 'common', entry };
  }
  return matches.length ? { kind: 'ambiguous', entries: matches } : { kind: 'missing' };
}

/** CDX1-NAMES-2: index the writer's decisions for the rows available to this lookup. */
function writtenCdx1Motors(names: RasaeroMotorNames, catalogue: MotorDbEntry[], maker: string): ReadonlyMap<string, MotorDbEntry[]> {
  let byMaker = names.written.get(catalogue);
  if (!byMaker) names.written.set(catalogue, byMaker = new Map());
  const cached = byMaker.get(maker);
  if (cached) return cached;
  const byName = new Map<string, MotorDbEntry[]>();
  for (const row of catalogue) {
    if (rasaeroManufacturerAbbrev(row.manufacturerAbbrev) !== maker) continue;
    const match = cdx1MotorName({ designation: row.designation, manufacturer: row.manufacturerAbbrev,
      diameter: row.diameter / 1000, length: row.length / 1000 }, names, row);
    if (match.kind !== 'exact' && match.kind !== 'common') continue;
    const written = byName.get(match.entry.name) ?? [];
    written.push(row);
    byName.set(match.entry.name, written);
  }
  byMaker.set(maker, byName);
  return byName;
}

function rasaeroCaseCandidates(entry: MotorMatchContext['rasaeroCase'], catalogue: MotorDbEntry[]) {
  if (!entry || !rasaeroNames) return undefined;
  const written = writtenCdx1Motors(rasaeroNames, catalogue, entry.maker).get(entry.name);
  if (!written) return undefined;
  const listed = rasaeroNames.byMaker.get(entry.maker)?.filter(row => row.name === entry.name);
  const fitting = written.filter(row => listed?.some(name => fitsRasaeroCase(name, row.diameter, row.length)));
  return { written, fitting };
}

export function rasaeroCaseMotorIds(entry: MotorMatchContext['rasaeroCase'], catalogue = getCatalogue()): string[] | undefined {
  const candidates = rasaeroCaseCandidates(entry, catalogue);
  return candidates && (candidates.fitting.length ? candidates.fitting : candidates.written).map(row => row.motorId);
}

/**
 * Finds the bundled-DB motor a design file refers to, with how firmly it was
 * found. {@link findDbMotor} is this without the detail.
 */
interface MotorMatchIdentity {
  digestOwners?: readonly string[];
  diameterToleranceMm?: number;
  lengthMm?: number;
  unique?: boolean;
  legacyRktDefaults?: boolean;
}

export function matchDbMotor(
  designation: string,
  diameterMm?: number,
  motors: MotorDbEntry[] = getCatalogue(),
  manufacturer?: string,
  context?: MotorMatchContext,
  units: UnitSelection = INITIAL_UNITS,
  outcome?: { conflict?: boolean },
  identity: MotorMatchIdentity = {},
): DbMotorMatch | null {
  if (outcome) outcome.conflict = false;
  const match = (rows: MotorDbEntry[], name = designation, status = outcome, settledCaseId?: string) =>
    matchDbMotorRows(name, diameterMm, rows, manufacturer, context, units, status, identity, motors, settledCaseId);
  const candidates = context?.source === 'rasaero' ? rasaeroCaseCandidates(context.rasaeroCase, motors) : undefined;
  if (candidates) {
    const { fitting } = candidates;
    const listedIds = new Set((fitting.length ? fitting : candidates.written).map(row => row.motorId));
    const written = motors.filter(m => listedIds.has(m.motorId));
    const settledCaseId = written.length === 1 && fitting.length === 1 ? fitting[0]!.motorId : undefined;
    if (written.length) {
      const ranked = match(written, designation, outcome, settledCaseId);
      if (ranked) {
        // CDX1-NAMES-2: keep the original matcher advice when case evidence picks the same motor.
        const legacy = match(motors, designation, {}, settledCaseId);
        return legacy?.motor.motorId === ranked.motor.motorId ? legacy : ranked;
      }
      if (outcome?.conflict) return null;
      // CDX1-NAMES-2: an unranked alias still identifies its sole written row.
      // Use its catalogue spelling so the common matcher can report advice.
      if (written.length === 1) return match(written, written[0]!.designation, outcome, settledCaseId);
    }
  }
  return match(motors);
}

function matchDbMotorRows(
  designation: string,
  diameterMm: number | undefined,
  motors: MotorDbEntry[],
  manufacturer: string | undefined,
  context: MotorMatchContext | undefined,
  units: UnitSelection,
  outcome: { conflict?: boolean } | undefined,
  identity: MotorMatchIdentity,
  versionCatalogue: MotorDbEntry[],
  settledCaseId: string | undefined,
): DbMotorMatch | null {
  const want = designation.trim().toLowerCase();
  if (!want) return null;
  const fits = (m: MotorDbEntry): boolean => (diameterMm === undefined || Math.abs(m.diameter - diameterMm) <= (identity.diameterToleranceMm ?? 1.5))
    && (identity.diameterToleranceMm === undefined || identity.lengthMm === undefined || Math.abs(m.length - identity.lengthMm) <= 5)
    && !(Number.isFinite(context?.mountBoreMm) && m.diameter > context!.mountBoreMm! + 1.5);
  if (identity.diameterToleranceMm !== undefined) motors = motors.filter(fits);
  const evidenceId = evidenceGatedMotorId(want, manufacturer);
  const evidenced = evidenceId && motors.find(m => m.motorId === evidenceId);
  // Never fall back to another historical identity after folded results disagree.
  if (evidenced && context?.physical && context.foldedPhysical?.length && !physicalEvidenceFits(context, evidenced)) {
    const someFit = fits(evidenced) && [context.physical, ...context.foldedPhysical].some(physical =>
      physicalEvidenceFits({ ...context, physical, foldedPhysical: undefined }, evidenced));
    // Check each record as the target: the relative tolerances must hold in
    // both directions, regardless of which simulation appeared first.
    const agree = [context.physical, ...context.foldedPhysical].every(physical =>
      physicalEvidenceFits(context, { totalWeightG: physical.motorMassG, burnTimeS: physical.burnTimeS }));
    if (someFit || !agree) {
      if (outcome) outcome.conflict = true;
      return null;
    }
  }
  if (evidenced && fits(evidenced) && physicalEvidenceFits(context, evidenced)) {
    return { motor: evidenced, tier: 2, rivals: [], reason: evidenceId === MOTOR_MATCH_POLICY.whiteThunderE31
      ? E31_CORROBORATED
      : `RockSim used K700BB for both Blue Baboon and Black Bear. The single-motor file’s stored motor mass and burn time fit the ${noticeQuantity('mass', 2.088, units)} Black Bear, so the app loaded it; check the motor.` };
  }
  const rank = (name: string, maker: string | undefined, admit: (m: MotorDbEntry) => boolean) =>
    rankMatches(name, diameterMm, motors, maker, admit, context, identity, versionCatalogue);
  const whole = rank(want, manufacturer, () => true);
  if (whole && want === 'g80' && (!manufacturer?.trim() || /^(unknown|custom)$/i.test(manufacturer.trim()))) {
    const target = motors.find(m => m.motorId === MOTOR_MATCH_POLICY.aeroTechG80);
    if (target && fits(target) && equivalentG80(whole.motor, target)) whole.curveEquivalent = target;
  }
  const policyReason = (reason: string) => {
    // A unique fitting RASAero list entry or a length-based receipt settles
    // or explains these historical name collisions.
    if (whole && whole.motor.motorId !== settledCaseId && !whole.lengthPicked && !whole.lengthAlternatives?.length) {
      whole.reason = [whole.reason, reason].filter(Boolean).join(' ');
    }
  };
  if (whole && want === 'g69' && manufacturerMatches(manufacturer ?? '', 'Cesaroni') && whole.motor.motorId === MOTOR_MATCH_POLICY.skidmarkG69) {
    policyReason('A bare Cesaroni G69 can mean the discontinued G69 Classic (132.997 N·s in RockSim), absent from this catalogue. The app kept the catalogue’s Skidmark (121.1 N·s, 11.897 N·s less); this does not confirm the motor’s identity.');
  }
  if (whole && /^k700[- _]*bb$/i.test(want) && whole.motor.motorId === MOTOR_MATCH_POLICY.blueBaboonK700) {
    policyReason('RockSim used K700BB for both Blue Baboon and Black Bear. The file does not establish Black Bear; the app kept Blue Baboon. Check the motor.');
  }
  if (whole && /^k700(?:[- _]*p)?(?:[- _]+\d+(?:\.\d+)?p?)?$/.test(want)
      && manufacturerMatches(manufacturer ?? '', 'AMW')
      && whole.motor.motorId === MOTOR_MATCH_POLICY.blackBearK700) {
    policyReason('A bare AMW K700 can mean Black Bear or Blue Baboon. The file does not establish the propellant; the app kept Black Bear. Check the motor.');
  }
  if (whole) return whole;
  // RockSim's own form for a Cesaroni reload puts the total impulse first,
  // “217-H135-WH-12A”, and nothing above reads past it (second review of audit
  // 2026-09-23: 38 references in 30 of the owner's files matched nothing). Read
  // without it, and only among rows whose impulse agrees with it — so the prefix
  // is a check on the match, and picks between two rows of one common name.
  // A row whose own designation carries that same prefix first: “117-G69” is
  // Cesaroni's 117G69-14A, not SkyR's 128 Ns G69 hybrid, which is within 10 %
  // of it and IS the designation “G69”.
  const prefixed = IMPULSE_PREFIX.exec(want);
  if (!prefixed) return null;
  const ns = Number(prefixed[1]);
  if (!Number.isFinite(ns)) return null;
  const named = want.slice(prefixed[0].length);
  // A complete impulse-first identity is stronger than a contradictory maker
  // field ONLY for a unique exact-prefix, agreeing-propellant candidate.
  const exact = motors.filter(m => impulsePrefixOf(m) === ns && fits(m) && namesByCommonAndPropellant(named, m));
  const complete = /[- _]\d+[a-z]?$/i.test(named);
  if (complete && exact.length === 1) {
    return rank(named, undefined, m => m === exact[0]);
  }
  return rank(named, manufacturer, (m) => impulsePrefixOf(m) === ns)
    ?? rank(named, manufacturer, (m) => impulseAgrees(m, ns));
}

/** matchDbMotor for one spelling of the reference, over the rows `admit` lets in. */
function rankMatches(
  want: string,
  diameterMm: number | undefined,
  motors: MotorDbEntry[],
  manufacturer: string | undefined,
  admit: (m: MotorDbEntry) => boolean,
  context?: MotorMatchContext,
  identity: MotorMatchIdentity = {},
  versionCatalogue: MotorDbEntry[] = motors,
): DbMotorMatch | null {
  const name = normName(manufacturer ?? '');
  const standings = new Map<string, number>();
  const standing = (abbrev: string): number => {
    let value = standings.get(abbrev);
    if (value === undefined) {
      value = makerStanding(name, normName(abbrev));
      standings.set(abbrev, value);
    }
    return value;
  };
  const looseWant = loose(want);
  // A long spelling can still match via separators, delay tokens or a recognized
  // prefix. Parse the suffix once at each offset shared by catalogue rows.
  const leftovers = new Map<number, string>();
  const leftoverAt = (offset: number, row: MotorDbEntry) => {
    let named = leftovers.get(offset);
    if (named === undefined) {
      named = leftoverName(want.slice(offset));
      leftovers.set(offset, named);
    }
    return readLeftover(named, row, motors);
  };
  const purchase = verifiedPurchaseAliases(versionCatalogue, want, identity.legacyRktDefaults);
  // A catalogue designation begins the reference. One with no digit in it —
  // Quest's “MICRO_MAXX_II” — is still a whole designation, so it may begin
  // “MICRO_MAXX_II-1”; prefixWithoutSplit refuses a digit-free short side
  // because a bare impulse letter or a propellant word is no designation.
  const begins = (d: string): boolean => (/\d/.test(d) ? prefixWithoutSplit(d, want) : d !== '' && want.startsWith(d));
  // The one cut between two digits allowed: the rest is the whole of the row's
  // own propellant, and that propellant begins with a digit — AeroTech's G142
  // is catalogued with “8222ALF”, so “G1428222ALF” can be written no other way
  // (third review of the audit; v0.138 found it, the no-split rule lost it).
  const gluesOwnPropellant = (d: string, m: MotorDbEntry): boolean => /^\d/.test(m.propInfo ?? '')
    && want.startsWith(d) && normName(want.slice(d.length)) === normName(m.propInfo!);
  // Rows reached by their common name and a delay alone (rank 1, below).
  const byCommon = new Set<MotorDbEntry>();
  // Rows reached by their common name and their propellant's own name (rank 2).
  const byPropellantName = new Set<MotorDbEntry>();
  const tierOf = (m: MotorDbEntry): number => {
    const raw = m.designation.toLowerCase();
    const disp = displayDesignation(m.designation, m.manufacturerAbbrev).toLowerCase();
    // Shared Estes/AeroTech purchase names keep their established reading when the maker is absent.
    const bought = purchase?.has(m) && (m.manufacturerAbbrev !== 'Estes' || standing('Estes') > 0);
    if (raw === want || disp === want || bought || loose(raw) === looseWant || loose(disp) === looseWant) return 0;
    // The file omitting the delay or propellant letter the catalog lists
    // ("I224" for "I224-15A", "h128" for "H128W") — never by cutting a number.
    if (prefixWithoutSplit(want, raw) || prefixWithoutSplit(want, disp)
      || m.commonName.toLowerCase() === want) return 1;
    // The file writing more than the catalog: read what it adds.
    const stem = [disp, raw].filter((d) => begins(d) || gluesOwnPropellant(d, m)).sort((a, b) => b.length - a.length)[0];
    const left = stem === undefined ? null : leftoverAt(stem.length, m);
    if (left === 'delay' || left === 'agrees') return 1;
    const common = m.commonName.toLowerCase();
    const afterCommon = common !== '' && prefixWithoutSplit(common, want)
      ? leftoverAt(common.length, m) : null;
    // The common name and a delay — “I150-1”, “H42-1”, “D10-3” — as firm as
    // the common name alone. Before the second review of the audit only a
    // designation could take a delay, so these matched nothing unless the digit
    // split the audit removed made them a prefix (“i150-1” of “i150-11a”).
    // Within the rank it yields to a row whose DESIGNATION the reference is
    // (below): “D10-3” is Apogee's D10 before AeroTech's D10W.
    if (afterCommon === 'delay') { byCommon.add(m); return 1; }
    const byPropellant = namesByCommonAndPropellant(want, m);
    if (byPropellant === 'name') byPropellantName.add(m);
    if (byPropellant) return 2;
    if (left === 'unread') return 3;
    // Only ever taken for the file's own maker's rows (below).
    return afterCommon === 'unread' ? 4 : -1;
  };
  const claims = motors.some((m) => {
    const common = m.commonName.toLowerCase();
    return standing(m.manufacturerAbbrev) > 0 && common !== '' && (common === want || prefixWithoutSplit(common, want));
  });
  const scored = motors
    .filter((m) => (diameterMm === undefined || Math.abs(m.diameter - diameterMm) <= (identity.diameterToleranceMm ?? 1.5)) && admit(m))
    .map((m) => { const s = standing(m.manufacturerAbbrev); return { m, tier: tierOf(m), maker: s > 0, direct: s }; })
    .filter(({ m, tier, maker }) => tier >= 0 && (tier < 4 || maker)
      // Capacity disambiguates the reviewed J360SK collision. A global filter
      // would remove correctly named F31-CL from space_ferry_1.rkt (stored
      // 24 mm tube, 29 mm motor), violating the governing no right->nothing
      // rule. Other contradictory geometry needs its own reviewed policy.
      && !(/^j360[- _]*sk$/i.test(want) && tier > 0 && Number.isFinite(context?.mountBoreMm) && m.diameter > context!.mountBoreMm! + 1.5));
  // A maker that catalogues the common name keeps the reference (see
  // findDbMotor) — unless all it has is a tier-4 guess, or nothing, and another
  // maker's row IS the designation, bar a delay. KBA and Kosdon each catalogue
  // an I170, and “I170S” under Kosdon took Kosdon's Dirty Harry I170DH (433 Ns)
  // over KBA's I170S (374 Ns), the designation the file wrote; “I170DH-11”
  // under KBA the reverse (second review of the audit). Nor when the reference
  // names a propellant every row of the maker's contradicts, and another
  // maker's row is that common name AND that propellant written out in full
  // (rank 2): RockSim files AeroTech as “A-M”, which reads as AMW's “AM”, and
  // AMW's Green Gorilla I285 shut “I285Redline” out of AeroTech's I285R, the
  // only Redline I285 and v0.138's match (third review of the audit). A code
  // alone is not enough; matchDbMotor separately admits a unique, complete
  // exact impulse-prefix identity such as “217-H135-WH-12A”.
  const ownBest = Math.min(Infinity, ...scored.filter((s) => s.maker).map((s) => s.tier));
  const keep = claims && !scored.some((s) => !s.maker
    && (s.tier <= 1 ? ownBest >= 4 : ownBest === Infinity && byPropellantName.has(s.m)));
  const candidates = keep ? scored.filter((s) => s.maker) : scored;
  if (candidates.length === 0) return null;
  // A relaxed dimension match is safe only when it leaves one possible row,
  // including rows with nearly identical impulse that are not listed as rivals.
  if (identity.unique && candidates.length !== 1) return null;
  const delayNamed = context?.explicitDelay === 'plugged' ? 'p'
    : context?.explicitDelay !== undefined ? String(context.explicitDelay)
      : want.split(SEPARATORS).slice(1).map((t) => t === 'p' ? 'p' : /^(\d+)[a-z]?$/.exec(t)?.[1]).find(Boolean);
  const fitsDelay = (m: MotorDbEntry): boolean =>
    delayNamed !== undefined && (m.delays ?? '').split(',').map((d) => d.trim().toLowerCase()).includes(delayNamed);
  const keyed = candidates.map(({ m, tier, maker, direct }) => ({ m, tier, maker, direct, delay: fitsDelay(m), named: !byCommon.has(m),
    raw: m.designation.trim().toLowerCase() === want }));
  keyed.sort((a, b) => a.tier - b.tier
    || Number(b.maker) - Number(a.maker)
    || Number(b.delay) - Number(a.delay)
    || Number(b.named) - Number(a.named)
    || b.direct - a.direct
    || Number(b.raw) - Number(a.raw)
    || Number(isAvailable(b.m)) - Number(isAvailable(a.m)));
  let best = keyed[0]!;
  // Digest ownership chooses between otherwise equivalent name/maker/delay
  // matches from the same maker, before raw spelling and availability. Unreadable/unknown/shared
  // digests establish no unique identity and leave the usual ranking intact.
  const owners = keyed.filter(k => k.tier === best.tier && k.maker === best.maker && k.delay === best.delay
    && k.named === best.named && k.direct === best.direct
    && identity.digestOwners?.includes(k.m.motorId) && manufacturerMatches(k.m.manufacturerAbbrev, best.m.manufacturerAbbrev));
  if (owners.length === 1) best = owners[0]!;
  const digestPicked = owners.length === 1;
  // Length is a preference among rows tied on the identity rank keys.
  // Keep digest ownership and raw spelling authoritative; production status
  // decides only when the file does not uniquely identify a length.
  // absent, ambiguous or disagreeing lengths never refuse a primary match.
  let lengthPicked = false;
  if (!digestPicked && Number.isFinite(identity.lengthMm) && identity.lengthMm! > 0) {
    const lengthMatches = keyed.filter(k => k.tier === best.tier && k.maker === best.maker && k.delay === best.delay
      && k.named === best.named && k.direct === best.direct && k.raw === best.raw
      && Number.isFinite(k.m.length) && k.m.length > 0 && Math.abs(k.m.length - identity.lengthMm!) <= 5);
    if (lengthMatches.length === 1 && lengthMatches[0] !== best) {
      best = lengthMatches[0]!;
      lengthPicked = true;
    }
  }
  const loadedLengthAgrees = Number.isFinite(identity.lengthMm) && identity.lengthMm! > 0
    && Math.abs(best.m.length - identity.lengthMm!) <= 5;
  const rivalFitsLength = (m: MotorDbEntry): boolean => !loadedLengthAgrees || Math.abs(m.length - identity.lengthMm!) <= 5;
  const rivals = keyed.filter(k => k !== best && !digestPicked && k.raw === best.raw && rivalFitsLength(k.m))
    .filter((k) => k.tier === best.tier && k.maker === best.maker && k.delay === best.delay && k.named === best.named
      && (Math.abs(k.m.diameter - best.m.diameter) > 1.5
        || Math.abs(k.m.totImpulseNs - best.m.totImpulseNs) > 0.03 * Math.max(k.m.totImpulseNs, best.m.totImpulseNs)
        || materiallyDifferentMotor(k.m, best.m)))
    .map((k) => k.m);
  // A checked plugged purchase name can also belong to a separate single-use
  // motor. Keep the established pick and disclose the other motor after ranking.
  // Not from a RASAero name: its reader has already cut -P and -PS alike.
  const plugName = /-p$/.test(want) ? want : '';
  if (!digestPicked && best.m.type === 'reload' && plugName
    && plugName.slice(0, -2) === displayDesignation(best.m.designation, best.m.manufacturerAbbrev).toLowerCase()) {
    for (const row of motors) {
      if (row === best.m || row.type !== 'SU' || row.manufacturerAbbrev !== best.m.manufacturerAbbrev
        || !admit(row) || !rivalFitsLength(row) || rivals.includes(row)) continue;
      if (delayPolicy(row, identity.legacyRktDefaults).pluggedName?.toLowerCase() === plugName
        && (diameterMm === undefined || Math.abs(row.diameter - diameterMm) <= (identity.diameterToleranceMm ?? 1.5))) rivals.push(row);
    }
  }
  // J360SK is a historical cross-tier collision: CTI's 54 mm Skidmark has
  // named propellant; its 38 mm J360 has none in the catalogue. Capacity is
  // not identity: a 54 mm mount can carry the 38 mm motor in an adapter.
  if (/^j360[- _]*sk$/i.test(want) && best.m.manufacturerAbbrev === 'Cesaroni') {
    for (const k of keyed.filter(k => k !== best)) if (k.m.manufacturerAbbrev === 'Cesaroni'
      && k.m.commonName === 'J360' && rivalFitsLength(k.m) && !rivals.includes(k.m)) rivals.push(k.m);
  }
  // A common name followed by letters nothing reads is taken only when it can
  // mean one motor: the maker's only row of that name. Two, and it is a guess
  // — even two with the same impulse: AMW's K700 is Black Bear and Blue Baboon.
  if (best.tier === 4 && keyed.some((k) => k !== best && k.tier === 4)) return null;
  const lengthAlternatives = !digestPicked && Number.isFinite(identity.lengthMm) && identity.lengthMm! > 0
    ? keyed.filter(k => k.m.motorId !== best.m.motorId && Number.isFinite(k.m.length) && k.m.length > 0
      && Math.abs(k.m.length - identity.lengthMm!) <= 5).map(k => k.m) : [];
  // A retry's file-length filter constrains the pick, not current-version advice.
  const productionAlternatives = currentMotorVersions(best.m, versionCatalogue);
  return { motor: best.m, tier: best.tier, rivals,
    ...(digestPicked ? { digestPicked: true } : {}),
    ...(lengthAlternatives.length ? { lengthAlternatives } : {}),
    ...(productionAlternatives.length ? { productionAlternatives } : {}),
    ...(lengthPicked ? { lengthPicked: true, reason: "The file's motor length chose this motor from otherwise equally ranked catalogue entries. Different motors can change thrust, mass and flight results." } : {}) };
}

/** Same maker, common name and propellant letters; never a reason to replace a file's motor. */
function currentMotorVersions(old: MotorDbEntry, motors: MotorDbEntry[]): MotorDbEntry[] {
  if (isAvailable(old)) return [];
  const letters = (m: MotorDbEntry): string | undefined => {
    const designation = withoutLabelDelay(displayDesignation(m.designation.trim(), m.manufacturerAbbrev)).toLowerCase();
    const common = m.commonName.trim().toLowerCase();
    const suffix = common && designation.startsWith(common) ? designation.slice(common.length) : '';
    return /^[a-z]+$/.test(suffix) ? suffix : undefined;
  };
  const propellant = letters(old);
  if (!propellant) return [];
  return motors.filter(m => m.motorId !== old.motorId && isAvailable(m)
    && normName(m.manufacturerAbbrev) === normName(old.manufacturerAbbrev)
    && m.commonName.trim().toLowerCase() === old.commonName.trim().toLowerCase()
    && letters(m) === propellant && Math.abs(m.diameter - old.diameter) <= 1.5
    && normName(m.type) === normName(old.type)
    && (!m.propInfo || !old.propInfo || normName(m.propInfo) === normName(old.propInfo)));
}

/** Identity differences, not a new ranking: keep the pick and disclose alternatives. */
function materiallyDifferentMotor(a: MotorDbEntry, b: MotorDbEntry): boolean {
  // Most shipped lengths are whole mm and masses whole g. Allow rounding:
  // the 5 mm window of desktop's motor search (which desktop does not apply
  // when it opens a file); masses must differ by both 1 g and 5%.
  // Missing measurements or labels do not establish a different motor.
  const apart = (x: number, y: number, absolute: number, relative = 0): boolean =>
    Number.isFinite(x) && Number.isFinite(y) && x > 0 && y > 0
    && Math.abs(x - y) > Math.max(absolute, relative * Math.max(x, y));
  const differentLabel = (x: string | undefined, y: string | undefined): boolean =>
    !!x && !!y && normName(x) !== '' && normName(y) !== '' && normName(x) !== normName(y);
  return apart(a.length, b.length, 5)
    || apart(a.propWeightG, b.propWeightG, 1, 0.05)
    || apart(a.totalWeightG, b.totalWeightG, 1, 0.05)
    || apart(a.burnTimeS, b.burnTimeS, 0, 0.1)
    || apart(a.avgThrustN, b.avgThrustN, 0, 0.1)
    || differentLabel(a.propInfo, b.propInfo)
    || differentLabel(a.type, b.type);
}

/**
 * Finds the bundled-DB motor a .ork file refers to. Desktop files store the
 * catalog designation (sometimes the display form, sometimes with prefixes),
 * so match raw designation, display designation, and common name — using the
 * file's motor diameter as a tiebreaker and preferring in-production entries.
 *
 * `manufacturer` (the file's own `<manufacturer>`) is OPTIONAL and ranks
 * BELOW the designation match but ABOVE the in-production tie-break. Without
 * it, 18 designation+diameter groups in the shipped catalog span more than one
 * vendor and the in-production entry always won: a Public Missiles G80T
 * resolved to AeroTech's (136.6 Ns against PML's 116.25 Ns — 17.5 % of total
 * impulse), and Apogee's E6/F10 resolved to AeroTech's. Omitting the argument
 * reproduces the old ordering exactly, so every existing caller is unchanged.
 *
 * A PREFIX MAY NOT CUT A NUMBER IN TWO (audit 2026-09-23). The prefix tests
 * were bare `startsWith`, so RockSim's “G115-WT” — Cesaroni's 38 mm G115
 * White Thunder — began with AeroTech's “G11”, a 29 mm motor averaging 10 N.
 * Eight files in the owner's RockSim collection name it, and six opened on the
 * G11: Apogee's Katana-38mm.rkt flew to 0.2 m, where the G115 takes it to
 * 117.0 m (RockSim's own stored run: 129.2 m). The same shape sent CTI's
 * G118-BS and I800-Vmax, a J100 (to Loki's J1000) and a bare “H55” (to the
 * H550ST) to the wrong motor. So a prefix may not end between two digits
 * ({@link prefixWithoutSplit}); statedLaunchWeight's namesSameMotor carries
 * the same rule.
 *
 * With the bad match gone, “G115-WT” still has to find the G115 — and Cesaroni's
 * catalogue designation (“141G115-13A”) names the impulse and the delay but not
 * the propellant the file names it by. So a file may also name a row by its
 * common name plus that row's propellant ({@link namesByCommonAndPropellant}).
 * The propellant has to AGREE: without that, “H160-CL” took whichever Cesaroni
 * H160 came first — the Skidmark, 220 Ns against the Classic's 312 — and
 * “F36-BS” the Smoky Sam. namesSameMotor does NOT mirror this test: it is
 * catalogue-free and cannot read a row's propellant (see its docblock).
 *
 * THE ORDER, from the review of that change (same audit), best first:
 *
 *   0. the designation exactly, raw or display, or once the separators that
 *      stand between letters are dropped ({@link looseDesignation}, which
 *      keeps one between two digits or before a plugged “P”). Among otherwise
 *      equal candidates, unique bundled-digest ownership takes priority, then
 *      raw-exact spelling, then availability — Loki's “M900-LR”
 *      is a RockSim file's “M900LR”. That alone moves 393 lookups across the
 *      1,070-file corpus (the owner's RockSim collection, the tester uploads,
 *      the fixtures), 387 of them Loki's: 385 matched nothing, and in the
 *      six files naming “M900LR” it resolved to RATT's 64 mm M900 hybrid,
 *      +18 % impulse;
 *   1. a designation that differs by a delay alone (“I224-15A” / “I224”), or
 *      by the row's own propellant (“E6 Blue Thunder” / “E6”), or the common
 *      name alone or followed by a delay alone (“I150-1”, “D10-3”: until the
 *      second review of the audit only a designation could take a delay);
 *   2. the common name and the row's propellant (“G115-WT”);
 *   3. a designation followed by letters nothing reads — makers' own suffixes
 *      mostly: Estes's 13 mm “A10T”, Ellis's “I150EM” — below 2, so it loses
 *      to any row the letters DO name (“K1000SK” is AMW's Skidmark K1000, not
 *      KBA's K1000S);
 *   4. the file's maker's ONLY row of a common name the designation begins
 *      with, the rest unread — “G80NBT” under AeroTech is its G80T. Only with
 *      the maker, and only when it has one such row: AMW's K700 is Black Bear
 *      and Blue Baboon at one impulse, and a guess between them is nothing.
 *
 * A designation followed by a propellant the row is not catalogued with is no
 * match: “F36-11A-BS” is not the Smoky Sam 41F36-11A, however well its first
 * seven characters agree, and “G69-Classic” is not SkyR's G69 hybrid.
 *
 * Within a rank the file's manufacturer, then a row whose delays include the
 * one the designation names (“H123-SK-14A”: only the 38 mm H123 lists 14 s),
 * then a row whose designation the reference names over one it reaches by
 * common name and delay only, then a maker the file names outright over one
 * it names only as family ({@link MAKER_FAMILIES}: “I170” under Kosdon is
 * Kosdon's I170DH, with KBA's I170S named beside it), then production status.
 * And A MAKER THAT CATALOGUES THE COMMON NAME KEEPS
 * THE REFERENCE: when a row by the file's manufacturer has a common name the
 * designation begins with, other makers' rows are not candidates at all, even
 * an exact designation. “G69-Classic” filed under Cesaroni resolved to SkyR's
 * 29 mm G69 hybrid (236 g) in a simulation of five of the owner's files, where
 * RockSim's own stored masses for Zephyr.rkt put a motor of about 205 g
 * (Cesaroni's 38 mm G69 is 197 g); a bare “G69” under Cesaroni took SkyR's
 * too, its exact designation outranking Cesaroni's common name, and “J270”
 * under Hypertek took Ellis's.
 * A reference whose maker has that common name but no row it matches
 * (“G69-Classic”: Cesaroni's only G69 is Skidmark) is left unmatched — a
 * blank the open reports beats another maker's motor it does not. A maker
 * with no such common name (“K1075-SK” under Cesaroni) still falls through to
 * whoever has it, and the open says whose it loaded. So does one whose best is
 * a rank-4 guess, or nothing, when another maker's row is the designation bar
 * a delay (rank 0 or 1): KBA and Kosdon each catalogue an I170, and “I170S”
 * under Kosdon took Kosdon's Dirty Harry I170DH, 433 Ns against the 374 of
 * KBA's I170S (second review of the audit). And so does one whose every row of
 * that name the reference contradicts, when another maker's row is that name
 * and the propellant the reference writes out in full (rank 2): “I285Redline”
 * filed under RockSim's “A-M”, which reads as AMW, is AeroTech's I285R, not
 * nothing for AMW's Green Gorilla I285 (third review). A propellant CODE does
 * not do it: “217-H135-WH-12A” filed under AeroTech stays unmatched.
 *
 * A CESARONI IMPULSE PREFIX ON THE FILE'S SIDE — RockSim's own EngineCode form,
 * “217-H135-WH-12A” — is read past when the whole of it matches nothing
 * ({@link IMPULSE_PREFIX}), among the rows whose total impulse agrees with it
 * (same review: 38 such references in 30 of the owner's files matched
 * nothing). The prefix then also picks between two rows of a common name:
 * “176-H123-SK-12A” is the 29 mm H123, “232-H123-SK-14A” the 38 mm.
 */
export function findDbMotor(
  designation: string,
  diameterMm?: number,
  motors: MotorDbEntry[] = getCatalogue(),
  manufacturer?: string,
  context?: MotorMatchContext,
  legacyRktDefaults?: boolean,
): MotorDbEntry | null {
  const match = matchDbMotor(designation, diameterMm, motors, manufacturer, context, undefined, undefined, { legacyRktDefaults });
  // Synchronous import decisions (every-delay, RASAero mass subtraction) use
  // the same intended row. As for any catalogue lookup, loading still requires
  // fetchMotorSpec to succeed; the equivalent's explanatory note waits for it.
  return match?.curveEquivalent ?? match?.motor ?? null;
}

/** Manufacturers present among motors offered for the mount, with counts. */
export function manufacturersForMount(
  boreMm: number,
  includeOOP: boolean,
  motors: MotorDbEntry[] = getCatalogue(),
  fileMotorIds?: readonly string[],
): { abbrev: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const m of mountFilterRows(boreMm, includeOOP, motors, fileMotorIds)) {
    counts.set(m.manufacturerAbbrev, (counts.get(m.manufacturerAbbrev) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([abbrev, count]) => ({ abbrev, count }))
    .sort((a, b) => Number(b.abbrev === 'EX') - Number(a.abbrev === 'EX')
      || b.count - a.count || a.abbrev.localeCompare(b.abbrev));
}

/**
 * Does this catalog ROW carry a usable loaded/propellant pair?
 *
 * thrustcurve.org's catalog is not uniformly populated. Counted on the bundled
 * snapshot of 2026-09-30, 145 of 1,156 entries publish no loaded weight and 13
 * no propellant weight; and thrustcurve.org lists Cesaroni 25E75-17A with more
 * propellant (104 g) than loaded mass (52 g), which the bundled catalogue
 * corrects to Cesaroni's own 10.4 g (scripts/motor-corrections.mjs). Rows like
 * those produce NaN or negative motor masses, which used to reach the kernel
 * and blank the user's design with a raw BigInt error.
 *
 * It judges the catalogue row alone, and a row without a pair can still fly:
 * samplesToMotorSpec checks the masses that FLY, the data file's own when it
 * states a good pair (audit 2026-09-22 — 116 of the 157 such rows do). The
 * motor browser disables a row only when this is false AND its bundled file
 * has no pair either (MotorBrowser's fileMassed) — disabled rather than hidden,
 * because they are legitimate catalog entries and hiding them would make the
 * database look wrong.
 */
export function hasMassData(m: Pick<TcMotor, 'totalWeightG' | 'propWeightG'>): boolean {
  return usableMotorMasses(m.totalWeightG, m.propWeightG);
}
