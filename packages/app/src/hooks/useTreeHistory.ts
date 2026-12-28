import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type MutableRefObject } from 'react';
import type { RocketTree } from '@online-openrocket/engine';
import { openModalCount } from '../components/useDialog.js';
import { ancestorsOf, findNode } from '../tree/treeModel.js';
import { nameDeploymentCharges } from '../tree/deploymentCharges.js';
import { refuseTooManyInstances, TOO_MANY_INSTANCES_ERROR_NAME } from '../tree/sanitize.js';

/**
 * THE DESIGN TREE AND ITS UNDO / REDO HISTORY (Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y
 * and the header buttons) — extracted from App.tsx in the 2026-09-22 audit
 * (extraction #4), where it was 160 lines of refs with no reset and no test.
 *
 * Undo has been here since v0.013 — 50 steps, every design-tree change,
 * gestures coalesced. v0.089 added the other half: a REDO stack, and disabled
 * states so the buttons stop being silent no-ops. (The owner's 2026-08-31b note
 * assumed neither existed; the response doc corrects the record with the
 * v0.013/v0.031/v0.033 provenance.)
 *
 * The tree can carry an immutable companion through capture/restore callbacks
 * (App uses this for configuration stage-mass snapshots when scaling). Motors,
 * the rest of the flight configurations, launch
 * conditions and the measured figures live outside it, so a history that
 * outlives the design it recorded restores an airframe under somebody else's
 * motors and conditions (audit 2026-09-22): Ctrl+Z after an Open put the old
 * rocket under the new file's launch conditions, measured mass and
 * configurations, and after a configuration switch it put the old
 * configuration's nozzle, separations and deployments under the new motors.
 * `reset` is what an Open and a configuration switch call, so the history
 * starts again from the design they put on screen.
 *
 * A motor change alone does NOT reset it, and one field in the tree follows the
 * motor all the same: the nozzle exit. Every state recorded before a motor
 * change carries the previous motor's exit, so App's `onRestore` hands each
 * restored tree to useNozzleFollow's `restoring`, which has the effect decide
 * that tree's nozzle again for the motors loaded now.
 */

/** Edits closer together than this are ONE undo step (a drag, a slider, keystrokes). */
export const HISTORY_COALESCE_MS = 800;
/** Undo steps kept; the oldest goes first. */
export const HISTORY_CAP = 50;

export interface TreeHistoryOptions<T = undefined> {
  /** A refused edit leaves the tree and history intact; App shows this reason. */
  onRefuse?: (reason: string) => void;
  /** Optional immutable data which must travel with each tree undo step. */
  captureCompanion?: () => T;
  restoreCompanion?: (value: T) => void;
  /**
   * Applied to a tree coming BACK off either stack before it is written — App's
   * nozzle re-decision and stated-launch-weight reconcile, which a restored tree
   * needs because motors are not on the stack (see useNozzleFollow's
   * `restoring` and App's `spendSpentMarks`). Handed the very object the stack
   * held. Read at call time, so a fresh closure every render is fine.
   */
  onRestore?: (t: RocketTree) => RocketTree;
  /**
   * True while stepping through history must not happen — App passes "a flight
   * holds this build's engine handle across an await". Undo rebuilds the engine,
   * and since the 2026-09-22 audit a handle held across a rebuild throws
   * `stale engine handle` where it used to address the next rocket silently.
   */
  blocked?: () => boolean;
}

