import { lookupTable } from '../services/xmlUtil.js';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MutableRefObject } from 'react';
import type { RocketTree } from '@online-openrocket/engine';
import { exNozzleEntry, nozzleForMotorId, type NozzleEntry } from '../services/nozzleDb.js';
import {
  equivalentExitDiameterM, followNozzle, installedStageMotorKey, installedStageMotors, mountedNozzleExit, motorNozzleKey,
  stageMotorIdentity, stageMotorKey, type StageMotors,
} from '../services/nozzleFollow.js';
import { numOrNull } from '../tree/nodeNum.js';
import { applyStageNozzles, findNode } from '../tree/treeModel.js';
import { exMotorRevision, getExMotor, subscribeExMotors } from '../services/exMotors.js';
import { noteField } from '../services/noteField.js';

/**
 * THE NOZZLE EXIT DIAMETER FOLLOWS THE MOTOR (Eric, 2026-09-13).
 * B-9 (2026-11-19): clear a previous motor's typed value to automatic. The
 * flight resolver uses published exits without writing them into the design.
 *
 * Two reports, one cause: the field was treated as a property of the ROCKET
 * when it is a property of the MOTOR. Unloading a motor left its exit
 * diameter behind ("there is no motor loaded, how can there be an exit
 * diameter?"), and loading a motor whose published exit disagreed raised a
 * warning the user had to notice and click, "which could cause a very big
 * issue if they load a motor with a very disparate exit diameter from the
 * previous motor but fail to see the warning and fly it on the old motor's
 * exit diameter."
 *
 * WHY THE DECISION IS HERE AND NOT IN NozzleField. The rule is "when the
 * motors CHANGE", and only App can tell a motor change from a file being
 * opened — a `.ork` or RASAero file arrives with a nozzle AND the motor it
 * was typed for, and replacing that on load would throw away the very case
 * the do-not-overwrite rule was written for. So this keeps a per-stage record
 * of the loadout it last saw: a stage not in it yet is SEEDED and left alone
 * (that is an open, a session restored at load, a new design), and only a stage
 * whose loadout has changed under a record is acted on. A state coming back
 * off the undo stack brings its own record with it (`restoring`, below).
 *
 * A stage id cannot collide across two opens — ids are minted `c<N>` from a
 * counter that only ever increases within a page load — so a newly opened
 * design is always seeded, never mistaken for an edit of the last one.
 *
 * Moved out of App.tsx in the 2026-09-22 audit so it can be driven by a test.
 */

/** What a stage's nozzle was cleared from, for the field's note. */
export interface NozzleCleared { previousLabel: string; previousM: number }

/** One stage's loadout as the follow bookkeeping records it. */
interface Seen { key: string; label: string; installed: string }

const loadoutLabel = (motors: StageMotors['motors']): string => motors.map(m => {
  const name = noteField(m.label).trim();
  return name && m.count > 1 ? `${m.count} × ${name}` : name;
}).filter(Boolean).join(' + ');

/** A resolved value belongs only to the source key it was read from. */
interface ResolvedNozzle { key: string; entry: Pick<NozzleEntry, 'exitDiameterM'> | null }

/** The published-exit lookup; injectable so a test can hold it open. */
export type NozzleLookup = (motorId: string | undefined) => Promise<Pick<NozzleEntry, 'exitDiameterM'> | null>;

