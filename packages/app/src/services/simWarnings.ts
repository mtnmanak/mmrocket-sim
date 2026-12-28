import { noteField, noteText } from './noteField.js';
import { DEFAULT_SAFETY_LIMITS, formatSafetyLimit, formatSafetySpeedBand, type SafetyLimits } from './safetyLimits.js';
import type { EngineWarning, FlightEvent } from '@online-openrocket/engine';
import { lookupTable } from './xmlUtil.js';
import type { NoteTier } from '../components/Note.js';
import { INITIAL_UNITS, fmtSi, noticeComparison, noticeQuantity, type UnitSelection } from '../prefs/units.js';
import { motorFitWarningDetail } from './motorFitWarnings.js';
import { ackSubject, type AckKey } from './warningAck.js';
import { surfaceRoughnessLabel } from '../tree/schema.js';

/**
 * Plain-language presentation of the kernel's simulation warnings.
 *
 * The engine emits each flight warning as {key, message, priority}, with
 * optional SI quantity and source snapshots on newer artifacts. The key
 * is the stable machine identity (OrkEngine.warningKey): the typed Warning
 * subclass name ("LargeAOA", "HighSpeedDeployment", "EventAfterLanding",
 * "MissingMotor") or the l10n key of the singleton warnings — the part after
 * "Warning." in the bracketed message the shim's DebugTranslator produces
 * ('[Warning.RECOVERY_HIGH_SPEED] (71.1 m/s):  "BoosterChute"'). "Other" is
 * the kernel's own fallback. This module turns those into the app's voice;
 * the raw payload is what SimRun persists, so wording and unit changes apply
 * retroactively to stored runs.
 */

/**
 * The kernel's high-speed-deployment flag, in the app's voice — see its entry
 * below. The kernel's own speed follows the label as its detail
 * (' — (21.0 m/s): "Main"'), so the label ENDS on the words that speed belongs
 * to.
 */
const HIGH_SPEED_DEPLOYMENT = highSpeedDeployment(INITIAL_UNITS);

/**
 * Every key the kernel can emit during a flight, with a flyer-facing label.
 * Sources: engine-java OrkEngine.warningKey (typed subclasses) + every
 * simulation-time emitter in the carved sources — BasicEventSimulationEngine
 * and RK4SimulationStepper addWarning calls, plus the Barrowman calculators,
 * whose geometry warnings the stepper folds into the flight's WarningSet.
 * Keys are l10n keys, NOT constant names (DIAMETER_DISCONTINUITY emits
 * "Warning.DISCONTINUITY" — the key is "DISCONTINUITY").
 *
 * A lookupTable (null prototype), and both reads below take own keys only:
 * the key formatWarningText reads is whatever follows "[Warning." at the front
 * of the text, and the app's own rail sentence opened with the rail button's
 * NAME, bare. On a plain object a button named `[Warning.constructor]` found
 * Object itself here, and the warning read "function Object() { [native code]
 * } — at 0° is in line with …"; `toString`, `valueOf`, `hasOwnProperty` and
 * `__proto__` did the same (AUDIT row 238). The rail sentence now quotes the
 * name, which also stops a REAL key (`[Warning.NO_RECOVERY_DEVICE]`) putting a
 * kernel label in front of it; this table stays safe for any text that still
 * reaches it with a key it does not hold.
 */
