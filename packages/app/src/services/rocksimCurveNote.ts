import { flownMotorLabel } from './motorDb.js';
import { noteField } from './noteField.js';
import { MOTOR_PICKER_LABEL } from './motorPickerLabel.js';
import type { MotorSpec } from '@online-openrocket/engine';
import type { OrkMotorRef } from './orkFile.js';
import { bundledSimFiles, fileImpulseNs, flownCurve, isSampleList, scaledCurveFlightNote, specFileThrusts, type TcMotor, type TcSimFile } from './thrustcurve.js';

/** Inform, never infer a motor revision or replace a curve from a stored flight.
 * 15% is the existing picker's burn-duration agreement band. A candidate must
 * fit the stored duration within 5% (at least 0.1 s for event sampling). These
 * are disclosure thresholds, not certification or flight-validation tolerances.
 */
export async function rocksimCurveNote(
  ref: OrkMotorRef, motor: TcMotor, spec: MotorSpec,
  files: () => Promise<TcSimFile[]> = () => bundledSimFiles(motor.motorId),
  legacyRktDefaults = false,
): Promise<string | undefined> {
  const stored = ref.rktBurnTimeS;
  const duration = spec.times.at(-1);
  if (ref.matchContext?.source !== 'rocksim' || stored == null || !Number.isFinite(stored) || stored <= 0
    || duration == null || !Number.isFinite(duration) || duration <= 0
    || Math.abs(duration - stored) <= 0.15 * stored) return undefined;
  // A diagnostic must not turn a successfully loaded cached/network motor into
  // a missing motor if the optional bundle cannot be read.
  const fileThrusts = specFileThrusts(spec);
  const candidates = (await files().catch(() => [])).filter(f => {
    if (!f.simfileId || !isSampleList(f.samples)) return false;
    const samples = flownCurve(f.samples).samples;
    const end = samples.at(-1)?.time;
    if (end == null || Math.abs(end - stored) > Math.max(0.1, 0.05 * stored)) return false;
    // The short-burn sampling allowance can include the loaded curve itself.
    return samples.length !== spec.times.length
      || samples.some(({ time, thrust }, i) => time !== spec.times[i] || thrust !== fileThrusts[i]);
  }).sort((a, b) => a.simfileId!.localeCompare(b.simfileId!));
  if (!candidates.length) return undefined;
  const impulse = fileImpulseNs({ samples: spec.times.map((time, i) => ({ time, thrust: fileThrusts[i]! })) });
  const describe = (f: TcSimFile): string => `${noteField(f.source ?? 'unknown source')} ${noteField(f.format ?? 'file')} `
    + `(${fileImpulseNs({ samples: flownCurve(f.samples!).samples }).toFixed(1)} N·s, ${flownCurve(f.samples!).samples.at(-1)!.time.toFixed(2)} s to curve end): `
    + `https://www.thrustcurve.org/simfiles/${encodeURIComponent(f.simfileId!)}/`;
  const label = flownMotorLabel(motor, ref.autoDelay ? NaN : spec.ejectionDelay, undefined, legacyRktDefaults) ?? motor.designation;
  return `Motor “${noteField(ref.designation)}”: this RockSim record stores ${stored.toFixed(2)} s from ignition to burnout; `
    + `the imported ${noteField(motor.manufacturerAbbrev)} ${noteField(label)} uses a file with ${impulse.toFixed(1)} N·s ending at ${duration.toFixed(2)} s.`
    + scaledCurveFlightNote(spec) + ' A different published curve may explain part of a flight-result difference. '
    + `Published alternatives with similar duration: ${candidates.map(describe).join('; ')}. `
    + 'Duration alone does not identify the curve or motor revision. Check which motor you own; to use its file, '
    + `download it and choose “Import .eng/.rse/.txt” in “${MOTOR_PICKER_LABEL}”, then select the imported motor under EX.`;
}