export interface TreeHistory {
  /** ComponentTree's role="tree" element; scopes history focus restoration. */
  treeElementRef: MutableRefObject<HTMLDivElement | null>;
  /** Session-local UI selection; never part of the saved design tree. */
  selectedId: string | null;
  setSelectedId: (id: string | null) => void;
  /** The tree as last rendered. */
  tree: RocketTree;
  /**
   * The LATEST tree, not the last rendered one. Every writer below advances it
   * as it writes, so two handlers running in the SAME tick compose: the second
   * reads what the first wrote instead of the pre-batch snapshot React has not
   * re-rendered yet (2026-09-08, from review). `assignMotor` runs after an
   * awaited curve fetch (`MotorPicker.pick`), so two quick-picks on a two-stage
   * design can land in one flush, and building both writes from the render-time
   * `tree` discarded the first.
   */
  treeRef: MutableRefObject<RocketTree>;
  /** Write the tree WITHOUT an undo step — a consequence of something that is not on the stack. */
  writeTree: (next: RocketTree) => void;
  /** A user edit: one undo step, coalesced with edits less than {@link HISTORY_COALESCE_MS} apart. */
  setTree: (next: RocketTree) => void;
  /** A completed action such as Scale or a drop: one standalone undo step. */
  commitStep: (next: RocketTree) => void;
  /** Capture a live-edit gesture; the returned cancellation restores both stacks and its starting state. */
  checkpoint: () => () => void;
  undo: () => void;
  redo: () => void;
  /**
   * Forget both stacks — and, given a tree, write it as the start of the new
   * history. For an Open, a share link and a configuration switch.
   */
  reset: (next?: RocketTree) => void;
  canUndo: boolean;
  canRedo: boolean;
}

/**
 * The <input> types a user TYPES into, where Ctrl+Z and Ctrl+Y belong to the
 * browser's own text undo. Every other input — checkbox, radio, range slider,
 * colour well, file picker, button — has no undo of its own, so with one
 * focused the keys undo the design, as they do from a <select> (a choice in a
 * list is not on the browser's undo stack either). Exempting EVERY input left
 * Ctrl+Z dead after ticking a property-panel checkbox, which keeps focus
 * (audit 2026-09-30). The date family is here because it is typed into, and a
 * design undo mid-date would be the surprise; none is outside a modal today.
 */
const TYPED_INPUT_TYPES: ReadonlySet<string> = new Set([
  'text', 'search', 'url', 'tel', 'email', 'password', 'number',
  'date', 'time', 'datetime-local', 'month', 'week',
]);

/** Push onto an undo stack, dropping the oldest step past {@link HISTORY_CAP}. */
function pushCapped<T>(stack: T[], t: T): void {
  stack.push(t);
  if (stack.length > HISTORY_CAP) stack.shift();
}

