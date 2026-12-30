import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { numOrNull } from '../tree/nodeNum.js';
import { applyStageNozzles, findNode, FLIGHT_NOZZLE_COPY_EXIT, FLIGHT_NOZZLE_THROAT, FLIGHT_NOZZLE_WEIGHT,
  type FlightNozzleNode } from '../tree/treeModel.js';
import { equivalentExitDiameterM, mountedNozzleExit, mountedPublishedExit, type StageMotors } from './nozzleFollow.js';
import type { AeroState } from './designDerivation.js';
import { nozzleLoadFailure, publishedThroatSync } from './nozzleDb.js';
import { noteText } from './noteField.js';

export type PublishedExitLookup = (motorId: string) => number | null | undefined;

/** Shared with batch handles; symbols are deliberately absent from serialized designs. */
export function withFlownNozzleWeights<T extends RocketTree>(tree: T, weights: ReadonlyMap<string, number>): T {
  if (!weights.size) return tree;
  const walk = (nodes: ComponentNode[]): ComponentNode[] => nodes.map(n => ({ ...n,
    ...(n.id && weights.has(n.id) ? { [FLIGHT_NOZZLE_WEIGHT]: weights.get(n.id) } : {}),
    ...(n.children ? { children: walk(n.children) } : {}),
  } as FlightNozzleNode));
  return { ...tree, components: walk(tree.components) };
}

const typedShareLookup = (node: ComponentNode, motors: StageMotors['motors']): boolean =>
  (numOrNull(node, 'nozzleExitDiameter') ?? 0) > 0
  && new Set(motors.map(m => JSON.stringify([m.motorId || m.identity, m.exDefinitionKey, m.statedNozzleExitM]))).size > 1;

type NozzleShare = { exit: number | null | undefined; caseDiameterM?: number };

function automaticStageExit(stage: StageMotors, lookup: PublishedExitLookup, onPending?: () => void): number | null {
  return equivalentExitDiameterM(stage.motors.map(motor => ({
    count: motor.count, exitDiameterM: mountedNozzleExit(motor, () => {
      const exit = mountedPublishedExit(motor, lookup);
      if (exit === undefined) onPending?.();
      return exit;
    }) ?? null,
  })));
}

const usableSize = (d: number | null | undefined): d is number => d != null && Number.isFinite(d) && d > 0;
const caseAreaSplit = (parts: readonly NozzleShare[]): boolean =>
  parts.every(p => usableSize(p.caseDiameterM)) && new Set(parts.map(p => p.caseDiameterM)).size > 1;

/** Dec21:S7b-3: preserve the typed total and weight unlike casings by area without usable exits. */
export function nozzleShareWeights(parts: readonly NozzleShare[], typed: boolean): number[] {
  if (parts.every(p => usableSize(p.exit))) return parts.map(p => p.exit! ** 2);
  if (typed && caseAreaSplit(parts)) return parts.map(p => p.caseDiameterM! ** 2);
  return parts.map(() => 1);
}

/** A failed catalogue chunk matters only if the stage could otherwise use the data. */
export function nozzleLoadAffectsFlight(
  tree: RocketTree, loadout: readonly StageMotors[], lookup: PublishedExitLookup,
  aero: Pick<AeroState, 'aeroMode' | 'effectiveKbf'>,
): boolean {
  if (aero.aeroMode === 'classic' && !aero.effectiveKbf) return false;
  return loadout.some(stage => {
    if (!stage.motors.length) return false; // Dec21:S7b-8: an all-Never stage cannot use a share.
    const node = findNode(tree, stage.stageId);
    if (!node) return false;
    const motors = [...stage.motors, ...(stage.unlitMotors ?? [])];
    const typed = typedShareLookup(node, motors);
    const relevant = typed ? motors : stage.motors;
    return (typed || numOrNull(node, 'nozzleExitDiameter') === null)
      && relevant.some(m => m.statedNozzleExitM === undefined && m.motorId && !m.motorId.startsWith('ex:') && lookup(m.motorId) == null)
      && relevant.every(m => m.statedNozzleExitM !== undefined || m.motorId && (!m.motorId.startsWith('ex:') || mountedPublishedExit(m, lookup) != null));
  });
}

