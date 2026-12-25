// @vitest-environment happy-dom
import { useState } from 'react';
import { act } from 'react-dom/test-utils';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useDialog, useMenuPopup } from './useDialog.js';

/**
 * The header's two disclosure popups — "Save As / Export ▾" and "Feedback".
 *
 * They declared `aria-haspopup="menu"` over a `role="menu"` container of plain
 * `<button>` children, which is not a legal menu (assistive tech prunes or
 * misreports non-menuitem children), and App had no key handling of any kind:
 * a keyboard user could open the export popup — the only route to Save .ork —
 * and then had no way to dismiss it, and closing it left focus nowhere.
 *
 * The fix drops the menu roles (they are disclosures) and adds this hook. What
 * it must NOT do is trap Tab or steal focus: tabbing out is how a disclosure is
 * left, and stealing focus would put the first export button under a pointer
 * user's cursor.
 */

function Harness({ onPick }: { onPick?: () => void } = {}) {
  const [open, setOpen] = useState(false);
  const popup = useMenuPopup(open, () => setOpen(false));
  return (
    <>
      <div ref={popup}>
        <button id="trigger" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          Save As / Export
        </button>
        {/* Picking an item closes the popup, the way App's container onClick does. */}
        {open && (
          <div className="file-menu" role="group" aria-label="Save As / Export"
            onClick={() => setOpen(false)}>
            <button onClick={onPick}>Save .ork</button>
            <button>Save .rkt</button>
          </div>
        )}
      </div>
      <input id="elsewhere" />
    </>
  );
}

/** A header item that opens a dialog — Preferences, Scale, the Guide. */
function DialogHarness() {
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState(false);
  const popup = useMenuPopup(open, () => setOpen(false));
  return (
    <>
      <div ref={popup}>
        <button id="trigger" onClick={() => setOpen((v) => !v)} aria-expanded={open}>Save As / Export</button>
        {open && (
          <div className="file-menu" role="group" aria-label="Save As / Export" onClick={() => setOpen(false)}>
            <button onClick={() => setDialog(true)}>Preferences</button>
          </div>
        )}
      </div>
      <button id="guide" onClick={() => setDialog(true)}>Guide</button>
      {dialog && <Dialog onClose={() => setDialog(false)} />}
    </>
  );
}

function Dialog({ onClose }: { onClose: () => void }) {
  const ref = useDialog<HTMLDivElement>(onClose);
  return (
    <div ref={ref} role="dialog" aria-label="Preferences" tabIndex={-1}>
      <button id="in-dialog" onClick={onClose}>Close</button>
    </div>
  );
}

