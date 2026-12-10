// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RocketTree } from '@online-openrocket/engine';
import { ComponentTree } from './ComponentTree.js';
import { addChild, makeNode, duplicateNode, moveNode, removeNode } from '../tree/treeModel.js';

/**
 * The component tree is the ONLY complete list of what a design contains. Two
 * things were mouse-only or unnamed in it, and both are pinned here.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let selected: string[];

const TREE = {
  name: 'Zephyr',
  components: [{
    id: 's1', type: 'stage', name: 'Sustainer',
    children: [
      { id: 'n1', type: 'nosecone', name: 'Nose', length: 0.1, aftRadius: 0.012 },
      { id: 'b1', type: 'bodytube', name: 'Airframe', length: 0.3, outerRadius: 0.012 },
    ],
  }],
} as unknown as RocketTree;

const show = (selectedId: string | null, visibility = false, hiddenIds?: Set<string>, onShowAll?: () => void) => act(() => root.render(
  <ComponentTree
    tree={TREE}
    selectedId={selectedId}
    onSelect={(id) => selected.push(id)}
    onMove={() => {}}
    onDelete={() => {}}
    onDuplicate={() => {}}
    onAdd={() => {}}
    onAddStage={() => {}}
    clipboard={null}
    onCopy={() => {}}
    onCut={() => {}}
    onPaste={() => {}}
    onToggleVisibility={visibility ? () => {} : undefined}
    hiddenIds={hiddenIds}
    onShowAll={onShowAll}
  />,
));

beforeEach(() => {
  selected = [];
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const rootRow = () => host.querySelector('.tree-row-root') as HTMLElement;

it('W4-r24 returns Show all focus to the selected component', () => {
  const draw = (hidden: Set<string>) => show('n1', true, hidden, () => draw(new Set()));
  draw(new Set(['n1']));
  const showAll = [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all')!;
  showAll.focus();
  act(() => showAll.click());
  expect(showAll.disabled).toBe(true);
  expect(document.activeElement).toBe(host.querySelector('[role="treeitem"][tabindex="0"]'));
});

it('W4-r44 returns Show all focus to the rocket row when no component is selected', () => {
  const draw = (hidden: Set<string>) => show(null, true, hidden, () => draw(new Set()));
  draw(new Set(['n1']));
  const showAll = [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all')!;
  showAll.focus();
  act(() => showAll.click());
  expect(showAll.disabled).toBe(true);
  expect(document.activeElement).toBe(rootRow());
});

it.each(['', '   '])('J4 r4 names blank tree rows and add targets (%j)', name => {
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', name, children: [
    { type: 'parallelstage', id: 'p', name, children: [{ type: 'bodytube', id: 'b', name }] },
  ] }, { type: 'stage', id: 's2' }] };
  const draw = (selectedId: string) => act(() => root.render(<ComponentTree tree={tree} selectedId={selectedId}
    onSelect={() => {}} onMove={() => {}} onDelete={() => {}} onDuplicate={() => {}} onAdd={() => {}}
    onAddStage={() => {}} clipboard={tree.components[0]!.children![0]!} onCopy={() => {}} onCut={() => {}} onPaste={() => {}} />));
  draw('p');
  expect([...host.querySelectorAll('.tree-label')].map(el => el.textContent)).toContain('Booster (parallel stage)');
  expect(host.querySelector('[aria-label="Move Booster (parallel stage) up"]')).not.toBeNull();
  expect(host.querySelector('[aria-label="Delete Booster (parallel stage)"]')).not.toBeNull();
  expect(host.textContent).toContain('Add to Booster (parallel stage)');
  expect(host.querySelector('.clipboard-status')?.textContent ?? host.textContent).toMatch(/Clipboard:.*Booster \(parallel stage\)/);
  draw('b');
  expect(host.querySelector('[title="Paste Booster (parallel stage) into Body tube"]')).not.toBeNull();
  expect(host.textContent).toContain('Add to Body tube');
  expect(host.textContent).toContain('Add to Booster (parallel stage)');
});

it('S3c-5 closes the add menu across selection changes', () => {
  show('n1');
  const add = () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Add to Nose'))!;
  act(() => add().click());
  expect(add().getAttribute('aria-expanded')).toBe('true');
  show('b1');
  show('n1');
  expect(add().getAttribute('aria-expanded')).toBe('false');
});

describe('the root "Rocket" row', () => {
  it('is a tab stop and activates on Enter and on Space', () => {
    // It was a bare onClick <div>: no tabIndex, no key handler, while every
    // other row went through clickable(). Selecting the root is how the
    // keyboard clears a component selection (App maps '' to none), so it was
    // mouse-only.
    show(null);
    expect(rootRow().tabIndex).toBe(0);

    act(() => { rootRow().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    act(() => { rootRow().dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true })); });
    expect(selected).toEqual(['', '']);
  });

  it('still selects on click, and shows the rocket name', () => {
    show(null);
    act(() => { rootRow().click(); });
    expect(selected).toEqual(['']);
    expect(rootRow().textContent).toContain('Zephyr');
  });

  it('reports its own selected state, which only a role makes meaningful', () => {
    show('');
    expect(rootRow().getAttribute('role')).toBe('treeitem');
    expect(rootRow().getAttribute('aria-selected')).toBe('true');
    show('n1');
    expect(rootRow().getAttribute('aria-selected')).toBe('false');
  });
});

describe('roles make aria-selected legal', () => {
  it('wraps the rows in a tree and levels them by depth', () => {
    show('n1');
    expect(host.querySelector('.tree-box')!.getAttribute('role')).toBe('tree');
    const rows = [...host.querySelectorAll('.tree-row')] as HTMLElement[];
    expect(rows.every((r) => r.getAttribute('role') === 'treeitem')).toBe(true);
    // root, stage, nose, tube — the indentation the CSS draws, stated.
    expect(rows.map((r) => r.getAttribute('aria-level'))).toEqual(['1', '2', '3', '3']);
  });
});

describe('the per-row action buttons', () => {
  it('name the action AND the component, not the glyph', () => {
    // `title` is not an accessible name: name-from-content wins, so these six
    // announced as "up arrow button", "scissors button", "multiplication sign
    // button"… with no way to tell Cut from Delete before pressing one.
    show('n1');
    const names = [...host.querySelectorAll('.tree-actions button')]
      .map((b) => b.getAttribute('aria-label'));
    expect(names).toEqual([
      'Move Nose up', 'Move Nose down', 'Duplicate Nose', 'Copy Nose', 'Cut Nose', 'Delete Nose',
    ]);
    // The tooltips stay — they are what a mouse user reads.
    expect([...host.querySelectorAll('.tree-actions button')]
      .every((b) => (b.getAttribute('title') ?? '').length > 0)).toBe(true);
  });

  it('offers no Copy/Cut on a stage, and no Delete on the only stage', () => {
    show('s1');
    const names = [...host.querySelectorAll('.tree-actions button')]
      .map((b) => b.getAttribute('aria-label'));
    expect(names).toEqual(['Move Sustainer up', 'Move Sustainer down', 'Duplicate Sustainer']);
  });
});

/**
 * `role="tree"` is a PROMISE, not a label. It puts NVDA and JAWS into
 * application mode inside the widget, where Up/Down are expected to move
 * between items — and they did nothing at all, while `clickable()` gave every
 * row its own tab stop, so a 40-part rocket cost 40 tab presses to walk past
 * (2026-09-08 audit). Both halves are the same fix.
 */
