import { noteField } from './noteField.js';
import type { ComponentNode } from '@online-openrocket/engine';
import type { UnitSelection } from '../prefs/units.js';
import { finOutlinePrecheck, finOutlineProblem, finOutlineWorkBudget, type FinOutlinePoint } from '../tree/finOutline.js';
import { KERNEL_DEFAULT_FIN_POINTS } from '../tree/kernelDefaults.js';
import { cautionNote } from './importNotes.js';
import { nameOr } from '../tree/treeModel.js';

export function importedFinOutlineBudget() {
  const reserve = finOutlineWorkBudget();
  return (points: [number, number][], units: UnitSelection): string | null => finOutlineProblem(points, units, count =>
    reserve(count) ? null : 'The combined fin outline limit for this design was reached. Simplify the outlines before importing again.');
}

/** Warn on the same budget at Save without running the intersection scan. */
export function savedFinOutlineBudget(notes: string[]) {
  const reserve = finOutlineWorkBudget();
  let warned = false;
  return (points: readonly FinOutlinePoint[]) => {
    if (warned || finOutlinePrecheck(points) || reserve(points.length)) return;
    warned = true;
    cautionNote(notes, 'export-loss',
      'This file exceeds the combined fin outline limit. Reopening it here will replace excess outlines with default fin shapes. Simplify the outlines to keep them on reopen.');
  };
}

/** Synthesized outlines need the same check as explicit freeform points. */
export function repairImportedFinOutline(node: ComponentNode, notes: string[], units: UnitSelection): string | null {
  const problem = finOutlineProblem(node['points'] as [number, number][], units);
  if (problem) {
    node['points'] = KERNEL_DEFAULT_FIN_POINTS.map(([x, y]) => [x, y]);
    cautionNote(notes, 'I05.fin-outline', `Fin set “${noteField(nameOr(node, 'freeform'))}”: its outline was not used — ${problem} The set keeps a default outline; redraw it in the fin editor.`);
  }
  return problem;
}
