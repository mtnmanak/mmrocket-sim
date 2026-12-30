import { normalizeSafetyLimits, type SafetyLimits } from './safetyLimits.js';
import { lookupTable } from './xmlUtil.js';
import {
  OrkRocket, type ComponentNode, type IgnitionEvent, type MotorSpec, type RocketTree,
  type StaticInfo,
} from '@online-openrocket/engine';
import { hasIgnitionSourceStage,
  applyStageNozzles, clearStageNozzles, engineTree, findNode, hasParallelStage, isOnLaunchStage, mountMotorCount, motorMountPaths, motorMounts, stageIdByNode, stages,
  stagesWithRecoveryDevice, flownRecoveryDevices, mountName,
  stageRecoveryById,
  type ClusterSplit,
} from '../tree/treeModel.js';
import { equivalentExitDiameterM, mountedNozzleExit, stageMotors } from './nozzleFollow.js';
import { flownThroats, nozzleLoadCaution, nozzleShareWeights, withFlownNozzles, withFlownNozzleThroats, withFlownNozzleWeights,
  type FlownThroats } from './flownNozzles.js';
import { num, numOpt, numOrNull } from '../tree/nodeNum.js';
import { noteField, noteNameSample, noteText } from './noteField.js';
import { exNozzleEntry, loadNozzleDb, nozzleForMountedEx, nozzleForMotorId, publishedThroatSync } from './nozzleDb.js';
import { exToMotorSpec, requireListedExMotor, sameMountedExDefinition, type ExMotor } from './exMotors.js';
import { includedMotorFigures } from './statedLaunchWeight.js';
import { configurationMotorLabel, displayDesignation, displayMotorManufacturer, fitsMount, flownMotorLabel, getCatalogue, getCatalogueOverlay, legacyMotorLabel, motorLabel, isHighPower, type MotorDbEntry } from './motorDb.js';
import { labelCatalogue, loadoutMotorNames, mountedDelayEntry, recordedLoadoutMotorNames } from './motorLabels.js';
import { batchLoadoutText, keptBatchMotorLabels, mountLoadoutGroups, mountLoadoutText, namedBatchMounts, nonFlightDelayLabels, recordedExManufacturer, validBatchMounts } from './batchLoadout.js';
import { delayPolicy, policyDelayOptions } from './motorDelayPolicy.js';
import { defaultDelay, fetchMotorSpec, requireCurveBundle, type TcMotor } from './thrustcurve.js';
import { motorIdentity, shiftMotorMass } from './hardwareMass.js';
import { appendRunComment, buildSimRun, flightStoppedEarly, motorTypeLabel, pressureThrustActive, recordedPositionKeys, type BatchMountRecord, type MotorMeta, type RunMountPath, type SimRun } from './simReport.js';
import { normalizeFlightAdvisories, type FlightAdvisories } from '../prefs/flightAdvisories.js';
import { INITIAL_UNITS, type UnitSelection } from '../prefs/units.js';
import { aeroModelFor, rogersKbfFor, type AeroMode } from './flightPipeline.js';
import type { MountMotor } from '../model/design.js';
import type { OrkMotorRef } from './orkFile.js';
import { overrideFor } from './flightState.js';
import { assignmentExit } from './motorAssignment.js';
import { flownDeployEvent } from '../tree/deployEvent.js';
import type { DelayResolution } from './autoDelaySolver.js';
import { flyLaunch, installedMounts, writeMountMotor } from './flightRunner.js';
import { firingMotors, flownCurveReports, ignitionEvidence } from './flownCurves.js';
import { flownMaxFlightTimeS, kernelSimOptions, type LaunchConditions } from './launchConditions.js';
import { NON_PHYSICAL_COMPONENT_KEYS, physicsKeyOf, provenanceKeyOf } from './designDerivation.js';
import { CATALOGUE_LINK_KEYS } from './presets.js';
import { KERNEL_DEFAULT_MATERIALS } from '../tree/kernelDefaults.js';
import { positionOf } from '../tree/position.js';
import type { WeatherSnapshot } from './weatherSnapshot.js';
import { batchMatchingMounts, batchTargetIgnition, batchUnresolvedMounts, retainedClusterChildMounts, type BatchUnmatchedRefs } from './batchMountDisclosure.js';
export { batchTargetIgnition } from './batchMountDisclosure.js';
import { knownUnlitIgnition } from './ignitionEvent.js';
import { branchLandings } from './flightAdvisories.js';

/**
 * THE BATCH SWEEP — every flight Batch Simulate flies, out of the component.
 *
 * It lived as `start()`, a ~407-line closure inside BatchSimulate.tsx whose two
 * flight passes (single motors, then the mixed-cluster combinations) were two
 * hand-kept copies of one procedure. They had drifted by the 22 September 2026
 * audit: the single pass skipped a re-fly the combination pass always paid for,
 * both hand-rolled the aero stamps `flightPipeline` already owns, and every
 * batch fix had to be applied twice. Here there is ONE flight (`flyLegs`), ONE
 * per-mount solver (`flyLaunch`) and ONE nozzle rule (`batchStageExit`), and a
 * single motor is simply a combination of one leg.
 *
 * The dialog keeps what is the dialog's: the filters, the criteria and their
 * grading (done in render, so a verdict follows the criteria shown above it),
 * the progress bar, and what goes into the run history.
 */

/** The aero model the batch flies — its own, deliberately independent of the design page's (BatchSimulate says why). */
export type BatchModel = 'eb' | 'kbf' | 'auto' | 'supersonic' | 'hybrid';

export interface BatchMountOption {
  id: string;
  label: string;
  diameterMm: number;
  boreAssumed?: boolean;
  /** Motors a candidate fires on this mount (`mountMotorCount`: cluster × enclosing pods/strap-ons) — ×N. */
  motorCount: number;
  /** Effective max motor length (override ?? mount design value), SI m. */
  maxMotorLengthM: number | null;
}

export interface BatchSplit extends ClusterSplit {
  /** Separate ring tubes grouped without changing the design tree. */
  mountGroups?: string[][];
}

// Auto-aero probes belong to the shared Launch runner; live sweep coverage
// replaces the dead cutoff helper (audit 2026-10-11, S7a-5).

/**
 * How many mixed combinations a split into `groups` mounts adds for `n`
 * candidates — exactly what the comboAssignments() generator below yields:
 * multisets of group assignments minus the all-same ones, which are the
 * single-motor rows already flown. Separate-tube rings default to ordered
 * assignments: n^groups - n. Identical-tube mirrors opt into multiset counts.
 * Two cluster groups: C(n,2). Three groups (the
 * 4+2 / 2+2+2 pair split): C(n+2,3) − n. ONE definition, keyed on the split's
 * own mountIds.length, because the count used to be spelled out in three
 * places — the sweep's progress total, the meta line, and the time-step
 * caution's flight count — and a new split shape would have had to be taught
 * to each of them separately.
 */
export type BatchCombination = number | {
  groups: number; ordered?: boolean; litGroups?: readonly boolean[]; skipMirrors?: boolean;
};

export function mixedComboCount(n: number, combination: BatchCombination): number {
  const { groups, ordered, skipMirrors } = typeof combination === 'number'
    ? { groups: combination, ordered: false, skipMirrors: false } : combination;
  if (ordered && !skipMirrors) return n ** groups - n;
  return groups === 2 ? (n * (n - 1)) / 2 : (n * (n + 1) * (n + 2)) / 6 - n;
}

/** One count for progress, limits, estimates and the dialog's proposed sweep. */
export function batchFlightCount(n: number, groups: readonly BatchCombination[], includeSingles = true): number {
  return (includeSingles ? n : 0) + groups.reduce<number>((sum, g) => sum + mixedComboCount(n, g), 0);
}

/** Separate tubes default to every arrangement; mirror reduction is explicitly selected. */
export function batchSplitCombination(split: BatchSplit, { canIgnite, skipMirrors = false }: {
  canIgnite?: (id: string) => boolean; skipMirrors?: boolean;
} = {}): { groups: number; ordered: boolean; litGroups?: boolean[]; skipMirrors?: boolean } {
  return { groups: split.mountIds.length, ordered: split.mountGroups !== undefined,
    ...(canIgnite ? { litGroups: (split.mountGroups ?? split.mountIds.map(id => [id])).map(ids => ids.some(canIgnite)) } : {}),
    ...(skipMirrors && split.mountGroups ? { skipMirrors: true } : {}) };
}

/** Null only when the design proves full ring symmetry to floating-point precision.
 * The roundoff allowances are distinct from batchRingSplits' fit and layout tolerances.
 */
export function batchMirrorReason(
  tree: RocketTree, ids: readonly string[],
  ignitions: BatchSweepInput['assignedIgnitions'],
  settings: Pick<BatchSweepInput, 'assignedMountMotors' | 'assignedAutoDelays' | 'unmatchedRefs' | 'weighed' | 'launch' | 'model'>,
): string | null {
  if (![4, 6].includes(ids.length) || new Set(ids).size !== ids.length) return 'Select four or six separate ring tubes.';
  const nodes = new Map<string, { node: ComponentNode; parent?: ComponentNode }>();
  let uniqueIds = true;
  const walk = (children: ComponentNode[], parent?: ComponentNode) => {
    for (const node of children) {
      if (!node.id || nodes.has(node.id)) uniqueIds = false;
      else nodes.set(node.id, { node, parent });
      walk(node.children ?? [], node);
    }
  };
  walk(tree.components);
  if (!uniqueIds) return 'Every component needs a unique identity to prove symmetry.';
  const tubes = ids.map(id => nodes.get(id));
  const first = tubes[0];
  if (!first || tubes.some(t => !t || t.node.type !== 'innertube' || t.parent !== first.parent)
    || first.parent?.type !== 'bodytube') return 'The ring needs single inner tubes in the same body tube.';
  const ring = tubes.map(t => t!.node);
  if (ring.some(t => t['cluster'] !== undefined && t['cluster'] !== 'single' || mountMotorCount(tree, t.id!) !== 1)) {
    return 'Each ring tube must hold one motor.';
  }
  const same = (read: (n: ComponentNode) => unknown) => ring.every(t => JSON.stringify(read(t)) === JSON.stringify(read(first.node)));
  const sameLength = (read: (n: ComponentNode) => number | null | undefined) => {
    const lengths = ring.map(read);
    return lengths.every(v => v != null) ? Math.max(...lengths) - Math.min(...lengths) <= 1e-12 : same(read);
  };
  const bore = (t: ComponentNode) => {
    const radius = numOpt(t, 'outerRadius'), wall = numOpt(t, 'thickness');
    return radius !== undefined && wall !== undefined && radius > wall && wall >= 0 ? 2 * (radius - wall) : null;
  };
  if (bore(first.node) === null || !sameLength(bore)) return 'The tubes need identical known inner diameters.';
  if (!ring.every(t => num(t, 'length', 0) > 0) || !sameLength(t => numOpt(t, 'length'))) return 'The tubes need identical known lengths.';
  if (!same(t => positionOf(t).method) || !sameLength(t => positionOf(t).offset)) return 'The tubes need identical axial positions.';
  if (!ring.every(t => num(t, 'radialPosition', 0) > 0) || !sameLength(t => numOpt(t, 'radialPosition'))) return 'The tubes need identical distances from the centreline.';
  if (ring.some(t => t['motorOverhang'] !== undefined && numOpt(t, 'motorOverhang') === undefined)
    || !sameLength(t => num(t, 'motorOverhang', 0))) return 'The tubes need identical motor overhang settings.';
  if (ring.some(t => (t.children?.length ?? 0) > 0)) return 'Attached parts on the ring tubes prevent proving symmetry.';
  // ComponentFactory's inner-tube and common-override defaults (and orkFile's
  // cluster/overhang readers). Missing and explicitly defaulted keys fly alike.
  const defaults = lookupTable<unknown>({
    // ComponentFactory.applyCommon (542-551) leaves absent density at the bulk default.
    density: KERNEL_DEFAULT_MATERIALS.bulk.density,
    motorOverhang: 0, cluster: 'single', clusterScale: 1, clusterRotation: 0,
    overrideSubcomponentsMass: false, overrideSubcomponentsCG: false, overrideSubcomponentsCD: false,
  });
  const labels = lookupTable<string>({
    density: 'material density', outerRadius: 'outer radius',
    overrideMass: 'mass override', overrideCGX: 'centre of gravity override', overrideCD: 'drag coefficient override',
    overrideSubcomponentsMass: 'subcomponent mass override', overrideSubcomponentsCG: 'subcomponent centre of gravity override',
    overrideSubcomponentsCD: 'subcomponent drag override',
    retention: 'motor retention', clusterScale: 'cluster spacing', clusterRotation: 'cluster rotation',
  });
  // Keep all remaining settings conservative, including unknown imported keys.
  // maxMotorLength only filters fit; both sweep passes check every target limit.
  // presets.ts owns link metadata; materialName only labels the density's material.
  // position was compared above through the kernel's default axial method.
  const keys = [...new Set(ring.flatMap(t => Object.keys(t)))].filter(key =>
    ![...NON_PHYSICAL_COMPONENT_KEYS, ...CATALOGUE_LINK_KEYS,
      'id', 'materialName', 'position', 'length', 'radialPosition', 'radialDirection', 'motorOverhang', 'children', 'maxMotorLength'].includes(key)).sort();
  for (const key of keys) {
    if ((key === 'outerRadius' || key === 'thickness') && sameLength(t => numOpt(t, key))) continue;
    if (same(t => t[key] === undefined ? defaults[key] : t[key])) continue;
    const label = labels[key];
    return label ? `The tubes need identical ${label} settings.`
      : `The tubes differ in another setting (${noteField(key)}).`;
  }
  const angles = ring.map(t => num(t, 'radialDirection', 0));
  const turn = 2 * Math.PI;
  const ordered = angles.map(a => ((a % turn) + turn) % turn).sort((a, b) => a - b);
  if (ordered.some((a, i) => Math.abs((ordered[(i + 1) % ids.length]! + (i === ids.length - 1 ? turn : 0)) - a - turn / ids.length) > 1e-12)) {
    return 'The tube angles must be equally spaced.';
  }
  const ignitionTable = lookupTable(ignitions);
  const firing = ids.map(id => batchTargetIgnition(tree, ignitionTable, id));
  if (firing.some(i => i.event !== firing[0]!.event || i.delay !== firing[0]!.delay)) return 'The tubes need identical ignition and ignition-delay settings.';
  if (firing.some(i => !['launch', 'automatic'].includes(i.event) || i.delay !== 0)) return 'All ring motors must ignite together at launch.';
  // Every ring motor is replaced: provisionalDelay and flyLegs apply the
  // candidate's listed/no-delay/plugged policy and the global autoDelay choice,
  // independently of the loaded motor's fixed delay or per-mount Auto flag.
  if (ids.some(id => overrideFor(settings.assignedMountMotors, id)?.meta.statedNozzleExitM !== undefined
    || overrideFor(settings.unmatchedRefs, id)?.statedNozzleExitM !== undefined)) {
    return 'A motor exit stated in the design file can treat one arrangement differently.';
  }
  if (settings.weighed && ids.includes(settings.weighed.mountId)) return 'A weighed motor correction on one ring tube prevents proving symmetry.';
  const axisymmetric = new Set(['stage', 'nosecone', 'transition', 'bodytube', 'innertube', 'tubecoupler',
    'centeringring', 'bulkhead', 'engineblock', 'parachute', 'streamer', 'shockcord', 'masscomponent']);
  for (const { node } of nodes.values()) {
    if (ids.includes(node.id!)) continue;
    if (node['nozzleExitDiameter'] !== undefined) return 'A typed stage nozzle exit can treat one arrangement differently.';
    if (['parachute', 'streamer'].includes(node.type) && flownDeployEvent(node['deployEvent']) === 'ejection') {
      return 'Use recovery independent of motor ejection charges to prove equivalent flights.';
    }
    if (node['radialPosition'] !== undefined && numOpt(node, 'radialPosition') !== 0) return 'Another part is off the centreline.';
    if (node.type === 'innertube' && node['cluster'] !== undefined && node['cluster'] !== 'single') {
      return 'Another cluster prevents proving ring symmetry.';
    }
    if (['trapezoidfinset', 'ellipticalfinset', 'freeformfinset'].includes(node.type)) {
      const cant = node['cant'] === undefined ? 0 : numOpt(node, 'cant');
      const rotation = node['rotation'] === undefined ? 0 : numOpt(node, 'rotation');
      if (num(node, 'finCount', 3) !== ids.length || cant !== 0 || rotation === undefined
        || Math.abs(Math.sin(ids.length * (rotation - ordered[0]!))) > 1e-12) {
        return 'The fins must share the ring symmetry, with no cant.';
      }
    } else if (!axisymmetric.has(node.type)) return 'An external attachment or assembly prevents proving ring symmetry.';
  }
  return null;
}

