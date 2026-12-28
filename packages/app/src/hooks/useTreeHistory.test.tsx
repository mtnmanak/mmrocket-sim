// @vitest-environment happy-dom
import { act } from 'react-dom/test-utils';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RocketTree } from '@online-openrocket/engine';
import { addChild, findNode, removeNode, updateNode } from '../tree/treeModel.js';
import { chargePlan } from '../tree/deploymentCharges.js';
import { FirstRunTour } from '../components/FirstRunTour.js';
import { Modal } from '../components/Modal.js';
import {
  HISTORY_CAP, HISTORY_COALESCE_MS, useTreeHistory, type TreeHistory, type TreeHistoryOptions,
} from './useTreeHistory.js';

/**
 * The design tree's undo / redo history, extracted from App.tsx in the
 * 2026-09-22 audit (extraction #4). It carried four past bugs fixed by hand in
 * its comments — StrictMode double pops, coalescing across an undo, redo merging
 * with the next edit, a stale redo future — and not one test. Each is pinned
 * here, and so are the two things the audit added: `reset` (an Open and a
 * configuration switch start the history over) and the dialog gate on the key
 * binding.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = (name: string): RocketTree => ({ name, components: [] });

it('RECOVERY-CHARGES-1 keeps charge names and links in the same tree history step as their device', () => {
  const starting: RocketTree = { components: [{ type: 'stage', id: 'stage', children: [
    { type: 'parachute', id: 'chute', name: 'Main' },
    { type: 'masscomponent', id: 'charge', name: 'Stale', massComponentType: 'deploymentcharge',
      chargeFor: 'chute', chargeRole: 'primary' },
  ] }] };
  const h = renderHistory(starting);
  const name = () => findNode(h.current.tree, 'charge')?.name;
  expect(name()).toBe('Main, primary charge');
  act(() => h.current.commitStep(updateNode(h.current.tree, 'chute', { name: 'New main' })));
  expect(name()).toBe('New main, primary charge');
  act(() => h.current.undo());
  expect(name()).toBe('Main, primary charge');
  act(() => h.current.redo());
  expect(name()).toBe('New main, primary charge');
  act(() => h.current.commitStep(removeNode(h.current.tree, 'chute')));
  expect(chargePlan(h.current.tree).unassigned.map(n => n.id)).toEqual(['charge']);
  act(() => h.current.undo());
  expect(chargePlan(h.current.tree).byDevice.get('chute')?.primary?.id).toBe('charge');
  expect(name()).toBe('New main, primary charge');
  act(() => h.current.reset(updateNode(starting, 'chute', { name: 'Opened' })));
  expect(name()).toBe('Opened, primary charge');
});

let roots: Root[] = [];
let containers: HTMLElement[] = [];

function mount(el: React.ReactElement): Root {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(el));
  roots.push(root);
  containers.push(container);
  return root;
}

/** A minimal renderHook: the hook's latest return value, re-read after every act(). */
function renderHistory(initial: RocketTree, options?: TreeHistoryOptions): { current: TreeHistory } {
  const result = { current: undefined as unknown as TreeHistory };
  function Probe() {
    result.current = useTreeHistory(initial, options);
    return null;
  }
  mount(<Probe />);
  return result;
}

const key = (k: string, mods: { ctrl?: boolean; meta?: boolean; shift?: boolean } = { ctrl: true }, target?: EventTarget) => {
  const ev = new KeyboardEvent('keydown', {
    key: k, ctrlKey: mods.ctrl ?? false, metaKey: mods.meta ?? false, shiftKey: mods.shift ?? false,
    bubbles: true, cancelable: true,
  });
  act(() => { (target ?? window).dispatchEvent(ev); });
  return ev;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date('2026-09-22T12:00:00Z'));
});

afterEach(() => {
  for (const r of roots) act(() => r.unmount());
  for (const c of containers) c.remove();
  roots = [];
  containers = [];
  vi.useRealTimers();
});

