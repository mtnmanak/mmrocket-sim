import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { clusterCount } from '../tree/cluster.js';
import { num, numOrNull } from '../tree/nodeNum.js';

const fins = new Set(['trapezoidfinset', 'ellipticalfinset', 'freeformfinset', 'tubefinset']);
const asymmetricParts = new Set(['fairing', 'protuberance', 'launchlug', 'railbutton']);
// Plain rings retain their offset but fly on the centerline, as in desktop OpenRocket.
const radialParts = new Set(['innertube', 'masscomponent', 'parachute', 'streamer', 'shockcord']);
const recoveryParts = new Set(['parachute', 'streamer', 'shockcord']);

/** Recovery offsets newly forwarded by the kernel bridge for audit K6. */
export function hasRecoveryRadialOffset(tree: RocketTree): boolean {
  const offset = (node: ComponentNode): boolean =>
    (recoveryParts.has(node.type) && num(node, 'radialPosition', 0) !== 0)
    || (node.children?.some(offset) ?? false);
  return tree.components.some(offset);
}

/**
 * Conservative eligibility for the true-CG roll correction, evaluated on the
 * saved run's tree. This is not a claim that its numerical result changed:
 * symmetric layouts and already-correct ballast are intentionally included.
 * Motor schedules, separation and overrides can destroy launch-time symmetry.
 */
/**
 * Whether anything in the tree can drive roll: a fin set with a nonzero cant.
 * Roll torque in the kernel comes only from fin cant, and roll damping only from
 * a roll rate, so a flight with no canted fin never rolls and its trajectory
 * does not depend on the roll inertia at all — only the reported Ir does. The
 * saved-run revision for the true-CG roll inertia is gated on this, so v0.143
 * runs on uncanted designs are not sent back for a Launch that changes nothing.
 * This gate applies only to roll-inertia changes: a sideways recovery offset
 * also changes pitch/yaw inertia through RigidBody.rebase's Iyy without cant.
 */
export function hasRollForcing(tree: RocketTree): boolean {
  const canted = (node: ComponentNode): boolean =>
    (fins.has(node.type) && num(node, 'cant', 0) !== 0) || (node.children?.some(canted) ?? false);
  return tree.components.some(canted);
}

/** The fin sets whose cant reaches the kernel: its bridge passes no cant to tube fins. */
const flatFins = new Set(['trapezoidfinset', 'ellipticalfinset', 'freeformfinset']);

/** What the kernel flies as a flat fin set: a camera shroud is lowered to one freeform fin, without cant. */
const flatFinOrShroud = new Set([...flatFins, 'fairing']);
const somePart = (tree: RocketTree, test: (node: ComponentNode) => boolean): boolean => {
  const visit = (node: ComponentNode): boolean => test(node) || (node.children?.some(visit) ?? false);
  return tree.components.some(visit);
};
/** A part whose roll damping follows the corrected law. */
export const hasFlatFins = (tree: RocketTree): boolean => somePart(tree, node => flatFinOrShroud.has(node.type));
/** A flat fin set with cant, in any stage or pod: each of its flights takes the corrected roll pair (round 2 row 24). */
export const hasFlatFinCant = (tree: RocketTree): boolean =>
  somePart(tree, node => flatFins.has(node.type) && num(node, 'cant', 0) !== 0);

/**
 * Reach of the corrected roll damping in a flight WITHOUT cant. Nothing drives its roll, but the step-by-step
 * integration of hard pitching leaves a small roll rate, and the kernel damps a roll from 0.1 rad/s up
 * (FinSetCalc.calculateDampingMoment). A step inside the integration can cross that while the recorded samples
 * stay lower, so the line is drawn at a tenth of it: flights that moved had records down to 0.02 rad/s. No record
 * counts as reached. Measured old against new kernel, 133 design files without cant in four models: 9 of 532
 * flights (6 files) recorded 0.01 or more and none of those moved; one flight moved, by 2 cm, with a record of 0.008.
 * At 0.005 it would be caught, with 30 flights marked. Separated boosters are not recorded and need no rule of
 * their own: in 120 staged flights (30 files) no booster moved, and none turned faster than 0.002 rad/s.
 */
const MARKED_ROLL_RAD_S = 0.01;
export function rollDampingRunReached(run: { maxRollRateRadS?: number | null }): boolean {
  const peak = run.maxRollRateRadS;
  return !(typeof peak === 'number' && Number.isFinite(peak) && Math.abs(peak) < MARKED_ROLL_RAD_S);
}

/**
 * CORD-25-1: a shock cord as long as the kernel's default packed length, 25 mm. The bridge lost that
 * length and flew 400 mm of cord. Same relative tolerance as the kernel's comparison; a typed mass
 * replaces the cord's own.
 */
export function isCordOfDefaultPack(node: ComponentNode): boolean {
  const pack = 0.025;
  return node.type === 'shockcord' && Math.abs(num(node, 'cordLength', 0.3) - pack) < 1e-8 * pack
    && numOrNull(node, 'overrideMass') === null;
}

export function affectsRollInertia(tree: RocketTree): boolean {
  const affected = (node: ComponentNode): boolean => {
    if (node.type === 'podset' || node.type === 'parallelstage') return true;
    if (radialParts.has(node.type)
      && num(node, 'radialPosition', 0) !== 0) return true;
    if (num(node, 'radiusOffset', 0) !== 0) return true;
    if (asymmetricParts.has(node.type)) return true;
    if (fins.has(node.type) && Math.trunc(num(node, 'finCount', node.type === 'tubefinset' ? 6 : 3)) <= 1) return true;
    if (node.type === 'innertube'
      && clusterCount(typeof node['cluster'] === 'string' ? node['cluster'] : undefined) > 1
      && num(node, 'clusterScale', 1) !== 0) return true;
    return node.children?.some(affected) ?? false;
  };
  return tree.components.some(affected);
}