/** Reflections and rotations exchange the two alternating groups (S2), or act
 * as D3 = S3 on the six-ring's three opposite pairs. Thus every distinct group
 * permutation is in the same class for these supported splits. The representative
 * comes first; member flights can differ slightly through numerical rounding.
 */
export function batchMirrorMembers(indices: readonly number[]): number[][] {
  const members: number[][] = [];
  const visit = (prefix: number[], remaining: readonly number[]) => {
    if (!remaining.length) { members.push(prefix); return; }
    const seen = new Set<number>();
    remaining.forEach((value, i) => {
      if (seen.has(value)) return;
      seen.add(value);
      visit([...prefix, value], [...remaining.slice(0, i), ...remaining.slice(i + 1)]);
    });
  };
  visit([], indices);
  return members;
}

/**
 * Multisets of `size` candidate indices (or ordered assignments), excluding all-same
 * (those are the single-motor rows already flown).
 */
function* comboAssignments(count: number, size: number, ordered = false): Generator<number[]> {
  const idx = new Array<number>(size).fill(0);
  while (true) {
    if (!idx.every((v) => v === idx[0])) yield [...idx];
    // increment odometer with non-decreasing constraint
    let p = size - 1;
    while (p >= 0) {
      idx[p]!++;
      if (idx[p]! < count) {
        for (let q = p + 1; q < size; q++) idx[q] = ordered ? 0 : idx[p]!;
        break;
      }
      p--;
    }
    if (p < 0) break;
  }
}

/**
 * The weighed pad mass the batch carries — on the ONE motor it was weighed
 * with, and only on the mount it was weighed on (v0.118, 2026-09-07).
 *
 * v0.116 flew every candidate at its catalogue weight, so a sweep read a
 * little higher than the design page for the very motor the user had weighed.
 * App builds this from `built.hardware` when the arithmetic accepted the pad
 * mass (state 'ok') and leaves it undefined for a refusal, a stale set or a
 * pending legacy value. Every OTHER candidate is a motor nobody has weighed —
 * there is no honest number for hardware that was never on the scale — so it
 * stays at catalogue weight, and the note under the candidates row says so.
 */
export interface BatchWeighed {
  mountId: string;
  /** motorIdentity(mm.meta, designation) of the weighed motor. */
  identity: string;
  /** True when the identity is a pinned EX id (meta.exMotorId). Unpinned EX records — a session from before
   *  exMotorId existed, or a quick-pick reuse — are spelled 'EX/<designation>', and an EX candidate may then
   *  match on that spelling too. */
  pinned: boolean;
  exSpec?: MotorSpec;
  /** Delay-stripped display name (App's baseLabel). */
  name: string;
  perMotorShiftKg: number;
  deltaKg: number;
}

/** A zero switches the stage off; a positive override belongs to its loaded motors. */
export function typedExitApplies(typed: number | null, matchesLoaded: boolean): boolean {
  return typed === 0 || (typed !== null && matchesLoaded);
}

/** An EX row inherits the typed exit only for the installed definition. */
export function batchMotorMatchesLoaded(motorId: string, picked: MotorSpec | undefined,
  loadedId: string | undefined, mounted: MotorSpec | undefined): boolean {
  return motorId === loadedId && (!motorId.startsWith('ex:') || (picked !== undefined && (!mounted || sameMountedExDefinition(mounted, picked))));
}

/**
 * THE STAGE EXIT ONE BATCH CANDIDATE FLIES, as one equivalent nozzle — pure, so
 * the headline behaviour of this dialog has a test that would fail if it broke.
 *
 * Three rules, in order:
 *
 *  0. A typed ZERO switches the stage off for every candidate, as Launch keeps it.
 *  1. If the user has TYPED an exit under the stage and this candidate is the
 *     motor still loaded on the mount being swept, that row flies THEIR number.
 *     The field is already the whole stage's equivalent, so it is used as-is.
 *     This is the case the database cannot serve: a nozzle machined out by hand
 *     is not in anyone's drawings.
 *  2. Otherwise the candidate's own published exit is summed with the exits of
 *     every other motor firing on the stage. `equivalentExitDiameterM` returns
 *     null the moment ANY of them is unknown, which is the honest answer — a
 *     sum short by the motors it could not see is worse than no number at all,
 *     because the blank is visible and the short sum is not.
 *
 * The ids are the ones the nozzle database is keyed on: a catalogue motorId,
 * or an imported motor's `ex:` library id (App hands over batchMotorIds, the
 * expression nozzleFollow reads).
 *
 * Null means "fly with no nozzle", which is what every candidate did before.
 * @internal Exported for components/BatchSimulate.test.tsx; no other module imports it.
 */
export function batchStageExit(input: {
  candidateId: string;
  /** Motors firing on the swept mount (a cluster count), not the whole stage. */
  count: number;
  /** This candidate's exit, or null when the app holds none. */
  ownExitM: number | null;
  /** Individual mounts can carry different stated exits for the same motor. */
  candidateParts?: readonly { count: number; exitDiameterM: number | null }[];
  /** The other mounts firing alongside it, already resolved. */
  otherParts: readonly { count: number; exitDiameterM: number | null }[];
  /** The exit typed under the stage, or null. */
  typedStageExitM: number | null;
  /** The motor currently loaded on the mount being swept, if any. */
  loadedIdOnTarget: string | undefined;
}): number | null {
  const { candidateId, count, ownExitM, otherParts, typedStageExitM, loadedIdOnTarget } = input;
  if (typedExitApplies(typedStageExitM, !!loadedIdOnTarget && candidateId === loadedIdOnTarget)) {
    return typedStageExitM;
  }
  return equivalentExitDiameterM([...(input.candidateParts ?? (count > 0 ? [{ count, exitDiameterM: ownExitM }] : [])), ...otherParts]);
}

/**
 * The nozzle-database id of each loaded motor, by mount — what App hands the
 * sweep as `assignedMotorIds`. The SAME expression nozzleFollow's stageMotors
 * reads: a catalogue motor by its `motorId`, an imported EX motor by its
 * `exMotorId`, because an EX motor never has a `motorId`. App read `motorId`
 * alone until audit 2026-09-22, which kept every EX motor out of the rule in
 * batchStageExit on both sides. A function rather than App's inline map so a
 * test can hold it to nozzleFollow with a motor that carries only the EX id.
 */
export function batchMotorIds(
  motors: Record<string, { meta: Pick<MotorMeta, 'motorId' | 'exMotorId'> }>,
): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(motors).map(([id, mm]) => [id, mm.meta.motorId ?? mm.meta.exMotorId]));
}

/**
 * A candidate's identity spelled the way MountMotor identities are: EX entries by their ex: id.
 * @internal Exported for components/BatchSimulate.test.tsx; no other module imports it.
 */
export function candidateIdentity(entry: Pick<MotorDbEntry, 'motorId' | 'manufacturerAbbrev' | 'designation'>): string {
  return motorIdentity({ exMotorId: entry.motorId.startsWith('ex:') ? entry.motorId : undefined, manufacturer: entry.manufacturerAbbrev }, entry.designation);
}

/** Is this candidate the weighed motor? Either spelling when the weighed record is not pinned to an EX id. */
export function isWeighedCandidate(
  entry: Pick<MotorDbEntry, 'motorId' | 'manufacturerAbbrev' | 'designation'>, weighed: BatchWeighed, picked?: MotorSpec,
): boolean {
  const matches = candidateIdentity(entry) === weighed.identity
    || (!weighed.pinned && `${entry.manufacturerAbbrev}/${entry.designation}` === weighed.identity);
  return matches && (!entry.motorId.startsWith('ex:') || !weighed.exSpec
    || (picked !== undefined && sameMountedExDefinition(weighed.exSpec, picked)));
}

/** Only separate-tube splits have a group that retains the original weighed mount. */
export function mixedGroupUsesWeighing(
  entry: Parameters<typeof isWeighedCandidate>[0], mounts: readonly string[] | undefined, weighed: BatchWeighed | undefined, picked?: MotorSpec,
): boolean {
  return !!weighed && mounts?.includes(weighed.mountId) === true && isWeighedCandidate(entry, weighed, picked);
}

/**
 * The spec a candidate flies: shifted by the weighed hardware ONLY when it is the weighed motor on the weighed mount. Delay is not part of the identity.
 * @internal Exported for components/BatchSimulate.test.tsx; no other module imports it.
 */
export function batchFlownSpec(
  entry: Pick<MotorDbEntry, 'motorId' | 'manufacturerAbbrev' | 'designation'>, spec: MotorSpec,
  targetMountId: string, weighed: BatchWeighed | undefined,
): MotorSpec {
  return weighed && targetMountId === weighed.mountId && isWeighedCandidate(entry, weighed, spec)
    ? shiftMotorMass(spec, weighed.perMotorShiftKg) : spec;
}

/**
 * WHAT THE BATCH CALLS EACH CANDIDATE — `<manufacturer> <designation>`.
 *
 * The combination labels used to leave the manufacturer out, and a label is
 * what a combination row stores as its motor. The audit (2026-09-22) measured
 * 9,136 of the 26,796 combination rows at 29 mm sharing a label with another
 * row — every pair of its 232 candidates — so a saved run could not be traced
 * to the motors that flew it. Re-measured for this fix, the same day and the
 * same pairs: with the manufacturer alone that falls to 428, every one of them
 * a pair the catalogue itself spells alike once displayDesignation has done
 * its job: Cesaroni's 229H255-14A and 315H255-14A (Pro29-4G and Pro29-6G) are
 * both "H255-14A", and AeroTech's H550ST reload and HP-H550ST DMS are both
 * "H550ST". For exactly those — a name more than one candidate would share —
 * the RAW designation is used instead, which is the catalogue's own identity:
 * no two of the shipped file's 1,156 motors share a name this way (also
 * measured for this fix). Imported EX files can share even the raw name;
 * those names also carry their stable, complete motor id.
 */
/** A catalogue curve may be bought with more than one fixed delay. */
export interface BatchCandidate extends MotorDbEntry {
  batchDelay?: number;
}

export function batchCandidateKey(entry: Pick<BatchCandidate, 'motorId' | 'batchDelay'>): string {
  return entry.batchDelay === undefined ? entry.motorId
    : JSON.stringify([entry.motorId, entry.batchDelay === Infinity ? 'plugged' : entry.batchDelay]);
}

export function expandBatchCandidates(entries: readonly BatchCandidate[]): BatchCandidate[] {
  const byKey = new Map<string, BatchCandidate>();
  for (const entry of entries) {
    const delays = entry.batchDelay === undefined ? delayPolicy(entry) : undefined;
    const variants = delays?.kind === 'fixed' && (delays.soldDelays.length || delays.plugged)
      ? [...delays.soldDelays, ...(delays.plugged ? [Infinity] : [])].map(batchDelay => ({ ...entry, batchDelay }))
      : [entry];
    for (const variant of variants) byKey.set(batchCandidateKey(variant), variant);
  }
  return [...byKey.values()];
}

