import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import {
  CHARGE_ALTIMETER_LIMIT, isChargeRole, singleLineAltimeter, type ChargeRole,
} from '../tree/chargeFields.js';
import { chargePlan, nameDeploymentCharges } from '../tree/deploymentCharges.js';
import { nameOr } from '../tree/treeModel.js';
import { flagNote } from './importNotes.js';
import { noteField } from './noteField.js';
import type { XmlElement } from './xmlParse.js';

// RECOVERY-CHARGES-1. Both file formats use these names on text leaves.
export const CHARGE_ROLE_MARK = 'mmrsim-charge-role';
export const CHARGE_DEVICE_MARK = 'mmrsim-charge-device';
export const CHARGE_ALTIMETER_MARK = 'mmrsim-charge-altimeter';
export const CHARGE_NOTE_MARK = 'mmrsim-charge-note';
export const CHARGE_TYPE_MARK = 'mmrsim-charge-type';
const MAX_FILE_DEVICE_ID = 64;

export interface ChargeFileMark {
  hasAssignment: boolean;
  role?: ChargeRole;
  device?: string;
  altimeter?: string;
  note?: string;
}

export function readChargeFileMark(field: (name: string) => string | null, note?: string, typeMarked = false): ChargeFileMark | undefined {
  const role = field(CHARGE_ROLE_MARK);
  const device = field(CHARGE_DEVICE_MARK);
  const altimeter = field(CHARGE_ALTIMETER_MARK);
  if (role === null && device === null && altimeter === null && note === undefined && !typeMarked) return undefined;
  return {
    hasAssignment: role !== null || device !== null,
    role: isChargeRole(role) ? role : undefined,
    device: device && device.length <= MAX_FILE_DEVICE_ID ? device.trim() || undefined : undefined,
    altimeter: altimeter && altimeter.length <= CHARGE_ALTIMETER_LIMIT ? singleLineAltimeter(altimeter) : undefined,
    note,
  };
}

export function chargeAltimeterForFile(node: ComponentNode): string {
  const altimeter = node['chargeAltimeter'];
  return typeof altimeter === 'string' ? singleLineAltimeter(altimeter) : '';
}

/** Resolve only ids named by marks, but allow every component to make an id ambiguous. */
export function restoreChargeFileLinks(
  tree: RocketTree, marks: ReadonlyMap<string, ChargeFileMark>, parts: Iterable<XmlElement>,
  idTag: string, recoveryIds: ReadonlyMap<XmlElement, string>, notes: string[],
): RocketTree {
  const targets = new Map<string, string | null | undefined>();
  for (const { device } of marks.values()) if (device) targets.set(device, undefined);
  for (const part of parts) {
    for (const field of part.children) {
      if (field.tagName !== idTag || field.children.length) continue;
      const raw = field.textContent;
      if (!raw || raw.length > MAX_FILE_DEVICE_ID) continue;
      const key = raw.trim();
      if (!targets.has(key)) continue;
      targets.set(key, targets.get(key) === undefined ? recoveryIds.get(part) ?? null : null);
    }
  }

  // These nodes belong to the importer. Keep ordinary mass parts even when a mark fails.
  const marked = new Set<ComponentNode>();
  const visit = (node: ComponentNode) => {
    const mark = node.id ? marks.get(node.id) : undefined;
    if (mark) {
      node['massComponentType'] = 'deploymentcharge';
      const target = mark.device ? targets.get(mark.device) : undefined;
      if (target && mark.role) {
        node['chargeFor'] = target;
        node['chargeRole'] = mark.role;
      }
      if (mark.altimeter) node['chargeAltimeter'] = mark.altimeter;
      if (mark.note !== undefined) node['comment'] = mark.note;
      if (mark.hasAssignment) marked.add(node);
    }
    node.children?.forEach(visit);
  };
  tree.components.forEach(visit);
  const plan = chargePlan(tree);
  let count = 0;
  const names: string[] = [];
  for (const part of plan.unassigned) {
    if (!marked.has(part)) continue;
    delete part['chargeFor'];
    delete part['chargeRole'];
    count++;
    if (names.length < 5) names.push(`“${noteField(nameOr(part, 'Deployment charge'), 80)}”`);
  }
  if (count) {
    const others = count - names.length;
    const who = names.join(', ') + (others ? ` and ${others} more` : '');
    flagNote(notes, { kind: 'I05.charge-links', tier: 'information',
      text: `The file's recovery assignments could not be used for ${who}. Assign them in Recovery on Motors & Configuration.` });
  }
  return nameDeploymentCharges(tree, plan);
}
