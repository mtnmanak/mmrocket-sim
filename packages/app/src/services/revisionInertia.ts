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

const someFlatFin = (tree: RocketTree, test: (node: ComponentNode) => boolean): boolean => {
  const visit = (node: ComponentNode): boolean => (flatFins.has(node.type) && test(node)) || (node.children?.some(visit) ?? false);
  return tree.components.some(visit);
};
export const hasFlatFins = (tree: RocketTree): boolean => someFlatFin(tree, () => true);
/** A flat fin set with cant, in any stage or pod: each of its flights takes the corrected roll pair (round 2 row 24). */
export const hasFlatFinCant = (tree: RocketTree): boolean => someFlatFin(tree, node => num(node, 'cant', 0) !== 0);

/**
 * Reach of the corrected roll damping in a flight WITHOUT cant. Nothing drives its roll, but the step-by-step
 * integration of hard pitching leaves a small roll rate, and the kernel damps a roll from 0.1 rad/s up
 * (FinSetCalc.calculateDampingMoment), so a run whose recorded peak reached that flew through the changed law.
 * Measured against the kernel before it: of 133 design files without cant (each in four models) one flight moved,
 * by 1 cm, and its record stayed under 0.1 (a step inside the integration crossed it). In random designs in
 * wind every run with a record of 0.1 or more moved: by up to 1 cm, and with two fins by up to 430 m.
 */
const KERNEL_DAMPED_ROLL_RAD_S = 0.1;
export function rollDampingRunReached(run: { maxRollRateRadS?: number | null }): boolean {
  return typeof run.maxRollRateRadS === 'number' && run.maxRollRateRadS >= KERNEL_DAMPED_ROLL_RAD_S;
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
