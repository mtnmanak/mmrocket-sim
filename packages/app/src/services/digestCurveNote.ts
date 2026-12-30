import { noteField } from './noteField.js';
import { MOTOR_PICKER_LABEL } from './motorPickerLabel.js';
import type { OrkMotorRef } from './orkFile.js';
import {
  bundledSimFiles, completeCurveDigests, fileDigests, fileImpulseNs, flownCurve, fliesTheSame, pickDigestFile, pickSampleFile,
  lastCurveFiles, scaledCurveFlightNote, type CurveFiles, type RepairedMotorSpec, type TcMotor, type TcSimFile,
} from './thrustcurve.js';

/** Desktop's digest: the MD5 of the file it loaded, lowercase hex (scripts/motor-digest.mjs md5Hex). */
const DESKTOP_DIGEST = /^[0-9a-f]{32}$/;
const CURVE_SOURCE: Record<CurveFiles['origin'], string> = {
  bundle: 'bundled curve', cache: 'cached curve', snapshot: 'curated catalogue curve', download: 'downloaded curve',
};

/** Source, format, repaired file impulse and thrustcurve.org page. */
const describe = (f: TcSimFile): string => `${noteField(f.source ?? 'unknown source')} ${noteField(f.format ?? 'thrust-curve')} file, `
  + `${fileImpulseNs({ samples: flownCurve(f.samples!).samples }).toFixed(1)} N·s`
  + (f.simfileId ? `, https://www.thrustcurve.org/simfiles/${encodeURIComponent(f.simfileId)}/` : '');

const unusableNote = (designation: string, origin: CurveFiles['origin'], flown: TcSimFile, flight: string): string =>
  `Motor “${noteField(designation)}”: the saved desktop OR thrust curve was found but could not be simulated. `
  + `The app selects the ${CURVE_SOURCE[origin]} (${describe(flown)}).${flight} Check this curve before flying.`;

/** The design's saved desktop file differs from the app's usual selection. */
export const FLOWN_SAVED_CURVE = 'uses the thrust-curve file this design was saved with in desktop OR';

function compareFiles(
  ref: OrkMotorRef, motor: TcMotor, named: TcSimFile | null, usual: TcSimFile | null, flight: string,
): string | undefined {
  if (!named || !usual || named === usual || fliesTheSame(named, usual)) return undefined;
  return `Motor “${noteField(ref.designation)}”: ${FLOWN_SAVED_CURVE} `
    + `(${describe(named)}), `
    + `not the curve the app picks for the ${noteField(motor.manufacturerAbbrev)} ${noteField(motor.designation)} `
    + `(${describe(usual)}).${flight} Picking the motor again in “${MOTOR_PICKER_LABEL}” selects the app’s usual file.`;
}

/**
 * The digest-based sentence. The archive reader replaces this when it can
 * compare the stored curve with the curve the app flies.
 * The desktop design's motor `<digest>` names the
 * thrust-curve data file desktop loaded (thrustcurve.ts pickDigestFile).
 * - The digest names a bundled file that flies differently from the app's own
 *   pick (including a curated correction): the note says which file the design
 *   flies, which file a fresh pick uses, and how to get the app's pick back.
 * - The digest names none of the motor's bundled files: the design flies the
 *   app's pick (fetchMotorSpec falls through to it), said so rather than
 *   falling back silently. Only the fact, never a reason: the app stores the
 *   digest alone, not the curve behind it.
 * Silent when the two files fly the same here (an .rse and the RASP file it
 * was made from), when the motor has no bundled file to fly, and on a digest
 * desktop does not write (32 lowercase hex, its MD5) — a test fixture's or
 * another program's label, not a file desktop loaded.
 */
export async function digestCurveNote(
  ref: OrkMotorRef, motor: TcMotor,
  files: () => Promise<TcSimFile[]> = () => bundledSimFiles(motor.motorId),
  actual: CurveFiles | undefined = lastCurveFiles(motor.motorId),
  spec?: RepairedMotorSpec,
): Promise<string | undefined> {
  if (!ref.digest) return undefined;
  const flight = scaledCurveFlightNote(spec);
  // The last read is usable only for this request's digest; a previous browse
  // on the same motor must not describe an unrelated curve selection.
  if (actual?.digest?.value === ref.digest && DESKTOP_DIGEST.test(ref.digest)) {
    // Dec21:S1e-g5: the cache records identity separately from its samples.
    const flown = actual.cachedFileInfo ? { ...actual.flown, ...actual.cachedFileInfo } : actual.flown;
    if (actual.digest.named === 'unusable') return unusableNote(ref.designation, actual.origin, flown, flight);
    if (actual.digest.named === 'unknown') {
      return `Motor “${noteField(ref.designation)}”: the saved desktop OR thrust curve could not be checked${actual.cacheFallback === 'offline' ? ' while offline' : ''}. `
        + `The app selects the ${CURVE_SOURCE[actual.origin]} (${describe(flown)}).${flight} Check this curve before flying.`;
    }
    if (actual.origin !== 'bundle' && actual.digest.named === 'absent') {
      return `Motor “${noteField(ref.designation)}”: the saved desktop OR thrust curve is absent from the available files. `
        + `The app uses its usual file (${describe(flown)}).${flight} Check this curve before flying.`;
    }
    if (actual.digest.named === 'flown') {
      return actual.origin === 'cache' ? undefined : compareFiles(ref, motor, actual.flown, actual.usual, flight);
    }
    files = () => Promise.resolve(actual.files);
  }
  const all = await files().catch(() => []);
  const named = pickDigestFile(all, ref.digest, motor);
  const usual = pickSampleFile(all, motor);
  if (!named && usual && DESKTOP_DIGEST.test(ref.digest)) {
    if (all.some(file => fileDigests(file).includes(ref.digest!))) return unusableNote(ref.designation, 'bundle', usual, flight);
    if (!completeCurveDigests(all)) {
      return `Motor “${noteField(ref.designation)}”: the saved desktop OR thrust curve could not be checked. `
        + `The app selects the bundled curve (${describe(usual)}).${flight} Check this curve before flying.`;
    }
    return `Motor “${noteField(ref.designation)}”: the thrust curve this design was saved with in desktop OR is not among `
      + `the app’s bundled curves for the ${noteField(motor.manufacturerAbbrev)} ${noteField(motor.designation)}, so the app selects its usual file `
      + `(${describe(usual)}).${flight}`;
  }
  return compareFiles(ref, motor, named, usual, flight);
}
