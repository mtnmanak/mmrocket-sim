import type { NoteTier } from '../components/Note.js';

type NoteDefinition = { label: string; class?: 'hard' | 'advice' };

export const NOTE_TYPES = {
  MOTOR_TOO_LONG: { label: 'Motor length' },
  MOTOR_TOO_WIDE: { label: 'Motor diameter' },
  PLUGGED_CHARGE_MISSING: { label: 'Missing motor ejection charge' },
  STAGE_SEPARATION_TRIGGER_MISSING: { label: 'Missing stage separation trigger' },
  ASYMMETRIC_THRUST_LONE: { label: 'Off-axis lone burn' },
  ASYMMETRIC_THRUST_DANGER: { label: 'Unsafe thrust imbalance', class: 'hard' },
  ASYMMETRIC_THRUST_CAUTION: { label: 'Thrust imbalance' },
  ASYMMETRIC_THRUST_UNKNOWN: { label: 'Thrust balance unavailable' },
  NO_RECOVERY_DEVICE: { label: 'No recovery device', class: 'hard' },
  RECOVERY_LAUNCH_ROD: { label: 'Recovery on the launch guide', class: 'hard' },
  RECOVERY_HIGH_SPEED: { label: 'Simulator opening-speed flag (older flights)' },
  HighSpeedDeployment: { label: 'Simulator opening-speed flag' },
  LargeAOA: { label: 'Large angle of attack' },
  EventAfterLanding: { label: 'Flight event after landing' },
  IGNITION_AFTER_LANDING: { label: 'Motor ignited after landing', class: 'hard' },
  SEPARATION_ORDER: { label: 'Stage separation order' },
  EARLY_SEPARATION: { label: 'Early stage separation' },
  TUMBLE_UNDER_THRUST: { label: 'Tumble under thrust', class: 'hard' },
  MissingMotor: { label: 'Missing motor' },
  EMPTY_BRANCH: { label: 'Stage with no flight data' },
  SIM_ABORT: { label: 'Flight stopped early', class: 'hard' },
  INCOMPLETE_FLIGHT: { label: 'Flight ended before ground contact', class: 'hard' },
  SUPERSONIC: { label: 'Supersonic flight' },
  DISCONTINUITY: { label: 'Airframe diameter step' },
  OPEN_AIRFRAME_FORWARD: { label: 'Open airframe front' },
  AIRFRAME_GAP: { label: 'Airframe gap' },
  AIRFRAME_OVERLAP: { label: 'Overlapping airframe parts' },
  PODSET_FORWARD: { label: 'Pod ahead of the nose cone' },
  PODSET_OVERLAP: { label: 'Pods overlapping the airframe' },
  THICK_FIN: { label: 'Thick fins' },
  JAGGED_EDGED_FIN: { label: 'Jagged fin outline' },
  ZERO_AREA_FIN: { label: 'Zero-area fin' },
  RAIL_CHECK_INCOMPLETE: { label: 'Incomplete rail check' },
  WAKE_CHECK_INCOMPLETE: { label: 'Incomplete wake check' },
  PARALLEL_FINS: { label: 'Parallel fins' },
  ZERO_VOLUME_BODY: { label: 'Zero-volume body part' },
  TUBE_ISOLATED: { label: 'Isolated tube fin' },
  TUBE_SEPARATION: { label: 'Separated tube fins' },
  TUBE_OVERLAP: { label: 'Overlapping tube fins' },
  LISTENERS_AFFECTED: { label: 'Simulation listeners' },
  FILE_INVALID_PARAMETER: { label: 'Invalid design parameter' },
  OBJ_ZERO_THICKNESS: { label: 'Zero wall thickness' },
  'curve-cache': { label: 'Cached thrust curve' },
  'ground-wind': { label: 'Surface wind' },
  'recovery-missed': { label: 'Recovery device missed opening' },
  'unresolved-motors': { label: 'Unresolved motors' },
  'batch-included-motor': { label: 'RASAero stage override includes a motor' },
  'airspeed-limit-exceeded': { label: 'Airspeed limit exceeded' },
  'airspeed-limit-unavailable': { label: 'Airspeed limit check unavailable' },
  'mach-limit-exceeded': { label: 'Mach limit exceeded' },
  'mach-limit-unavailable': { label: 'Mach limit check unavailable' },
  'arming-apogee-low': { label: 'Apogee near or below arming altitude' },
  'arming-apogee-unavailable': { label: 'Apogee arming check unavailable' },
  'arming-deployment-low': { label: 'Deployment near or below arming altitude' },
  'arming-deployment-unavailable': { label: 'Deployment arming check unavailable' },
  'plugged-recovery-consequence': { label: 'Recovery deployment missed', class: 'hard' },
  'plugged-ignition-consequence': { label: 'Motor ignition missed', class: 'hard' },
  'plugged-separation-consequence': { label: 'Stage separation missed', class: 'hard' },
  'burnout-ignition-cut-off': { label: 'Separation cut off the burnout trigger', class: 'hard' },
  'zero-delay-recovery': { label: 'Zero-delay recovery' },
  'barrowman-transonic': { label: 'Transonic model limit' },
  'barrowman-fast-lost-stability': { label: 'Stability loss at high Mach' },
  'barrowman-fast-low-margin': { label: 'Low stability margin at high Mach' },
  'barrowman-fast-model-limit': { label: 'High-Mach model limit' },
  'nozzle-configured-unlit': { label: 'Nozzle exit on an unlit stage' },
  'nozzle-pressure-model': { label: 'Nozzle pressure correction' },
  'nozzle-impulse': { label: 'Nozzle impulse correction' },
  'rod-exit-low': { label: 'Low rod-exit speed', class: 'hard' },
  'thrust-to-weight-low': { label: 'Low thrust-to-weight ratio', class: 'hard' },
  'drogue-descent': { label: 'Drogue descent rate', class: 'advice' },
  'opening-speed': { label: 'Recovery opening speed', class: 'advice' },
  'landing-rate': { label: 'Landing rate', class: 'advice' },
  'static-margin-under': { label: 'Under-stable static margin', class: 'hard' },
  'static-margin-short': { label: 'Short-rocket stability allowance' },
  'static-margin-over': { label: 'Over-stable static margin' },
  'plugged-motor-advice': { label: 'Motor without an ejection charge' },
  'delay-offset': { label: 'Delay against the optimum' },
  'booster-recovery-never-opened': { label: 'Booster recovery never opened', class: 'hard' },
  'booster-recovery-unconfirmed': { label: 'Booster recovery unconfirmed' },
  'booster-no-recovery': { label: 'Booster has no recovery device', class: 'hard' },
  'hypothetical-charge': { label: 'Hypothetical ejection charge' },
  'nozzle-data-unavailable': { label: 'Nozzle data unavailable' },
  'build-refused-mounts': { label: 'Mounts omitted from the build' },
  'batch-symmetric-arrangements': { label: 'Skipped symmetric Batch arrangements' },
  'imported-summary': { label: 'Imported flight summary' },
  'rail-fin-inline': { label: 'Fin in line with a rail button' },
  'rail-part-inline': { label: 'Part in line with a rail button' },
  'rail-part-crossing': { label: 'Part crossing the rail line' },
  'rail-buttons-misaligned': { label: 'Misaligned rail buttons' },
  'shroud-wake': { label: 'Shroud wake ahead of a fin' },
  'possible-base-drag': { label: 'Possible base-drag model' },
} as const satisfies Record<string, NoteDefinition>;

