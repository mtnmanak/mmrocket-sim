import type { ComponentNode, RocketTree } from '@online-openrocket/engine';

export type AckSubject = readonly ['id' | 'name', string, 'branch'?];
export interface AckKey {
  type: string;
  subject: readonly AckSubject[];
  value?: number;
  tier?: 'caution' | 'danger';
  /** Engine source names retained in stored evidence when local IDs are stripped. */
  sourceNames?: readonly (string | null)[];
}

type AckTree = RocketTree & { warningAcks?: AckKey[] };

export function ackSubject(id: string | undefined, name: string, role?: 'branch'): AckSubject {
  const subject = [id ? 'id' : 'name', id || name] as const;
  return role ? [...subject, role] : subject;
}

export function ackId(key: AckKey): string {
  return JSON.stringify([key.type, key.subject.map(part => JSON.stringify(part)).sort()]);
}

export function validAckKey(raw: unknown): raw is AckKey {
  if (!raw || typeof raw !== 'object') return false;
  const key = raw as Partial<AckKey>;
  return typeof key.type === 'string' && Array.isArray(key.subject) && key.subject.length > 0
    && key.subject.every(part => Array.isArray(part) && (part.length === 2 || (part.length === 3 && part[2] === 'branch'))
      && (part[0] === 'id' || part[0] === 'name') && typeof part[1] === 'string')
    && (key.value === undefined || Number.isFinite(key.value))
    && (key.tier === undefined || key.tier === 'caution' || key.tier === 'danger')
    && (key.sourceNames === undefined || (Array.isArray(key.sourceNames) && key.sourceNames.length === key.subject.length
      && key.sourceNames.every(name => name === null || (typeof name === 'string' && name.trim() !== ''))));
}

export function warningAcksOf(tree: RocketTree): readonly AckKey[] {
  const acks = (tree as AckTree).warningAcks;
  return Array.isArray(acks) ? acks.filter(validAckKey) : [];
}

/** Keep the highest numbered acknowledged part reserved after its key is pruned. */
export function highestWarningAckNodeId(acks: readonly AckKey[], saved?: string): string | undefined {
  let highest = 0;
  for (const id of [saved, ...acks.flatMap(key => key.subject.map(([kind, id]) => kind === 'id' ? id : undefined))]) {
    if (typeof id !== 'string' || !/^c\d+$/.test(id)) continue;
    const number = Number(id.slice(1));
    if (number < 2 ** 50) highest = Math.max(highest, number);
  }
  return highest > 0 ? `c${highest}` : undefined;
}

export function withoutWarningAcks<T extends RocketTree>(tree: T): T {
  if (!Object.hasOwn(tree, 'warningAcks')) return tree;
  const { warningAcks: _acks, ...rest } = tree as T & AckTree;
  return rest as T;
}

function tolerance(type: string): number {
  switch (type) {
    case 'MOTOR_TOO_LONG':
    case 'MOTOR_TOO_WIDE': return 0.0005;
    case 'delay-offset': return 0.05;
    case 'LargeAOA': return Math.PI / 3600;
    default: return 0.05; // m/s for speed evidence
  }
}

export function isAcknowledged(acks: readonly AckKey[], key: AckKey | null | undefined): boolean {
  if (!key) return false;
  const id = ackId(key);
  const rank = (entry: AckKey) => entry.tier === 'danger' ? 2 : 1;
  return acks.some(ack => ackId(ack) === id && rank(ack) >= rank(key) && (key.value === undefined ? ack.value === undefined
    : ack.value !== undefined && key.value <= ack.value + tolerance(key.type)));
}

export function pruneAcks(acks: readonly AckKey[], tree: RocketTree): AckKey[] {
  if (!acks.length) return [];
  const ids = new Set<string>();
  const walk = (nodes: ComponentNode[]) => {
    for (const node of nodes) {
      if (node.id) ids.add(node.id);
      if (node.children) walk(node.children);
    }
  };
  walk(tree.components);
  return acks.filter(key => key.subject.every(([kind, value]) => kind !== 'id' || ids.has(value)));
}

export function pruneTreeWarningAcks(tree: RocketTree): RocketTree {
  const acks = warningAcksOf(tree);
  const pruned = pruneAcks(acks, tree);
  if (!pruned.length) return withoutWarningAcks(tree);
  return pruned.length === (tree as AckTree).warningAcks?.length ? tree : { ...tree, warningAcks: pruned } as AckTree;
}

export function unacknowledge(tree: RocketTree, key: AckKey): RocketTree {
  const id = ackId(key);
  return { ...tree, warningAcks: pruneAcks(warningAcksOf(tree).filter(ack => ackId(ack) !== id), tree) } as AckTree;
}

export function acknowledge(tree: RocketTree, key: AckKey): RocketTree {
  const id = ackId(key);
  return { ...tree, warningAcks: pruneAcks([...warningAcksOf(tree).filter(ack => ackId(ack) !== id), key], tree) } as AckTree;
}

export function preserveWarningAcks(restored: RocketTree, live: RocketTree): RocketTree {
  const { warningAcks: previous, ...rest } = restored as AckTree;
  const { warningAcks } = live as AckTree;
  return warningAcks === undefined ? (previous === undefined ? restored : rest)
    : { ...rest, warningAcks } as AckTree;
}