export const WARNING_LABEL: Record<string, string> = lookupTable({
  MOTOR_TOO_LONG: 'Motor longer than available room',
  MOTOR_TOO_WIDE: 'Motor wider than mount',
  PLUGGED_CHARGE_MISSING: 'Missing motor ejection charge',
  STAGE_SEPARATION_TRIGGER_MISSING: 'Missing stage separation trigger',
  ASYMMETRIC_THRUST_LONE: 'Off-axis lone burn',
  ASYMMETRIC_THRUST_DANGER: 'Unbalanced thrust',
  ASYMMETRIC_THRUST_CAUTION: 'Unbalanced thrust',
  ASYMMETRIC_THRUST_UNKNOWN: 'Thrust balance unknown',
  // Flight-event warnings (BasicEventSimulationEngine / RK4SimulationStepper)
  NO_RECOVERY_DEVICE: 'No recovery device — the rocket can hit the ground at high speed',
  RECOVERY_LAUNCH_ROD: 'Recovery device deployed while still on the launch guide',
  // BasicEventSimulationEngine measures total ground speed. The report checks
  // each opening on airspeed when available.
  RECOVERY_HIGH_SPEED: HIGH_SPEED_DEPLOYMENT,
  HighSpeedDeployment: HIGH_SPEED_DEPLOYMENT,
  LargeAOA: 'Large angle of attack — the rocket flew notably sideways to its path',
  EventAfterLanding: 'Flight event after landing',
  IGNITION_AFTER_LANDING: 'Motor ignited after landing',
  SEPARATION_ORDER: 'Stages separated out of order (an upper stage left before a lower one)',
  EARLY_SEPARATION: 'Stage separated before clearing the launch guide',
  TUMBLE_UNDER_THRUST: 'The rocket tumbled while the motor was still burning',
  MissingMotor: 'A motor mount has no motor loaded',
  EMPTY_BRANCH: 'A stage produced no flight data — check its separation and ignition settings',
  // Synthesised by simReport from a SIM_ABORT event — the kernel raises no
  // warning of its own when it stops a flight early.
  SIM_ABORT: 'The flight stopped early — the results are incomplete',
  INCOMPLETE_FLIGHT: 'The flight ended before ground contact — the results are incomplete',
  // Aerodynamic-model warnings (Barrowman calculators, raised in flight)
  SUPERSONIC: 'Flight is supersonic — aerodynamic predictions are approximate',
  DISCONTINUITY: 'Airframe diameter steps abruptly — drag predictions suffer',
  OPEN_AIRFRAME_FORWARD: 'Airframe is open at the front — no nose cone ahead of a body tube',
  AIRFRAME_GAP: 'Gap in the airframe between components',
  AIRFRAME_OVERLAP: 'Airframe components overlap',
  PODSET_FORWARD: 'A pod sits ahead of the nose cone',
  PODSET_OVERLAP: 'Pods overlap the airframe',
  THICK_FIN: 'Very thick fins — fin drag predictions suffer',
  JAGGED_EDGED_FIN: 'Jagged fin outline — fin aerodynamics are approximate',
  ZERO_AREA_FIN: 'A fin has zero area and is ignored',
  RAIL_CHECK_INCOMPLETE: 'Rail clearance check stopped early',
  WAKE_CHECK_INCOMPLETE: 'Shroud wake check stopped early',
  PARALLEL_FINS: 'Parallel fins on the same body — interference is not modeled',
  ZERO_VOLUME_BODY: 'A body component has zero volume',
  TUBE_ISOLATED: 'A tube fin is isolated from the body tube',
  TUBE_SEPARATION: 'Tube fins are separated from each other',
  TUBE_OVERLAP: 'Tube fins overlap each other',
  // Rare / bookkeeping (possible in the set; kept for completeness)
  LISTENERS_AFFECTED: 'Simulation listeners may have affected the results',
  FILE_INVALID_PARAMETER: 'A design parameter was invalid and has been ignored',
  OBJ_ZERO_THICKNESS: 'A component has zero wall thickness',
});

/** A warning at this priority is a flight-safety failure, not a note. */
function isHighPriority(w: EngineWarning): boolean {
  return w.priority === 'HIGH';
}

/**
 * Strip the DebugTranslator bracket prefix ("[Warning.X] rest" → "rest") and
 * tidy the source-list separator (":  \"Chute\"" → ": \"Chute\"").
 */
function stripBrackets(message: unknown): string {
  // Also tolerate unhydrated warning evidence (audit 2026-10-11, S7a-4).
  if (typeof message !== 'string') return '';
  return message.replace(/^\[[^\]]*\]\s*/, '').replace(/:\s{2,}/g, ': ').trim();
}

const lateEventToken = /^(?:\[Warning\.[^\]]+\]\s*)?\[FlightEvent\.Type\.([A-Z_]+)\]/;
const lateEventLabels = lookupTable({
  BURNOUT: 'Motor burned out after landing',
  EJECTION_CHARGE: 'Ejection charge fired after landing',
  RECOVERY_DEVICE_DEPLOYMENT: 'Recovery device deployed after landing',
  STAGE_SEPARATION: 'Stage separated after landing',
  SIM_ABORT: 'Flight simulation stopped after landing',
});
export const LATE_IGNITION_CODE = 'IGNITION_AFTER_LANDING';
const lateIgnitionConsequence = 'A motor firing on the ground can move the rocket and injure someone nearby.';

