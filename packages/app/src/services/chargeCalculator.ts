import { compute, K_CLASSIC, PIN_TYPES, type BpState } from '../vendor/bp-calculator/engine.mjs';

/**
 * RECOVERY-CHARGES-1, step 2: a starting charge for one recovery device.
 *
 * The physics is the BP Calculator's own engine (src/vendor/bp-calculator), so both
 * tools give the same number. This module turns the app's SI values into its units,
 * refuses to answer while something is unknown, and puts its warnings into words.
 * Too little powder leaves the parachute in the tube, too much breaks the airframe:
 * an unknown input is asked for, never assumed.
 */
export const BP_CALCULATOR_VERSION = '2.31.0';
const BP_CALCULATOR_URL = 'https://bp.mountainmanrockets.com/';

const IN = 0.0254;
const FT = 0.3048;
const LB = 0.45359237;
export const PSI_KPA = 6.894757;
export const LBF_N = 4.4482216;

/** The BP Calculator's starting values, and its advice for the backup (20 to 30 % more). */
export const CHARGE_DEFAULTS = { packing: 0.7, frictionLbf: 2, safetyPct: 40, extraPct: 25 } as const;
export const PACKINGS: readonly (readonly [number, string])[] = [
  [0.25, 'Loose, a quarter full'], [0.5, 'Half full'], [0.7, 'Snug, mostly full'], [1, 'Stuffed, packed solid'],
];
/** One size per charge; the full calculator also takes mixed sets and other pins. */
export const PIN_CHOICES = Object.entries(PIN_TYPES).filter(([type]) => type !== 'custom')
  .map(([type, { label, f }]) => ({ type, label, lbf: f }));
export const MAX_PINS = 50;

/** What the BP Calculator accepts, in SI (forces in lbf). */
export const CHARGE_LIMITS = {
  boreM: [0.1 * IN, 40 * IN], lengthM: [0.1 * IN, 400 * IN], heightM: [0, 60000 * FT],
  frictionLbf: [0, 500], safetyPct: [0, 150], extraPct: [0, 100],
  wholeKg: [0, 3000 * LB], pushedKg: [0, 600 * LB],
} as const satisfies Record<string, readonly [number, number]>;

/** `count` stays undefined until the user states it. */
export type ShearPins = 'none' | { type: string; count?: number };

export interface ChargeInputs {
  boreM?: number;
  lengthM?: number;
  /** Where the device opens, above the launch site. */
  heightM?: number;
  pins?: ShearPins;
  packing: number;
  frictionLbf: number;
  safetyPct: number;
  /** Extra powder on top, for a backup charge. */
  extraPct: number;
  /** The part pushed off and the whole rocket; both or no separation speed. */
  pushedKg?: number;
  wholeKg?: number;
  /** Shoulder length of the part pushed off; the BP Calculator's 0.75 calibre when unknown. */
  travelM?: number;
  siteAltitudeM: number;
  padTemperatureK: number;
}

export interface ChargeWarning { tier: 'caution' | 'danger'; text: string }

export type ChargeResult =
  | { state: 'missing'; missing: string[] }
  | { state: 'none'; warnings: ChargeWarning[] }
  | {
    state: 'ok';
    /** The number shown AND the number written to the design: grams, two decimals. */
    grams: number;
    pressurePsi: number;
    forceLbf: number;
    /** Separation speed in m/s; null without both masses. */
    speed: number | null;
    classicGrams: number;
    warnings: ChargeWarning[];
    link: string;
    /** The air it was calculated for, after the formulas' limits: height above sea level (m), temperature (K). */
    altitudeM: number;
    temperatureK: number;
  };

/** What the user typed for one device. An absent key follows the design or the default. */
export type ChargeTyped = Partial<Omit<ChargeInputs, 'siteAltitudeM' | 'padTemperatureK' | 'travelM'>>;
export type ChargeTypedStore = Readonly<Record<string, ChargeTyped>>;

/** A typed opening height belongs to one flight configuration: another motor opens it elsewhere. */
const heightKey = (owner: string, deviceId: string) => JSON.stringify([owner, deviceId]);
export const typedCharge = (all: ChargeTypedStore, owner: string, deviceId: string): ChargeTyped =>
  ({ ...all[deviceId], ...all[heightKey(owner, deviceId)] });
