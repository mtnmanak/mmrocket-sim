import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { flownTransitionEnds } from '../tree/transitionRadii.js';
import { kernelNum } from '../tree/kernelDefaults.js';
import type { AtmosphereModel } from './atmosphere.js';

/**
 * C18 (Eric, 2026-12-15: "go on ... C18 (b)"): the kernel's A16 boat-tail base law
 * (BarrowmanCalculator.boatTailWithinCap, cap 16 deg + 0.001 deg) acts only in the Supersonic
 * model, Hybrid's supersonic endpoint, and Auto once it re-flies Supersonic. Rogers Kbf and
 * Classic Extended Barrowman never read it. Stored runs carry 'auto-supersonic' for the Auto case.
 */
export function usesSupersonicBoatTail(model?: AtmosphereModel): boolean {
  return model?.aeroMode === 'supersonic' || model?.aeroMode === 'auto-supersonic'
    || model?.aeroMode === 'hybrid' || (model?.aeroMode === 'auto' && model.autoSupersonic === true);
}

/** The kernel's cap and its inclusive tolerance, in degrees. */
const CAP_DEG = 16;
const CAP_TOLERANCE_DEG = 1e-3;

/**
 * Whether the design has a part the A16 law can reach: a transition that narrows toward its
 * aft end with a chord half-angle atan((r_fore - r_aft) / length) at or below 16 deg (+0.001).
 * The kernel then applies the law to the base behind that part, at Mach above 1.05 only.
 *
 * A SUPERSET of the kernel's reach, on purpose (a refusal is the safe direction):
 * - whether that base is exposed is not tested here: the kernel decides it from the next
 *   part's fore radius in the flown configuration (in-line pods, stage separation), so a
 *   gentle taper followed by a tube of its own aft radius is still named;
 * - Mach is not knowable from the design: a flight that never passes Mach 1.05 is
 *   bit-identical, but nothing here can tell that before it is flown;
 * - a transition whose radius the kernel cannot resolve (two automatic ends facing each
 *   other) is named.
 * Nose cones are not: a nose cone, flipped or not, ends in a point and leaves no base. A
 * zero-length transition is a disk to the kernel (both radii the larger) and never narrows.
 */
export function affectsSupersonicBoatTail(tree: RocketTree): boolean {
  const ends = flownTransitionEnds(tree);
  const visit = (n: ComponentNode): boolean => {
    if (n.type === 'transition') {
      const { fore, aft } = ends(n);
      if (fore === undefined || aft === undefined || !Number.isFinite(fore) || !Number.isFinite(aft)) return true;
      const length = kernelNum(n, 'length');
      if (length > 0 && aft < fore) {
        const thetaDeg = Math.atan2(fore - aft, length) * 180 / Math.PI;
        if (thetaDeg <= CAP_DEG + CAP_TOLERANCE_DEG) return true;
      }
    }
    return (n.children ?? []).some(visit);
  };
  return tree.components.some(visit);
}

/**
 * The run-level half of the C18 scope. The kernel's A16 weight is 0 at Mach 1.05 and below, so a
 * flight that never passes Mach 1.05 is bit-identical before and after C18 (C18-tables §4: a run
 * peaking at Mach 1.0464 is bit-identical). The run's recorded peak Mach is read with a margin:
 * the integrator also evaluates the drag between recorded steps, so only a recorded peak below
 * Mach 1.0 counts as unreached. A run with no recorded peak (older stores) counts as reached.
 */
const BOAT_TAIL_UNREACHED_BELOW_MACH = 1.0;
export function boatTailRunReached(run: { maxMach?: number }): boolean {
  const peak = run.maxMach;
  return !(typeof peak === 'number' && Number.isFinite(peak) && peak < BOAT_TAIL_UNREACHED_BELOW_MACH);
}