/** An edit, then a pause long enough that the next one is its own step. */
const editApart = (h: { current: TreeHistory }, next: RocketTree) => {
  act(() => h.current.setTree(next));
  vi.advanceTimersByTime(HISTORY_COALESCE_MS + 1);
};

it.each([
  { key: ';', code: 'KeyZ', ctrlKey: true },
  { key: ';', code: 'KeyZ', ctrlKey: true, shiftKey: true },
  { key: '/', code: 'KeyY', ctrlKey: true },
  { key: 'z', code: 'KeyZ', ctrlKey: true, altKey: true },
  { key: 'Dead', code: 'KeyZ', ctrlKey: true, isComposing: true },
  { key: 'Process', code: 'KeyZ', ctrlKey: true, isComposing: true },
  { key: 'Unidentified', code: 'KeyY', ctrlKey: true, altKey: true },
])('leaves Alt-modified and composing shortcut events alone: %j', options => {
  const h = renderHistory(t('before'));
  editApart(h, t('after'));
  const event = new KeyboardEvent('keydown', { ...options, cancelable: true });
  act(() => { window.dispatchEvent(event); });
  expect(h.current.tree.name).toBe('after');
  expect(event.defaultPrevented).toBe(false);
});

it.each(['setTree', 'commitStep', 'writeTree', 'reset'] as const)(
  'S4a-1 refuses multiplied instance edits through %s without changing the tree or history', (writer) => {
    const initial: RocketTree = { components: [{ type: 'stage', name: 'Original' }] };
    const reason = vi.fn();
    const h = renderHistory(initial, { onRefuse: reason });
    let bad: RocketTree = { components: [{ type: 'bodytube' }] };
    for (let i = 0; i < 4; i++) bad = { components: [{ type: 'podset', instanceCount: 32, children: bad.components }] };
    act(() => h.current[writer](bad));
    expect(reason).toHaveBeenCalledWith(expect.stringMatching(/^That change was not applied: it would give the design .*expanded component instances.*10,000/));
    expect(h.current.tree).toBe(initial);
    expect(h.current.treeRef.current).toBe(initial);
    expect(h.current.canUndo).toBe(false);
    expect(h.current.canRedo).toBe(false);
  },
);