/** The same failure disclosure for Launch and the shared headless/API runner. */
export function nozzleLoadCaution(
  tree: RocketTree, loadout: readonly StageMotors[], lookup: PublishedExitLookup,
  aero: Pick<AeroState, 'aeroMode' | 'effectiveKbf'>,
  catalogueFailed = true,
): string | undefined {
  if (aero.aeroMode === 'classic' && !aero.effectiveKbf) return undefined;
  const affected = catalogueFailed ? loadout.filter(stage => nozzleLoadAffectsFlight(tree, [stage], lookup, aero)) : [];
  const typedFailures = affected.filter(stage => {
    const node = findNode(tree, stage.stageId);
    return node && typedShareLookup(node, [...stage.motors, ...(stage.unlitMotors ?? [])]);
  });
  const casingSplits = loadout.filter(stage => {
    const node = findNode(tree, stage.stageId);
    if (!stage.motors.length || !node || !((numOrNull(node, 'nozzleExitDiameter') ?? 0) > 0)) return false;
    const parts = [...stage.motors, ...(stage.unlitMotors ?? [])].map(m => ({
      caseDiameterM: m.caseDiameterM, exit: mountedNozzleExit(m, () => mountedPublishedExit(m, lookup)),
    }));
    return caseAreaSplit(parts) && parts.some(p => !usableSize(p.exit));
  });
  const automaticFailures = affected.filter(stage => !typedFailures.includes(stage));
  const hasAutomaticExit = automaticFailures.length > 0 && loadout.some(stage => {
    const node = findNode(tree, stage.stageId);
    return node && numOrNull(node, 'nozzleExitDiameter') === null && automaticStageExit(stage, lookup) !== null;
  });
  // The exit flies, but without its throat the correction cannot fade at the end of the burn.
  const fadeLost = catalogueFailed ? loadout.filter(stage => {
    const node = findNode(tree, stage.stageId);
    if (!node || !stage.motors.some(m => m.motorId && !m.motorId.startsWith('ex:'))) return false;
    const typed = numOrNull(node, 'nozzleExitDiameter');
    return typed === null ? automaticStageExit(stage, lookup) !== null : typed > 0;
  }) : [];
  const fadeNote = fadeLost.length ? 'Nozzle data could not be loaded, so the app could not look up the nozzle throats for '
    + `${fadeLost.map(stage => noteText(stage.stageName)).join(', ')}. The nozzle correction stayed in full until burnout there, which can overstate thrust and apogee.` : undefined;
  const automaticNote = !automaticFailures.length ? undefined : typedFailures.length || hasAutomaticExit
    ? `Nozzle data could not be loaded, so ${automaticFailures.map(stage => noteText(stage.stageName)).join(', ')} flew without an automatic exit.`
    : nozzleLoadFailure;
  if (!typedFailures.length && !casingSplits.length) return [automaticNote, fadeNote].filter(Boolean).join(' ') || undefined;
  const splitNotes = [];
  if (casingSplits.some(stage => typedFailures.includes(stage))) {
    splitNotes.push('Nozzle data could not be loaded, so typed stage areas were divided by motor casing area.');
  }
  if (casingSplits.some(stage => !typedFailures.includes(stage))) {
    splitNotes.push('Some motors have no usable nozzle exit data, so typed stage areas were divided by motor casing area.');
  }
  if (typedFailures.some(stage => !casingSplits.includes(stage))) {
    splitNotes.push('Nozzle data could not be loaded, so typed stage areas were divided equally per motor copy.');
  }
  if (automaticNote) splitNotes.push(automaticNote);
  if (fadeNote) splitNotes.push(fadeNote);
  return `${splitNotes.join(' ')} This can change thrust and power-on drag when only some motors burn. Check the motor exits before relying on this flight.`;
}

const usableDiameter = (d: number | null | undefined): d is number =>
  typeof d === 'number' && Number.isFinite(d) && d > 0;

/** One firing mount's nozzle for the tail-off fade: published throat, and its part of the flown stage exit. */
export type FlownThroats = ReadonlyMap<string, { throatM: number | null; exitM: number }>;

/**
 * Tier 0 row 203 (Eric, 25 Dec 2026): the nozzle terms fade as a motor's thrust runs out, and the fade needs
 * its throat. The exit is the one that flies: the stage's exit area, typed or automatic, split among the
 * installed copies by the same shares as the burning area. A motor without a published throat (imported, or
 * not in the nozzle database) keeps its own part at full size until its burnout.
 */