export function useNozzleFollow(opts: {
  /** `stageMotors(tree, assigned)` — the trigger: this fires on a new loadout. */
  loadout: StageMotors[];
  /** The history hook's latest-tree mirror and its no-undo-step writer. */
  treeRef: MutableRefObject<RocketTree>;
  writeTree: (next: RocketTree) => void;
  lookup?: NozzleLookup;
}): {
  /** Per stage id: the nozzle this cleared, and whose it was. */
  cleared: Record<string, NozzleCleared>;
  /** The current loadout still carries a nozzle decided for older motors. */
  pending: boolean;
  /** Stages whose positive manual exit belongs to the previous loadout. */
  pendingExitClears: Record<string, null> | undefined;
  /**
   * Record these stages' loadouts as already SEEN — called before writing a
   * change that brings its own nozzle, so the change is not taken for a motor
   * swap. See `seed` below.
   */
  seed: (stages: readonly StageMotors[]) => void;
  /** Save ownership when the history takes a snapshot, including root-only edits. */
  stampHistoryTree: (t: RocketTree) => void;
  /**
   * Call with a tree coming BACK off the undo / redo stack, before it is
   * written — App's `onRestore`. See `restoring` below.
   */
  restoring: (t: RocketTree) => void;
  /** Bind a committed field edit to the installed motors, even during lookup. */
  recordManualExit: (stageId: string, next: RocketTree) => void;
} {
  const { loadout, treeRef, writeTree, lookup = nozzleForMotorId } = opts;
  const libraryRevision = useSyncExternalStore(subscribeExMotors, exMotorRevision);
  const seen = useRef(new Map<string, Seen>());
  // Remember resolved exits across library deletion, which leaves the motor
  // mounted (audit 2026-10-11, S3c-2 follow-up). Re-imports still replace them.
  const nozzleKeys = useRef(new Map<string, string>());
  // Keep tracking nozzle ownership for undo, but only read the EX library when
  // the key inputs change (audit 2026-10-11, S3c-2 integration).
  const loadoutKey = JSON.stringify(loadout.map(s => [s.stageId, s.motors.map(stageMotorIdentity), s.unlitMotors?.map(stageMotorIdentity)]));
  const { motorKeys, currentKeys, installedKeys } = useMemo(() => {
    const motorKeys = new Map<string, string>();
    for (const s of loadout) for (const m of s.motors) {
      if (m.exDefinitionKey !== undefined) continue;
      if (!motorKeys.has(m.motorId)) motorKeys.set(m.motorId, motorNozzleKey(m.motorId, nozzleKeys.current.get(m.motorId)));
    }
    return {
      motorKeys,
      currentKeys: new Map(loadout.map(s => [s.stageId, stageMotorKey(s, motorKeys)])),
      // Typed exits cover every installed motor, lit or not, so this key
      // ignores ignition: switching a motor between Never and a firing event
      // is not a motor change. The automatic lookup key above still follows
      // only firing motors and their published exits.
      installedKeys: new Map(loadout.map(s => [s.stageId, installedStageMotorKey(s)])),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadoutKey covers every key input; libraryRevision invalidates external EX data
  }, [loadoutKey, libraryRevision]);
  // Undo can need the VALUE again after deletion, not just its comparison key
  // (audit 2026-10-11, S3c-2 follow-up 2). Null records a replacement with no exit.
  const nozzleValues = useRef(new Map<string, ResolvedNozzle>());
  /**
   * Per stage, the loadout the nozzle IN THE TREE was decided for. The same as
   * `seen` except while a lookup is pending, when the tree still carries the
   * previous loadout's nozzle. Replaced, never mutated, so the stamps below can
   * share one copy between every tree that carried it.
   */
  const decided = useRef<ReadonlyMap<string, Seen>>(new Map());
  /**
   * Every tree this has seen live → `decided` as it stood while that tree was
   * the live one: what each of its stages' nozzles belongs to. The undo stack
   * keeps the trees themselves, so a restored tree finds its own stamp here.
   * Weak, so a tree dropped off the stack takes its stamp with it.
   */
  const stamps = useRef(new WeakMap<RocketTree, ReadonlyMap<string, Seen>>());
  const [cleared, setCleared] = useState<Record<string, NozzleCleared>>(() => lookupTable({}));
  const [, refreshDecision] = useState(0);
  const [restoreRevision, refreshRestore] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    // Capture the exit-aware keys before awaiting: a later same-id import
    // must supersede this lookup's old answer (audit 2026-10-11, S3c-2).
    for (const [id, key] of motorKeys) nozzleKeys.current.set(id, key);
    const keys = currentKeys;
    void (async () => {
      const acted = loadout.filter((s) => {
        const was = seen.current.get(s.stageId);
        return was !== undefined && (was.key !== keys.get(s.stageId) || was.installed !== installedKeys.get(s.stageId));
      });
      // Record what we have seen BEFORE any await, so a second render landing
      // mid-lookup cannot act on the same change twice.
      const previous = new Map(seen.current);
      for (const s of loadout) {
        seen.current.set(s.stageId, {
          key: keys.get(s.stageId)!,
          label: loadoutLabel(installedStageMotors(s)),
          installed: installedKeys.get(s.stageId)!,
        });
      }
      // Stages the tree no longer has: drop them, or a deleted-then-recreated
      // id would inherit a loadout it never had.
      for (const id of [...seen.current.keys()]) {
        if (!loadout.some((s) => s.stageId === id)) seen.current.delete(id);
      }
      // A stage seen for the first time carries a nozzle decided for what is
      // loaded now (the file's own, the new design's); a stage that has gone,
      // goes. An ACTED stage keeps its old record until its decision lands.
      const firstSight = loadout.filter((s) => !previous.has(s.stageId));
      const gone = [...decided.current.keys()].filter((id) => !seen.current.has(id));
      for (const s of firstSight) for (const m of s.motors) {
        if (m.exDefinitionKey !== undefined) continue;
        const ex = getExMotor(m.motorId);
        if (ex) nozzleValues.current.set(m.motorId, {
          key: motorKeys.get(m.motorId)!,
          entry: exNozzleEntry(ex),
        });
      }
      const forgottenNotes = [...gone, ...loadout.filter(s => {
        const node = findNode(treeRef.current, s.stageId);
        const was = decided.current.get(s.stageId);
        return was?.key === keys.get(s.stageId) && was?.installed === installedKeys.get(s.stageId)
          && node !== null && numOrNull(node, 'nozzleExitDiameter') !== null;
      }).map(s => s.stageId)];
      if (forgottenNotes.length) setCleared(prev => {
        if (!forgottenNotes.some(id => Object.hasOwn(prev, id))) return prev;
        const next = lookupTable({ ...prev });
        for (const id of forgottenNotes) delete next[id];
        return next;
      });
      if (firstSight.length > 0 || gone.length > 0) {
        const next = new Map(decided.current);
        for (const s of firstSight) next.set(s.stageId, seen.current.get(s.stageId)!);
        for (const id of gone) next.delete(id);
        decided.current = next;
      }
      stamps.current.set(treeRef.current, decided.current);
      if (acted.length === 0) return;

      // A LOOK-UP THAT FAILS IS AN UNKNOWN FIGURE (audit 2026-09-30). The
      // nozzles.json chunk can fail to load — offline before the service worker
      // cached it, or in a tab older than the deploy that replaced it — and the
      // record above already holds the new loadout, so a rejection here dropped
      // the decision with nothing left to make it again: the new motor flew the
      // previous motor's exit, unannounced, until the motors changed once more.
      // Unknown is what the rule clears, with the note saying whose the number
      // was; NozzleField says the data could not be loaded and offers a reload,
      // and a look-up after it resolves the flight's published exit. In
      // Chrome nothing short of that reload does: the browser keeps a failed
      // chunk for the life of the page (nozzleDb.ts).
      const looked: { s: StageMotors; entries: (Pick<NozzleEntry, 'exitDiameterM'> | null)[] }[] = [];
      for (const s of acted) {
        looked.push({ s, entries: await Promise.all(s.motors.map((m) => {
          const stated = mountedNozzleExit(m, () => undefined);
          if (stated !== undefined) return Promise.resolve({ exitDiameterM: stated });
          if (m.exNozzle !== undefined) return Promise.resolve(m.exNozzle);
          if (lookup === nozzleForMotorId && m.motorId.startsWith('ex:') && !getExMotor(m.motorId)) {
            const cached = nozzleValues.current.get(m.motorId);
            return Promise.resolve(cached && cached.key === motorKeys.get(m.motorId) ? cached.entry : null);
          }
          return lookup(m.motorId).catch(() => null);
        })) });
      }
      if (!mounted.current) return;

      // EACH STAGE'S DECISION IS STILL ITS OWN after the await (audit
      // 2026-09-22). This used to be one flag for the whole run, cleared
      // whenever the effect re-ran — and it re-runs on ANY new loadout array,
      // which a rename or a keystroke anywhere produces, while the record above
      // had already been written. The decision was dropped with nothing left to
      // make it again, and the new motor flew the previous motor's exit. Now a
      // stage is decided here unless a NEWER loadout has been recorded for it
      // since, in which case that run decides it.
      const updates: Record<string, number | null> = lookupTable({});
      const clearedNow: Record<string, NozzleCleared> = lookupTable({});
      const forgotten: string[] = [];
      const nowDecided = new Map(decided.current);
      for (const { s, entries } of looked) {
        const current = seen.current.get(s.stageId);
        if (!current || current.key !== keys.get(s.stageId) || current.installed !== installedKeys.get(s.stageId)) continue;
        // Only current answers may replace the cache, including an absent exit.
        s.motors.forEach((m, i) => {
          if (m.statedNozzleExitM !== undefined || m.exDefinitionKey !== undefined) return;
          nozzleValues.current.set(m.motorId, { key: motorKeys.get(m.motorId)!, entry: entries[i] ?? null });
        });
        // "The motors before" is what the nozzle IN THE TREE was decided for —
        // `decided`, NOT `previous` (audit 2026-09-30). While an earlier
        // look-up was pending, `previous` names a loadout that never got a
        // decision: pick K then L before K's look-up lands, and L's run took K
        // for the motor before, so a value typed with NO motor loaded (the case
        // `hadMotorsBefore` protects) was overwritten, and a cleared note named
        // K for an exit that was J's. Read now, after the await, because a seed
        // or a restore may have decided this stage meanwhile: a configuration
        // switch onto this very loadout has written the nozzle it states, and
        // there is no change left to act on.
        const was = decided.current.get(s.stageId);
        if (was?.key === current.key && was.installed === current.installed) continue;
        nowDecided.set(s.stageId, current);
        // The stage as it stands NOW, not when the lookup started.
        const node = findNode(treeRef.current, s.stageId);
        const currentValueM = node ? numOrNull(node, 'nozzleExitDiameter') : null;
        const publishedM = equivalentExitDiameterM(s.motors.map((m, i) => ({
          count: m.count,
          exitDiameterM: entries[i]?.exitDiameterM ?? null,
        })));
        // Ignition and library-only changes affect automatic lookup data. A
        // typed total belongs to every installed motor, including unlit ones.
        if (was?.installed === current.installed) {
          if (currentValueM === null && publishedM !== null) forgotten.push(s.stageId);
          continue;
        }
        const act = followNozzle({
          hadMotorsBefore: !!was?.installed,
          previousLabel: was?.label ?? '',
          currentValueM,
          publishedM,
        });
        if (act.kind === 'automatic') { updates[s.stageId] = null; forgotten.push(s.stageId); }
        else if (act.kind === 'clear') {
          updates[s.stageId] = null; // unknown: automatic, not explicit OFF
          clearedNow[s.stageId] = { previousLabel: act.previousLabel, previousM: act.previousM };
        } else forgotten.push(s.stageId);
      }
      // `writeTree`, NOT `setTree`: this is a consequence of a motor change,
      // and motors do not live in the tree, so they are not on the undo stack.
      // Pushing an undo entry here would make this write the first thing Ctrl+Z
      // takes back, putting the PREVIOUS motor's exit diameter under the motor
      // that is actually loaded. It is not the only way back there: every state
      // already on the stack was recorded under the previous motor too, which
      // is what `restoring` below is for.
      decided.current = nowDecided;
      if (Object.keys(updates).length > 0) writeTree(applyStageNozzles(treeRef.current, updates));
      stamps.current.set(treeRef.current, decided.current);
      if (Object.keys(clearedNow).length > 0 || forgotten.length > 0) {
        setCleared((prev) => {
          const next = lookupTable({ ...prev, ...clearedNow });
          for (const id of forgotten) delete next[id];
          return next;
        });
      }
      refreshDecision((n) => n + 1);
    })();
    // `treeRef`, `writeTree` and `lookup` are stable; the loadout is the trigger.
  }, [loadout, treeRef, writeTree, lookup, motorKeys, currentKeys, installedKeys, restoreRevision]);
  const recordManualExit = useCallback((stageId: string, next: RocketTree) => {
    const current = seen.current.get(stageId);
    const was = decided.current.get(stageId);
    if (current && (was?.key !== current.key || was.installed !== current.installed)) {
      const decisions = new Map(decided.current);
      decisions.set(stageId, current);
      decided.current = decisions;
      stamps.current.set(next, decisions);
      refreshDecision(n => n + 1);
    }
    setCleared(prev => {
      if (!Object.hasOwn(prev, stageId)) return prev;
      const remaining = lookupTable({ ...prev });
      delete remaining[stageId];
      return remaining;
    });
  }, []);
  /**
   * A CONFIGURATION SWITCH IS NOT A MOTOR CHANGE (audit 2026-09-22). A RASAero
   * simulation states the nozzle of the motor it flies, and the switch writes
   * that nozzle with those motors — but the record above had never seen the new
   * loadout, so it acted on the switch as a swap and replaced or cleared the
   * very nozzle the configuration states. Measured by the audit on
   * `ThreeCarbYen-2018.CDX1`: switching to sim-2 deleted its stated 25.40 mm
   * exit under a false note ("was for M745-P"), and Save then dropped it. The
   * switch seeds the stages whose nozzle it states, BEFORE its state writes, so
   * the effect finds nothing changed there.
   */
  const seed = useCallback((stages: readonly StageMotors[]) => {
    const next = new Map(decided.current);
    for (const s of stages) {
      for (const m of s.motors) {
        if (m.exDefinitionKey !== undefined) continue;
        const key = motorNozzleKey(m.motorId, nozzleKeys.current.get(m.motorId));
        nozzleKeys.current.set(m.motorId, key);
        const ex = getExMotor(m.motorId);
        // Seeding can follow an inactive re-import: refresh the source/value pair
        // without writing the configuration's nozzle (audit 2026-10-11, S3c-2 follow-up 3).
        if (ex) nozzleValues.current.set(m.motorId, {
          key,
          entry: exNozzleEntry(ex),
        });
      }
      // The new build may refuse a motor. Seed from its first effective
      // loadout, after build refusals and layered ignitions have resolved.
      seen.current.delete(s.stageId);
      next.delete(s.stageId);
    }
    decided.current = next;
    setCleared(prev => {
      if (!stages.some(s => Object.hasOwn(prev, s.stageId))) return prev;
      const next = lookupTable({ ...prev });
      for (const s of stages) delete next[s.stageId];
      return next;
    });
  }, []);
  const stampHistoryTree = useCallback((t: RocketTree) => {
    // Dec21:S7e-b1: a tree can reach history without changing the loadout or
    // even rendering. Keep any decision already recorded for this snapshot.
    if (!stamps.current.has(t)) stamps.current.set(t, decided.current);
  }, []);
  /**
   * UNDO AFTER A MOTOR CHANGE (audit 2026-09-22, from review). The undo stack
   * holds the tree alone, and the nozzle is the one field in it that follows
   * the motor — so every state recorded before a motor change carries the
   * previous motor's exit. Ctrl+Z on any earlier edit (a rename) put it back
   * under the motor loaded now, and the effect never corrected it because the
   * loadout had not changed: the review restored J1's 12 mm under K1, the state
   * Eric's rule exists to prevent. (An Open and a configuration switch start
   * the history over instead; this is the path neither of those covers.)
   *
   * So a restored tree brings back the record of what ITS nozzles were decided
   * for, from its stamp. Where that is not what is loaded now, the effect sees
   * a motor change from it — the same one the user made — and makes the same
   * decision on the restored state: clear to automatic, with a note when the
   * new exit is unknown. Where it IS what is loaded now
   * (undoing a nozzle typed for this motor, or a deleted mount coming back
   * with its motor), nothing changes and the restored value stands.
   */
  const restoring = useCallback((t: RocketTree) => {
    const was = stamps.current.get(t);
    if (was === undefined) return;
    const next = new Map(decided.current);
    for (const [id, v] of was) {
      seen.current.set(id, v);
      next.set(id, v);
    }
    decided.current = next;
    // Undoing a same-value entry changes ownership without changing the loadout.
    refreshRestore(n => n + 1);
  }, []);
  let pending = false;
  let pendingExitClears: Record<string, null> | undefined;
  for (const s of loadout) {
    const was = decided.current.get(s.stageId);
    if (!was) continue;
    const installedChanged = was.installed !== installedKeys.get(s.stageId);
    pending ||= installedChanged || was.key !== currentKeys.get(s.stageId);
    if (installedChanged && was.installed) {
      const node = findNode(treeRef.current, s.stageId);
      if (node && followNozzle({ hadMotorsBefore: true, previousLabel: was.label,
        currentValueM: numOrNull(node, 'nozzleExitDiameter'), publishedM: null }).kind === 'clear') {
        pendingExitClears ??= lookupTable({});
        pendingExitClears[s.stageId] = null;
      }
    }
  }
  return { cleared, pending, pendingExitClears, seed, stampHistoryTree, restoring, recordManualExit };
}