describe('useTreeHistory — selection', () => {
  const initial: RocketTree = {
    components: [{ type: 'stage', id: 'stage', children: [
      { type: 'nosecone', id: 'nose' },
      { type: 'bodytube', id: 'body', children: [{ type: 'freeformfinset', id: 'fins' }] },
    ] }],
  };

  it('uses the removed part\'s parent even if a different part was selected before adding', () => {
    const h = renderHistory(initial);
    act(() => h.current.setSelectedId('nose'));
    act(() => {
      h.current.setTree(addChild(initial, 'body', { type: 'masscomponent', id: 'added' }));
      h.current.setSelectedId('added');
    });
    act(() => h.current.undo());
    expect(h.current.selectedId).toBe('body');
    act(() => h.current.redo());
    expect(h.current.selectedId).toBe('added');
  });

  it('climbs past a parent removed by the same coalesced undo and restores the descendant on redo', () => {
    const h = renderHistory(initial);
    act(() => h.current.setTree(addChild(initial, 'body', { type: 'innertube', id: 'tube' })));
    act(() => {
      h.current.setTree(addChild(h.current.tree, 'tube', { type: 'masscomponent', id: 'mass' }));
      h.current.setSelectedId('mass');
    });
    key('z');
    expect(h.current.selectedId).toBe('body');
    key('y');
    expect(h.current.selectedId).toBe('mass');
  });

  it('repairs a descendant selection when redo removes its ancestor', () => {
    const h = renderHistory(initial);
    act(() => h.current.setSelectedId('fins'));
    act(() => {
      h.current.commitStep(removeNode(initial, 'body'));
      h.current.setSelectedId(null);
    });
    act(() => h.current.undo());
    expect(h.current.selectedId).toBe('fins');
    act(() => h.current.redo());
    expect(h.current.selectedId).toBe('stage');
  });

  it.each<[string | null, RocketTree]>([
    ['stage', initial],
    [null, { components: [] }],
  ])('repairs an already-missing id to %s without retaining a dangling selection', (expected, target) => {
    const h = renderHistory(target);
    act(() => h.current.setSelectedId('missing'));
    act(() => h.current.commitStep({ ...target, name: 'edited' }));
    act(() => h.current.undo());
    expect(h.current.selectedId).toBe(expected);
    act(() => h.current.setSelectedId('also-missing'));
    act(() => h.current.redo());
    expect(h.current.selectedId).toBe(expected);
  });

  it('falls back to a surviving stage when undo removes the selected top-level stage', () => {
    const h = renderHistory(initial);
    act(() => {
      h.current.commitStep({ components: [...initial.components, { type: 'stage', id: 'booster' }] });
      h.current.setSelectedId('booster');
    });
    act(() => h.current.undo());
    expect(h.current.selectedId).toBe('stage');
    act(() => h.current.redo());
    expect(h.current.selectedId).toBe('booster');
  });

  it('captures the latest selection across add, undo and redo in one React batch', () => {
    const h = renderHistory(initial);
    act(() => {
      h.current.setTree(addChild(initial, 'body', { type: 'masscomponent', id: 'added' }));
      h.current.setSelectedId('added');
      h.current.undo();
      h.current.redo();
      h.current.undo();
    });
    expect(h.current.selectedId).toBe('body');
    act(() => h.current.redo());
    expect(h.current.selectedId).toBe('added');
  });

  it('keeps a valid current selection on property undo, and selection alone makes no history', () => {
    const h = renderHistory(initial);
    act(() => h.current.setSelectedId('body'));
    expect(h.current.canUndo).toBe(false);
    act(() => h.current.setTree({ ...initial, name: 'renamed' }));
    act(() => h.current.setSelectedId('fins'));
    act(() => h.current.undo());
    expect(h.current.selectedId).toBe('fins');
    act(() => h.current.redo());
    expect(h.current.selectedId).toBe('fins');
  });
});