export function flownThroats(
  stageExitM: number | null, parts: readonly { mountId: string; count: number; share: number; throatM: number | null | undefined }[],
): FlownThroats {
  const throats = new Map<string, { throatM: number | null; exitM: number }>();
  const total = parts.reduce((sum, p) => sum + p.count * p.share, 0);
  if (!usableDiameter(stageExitM) || !(total > 0)) return throats;
  for (const p of parts) {
    const exitM = stageExitM * Math.sqrt(p.share / total);
    if (usableDiameter(exitM)) throats.set(p.mountId, { throatM: usableDiameter(p.throatM) ? p.throatM : null, exitM });
  }
  return throats;
}

/** On a flight copy only. Symbols, like the weights: never serialized. */
export function withFlownNozzleThroats<T extends RocketTree>(tree: T, throats: FlownThroats): T {
  if (!throats.size) return tree;
  const walk = (nodes: ComponentNode[]): ComponentNode[] => nodes.map(n => {
    const t = n.id ? throats.get(n.id) : undefined;
    return { ...n,
      ...(t ? { [FLIGHT_NOZZLE_COPY_EXIT]: t.exitM } : {}),
      ...(t && t.throatM !== null ? { [FLIGHT_NOZZLE_THROAT]: t.throatM } : {}),
      ...(n.children ? { children: walk(n.children) } : {}),
    } as FlightNozzleNode;
  });
  return { ...tree, components: walk(tree.components) };
}

/** Resolve automatic exits on a flight copy only. Never persist this tree. */
export function withFlownNozzles<T extends RocketTree>(
  tree: T, loadout: readonly StageMotors[], publishedExitM: PublishedExitLookup,
  publishedThroatM: PublishedExitLookup = publishedThroatSync,
): { tree: T; unresolved: boolean } {
  const updates: Record<string, number> = Object.create(null) as Record<string, number>;
  const weights = new Map<string, number>();
  let unresolved = false;
  for (const stage of loadout) {
    const node = findNode(tree, stage.stageId);
    if (!node) continue;
    const typed = numOrNull(node, 'nozzleExitDiameter') !== null;
    // Automatic sums exclude known unlit motors; a typed total can include them.
    const motors = typed ? [...stage.motors, ...(stage.unlitMotors ?? [])] : stage.motors;
    const hasStatedWithUnlit = !typed && stage.unlitMotors?.length && motors.some(m => m.statedNozzleExitM !== undefined);
    if (hasStatedWithUnlit || motors.reduce((sum, m) => sum + (findNode(tree, m.mountId) ? m.count : 0), 0) > 1) {
      const exits = motors.map(m => mountedNozzleExit(m, () => mountedPublishedExit(m, publishedExitM)));
      if (typedShareLookup(node, motors) && exits.some(d => d === undefined)) unresolved = true;
      const shares = nozzleShareWeights(motors.map((m, i) => ({ exit: exits[i], caseDiameterM: m.caseDiameterM })), typed);
      motors.forEach((m, i) => weights.set(m.mountId, shares[i]!));
      // These motors remain installed in the kernel, but their exits were excluded from the automatic magnitude.
      if (!typed) stage.unlitMotors?.forEach(m => weights.set(m.mountId, 0));
    }
    if (typed || stage.motors.length === 0) continue;
    const exit = automaticStageExit(stage, publishedExitM, () => { unresolved = true; });
    if (exit !== null) updates[stage.stageId] = exit;
  }
  const flown = withFlownNozzleWeights(Object.keys(updates).length ? applyStageNozzles(tree, updates) as T : tree, weights);
  const throats = new Map<string, { throatM: number | null; exitM: number }>();
  for (const stage of loadout) {
    const node = findNode(flown, stage.stageId);
    if (!node || !stage.motors.length) continue;
    // Without weights one copy fires alone, or every firing copy has the same share.
    const weighted = [...stage.motors, ...(stage.unlitMotors ?? [])].some(m => weights.has(m.mountId));
    const parts = [...stage.motors, ...(weighted ? stage.unlitMotors ?? [] : [])].filter(m => findNode(flown, m.mountId));
    const stageExit = numOrNull(node, 'nozzleExitDiameter');
    if (!usableDiameter(stageExit)) continue;
    const nozzles = parts.map(m => {
      // A motor that never lights takes its share of a typed area, and needs no throat.
      const throatM = m.motorId && stage.motors.includes(m) ? publishedThroatM(m.motorId) : null;
      if (throatM === undefined) unresolved = true;
      return { mountId: m.mountId, count: m.count, share: weighted ? weights.get(m.mountId) ?? 0 : 1, throatM };
    });
    for (const [mountId, nozzle] of flownThroats(stageExit, nozzles)) throats.set(mountId, nozzle);
  }
  return { tree: withFlownNozzleThroats(flown, throats), unresolved };
}
