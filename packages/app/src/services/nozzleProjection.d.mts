import type snapshot from '../data/nozzles.json';

export function projectNozzleRow(row: (typeof snapshot.motors)[number]): { motorId?: string } & Record<string, unknown>;
export const MOTOR_FIELDS: readonly string[];
export const ALTERNATIVE_FIELDS: readonly string[];
export const MEDUSA_FIELDS: readonly string[];
