// Types for the copied BP Calculator engine (see engine.mjs). Units are the engine's own:
// inches, pounds, pound-force, psi, feet, degrees Fahrenheit, and GRAMS of powder.

export interface BpPins { type: string; count: number; /** Shear force of one pin, lbf. */ f: number }

export interface BpState {
  target: 'force' | 'pressure';
  method: 'direct' | 'piston';
  deployLoc: 'aft' | 'head';
  /** Inner diameter of the bay, in. */
  dia: number;
  /** Bay length from the rear bulkhead to the separation point, in. */
  len: number;
  /** 0 = empty bay, 1 = parachute packed tight against the charge. */
  pack: number;
  pins: readonly BpPins[];
  /** Friction holding the joint, lbf. */
  nosefric: number;
  /** Safety factor, %. */
  emargin: number;
  /** Whole rocket and the part pushed off, lb; 0 = not stated (no separation speed). */
  mr: number;
  nose: number;
  /** Distance over which the joint pushes, in. */
  shoulder: number;
  stroke: number;
  psi: number;
  useBand: boolean;
  /** false = sea-level air. */
  useAlt: boolean;
  /** Opening height above SEA LEVEL, ft. */
  alt: number;
  ambF: number;
  pistonAbs: number;
  /** Extra powder on top of the result, %. */
  margin: number;
}

export interface BpResult {
  /** Grams; NaN when the model finds no answer up to 400 g. */
  charge: number;
  /** `charge` plus `margin` percent, g. */
  flight: number;
  /** The charge at the 40 % safety factor, g, and `flight` divided by it. */
  charge40: number;
  overCharge: number;
  /** psi above the outside air, and lbf on the bulkhead. */
  Ptarget: number;
  Freq: number;
  Fshear: number;
  /** Separation speed, ft/s; NaN without both masses. */
  vnc: number;
  /** Share of the powder's heat credited in thin air, 0 to 1. */
  eta: number;
  altBlend: number;
  /** in³ */
  Vgeo: number;
  /** Outside air, psi. */
  Patm: number;
}

export function compute(state: BpState): BpResult;
export const PIN_TYPES: Readonly<Record<string, { label: string; f: number }>>;
/** Grams per (psi × in³) of the classic formula m = PV/RT. */
export const K_CLASSIC: number;
export const P_SEA: number;
export const ALT_FLOOR_P: number;
export const SF_FLOOR: number;