describe('useTreeHistory — steps', () => {
  it('keeps edits apart even when the system clock moves backwards', () => {
    const h = renderHistory(t('0'));
    act(() => h.current.setTree(t('a')));
    vi.advanceTimersByTime(HISTORY_COALESCE_MS + 1);
    vi.setSystemTime(new Date('2026-09-22T11:00:00Z'));
    act(() => h.current.setTree(t('b')));
    act(() => h.current.undo());
    expect(h.current.tree.name).toBe('a');
  });

  it('coalesces edits less than 800 ms apart into ONE undo step, and starts a new one after', () => {
    const h = renderHistory(t('0'));
    act(() => h.current.setTree(t('a')));
    vi.advanceTimersByTime(HISTORY_COALESCE_MS - 1);
    act(() => h.current.setTree(t('b')));
    vi.advanceTimersByTime(HISTORY_COALESCE_MS + 1);
    act(() => h.current.setTree(t('c')));
    act(() => h.current.undo());
    expect(h.current.tree.name).toBe('b');
    act(() => h.current.undo());
    // a and b were one drag: Ctrl+Z takes both back at once.
    expect(h.current.tree.name).toBe('0');
    expect(h.current.canUndo).toBe(false);
  });

  it(`keeps ${HISTORY_CAP} steps and drops the oldest first`, () => {
    const h = renderHistory(t('0'));
    for (let i = 1; i <= HISTORY_CAP + 10; i++) editApart(h, t(String(i)));
    let undos = 0;
    while (h.current.canUndo) { act(() => h.current.undo()); undos++; }
    expect(undos).toBe(HISTORY_CAP);
    // 60 edits, 50 kept: the earliest reachable state is the one after edit 10.
    expect(h.current.tree.name).toBe('10');
  });

  it('redo puts back what undo took, and a new edit forks the timeline', () => {
    const h = renderHistory(t('0'));
    editApart(h, t('a'));
    editApart(h, t('b'));
    act(() => h.current.undo());
    expect(h.current.tree.name).toBe('a');
    expect(h.current.canRedo).toBe(true);
    act(() => h.current.redo());
    expect(h.current.tree.name).toBe('b');
    act(() => h.current.undo());
    act(() => h.current.setTree(t('x')));
    // A stale future would teleport the design back to 'b' on Ctrl+Shift+Z.
    expect(h.current.canRedo).toBe(false);
    act(() => h.current.redo());
    expect(h.current.tree.name).toBe('x');
  });

  it('never coalesces ACROSS an undo (v0.031): an edit right after Ctrl+Z is its own step', () => {
    const h = renderHistory(t('0'));
    editApart(h, t('a'));
    act(() => h.current.setTree(t('b')));
    act(() => h.current.undo()); // back to 'a', well inside 800 ms of the edit
    act(() => h.current.setTree(t('c')));
    act(() => h.current.undo());
    // Without the clock reset the edit to 'c' joined the pre-undo step and 'a'
    // was unrecoverable.
    expect(h.current.tree.name).toBe('a');
  });

  it('redo resets the clock, so the next edit does not merge into the redone state', () => {
    const h = renderHistory(t('0'));
    editApart(h, t('a'));
    act(() => h.current.undo());
    act(() => h.current.redo());
    act(() => h.current.setTree(t('b')));
    act(() => h.current.undo());
    expect(h.current.tree.name).toBe('a');
  });

  it('commitStep is exactly one step, even straight after a keystroke', () => {
    const h = renderHistory(t('0'));
    act(() => h.current.setTree(t('typed')));
    act(() => h.current.commitStep(t('scaled')));
    act(() => h.current.setTree(t('after')));
    act(() => h.current.undo());
    expect(h.current.tree.name).toBe('scaled');
    act(() => h.current.undo());
    // Scale inside the keystroke's 800 ms window used to join its step.
    expect(h.current.tree.name).toBe('typed');
  });

  it('writeTree changes the design with no undo step and keeps the redo stack', () => {
    const h = renderHistory(t('0'));
    editApart(h, t('a'));
    act(() => h.current.undo());
    act(() => h.current.writeTree(t('consequence')));
    expect(h.current.canUndo).toBe(false);
    expect(h.current.canRedo).toBe(true);
  });

  it('runs onRestore on a tree coming back off either stack', () => {
    const onRestore = vi.fn((x: RocketTree) => ({ ...x, name: `${x.name}*` }));
    const first = t('0');
    const h = renderHistory(first, { onRestore });
    const second = t('a');
    editApart(h, second);
    act(() => h.current.undo());
    expect(h.current.tree.name).toBe('0*');
    act(() => h.current.redo());
    expect(h.current.tree.name).toBe('a*');
    expect(onRestore).toHaveBeenCalledTimes(2);
    // The very objects the stacks held: useNozzleFollow finds a restored tree's
    // stamp by identity.
    expect(onRestore.mock.calls[0]![0]).toBe(first);
    expect(onRestore.mock.calls[1]![0]).toBe(second);
  });

  it('treeRef is the LATEST tree: two writes in one tick compose', () => {
    const h = renderHistory(t('0'));
    act(() => {
      h.current.setTree({ ...h.current.treeRef.current, name: 'first' });
      // The second writer reads what the first wrote, not the render's tree.
      h.current.setTree({ ...h.current.treeRef.current, components: [{ type: 'bodytube' }] });
    });
    expect(h.current.tree.name).toBe('first');
    expect(h.current.tree.components).toHaveLength(1);
  });
});