export function batchCandidateLabel(entry: BatchCandidate, names: ReadonlyMap<string, string>,
  showImportedMaker = true, catalogue = labelCatalogue()): string {
  const delay = entry.batchDelay ?? (delayPolicy(entry).kind === 'adjustable' ? provisionalDelay(entry) : undefined);
  if (delay === undefined) return names.get(entry.motorId)!;
  const maker = showImportedMaker ? displayMotorManufacturer(entry) : entry.manufacturerAbbrev;
  return `${maker} ${motorLabel(entry, delay, {}, catalogue)}`;
}

function batchFlownName(entry: Parameters<typeof configurationMotorLabel>[0] & Pick<BatchCandidate, 'batchDelay'>,
  delay: number, catalogue: MotorDbEntry[], labelFor = configurationMotorLabel): string | undefined {
  return labelFor(entry, delay, catalogue)
    ?? (entry.batchDelay !== undefined && entry.batchDelay === delay ? legacyMotorLabel(entry, delay, {}, catalogue) : undefined);
}

export function batchMotorNames(
  candidates: readonly Pick<MotorDbEntry, 'motorId' | 'manufacturerAbbrev' | 'designation' | 'realManufacturer'>[],
  showImportedMaker = true,
): Map<string, string> {
  const maker = (e: Pick<MotorDbEntry, 'manufacturerAbbrev' | 'realManufacturer'>) =>
    showImportedMaker ? displayMotorManufacturer(e) : e.manufacturerAbbrev;
  const shown = (e: Pick<MotorDbEntry, 'manufacturerAbbrev' | 'designation' | 'realManufacturer'>) =>
    `${maker(e)} ${displayDesignation(e.designation, e.manufacturerAbbrev)}`;
  const uses = new Map<string, number>();
  for (const e of candidates) uses.set(shown(e), (uses.get(shown(e)) ?? 0) + 1);
  const raw = (e: (typeof candidates)[number]) =>
    (uses.get(shown(e)) ?? 0) > 1 ? `${maker(e)} ${e.designation}` : shown(e);
  const rawUses = new Map<string, number>();
  for (const e of candidates) rawUses.set(raw(e), (rawUses.get(raw(e)) ?? 0) + 1);
  return new Map(candidates.map(e => [e.motorId,
    (rawUses.get(raw(e)) ?? 0) > 1 ? `${raw(e)} [${e.motorId}]` : raw(e)]));
}

/**
 * A row's identity: its configuration and the MULTISET of motor ids it flew.
 *
 * It is the table's React key. The combination rows used to be keyed on their
 * label, and labels repeat (see batchMotorNames), so a re-sorted list with
 * duplicate keys rendered 6 rows as 8 DOM rows in the audit's measurement; the
 * single-motor rows were keyed on their SORTED POSITION, so every insertion
 * remounted every row below it. Ids with their multiplicity keep 4+2's [A,A,B]
 * and [A,B,B] apart, and the tag keeps a 3+3 pair apart from the same two
 * motors in the 4+2 split.
 */
export function batchRowKey(configTag: string, motorIds: readonly string[]): string {
  return `${configTag}:${[...motorIds].sort().join('+')}`;
}

/**
 * The same provisional setting as the motor browser: the longest numeric
 * listed delay, otherwise plugged when P is listed, otherwise 0 for an
 * unlisted-delay Auto motor. A plugged-only Auto selection must remain
 * plugged when saved before its first Launch. The solver chooses the actual
 * per-mount Auto delay from a recovery-free probe; this placeholder is not
 * evidence of a flown charge. Unticked, the explicit charge-recovery exception
 * is applied only to lit plugged candidate legs by flyLegs.
 */
export function provisionalDelay(entry: TcMotor & Pick<BatchCandidate, 'batchDelay'>): number {
  return entry.batchDelay ?? defaultDelay(entry) ?? 0;
}

/**
 * True when the catalogue lists no delay for this motor, so the browser would
 * default it to "Auto (optimal)". Unticked, the sweep flies such a candidate
 * as the browser would — at its rounded optimum — rather than with a charge
 * at burnout the motor was never sold with.
 */
export function listsNoDelay(entry: TcMotor): boolean {
  return defaultDelay(entry) === null;
}

const legacyPlugged = (entry: BatchCandidate) => entry.batchDelay === undefined && defaultDelay(entry) === Infinity;
const isPluggedCandidate = (entry: BatchCandidate) => entry.batchDelay === Infinity || legacyPlugged(entry);

/** The same per-lit-leg policy for the flown metadata and the estimate. */
export function targetDelaySearch(litEntries: readonly BatchCandidate[], autoDelay: boolean, deploysOnCharge: boolean) {
  // "Every lit motor is plugged" counts a checked fixed plugged-only variant too: it stays plugged itself, and
  // an unknown-policy plugged motor beside it keeps the legacy hypothetical charge (closure check).
  const allPlugged = litEntries.every(isPluggedCandidate);
  const plugged = new Set(litEntries.filter(entry => (autoDelay || deploysOnCharge && allPlugged)
    && legacyPlugged(entry)));
  const advises = new Set(litEntries.filter(entry => autoDelay && entry.batchDelay !== undefined
    && delayPolicy(entry).soldDelays.length > 0));
  return { plugged, advises, auto: new Set(litEntries.filter(entry => entry.batchDelay === undefined
    && (autoDelay || listsNoDelay(entry) || plugged.has(entry)))) };
}

/**
 * How many of a sweep's flights search for their optimum delay. The search's
 * probe flights make such a flight several times dearer than one at a fixed
 * delay, so the batch dialog's time estimate prices the two apart and needs
 * this count (review of the batch cap, 2026-10-01: it priced every flight of an
 * unticked sweep at a fixed delay). A flight with a lit target searches while
 * "optimal delay per motor" is ticked, or while a motor on another mount is on Auto (it is
 * solved on every flight). Unticked, flyLegs' rule: a flight searches when one
 * of its motors lists no delay at all, or when every one of its motors is sold
 * plugged only and the design deploys its recovery on the charge
 * (optimumForPlugged). Only lit groups take part in that rule; unlit groups
 * still contribute candidate arrangements to the flight count.
 */
export function batchSolverFlights({ candidates: entries, groups, autoDelay, deploysOnCharge, othersAuto, targetsCanIgnite = true, includeSingles = true }: {
  candidates: readonly BatchCandidate[];
  /** Each ticked split, with per-group ignition for separate tubes. */
  groups: readonly BatchCombination[];
  autoDelay: boolean;
  /** deploysOnEjectionCharge of the design. */
  deploysOnCharge: boolean;
  /** A motor on a mount other than the swept one is on Auto delay. */
  othersAuto: boolean;
  /** At least one swept target can ignite; unlit legs never search. */
  targetsCanIgnite?: boolean;
  includeSingles?: boolean;
}): number {
  const candidates = expandBatchCandidates(entries);
  const all = batchFlightCount(candidates.length, groups, includeSingles);
  if (othersAuto) return all;
  const n = candidates.length;
  const singleSearches = candidates.filter(e => {
    const search = targetDelaySearch([e], autoDelay, deploysOnCharge);
    return search.auto.size > 0 || search.advises.size > 0;
  }).length;
  const quiet = new Set(candidates.filter(e => {
    const search = targetDelaySearch([e], autoDelay, false);
    return search.auto.size === 0 && search.advises.size === 0;
  }));
  const listed = quiet.size;
  // All lit groups must be plugged, but at least one must allow a search.
  const plugged = new Set(deploysOnCharge && !autoDelay ? candidates.filter(isPluggedCandidate) : []);
  const fixedPlugged = new Set([...plugged].filter(e => e.batchDelay === Infinity));
  let searching = includeSingles && targetsCanIgnite ? singleSearches : 0;
  for (const combination of groups) {
    const { groups: size, ordered, skipMirrors, litGroups } = typeof combination === 'number' ? { groups: combination } : combination;
    const lit = litGroups ? litGroups.filter(Boolean).length : targetsCanIgnite ? size : 0;
    if (lit === 0) continue;
    if (ordered && skipMirrors && lit < size) {
      // Representatives have non-decreasing candidate indices. Count them by
      // prefix sums, restricting only lit positions, without enumerating a
      // potentially huge proposed sweep in the dialog's render path.
      const restricted = (allowed: ReadonlySet<TcMotor>) => {
        let counts = candidates.map<number>((_, i) => i === 0 ? 1 : 0);
        for (const isLit of litGroups!) {
          let prefix = 0;
          counts = counts.map((count, i) => {
            prefix += count;
            return !isLit || allowed.has(candidates[i]!) ? prefix : 0;
          });
        }
        return counts.reduce((sum, count) => sum + count, 0) - allowed.size;
      };
      searching += mixedComboCount(n, combination) - restricted(quiet) + restricted(plugged) - restricted(fixedPlugged);
    } else if (ordered && !skipMirrors) {
      // Count all assignments on lit groups, with free choices on unlit ones,
      // then remove all-same loadouts (the separate single pass). This stays
      // cheap even when the proposed sweep exceeds the flight ceiling.
      searching += (n ** lit - listed ** lit + plugged.size ** lit - fixedPlugged.size ** lit) * n ** (size - lit)
        - singleSearches;
    } else {
      // All-lit mirror representatives use the same multiset count as split
      // clusters, which inherit one source mount's ignition for every group.
      searching += mixedComboCount(n, combination) - mixedComboCount(listed, combination)
        + mixedComboCount(plugged.size, combination) - mixedComboCount(fixedPlugged.size, combination);
    }
  }
  return searching;
}

/**
 * Does any recovery device in the design wait for the motor's ejection charge?
 * Read the way the kernel reads it: the event is lower-cased, and anything that
 * is not launch, apogee, altitude or never — a device with no event set
 * included — deploys on the charge.
 */
export function deploysOnEjectionCharge(tree: RocketTree): boolean {
  const walk = (nodes: readonly ComponentNode[]): boolean => nodes.some((n) =>
    ((n.type === 'parachute' || n.type === 'streamer')
      && flownDeployEvent(n['deployEvent']) === 'ejection')
    || walk(n.children ?? []));
  return walk(tree.components);
}

/**
 * The same exception, said ON THE RUN. The dialog marks such a row "· opt.",
 * but the run is what reaches the history, the CSV and the XLSX, and there its
 * Delay column printed a delay the motor is not sold with and nothing said why
 * (review of the row-407 fix, 2026-09-22). So the run carries it as its last
 * comment — the report's text and the exports' Comments column — at 'info',
 * the level of the report's own plugged-motor and delay comments. No `|` in it:
 * the comments are stored joined on " | " and split back on it.
 */
export function notePluggedAtOptimum(run: SimRun, legs: number): void {
  const flown = run.delayResolution?.mounts.filter((m) => m.exception === 'plugged-on-charge');
  const partial = flown?.length && run.delayResolution && flown.length < run.delayResolution.mounts.length;
  const many = flown?.length ? flown.length > 1 : legs > 1;
  const them = many ? 'them' : 'it';
  const differentDelays = flown?.some(m => m.flownDelay !== flown[0]?.flownDelay);
  const delays = flown?.length && (partial || differentDelays || legs > 1 || !Number.isFinite(run.delayS))
    ? `per-mount optimum delays (${flown.map((m) => `${noteText(m.mountName).replace(/\|/g, '/')}: ${m.flownDelay} s`).join(', ')})`
    : `the optimum delay of ${run.delayS} s`;
  const note = `${partial ? many ? 'The named motors in this loadout are' : 'The named motor in this loadout is' : legs > 1 ? 'Every motor in this combination is' : 'This motor is'} sold plugged `
    + `(no ejection charge), so the `
    // "hypothetical charge" in the exported words too (D7 §5, L20): the run's
    // comments reach history, CSV and XLSX, where "plugged" must never read as
    // hardware that supplies the simulated charge.
    + `batch flew ${them} with a hypothetical charge at ${delays}. `
    + `Recovery follows the design's deployment settings; other motors may also supply charges. `
    + `To fly ${them} as sold, untick optimal delay per motor and use apogee or altitude electronics wherever recovery would otherwise depend on those charges.`
    + (run.batchMounts?.some(m => m.role === 'kept' && flown?.some(d => d.mountId === m.mountId))
      ? ' For a kept Auto motor, choose Plugged on its mount card before running the batch again.' : '');
  appendRunComment('hypothetical-charge', run, note, 'info');
}

/** One row of the sweep. Its verdict is NOT stored here: the dialog grades in render, against the criteria it shows. */
export interface BatchRow {
  /** Stable identity and React key — see batchRowKey. */
  key: string;
  /** The (first) motor this row flew. */
  entry: MotorDbEntry;
  /** What the row is called: the candidate's name, or "3× A + 3× B" for a combination. */
  label: string;
  /** A mixed-cluster combination row rather than a single-motor one. */
  combo: boolean;
  run?: SimRun;
  error?: string;
  /** The equivalent stage exit this row flew (m), or null for none. */
  exitM?: number | null;
  /** A plugged-only motor flown at its optimum delay — see batchDelayRule. */
  optimumForPlugged?: boolean;
  bestSoldDelayMounts?: string[];
  /** The row carries hardware on its recorded target mount. */
  weighed?: boolean;
  replacementEx?: true;
  /** A replacement uses its file mass because the weighing belongs to the prior EX definition. */
  replacementWeighing?: true;
  /** A motor outside the sweep targets kept its weighed hardware for this flight. */
  retainedWeighing?: true;
  /** Unflown symmetric loadouts; no flight or delay values are assigned to them. */
  mirrors?: string[];
}