/** Dec21:BX-3: keep the original kernel key in stored warnings and classify the event for display. */
export function flightWarningCode(w: EngineWarning): string {
  return w.key === 'EventAfterLanding' && lateEventToken.exec(w.message)?.[1] === 'IGNITION'
    ? LATE_IGNITION_CODE : w.key;
}

/** Dec21:BX-20: keep the descent evidence with the launch-time warning for saved reports. */
export function withNoRecoveryDescent(w: EngineWarning, events: readonly FlightEvent[]): EngineWarning {
  if (w.key !== 'NO_RECOVERY_DEVICE') return w;
  const ground = events.find(event => event.type === 'GROUND_HIT');
  const tumbles = events.some(event => event.type === 'TUMBLE' && (!ground || event.time <= ground.time));
  // A flight that stopped before apogee never came down, so its tumble says nothing about the descent.
  if (!ground && !(tumbles && events.some(event => event.type === 'APOGEE'))) return w;
  const evidence: EngineWarning & { noRecoveryDescent: 'tumble' | 'ballistic' } =
    { ...w, noRecoveryDescent: tumbles ? 'tumble' : 'ballistic' };
  return evidence;
}

export interface FormattedWarning {
  /** N046: preserve the producer's identity at the display boundary only. */
  code: string;
  tier: NoteTier;
  /** Plain-language label (or the bracket-stripped raw message when unknown). */
  label: string;
  /**
   * Informative remainder of the kernel message — the value/source suffix
   * after the bracketed key ('(71.1 m/s): "BoosterChute"'), null when the
   * message carried nothing beyond the key itself.
   */
  detail: string | null;
  high: boolean;
}

/** One warning in current units; unknown/legacy payloads keep their raw text. */
export function formatWarning(w: EngineWarning, units: UnitSelection = INITIAL_UNITS, limits: Partial<SafetyLimits> = DEFAULT_SAFETY_LIMITS): FormattedWarning {
  const code = flightWarningCode(w);
  const tier = warningTier(code);
  const typedDetail = motorFitWarningDetail(w, units) ?? quantityDetail(w, units);
  const actual = w.key === 'HighSpeedDeployment' && w.quantity?.kind === 'velocity'
    && w.quantity.value > 20 && typedDetail !== null ? w.quantity.value : undefined;
  let label = warningLabel(code, units, limits);
  if (code === 'NO_RECOVERY_DEVICE' && 'noRecoveryDescent' in w) {
    if (w.noRecoveryDescent === 'tumble') label = 'No recovery device — the rocket tumbled during descent';
    if (w.noRecoveryDescent === 'ballistic') label = 'No recovery device — the rocket came down ballistic';
  }
  let message = w.message ?? '';
  if (w.key === 'EventAfterLanding') {
    const token = lateEventToken.exec(message);
    if (token && (code === LATE_IGNITION_CODE || Object.hasOwn(lateEventLabels, token[1]!))) {
      if (code !== LATE_IGNITION_CODE) label = lateEventLabels[token[1]!]!;
      message = message.slice(token[0].length).trim();
    }
  }
  for (const source of Array.isArray(w.sources) ? w.sources : []) {
    if (typeof source?.name === 'string' && source.name) {
      message = message.replaceAll(`"${source.name}"`, () => `“${noteField(source.name)}”`);
    }
  }
  const rest = noteText(stripBrackets(message));
  const detail = code === LATE_IGNITION_CODE ? [lateIgnitionConsequence, rest].filter(Boolean).join(' ') : rest;
  if (label === undefined) {
    // Unknown key (new kernel warning, or "Other"): the stripped message IS
    // the label; show the raw text rather than hiding the warning.
    return { code, label: detail || code, detail: null, high: isHighPriority(w), tier };
  }
  return { code, label, detail: (actual === undefined ? typedDetail : quantityDetail(w, units, 20)?.replace(/\(just above .+?\)(?=:|$)/, '(slightly above this threshold)')) ?? (detail || null), high: isHighPriority(w), tier };
}