describe('useTreeHistory — reset (audit 2026-09-22)', () => {
  /**
   * The stack holds the tree alone. Without a reset, Ctrl+Z after an Open put
   * the old rocket back under the new file's launch conditions, measured mass
   * and configurations, and Save wrote the hybrid.
   */
  it('reset(next) writes the new design and leaves nothing to undo or redo', () => {
    const h = renderHistory(t('old'));
    editApart(h, t('old-edited'));
    editApart(h, t('old-edited-2'));
    act(() => h.current.undo());
    act(() => h.current.reset(t('opened')));
    expect(h.current.tree.name).toBe('opened');
    expect(h.current.canUndo).toBe(false);
    expect(h.current.canRedo).toBe(false);
    act(() => h.current.undo());
    act(() => h.current.redo());
    expect(h.current.tree.name).toBe('opened');
  });

  it('reset() with no tree clears the stacks and keeps the design', () => {
    const h = renderHistory(t('0'));
    editApart(h, t('a'));
    act(() => h.current.reset());
    expect(h.current.tree.name).toBe('a');
    expect(h.current.canUndo).toBe(false);
  });

  it('the first edit after a reset is its own step, however soon it comes', () => {
    const h = renderHistory(t('0'));
    act(() => h.current.setTree(t('a')));
    act(() => h.current.reset(t('opened')));
    act(() => h.current.setTree(t('edit')));
    act(() => h.current.undo());
    expect(h.current.tree.name).toBe('opened');
  });
});

