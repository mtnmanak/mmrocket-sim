import type { ComponentNode } from '@online-openrocket/engine';
import { fmtSig, siToUi } from '../prefs/units.js';
import { finRootChord, finTabClipsLength, finTabInterval } from '../tree/finTab.js';
import { num } from '../tree/nodeNum.js';
const EPS = 1e-9; // Match finTabSpan's cut geometry.

/** Dec21:S4b-9, Dec21:S4b-b10 and Dec21:S4a-b6 share the cut disclosure. */
export function finTabCutNote(
  fin: ComponentNode, drawn: { x0: number; x1: number; depth?: number } | null, unit: string,
  maxDepth?: number,
): string | undefined {
  const clipsLength = finTabClipsLength(fin);
  const depth = num(fin, 'tabHeight', 0);
  const cutDepth = drawn?.depth ?? maxDepth ?? depth;
  const clipsDepth = num(fin, 'tabLength', 0) > EPS && depth - cutDepth > EPS;
  if (!clipsLength && !clipsDepth) return undefined;
  const length = (m: number) => `${fmtSig(siToUi('length', unit, m), 6)} ${unit}`;
  const entered = length(num(fin, 'tabLength', 0));
  if (!drawn) {
    const onRoot = finTabInterval(fin, finRootChord(fin));
    if (!clipsLength && clipsDepth && onRoot) return `No fin tab is drawn: the entered depth is ${length(depth)}, with no usable depth at the root.`;
    return `No fin tab is drawn: the ${entered} entered ${onRoot ? 'has no usable depth at the root' : 'lies off the root'}.`;
  }
  const cut = length(drawn.x1 - drawn.x0);
  const long = clipsLength && cut !== entered ? `Fin tab: ${cut} long as drawn, ${entered} entered. It stops at the ends of the root.` : '';
  const drawnDepth = length(cutDepth);
  const enteredDepth = length(depth);
  const deep = clipsDepth && drawnDepth !== enteredDepth ? `Fin tab: ${drawnDepth} deep as drawn, ${enteredDepth} entered.` : '';
  return [long, deep].filter(Boolean).join(' ') || undefined;
}
