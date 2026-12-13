import type { IgnitionEvent, MotorSpec } from '@online-openrocket/engine';

/**
 * Where Auto aero switches models: a flight (or probe) whose peak Mach
 * exceeds this flies ENTIRELY on the supersonic model — transonic onset,
 * where classic Barrowman aerodynamics starts degrading. Every Auto decision
 * (the Launch probe and its full-flight backstop, both batch loops, the
 * classic-model results alert) compares against this ONE number; the moment
 * two of them disagreed, a flight could pass the probe and fail its own
 * backstop forever, re-flying every launch.
 */
export const MACH_AUTO_THRESHOLD = 0.9;

/** Classic and Kbf show too little stability margin in the published CP comparisons above this Mach. */
export const MACH_BARROWMAN_MARGIN_THRESHOLD = 2.0;

/** One mount's motor as the probe needs to see it. */
export interface ProbeMotor {
  spec: MotorSpec;
  ignition?: { event: IgnitionEvent; delay: number };
  /**
   * True when this mount sits on the LAUNCH stage — the bottom one, the only
   * stage whose motors fire off the launch clock. Absent is treated as false
   * unless the design has a single motor, where it cannot be anything else.
   */
  onLaunchStage?: boolean;
}

/**
 * How long an auto-aero Mach probe has to fly to see a flight's peak Mach.
 *
 * Auto mode has to decide, before it commits, whether this flight goes
 * supersonic — past Mach 0.9, where classic Barrowman aerodynamics starts
 * degrading. It used to decide by flying the ENTIRE flight on the classic
 * model, and then, on a supersonic design, throwing all of it away and flying
 * the entire thing again: two full flights to read one number. On a design
 * carrying a fine time step that was the difference between a wait and a
 * "page not responding" dialog.
 *
 * A truncated run answers the same question, because peak Mach happens at, or
 * within a moment of, the last motor's burnout — through the coast, drag and
 * gravity only slow the rocket down. So the probe must fly until every motor
 * has finished burning, plus a small margin, and no further.
 *
 * GETTING THIS TOO SHORT IS SILENTLY WRONG: the probe under-reads peak Mach,
 * Auto decides "subsonic", and a Mach 2 flight is flown on classic aero with
 * nothing to tell the user. The old code's discarded full flight used to catch
 * that by brute force. So every bound below is an OVER-estimate on purpose.
 */
export function machProbeSeconds(motors: readonly ProbeMotor[]): number {
  // Upper bound on how far a chain of stage-triggered ignitions can push the
  // last motor's light-up. Each link can consume its own ignition delay, its
  // burn, and its finite ejection delay — an 'ejectioncharge' ignition waits
  // for the charge and the charge waits out the delay after burnout. The
  // ignition delay is chain time even on a link that fires off the launch
  // clock: a staged .CDX1 held its booster on a 12 s pad timer, so the
  // sustainer (burnout + 22 s) lit at ~38 s while a burns-plus-ejections
  // bound ended the probe at ~34 s — Auto read only the booster's Mach and
  // flew a Mach ~4 flight on classic aero. A plugged motor (ejection delay
  // Infinity) never fires a charge, so its ejection term is dropped; its own
  // timer and burn still consume chain time and stay counted.
  const chainBound = motors.reduce((sum, m) => sum + (m.ignition?.delay ?? 0)
    + burnSeconds(m.spec)
    + (Number.isFinite(m.spec.ejectionDelay) ? m.spec.ejectionDelay : 0), 0);
  const single = motors.length === 1;

  let latest = 0;
  for (const m of motors) {
    const event = m.ignition?.event ?? 'automatic';
    const delay = m.ignition?.delay ?? 0;
    // The kernel's AUTOMATIC is NOT "at launch": IgnitionEvent.AUTOMATIC
    // resolves to LAUNCH only when the mount's stage is the launch stage, and
    // to EJECTION_CHARGE of the stage below otherwise. Treating it as
    // clock-relative collapsed the cutoff to the 10 s floor on staged
    // designs — whose sustainer is very often left on OpenRocket's automatic
    // default — so the probe ended before the sustainer ever lit.
    const firesOffClock = event === 'launch'
      || (event === 'automatic' && (single || m.onLaunchStage === true));
    // chainBound already carries this motor's own ignition delay, so the
    // chained branch does not add `delay` again — the double count would be
    // harmless (still an over-estimate) but would pad every staged probe.
    const ignitesAt = firesOffClock ? delay : chainBound;
    latest = Math.max(latest, ignitesAt + burnSeconds(m.spec));
  }
  // +3 s covers the moment of continued acceleration after thrust tails off.
  // The 10 s floor is the shortest fixed cutoff that held across the corpus:
  // 5 s misreads a design whose sustainer lights late, reading Mach 0.72 on a
  // flight that actually reaches 2.39.
  return Math.max(10, latest + 3);
}

/** Burn time of a thrust curve: its last sample's timestamp. */
function burnSeconds(spec: MotorSpec): number {
  return spec.times.length > 0 ? spec.times[spec.times.length - 1]! : 0;
}
