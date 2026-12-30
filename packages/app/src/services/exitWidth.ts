import { noteField } from './noteField.js';
import { INITIAL_UNITS, LOCALE_DECIMAL_COMMA, noticeQuantity, type UnitSelection } from '../prefs/units.js';

/**
 * The note for a stated exit wider than its motor's case, or undefined when it fits. A nozzle extension can be that wide,
 * but so is a radius and diameter mix-up, and a motor without a published throat then flies much too high.
 * So the app leaves the exit out and the user types it: a typed exit flies.
 */
export function tooWideExitNote(designation: string, exitM: number | undefined, caseM: number, units: UnitSelection = INITIAL_UNITS): string | undefined {
  // Half a micrometre allows for the rounding of serialized lengths.
  if (exitM === undefined || !(caseM > 0) || exitM - caseM <= 0.0000005) return undefined;
  const preferred = (m: number, against?: number) => {
    const value = noticeQuantity('motorDimensions', m, units, { digits: 5, against }).replace(/ \([^()]*\)$/, '');
    return LOCALE_DECIMAL_COMMA ? value.replace('.', ',') : value;
  };
  const exit = preferred(exitM, caseM);
  const nozzle = exit.startsWith('just above ') ? `a nozzle exit ${exit}` : `a ${exit} nozzle exit`;
  return `Motor “${noteField(designation)}”: the file states ${nozzle}, but the case is ${preferred(caseM)} wide. The app ignored this exit. If the motor has a nozzle extension, type the stage’s nozzle exit on Motors & Configuration.`;
}