export function withTypedCharge(all: ChargeTypedStore, owner: string, deviceId: string, { heightM, ...typed }: ChargeTyped): ChargeTypedStore {
  return { ...all, [deviceId]: typed, [heightKey(owner, deviceId)]: heightM === undefined ? {} : { heightM } };
}

const within = (value: number | undefined, [min, max]: readonly [number, number]): value is number =>
  value !== undefined && Number.isFinite(value) && value >= min && value <= max;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const round = (value: number, places: number) => Number(value.toFixed(places));

function missingInputs(inputs: ChargeInputs): string[] {
  const { pins } = inputs;
  return [
    ...(within(inputs.boreM, CHARGE_LIMITS.boreM) ? [] : ['the inner diameter of the bay']),
    ...(within(inputs.lengthM, CHARGE_LIMITS.lengthM) ? [] : ['the length of the bay']),
    ...(pins === undefined ? ['the shear pins (or None)']
      : pins === 'none' || (Number.isInteger(pins.count) && within(pins.count, [1, MAX_PINS])) ? [] : ['the number of shear pins']),
    ...(within(inputs.heightM, CHARGE_LIMITS.heightM) ? [] : ['the opening height']),
    // With neither, nothing holds the joint and the formulas answer 0 g.
    ...(pins === 'none' && !(inputs.frictionLbf > 0) ? ['the friction, or shear pins (something has to hold the joint)'] : []),
  ];
}

/**
 * The engine's input, rounded to what a link can carry, so that the BP Calculator
 * computes from exactly the same numbers.
 */
function engineState(inputs: ChargeInputs): BpState {
  const { pins } = inputs;
  const dia = round(inputs.boreM! / IN, 4);
  const masses = within(inputs.wholeKg, CHARGE_LIMITS.wholeKg) && within(inputs.pushedKg, CHARGE_LIMITS.pushedKg);
  return {
    target: 'force', method: 'direct', deployLoc: 'aft', useBand: false, psi: 14, pistonAbs: 0.75, stroke: dia,
    dia, len: round(inputs.lengthM! / IN, 4), pack: inputs.packing,
    pins: pins === undefined || pins === 'none' ? [] : [{ type: pins.type, count: pins.count!, f: PIN_TYPES[pins.type]!.f }],
    nosefric: inputs.frictionLbf, emargin: inputs.safetyPct, margin: inputs.extraPct,
    mr: masses ? round(inputs.wholeKg! / LB, 3) : 0, nose: masses ? round(inputs.pushedKg! / LB, 3) : 0,
    shoulder: round(clamp((inputs.travelM ?? 0) > 0 ? inputs.travelM! / IN : 0.75 * dia, 0, 120), 3),
    useAlt: true, alt: Math.round(clamp((inputs.siteAltitudeM + inputs.heightM!) / FT, 0, 60000)),
    ambF: round(clamp(inputs.padTemperatureK * 9 / 5 - 459.67, -40, 140), 1),
  };
}

/**
 * The BP Calculator's share link (its src/config.js: cfgToQuery, cfgCheck). Keys stand
 * in the order its end check hashes them; `auto=0` keeps its auto-tune from changing
 * the safety factor. The link names numbers only, nothing about the design.
 */
export function bpCalculatorLink(state: BpState, metric: boolean): string {
  const query = ([
    ['cfg', 1], ['d', state.dia], ['l', state.len], ['pk', state.pack], ['nf', state.nosefric], ['sf', state.emargin],
    ['mr', state.mr], ['nc', state.nose], ['sh', state.shoulder], ['alt', state.alt], ['tf', state.ambF], ['cu', state.margin],
    ['u', metric ? 'mm' : 'in'], ['ha', 1], ['auto', 0],
    ['pins', state.pins.length ? state.pins.map(p => `${p.type}*${p.count}*${p.f}`).join(',') : 'none'],
  ] satisfies [string, string | number][]).map(([key, value]) => `${key}=${encodeURIComponent(value)}&`).join('');
  let hash = 0x811c9dc5;
  for (let i = 0; i < query.length; i++) hash = Math.imul(hash ^ query.charCodeAt(i), 0x01000193) >>> 0;
  return `${BP_CALCULATOR_URL}?${query}e=${hash.toString(36)}`;
}