function highSpeedDeployment(units: UnitSelection, limits: Partial<SafetyLimits> = DEFAULT_SAFETY_LIMITS): string {
  const low = 'maxDeploymentVelocity';
  const high = 'warnDeploymentVelocity';
  let advice = 'Opening checks unavailable because the recorded limits are invalid.';
  if (limits[low] !== undefined && limits[high] !== undefined) {
    const [preferred, upper] = formatSafetySpeedBand(low, high, limits[low], limits[high], units);
    const limit = (key: typeof low | typeof high, value: string, name: string) => {
      if (limits[key] === DEFAULT_SAFETY_LIMITS[key]) return value;
      const label = value.startsWith('<') ? `your ${name} (${value.replaceAll('<', 'under ')})` : `your ${value} limit`;
      return `${label} (the app's default is ${formatSafetyLimit(key, DEFAULT_SAFETY_LIMITS[key], units)})`;
    };
    advice = `It prefers ${limit(low, preferred, 'preferred limit')} or less and cautions up to ${limit(high, upper, 'caution ceiling')}.`;
  }
  return `Recovery device opened faster than the simulator’s fixed ${noticeQuantity('velocity', 20, units, { digits: units.velocity === 'ft/s' ? 1 : undefined, otherDigits: units.velocity === 'm/s' ? 1 : undefined, defined: { value: 20, symbol: 'm/s' } })} over the ground. The report uses airspeed at each opening when available. Without it, the first opening uses ground speed and later openings fall back to vertical speed, then ground speed. ${advice} Ground speed at opening`;
}

function warningLabel(key: string, units: UnitSelection, limits?: Partial<SafetyLimits>): string | undefined {
  if (key === 'HighSpeedDeployment' || key === 'RECOVERY_HIGH_SPEED') {
    return highSpeedDeployment(units, limits);
  }
  return Object.hasOwn(WARNING_LABEL, key) ? WARNING_LABEL[key] : undefined;
}

/** D7: classify stable event keys, never priority or translated English. The
 * fixed 20 m/s deployment flag is not the report's upper opening limit. */
export function warningTier(key: string): NoteTier {
  if (['MOTOR_TOO_LONG', 'MOTOR_TOO_WIDE', 'PLUGGED_CHARGE_MISSING', 'STAGE_SEPARATION_TRIGGER_MISSING', 'ASYMMETRIC_THRUST_LONE'].includes(key)) return 'caution';
  if (key === 'ASYMMETRIC_THRUST_DANGER') return 'danger';
  if (key === 'ASYMMETRIC_THRUST_CAUTION' || key === 'ASYMMETRIC_THRUST_UNKNOWN') return 'caution';
  if (['NO_RECOVERY_DEVICE', 'RECOVERY_LAUNCH_ROD', 'TUMBLE_UNDER_THRUST', 'SIM_ABORT', 'INCOMPLETE_FLIGHT', LATE_IGNITION_CODE].includes(key)) return 'danger';
  if (['ZERO_AREA_FIN', 'FILE_INVALID_PARAMETER', 'RAIL_CHECK_INCOMPLETE', 'WAKE_CHECK_INCOMPLETE'].includes(key)) return 'caution';
  return 'information';
}

/** A key requires explicit eligibility and enough typed evidence to track changes. */
export function warningAckOf(warning: EngineWarning): AckKey | undefined {
  if (warning.priority === 'HIGH') return;
  const sources = Array.isArray(warning.sources) ? warning.sources : [];
  const motorFit = warning.key === 'MOTOR_TOO_LONG' || warning.key === 'MOTOR_TOO_WIDE';
  const identities = motorFit ? sources.slice(0, 1) : sources;
  const sourceNames = Array.from(identities, source => source?.name ?? '');
  if (!sourceNames.length || !sourceNames.every(name => typeof name === 'string' && name.trim())) return;
  const subject = sourceNames.map((name, i) => {
    const source = identities[i];
    const id = typeof source?.id === 'string' && source.id.trim() ? source.id : undefined;
    return ackSubject(id, name);
  });
  const key = { type: warning.key, subject, sourceNames };
  switch (warning.key) {
    case 'MOTOR_TOO_LONG':
    case 'MOTOR_TOO_WIDE': {
      const fit = (warning as EngineWarning & { motorFit?: { actualM: number; limitM: number } }).motorFit;
      if (fit && Number.isFinite(fit.actualM) && Number.isFinite(fit.limitM)) {
        return { ...key, value: fit.actualM - fit.limitM };
      }
      return;
    }
    case 'HighSpeedDeployment':
    case 'LargeAOA': {
      const expected = warning.key === 'LargeAOA' ? 'angle' : 'velocity';
      if (warning.quantity?.kind === expected && Number.isFinite(warning.quantity.value)) {
        return { ...key, value: Math.abs(warning.quantity.value) };
      }
      return;
    }
    case 'OPEN_AIRFRAME_FORWARD':
    case 'JAGGED_EDGED_FIN':
    case 'ZERO_AREA_FIN':
    case 'PARALLEL_FINS':
    case 'ZERO_VOLUME_BODY':
    case 'TUBE_ISOLATED':
    case 'MissingMotor':
      return key;
    default: return;
  }
}