/** Cautions about what a flight was set up with: the Batch row and Fly show them beside its numbers, as Results does. */
export const FLIGHT_SUMMARY_CAUTIONS: readonly string[] = [
  'unresolved-motors', 'batch-included-motor', 'nozzle-data-unavailable', 'recovery-missed',
];

export type NoteType = keyof typeof NOTE_TYPES;
export type NoteMode = 'full' | 'compact' | 'summary';
export type NoteMute = { type: NoteType; tier: NoteTier };

export const NOTE_TIER_RANK: Readonly<Record<NoteTier, number>> = { information: 0, caution: 1, danger: 2 };

export function knownNoteType(type: unknown): NoteType | undefined {
  return typeof type === 'string' && Object.hasOwn(NOTE_TYPES, type) ? type as NoteType : undefined;
}

export function noteClass(type: unknown): NoteDefinition['class'] {
  const known = knownNoteType(type);
  const definition: NoteDefinition | undefined = known && NOTE_TYPES[known];
  return definition?.class;
}

export function canMuteNote({ type, tier, high }: { type?: string; tier: NoteTier; high: boolean }): boolean {
  const classification = noteClass(type);
  return knownNoteType(type) !== undefined && classification !== 'hard' && !high
    && (tier === 'information' || tier === 'caution' || (tier === 'danger' && classification === 'advice'));
}
