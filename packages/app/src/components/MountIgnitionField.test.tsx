// @vitest-environment happy-dom
import { act, useState } from 'react';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type { IgnitionTuple } from '../model/design.js';
import { MountIgnitionField } from './MountIgnitionField.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const noop = () => {};
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../styles.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');

function render(own: IgnitionTuple, override: IgnitionTuple | undefined, onEdit = noop, withoutSource = false,
  automaticAtLaunch = withoutSource) {
  const host = document.createElement('div');
  const root = createRoot(host);
  act(() => root.render(<MountIgnitionField mountId="m" mountName="Mount" ownerKey="a" own={own} override={override}
    overrideLabel="Override for “A” only" isStaged={false} withoutSourceStage={withoutSource} automaticAtLaunch={automaticAtLaunch}
    onEdit={onEdit} onEditStart={noop} onEditEnd={noop}
    onEditCancel={noop} onReset={noop} />));
  const status = [...host.querySelectorAll('p')].find(p => p.textContent?.includes('Ignition:'))!;
  return { host, status, unmount: () => act(() => root.unmount()) };
}

/**
 * Review of b9-int, finding 12: the motor card's ignition override takes the
 * Recovery and Stages rows' tier rule (D7 I10) — Caution only when it flies
 * differently from the mount's own setting, the Launch warning's comparison.
 */