/** The BP Calculator's own warnings (src/ui.js, buildWarns) that can apply here, same limits. */
function chargeWarnings(state: BpState, r: ReturnType<typeof compute>): ChargeWarning[] {
  const out: ChargeWarning[] = [];
  const say = (tier: ChargeWarning['tier'], text: string) => out.push({ tier, text });
  const pins = state.pins.reduce((sum, set) => sum + set.count, 0);
  if (state.alt >= 45000) {
    say('danger', 'Above about 45,000 ft black powder hardly burns, and more of it does not help. A CO₂ or other gas system is the usual answer at this height.');
  }
  if (r.overCharge >= 1.3) {
    say(r.overCharge >= 2 ? 'danger' : 'caution', `This is ${r.overCharge.toFixed(2)} times the ${r.charge40.toFixed(2)} g that the usual 40 % safety factor gives.`
      + ' In Fetter’s tests an unreinforced phenolic tube took 1.58 times and split at 2.1 times. Check that the airframe can take this.');
  }
  if (state.emargin < 40) say('caution', 'The safety factor is below the usual 40 %. A weak charge can leave the parachute in the tube.');
  if (pins === 0 && r.charge < 0.5) say('caution', 'This is a very small charge: only friction holds the joint. The usual rule is not to go below about 0.5 g. Round up and ground test.');
  if (pins === 1) say('caution', 'With a single shear pin the joint can tilt and jam. Two or more is the norm.');
  if (r.vnc < 20) say('caution', 'The parts separate slowly, below 20 ft/s (6 m/s). A heavy rocket can still be fine. For a stronger separation raise the safety factor.');
  if (r.vnc > 70) say('caution', 'The parts separate hard, above 70 ft/s (21 m/s). Check that the shock cord and its mounts can take it, or lower the safety factor.');
  if (state.alt >= 8000) {
    say('caution', 'The parachute opens in thin air, where the formulas are less certain'
      + `${r.altBlend > 0 ? ' and, above about 20,000 ft, were never meant to be used' : ''}. Take the number as the least to test with, and use a long charge holder so that the powder burns completely.`);
  }
  if (state.dia > 4) say('caution', 'The bay is wider than the tubes the formulas were tested with (up to 3 in with a parachute inside). Ground testing matters even more here.');
  if (pins >= 3 && r.charge >= 3) say('caution', 'With this many pins the safety factor multiplies a large force, and the result can be more than needed. Start the ground tests lower and work up.');
  if (r.Ptarget > 80) say('caution', 'The pressure is high. In a small tube that often means too many or too strong shear pins. Check that the tube and the bulkheads can take it.');
  return out;
}

export function calculateCharge(inputs: ChargeInputs, metric = false): ChargeResult {
  const missing = missingInputs(inputs);
  if (missing.length) return { state: 'missing', missing };
  const state = engineState(inputs);
  const r = compute(state);
  if (!Number.isFinite(r.flight) || !Number.isFinite(r.charge40)) {
    return { state: 'none', warnings: [{ tier: 'danger', text: 'The formulas give no answer for these numbers: it would take more than 400 g of powder. Check the diameter, the shear pins and the opening height.' }] };
  }
  if (round(r.flight, 2) <= 0) {
    return { state: 'none', warnings: [{ tier: 'caution', text: 'The formulas give less than 0.01 g for these numbers. Check the shear pins, the friction and the size of the bay.' }] };
  }
  return {
    state: 'ok', grams: round(r.flight, 2), pressurePsi: r.Ptarget, forceLbf: r.Freq,
    speed: Number.isFinite(r.vnc) ? r.vnc * FT : null,
    classicGrams: K_CLASSIC * r.Ptarget * r.Vgeo * (1 + state.margin / 100),
    warnings: chargeWarnings(state, r), link: bpCalculatorLink(state, metric),
    altitudeM: state.alt * FT, temperatureK: (state.ambF + 459.67) * 5 / 9,
  };
}
