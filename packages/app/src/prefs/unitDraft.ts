import { fmtFieldValue, siToUi, type Quantity } from './units.js';

export interface UnitDraft {
  text: string;
  unit: string;
}

/** Display in the current unit while keeping the original entry for saving. */
export function displayUnitDraft(quantity: Quantity, draft: UnitDraft, unit: string,
  si: number | null, precision: Parameters<typeof fmtFieldValue>[1]): string {
  if (draft.unit === unit || si === null || !Number.isFinite(si)) return draft.text;
  return fmtFieldValue(siToUi(quantity, unit, si), precision);
}