describe('the tree keeps the keyboard contract its role promises', () => {
  const rows = (): HTMLElement[] =>
    [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')];
  const key = (el: HTMLElement, k: string) => {
    act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); });
  };

  it('makes exactly ONE row tabbable, and it is the selected one', () => {
    show('b1');
    const tabbable = rows().filter((r) => r.tabIndex === 0);
    expect(tabbable).toHaveLength(1);
    expect(tabbable[0]!.textContent).toContain('Airframe');
    // Every other row is reachable by arrow, not by Tab.
    expect(rows().filter((r) => r.tabIndex === -1).length).toBe(rows().length - 1);
  });

  it('S3c-15 resolves the selected tab stop once for the whole tree', () => {
    const includes = Array.prototype.includes;
    let tabStopSearches = 0;
    const spy = vi.spyOn(Array.prototype, 'includes').mockImplementation(function (this: unknown[], item, fromIndex) {
      if (item === 'b1' && this[0] === '' && this[1] === 's1') tabStopSearches++;
      return includes.call(this, item, fromIndex);
    });
    try { show('b1'); } finally { spy.mockRestore(); }
    expect(tabStopSearches).toBeLessThanOrEqual(1);
    expect(rows().filter(row => row.tabIndex === 0)).toEqual([rows().at(-1)]);
  });

  it('S3c-4 keeps only the active row visibility control in sequential navigation', () => {
    for (const id of [null, 'n1', 'b1']) {
      show(id, true);
      const box = host.querySelector('.tree-box')!;
      const tabbable = [...box.querySelectorAll<HTMLElement>('*')].filter(el => el.tabIndex >= 0);
      const active = box.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]')!;
      const activeControls = [...active.querySelectorAll<HTMLButtonElement>('button')].filter(b => !b.disabled);
      expect(tabbable).toEqual([active, ...activeControls]);
      expect([...box.querySelectorAll<HTMLButtonElement>('.tree-visibility')]
        .filter(b => b.tabIndex === 0)).toHaveLength(id ? 1 : 0);
    }
  });

  it('falls back to the root row when the selection is not in the tree', () => {
    show(null);
    expect(rootRow().tabIndex).toBe(0);
    expect(rows().filter((r) => r.tabIndex === 0)).toHaveLength(1);
  });

  it('moves the selection down and up with the arrow keys', () => {
    show('');
    // Draw order is root, stage, nose, tube.
    key(rootRow(), 'ArrowDown');
    expect(selected.at(-1)).toBe('s1');
    show('s1');
    key(rows()[1]!, 'ArrowDown');
    expect(selected.at(-1)).toBe('n1');
    show('n1');
    key(rows()[2]!, 'ArrowUp');
    expect(selected.at(-1)).toBe('s1');
  });

  it('jumps to the ends with Home and End', () => {
    show('n1');
    key(rows()[2]!, 'End');
    expect(selected.at(-1)).toBe('b1');
    show('n1');
    key(rows()[2]!, 'Home');
    expect(selected.at(-1)).toBe('');
  });

  it('does not run off either end', () => {
    show('');
    key(rootRow(), 'ArrowUp');
    expect(selected.at(-1)).toBe('');
    show('b1');
    key(rows()[3]!, 'ArrowDown');
    expect(selected.at(-1)).toBe('b1');
  });

  it('still activates on Enter and Space — the arrows were added, not swapped in', () => {
    // The first attempt at this spread rove() over clickable(), so the second
    // onKeyDown silently won and Enter stopped working. The handlers are
    // composed now, and this is the assertion that caught it.
    show('n1');
    key(rows()[2]!, 'Enter');
    key(rows()[2]!, ' ');
    expect(selected.slice(-2)).toEqual(['n1', 'n1']);
  });
});