export interface BatchSweepInput {
  units?: UnitSelection;
  advisoryLimits?: FlightAdvisories;
  safetyLimits?: Partial<SafetyLimits>;
  /** Base setup; every swept mount keeps its own ignition. */
  configuration?: Pick<SimRun, 'flightConfig' | 'flightConfigId' | 'flightOverrides' | 'inactiveStagesFlown'>;
  /** The editing tree — the sweep builds its OWN engine handles from it, so
   *  the design's shared handle is never touched. */
  tree: RocketTree;
  info: StaticInfo;
  /** Every motor mount in the design; mounts outside the target set retain their loadout. */
  mounts: readonly BatchMountOption[];
  /** The mount being swept. */
  target: BatchMountOption;
  /** Opt-in target set; omission preserves the original one-mount sweep. */
  targetMountIds?: readonly string[];
  candidates: readonly BatchCandidate[];
  /** The EX definitions behind the list, and the library captured at sweep start. */
  exLibrary?: { listed: ReadonlyMap<string, ExMotor>; current: ReadonlyMap<string, ExMotor> };
  /** The combination splits to fly after the single-motor pass; empty for none. */
  splits: readonly BatchSplit[];
  /** Default on; off excludes every all-same loadout, even with no mixed split selected. */
  includeSingles?: boolean;
  /** Off by default; independently rechecked against the design before use. */
  skipMirrors?: boolean;
  /** Current flown specs by mount id; only motors outside the target set are retained. */
  assignedMotors: Record<string, MotorSpec>;
  /** Catalogue specs and identities, before weighed hardware is applied. */
  assignedMountMotors: Record<string, MountMotor>;
  /** Their nozzle-database ids — catalogue motorId, or an imported motor's ex: id. */
  assignedMotorIds: Record<string, string | undefined>;
  /** Their ignition settings — a MotorSpec carries none. */
  assignedIgnitions: Record<string, { event: IgnitionEvent; delay: number }>;
  assignedAutoDelays?: Record<string, boolean>;
  refusedMountIds?: readonly string[];
  unmatchedRefs?: BatchUnmatchedRefs;
  measuredDryMassKg?: number | null;
  weighed?: BatchWeighed;
  /** Hardware already in assignedMotors, including an accepted legacy weighing. Provenance only. */
  retainedHardware?: Pick<BatchWeighed, 'mountId' | 'deltaKg'>;
  model: BatchModel;
  autoDelay: boolean;
  launch: LaunchConditions;
  weatherSnapshot?: WeatherSnapshot | null;
  rocketName: string;
}

/**
 * Dec21:S3a-5 / Dec21:S3a-b3: Batch keeps the single stage's imported overrides. The motor sits aft of the dry balance
 * point. Its weight counted there, without its place, moves the loaded CG forward and overstates the margin (2.73 cal for
 * a true 1.84); a stage CG that includes it moves the loaded CG aft and understates it (1.03, or 0.43 without the weight).
 */
export function batchIncludedMotorCaution(tree: RocketTree, pickerName?: string): string | undefined {
  const stage = stages(tree)[0];
  const figures = stage && includedMotorFigures(stage);
  if (!figures || (figures.massKg === undefined && figures.cgM === undefined)) return undefined;
  const motor = `“${noteField(figures.motor.replace(/\|/g, '/'))}”`;
  const load = pickerName ? ` Load the named motor using ${pickerName} before you sweep. ` : '';
  if (figures.massKg === undefined) {
    const flight = pickerName ? 'each flight will usually read' : 'this flight usually reads';
    const advice = pickerName ? load + 'The app clears the center-of-gravity override when there is no stated weight to correct it.' : '';
    return `The stage's center of gravity still includes ${motor} from the RASAero file, so the stability margin of ${flight} lower than the rocket really has.${advice}`;
  }
  const overrides = figures.cgM === undefined ? 'stage weight still includes' : 'stage weight and center of gravity still include';
  const flight = pickerName ? 'each flight will carry' : 'this flight carried';
  const motorFlown = pickerName ? 'flies' : 'flew';
  const tooHeavy = pickerName ? 'The flights will be' : 'It is';
  const margin = figures.cgM === undefined ? 'higher' : 'lower';
  const cgCorrection = figures.cgM === undefined ? '' : ' and corrects the stated center of gravity';
  const advice = pickerName ? load + `The app takes that motor’s weight out of the stated launch weight${cgCorrection}. It clears any override it cannot correct.` : '';
  return `The ${overrides} ${motor} from the RASAero file, so ${flight} that motor's weight as well as the motor it ${motorFlown}. ${tooHeavy} too heavy: apogee and rod-exit speed usually read low, and the stability margin usually reads ${margin} than the rocket really has.${advice}`;
}

export interface BatchSweepHooks {
  /**
   * Stop, and the dialog unmounting. Checked between flights and handed to
   * every download: Stop used to take effect only BETWEEN flights, so pressing
   * it during a motor download waited out the whole fetch.
   */
  signal: AbortSignal;
  onProgress?: (p: { done: number; total: number; current: string }) => void;
  /** After at least eight new rows and 250 ms, plus the complete final snapshot. */
  onRows?: (rows: BatchRow[]) => void;
  designFingerprint?: Promise<string | undefined>;
}

