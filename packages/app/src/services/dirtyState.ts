import { withoutWarningAcks } from './warningAck.js';
import type { RocketTree } from '@online-openrocket/engine';
import type { LaunchConditions } from './launchConditions.js';
import type { FlightOverrides, MountMotor, SavedConfig } from '../model/design.js';
import type { OrkMotorRef } from './orkFile.js';
import { motorMounts } from '../tree/treeModel.js';
import { shortHash } from './simReport.js';

/**
 * "Has this design changed since it was last written to a file?"
 *
 * Reported 2026-09-01a: opening a design does not offer to save the current
 * one first, and the owner asked "unless I am missing something?". He is not.
 * The session autosave is a SINGLE localStorage slot: opening a file replaces
 * the working state and the next autosave overwrites the only persistent copy
 * of whatever was there. There is no second slot and no history, so unsaved
 * work is genuinely gone. Desktop OpenRocket and RockSim both guard this.
 *
 * The comparison is a fingerprint rather than a deep equality because the
 * thing being compared has to survive a reload: what is stored is a short
 * string in the session, not a whole second copy of the design.
 */

/**
 * Everything that belongs to "the design as the user would save it" — the same
 * tuple the autosave already assembles, so nothing can be in one and not the
 * other. `tree` carries the rocket's name, so a rename counts as a change.
 */
export interface DesignSnapshot {
  detachedOverrides?: FlightOverrides;
  tree: RocketTree;
  mountMotors: Record<string, MountMotor>;
  unmatchedRefs?: Record<string, OrkMotorRef>;
  launch: LaunchConditions;
  /** Legacy fingerprint input only; new snapshots store limits in the tree. */
  maxMotorLengthByStage?: Record<string, number | null>;
  savedConfigs: SavedConfig[];
  activeConfigId: string | null;
  measured: { massKg: number | null; cgM: number | null };
}

/**
 * JSON with every object's keys in sorted order.
 *
 * Plain `JSON.stringify` preserves INSERTION order, and the two ways a design
 * arrives build their Records in different orders: an import writes
 * `mountMotors` in file order, while editing writes them in click order. The
 * same design would then fingerprint differently depending on how it got here,
 * and the prompt would fire on a file the user had just saved.
 *
 * Infinity is mapped the way the session does it (a plugged motor's
 * `ejectionDelay` is Infinity, which JSON turns into null) so a plugged motor
 * and a genuinely absent delay cannot collide.
 *
 * Exported (v0.118) so `configSync.withActiveConfigSynced` can decide "is the
 * stored configuration already the working set?" with the SAME equality the
 * fingerprint uses — an unchanged configuration is then returned by identity
 * and fingerprints exactly as before.
 *
 * A key holding `undefined` is ABSENT, as it is to the JSON the session stores
 * (audit 2026-09-22). `updateNode` cannot delete a key, so every clear — a
 * panel field emptied, and since then every field a catalogue pick's row does
 * not carry — leaves one behind; hashed as null, a design saved after one read
 * as unsaved on every reload, where the key had quietly gone. `null` itself is
 * still a value.
 */
export function stableJson(value: unknown): string {
  type Token = { value: unknown; prefix?: string } | { text: string; close?: object };
  const pending: Token[] = [{ value }];
  const chunks: string[] = [];
  const ancestors = new WeakSet<object>();
  const numberArrays = new WeakMap<object, string>();
  while (pending.length) {
    const token = pending.pop()!;
    if ('text' in token) {
      chunks.push(token.text);
      if (token.close) ancestors.delete(token.close);
      continue;
    }
    const { value: current, prefix } = token;
    if (prefix) chunks.push(prefix);
    if (current === null || typeof current !== 'object') {
      // Native JSON collapses non-finite numbers to null.
      chunks.push(typeof current === 'number' && !Number.isFinite(current)
        ? JSON.stringify(String(current)) : JSON.stringify(current) ?? 'null');
      continue;
    }
    if (ancestors.has(current)) throw new TypeError('Cannot serialize a cyclic value');
    if (Array.isArray(current)) {
      let encoded = numberArrays.get(current);
      if (encoded === undefined && Object.keys(current).length === current.length
        && current.every((item: unknown, i: number) => Object.hasOwn(current, i) && typeof item === 'number')) {
        const numbers = current as number[];
        encoded = `[${numbers.map(n => JSON.stringify(Number.isFinite(n) ? n : String(n))).join(',')}]`;
        numberArrays.set(current, encoded);
      }
      if (encoded !== undefined) {
        chunks.push(encoded);
        continue;
      }
    }
    ancestors.add(current);
    if (Array.isArray(current)) {
      chunks.push('[');
      pending.push({ text: ']', close: current });
      for (let i = current.length - 1; i >= 0; i--) {
        // Match the empty slots produced by map(...).join(',').
        if (i in current) pending.push({ value: current[i], prefix: i === 0 ? '' : ',' });
        else if (i > 0) pending.push({ text: ',' });
      }
    } else {
      const obj = current as Record<string, unknown>;
      const keys = Object.keys(obj).filter(k => obj[k] !== undefined).sort();
      chunks.push('{');
      pending.push({ text: '}', close: current });
      for (let i = keys.length - 1; i >= 0; i--) {
        const key = keys[i]!;
        pending.push({ value: obj[key], prefix: `${i === 0 ? '' : ','}${JSON.stringify(key)}:` });
      }
    }
  }
  return chunks.join('');
}