/**
 * Audit 2026-09-22, row 457. Move down, Delete, Cut (and Duplicate, which
 * moves the selection to the new copy and so unmounts the old row's buttons)
 * dropped focus to <body>: the button pressed was re-inserted or removed, and
 * nothing put focus anywhere. And the selected row's name was every action
 * label run together, because a treeitem is named from its content.
 */
describe('structural actions keep the keyboard in the tree', () => {
  function Harness() {
    const [tree, setTree] = useState(TREE);
    const [sel, setSel] = useState<string | null>('n1');
    return (
      <>
        <button id="before">before</button>
        <ComponentTree
          tree={tree}
          selectedId={sel}
          onSelect={(id) => setSel(id)}
          onMove={(id, dir) => setTree(moveNode(tree, id, dir))}
          onDelete={(id) => { setTree(removeNode(tree, id)); if (sel === id) setSel(null); }}
          onDuplicate={(id) => {
            const { tree: next, newId } = duplicateNode(tree, id);
            setTree(next);
            if (newId) setSel(newId);
          }}
          onAdd={(parent, type) => {
            const node = makeNode(type);
            setTree(addChild(tree, parent, node));
            setSel(node.id!);
          }}
          onAddStage={() => {}}
          clipboard={null}
          onCopy={() => {}}
          onCut={(id) => { setTree(removeNode(tree, id)); if (sel === id) setSel(null); }}
          onPaste={() => {}}
        />
      </>
    );
  }
  const action = (name: string) =>
    [...host.querySelectorAll<HTMLButtonElement>('.tree-actions button')]
      .find((b) => b.getAttribute('aria-label') === name)!;
  const press = (b: HTMLButtonElement) => {
    act(() => { b.focus(); });
    act(() => { b.click(); });
  };
  const labels = () => [...host.querySelectorAll('.tree-row .tree-label')].map((l) => l.textContent);

  it('Add returns focus to the newly selected row after its menu disappears', () => {
    act(() => root.render(<Harness />));
    press([...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('Add to Sustainer'))!);
    press(host.querySelector<HTMLButtonElement>('.add-menu-item')!);
    expect(host.querySelector('.add-menu')).toBeNull();
    expect(document.activeElement?.getAttribute('role')).toBe('treeitem');
    expect(document.activeElement?.getAttribute('aria-selected')).toBe('true');
  });

  // A browser runs the HTML "focus fixup" when a focused node is MOVED (an
  // insertBefore of a connected node is a remove and an insert) and focus
  // falls to <body>; happy-dom keeps it on the moved node. Emulate the
  // browser, or the Move-down case would pass whether or not it was fixed.
  const realInsertBefore = Node.prototype.insertBefore;
  const realAppendChild = Node.prototype.appendChild;
  const blurIfMoving = (node: Node) => {
    const active = document.activeElement;
    if (node.isConnected && active instanceof HTMLElement && node.contains(active)) active.blur();
  };
  beforeEach(() => {
    Node.prototype.insertBefore = function <T extends Node>(this: Node, node: T, child: Node | null): T {
      blurIfMoving(node);
      return realInsertBefore.call(this, node, child) as T;
    };
    Node.prototype.appendChild = function <T extends Node>(this: Node, node: T): T {
      blurIfMoving(node);
      return realAppendChild.call(this, node) as T;
    };
  });
  afterEach(() => {
    Node.prototype.insertBefore = realInsertBefore;
    Node.prototype.appendChild = realAppendChild;
  });

  it('Move down keeps focus on the moved row\'s Move-down button', () => {
    act(() => root.render(<Harness />));
    press(action('Move Nose down'));
    expect(labels()).toEqual(['Zephyr', 'Sustainer', 'Airframe', 'Nose']);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Move Nose down');
  });

  it('Move up keeps it too', () => {
    act(() => root.render(<Harness />));
    press(action('Move Nose down'));
    press(action('Move Nose up'));
    expect(labels()).toEqual(['Zephyr', 'Sustainer', 'Nose', 'Airframe']);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Move Nose up');
  });

  it('Delete and Cut land on the tree\'s tab stop, not <body>', () => {
    act(() => root.render(<Harness />));
    press(action('Delete Nose'));
    expect(labels()).not.toContain('Nose');
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.getAttribute('role')).toBe('treeitem');
    expect((document.activeElement as HTMLElement).tabIndex).toBe(0);

    act(() => { (host.querySelectorAll<HTMLElement>('.tree-row')[2]!).click(); }); // Airframe
    press(action('Cut Airframe'));
    expect(labels()).not.toContain('Airframe');
    expect(document.activeElement?.getAttribute('role')).toBe('treeitem');
  });

  it('Duplicate lands on the new copy\'s row', () => {
    act(() => root.render(<Harness />));
    press(action('Duplicate Nose'));
    const active = document.activeElement as HTMLElement;
    expect(active.getAttribute('role')).toBe('treeitem');
    expect(active.getAttribute('aria-selected')).toBe('true');
    expect(active.querySelector('.tree-label')!.textContent).toMatch(/Nose/);
  });

  it('names the selected row by its label and badges, not its buttons', () => {
    show('n1');
    const row = host.querySelectorAll<HTMLElement>('.tree-row')[2]!;
    const ids = (row.getAttribute('aria-labelledby') ?? '').split(' ').filter(Boolean);
    expect(ids.length).toBeGreaterThan(0);
    const name = ids.map((id) => document.getElementById(id)?.textContent).join(' ');
    expect(name).toBe('Nose');
    show('s1');
    const stage = host.querySelectorAll<HTMLElement>('.tree-row')[1]!;
    expect((stage.getAttribute('aria-labelledby') ?? '').split(' ')
      .map((id) => document.getElementById(id)?.textContent).join(' ')).toBe('Sustainer stage');
  });
});

