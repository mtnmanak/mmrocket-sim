import type snapshot from '../data/nozzles.json';

export function projectNozzleRow(row: (typeof snapshot.motors)[number]): { motorId?: string } & Record<string, unknown>;
