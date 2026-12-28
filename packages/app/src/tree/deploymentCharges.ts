import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { isChargeRole, isDeploymentCharge, isRecoveryDevice, singleLineAltimeter, type ChargeRole } from './chargeFields.js';
import { defaultParams, DISPLAY_NAME, MAX_STATED_MASS_KG } from './schema.js';
import { axialLength, offsetForStart, positionOf, startFromPosition } from './position.js';
import { num, numOpt } from './nodeNum.js';
import { findNode, hasParallelStage, nameOr, removeNode, stages, updateNode } from './treeModel.js';

export interface DeviceCharges {
  device: ComponentNode;
  primary?: ComponentNode;
  backup?: ComponentNode;
}

interface ChargeLink {
  device: ComponentNode;
  role: ChargeRole;
}

export interface ChargePlan {
  byDevice: ReadonlyMap<string, DeviceCharges>;
  links: ReadonlyMap<ComponentNode, ChargeLink>;
  unassigned: readonly ComponentNode[];
}

export const CHARGE_ROLES = ['primary', 'backup'] as const;
export const chargeRoleLabel = (role: ChargeRole) => role === 'primary' ? 'Primary' : 'Backup';
export const recoveryDeviceName = (device: ComponentNode) => nameOr(device, DISPLAY_NAME[device.type] ?? 'Recovery device');

/** Stage names for "(in <stage>)": every part's nearest enclosing stage or strap-on set. */
function enclosingStages(tree: RocketTree): Map<string, string> {
  const names = new Map<string, string>();
  const visit = (nodes: ComponentNode[], stage: string | null) => {
    for (const node of nodes) {
      const own = node.type === 'stage' || node.type === 'parallelstage' ? nameOr(node, node.type === 'stage' ? 'Stage' : 'Strap-on') : stage;
      if (node.id && stage !== null) names.set(node.id, stage);
      visit(node.children ?? [], own);
    }
  };
  visit(tree.components, null);
  return names;
}

/** One name per recovery device, told apart by stage and, where that is not enough, by its place. Recovery, Fly and the report share it. */
export function recoveryDeviceNames(tree: RocketTree, plan = chargePlan(tree)): Map<string, string> {
  const devices = [...plan.byDevice.values()].map(({ device }) => device);
  const stageNames = enclosingStages(tree);
  const multiStage = stages(tree).length > 1 || hasParallelStage(tree);
  const labels = devices.map(device => {
    const stage = stageNames.get(device.id!);
    return multiStage && stage ? `${recoveryDeviceName(device)} (in ${stage})` : recoveryDeviceName(device);
  });
  return new Map(devices.map((device, index) => [device.id!,
    labels.filter(label => label === labels[index]).length === 1 ? labels[index]! : `${labels[index]!} (device ${index + 1})`]));
}

export function deploymentChargeDetails(part: ComponentNode) {
  const altimeter = part['chargeAltimeter'];
  const note = part['comment'];
  // Powder is weighed in grams, regardless of the user's mass unit.
  return {
    grams: (numOpt(part, 'overrideMass') ?? num(part, 'mass', 0.01)) * 1000,
    altimeter: typeof altimeter === 'string' ? altimeter : '',
    note: typeof note === 'string' ? note : '',
  };
}

/** RECOVERY-CHARGES-1. The first charge in tree order owns each device/role. */
export function chargePlan(tree: RocketTree): ChargePlan {
  const byDevice = new Map<string, DeviceCharges>();
  const charges: ComponentNode[] = [];
  const visit = (node: ComponentNode) => {
    if (node.id && isRecoveryDevice(node)) byDevice.set(node.id, { device: node });
    if (isDeploymentCharge(node)) charges.push(node);
    node.children?.forEach(visit);
  };
  tree.components.forEach(visit);

  const links = new Map<ComponentNode, ChargeLink>();
  const unassigned: ComponentNode[] = [];
  for (const charge of charges) {
    const role = charge['chargeRole'];
    const id = charge['chargeFor'];
    const entry = typeof id === 'string' ? byDevice.get(id) : undefined;
    if (!entry || !isChargeRole(role) || entry[role]) {
      unassigned.push(charge);
      continue;
    }
    entry[role] = charge;
    links.set(charge, { device: entry.device, role });
  }
  return { byDevice, links, unassigned };
}