describe('the Add buttons are disclosures (audit 2026-09-22, row 462)', () => {
  it('say whether their menu is open', () => {
    show('b1');
    const add = [...host.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent === '+ Add to Airframe')!;
    expect(add.getAttribute('aria-expanded')).toBe('false');
    act(() => { add.click(); });
    expect(add.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('.add-menu')).not.toBeNull();
  });
});

/**
 * WHERE Add and Paste may put a part (audit 2026-09-22, Tests row 479). The
 * targets come from the selection — the selected part when it holds children,
 * its parent, and its stage — and every list is the schema's containment
 * rule, which is the kernel's: a part offered where the kernel refuses it
 * builds a design that throws on build (schema.ts CONTAINMENT). None of this
 * had a test.
 */
describe('the Add and Paste targets follow the selection and the containment rules', () => {
  const RICH = {
    name: 'Two-stage',
    components: [
      {
        id: 's1', type: 'stage', name: 'Sustainer',
        children: [
          { id: 'n1', type: 'nosecone', name: 'Nose', length: 0.1, aftRadius: 0.02 },
          { id: 't1', type: 'transition', name: 'Shoulder', length: 0.03, foreRadius: 0.02, aftRadius: 0.025 },
          {
            id: 'b1', type: 'bodytube', name: 'Airframe', length: 0.3, outerRadius: 0.025,
            children: [
              { id: 'f1', type: 'trapezoidfinset', name: 'Fins', finCount: 3 },
              {
                id: 'p1', type: 'podset', name: 'Pods', instanceCount: 2,
                children: [{ id: 'pb', type: 'bodytube', name: 'Pod tube', length: 0.1, outerRadius: 0.01 }],
              },
            ],
          },
        ],
      },
      {
        id: 's2', type: 'stage', name: 'Booster',
        children: [{ id: 'b2', type: 'bodytube', name: 'Booster tube', length: 0.2, outerRadius: 0.025 }],
      },
    ],
  } as unknown as RocketTree;

  let added: [string, string][];
  let pasted: string[];
  const render = (selectedId: string | null, clipboard: Record<string, unknown> | null = null) => {
    added = [];
    pasted = [];
    act(() => root.render(
      <ComponentTree
        tree={RICH} selectedId={selectedId} onSelect={() => {}} onMove={() => {}}
        onDelete={() => {}} onDuplicate={() => {}} onAddStage={() => {}}
        onAdd={(parent, type) => added.push([parent, type])}
        clipboard={clipboard as never}
        onCopy={() => {}} onCut={() => {}} onPaste={(id) => pasted.push(id)}
      />,
    ));
  };
  const buttons = (re: RegExp) => [...host.querySelectorAll<HTMLButtonElement>('button')]
    .filter((b) => re.test(b.textContent ?? ''));
  const labels = (re: RegExp) => buttons(re).map((b) => b.textContent);
  const menuItems = () => [...host.querySelectorAll('.add-menu .add-menu-item')]
    .map((b) => (b.textContent ?? '').replace(/^\S+\s/, ''));

  it('with nothing selected, adds to the first stage and offers no Paste', () => {
    render(null, { id: 'x', type: 'bodytube', name: 'Spare tube' });
    expect(labels(/^\+ Add (to|component)/)).toEqual(['+ Add component']);
    act(() => { buttons(/^\+ Add component$/)[0]!.click(); });
    expect(menuItems()).toEqual(['Nose cone', 'Body tube', 'Transition']);
    act(() => { buttons(/^. Body tube$/)[0]!.click(); });
    expect(added).toEqual([['stage', 'bodytube']]);
    expect(labels(/Paste into/)).toEqual([]);
  });

  it('a stage offers only itself', () => {
    render('s2');
    expect(labels(/^\+ Add to/)).toEqual(['+ Add to Booster']);
  });

  it('a part directly on the stage offers itself (if it holds parts) and the stage, never the stage twice', () => {
    render('n1');
    expect(labels(/^\+ Add to/)).toEqual(['+ Add to Nose', '+ Add to Sustainer']);
    render('b2');
    expect(labels(/^\+ Add to/)).toEqual(['+ Add to Booster tube', '+ Add to Booster']);
  });

  it('a part that holds nothing offers its parent and its stage, not itself', () => {
    render('f1');
    expect(labels(/^\+ Add to/)).toEqual(['+ Add to Airframe', '+ Add to Sustainer']);
  });

  it('inside a pod set, offers the part, the pod set and the stage the pods ride on', () => {
    render('pb');
    expect(labels(/^\+ Add to/)).toEqual(['+ Add to Pod tube', '+ Add to Pods', '+ Add to Sustainer']);
    act(() => { buttons(/^\+ Add to Pods$/)[0]!.click(); });
    // A pod set holds its own axial chain, exactly like a stage.
    expect(menuItems()).toEqual(['Nose cone', 'Body tube', 'Transition']);
  });

  it('each menu is that parent\'s containment list, and adds to that parent', () => {
    render('n1');
    act(() => { buttons(/^\+ Add to Nose$/)[0]!.click(); });
    // No fins, no pods on a nose cone: the kernel refuses them there.
    expect(menuItems()).toEqual(['Parachute', 'Streamer', 'Shock cord', 'Mass component']);
    act(() => { buttons(/^. Parachute$/)[0]!.click(); });
    expect(added).toEqual([['n1', 'parachute']]);

    render('t1');
    act(() => { buttons(/^\+ Add to Shoulder$/)[0]!.click(); });
    // Freeform is the ONE fin set a transition takes.
    expect(menuItems()).toContain('Freeform fins');
    expect(menuItems()).not.toContain('Trapezoidal fins');
  });

  it('offers Paste only into a target whose containment list takes the clipboard\'s type', () => {
    const trapFins = { id: 'c', type: 'trapezoidfinset', name: 'Copied fins' };
    // Selected fins: targets Airframe (takes fins) and Sustainer (does not).
    render('f1', trapFins);
    expect(labels(/Paste into/)).toEqual(['⎗ Paste into Airframe']);
    act(() => { buttons(/Paste into Airframe/)[0]!.click(); });
    expect(pasted).toEqual(['b1']);
    // A transition refuses trapezoidal fins and takes freeform ones.
    render('t1', trapFins);
    expect(labels(/Paste into/)).toEqual([]);
    render('t1', { id: 'c', type: 'freeformfinset', name: 'Copied fins' });
    expect(labels(/Paste into/)).toEqual(['⎗ Paste into Shoulder']);
    // A body tube pastes onto a stage, not into a nose cone.
    render('n1', { id: 'c', type: 'bodytube', name: 'Spare tube' });
    expect(labels(/Paste into/)).toEqual(['⎗ Paste into Sustainer']);
  });

  it('names what is on the clipboard and how to paste it', () => {
    render(null, { id: 'c', type: 'parachute', name: 'Main chute' });
    expect(host.textContent).toContain('Clipboard: ☂ Main chute — select a destination component, then Paste.');
    render(null, { id: 'c', type: 'parachute' });
    expect(host.textContent).toContain('Clipboard: ☂ Parachute');
  });
});

