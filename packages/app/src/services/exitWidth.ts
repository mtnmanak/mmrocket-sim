import { noteField } from './noteField.js';

/**
 * The note for a stated exit wider than its motor's case, or undefined when it fits. A nozzle extension can be that wide,
 * but so is a radius and diameter mix-up, and a motor without a published throat then flies much too high.
 * So the app leaves the exit out and the user types it: a typed exit flies.
 */
export function tooWideExitNote(designation: string, exitM: number | undefined, caseM: number): string | undefined {
  // Half a micrometre allows for the rounding of serialized lengths.
  if (exitM === undefined || !(caseM > 0) || exitM - caseM <= 0.0000005) return undefined;
  const mm = (metres: number) => Number((metres * 1000).toPrecision(10));
  return `Motor “${noteField(designation)}”: the file states a ${mm(exitM)} mm nozzle exit, but the case is ${mm(caseM)} mm wide. The app ignored this exit. If the motor has a nozzle extension, type the stage’s nozzle exit on Motors & Configuration.`;
}
