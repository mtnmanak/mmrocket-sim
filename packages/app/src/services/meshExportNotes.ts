import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { INITIAL_UNITS, noticeComparison, type UnitSelection } from '../prefs/units.js';
import { noteField } from './noteField.js';
import { drawnRadius } from '../tree/schematicLayout.js';
import { resolveTransitionRadii } from '../tree/transitionRadii.js';
import { isConformal, shroudHalfWidth } from '../tree/shroud.js';
import { kernelNum } from '../tree/kernelDefaults.js';
import { oversizedFinOutline } from '../tree/finOutline.js';
import { axialLength } from '../tree/position.js';

/** The width actually drawn/exported; the specified aerodynamic envelope stays unchanged. */
export function shroudWidthNotice(node: ComponentNode, bodyRadius: number, units: UnitSelection = INITIAL_UNITS): string | null {
  if (!(axialLength(node) > 0) || !(kernelNum(node, 'height') > 0)) return null;
  const width = kernelNum(node, 'width');
  const effective = 2 * shroudHalfWidth(bodyRadius, width, isConformal(node));
  const name = noteField(node.name || 'Camera shroud');
  if (width > 0 && !(effective > 0)) {
    return `“${name}” has a mounting surface with zero radius and is omitted from the side, Aft and 3D views and whole-rocket mesh exports `
      + 'because it has no usable width on this tube. Aerodynamics still use the specified width. Check the mounting part before fabrication.';
  }
  if (!(width > effective + 1e-12)) return null;
  const [actual, specified] = noticeComparison('length', effective, width, units);
  const display = actual === specified || actual.startsWith('just ')
    ? `a width just below the specified ${specified}` : `a width of ${actual} (specified ${specified})`;
  return `“${name}”: the view and mesh exports use ${display} to seat the shroud on this tube. `
    + 'Aerodynamics still use the specified width. Check the exported dimensions before fabrication.';
}

export function shroudLengthOmissionNotice(node: ComponentNode): string | null {
  if (node.type !== 'fairing' || axialLength(node) > 0) return null;
  return `“${noteField(node.name || 'Camera shroud')}” has zero length and is omitted from the design views and whole-rocket mesh exports. `
    + 'The simulation can still include its mass and drag.';
}

/** The panel and mesh-save notices share this disclosure of retained large fins. */
export function finMeshOmissionNotice(node: ComponentNode): string | null {
  if (!oversizedFinOutline(node)) return null;
  return `“${noteField(node.name || 'Freeform fins')}”: this outline exceeds the 5,000-point validation limit. `
    + 'The fins are omitted from the side, Aft and 3D views and whole-rocket mesh exports. Simulation is blocked until the outline is simplified. '
    + 'Simplify a copy before editing or fabrication; these meshes do not represent the complete rocket.';
}

/** Shared disclosures for whole-rocket STL, OBJ and GLB exports, including pod children. */
export function meshExportNotes(tree: RocketTree, units: UnitSelection = INITIAL_UNITS): string[] {
  const notes: string[] = [];
  const visit = (nodes: ComponentNode[], parent?: ComponentNode) => {
    for (const node of nodes) {
      const omitted = finMeshOmissionNotice(node) ?? shroudLengthOmissionNotice(node);
      if (omitted) notes.push(omitted);
      if (node.type === 'fairing' && parent) {
        const note = shroudWidthNotice(node, drawnRadius(parent), units);
        if (note) notes.push(note);
      }
      visit(node.children ?? [], node);
    }
  };
  visit(resolveTransitionRadii(tree).components);
  return notes;
}