export function useTreeHistory<T = undefined>(initial: RocketTree, options: TreeHistoryOptions<T> = {}): TreeHistory {
  const [tree, setTreeRaw] = useState<RocketTree>(() => nameDeploymentCharges(initial));
  const [selectedId, setSelectedIdRaw] = useState<string | null>(null);
  const selectionRef = useRef<string | null>(null);
  const treeElementRef = useRef<HTMLDivElement | null>(null);
  const restoreTreeFocus = useRef(false);
  useLayoutEffect(() => {
    if (!restoreTreeFocus.current) return;
    restoreTreeFocus.current = false;
    const box = treeElementRef.current;
    const active = document.activeElement;
    // Do not take focus if another action moved it outside before this commit.
    if (!box || (active && active !== document.body && !box.contains(active))) return;
    box.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]')?.focus();
  });
  const setSelectedId = useCallback((id: string | null) => {
    selectionRef.current = id;
    setSelectedIdRaw(id);
  }, []);
  // The stacks are REFS — they must not re-render the whole App on every push —
  // so a tiny version counter is bumped wherever they change, and THAT is what
  // the buttons' disabled state renders from.
  type Entry = { tree: RocketTree; selectedId: string | null; companion?: T };
  const history = useRef<Entry[]>([]);
  const future = useRef<Entry[]>([]);
  const lastEditAt = useRef<number | null>(null);
  const [, bumpHist] = useReducer((x: number) => x + 1, 0);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  /*
   * The mirror is read by the stack operations so they never run inside a state
   * updater. This matters more than it looks: main.tsx wraps the app in
   * `<StrictMode>`, and React deliberately double-invokes updater functions in
   * development to surface impurity. Mutating `history`/`future` inside one
   * therefore pops twice per Ctrl+Z under `npm run dev` — every other undo state
   * skipped, and duplicate redo entries. Production is unaffected, which is
   * exactly what makes it dangerous: the next tester bug reproduced locally
   * would look like a shipped defect. Refs are mutated out here; the updaters
   * take plain values and stay pure.
   */
  const treeRef = useRef(tree);
  treeRef.current = tree;
  const allowed = useCallback((next: RocketTree): boolean => {
    try { refuseTooManyInstances(next.components, 'edit'); return true; }
    catch (error) {
      if (!(error instanceof Error) || error.name !== TOO_MANY_INSTANCES_ERROR_NAME) throw error;
      optionsRef.current.onRefuse?.(error.message);
      return false;
    }
  }, []);
  /** setTreeRaw + the mirror, so no writer can leave the two disagreeing. */
  const writeTree = useCallback((next: RocketTree) => {
    if (!allowed(next)) return;
    // RECOVERY-CHARGES-1: a recovery rename and its charge names share one history entry.
    next = nameDeploymentCharges(next);
    treeRef.current = next;
    setTreeRaw(next);
  }, [allowed]);

  const capture = useCallback((): Entry => ({
    tree: treeRef.current, selectedId: selectionRef.current,
    companion: optionsRef.current.captureCompanion?.(),
  }), []);
  const restore = useCallback((entry: Entry) => {
    if (entry.companion !== undefined) optionsRef.current.restoreCompanion?.(entry.companion);
    const next = optionsRef.current.onRestore?.(entry.tree) ?? entry.tree;
    const previous = treeRef.current;
    const current = selectionRef.current;
    // A returning part regains its selection (Redo addition / Undo deletion).
    // Ordinary property undo keeps the user's current, still-valid selection.
    if (entry.selectedId && findNode(next, entry.selectedId) && !findNode(previous, entry.selectedId)) {
      setSelectedId(entry.selectedId);
    } else if (current && !findNode(next, current)) {
      // Coalesced edits can remove a whole subtree: climb to the first survivor.
      const parent = ancestorsOf(previous, current).find(n => n.id && findNode(next, n.id));
      setSelectedId(parent?.id ?? next.components.find(n => n.id)?.id ?? null);
    }
    // Capture BEFORE React removes rows/buttons. After commit the old focus
    // may already be on body, or still on a surviving but no longer selected row.
    restoreTreeFocus.current = selectionRef.current !== current
      && !!treeElementRef.current?.contains(document.activeElement);
    writeTree(next);
  }, [writeTree, setSelectedId]);

  const setTree = useCallback((next: RocketTree) => {
    if (!allowed(next)) return;
    // Coalesce rapid-fire edits (slider moves, keystrokes) into ONE undo step
    // — otherwise a 2 s slider drag floods the 50-entry buffer and Ctrl+Z
    // steps back a pixel at a time. (The 2D view's axial drag no longer needs
    // this: it previews locally and writes once, on release — useAxialDrag.)
    const now = performance.now();
    if (lastEditAt.current === null || now - lastEditAt.current > HISTORY_COALESCE_MS) pushCapped(history.current, capture());
    lastEditAt.current = now;
    // EVERY user edit forks the timeline, coalesced or not. Clearing the redo
    // stack only inside the push branch would leave a stale future that a
    // later Ctrl+Shift+Z teleports the design into.
    future.current = [];
    bumpHist();
    writeTree(next);
  }, [writeTree, capture, allowed]);
  const undo = useCallback(() => {
    if (optionsRef.current.blocked?.()) return;
    const prev = history.current.pop();
    if (!prev) return;
    future.current.push(capture());
    // Never coalesce ACROSS an undo: without this, an edit within 800 ms of
    // the last pre-undo edit skips the history push and the state the user
    // just restored becomes unrecoverable.
    lastEditAt.current = null;
    bumpHist();
    restore(prev);
  }, [capture, restore]);
  const redo = useCallback(() => {
    if (optionsRef.current.blocked?.()) return;
    const next = future.current.pop();
    if (!next) return;
    // Push UNCONDITIONALLY — bypassing the 800 ms coalesce test — and reset
    // the clock so the next real edit cannot merge into the redone state.
    // The same bug class the v0.031 no-coalesce-across-undo fix closed.
    pushCapped(history.current, capture());
    lastEditAt.current = null;
    bumpHist();
    restore(next);
  }, [capture, restore]);
  /**
   * `setTree`'s 800 ms coalescing window is right for typing and wrong for a
   * one-shot transform: press Scale within 800 ms of typing in a field and the
   * transform would silently join that keystroke's step, so Ctrl+Z would take
   * back both — or neither, depending on the timing. Pushes unconditionally and
   * resets the clock afterwards, the same shape as `redo` and for the same
   * reason.
   */
  const commitStep = useCallback((next: RocketTree) => {
    if (!allowed(next)) return;
    pushCapped(history.current, capture());
    future.current = [];
    lastEditAt.current = null;
    bumpHist();
    writeTree(next);
  }, [writeTree, capture, allowed]);
  const reset = useCallback((next?: RocketTree) => {
    if (next !== undefined && !allowed(next)) return;
    history.current = [];
    future.current = [];
    lastEditAt.current = null;
    bumpHist();
    if (next !== undefined) writeTree(next);
  }, [writeTree, allowed]);

  const checkpoint = useCallback(() => {
    const entry = capture();
    const past = [...history.current];
    const ahead = [...future.current];
    const editAt = lastEditAt.current;
    return () => {
      history.current = past;
      future.current = ahead;
      lastEditAt.current = editAt;
      restore(entry);
      bumpHist();
    };
  }, [capture, restore]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.isComposing) return;
      // Trust Latin layout letters (QWERTZ/AZERTY); physical keys are only
      // a fallback for other layouts, including combining marks.
      const key = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase()
        : /^(?:\p{L}\p{M}*|\p{M}+)$/u.test(e.key) || e.key === 'Dead' || e.key === 'Unidentified'
          ? e.code.replace(/^Key/, '').toLowerCase() : '';
      const z = key === 'z';
      const y = key === 'y';
      if (!(e.ctrlKey || e.metaKey) || !(z || y)) return;
      // Leave native text undo/redo alone while the user is typing.
      const t = e.target;
      if ((t instanceof HTMLInputElement && TYPED_INPUT_TYPES.has(t.type)) || t instanceof HTMLTextAreaElement
          || (t instanceof HTMLElement && t.isContentEditable)) {
        return;
      }
      // Not while a modal dialog is open (audit 2026-09-22). useDialog lets
      // every key but Escape and Tab through, so this used to undo the design
      // BEHIND the dialog: during a Batch sweep it rebuilt the rocket the sweep
      // was flying, and behind the Save/Discard modal it undid the design
      // unseen — and Save then wrote the undone design. The header buttons need
      // no gate: a modal's backdrop covers them. A NON-modal one (the first-run
      // tour) leaves both the design and those buttons usable, so it does not
      // count here, and Ctrl+Z works around it like the buttons do.
      if (openModalCount() > 0) return;
      e.preventDefault();
      // Shift decides BEFORE the z test: Ctrl+Shift+Z used to fall through
      // to undo, which was a misbinding, not a feature.
      if (y || (z && e.shiftKey)) redo();
      else undo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo]);

  return {
    treeElementRef,
    selectedId, setSelectedId,
    tree, treeRef, writeTree, setTree, commitStep, checkpoint, undo, redo, reset,
    canUndo: history.current.length > 0,
    canRedo: future.current.length > 0,
  };
}
