import type { EngineWarning } from '@online-openrocket/engine';

/** What a saved run recorded about its falls. */
export interface TumbleRunEvidence {
  timeToApogee?: number;
  totalFlightTime?: number;
  deployments?: readonly { time: number }[];
  branches?: readonly { tumbles?: boolean }[];
  simWarnings?: readonly EngineWarning[];
}

/** A tumble that starts less than this before the first canopy opens leaves the flight practically as it was. */
const SHORT_FALL_S = 0.5;

/**
 * The run-level reach of the kernel's tumble gate (TUMBLE-GATE-1). A flight in which nothing tumbled is
 * bit-identical. A separated branch records its tumble, and so does the main flight when the design has no
 * recovery device. Otherwise the main flight's tumble is not recorded; the gate has only been seen to
 * act after apogee, so a run counts as reached when its fall before the first opening is long or when no opening is on
 * record. This names more runs than really change: a saved run does not say whether the gate applies.
 */
export function tumbleGateRunReached(run: TumbleRunEvidence): boolean {
  if (run.branches?.some(branch => branch.tumbles === true)) return true;
  const descent = run.simWarnings?.map(w => (w as { noRecoveryDescent?: unknown }).noRecoveryDescent).find(d => d !== undefined);
  if (descent !== undefined) return descent !== 'ballistic';
  const apogee = run.timeToApogee;
  if (typeof apogee !== 'number' || !Number.isFinite(apogee)) return false;
  if (typeof run.totalFlightTime === 'number' && run.totalFlightTime <= apogee) return false;
  return Math.min(...(run.deployments ?? []).map(d => d.time).filter(Number.isFinite)) - apogee > SHORT_FALL_S;
}