/** Only machine-tagged static omissions qualify; geometric advice stays quiet. */
export function staticWarningKey(text: string): string | undefined {
  return /^\[Warning\.([^\]]+)\]/.exec(text)?.[1];
}

export function staticWarningTier(text: string): NoteTier {
  const key = staticWarningKey(text);
  return key ? warningTier(key) : 'information';
}

/** Only typed warnings have enough evidence to replace the entire text suffix. */
function quantityDetail(w: EngineWarning, units: UnitSelection, against?: number): string | null {
  const q = w.quantity;
  const kind = w.key === 'HighSpeedDeployment' ? 'velocity' : w.key === 'LargeAOA' ? 'angle' : null;
  // Stored JSON and future kernels can carry unknown shapes. Fall back as a
  // whole rather than lose a source name or guess what a number measures.
  if (!kind || q?.kind !== kind || !Number.isFinite(q.value)
    || !Array.isArray(w.sources) || !w.sources.every(s => s === null
      || (typeof s === 'object' && typeof s.name === 'string'))) return null;
  const value = kind === 'angle'
    ? `(${fmtSi('angle', units.angle, q.value, 3)}${units.angle === '°' ? '' : ' '}${units.angle})`
    : `(${against === undefined ? noticeQuantity(kind, q.value, units, { digits: 3, parenthesized: true })
      : noticeComparison(kind, q.value, against, units, { digits: 3, parenthesized: true })[0]})`;
  const sources = w.sources.map(s => s === null ? 'Removed component' : `“${noteField(s.name)}”`);
  return sources.length ? `${value}: ${sources.join(', ')}` : value;
}

/**
 * Same treatment as formatWarning, for the STATIC warnings that arrive as bare
 * strings (staticInfo().warningTexts) rather than EngineWarning objects. The
 * kernel's l10n shim is a DebugTranslator, so those read
 * `[Warning.DISCONTINUITY]:  "Nose cone", "Body tube"` — a debug token where a
 * prepared sentence already existed in WARNING_LABEL. Format at the DISPLAY
 * points only: the design build (services/buildDesign.ts) filters on the raw text, so mapping
 * upstream would break the camera-shroud suppression.
 *
 * The app's OWN geometric checks feed the same list — `railInterferenceWarnings`
 * and `wakeShadowWarnings` in tree/mountAngle.ts — and they arrive as finished
 * sentences carrying no token, so they fall through unchanged. One thing that
 * costs them: `stripBrackets` eats a LEADING bracketed token, and a part a user
 * named "[cam]" is a bracketed token — one named `[Warning.NO_RECOVERY_DEVICE]`
 * also gets that key's label. Both sentences quote their part names for that
 * reason (the rail one since AUDIT row 238); simWarnings.test.ts pins both
 * halves, and mountAngle.test.ts the rail names.
 */
export function formatWarningText(text: string, units: UnitSelection = INITIAL_UNITS): string {
  const roughness = /^([\s\S]+): invalid custom surface roughness ([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?) m\. Using the surface finish preset \(([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?) m\) instead\.$/.exec(text);
  if (roughness && Number.isFinite(Number(roughness[2])) && Number.isFinite(Number(roughness[3]))) {
    const [, part, custom, preset] = roughness;
    return `${noteText(part!)}: invalid custom surface roughness ${surfaceRoughnessLabel(Number(custom))}. `
      + `Using the surface finish preset (${surfaceRoughnessLabel(Number(preset))}) instead. Check the part's custom roughness.`;
  }
  const key = staticWarningKey(text);
  const label = key !== undefined ? warningLabel(key, units) : undefined;
  const rest = noteText(stripBrackets(text));
  if (label === undefined) return rest || noteText(text);
  return rest ? `${label} — ${rest}` : label;
}

/** Compact machine-readable cell for the run-history CSV/XLSX ("key; key"). */
export function warningKeysCell(warnings: EngineWarning[] | undefined): string {
  return (warnings ?? []).map(flightWarningCode).join('; ');
}