describe('the motor card’s ignition status', () => {
  it('BX26-7 treats a launch override as equivalent even when a strap-on can supply an ignition event', () => {
    const { status, unmount } = render({ event: 'automatic', delay: 0 }, { event: 'launch', delay: 0 }, noop, false, true);
    try {
      expect(status.classList.contains('message-caution')).toBe(false);
      expect(status.textContent).toContain('The stored override does not change this flight.');
    } finally { unmount(); }
  });

  it.each([[75, 75.5], [1199.75, 1200], [1250, 1250]])('Dec21:S3c-9 increments a %s s delay without shortening it', (delay, expected) => {
    const onEdit = vi.fn();
    const { host, unmount } = render({ event: 'launch', delay }, undefined, onEdit);
    try {
      act(() => host.querySelector<HTMLButtonElement>('[aria-label="Increment"]')!.click());
      expect(onEdit.mock.calls[0]?.[1]).toEqual({ event: 'launch', delay: expected });
      expect(host.textContent).not.toContain('60 s');
    } finally { unmount(); }
  });
  it.each([75, 1250])('Dec21:S3c-9 edits and steps a live delay starting at %s s', start => {
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const onEdit = vi.fn();
    function Editor() {
      const [own, setOwn] = useState<IgnitionTuple>({ event: 'launch', delay: start });
      return <MountIgnitionField mountId="m" mountName="Mount" ownerKey="a" own={own} isStaged={false} withoutSourceStage automaticAtLaunch
        override={undefined} overrideLabel={null} onEdit={(_scope, tuple) => { setOwn(tuple); onEdit(tuple.delay); }}
        onEditStart={noop} onEditEnd={noop} onEditCancel={noop} onReset={noop} />;
    }
    try {
      act(() => root.render(<Editor />));
      const input = host.querySelector('input')!;
      const key = (key: string) => {
        act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
      };
      const edit = (value: string) => act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      const type = (value: string) => {
        input.select();
        for (let digits = 1; digits <= value.length; digits++) edit(value.slice(0, digits));
      };
      act(() => input.focus());
      for (const value of ['61', '75', '120', '1200']) {
        type(value);
        expect(onEdit).toHaveBeenLastCalledWith(Number(value));
      }
      edit('120');
      edit('1201');
      expect(onEdit).toHaveBeenLastCalledWith(start === 1250 ? 1201 : 1200);
      type('75');
      key('ArrowDown');
      expect(onEdit).toHaveBeenLastCalledWith(74.5);
      key('ArrowUp');
      expect(onEdit).toHaveBeenLastCalledWith(75);
      if (start === 1250) {
        type('1250');
        key('ArrowDown');
        key('ArrowUp');
        expect(onEdit).toHaveBeenLastCalledWith(1250);
        act(() => input.blur());
        act(() => host.querySelector<HTMLButtonElement>('[aria-label="Decrement"]')!.click());
        act(() => input.focus());
        key('ArrowUp');
        expect(onEdit).toHaveBeenLastCalledWith(1249.5);
      }
    } finally { act(() => root.unmount()); host.remove(); }
  });
  it('Dec21:S3c-9 keeps and steps a long delay of an override too', () => {
    const onEdit = vi.fn();
    const { host, unmount } = render({ event: 'launch', delay: 2 }, { event: 'launch', delay: 75 }, onEdit);
    try {
      act(() => host.querySelector<HTMLButtonElement>('[aria-label="Increment"]')!.click());
      expect(onEdit.mock.calls[0]?.slice(0, 2)).toEqual(['override', { event: 'launch', delay: 75.5 }]);
    } finally { unmount(); }
  });
  it('Dec21:S7f-b4 says that an own setting without a source stage does not ignite', () => {
    const plain = render({ event: 'burnout', delay: 2 }, undefined, noop, true);
    expect(plain.status.textContent).toMatch(/own setting — Does not ignite because no lower stage supplies/);
    plain.unmount();
    const overridden = render({ event: 'burnout', delay: 2 }, { event: 'never', delay: 0 }, noop, true);
    expect(overridden.status.textContent).toMatch(/own setting: Does not ignite because no lower stage supplies/);
    overridden.unmount();
    const supplied = render({ event: 'burnout', delay: 2 }, undefined, noop, false);
    expect(supplied.status.textContent).not.toContain('Does not ignite');
    supplied.unmount();
  });
  it('row 142: keeps status, scope, reset and controls in separate ordered rows', () => {
    const { host, status, unmount } = render({ event: 'automatic', delay: 0 }, { event: 'launch', delay: 2 });
    try {
      const editor = host.querySelector('.mount-ignition-field')!;
      expect(editor).not.toBeNull();
      expect([...editor.children].map(child => child.tagName)).toEqual(['LABEL', 'P', 'FIELDSET', 'BUTTON', 'DIV']);
      expect(status.parentElement).toBe(editor);
      expect(status.nextElementSibling?.className).toBe('flight-scope');
      const controls = editor.querySelector('.mount-ignition-controls')!;
      expect(controls).toBe(editor.lastElementChild);
      expect(editor.querySelector('label')?.htmlFor).toBe(controls.querySelector('select')?.id);
      for (const label of editor.querySelectorAll('.flight-scope label')) {
        expect([...label.children].map(child => child.tagName)).toEqual(['INPUT', 'SPAN']);
        expect(label.querySelector('span')?.textContent).not.toBe('');
      }
    } finally { unmount(); }
  });

  it('row 142: shared scope CSS contains wrapping and beats full-width field inputs', () => {
    expect(css).toMatch(/\.mount-ignition-field\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*min-width:\s*0;[^}]*overflow-wrap:\s*anywhere;/);
    expect(css).toMatch(/\.mount-ignition-controls\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) 70px auto;/);
    expect(css).toMatch(/\.flight-scope\s*\{[^}]*min-width:\s*0;[^}]*width:\s*fit-content;[^}]*max-width:\s*100%;[^}]*box-sizing:\s*border-box;[^}]*align-self:\s*flex-start;[^}]*overflow-wrap:\s*anywhere;/);
    expect(css).toMatch(/\.flight-scope label\s*\{[^}]*grid-template-columns:\s*auto minmax\(0, 1fr\);/);
    // The attribute raises specificity above the later .field input width:100%.
    expect(css).toMatch(/\.flight-scope input\[type=['"]radio['"]\]\s*\{\s*width:\s*auto;/);
  });

  it('is Caution for an override that flies differently from the own setting', () => {
    const { status, unmount } = render({ event: 'automatic', delay: 0 }, { event: 'launch', delay: 2 });
    try {
      expect(status.className).toContain('message-caution');
      expect(status.textContent).toContain('Caution:');
      expect(status.textContent).toContain('Ignition: overridden here — Launch + delay (timer), delay 2 s; own setting: Automatic');
      expect(status.textContent).not.toContain('flies the same');
    } finally { unmount(); }
  });

  it.each([
    ['never', 'Does not ignite'],
    ['burnout', 'Does not ignite because no lower stage supplies this event'],
  ] as const)('Dec21:S7f-b4 matches the Launch note for an unlit %s override', (event, wording) => {
    const { status, unmount } = render({ event: 'launch', delay: 0 }, { event, delay: 5 }, noop, true);
    try {
      expect(status.textContent).toContain(`overridden here — ${wording}; own setting:`);
    } finally { unmount(); }
  });

  it('is quiet for an override that flies the same, and for the own setting', () => {
    // A stored delay Never does not use: a different tuple, the same flight.
    const same = render({ event: 'never', delay: 0 }, { event: 'never', delay: 3 });
    try {
      expect(same.status.className).not.toContain('message-caution');
      expect(same.status.textContent).not.toContain('Caution:');
      expect(same.status.textContent).toContain('The stored override does not change this flight.');
    } finally { same.unmount(); }
    const own = render({ event: 'automatic', delay: 0 }, undefined);
    try {
      expect(own.status.className).not.toContain('message-');
      expect(own.status.textContent).toContain("Ignition: uses the mount's own setting — Automatic");
    } finally { own.unmount(); }
  });
});