/** What a test swaps out: the network, the lazy nozzle table, and the yield to the browser. */
export interface BatchSweepDeps {
  fetchSpec: (motor: TcMotor, ejectionDelay: number, signal?: AbortSignal, options?: Parameters<typeof fetchMotorSpec>[3]) => Promise<MotorSpec>;
  nozzleFor: typeof nozzleForMotorId;
  /** Lets the progress bar paint between flights. */
  yieldToUi: () => Promise<void>;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function assertBatchStage(tree: RocketTree): void {
  if (stages(tree).length > 1 || hasParallelStage(tree)) throw new Error('Batch requires a rocket with one stage.');
}

/** Stop waiting when this sweep ends. The shared load still settles for other callers. */
async function waitForBatchLoad<T>(load: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  let onAbort = () => {};
  const stopped = new Promise<undefined>(resolve => { onAbort = () => resolve(undefined); });
  signal.addEventListener('abort', onAbort, { once: true });
  if (signal.aborted) onAbort();
  try {
    return await Promise.race([load, stopped]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * Fly the sweep. Resolves with every row, and whether it was stopped; a flight
 * that fails becomes an error row, and a download cut short by Stop becomes
 * nothing at all — it was never flown, so "could not be flown" would be false.
 */
export async function runBatchSweep(
  input: BatchSweepInput,
  hooks: BatchSweepHooks,
  deps: Partial<BatchSweepDeps> = {},
): Promise<{ rows: BatchRow[]; stopped: boolean }> {
  const { signal } = hooks;
  let fingerprint: string | undefined;
  let published: BatchRow[] | undefined;
  const stamp = (rows: BatchRow[], value = fingerprint) => value === undefined ? rows : rows.map(row =>
    row.run && row.run.designFingerprint !== value
      ? { ...row, run: { ...row.run, designFingerprint: value } } : row);
  const publish = (rows: BatchRow[]) => {
    published = rows;
    hooks.onRows?.(stamp(rows));
  };
  const digest = hooks.designFingerprint?.then(value => {
    if (signal.aborted) return;
    fingerprint = value;
    if (value && published) publish(published);
  }, () => undefined);
  const ownedHandles = new Set<OrkRocket>();
  const result = await runOwnedBatchSweep(input, { ...hooks, onRows: publish }, deps, ownedHandles).finally(() => {
    for (const handle of ownedHandles) handle.release();
  });
  if (digest && !fingerprint && !signal.aborted) {
    // Flights have been published. Stop can finish while a digest is still pending.
    let onAbort = () => {};
    const stopped = new Promise<void>(resolve => { onAbort = () => resolve(); });
    signal.addEventListener('abort', onAbort, { once: true });
    await Promise.race([digest, stopped]).finally(() => signal.removeEventListener('abort', onAbort));
  }
  return { rows: stamp(result.rows), stopped: signal.aborted };
}

async function runOwnedBatchSweep(
  input: BatchSweepInput,
  hooks: BatchSweepHooks,
  deps: Partial<BatchSweepDeps>,
  ownedHandles: Set<OrkRocket>,
): Promise<{ rows: BatchRow[]; stopped: boolean }> {
  const configuration = input.configuration === undefined ? undefined : structuredClone(input.configuration);
  // Empirical flight-data collection (open-items §4): keep the receipt from sweep start for both passes.
  const weatherSnapshot = structuredClone(input.weatherSnapshot ?? null);
  const advisoryLimits = normalizeFlightAdvisories(input.advisoryLimits);
  const safetyLimits = normalizeSafetyLimits(input.safetyLimits);
  const units = { ...(input.units ?? INITIAL_UNITS) };
  const sweepCatalogue = getCatalogue();
  const sweepOverlay = getCatalogueOverlay();
  const sweepLabelCatalogue = labelCatalogue();
  const {
    fetchSpec = fetchMotorSpec,
    // One catalogue for the whole sweep: an update that lands halfway must not withhold the exit of a listed row.
    nozzleFor: lookupNozzle = id => nozzleForMotorId(id, sweepCatalogue),
    yieldToUi = () => new Promise<void>((r) => { setTimeout(r, 0); }),
  } = deps;
  const {
    tree, info, mounts, target, candidates: entries, splits, assignedMotors, assignedMotorIds,
    model, autoDelay, launch, rocketName,
  } = input;
  const weighed = input.weighed && { ...input.weighed, exSpec: input.weighed.exSpec
    ?? (input.weighed.pinned || input.weighed.identity.startsWith('EX/')
      ? overrideFor(input.assignedMountMotors, input.weighed.mountId)?.spec : undefined) };
  const replacedWeighing = (entry: BatchCandidate, picked: MotorSpec, ids: readonly string[]) =>
    !!weighed?.exSpec && ids.includes(weighed.mountId) && isWeighedCandidate(entry, { ...weighed, exSpec: undefined })
    && !isWeighedCandidate(entry, weighed, picked);
  const candidates = expandBatchCandidates(entries);
  assertBatchStage(tree);
  for (const split of splits) assertBatchStage(split.tree);
  const originalPaths = motorMountPaths(tree);
  const mountPaths = new Map<string, RunMountPath>([...originalPaths].map(([id, mountPath]) => [id, { mountPath }]));
  const assignedIgnitions = lookupTable(input.assignedIgnitions);
  const matching = batchMatchingMounts(tree, mounts, target);
  const targets = input.targetMountIds && input.targetMountIds.length > 1
    ? [target, ...matching.filter(m => m.id !== target.id && input.targetMountIds!.includes(m.id))] : [target];
  const targetIds = targets.map(m => m.id);
  const multiple = targets.length > 1;
  const targetIgnition = (id: string) => batchTargetIgnition(tree, assignedIgnitions, id);
  // Ruling 157: a one-mount sweep keeps its mount's ignition too; a split mount takes its source mount's.
  const unlitTarget = (id: string, t = tree, source = id) => knownUnlitIgnition(targetIgnition(source).event, !hasIgnitionSourceStage(t, id));
  const targetMotorCount = targets.reduce((sum, m) => sum + m.motorCount, 0);
  const refused = new Set((input.refusedMountIds ?? []).filter(id => !targetIds.includes(id)));
  const unresolvedMotors = [...batchUnresolvedMounts(mounts, targetIds, assignedMotors, refused, input.unmatchedRefs).values()];
  const includedMotorCaution = batchIncludedMotorCaution(tree);
  const exLibrary = input.exLibrary;
  const nozzleFor: typeof nozzleForMotorId = async id =>
    !deps.nozzleFor && exLibrary && id?.startsWith('ex:') ? exNozzleEntry(exLibrary.current.get(id)) : lookupNozzle(id);
  const lookupEx = exLibrary ? (id: string) => exLibrary.current.get(id) : undefined;
  if (splits.some(split => !split.mountGroups) && retainedClusterChildMounts(tree, target.id, assignedMotors, input.refusedMountIds).length) {
    throw new Error('Mixed batches cannot keep the motors nested inside the cluster.');
  }
  const { signal } = hooks;
  if (signal.aborted) return { rows: [], stopped: true };
  const curveEntries = [...new Map(candidates.map(c => [c.motorId, c])).values()];
  const cacheOnly = !deps.fetchSpec && curveEntries.some(m => !m.motorId.startsWith('ex:'))
    && await waitForBatchLoad(requireCurveBundle(curveEntries), signal) === true;
  if (signal.aborted) return { rows: [], stopped: true };
  const retainedHardware = input.retainedHardware ?? weighed;
  const designMountIds = new Set(motorMounts(tree).map(m => m.id));
  const kbf = model !== 'eb';
  const aeroMode: AeroMode = model === 'eb' || model === 'kbf' ? 'classic' : model;

  // Mounts other than the target keep their assigned motors for every flight.
  const applyOthers = (r: OrkRocket, targetIds: string[]) => {
    for (const [id, spec] of Object.entries(assignedMotors)) {
      if (!targetIds.includes(id) && !refused.has(id) && designMountIds.has(id)) {
        try {
          // THE DESIGN PAGE'S OWN WRITE (flightRunner.writeMountMotor). It
          // puts the ignition back after the motor — `setMotorById` installs a
          // fresh MotorConfiguration, so the mount would land on AUTOMATIC
          // whatever the design says — and it REFUSES, before the motor goes
          // on, an event the kernel does not know. This loop wrote the motor
          // first and then swallowed the ignition throw, so such a motor flew
          // here on AUTOMATIC while the design page flew without it: 240.34 m
          // against 122.06 m for the same design and motor (the row-283 gap,
          // seam review of audit 2026-09-22). One write here covers the sweep
          // AND both combination passes, because every per-candidate write
          // below touches only the TARGET mounts, which this loop skips.
          writeMountMotor(r, id, spec, targetIgnition(id));
        } catch { refused.add(id); }
      }
    }
  };
  // THE SWEEP FLIES PUBLISHED CURVES (2026-09-08). Since the pressure-thrust
  // term went in, a stage's `nozzleExitDiameter` buys thrust as well as
  // trimming base drag — and this sweep builds ONE rocket from the design
  // and swaps candidates onto it, so the design's own nozzle would be
  // credited to every motor in the list. On a 100 N H at a 10 kPa mean
  // deficit a 1.875 in exit is worth about +18 % of thrust, which is a
  // comparison between motors decided by a number that belongs to none of
  // them. Stripped for the whole sweep — both the single-motor pass and the
  // combination passes below.
  const sweepTree = clearStageNozzles(tree);

  /*
   * EACH CANDIDATE FLIES ITS OWN PUBLISHED NOZZLE EXIT.
   *
   * The design's own nozzle is still stripped first — crediting one motor's
   * exit to every candidate is the bug the strip was written for — but the
   * stage's exit is then re-applied per candidate from the nozzle database,
   * so a motor gives the same answer here as it does on the design page.
   * Eric, 2026-09-18: "if we default the single motor launch to using the
   * nozzle data in our database, but do not use it in batch sims, the user
   * would see two different results for the same motor and lose trust."
   *
   * The nozzle is geometry, so it cannot be set per flight the way a motor
   * can — it needs its own engine handle. Handles are pooled by equivalent
   * exit diameter AND per-mount weights: unequal weight arrangements must
   * remain distinct. Batch releases its own handles on completion, Stop or
   * error. Never call resetEngine() here: it frees the live design's handles.
   */
  const stageIdOfTarget = stageIdByNode(tree).get(target.id) ?? '';
  // Which stages carry a parachute or streamer, for the report's "never opened" (K3); a cluster split
  // renames no stage and moves no recovery part, so the editing tree answers for every candidate.
  const recoveryStages = stagesWithRecoveryDevice(tree);
  const recoveryByStage = stageRecoveryById(tree);
  const stageNameOfTarget = stageMotors(tree, [])
    .find(st => st.stageId === stageIdOfTarget)?.stageName ?? 'Stage';
  const handlePool = (base: RocketTree, exclude: string[]) => {
    const pool = new Map<string, { rocket: OrkRocket; flownRecovery: ReturnType<typeof flownRecoveryDevices> }>();
    return (equivM: number | null, weights: ReadonlyMap<string, number> = new Map(), throats: FlownThroats = new Map()) => {
      const usable = equivM !== null && Number.isFinite(equivM) && equivM > 0 && stageIdOfTarget !== '';
      const key = usable ? (equivM as number).toFixed(6) : 'none';
      const poolKey = key + JSON.stringify([[...weights], [...throats]]);
      const hit = pool.get(poolKey);
      if (hit) return hit;
      const t = usable ? applyStageNozzles(base, { [stageIdOfTarget]: equivM as number }) : base;
      const engine = engineTree(withFlownNozzleThroats(withFlownNozzleWeights(t, weights), throats));
      const r = OrkRocket.buildTree(engine);
      ownedHandles.add(r);
      r.setRogersModifiedBarrowman(kbf);
      r.setSupersonicAero(model === 'supersonic');
      r.setHybridAero(model === 'hybrid');
      applyOthers(r, exclude);
      const record = { rocket: r, flownRecovery: flownRecoveryDevices(engine) };
      pool.set(poolKey, record);
      return record;
    };
  };
  const sweepHandle = handlePool(sweepTree, targetIds);
  // Discover retained build refusals before calculating their nozzle contribution.
  sweepHandle(null);

  // Dec21:S7b-5: a missing row and an unavailable catalogue have the same
  // flight fallback, but only the latter needs the Launch caution. The catalogue
  // is settled once, as for a Launch: one that loads halfway through a sweep
  // would fly the same motor with and without its exit in one table.
  const nozzlesLoaded = deps.nozzleFor !== undefined || await waitForBatchLoad(loadNozzleDb(), signal) === 'ready';
  if (signal.aborted) return { rows: [], stopped: true };
  const exitLookups = new Map<string, Promise<number | null | undefined>>();
  const unavailableExits = new Set<string>();
  const exitFor = (id: string | undefined): Promise<number | null | undefined> => {
    if (!id) return Promise.resolve(null);
    let lookup = exitLookups.get(id);
    if (!lookup) {
      lookup = (nozzlesLoaded || id.startsWith('ex:')
        ? Promise.resolve().then(() => nozzleFor(id)).then(row => row?.exitDiameterM ?? null, () => undefined)
        : Promise.resolve(undefined)).then(exit => {
        if (exit === undefined && !id.startsWith('ex:')) unavailableExits.add(id);
        return exit;
      });
      exitLookups.set(id, lookup);
    }
    return lookup;
  };
  const throatLookups = new Map<string, Promise<number | null>>();
  const throatFor = (id: string | undefined): Promise<number | null> => {
    if (!id || id.startsWith('ex:')) return Promise.resolve(null);
    const lost = () => {
      unavailableExits.add(id);
      return null;
    };
    if (!nozzlesLoaded) return Promise.resolve(lost());
    let lookup = throatLookups.get(id);
    if (!lookup) {
      lookup = deps.nozzleFor ? Promise.resolve().then(() => nozzleFor(id)).then(row => row?.throatDiameterM ?? null, lost)
        : Promise.resolve(publishedThroatSync(id, sweepCatalogue) ?? null);
      throatLookups.set(id, lookup);
    }
    return lookup;
  };
  const publishedMountedExitFor = (id: string | undefined, spec?: MotorSpec) =>
    id?.startsWith('ex:') && !deps.nozzleFor && spec ? nozzleForMountedEx(id, spec, lookupEx)?.exitDiameterM ?? null : exitFor(id);
  const keptExitFor = (mountId: string, motorId: string | undefined) => {
    const motor = overrideFor(input.assignedMountMotors, mountId);
    return mountedNozzleExit(motor?.meta, () => publishedMountedExitFor(motorId, motor?.spec ?? overrideFor(assignedMotors, mountId)));
  };

  type NozzlePick = { entry: BatchCandidate; spec: MotorSpec };
  const pickedNozzle = (mountId: string, { entry, spec }: NozzlePick): Pick<MotorMeta, 'statedNozzleExitM'> => {
    const replaced = overrideFor(input.assignedMountMotors, mountId);
    const { motorId, manufacturerAbbrev, designation } = entry;
    const kept = overrideFor(assignedMotorIds, mountId) === motorId && !motorId.startsWith('ex:') ? replaced?.meta.statedNozzleExitM : undefined;
    if (kept !== undefined) return { statedNozzleExitM: kept };
    // An imported motor can be replaced by another size under the same id: the hand-load rule below checks it.
    // The reference of a motor that the app could not match states its exit too.
    const dropped = overrideFor(input.unmatchedRefs, mountId);
    const droppedRef = dropped?.statedNozzleExitM === undefined ? undefined : dropped as OrkMotorRef;
    if (!droppedRef && replaced?.meta.statedNozzleExitM === undefined) return {};
    // The same rule as a load by hand (motorAssignment.ts).
    const fresh: MountMotor = { spec, label: designation, ignition: replaced?.ignition ?? { event: 'automatic', delay: 0 },
      meta: { label: designation, motorId, manufacturer: manufacturerAbbrev,
        ...(motorId.startsWith('ex:') ? { exMotorId: motorId } : {}) } };
    assignmentExit(droppedRef, replaced, fresh);
    return fresh.meta.statedNozzleExitM === undefined ? {} : { statedNozzleExitM: fresh.meta.statedNozzleExitM };
  };
  const pickedExitFor = (mountId: string, pick: NozzlePick) =>
    mountedNozzleExit(pickedNozzle(mountId, pick), () => publishedMountedExitFor(pick.entry.motorId, pick.spec));

  /*
   * The motors firing BESIDE the candidate, on the same stage. A batch refuses
   * a staged rocket, so every mount here is on the one stage and every one of
   * them contributes its exit area to the equivalent nozzle. An imported EX
   * motor is in this list by its ex: id since audit 2026-09-22; before that App
   * handed over `meta.motorId` alone, which an EX motor never has, so its mount
   * silently dropped out of the sum.
   */
  const otherParts = kbf ? await Promise.all(mounts
    .filter((m) => !targetIds.includes(m.id) && overrideFor(assignedMotors, m.id) !== undefined && !refused.has(m.id)
      && !unlitTarget(m.id))
    .map(async (m) => ({
      count: m.motorCount ?? 1,
      exitDiameterM: (await keptExitFor(m.id, overrideFor(assignedMotorIds, m.id))) ?? null,
    }))) : [];

  // The field stores the whole stage's equivalent exit, including explicit OFF.
  const typedStageExitM = (() => {
    const st = findNode(tree, stageIdOfTarget);
    const value = st ? numOrNull(st, 'nozzleExitDiameter') : null;
    return value !== null && value >= 0 ? value : null;
  })();
  const matchesLoadedMotor = (mountId: string, motorId: string, spec: MotorSpec) => {
    const mounted = overrideFor(input.assignedMountMotors, mountId)?.spec ?? overrideFor(assignedMotors, mountId);
    return batchMotorMatchesLoaded(motorId, spec, overrideFor(assignedMotorIds, mountId), mounted);
  };
  const usesReplacement = (entry: BatchCandidate, spec: MotorSpec, ids: readonly string[]) => entry.motorId.startsWith('ex:')
    && ids.some(id => overrideFor(assignedMotorIds, id) === entry.motorId && !matchesLoadedMotor(id, entry.motorId, spec));
  // A hand load onto an empty stage keeps a positive exit. Classic stores it in the design key.
  const classicKeepsTyped = !kbf && typedStageExitM !== null
    && !mounts.some(m => overrideFor(assignedMotors, m.id) !== undefined && !input.refusedMountIds?.includes(m.id) && !refused.has(m.id));

  /** Match Launch's resolved design key while keeping Classic EB's flight nozzle-free. */
  const classicKeyTree = async (base: RocketTree, assigned: readonly [string, MountMotor][], keepTyped: boolean) => {
    if (stageIdOfTarget === '' || classicKeepsTyped || keepTyped) return tree;
    const automatic = typedStageExitM === null ? base : applyStageNozzles(base, { [stageIdOfTarget]: null });
    const loadout = stageMotors(automatic, assigned, [...refused]);
    const motorIds = new Set(loadout.flatMap(stage => stage.motors.map(m => m.motorId)));
    const exits = new Map(await Promise.all([...motorIds].map(async id => [id, await publishedMountedExitFor(id)] as const)));
    const resolved = withFlownNozzles(automatic, loadout, id => exits.get(id) ?? null).tree;
    const stage = findNode(resolved, stageIdOfTarget);
    const exit = stage ? numOrNull(stage, 'nozzleExitDiameter') : null;
    // A mixed cluster has synthetic mount ids. Put only the exit on the original tree.
    return exit === null && typedStageExitM === null ? tree : applyStageNozzles(tree, { [stageIdOfTarget]: exit });
  };

  // The area alone cannot key a mixed-loadout handle: the same sum can have different per-mount shares.
  const weightsFor = async (base: RocketTree, picks: ReadonlyMap<string, NozzlePick>, typed: boolean,
    replacedMountId?: string): Promise<ReadonlyMap<string, number>> => {
    if (!kbf) return new Map();
    const excluded: string[] = [];
    const parts = await Promise.all(motorMounts(base).flatMap(m => {
      const id = m.id!;
      const picked = picks.get(id);
      const kept = !targetIds.includes(id) && overrideFor(assignedMotors, id) !== undefined;
      if ((!picked && !kept) || refused.has(id)) return [];
      if (!typed && unlitTarget(id, base, picked ? replacedMountId ?? id : id)) {
        excluded.push(id);
        return [];
      }
      const motorId = overrideFor(assignedMotorIds, id);
      const caseDiameterM = picked?.spec.diameter ?? overrideFor(assignedMotors, id)?.diameter;
      return [(async () => ({ id, caseDiameterM,
        exit: (await (picked ? pickedExitFor(replacedMountId ?? id, picked) : keptExitFor(id, motorId))) ?? null }))()];
    }));
    const weights = nozzleShareWeights(parts, typed);
    return new Map([...parts.map((p, i) => [p.id, weights[i]!] as const),
      ...excluded.map(id => [id, 0] as const)]);
  };

  /** The throats behind the tail-off fade, for the exit and the shares this candidate flies (withFlownNozzles). */
  const throatsFor = async (base: RocketTree, exitM: number | null, weights: ReadonlyMap<string, number>,
    picks: ReadonlyMap<string, NozzlePick>, replacedMountId?: string): Promise<FlownThroats> => {
    if (!kbf || exitM === null || !(exitM > 0)) return new Map();
    return flownThroats(exitM, await Promise.all([...weights].map(async ([mountId, share]) => {
      const picked = picks.get(mountId);
      const fires = share > 0 && !unlitTarget(mountId, base, picked ? replacedMountId ?? mountId : mountId);
      return { mountId, share, count: mountMotorCount(base, mountId),
        throatM: fires ? await throatFor(picked?.entry.motorId ?? overrideFor(assignedMotorIds, mountId)) : null };
    })));
  };

  /** The equivalent stage exit this candidate should fly, or null for none. */
  const exitForCandidate = async (pick: NozzlePick, keepTypedExit: boolean): Promise<number | null> => {
    if (!kbf) return null;
    if (keepTypedExit) return typedStageExitM;
    const parts = await Promise.all(targets.filter(m => !unlitTarget(m.id)).map(async m => ({
      count: m.motorCount, exitDiameterM: (await pickedExitFor(m.id, pick)) ?? null,
    })));
    return equivalentExitDiameterM([...parts, ...otherParts]);
  };
  // The shared construction — this used to be a private copy that omitted
  // `timeStep`, so a design carrying its own step from its .ork gave one set
  // of numbers here and a different set on the Launch button.
  const simOpts = kernelSimOptions(launch, { aeroMode, effectiveKbf: kbf });
  const supersonicSimOpts = kernelSimOptions(launch, { aeroMode: 'supersonic' });
  const deploysOnCharge = deploysOnEjectionCharge(tree);

  // Keep distinguishing prefixes even when the filters leave only one member of a catalogue clash.
  const catalogueById = new Map(sweepLabelCatalogue.map(m => [m.motorId, m]));
  for (const candidate of curveEntries) catalogueById.set(candidate.motorId, candidate);
  const catalogue = [...catalogueById.values()];
  // @atestani, TRF #162, 2026-10-06: maker display must not rewrite exported runs.
  const namesFor = (showMaker: boolean) => {
    const base = batchMotorNames(curveEntries, showMaker);
    return new Map(candidates.map(entry => [batchCandidateKey(entry), batchCandidateLabel(entry, base, showMaker, catalogue)]));
  };
  const names = namesFor(true);
  const storedNames = namesFor(false);
  const designMountNames = new Map(namedBatchMounts(motorMounts(tree).map(m => ({ id: m.id!, mountName: mountName(m) })))
    .map(m => [m.id, m.mountName]));
  const noteSweep = (run: SimRun) => {
    if (includedMotorCaution) appendRunComment('batch-included-motor', run, includedMotorCaution, 'caution');
    if (!refused.size) return;
    const ids = [...refused];
    const names = noteNameSample(ids, id => noteText(designMountNames.get(id) ?? id));
    const omission = `Build-refused mounts were left off this flight: ${names}.`;
    appendRunComment('build-refused-mounts', run, omission.replace(/\|/g, '/'), 'info');
  };

  const motorAdvisoriesFor = (assigned: readonly (readonly [string, MountMotor])[], delays: DelayResolution['mounts'],
    candidateEntries: ReadonlyMap<string, BatchCandidate>) => {
    const delayByMount = new Map(delays.map(record => [record.mountId, record.flownDelay]));
    const fitMotorNames = new Map<string, string>();
    const advisoryMotors = assigned.map(([id, mm]) => {
      const entry = candidateEntries.get(id) ?? mountedDelayEntry(mm, catalogue);
      const delay = delayByMount.get(id);
      const flownDelay = delay === 'plugged' ? Infinity : delay ?? NaN;
      fitMotorNames.set(id, batchFlownName(entry, flownDelay, catalogue, flownMotorLabel) ?? mm.label);
      const label = batchFlownName(entry, flownDelay, catalogue);
      return [id, label === undefined ? mm : { ...mm, label }] as const;
    });
    return { advisoryMotors, fitMotorNames };
  };

  // Read the completed flight's installed vector, not the requested assignments:
  // a refused ignition was never installed. This changes no flight inputs.
  const batchMountsFor = (flownTree: RocketTree, candidateEntries: ReadonlyMap<string, BatchCandidate>,
    delays: DelayResolution['mounts'], displayNames = designMountNames, result?: import('@online-openrocket/engine').FlightResult,
    candidateIgnitionSourceId?: string) => {
    const motors = new Map<string, Parameters<typeof loadoutMotorNames>[0][number]>();
    const delayByMount = new Map(delays.map(record => [record.mountId, record.flownDelay]));
    const { ignited, afterLanding } = ignitionEvidence(result);
    const branches = result ? [result, ...(result.branches ?? [])] : [];
    const stoppedEarly = result && branches.some(branch => branch.events?.length) && flightStoppedEarly(result);
    const records = motorMounts(flownTree).map(m => {
      const id = m.id!;
      const actual = delayByMount.get(id);
      const candidate = actual !== undefined ? candidateEntries.get(id) : undefined;
      const spec = overrideFor(assignedMotors, id);
      const kept = candidate === undefined && actual !== undefined && spec !== undefined;
      const meta = overrideFor(input.assignedMountMotors, id)?.meta;
      const loaded = kept ? mountedDelayEntry({ spec, meta: {
        ...meta, label: '', motorId: overrideFor(assignedMotorIds, id) ?? meta?.motorId,
      } }, catalogue) : undefined;
      const entry = candidate ?? loaded;
      const maker = entry && recordedExManufacturer(entry.manufacturerAbbrev, displayMotorManufacturer(entry));
      const ignition = !kept && candidate === undefined ? undefined
        : afterLanding.has(id) ? 'after-landing' as const
          : ignited.has(id) ? undefined
            : knownUnlitIgnition(targetIgnition(candidate !== undefined ? candidateIgnitionSourceId ?? id : id).event,
              !hasIgnitionSourceStage(flownTree, id)) ? 'never' as const
              : stoppedEarly ? 'flight-stopped' as const
                : ignited.size || branchLandings(branches).size ? 'never' as const : undefined;
      if (entry) {
        const flownDelay = actual === 'plugged' ? Infinity : actual;
        motors.set(id, { ...entry, flownDelay,
          displayName: candidate ? batchFlownName(candidate, flownDelay ?? NaN, catalogue) : undefined });
      }
      return {
        mountId: id, mountName: noteText(displayNames.get(id) ?? mountName(m)),
        role: candidate !== undefined ? 'candidate' as const : kept ? 'kept' as const : 'empty' as const,
        motor: candidate || loaded ? '' : null,
        count: mountMotorCount(flownTree, id),
        ...(maker === undefined ? {} : { motorDisplayManufacturer: maker }),
        ...(ignition === undefined ? {} : { ignition }),
      };
    });
    const motorNames = recordedLoadoutMotorNames([...motors.values()], catalogue);
    if (!motorNames) return { motors, mounts: undefined };
    let index = 0;
    const labelled = records.map(m => ({ ...m, motor: m.motor === null ? null : noteText(motorNames[index++]!) }));
    return { motors, mounts: validBatchMounts(labelled) ? labelled : undefined };
  };

  /**
   * ONE FLIGHT, for either pass: the model choice, the Mach backstop and the
   * delay rule. `legs` is the target mount's motor for a single-motor row, or
   * one entry per group mount for a combination.
   */
  const flyLegs = async (
    rocket: OrkRocket,
    legs: readonly {
      mountId: string;
      entry: BatchCandidate;
      spec: MotorSpec;
      meta?: MotorMeta;
      noListedDelay?: boolean;
    }[],
    probeTree: RocketTree,
    replacedMountId?: string,
    displayNames = designMountNames,
    keepTypedExit = false,
  ) => {
    // Opt-in matching sets must pass the same diameter-class check as each
    // mount's picker, before Launch can install any candidate leg.
    if (multiple) for (const leg of legs) {
      const mount = targets.find(m => m.id === leg.mountId);
      if (mount && !mount.boreAssumed && !fitsMount(mount.diameterMm, leg.entry)) {
        throw new Error(`Motor diameter does not fit ${noteText(displayNames.get(mount.id) ?? mount.label)}.`);
      }
    }
    const litLegs = legs.filter(l => !unlitTarget(l.mountId, probeTree, replacedMountId ?? l.mountId));
    const delaySearch = targetDelaySearch(litLegs.map(l => l.entry), autoDelay, deploysOnCharge);
    const pluggedLegs = new Set(litLegs.filter(l => delaySearch.plugged.has(l.entry)).map(l => l.mountId));
    const liveMountIds = new Set(motorMounts(probeTree).map((m) => m.id));
    const assigned: [string, MountMotor][] = Object.entries(assignedMotors)
      .filter(([id]) => liveMountIds.has(id) && !refused.has(id) && id !== replacedMountId && !legs.some((l) => l.mountId === id))
      .map(([id, spec]) => {
        const keptAutoDelay = overrideFor(input.assignedAutoDelays, id) === true && !unlitTarget(id, probeTree);
        const meta = overrideFor(input.assignedMountMotors, id)?.meta;
        const motorId = overrideFor(assignedMotorIds, id) ?? meta?.motorId;
        const entry = mountedDelayEntry({ spec, meta: { ...meta, label: '', motorId } }, catalogue);
        const label = motorLabel(entry, spec.ejectionDelay, { autoDelay: keptAutoDelay }, catalogue);
        return [id, {
          spec, label,
          meta: {
            // Legacy motors without either ID use manufacturer/designation,
            // exactly as Launch and the design-page delay evidence do.
            ...meta,
            label,
            motorId,
            ...(motorId?.startsWith('ex:') ? { exMotorId: motorId } : {}),
            autoDelay: keptAutoDelay,
          },
          ignition: targetIgnition(id),
        }];
      });
    for (const l of legs) {
      const ignition = targetIgnition(replacedMountId ?? l.mountId);
      // Batch is single-stage: burnout/ejection ignition needs a lower stage.
      // A never-lit target keeps the provisional fixed delay, as kept motors do.
      const unlit = unlitTarget(l.mountId, probeTree, replacedMountId ?? l.mountId);
      const meta = {
        autoDelay: delaySearch.auto.has(l.entry),
        ...l.meta,
        ...pickedNozzle(replacedMountId ?? l.mountId, l),
        delayPolicyMotor: l.entry,
      };
      if (unlit) meta.autoDelay = false;
      const label = motorLabel(l.entry, l.spec.ejectionDelay, meta, sweepCatalogue);
      assigned.push([l.mountId, {
        spec: l.spec, label, meta: { ...meta, label },
        ignition,
      }]);
    }
    // Retained Auto motors can fly hypothetical charges too; the run must name them.
    for (const [id, mm] of assigned) {
      const soldDelays = mm.meta.availableDelays;
      if (mm.meta.autoDelay && soldDelays?.length && soldDelays.every(d => !Number.isFinite(d))) pluggedLegs.add(id);
    }
    const adviseFixedDelays = new Set(litLegs.filter(l => delaySearch.advises.has(l.entry)).map(l => l.mountId));
    const mountNames = Object.fromEntries([...mounts.map((m) => [m.id, m.label]),
      ...motorMounts(probeTree).filter(m => !mounts.some(original => original.id === m.id))
        .map(m => [m.id, displayNames.get(m.id!) ?? mountName(m)])]);
    const flight = await flyLaunch(rocket, {
      assigned, tree: probeTree, adviseFixedDelays,
      candidateDelayEntries: new Map(legs.map(l => [l.mountId, l.entry])), motorCatalogue: catalogue,
      refusedMountIds: [...refused], hardware: undefined, primaryMountId: legs[0]!.mountId,
      mountNames,
      simOptions: simOpts, aeroMode, supersonic: model === 'supersonic',
      supersonicSimOptions: supersonicSimOpts,
      isOnLaunchStage: (id) => isOnLaunchStage(probeTree, id),
      onSupersonicUpgrade: () => {}, signal, yieldToUi,
    });
    for (const m of flight.delayResolution.mounts) {
      if (pluggedLegs.has(m.mountId) && m.mode === 'auto' && Number.isFinite(m.flownDelay)) m.exception = 'plugged-on-charge';
    }
    const bestSoldDelayMounts = flight.delayResolution.mounts.filter(m => adviseFixedDelays.has(m.mountId)
      && m.recommendedDelay !== null && m.recommendedDelay === m.flownDelay).map(m => m.mountName);
    const optimumForPlugged = flight.delayResolution.mounts.some(m => m.exception === 'plugged-on-charge');
    const flownModel = { aeroModel: aeroModelFor(aeroMode, flight.usedSupersonic), rogersKbf: rogersKbfFor(kbf, flight.usedSupersonic) };
    const firing = firingMotors(flight.result, probeTree, installedMounts(assigned, [...refused]));
    const ids = new Set(firing.flatMap(([, motor]) => {
      const id = motor.meta.exMotorId ?? motor.meta.motorId;
      return id ? [id] : [];
    }));
    const reportExits = new Map(pressureThrustActive(flownModel)
      ? await Promise.all([...ids].map(async id => [id, await exitFor(id)] as const)) : []);
    let nozzleCaution: string | undefined;
    if ((keepTypedExit || unavailableExits.size) && pressureThrustActive(flownModel)) {
      const nozzleTree = keepTypedExit || typedStageExitM === null ? probeTree
        : applyStageNozzles(probeTree, { [stageIdOfTarget]: null });
      const loadout = stageMotors(nozzleTree, assigned, [...refused]);
      const relevantIds = new Set(loadout.flatMap(stage => [...stage.motors, ...(keepTypedExit ? stage.unlitMotors ?? [] : [])]
        .map(m => m.motorId).filter(Boolean)));
      const catalogueFailed = [...relevantIds].some(id => unavailableExits.has(id));
      if (keepTypedExit || catalogueFailed) {
        const exits = new Map(await Promise.all([...relevantIds].map(async id => [id, await publishedMountedExitFor(id)] as const)));
        nozzleCaution = nozzleLoadCaution(nozzleTree, loadout, id => exits.get(id), { aeroMode, effectiveKbf: kbf }, catalogueFailed);
      }
    }
    const retainedWeighing = retainedHardware && !targetIds.includes(retainedHardware.mountId)
      && flight.delayResolution.mounts.some(m => m.mountId === retainedHardware.mountId) ? retainedHardware : undefined;
    return {
      res: flight.result, execMs: flight.execMs, flownDelay: flight.flownDelayS,
      delayResolution: flight.delayResolution, primaryMountId: legs[0]!.mountId,
      bestSoldDelayMounts, optimumForPlugged, autoDelay: (autoDelay || !!legs[0]?.noListedDelay)
        && assigned.find(([id]) => id === legs[0]!.mountId)?.[1].meta.autoDelay === true,
      ...flownModel,
      firing, mountNames, reportExits, nozzleCaution,
      // Provenance keys catalogue curves; hardware has its own motor-set term.
      assigned: assigned.map(([id, mm]): [string, MountMotor] => [id,
        !legs.some((l) => l.mountId === id) ? { ...mm, ...overrideFor(input.assignedMountMotors, id), ignition: mm.ignition } : mm,
      ]),
      retainedWeighing,
    };
  };

  const curveReportsFor = (flight: Awaited<ReturnType<typeof flyLegs>>, batchMounts: BatchMountRecord[] | undefined,
    candidateEntries: ReadonlyMap<string, BatchCandidate>) => {
    const excluded = nonFlightDelayLabels({ batchMounts });
    const firing = flight.firing.filter(([id]) => !excluded.has(id));
    const resolved = motorAdvisoriesFor(firing, flight.delayResolution.mounts, candidateEntries).advisoryMotors;
    const recordedNames = new Map(batchMounts?.map(mount => [mount.mountId, mount.motor]));
    const named = resolved.map(([id, motor]) => [id, { ...motor, label: recordedNames.get(id) ?? motor.label }] as const);
    return flownCurveReports(named, flight.mountNames, catalogue,
      pressureThrustActive(flight) ? id => flight.reportExits.get(id) : undefined);
  };

  const n = candidates.length;
  const includeSingles = input.includeSingles ?? true;
  const mirrorsFor = (split: BatchSplit) => input.skipMirrors === true && !!split.mountGroups
    && batchMirrorReason(tree, split.mountGroups.flat(), input.assignedIgnitions, input) === null;
  const total = batchFlightCount(n, splits.map(s => batchSplitCombination(s, { skipMirrors: mirrorsFor(s) })), includeSingles);
  const comboActive = splits.length > 0;
  const out: BatchRow[] = [];
  let lastPublish = -Infinity;
  let lastPublishedCount = -Infinity;
  const publishEvery = Math.max(8, Math.ceil(total / 200));
  const publish = (force = false) => {
    const now = performance.now();
    if (force || out.length - lastPublishedCount >= publishEvery && now - lastPublish >= 250) {
      lastPublish = now;
      lastPublishedCount = out.length;
      hooks.onRows?.([...out]);
    }
  };
  // Cache the request too: mixed-only pair splits may need the same motor on
  // several legs at once. A failed request becomes a row error wherever used.
  const curveCache = new Map<string, Promise<MotorSpec>>();
  const specCache = new Map<string, Promise<MotorSpec>>();
  const loadCurve = async (entry: BatchCandidate, delay: number): Promise<MotorSpec> => {
    // Dec21:S3a-2: a reused id can stand for a different size, delay or curve.
    if (exLibrary && entry.motorId.startsWith('ex:')) {
      return exToMotorSpec(requireListedExMotor(entry.designation,
        exLibrary.listed.get(entry.motorId), exLibrary.current.get(entry.motorId)), delay);
    }
    return cacheOnly ? fetchMotorSpec(entry, delay, signal, { cacheOnly, overlay: sweepOverlay })
      : fetchSpec(entry, delay, signal, { overlay: sweepOverlay });
  };
  const specFor = (entry: BatchCandidate): Promise<MotorSpec> => {
    const key = batchCandidateKey(entry);
    const cached = specCache.get(key);
    if (cached) return cached;
    const delay = provisionalDelay(entry);
    let curve = curveCache.get(entry.motorId);
    if (!curve) {
      curve = loadCurve(entry, delay);
      curveCache.set(entry.motorId, curve);
    }
    const spec = entry.batchDelay === undefined ? curve : curve.then(loaded => ({ ...loaded, ejectionDelay: delay }));
    specCache.set(key, spec);
    return spec;
  };

  const aero = { aeroMode, effectiveKbf: kbf, autoSupersonic: model === 'auto' };

  for (let i = 0; includeSingles && i < n; i++) {
    if (signal.aborted) break;
    const entry = candidates[i]!;
    const candidateKey = batchCandidateKey(entry);
    const label = names.get(candidateKey)!;
    const key = batchRowKey('single', [candidateKey]);
    hooks.onProgress?.({ done: i, total, current: label });
    await yieldToUi();
    try {
      const tooShort = multiple ? targets.find(m => m.maxMotorLengthM !== null && entry.length / 1000 > m.maxMotorLengthM + 1e-9) : undefined;
      if (tooShort) throw new Error(`Motor exceeds max motor length in ${noteText(designMountNames.get(tooShort.id) ?? tooShort.label)}.`);
      const spec = await specFor(entry);
      // What this candidate FLIES: the catalogue spec, or — for the one
      // motor the pad mass was weighed with, on the mount it was weighed
      // on — that spec with the hardware on it, exactly as the design page
      // flies it. The cache keeps the catalogue spec on purpose: the
      // cluster combination passes stay at catalogue weight; separate-ring
      // legs can carry the hardware on its actual recorded mount.
      const flown = batchFlownSpec(entry, spec, target.id, weighed);
      // This candidate's own stage nozzle, and the handle carrying it. Null
      // for a motor with no published exit — about two thirds of a 54 mm
      // sweep — which gets the nozzle-free handle and today's numbers.
      const keepTypedExit = typedExitApplies(typedStageExitM, targets.every(m => matchesLoadedMotor(m.id, entry.motorId, spec)));
      const exitM = await exitForCandidate({ entry, spec }, keepTypedExit);
      const keyTree = kbf && stageIdOfTarget !== '' && (exitM !== null || typedStageExitM !== null)
        ? applyStageNozzles(tree, { [stageIdOfTarget]: exitM }) : tree;
      const picks = new Map(targets.map(m => [m.id, { entry, spec }]));
      const weights = await weightsFor(sweepTree, picks, keepTypedExit);
      const throats = await throatsFor(sweepTree, exitM, weights, picks);
      const { rocket, flownRecovery } = sweepHandle(exitM, weights, throats);
      const f = await flyLegs(rocket,
        targets.map(m => ({
          mountId: m.id,
          entry,
          spec: batchFlownSpec(entry, spec, m.id, weighed),
          meta: {
            label: motorLabel(entry, flown.ejectionDelay, { autoDelay }, sweepCatalogue),
            manufacturer: entry.manufacturerAbbrev,
            motorId: entry.motorId,
            ...(entry.motorId.startsWith('ex:') ? { exMotorId: entry.motorId } : {}),
          },
          noListedDelay: listsNoDelay(entry),
        })), tree, undefined, designMountNames, keepTypedExit);
      const appliedWeighed = weighed && targetIds.includes(weighed.mountId) && isWeighedCandidate(entry, weighed, spec);
      const carriedWeighing = appliedWeighed && f.delayResolution.mounts.some(mount => mount.mountId === weighed.mountId);
      const physicsComponents = (kbf ? keyTree : await classicKeyTree(tree, f.assigned, keepTypedExit)).components;
      const provenance = provenanceKeyOf({
        physicsKey: physicsKeyOf(physicsComponents), physicsComponents,
        tree: withFlownNozzleThroats(withFlownNozzleWeights(keyTree, weights), throats),
        // The plugged exception flew Auto, whose design-page placeholder is 0.
        assigned: f.assigned.map(([id, mm]) => [id, targetIds.includes(id) ? {
          ...mm, spec: f.optimumForPlugged && mm.meta.autoDelay ? { ...spec, ejectionDelay: provisionalDelay(entry) } : spec,
        } : mm]),
        hardwareDeltaKg: appliedWeighed ? weighed.deltaKg : f.retainedWeighing?.deltaKg ?? 0,
        launch,
        aero,
      });
      const candidateEntries = new Map(targetIds.map(id => [id, entry]));
      const { mounts: batchMounts } = batchMountsFor(tree, candidateEntries, f.delayResolution.mounts, designMountNames, f.res);
      const motorDisplayName = batchFlownName(entry, f.flownDelay, catalogue);
      const displayMaker = displayMotorManufacturer(entry);
      const run = buildSimRun({
        unresolvedMotors, motorCatalogue: catalogue,
        flownCurves: curveReportsFor(f, batchMounts, candidateEntries),
        ...(input.measuredDryMassKg === null ? { unweighed: carriedWeighing || f.retainedWeighing ? 'airframe' : 'pad' } : {}),
        motorDisplayName,
        ...(entry.manufacturerAbbrev === 'EX' && displayMaker !== 'EX' ? { motorDisplayManufacturer: displayMaker } : {}),
        maxFlightTimeS: flownMaxFlightTimeS(launch),
        units,
        weatherSnapshot,
        advisoryLimits, safetyLimits, advisoryTree: keyTree,
        ...motorAdvisoriesFor(f.assigned, f.delayResolution.mounts, candidateEntries),
        flightOverrides: configuration?.flightOverrides, batch: true,
        inactiveStagesFlown: configuration?.inactiveStagesFlown,
        flightConfig: batchMounts ? mountLoadoutText(batchMounts) : 'Batch loadout not recorded',
        batchMounts, batchLoadoutUnavailable: !batchMounts,
        boosterMotors: keptBatchMotorLabels(batchMounts),
        result: f.res,
        delayResolution: f.delayResolution, primaryMountId: f.primaryMountId,
        mountPaths, refusedMountIds: [...refused],
        info,
        motor: { ...flown, ejectionDelay: f.flownDelay },
        meta: {
          label: motorLabel(entry, f.flownDelay, { autoDelay: f.autoDelay }, sweepCatalogue),
          manufacturer: entry.manufacturerAbbrev,
          motorId: entry.motorId,
          delayPolicyMotor: entry,
          availableDelays: policyDelayOptions(entry).filter((d) => Number.isFinite(d)),
          autoDelay: f.autoDelay,
          type: entry.type,
          propellant: entry.propInfo,
          motorCase: entry.caseInfo,
          motorCount: targetMotorCount,
          highPower: isHighPower(entry),
        },
        launch,
        rocketName,
        execMs: f.execMs,
        aeroModel: f.aeroModel,
        rogersKbf: f.rogersKbf,
        // The report and table use the configured positive exit stamp.
        // The stamp can still be present when no motor ignites.
        ...(exitM !== null && exitM > 0 ? { nozzleStages: [stageNameOfTarget] } : {}),
        recoveryStages,
        recoveryByStage,
        flownRecovery,
        ...(comboActive ? { motorConfig: 'single' } : {}),
        designKey: provenance.designKey,
        motorSetKey: provenance.motorSetKey,
        motorDataKey: provenance.motorDataKey,
        motorDataKeys: provenance.motorDataKeys,
        positionKeys: recordedPositionKeys(provenance),
      });
      if (multiple) run.batchTargetMountIds = [...targetIds];
      noteSweep(run);
      if (f.nozzleCaution) appendRunComment('nozzle-data-unavailable', run, f.nozzleCaution, 'caution');
      if (f.optimumForPlugged) notePluggedAtOptimum(run, 1);
      out.push({
        key, entry, label: motorDisplayName === undefined ? label : `${displayMaker} ${motorDisplayName}`, combo: false, run, exitM,
        ...(carriedWeighing ? { weighed: true } : {}),
        ...(usesReplacement(entry, spec, targetIds) ? { replacementEx: true } : {}),
        ...(replacedWeighing(entry, spec, targetIds) ? { replacementWeighing: true } : {}),
        ...(f.retainedWeighing ? { retainedWeighing: true } : {}),
        ...(f.optimumForPlugged ? { optimumForPlugged: true } : {}),
        ...(f.bestSoldDelayMounts.length ? { bestSoldDelayMounts: f.bestSoldDelayMounts } : {}),
      });
    } catch (e) {
      // Stop during a download is not a motor that "could not be flown".
      if (signal.aborted) break;
      out.push({ key, entry, label, combo: false, error: errorText(e) });
    }
    publish();
  }

  // ---- Combination passes (opt-in): symmetric group splits of the
  // cluster, each on a SEPARATE engine handle (the design handle is
  // untouched). Group mode = 2 halves (2+2 / 3+3); pair mode (6-ring) =
  // 3 opposite-tube pairs. Separate tubes default to every ordered arrangement;
  // split clusters fly every MULTISET except all-same (covers 4+2 and 2+2+2 —
  // the owner's real-world configs, 2026-08-05d).
  let done = includeSingles ? n : 0;
  for (const split of splits) {
    if (signal.aborted) break;
    const groups = split.mountGroups ?? split.mountIds.map(id => [id]);
    const allSplitIds = groups.flat();
    const splitPaths = new Map(mountPaths);
    const recordSplitPath = (original: ComponentNode, copy: ComponentNode, group: number) => {
      const mountPath = original.id && originalPaths.get(original.id);
      if (mountPath && copy.id) splitPaths.set(copy.id, { mountPath, group });
      original.children?.forEach((child, i) => {
        const clonedChild = copy.children?.[i];
        if (clonedChild) recordSplitPath(child, clonedChild, group);
      });
    };
    groups.forEach((ids, i) => ids.forEach(id => {
      if (split.mountGroups) {
        const mountPath = originalPaths.get(id);
        if (mountPath) splitPaths.set(id, { mountPath, group: i + 1 });
      } else {
        const original = findNode(tree, target.id), copy = findNode(split.tree, id);
        if (original && copy) recordSplitPath(original, copy, i + 1);
      }
    }));
    const splitMountNames = new Map(designMountNames);
    const reservedNames = new Set(designMountNames.values());
    const originalName = mountName(findNode(tree, target.id));
    for (const id of split.mountGroups ? [] : split.mountIds) {
      const suffix = mountName(findNode(split.tree, id)).slice(originalName.length);
      const base = `${designMountNames.get(target.id)!}${suffix}`;
      let name = base;
      let index = 2;
      while (reservedNames.has(name)) name = `${base} ${index++}`;
      reservedNames.add(name);
      splitMountNames.set(id, name);
    }
    // Same strip and the same per-candidate re-apply as the single-motor
    // pass: `split.tree` is derived from the DESIGN tree, so it carries the
    // design's nozzles too, and its own pool is keyed on the equivalent exit
    // of whatever multiset is flying.
    const comboHandle = handlePool(clearStageNozzles(split.tree), [...allSplitIds, target.id]);
    // What each group mount FIRES: its group times every enclosing pod set or
    // strap-on ring (mountMotorCount on the split tree, the groups sitting
    // where the cluster sat). `split.groupSize` is the group alone, so a 4-ring
    // in a three-pod set was labelled "2× A + 2× B", stored as 4 motors and
    // given four motors' equivalent exit where the kernel burns twelve (audit
    // 2026-09-22, row 351, from review — the single-motor pass above already
    // counted the pods through `target.motorCount`).
    const groupFires = groups.map(ids => ids.reduce((sum, id) => sum + mountMotorCount(split.tree, id), 0));
    const skipMirrors = mirrorsFor(split);
    const combination = batchSplitCombination(split, { skipMirrors });
    const ordered = combination.ordered;
    for (const idxs of comboAssignments(n, split.mountIds.length, ordered && !skipMirrors)) {
      if (signal.aborted) break;
      const entries = idxs.map((i) => candidates[i]!);
      // Collapse equal groups for the label: [A,A,B] → "4× A + 2× B", each
      // group counted as the motors it fires (pods included).
      const counts = new Map<string, { entry: BatchCandidate; fires: number }>();
      entries.forEach((e, k) => {
        const key = batchCandidateKey(e);
        const cur = counts.get(key);
        if (cur) cur.fires += groupFires[k]!;
        else counts.set(key, { entry: e, fires: groupFires[k]! });
      });
      const label = [...counts.values()]
        .map(({ entry: e, fires }) => `${fires}× ${names.get(batchCandidateKey(e))!}`)
        .join(' + ');
      const configTag = split.mountIds.length === 2
        ? `mixed ${split.groupSize}+${split.groupSize}`
        : counts.size === 2 ? 'mixed 4+2' : 'mixed 2+2+2';
      const key = ordered ? `${configTag}:${JSON.stringify(groups.map((ids, k) => [ids, batchCandidateKey(entries[k]!)]))}`
        : batchRowKey(configTag, entries.map(batchCandidateKey));
      const arrangement = (assignment: readonly number[], motorNames = names) => groups.map((ids, k) =>
        `${ids.map(id => noteText(splitMountNames.get(id)!)).join(', ')}: ${noteText(motorNames.get(batchCandidateKey(candidates[assignment[k]!]!))!)}`).join('; ');
      const mirrorMembers = skipMirrors ? batchMirrorMembers(idxs).slice(1) : [];
      const mirrors = mirrorMembers.map(member => arrangement(member));
      hooks.onProgress?.({ done, total, current: label });
      done++;
      await yieldToUi();
      try {
        const tooShort = split.mountGroups ? targets.find(m => m.maxMotorLengthM !== null
          && entries.some(e => e.length / 1000 > m.maxMotorLengthM! + 1e-9)) : undefined;
        if (tooShort) throw new Error(`Motor exceeds max motor length in ${noteText(designMountNames.get(tooShort.id) ?? tooShort.label)}.`);
        const specs = await Promise.all(entries.map(specFor));
        /*
         * The multiset's own equivalent nozzle. split.tree has already broken
         * the cluster into one mount per group, so each entry contributes its
         * group's worth of exits; equivalentExitDiameterM sums the AREAS and
         * returns null the moment any leg is unknown — which is the honest
         * answer for a mixed combination the database only half covers.
         */
        const comboParts = () => Promise.all(groups.flatMap((ids, k) => ids.flatMap(id => {
          const sourceId = split.mountGroups ? id : target.id;
          if (unlitTarget(id, split.tree, sourceId)) return [];
          return [Promise.resolve(pickedExitFor(sourceId, { entry: entries[k]!, spec: specs[k]! })).then(exit => ({
            count: mountMotorCount(split.tree, id), exitDiameterM: exit ?? null,
          }))];
        })));
        const matchesLoaded = split.mountGroups && groups.every((ids, k) =>
          ids.every(id => matchesLoadedMotor(id, entries[k]!.motorId, specs[k]!)));
        const keepTypedExit = typedExitApplies(typedStageExitM, matchesLoaded === true);
        const exitM = !kbf ? null : keepTypedExit ? typedStageExitM
          : equivalentExitDiameterM([...(await comboParts()).filter(p => p.count > 0), ...otherParts]);
        // Group mount ids are temporary flight machinery, not a design edit.
        const keyTree = kbf && stageIdOfTarget !== '' && (exitM !== null || typedStageExitM !== null)
          ? applyStageNozzles(tree, { [stageIdOfTarget]: exitM }) : tree;
        // The split tree is what this candidate flies — its group mounts do
        // not exist in `tree`, and the replaced cluster mount's motor is not
        // aboard the shared Launch runner's probe.
        const appliedWeighed = split.mountGroups?.some((ids, k) => mixedGroupUsesWeighing(entries[k]!, ids, weighed, specs[k])) ?? false;
        const picks = new Map(groups.flatMap((ids, k) => ids.map(id => [id, { entry: entries[k]!, spec: specs[k]! }] as const)));
        const weights = await weightsFor(split.tree, picks,
          keepTypedExit, split.mountGroups ? undefined : target.id);
        const { rocket, flownRecovery } = comboHandle(exitM, weights,
          await throatsFor(split.tree, exitM, weights, picks, split.mountGroups ? undefined : target.id));
        const f = await flyLegs(rocket,
          groups.flatMap((ids, k) => ids.map(id => ({
            mountId: id,
            entry: entries[k]!,
            spec: split.mountGroups ? batchFlownSpec(entries[k]!, specs[k]!, id, weighed) : specs[k]!,
            meta: {
              label: motorLabel(entries[k]!, specs[k]!.ejectionDelay, { autoDelay }, sweepCatalogue),
              manufacturer: entries[k]!.manufacturerAbbrev,
              motorId: entries[k]!.motorId,
              ...(entries[k]!.motorId.startsWith('ex:') ? { exMotorId: entries[k]!.motorId } : {}),
            },
            noListedDelay: listsNoDelay(entries[k]!),
          }))),
          split.tree, split.mountGroups ? undefined : target.id, splitMountNames, keepTypedExit);
        const manuf = [...new Set(entries.map((e) => e.manufacturerAbbrev))].join('+');
        const physicsComponents = (kbf ? keyTree : await classicKeyTree(split.tree, f.assigned, keepTypedExit)).components;
        const provenance = provenanceKeyOf({
          physicsKey: physicsKeyOf(physicsComponents), physicsComponents,
          tree: withFlownNozzleWeights(keyTree, weights),
          assigned: f.assigned.map(([id, mm]) => {
            const leg = groups.findIndex(ids => ids.includes(id));
            return [id, leg >= 0 && (f.optimumForPlugged || split.mountGroups) ? {
              ...mm, spec: { ...(split.mountGroups ? specs[leg]! : mm.spec),
                ...(f.optimumForPlugged && mm.meta.autoDelay ? { ejectionDelay: provisionalDelay(entries[leg]!) } : {}) },
            } : mm];
          }),
          hardwareDeltaKg: appliedWeighed ? weighed!.deltaKg : f.retainedWeighing?.deltaKg ?? 0,
          launch,
          aero,
        });
        const candidateEntries = new Map(groups.flatMap((ids, k) => ids.map(id => [id, entries[k]!] as const)));
        const { mounts: batchMounts, motors: recordedMotors } = batchMountsFor(split.tree, candidateEntries,
          f.delayResolution.mounts, splitMountNames, f.res, split.mountGroups ? undefined : target.id);
        const run = buildSimRun({
          unresolvedMotors, motorCatalogue: catalogue,
          flownCurves: curveReportsFor(f, batchMounts, candidateEntries),
          ...(input.measuredDryMassKg === null ? { unweighed: appliedWeighed || f.retainedWeighing ? 'airframe' : 'pad' } : {}),
          maxFlightTimeS: flownMaxFlightTimeS(launch),
          units, advisoryLimits, safetyLimits,
          weatherSnapshot,
          advisoryTree: kbf && stageIdOfTarget !== '' && (exitM !== null || typedStageExitM !== null)
            ? applyStageNozzles(split.tree, { [stageIdOfTarget]: exitM }) : split.tree,
          ...motorAdvisoriesFor(f.assigned, f.delayResolution.mounts, candidateEntries),
          flightOverrides: configuration?.flightOverrides, batch: true,
          inactiveStagesFlown: configuration?.inactiveStagesFlown,
          flightConfig: batchMounts ? mountLoadoutText(batchMounts) : 'Batch loadout not recorded',
          batchMounts, batchLoadoutUnavailable: !batchMounts,
          boosterMotors: keptBatchMotorLabels(batchMounts),
          result: f.res,
          delayResolution: f.delayResolution, primaryMountId: f.primaryMountId,
          mountPaths: splitPaths, refusedMountIds: [...refused],
          batchGroups: groups,
          info,
          motor: { ...specs[0]!, ejectionDelay: f.flownDelay },
          meta: {
            label,
            manufacturer: manuf,
            motorId: entries[0]!.motorId,
            autoDelay: f.autoDelay,
            motorCount: groupFires.reduce((a, b) => a + b, 0),
            highPower: entries.some((e) => isHighPower(e)),
          },
          launch,
          rocketName,
          execMs: f.execMs,
          aeroModel: f.aeroModel,
          rogersKbf: f.rogersKbf,
          ...(exitM !== null && exitM > 0 ? { nozzleStages: [stageNameOfTarget] } : {}),
          recoveryStages,
          recoveryByStage,
          flownRecovery,
          motorConfig: configTag,
          designKey: provenance.designKey,
          motorSetKey: provenance.motorSetKey,
          motorDataKey: provenance.motorDataKey,
          motorDataKeys: provenance.motorDataKeys,
          positionKeys: recordedPositionKeys(provenance),
        });
        if (split.mountGroups) run.batchTargetMountIds = [...allSplitIds];
        // The stored designation is the combo label so saved runs read right.
        run.motor = [...counts.values()]
          .map(({ entry: e, fires }) => `${fires}× ${storedNames.get(batchCandidateKey(e))!}`)
          .join(' + ');
        const delayByMount = new Map(f.delayResolution.mounts.map(record => [record.mountId, record.flownDelay]));
        const flownCounts = new Map<string, { label: string; storedLabel: string; count: number; entry: BatchCandidate }>();
        let knownPolicy = false;
        groups.forEach((ids, k) => {
          const entry = entries[k]!;
          for (const id of ids) {
            const actual = delayByMount.get(id);
            const delay = actual === 'plugged' ? Infinity : actual ?? NaN;
            const motorName = batchFlownName(entry, delay, catalogue);
            knownPolicy ||= motorName !== undefined;
            const display = motorName === undefined ? names.get(batchCandidateKey(entry))! : `${displayMotorManufacturer(entry)} ${motorName}`;
            const storedLabel = motorName === undefined ? storedNames.get(batchCandidateKey(entry))! : `${entry.manufacturerAbbrev} ${motorName}`;
            const key = JSON.stringify([batchCandidateKey(entry), storedLabel]);
            const count = mountMotorCount(split.tree, id);
            const prior = flownCounts.get(key);
            if (prior) prior.count += count;
            else flownCounts.set(key, { label: display, storedLabel, count, entry });
          }
        });
        const comboLabel = (field: 'label' | 'storedLabel') => [...flownCounts.values()]
          .map(e => `${e.count}× ${e[field]}`).join(' + ');
        if (knownPolicy) run.motorDisplayName = comboLabel('storedLabel');
        const reportedEntries = batchMounts && batchLoadoutText(run)
          ? mountLoadoutGroups(batchMounts).flatMap(([mount]) => mount?.motor != null ? [recordedMotors.get(mount.mountId)] : [])
          : [...(knownPolicy ? flownCounts : counts).values()].map(({ entry }) => entry);
        const listedValues = (values: (string | undefined)[]) =>
          values.some(Boolean) ? values.map(value => value || '—').join(' + ') : '';
        run.motorType = listedValues(reportedEntries.map(entry => motorTypeLabel(entry?.type)));
        run.motorCase = listedValues(reportedEntries.map(entry => entry?.caseInfo));
        noteSweep(run);
        if (f.nozzleCaution) appendRunComment('nozzle-data-unavailable', run, f.nozzleCaution, 'caution');
        if (f.optimumForPlugged) notePluggedAtOptimum(run, entries.length);
        if (mirrors.length) {
          const storedMappings = mirrorMembers.map(member => `${arrangement(member, storedNames)} — same flight as ${arrangement(idxs, storedNames)}`);
          const note = `Skipped symmetric arrangements (identical tubes; the model has no per-motor thrust-offset torque): ${storedMappings.join('. ')}. Their computed numbers can differ slightly from rounding (by millimetres in the app’s tests). Delay and optimum delay are not shown for skipped arrangements.`.replace(/\|/g, '/');
          appendRunComment('batch-symmetric-arrangements', run, note, 'info');
        }
        out.push({
          key, entry: entries[0]!, label: knownPolicy ? comboLabel('label') : label, combo: true, run, exitM,
          ...(mirrors.length ? { mirrors } : {}),
          ...(appliedWeighed ? { weighed: true } : {}),
          ...(entries.some((entry, k) => usesReplacement(entry, specs[k]!, split.mountGroups?.[k] ?? [target.id]))
            ? { replacementEx: true } : {}),
          ...(entries.some((entry, k) => replacedWeighing(entry, specs[k]!, split.mountGroups?.[k] ?? [target.id]))
            ? { replacementWeighing: true } : {}),
          ...(f.retainedWeighing ? { retainedWeighing: true } : {}),
          ...(f.optimumForPlugged ? { optimumForPlugged: true } : {}),
          ...(f.bestSoldDelayMounts.length ? { bestSoldDelayMounts: f.bestSoldDelayMounts } : {}),
        });
      } catch (e) {
        if (signal.aborted) break;
        out.push({ key, entry: entries[0]!, label, combo: true, error: errorText(e),
          ...(mirrors.length ? { mirrors } : {}) });
      }
      publish();
    }
  }

  publish(true);
  return { rows: out, stopped: signal.aborted };
}