/**
 * A node's type is file text (audit 2026-09-30). The tree's per-type tables —
 * its icons, the display names, the Add menu's containment — were plain object
 * literals, so a node typed `constructor` (a corrupt or hand-edited autosave)
 * read Object's constructor function from each: the Add menu called `.map` on
 * it and threw. A part the app does not know is still listed, with the
 * neutral icon, and offers nothing to add.
 */
describe('a part of a type the app does not know', () => {
  it('is listed, selectable and inert — even typed after Object.prototype', () => {
    for (const type of ['constructor', 'toString', '__proto__']) {
      const tree = {
        name: 'Zephyr',
        components: [{ id: 's1', type: 'stage', name: 'Sustainer', children: [
          { id: 'b1', type: 'bodytube', name: 'Airframe', length: 0.3, outerRadius: 0.012, children: [
            { id: 'x', type, name: 'Odd part' },
          ] },
        ] }],
      } as unknown as RocketTree;
      expect(() => act(() => root.render(
        <ComponentTree
          tree={tree} selectedId="x" onSelect={() => {}} onMove={() => {}} onDelete={() => {}}
          onDuplicate={() => {}} onAdd={() => {}} onAddStage={() => {}} clipboard={null}
          onCopy={() => {}} onCut={() => {}} onPaste={() => {}}
        />,
      )), type).not.toThrow();
      const row = [...host.querySelectorAll('.tree-row')].find((r) => (r.textContent ?? '').includes('Odd part'))!;
      expect(row, type).toBeTruthy();
      expect(row.querySelector('.tree-icon')!.textContent, type).toBe('·');
    }
  });
});