function fingerprintOf(s: DesignSnapshot, withDetached: (d: NonNullable<DesignSnapshot['detachedOverrides']>) => boolean,
  refs: [string, OrkMotorRef][] = []): string {
  // This placement bookkeeping is not a user edit. Showing or dismissing a
  // check must not mark a saved file dirty or prevent the existing restore
  // migrations from matching its mark.
  const { legacyPositionCheck: _check, ...fileTree } = withoutWarningAcks(s.tree) as RocketTree & { legacyPositionCheck?: unknown };
  return shortHash(stableJson([
    fileTree,
    s.mountMotors,
    s.launch,
    s.maxMotorLengthByStage ?? {},
    s.savedConfigs,
    s.activeConfigId,
    s.measured,
    ...(s.detachedOverrides && withDetached(s.detachedOverrides) ? [s.detachedOverrides] : []),
    ...(refs.length ? [Object.fromEntries(refs)] : []),
  ]));
}

/** A short, stable mark for a design. Same design in, same string out. */
export function designFingerprint(s: DesignSnapshot): string {
  // Match the .ork writer's working-set eligibility. Removed mounts can
  // stay in the session for undo, and a loaded record wins on its mount.
  const refs = Object.entries(s.unmatchedRefs ?? {});
  const mounts = refs.length ? new Set(motorMounts(s.tree).map(m => m.id)) : undefined;
  return fingerprintOf(s, hasDetachedChoices,
    refs.filter(([id]) => mounts?.has(id) && !Object.hasOwn(s.mountMotors, id)));
}

const hasDetachedChoices = (d: NonNullable<DesignSnapshot['detachedOverrides']>) =>
  Object.values(d).some(map => Object.keys(map ?? {}).length > 0);

/** The v0.228 mark, which did not include working unresolved motor references. */
export function previousDesignFingerprint(s: DesignSnapshot): string {
  return fingerprintOf(s, hasDetachedChoices);
}

/**
 * The mark v0.185 took: the detached maps counted whenever the object had a
 * KEY, so a reset that left `{ deployments: {} }` hashed differently from
 * `{}`. Only the session restore reads it, to recognise a v0.185 save of an
 * unchanged design and re-take its mark under the current rule (review of
 * b9-int, finding 4) — never to compare a live design.
 */
export function legacyDesignFingerprint(s: DesignSnapshot): string {
  return fingerprintOf(s, d => Object.keys(d).length > 0);
}

/**
 * Is there work that a file on disk does not have?
 *
 * `savedMark` is the fingerprint as of the last real save (or the last import,
 * which is equally "what is on disk"). A NULL mark counts as DIRTY: a session
 * restored from a build that predates this field cannot prove it was saved,
 * and the safe reading of "I do not know" is to ask rather than to discard.
 * That matches the convention the session file already documents for an absent
 * version string.
 *
 * `flownSinceSave` is separate because flying does not change the design, and
 * the owner explicitly wants it to count: "detect if the user made any changes
 * (including flying a sim)". Both desktop OR and RockSim treat it that way.
 */
export function isDirty(
  current: string, savedMark: string | null | undefined, flownSinceSave: boolean,
): boolean {
  if (flownSinceSave) return true;
  if (savedMark === null || savedMark === undefined || savedMark === '') return true;
  return current !== savedMark;
}
