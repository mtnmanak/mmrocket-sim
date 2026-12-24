import { fitsMount, sortMotors, type MotorDbEntry } from './motorDb.js';
import { noteText } from './noteField.js';
import { noticeQuantity, type UnitSelection } from '../prefs/units.js';
import { batchCandidateKey, batchMotorNames, expandBatchCandidates, type BatchCandidate, type BatchMountOption } from './batchSweep.js';

export const BATCH_MY_MOTORS_KEY = 'online-openrocket.batch-my-motors.v1';

/** Legacy ids own all variants. New fixed selections name a single setting. */
export type OwnedBatchMotor = string | { motorId: string; delay: number | 'plugged' };

export function ownedBatchMotorId(entry: OwnedBatchMotor): string {
  return typeof entry === 'string' ? entry : entry.motorId;
}

function ownedKey(entry: OwnedBatchMotor): string {
  return typeof entry === 'string' ? entry
    : batchCandidateKey({ motorId: entry.motorId, batchDelay: entry.delay === 'plugged' ? Infinity : entry.delay });
}

function isOwnedEntry(value: unknown): value is OwnedBatchMotor {
  if (typeof value === 'string') return value.trim().length > 0;
  if (!value || typeof value !== 'object') return false;
  const entry = value as Exclude<OwnedBatchMotor, string>;
  return typeof entry.motorId === 'string' && entry.motorId.trim().length > 0
    && (entry.delay === 'plugged' || (Number.isFinite(entry.delay) && entry.delay >= 0 && entry.delay < 90));
}

export function loadBatchMyMotors(): OwnedBatchMotor[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(BATCH_MY_MOTORS_KEY) ?? '[]');
    if (!Array.isArray(value)) return [];
    const entries = value.filter(isOwnedEntry);
    const allVariants = new Set(entries.filter(entry => typeof entry === 'string'));
    return [...new Map(entries.filter(entry => typeof entry === 'string' || !allVariants.has(entry.motorId))
      .map(entry => [ownedKey(entry), entry])).values()];
  } catch { return []; }
}

export function saveBatchMyMotors(entries: readonly OwnedBatchMotor[]): boolean {
  try {
    localStorage.setItem(BATCH_MY_MOTORS_KEY, JSON.stringify(entries));
    return true;
  } catch { return false; }
}

export function ownsBatchMotor(entries: readonly OwnedBatchMotor[], candidate: BatchCandidate): boolean {
  const key = batchCandidateKey(candidate);
  return entries.some(entry => entry === candidate.motorId || ownedKey(entry) === key);
}

export function toggleBatchMotor(entries: readonly OwnedBatchMotor[], candidate: BatchCandidate): OwnedBatchMotor[] {
  const key = batchCandidateKey(candidate);
  const variant = (m: BatchCandidate): OwnedBatchMotor => m.batchDelay === undefined ? m.motorId
    : { motorId: m.motorId, delay: m.batchDelay === Infinity ? 'plugged' : m.batchDelay };
  if (candidate.batchDelay !== undefined && entries.includes(candidate.motorId)) {
    const rest = entries.filter(entry => ownedBatchMotorId(entry) !== candidate.motorId);
    return [...rest, ...expandBatchCandidates([{ ...candidate, batchDelay: undefined }])
      .filter(m => batchCandidateKey(m) !== key).map(variant)];
  }
  return ownsBatchMotor(entries, candidate) ? entries.filter(entry => ownedKey(entry) !== key) : [...entries, variant(candidate)];
}

/** Owned motors ignore catalogue filters, but must fit every target's bore and length. */
export function batchMyCandidates(entries: readonly OwnedBatchMotor[], motors: MotorDbEntry[], targets: readonly BatchMountOption[], units: UnitSelection) {
  const byId = new Map(motors.map(m => [m.motorId, m]));
  const names = batchMotorNames(motors);
  const candidates: BatchCandidate[] = [];
  const excluded: string[] = [];
  const unavailable = new Set<string>();
  for (const entry of entries) {
    const id = ownedBatchMotorId(entry);
    if (unavailable.has(id)) continue;
    const m = byId.get(id);
    if (!m) {
      excluded.push(`${noteText(id)}: unavailable in the catalogue or imported EX library`);
      unavailable.add(id);
      continue;
    }
    const wide = targets.find(t => !t.boreAssumed && !fitsMount(t.diameterMm, m));
    const long = targets.find(t => t.maxMotorLengthM !== null && m.length / 1000 > t.maxMotorLengthM + 1e-9);
    if (wide || long) unavailable.add(id);
    if (wide) excluded.push(`${noteText(names.get(id)!)}: too wide for ${noteText(wide.label)} (${noticeQuantity('motorDimensions', wide.diameterMm / 1000, units, { against: m.diameter / 1000 })} bore)`);
    else if (long) excluded.push(`${noteText(names.get(id)!)}: too long for ${noteText(long.label)} (max ${noticeQuantity('motorDimensions', long.maxMotorLengthM!, units, { against: m.length / 1000 })})`);
    else {
      const variants = expandBatchCandidates([m]);
      if (typeof entry === 'string') candidates.push(...variants);
      else {
        const variant = variants.find(candidate => batchCandidateKey(candidate) === ownedKey(entry));
        if (variant) candidates.push(variant);
        else excluded.push(`${noteText(names.get(id)!)}: the saved ${entry.delay === 'plugged' ? 'plugged' : `${entry.delay} s`} variant is unavailable`);
      }
    }
  }
  return { candidates: expandBatchCandidates(sortMotors(candidates, 'totImpulseNs', -1)), excluded };
}
