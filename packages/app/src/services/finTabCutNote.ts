import type { ComponentNode } from '@online-openrocket/engine';
import { fmtSig, siToUi } from '../prefs/units.js';
import { finRootChord, finTabClipsLength, finTabInterval } from '../tree/finTab.js';
import { num } from '../tree/nodeNum.js';

/** Dec21:S4b-9, Dec21:S4b-b10 and Dec21:S4a-b6 share the cut disclosure. */
export function finTabCutNote(
  fin: ComponentNode, drawn: { x0: number; x1: number } | null, unit: string,
): string | undefined {
  if (!finTabClipsLength(fin)) return undefined;
  const length = (m: number) => `${fmtSig(siToUi('length', unit, m), 6)} ${unit}`;
  const entered = length(num(fin, 'tabLength', 0));
  if (!drawn) {
    const onRoot = finTabInterval(fin, finRootChord(fin));
    return `No fin tab is drawn: the ${entered} entered ${onRoot ? 'has no usable depth at the root' : 'lies off the root'}.`;
  }
  const cut = length(drawn.x1 - drawn.x0);
  if (cut === entered) return undefined;
  return `Fin tab: ${cut} long as drawn, ${entered} entered. It stops at the ends of the root.`;
}
