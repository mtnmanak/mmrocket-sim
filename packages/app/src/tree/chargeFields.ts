import type { ComponentNode } from '@online-openrocket/engine';

// RECOVERY-CHARGES-1. These fields describe the assignment of a mass part.
export const CHARGE_KEYS = ['chargeFor', 'chargeRole', 'chargeAltimeter'] as const;
export const CHARGE_ALTIMETER_LIMIT = 80;
export type ChargeRole = 'primary' | 'backup';

export const isDeploymentCharge = (node: ComponentNode): boolean =>
  node.type === 'masscomponent' && node['massComponentType'] === 'deploymentcharge';
export const isRecoveryDevice = (node: ComponentNode): boolean =>
  node.type === 'parachute' || node.type === 'streamer';
export const isChargeRole = (value: unknown): value is ChargeRole => value === 'primary' || value === 'backup';

export function singleLineAltimeter(value: string): string {
  return value.slice(0, CHARGE_ALTIMETER_LIMIT).replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/[\uD800-\uDBFF]$/u, '');
}
