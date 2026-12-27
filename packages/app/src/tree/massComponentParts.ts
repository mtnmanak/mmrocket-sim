import type { ComponentNode, ComponentPosition, RocketTree } from '@online-openrocket/engine';
import { flagNote } from '../services/importNotes.js';
import { noteField } from '../services/noteField.js';
import { numOpt } from './nodeNum.js';
import { axialLength, positionOf, startFromPosition } from './position.js';

/**
 * PARTS INSIDE A MASS COMPONENT (OR2611-2, 27 December 2026).
 *
 * OpenRocket 26.11 lets a mass component hold any internal part, a parachute or a motor tube included
 * (`MassComponent.isCompatible`; 24.12 returned false). This app's kernel is 24.12 and refuses the tree, so such a design
 * opened without a word and then had no mass, no balance point and no flight. Its parts are moved out, to stand right
 * behind the mass component under the same parent: the same station, the same weight. Every mass component's parent takes
 * any internal part, because the mass component is one, so there is always room for them.
 *
 * STATION. A moved part keeps the mass component's own way of positioning (top, middle, bottom), so the parent's length,
 * which may be automatic, is not needed: it cancels out. Desktop does not add the mass component's sideways offset to the
 * parts inside it (`MassObject` puts it into its balance point, not into its location), and neither does this.
 *
 * OVERRIDES. A mass or balance-point override that covers "all subcomponents" goes on covering them: a covered part flies
 * with no weight of its own, or with its balance point at the stated station.
 *
 * AUTOMATIC DIAMETERS. A ring (bulkhead, centering ring, coupler, engine block) sizes itself to the tube around it. A mass
 * component is no tube (`RadialParent` in 26.11), so there the ring keeps the 0 it was read with and weighs nothing.
 * Moved out, it fits the part around the mass component and has its real weight. A centering ring's automatic bore fits the
 * inner tubes beside it, so a moved ring or a moved tube can change it, also on a ring that was not moved. The note names them all.
 *
 * NOT KEPT. A covered part has no weight of its own, so its share of the rocket's pitch inertia moves to the mass component.
 */
/** A stated total weight: the parts inside carry none of their own. */
const coversWeight = (node: ComponentNode): boolean => node['overrideSubcomponentsMass'] === true && numOpt(node, 'overrideMass') !== undefined;
const isTube = (part: ComponentNode): boolean => part.type === 'innertube';
/** A centering ring whose bore follows the inner tubes beside it. */
const fitsTube = (part: ComponentNode): boolean => part.type === 'centeringring' && numOpt(part, 'innerRadius') === undefined;
/** That hole's radius, as the kernel sizes it: the widest inner tube beside the ring that shares some of its length, up to the ring's rim (CenteringRing.getInnerRadius). */
const bore = (ring: ComponentNode, beside: readonly ComponentNode[], length: number): number => {
  const span = (part: ComponentNode): [number, number] => { const own = axialLength(part), start = startFromPosition(positionOf(part), own, length); return [start, start + own]; };
  const [front, aft] = span(ring);
  return Math.min(numOpt(ring, 'outerRadius') ?? Infinity, Math.max(0, ...beside.filter(isTube).filter(tube => { const [from, to] = span(tube); return aft >= from && front <= to; }).map(tube => numOpt(tube, 'outerRadius') ?? 0)));
};
const RINGS: ReadonlySet<string> = new Set(['centeringring', 'bulkhead', 'tubecoupler', 'engineblock']);

export function liftMassComponentParts(tree: RocketTree, notes?: string[]): RocketTree {
  const lift = (siblings: ComponentNode[], covered: boolean, length: number): ComponentNode[] => {
    let changed = false;
    const out: ComponentNode[] = [];
    const moved: { from: ComponentNode; inner: ComponentNode[]; parts: ComponentNode[] }[] = [];
    for (const original of siblings) {
      const inner = original.children?.length ? lift(original.children, covered || coversWeight(original), axialLength(original)) : original.children;
      let node = original;
      if (inner !== original.children) node = { ...original, children: inner };
      if (node.type !== 'masscomponent' || !inner?.length) {
        changed ||= node !== original;
        out.push(node);
        continue;
      }
      changed = true;
      const { children: _moved, overrideSubcomponentsMass: _mass, overrideSubcomponentsCG, overrideSubcomponentsCD: _cd, ...own } = node as ComponentNode & Record<string, unknown>;
      const holder = own as ComponentNode;
      const place = positionOf(holder);
      const holderLength = axialLength(holder);
      const noWeight = coversWeight(node);
      const balance = overrideSubcomponentsCG === true ? numOpt(node, 'overrideCGX') : undefined;
      const parts: ComponentNode[] = [];
      for (const part of inner) {
        const at = positionOf(part);
        const partLength = axialLength(part);
        const inside = startFromPosition(at, partLength, holderLength);
        const position: ComponentPosition = at.method === 'absolute' ? at : { method: place.method, offset: place.offset + inside + (
          place.method === 'middle' ? (partLength - holderLength) / 2 : place.method === 'bottom' ? partLength - holderLength : 0) };
        parts.push({
          ...part, position,
          ...(noWeight ? { overrideMass: 0, overrideSubcomponentsMass: true } : {}),
          ...(balance !== undefined && !noWeight && at.method !== 'absolute' ? { overrideCGX: balance - inside, overrideSubcomponentsCG: true } : {}),
        } as ComponentNode);
      }
      out.push(holder, ...parts);
      moved.push({ from: node, inner, parts });
    }
    for (const { from, inner, parts } of notes ? moved : []) {
      // Which rings may differ from OpenRocket: one without a tube around it there, and one whose hole follows other inner tubes here.
      const holderLength = axialLength(from);
      const automatic = covered ? [] : [
        ...(coversWeight(from) ? [] : inner.filter((part, i) => (RINGS.has(part.type) && numOpt(part, 'outerRadius') === undefined)
          || (fitsTube(part) && bore(part, inner, holderLength) !== bore(parts[i]!, out, length)))),
        ...(inner.some(isTube) ? siblings.filter(part => fitsTube(part) && bore(part, siblings, length) !== bore(part, [...siblings, ...parts], length)) : [])];
      flagNote(notes!, { kind: 'I05.mass-component-parts', tier: automatic.length ? 'caution' : 'information',
        text: `Mass component “${noteField(partName(from))}” holds other parts, which OpenRocket allows from 26.11 on. The app lists them right behind it, each at its own place in the rocket: ${named(inner)}.`
          + (coversWeight(from) ? ' Its total weight covers them, so they carry none of their own.' : '')
          + (automatic.length ? ` Check the diameter and weight of ${named(automatic)}: an automatic diameter follows the parts around it, and those are not the same here as in OpenRocket.` : '') });
    }
    return changed ? out : siblings;
  };
  const components = lift(tree.components, false, 0);
  return components === tree.components ? tree : { ...tree, components };
}

const named = (parts: readonly ComponentNode[]): string => parts.slice(0, 5).map(part => `“${noteField(partName(part))}”`).join(', ')
  + (parts.length > 5 ? ` and ${parts.length - 5} more` : '');
const partName = (part: ComponentNode): string => typeof part.name === 'string' && part.name.trim() !== '' ? part.name : part.type;
