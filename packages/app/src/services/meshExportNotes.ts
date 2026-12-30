import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { INITIAL_UNITS, noticeComparison, type UnitSelection } from '../prefs/units.js';
import { noteField } from './noteField.js';
import { drawnRadius } from '../tree/schematicLayout.js';
import { resolveTransitionRadii } from '../tree/transitionRadii.js';
import { isConformal, shroudHalfWidth } from '../tree/shroud.js';
import { kernelNum } from '../tree/kernelDefaults.js';
import { finOutlineProblem, oversizedFinOutline } from '../tree/finOutline.js';
import { axialLength } from '../tree/position.js';
import { finSeatCrosses, hasSurfaceSize, isFinSet } from '../tree/mountAngle.js';
import { num } from '../tree/nodeNum.js';
import { mountRadiusOf } from '../tree/treeModel.js';
import { tubeFinRadius, tubeFinWall } from '../tree/tubefins.js';
import { hiddenPartIds } from '../tree/partVisibility.js';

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

function surfaceName(node: ComponentNode): string {
  if (node.name) return node.name;
  switch (node.type as string) {
    case 'fairing': return 'Camera shroud';
    case 'protuberance': return 'Drag bump';
    case 'launchlug': return 'Launch lug';
    case 'railbutton': return 'Rail button';
    default: return 'Fin set';
  }
}

function omissionReason(node: ComponentNode, parent?: ComponentNode): { detail: string; summary: string } | null {
  const fin = node.type.endsWith('finset');
  // The renderer's eligibility check decides omission. These dimensions explain it.
  if (!fin && hasSurfaceSize(node)) return null;

  let sizes: [string, number][];
  switch (node.type) {
    case 'launchlug':
      sizes = [['length', axialLength(node)], ['outer diameter', 2 * kernelNum(node, 'outerRadius')]];
      break;
    case 'railbutton':
      sizes = [['outer diameter', num(node, 'outerDiameter', 0.0097)], ['total height', num(node, 'totalHeight', 0.0097)]];
      break;
    case 'tubefinset': {
      const bodyRadius = parent ? mountRadiusOf(parent) : 0.012;
      const radius = tubeFinRadius(node, bodyRadius);
      sizes = [['length', axialLength(node)], ['outer diameter', 2 * radius]];
      if (radius > 0) sizes.push(['wall thickness', tubeFinWall(node, radius,
        parent?.['filled'] === true ? bodyRadius : parent ? kernelNum(parent, 'thickness') : undefined)]);
      break;
    }
    case 'freeformfinset':
      sizes = [['thickness', kernelNum(node, 'thickness')]];
      break;
    case 'ellipticalfinset':
      sizes = [['thickness', kernelNum(node, 'thickness')], ['height', kernelNum(node, 'height')], ['root chord', kernelNum(node, 'rootChord')]];
      break;
    case 'trapezoidfinset':
      sizes = [['thickness', kernelNum(node, 'thickness')], ['height', kernelNum(node, 'height')],
        ['root and tip chords', kernelNum(node, 'rootChord') + kernelNum(node, 'tipChord')]];
      break;
    default:
      sizes = [['length', axialLength(node)], ['width', kernelNum(node, 'width')], ['height', kernelNum(node, 'height')]];
      break;
  }
  const dimensions = sizes.filter(([, size]) => !(size > 0)).map(([dimension]) => dimension);
  if (dimensions.length) {
    if (fin && isFinSet(node, parent)) return null;
    return { detail: `zero ${dimensions.join(', ')}`, summary: dimensions.map(d => `${d} 0`).join(', ') };
  }
  return node.type === 'freeformfinset' && !oversizedFinOutline(node) && !isFinSet(node, parent)
    ? { detail: 'no area', summary: 'no area' } : null;
}

function omissionDetail(node: ComponentNode, reason: string): string {
  const name = noteField(surfaceName(node));
  return `“${name}” has ${reason} and is omitted from the design views, drawing exports and whole-rocket mesh exports. `
    + 'The simulation can still include its mass and drag. Enter its measured dimensions before using an export to check its fit.';
}

export function surfaceOmissionNotice(node: ComponentNode, parent?: ComponentNode): string | null {
  const reason = omissionReason(node, parent);
  if (reason) return omissionDetail(node, reason.detail);
  return meshOnlyOmission(node, parent)?.detail ?? null;
}

/** Omissions specific to the 3D view and mesh exports. */
function meshOnlyOmission(node: ComponentNode, parent?: ComponentNode): { detail: string; summary: string } | null {
  const points = node['points'];
  if (node.type === 'freeformfinset' && Array.isArray(points) && !oversizedFinOutline(node)
    && points.every(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))) {
    const problem = finOutlineProblem(points);
    if (problem) return { summary: problem.startsWith('The outline crosses') ? 'outline crosses itself' : 'invalid outline',
      detail: `“${noteField(surfaceName(node))}”: ${problem} The 3D view and whole-rocket mesh exports leave these fins out.` };
  }
  return finSeatCrosses(node, parent)
    ? { detail: seatedOmissionDetail(node), summary: 'an edge runs through the body' } : null;
}
function seatedOmissionDetail(node: ComponentNode): string {
  return `“${noteField(surfaceName(node))}”: where it sits on the body, an edge of this fin runs through the body. `
    + 'The 3D view and whole-rocket mesh exports leave these fins out. The simulation includes them. Move that edge clear of the body.';
}

/** The live drawings and their image exports honor the same hidden parts. `view3d`: the 3D view leaves more out. */
export function surfaceOmissionNotes(tree: RocketTree, hiddenIds?: ReadonlySet<string>, view3d = false): { summary: string | null; details: string[] } {
  const hidden = hiddenPartIds(tree, hiddenIds);
  const details: string[] = [];
  const names: string[] = [];
  const visit = (nodes: readonly ComponentNode[], parent?: ComponentNode) => {
    for (const node of nodes) {
      if (node.id && hidden.has(node.id)) continue;
      const reason = omissionReason(node, parent);
      // A shroud on a tube of no width is skipped by every view as well. Its own notice says why.
      const unseated = !reason && node.type === 'fairing' && parent
        && !(shroudHalfWidth(drawnRadius(parent), kernelNum(node, 'width'), isConformal(node)) > 0)
        ? shroudWidthNotice(node, drawnRadius(parent)) : null;
      const mesh = view3d && !reason ? meshOnlyOmission(node, parent) : null;
      if (reason || unseated || mesh) {
        details.push(reason ? omissionDetail(node, reason.detail) : unseated ?? mesh!.detail);
        if (names.length < 3) {
          names.push(`"${noteField(surfaceName(node), 32)}" (${reason?.summary ?? (mesh?.summary ?? 'mounting radius 0')})`);
        }
      }
      visit(node.children ?? [], node);
    }
  };
  visit(resolveTransitionRadii(tree).components);
  const remaining = details.length - names.length;
  const more = remaining > 0 ? ` and ${remaining} more` : '';
  return { summary: names.length ? `Not drawn: ${names.join(', ')}${more}.` : null, details };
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
      const omitted = finMeshOmissionNotice(node) ?? surfaceOmissionNotice(node, parent);
      if (omitted) notes.push(omitted);
      if (node.type === 'fairing' && parent && !omitted) {
        const note = shroudWidthNotice(node, drawnRadius(parent), units);
        if (note) notes.push(note);
      }
      visit(node.children ?? [], node);
    }
  };
  visit(resolveTransitionRadii(tree).components);
  return notes;
}