function HeaderDisclosures() {
  const [open, setOpen] = useState(false);
  const popup = useMenuPopup(open, () => setOpen(false));
  return (
    <>
      <Harness />
      <div ref={popup}>
        <button id="feedback" onClick={() => setOpen(v => !v)} aria-expanded={open}>Feedback</button>
        {open && <div role="group" aria-label="Feedback"><button id="report">Report a bug</button></div>}
      </div>
      <button id="guide">Guide</button>
    </>
  );
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const press = (key: string) => {
  act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
};

describe('useMenuPopup', () => {
  it.each([{ isComposing: true }, { keyCode: 229 }])('Dec21:S3d-b9 leaves a popup open when Escape cancels text composition (%j)', flags => {
    act(() => root.render(<Harness />));
    const trigger = container.querySelector<HTMLButtonElement>('#trigger')!;
    trigger.focus();
    act(() => trigger.click());
    const field = container.querySelector<HTMLInputElement>('#elsewhere')!;
    field.focus();
    const event = new KeyboardEvent('keydown', { key: 'Escape', ...flags, bubbles: true, cancelable: true });
    act(() => { field.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(field);
    press('Escape');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });

  it('Escape closes the popup and puts focus back on the trigger', () => {
    act(() => root.render(<Harness />));
    const trigger = container.querySelector<HTMLButtonElement>('#trigger')!;
    trigger.focus();
    act(() => trigger.click());
    expect(container.querySelector('.file-menu')).not.toBeNull();

    // Focus has moved into the popup, the way Tab would take it.
    const firstItem = container.querySelector<HTMLButtonElement>('.file-menu button')!;
    act(() => firstItem.focus());

    press('Escape');
    expect(container.querySelector('.file-menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('does not steal focus when the popup opens', () => {
    act(() => root.render(<Harness />));
    const trigger = container.querySelector<HTMLButtonElement>('#trigger')!;
    trigger.focus();
    act(() => trigger.click());
    expect(document.activeElement).toBe(trigger);
  });

  /**
   * Audit 2026-09-22: choosing an item unmounted the button that held focus,
   * and nothing put it anywhere — the keyboard landed on <body>, with no
   * visible focus and the screen reader's place lost.
   */
  it('choosing an item puts focus back on the trigger', () => {
    act(() => root.render(<Harness />));
    const trigger = container.querySelector<HTMLButtonElement>('#trigger')!;
    trigger.focus();
    act(() => trigger.click());
    const item = container.querySelector<HTMLButtonElement>('.file-menu button')!;
    act(() => item.focus());
    act(() => item.click());
    expect(container.querySelector('.file-menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('leaves focus alone when the pick (or an outside click) put it somewhere on purpose', () => {
    let elsewhere: HTMLInputElement | null = null;
    act(() => root.render(<Harness onPick={() => elsewhere?.focus()} />));
    elsewhere = container.querySelector<HTMLInputElement>('#elsewhere');
    const trigger = container.querySelector<HTMLButtonElement>('#trigger')!;
    trigger.focus();
    act(() => trigger.click());
    const item = container.querySelector<HTMLButtonElement>('.file-menu button')!;
    act(() => item.focus());
    act(() => item.click());
    expect(container.querySelector('.file-menu')).toBeNull();
    expect(document.activeElement).toBe(elsewhere);
  });

  it('an item that opens a dialog: the dialog takes focus, and gives it back to the trigger', () => {
    act(() => root.render(<DialogHarness />));
    const trigger = container.querySelector<HTMLButtonElement>('#trigger')!;
    trigger.focus();
    act(() => trigger.click());
    const item = container.querySelector<HTMLButtonElement>('.file-menu button')!;
    act(() => item.focus());
    act(() => item.click());
    // The popup's cleanup ran first, so the dialog recorded the TRIGGER as
    // what to return to — not <body>, which is what it would have seen.
    expect(document.activeElement?.id).toBe('in-dialog');
    act(() => container.querySelector<HTMLButtonElement>('#in-dialog')!.click());
    expect(document.activeElement).toBe(trigger);
  });

  it('listens only while open — Escape with the popup shut changes nothing', () => {
    act(() => root.render(<Harness />));
    const trigger = container.querySelector<HTMLButtonElement>('#trigger')!;
    trigger.focus();
    press('Escape');
    expect(document.activeElement).toBe(trigger);
    expect(container.querySelector('.file-menu')).toBeNull();

    // And it re-arms on the next open rather than being a one-shot.
    act(() => trigger.click());
    press('Escape');
    expect(container.querySelector('.file-menu')).toBeNull();
  });

  it('S3c-b7 gives Escape to the modal while an earlier disclosure is open', () => {
    act(() => root.render(<DialogHarness />));
    const trigger = container.querySelector<HTMLButtonElement>('#trigger')!;
    trigger.focus();
    act(() => trigger.click());
    const guide = container.querySelector<HTMLButtonElement>('#guide')!;
    guide.focus();
    act(() => guide.click());
    expect(document.activeElement?.id).toBe('in-dialog');
    press('Escape');
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.querySelector('.file-menu')).not.toBeNull();
    expect(document.activeElement).toBe(guide);
  });

  it.each(['#feedback', '#report', '#guide', '.file-menu button'])('S3c-b7 gives Escape to the right disclosure from %s', target => {
    act(() => root.render(<HeaderDisclosures />));
    const save = container.querySelector<HTMLButtonElement>('#trigger')!;
    const feedback = container.querySelector<HTMLButtonElement>('#feedback')!;
    for (const opener of [save, feedback]) {
      opener.focus();
      act(() => opener.click());
      expect(opener.getAttribute('aria-expanded')).toBe('true');
    }
    container.querySelector<HTMLElement>(target)!.focus();
    press('Escape');
    const dismissed = target === '.file-menu button' ? save : feedback;
    const stillOpen = dismissed === save ? feedback : save;
    expect(dismissed.getAttribute('aria-expanded')).toBe('false');
    expect(stillOpen.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(dismissed);
  });
});