describe('useTreeHistory — the key binding', () => {
  it('Ctrl+Z undoes; Ctrl+Shift+Z, Ctrl+Y and Cmd+Shift+Z redo', () => {
    const h = renderHistory(t('0'));
    editApart(h, t('a'));
    expect(key('z').defaultPrevented).toBe(true);
    expect(h.current.tree.name).toBe('0');
    key('Z', { ctrl: true, shift: true });
    expect(h.current.tree.name).toBe('a');
    key('z', { meta: true });
    expect(h.current.tree.name).toBe('0');
    key('y');
    expect(h.current.tree.name).toBe('a');
    key('z', { meta: true });
    key('z', { meta: true, shift: true });
    expect(h.current.tree.name).toBe('a');
  });

  it('leaves text fields to their own native undo', () => {
    const h = renderHistory(t('0'));
    editApart(h, t('a'));
    const input = document.createElement('input');
    document.body.appendChild(input);
    const ev = key('z', { ctrl: true }, input);
    expect(ev.defaultPrevented).toBe(false);
    expect(h.current.tree.name).toBe('a');
    input.remove();
  });

  /**
   * Audit 2026-09-30: EVERY <input> was exempted, and a checkbox, a radio, a
   * range slider or a colour well has no undo of its own. Tick a checkbox in
   * the property panel — focus stays on it — and Ctrl+Z did nothing at all
   * (the header's Undo button still worked). Only a field the user TYPES into
   * keeps the key now; everything else undoes the design, as a <select>
   * always has: a choice in a list is not on the browser's undo stack either.
   */
  it.each(['checkbox', 'radio', 'range', 'color', 'button', 'select'])(
    'undoes and redoes the design from a focused %s, which has no undo of its own', (kind) => {
      const h = renderHistory(t('0'));
      editApart(h, t('a'));
      const el = kind === 'select' ? document.createElement('select') : document.createElement('input');
      if (el instanceof HTMLInputElement) el.type = kind;
      document.body.appendChild(el);
      expect(key('z', { ctrl: true }, el).defaultPrevented).toBe(true);
      expect(h.current.tree.name).toBe('0');
      key('y', { ctrl: true }, el);
      expect(h.current.tree.name).toBe('a');
      el.remove();
    });

  it.each(['text', 'number', 'search', 'email', 'url', 'tel', 'password', 'date', 'textarea', 'contenteditable'])(
    'leaves Ctrl+Z to a focused %s, for its own typing', (kind) => {
      const h = renderHistory(t('0'));
      editApart(h, t('a'));
      const el = kind === 'textarea' ? document.createElement('textarea')
        : kind === 'contenteditable' ? document.createElement('div') : document.createElement('input');
      if (el instanceof HTMLInputElement) el.type = kind;
      if (kind === 'contenteditable') el.contentEditable = 'true';
      document.body.appendChild(el);
      expect(key('z', { ctrl: true }, el).defaultPrevented).toBe(false);
      expect(h.current.tree.name).toBe('a');
      el.remove();
    });

  /**
   * Audit 2026-09-22. useDialog lets every key but Escape and Tab through, so
   * Ctrl+Z during a Batch sweep rebuilt the rocket the sweep was flying, and
   * behind the Save/Discard modal it undid the design unseen — which Save then
   * wrote. Uses the real Modal (and so the real useDialog stack).
   */
  it('does nothing while a dialog is open, and works again once it closes', () => {
    const h = renderHistory(t('0'));
    editApart(h, t('a'));
    const dialog = mount(<Modal label="Unsaved changes" onClose={() => {}}><button>Cancel</button></Modal>);
    const ev = key('z');
    expect(h.current.tree.name).toBe('a');
    expect(ev.defaultPrevented).toBe(false);
    key('y');
    expect(h.current.tree.name).toBe('a');
    act(() => dialog.unmount());
    key('z');
    expect(h.current.tree.name).toBe('0');
  });

  /**
   * From review (audit 2026-09-22). The gate first counted every useDialog
   * user, and the first-run tour is one — but the tour leaves the app usable
   * behind its card and opens by itself on a first visit, so a new visitor
   * editing around it found Ctrl+Z silently dead while the header's Undo still
   * worked. The real tour, mounted here.
   */
  it('keeps working while the first-run tour (not modal) is up', () => {
    const h = renderHistory(t('0'));
    editApart(h, t('a'));
    mount(<FirstRunTour onSetTab={() => {}} onClose={() => {}} />);
    // The tour moves focus into its card; the keys arrive from the page.
    const ev = key('z', { ctrl: true }, document.body);
    expect(ev.defaultPrevented).toBe(true);
    expect(h.current.tree.name).toBe('0');
    key('y', { ctrl: true }, document.body);
    expect(h.current.tree.name).toBe('a');
  });

  it('a modal opened over the tour still blocks it', () => {
    const h = renderHistory(t('0'));
    editApart(h, t('a'));
    mount(<FirstRunTour onSetTab={() => {}} onClose={() => {}} />);
    mount(<Modal label="Unsaved changes" onClose={() => {}}><button>Cancel</button></Modal>);
    key('z', { ctrl: true }, document.body);
    expect(h.current.tree.name).toBe('a');
  });

  it('refuses undo and redo, keys and buttons alike, while blocked()', () => {
    let busy = true;
    const h = renderHistory(t('0'), { blocked: () => busy });
    editApart(h, t('a'));
    key('z');
    act(() => h.current.undo());
    expect(h.current.tree.name).toBe('a');
    busy = false;
    act(() => h.current.undo());
    expect(h.current.tree.name).toBe('0');
    busy = true;
    act(() => h.current.redo());
    expect(h.current.tree.name).toBe('0');
  });
});

describe('S7d-4: layout-aware undo shortcuts', () => {
  it.each([
    ['я', 'KeyZ', 'н', 'KeyY'],
    ['z', 'KeyY', 'y', 'KeyZ'],
    ['\u0301', 'KeyZ', '\u0302', 'KeyY'],
    ['Dead', 'KeyZ', 'Unidentified', 'KeyY'],
  ])('undoes and redoes with %s/%s', (undoKey, undoCode, redoKey, redoCode) => {
    const h = renderHistory(t('before'));
    editApart(h, t('after'));
    const press = (key: string, code: string) => act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, code, ctrlKey: true, bubbles: true }));
    });
    press(undoKey, undoCode);
    expect(h.current.tree.name).toBe('before');
    press(redoKey, redoCode);
    expect(h.current.tree.name).toBe('after');
    press('w', 'KeyZ'); // AZERTY W must not become undo.
    expect(h.current.tree.name).toBe('after');
  });
});