export function isLinkedDeploymentCharge(plan: ChargePlan, part: ComponentNode): boolean {
  return plan.links.has(part);
}

export function deploymentChargeName(device: ComponentNode, role: ChargeRole): string {
  return `${recoveryDeviceName(device)}, ${role} charge`;
}

export function nameDeploymentCharges(tree: RocketTree, plan = chargePlan(tree)): RocketTree {
  if (!plan.links.size) return tree;
  const rename = (nodes: ComponentNode[]): ComponentNode[] => {
    let next: ComponentNode[] | undefined;
    for (const [i, node] of nodes.entries()) {
      const link = plan.links.get(node);
      const name = link ? deploymentChargeName(link.device, link.role) : node.name;
      const children = node.children && rename(node.children);
      if (name !== node.name || children !== node.children) {
        (next ??= nodes.slice())[i] = { ...node, ...(link ? { name } : {}), ...(children ? { children } : {}) };
      }
    }
    return next ?? nodes;
  };
  const components = rename(tree.components);
  return components === tree.components ? tree : { ...tree, components };
}

/** The caller supplies a fresh tree id, as with other pure tree edits. */
export function addDeploymentCharge(tree: RocketTree, deviceId: string, role: ChargeRole, id: string): RocketTree {
  const target = chargePlan(tree).byDevice.get(deviceId);
  if (!target || target[role] || !id || findNode(tree, id)) return tree;
  const charge: ComponentNode = {
    type: 'masscomponent', ...defaultParams('masscomponent'), id, name: deploymentChargeName(target.device, role), mass: 0,
    massComponentType: 'deploymentcharge', chargeFor: deviceId, chargeRole: role,
  };
  const at = positionOf(target.device);
  // The parent length cancels when converting between offsets with the same anchor.
  const start = startFromPosition(at, axialLength(target.device), 0);
  charge.position = { method: at.method, offset: offsetForStart(at.method, start, axialLength(charge), 0) };
  const insert = (nodes: ComponentNode[]): ComponentNode[] => {
    const at = nodes.indexOf(target.device);
    if (at !== -1) return [...nodes.slice(0, at + 1), charge, ...nodes.slice(at + 1)];
    for (const [i, node] of nodes.entries()) {
      if (!node.children) continue;
      const children = insert(node.children);
      if (children !== node.children) return [...nodes.slice(0, i), { ...node, children }, ...nodes.slice(i + 1)];
    }
    return nodes;
  };
  return { ...tree, components: insert(tree.components) };
}

export function assignDeploymentCharge(tree: RocketTree, chargeId: string, deviceId: string, role: ChargeRole): RocketTree {
  const plan = chargePlan(tree);
  const target = plan.byDevice.get(deviceId);
  if (!target || target[role] || !plan.unassigned.some(n => n.id === chargeId)) return tree;
  return updateNode(tree, chargeId, { chargeFor: deviceId, chargeRole: role, name: deploymentChargeName(target.device, role) });
}

export function removeDeploymentCharge(tree: RocketTree, id: string): RocketTree {
  const part = findNode(tree, id);
  return part && isDeploymentCharge(part) ? nameDeploymentCharges(removeNode(tree, id)) : tree;
}

/** Set numeric grams, free text altimeter and/or the ordinary part comment. */
export interface DeploymentChargeEdit { grams?: number; altimeter?: string; note?: string }

export function editDeploymentCharge(
  tree: RocketTree, id: string, fields: DeploymentChargeEdit,
): RocketTree {
  const part = findNode(tree, id);
  if (!part || !isDeploymentCharge(part)) return tree;
  const { grams, altimeter, note } = fields;
  return updateNode(tree, id, {
    ...(grams !== undefined && Number.isFinite(grams) && grams >= 0 && grams / 1000 <= MAX_STATED_MASS_KG
      ? { mass: grams / 1000, overrideMass: undefined, overrideSubcomponentsMass: undefined } : {}),
    ...(altimeter !== undefined ? { chargeAltimeter: singleLineAltimeter(altimeter) } : {}),
    ...(note !== undefined ? { comment: note || undefined } : {}),
  });
}
