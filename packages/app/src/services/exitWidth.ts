import { noteField } from './noteField.js';

/** The import note for a stated exit wider than its motor's case, or undefined when it can be real. */
export function tooWideExitNote(designation: string, exitM: number | undefined, caseM: number): string | undefined {
  // Half a micrometre allows for the rounding of serialized lengths.
  if (exitM === undefined || !(caseM > 0) || exitM - caseM <= 0.0000005) return undefined;
  const mm = (metres: number) => Number((metres * 1000).toPrecision(10));
  return `Motor “${noteField(designation)}”: the file states a ${mm(exitM)} mm nozzle exit, but the case is ${mm(caseM)} mm wide. The app ignored this exit.`;
}
