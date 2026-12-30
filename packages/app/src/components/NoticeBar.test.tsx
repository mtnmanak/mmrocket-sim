// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NoticeBar, type Notice } from './NoticeBar.js';
import type { SavedConfig } from '../model/design.js';
import { planConfigSwitch } from '../services/importApply.js';

/**
 * The bottom notice strip (issues-2026-08-23a.md). Two properties matter and
 * both came straight from beta feedback:
 *
 *  - routine information must be QUIET — one line, politely announced —
 *    because a ten-line import note across the top of the workspace was
 *    "disconcerting" and pushed the Design tab's fixed-height drawing below
 *    the fold;
 *  - a problem must NOT get quieter with it. The old widget had no severity at
 *    all, so "Share link copied" and "Could not open that .ork file" rendered
 *    identically.
 *
 * Rendered through react-dom's own root API with React's `act` (no
 * @testing-library in this workspace — see SiteBand.test.tsx).
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const info: Notice = {
  id: 'a', severity: 'info', text: 'Loaded “Goblin.ork”.\nSecond line.',
};
const warn: Notice = {
  id: 'b', severity: 'warn', text: 'L1115-P: its published thrust curve needed repair.',
};
const err: Notice = {
  id: 'c', severity: 'error', text: 'Could not open that .ork file.',
};

let host: HTMLDivElement;
let root: Root;

const draw = (notices: Notice[]) => {
  act(() => { root.render(<NoticeBar notices={notices} />); });
};

const bar = () => host.querySelector('.notice-bar');
const toggle = () => host.querySelector<HTMLButtonElement>('.notice-toggle')!;
const more = () => host.querySelector<HTMLButtonElement>('.notice-more');
const shown = () => [...host.querySelectorAll('.notice-list > .notice-item .notice-text')]
  .map(text => text.textContent);

it('BL-3 keeps the spoken file notice when a retired line is removed, and announces a new line', () => {
  const base = { id: 'file-note', severity: 'info', expand: true } as const;
  const retained = { kind: 'test.kept', tier: 'information', text: 'Imported a saved run.' } as const;
  const retired = { kind: 'test.plugged', tier: 'caution', text: 'Motor was plugged.' } as const;
  const opening = { ...base, text: 'Loaded rocket.\nMotor was plugged.\nImported a saved run.',
    group: { heading: 'Loaded rocket.', lines: [retired, retained] } };
  draw([opening]);
  const region = host.querySelector('.notice-announce[role="status"]')!;
  const message = region.firstElementChild;
  expect(message?.textContent).toContain('Loaded rocket.');
  draw([{ ...opening, text: 'Loaded rocket.\nImported a saved run.', group: { ...opening.group, lines: [retained] } }]);
  expect(region.firstElementChild).toBe(message);
  draw([{ ...opening, text: 'Loaded rocket.\nAnother motor is missing.', group: { ...opening.group,
    lines: [{ ...retired, text: 'Another motor is missing.' }] } }]);
  expect(region.firstElementChild?.textContent).toContain('Another motor is missing.');
});

it('stays closed when one routine note without a heading follows another', () => {
  const note = (name: string): Notice => ({ id: 'file-note', severity: 'info', text: 'Flight configuration “' + name + '” applied.',
    group: { lines: [{ tier: 'information', kind: 'I99.test', text: 'Flight configuration “' + name + '” applied.' }] } } as unknown as Notice);
  for (const name of ['A', 'B', 'C', 'A']) {
    draw([note(name)]);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  }
});

it('BL-3 stays closed and silent for retirement or lower severity, then opens and speaks on escalation or addition', () => {
  const caution = { kind: 'test.delay', tier: 'caution', text: 'The motor was plugged.' } as const;
  const information = { kind: 'test.import', tier: 'information', text: 'Imported a saved run.' } as const;
  const update = (severity: Notice['severity'], lines: (typeof caution | typeof information)[]) => {
    draw([{ id: 'file-note', severity, text: ['Loaded rocket.', ...lines.map(l => l.text)].join('\n'),
      group: { heading: 'Loaded rocket.', lines } }]);
  };
  update('warn', [caution, information]);
  act(() => toggle().click());
  const alert = host.querySelector('.notice-announce[role="alert"]')!;
  const status = host.querySelector('.notice-announce[role="status"]')!;
  const first = alert.firstElementChild;
  expect(first?.textContent).toContain('Loaded rocket.');
  update('warn', [information]);
  expect.soft(toggle().getAttribute('aria-expanded')).toBe('false');
  expect.soft(alert.firstElementChild).toBe(first);
  update('info', [information]);
  expect.soft(toggle().getAttribute('aria-expanded')).toBe('false');
  expect.soft(status.textContent).toBe('');
  expect.soft(alert.textContent).toBe('');
  update('warn', [information]);
  expect(toggle().getAttribute('aria-expanded')).toBe('true');
  expect(alert.firstElementChild).not.toBe(first);
  act(() => toggle().click());
  update('info', [caution, information]);
  expect(toggle().getAttribute('aria-expanded')).toBe('true');
  expect(status.textContent).toContain(caution.text);
});

it.each([false, true])('S3c-b3 keeps focus after dismissing a global receipt (another remains: %s)', another => {
  function Receipts() {
    const [show, setShow] = useState(true);
    return <><button>Editor</button><NoticeBar notices={[
      ...(show ? [{ ...warn, onDismiss: () => setShow(false) }] : []),
      ...(another ? [info] : []),
    ]} /></>;
  }
  act(() => root.render(<Receipts />));
  const editor = host.querySelector<HTMLButtonElement>('button')!;
  const dismiss = host.querySelector<HTMLButtonElement>('.notice-dismiss')!;
  act(() => { editor.focus(); dismiss.focus(); dismiss.click(); });
  expect(dismiss.isConnected).toBe(false);
  expect(document.activeElement).toBe(another ? host.querySelector('.notice-toggle') : editor);
});

it('S3c-b3 respects a notice owner that chooses its own surviving focus target', () => {
  function Receipts() {
    const [show, setShow] = useState(true);
    return <><button id="notice-owner-target">Editor</button><NoticeBar notices={show ? [{ ...warn, onDismiss: () => {
      document.getElementById('notice-owner-target')!.focus(); setShow(false);
    } }] : []} /></>;
  }
  act(() => root.render(<Receipts />));
  const dismiss = host.querySelector<HTMLButtonElement>('.notice-dismiss')!;
  act(() => { dismiss.focus(); dismiss.click(); });
  expect(document.activeElement).toBe(host.querySelector('#notice-owner-target'));
});

it('S3c-b3 remembers the outside destination through successive notice dismissals', () => {
  function Receipts() {
    const [items, setItems] = useState([warn, info]);
    return <><button>Editor</button><NoticeBar notices={items.map(item => ({ ...item,
      onDismiss: () => setItems(previous => previous.filter(n => n.id !== item.id)),
    }))} /></>;
  }
  act(() => root.render(<Receipts />));
  const editor = host.querySelector<HTMLButtonElement>('button')!;
  act(() => { editor.focus(); });
  for (let i = 0; i < 2; i++) {
    const dismiss = host.querySelector<HTMLButtonElement>('.notice-dismiss')!;
    act(() => { dismiss.focus(); dismiss.click(); });
    expect(document.activeElement).toBe(i === 0 ? host.querySelector('.notice-toggle') : editor);
  }
});

it('returns focus to the toggle when More disappears during an update', () => {
  draw([info]);
  draw([info, warn]);
  const button = more()!;
  act(() => button.focus());
  expect(document.activeElement).toBe(button);
  draw([warn]);
  expect(button.isConnected).toBe(false);
  expect(document.activeElement).toBe(toggle());
});

it('returns focus from an expired dismiss button to the control that preceded the bar', () => {
  draw([{ ...warn, onDismiss: () => {} }]);
  const editor = host.appendChild(document.createElement('button'));
  const dismiss = buttonByLabel(/^dismiss:/i);
  act(() => { editor.focus(); dismiss.focus(); });
  expect(document.activeElement).toBe(dismiss);
  dismiss.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  expect(document.activeElement).toBe(dismiss);
  draw([]);
  expect(document.activeElement).toBe(editor);
});

it('forgets where focus came from once the bar has gone or the user has clicked the page', () => {
  const lone = { ...warn, onDismiss: () => root.render(<NoticeBar notices={[]} />) };
  const dismissFrom = (from?: HTMLElement) => act(() => {
    from?.focus();
    const dismiss = buttonByLabel(/^dismiss:/i);
    dismiss.focus();
    dismiss.click();
  });
  draw([lone]);
  const editor = host.appendChild(document.createElement('button'));
  dismissFrom(editor);
  expect(document.activeElement).toBe(editor);
  act(() => editor.blur());
  draw([lone]);
  dismissFrom();
  expect(document.activeElement).toBe(document.body);

  draw([lone]);
  act(() => { editor.focus(); toggle().focus(); });
  act(() => toggle().blur());
  dismissFrom();
  expect(document.activeElement).toBe(document.body);
});

it('leaves focus outside the bar when the user has since moved away', () => {
  draw([info]);
  draw([info, warn]);
  const button = more()!;
  const editor = host.appendChild(document.createElement('button'));
  act(() => { button.focus(); editor.focus(); });
  draw([info, warn, err]);
  expect(document.activeElement).toBe(editor);
  editor.blur();
  draw([warn, err]);
  expect(button.isConnected).toBe(false);
  expect(document.activeElement).toBe(document.body);
});

it('does not take focus back after a click on the page', () => {
  draw([info]);
  draw([info, warn]);
  const control = more()!;
  act(() => { control.focus(); control.blur(); });
  draw([warn]);
  expect(control.isConnected).toBe(false);
  expect(document.activeElement).toBe(document.body);
});

it('visual tiers do not change announcement urgency or paint unrelated Information', () => {
  draw([{ ...info, tier: 'caution' }, err]);
  expect(host.querySelectorAll('.message-caution')).toHaveLength(1);
  expect(host.querySelectorAll('.message-danger')).toHaveLength(0);
  expect(host.querySelector('.message-caution .message-label')?.textContent).toContain('Caution:');
  expect(host.querySelector('.message-caution')?.textContent).toContain('Loaded');
  expect(host.querySelector('.notice-announce[role="status"]')?.textContent).toContain('Loaded');
  expect(host.querySelector('.notice-announce[role="alert"]')?.textContent).toContain('Could not open');
  expect(bar()?.hasAttribute('aria-live')).toBe(false);
});
/**
 * Review of b9-int, finding 13: a filled tier decides the glyph and the bar's
 * tint, collapsed and expanded — a Caution notice drew "i" on an untinted bar.
 * The announcement keeps the severity's own words and region.
 */
it('draws a Caution or Danger notice with its tier’s glyph and tints the bar, announcing by severity', () => {
  const glyphs = () => [...host.querySelectorAll('.notice-glyph')].map(g => g.textContent);
  draw([{ ...info, tier: 'caution' }]);
  expect(bar()!.className).toContain('notice-warn');
  expect(bar()!.className).not.toContain('notice-info');
  expect(glyphs()).toEqual(['⚠']);
  expect(host.querySelector('.notice-announce[role="status"]')?.textContent).toBe('Notice: Loaded “Goblin.ork”.');
  expect(host.querySelector('.notice-announce[role="alert"]')?.textContent).toBe('');
  act(() => { host.querySelector<HTMLButtonElement>('.notice-toggle')!.click(); });
  expect(glyphs()).toEqual(['⚠']);
  expect(host.querySelector('.notice-item .sr-only')?.textContent).toBe('Notice: ');
  // A group takes its highest line's tier.
  draw([{ ...info, id: 'g', group: { lines: [{ kind: 't.routine', text: 'routine', tier: 'information' }, { kind: 't.gone', text: 'gone', tier: 'danger' }] } }]);
  expect(bar()!.className).toContain('notice-error');
  expect(glyphs()).toEqual(['⛔']);
  // Information stays "i", and a warning's own severity is never lowered by a tier.
  draw([info]);
  expect(bar()!.className).toContain('notice-info');
  expect(glyphs()).toEqual(['i']);
  draw([{ ...err, tier: 'information' }]);
  expect(bar()!.className).toContain('notice-error');
  expect(glyphs()).toEqual(['⛔']);
});

/** The two always-mounted announcers (audit 2026-09-22). */
const polite = () => host.querySelector('.notice-announce[role="status"]');
const assertive = () => host.querySelector('.notice-announce[role="alert"]');

/**
 * Review of NOTES-1, finding 7: a failed save's Danger block is beside Save /
 * Export, and the bar drew the same words again. An announce-only notice is
 * spoken, never drawn — and it does not open or hold the bar.
 */
it('says an announce-only notice without drawing it, beside or without others', () => {
  const failed: Notice = { id: 'file-note', severity: 'error', text: 'Save .ork failed — nothing was written: disk full', announceOnly: true };
  draw([failed]);
  expect(bar()).toBeNull();
  expect(assertive()?.textContent).toBe('Error: Save .ork failed — nothing was written: disk full');
  expect(document.body.classList.contains('has-notice')).toBe(false);
  draw([failed, info]);
  expect(bar()?.textContent).not.toContain('Save .ork failed');
  expect(bar()?.classList.contains('expanded')).toBe(false);
  expect(bar()?.querySelector('.notice-count')).toBeNull();
  expect(toggle().textContent).toBe('⌃');
  expect(toggle().getAttribute('aria-label')).toBe('Show 1 notice in full');
  expect(polite()?.textContent).toContain('Loaded');
});
const buttonByLabel = (re: RegExp): HTMLButtonElement => {
  const found = [...host.querySelectorAll('button')]
    .find((b) => re.test(b.getAttribute('aria-label') ?? ''));
  if (!found) throw new Error(`no button matching ${re}`);
  return found as HTMLButtonElement;
};

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => { root.unmount(); });
  host.remove();
  document.body.classList.remove('has-notice');
  document.documentElement.style.removeProperty('--notice-h');
});

describe('NoticeBar', () => {
  it('opens flagged information on arrival, speaks it politely in full, and respects collapse until new text arrives', () => {
    const flagged = { ...info, expand: true };
    draw([flagged]);
    expect(bar()?.classList.contains('expanded')).toBe(true);
    expect(polite()?.textContent).toBe(`Notice: ${info.text}`);
    expect(assertive()?.textContent).toBe('');
    act(() => buttonByLabel(/Collapse notices/).click());
    draw([{ ...flagged }, { id: 'routine', severity: 'info', text: 'Saved' }]);
    expect(bar()?.classList.contains('expanded')).toBe(false);
    draw([{ ...flagged, text: `${info.text}\nA different override.` }]);
    expect(bar()?.classList.contains('expanded')).toBe(true);
  });

  it('draws no bar when there is nothing to say, but keeps its live regions mounted', () => {
    draw([]);
    expect(bar()).toBeNull();
    // A live region inserted WITH its first message is announced unreliably,
    // so both exist, empty, before anything is said (audit 2026-09-22 — the
    // bar used to render null here, taking its only region with it).
    expect(polite()?.textContent).toBe('');
    expect(polite()?.getAttribute('aria-live')).toBe('polite');
    expect(assertive()?.textContent).toBe('');
    expect(assertive()?.getAttribute('aria-live')).toBe('assertive');
  });

  /**
   * Review of the audit branch, measured: "always mounted" was false. The
   * empty render returned the announcers' fragment and the busy one returned
   * `<>{bar}{fragment}</>`, so React reused the polite region's node AS the
   * bar and built both regions afresh each time the bar appeared or emptied —
   * the insert-with-first-message case the regions exist to avoid. Worse, the
   * rebuilt alert region arrived already holding the last problem's words, so
   * dismissing an error inserted it again and a screen reader re-read it.
   */
  it('keeps the SAME two region nodes as the bar comes and goes', () => {
    draw([]);
    const p = polite()!;
    const a = assertive()!;
    const liveInserted: Element[] = [];
    const said = new Map<Element, string[]>([[p, []], [a, []]]);
    const log = (records: MutationRecord[]) => {
      for (const r of records) {
        for (const n of r.addedNodes) {
          if (!(n instanceof Element)) continue;
          for (const el of [n, ...n.querySelectorAll('*')]) {
            if (el.matches('[role="alert"], [role="status"], [aria-live]')) liveInserted.push(el);
          }
          said.get(r.target as Element)?.push(n.textContent ?? '');
        }
      }
    };
    const mo = new MutationObserver(log);
    mo.observe(host, { childList: true, characterData: true, subtree: true });
    try {
      const steps: Notice[][] = [[info], [], [err], [], [info], [warn, info], []];
      for (const step of steps) {
        draw(step);
        expect(polite(), `polite region replaced at [${step.map((n) => n.id)}]`).toBe(p);
        expect(assertive(), `alert region replaced at [${step.map((n) => n.id)}]`).toBe(a);
      }
      log(mo.takeRecords());
      expect(bar()).toBeNull();
      // Inserting a live region that already has words is itself an
      // announcement: after the first render none may be inserted at all.
      expect(liveInserted).toEqual([]);
      // Each problem is spoken once, as it ARRIVES — not again as it goes.
      expect(said.get(a)).toEqual([`Error: ${err.text}`, `Warning: ${warn.text}`]);
      expect(said.get(p)).toEqual(['Notice: Loaded “Goblin.ork”.', 'Notice: Loaded “Goblin.ork”.']);

      draw([info]);
      draw([info, warn]);
      log(mo.takeRecords());
      const politeMessage = p.firstElementChild;
      const alertMessage = a.firstElementChild;
      const both = [`Notice: ${info.text}`, `Warning: ${warn.text}`];
      expect(shown()).toEqual([`Warning: ${warn.text}`]);
      const transitions = [[more()!, both], [toggle(), []], [toggle(), both]] as const;
      for (const [button, expected] of transitions) {
        act(() => button.click());
        expect(shown()).toEqual(expected);
        expect(polite()).toBe(p);
        expect(assertive()).toBe(a);
        expect(p.firstElementChild).toBe(politeMessage);
        expect(a.firstElementChild).toBe(alertMessage);
      }
      expect(mo.takeRecords().filter(record => p.contains(record.target) || a.contains(record.target))).toEqual([]);
      expect(said.get(a)).toEqual([`Error: ${err.text}`, `Warning: ${warn.text}`, `Warning: ${warn.text}`]);
      expect(said.get(p)).toEqual(Array<string>(3).fill('Notice: Loaded “Goblin.ork”.'));
    } finally {
      mo.disconnect();
    }
  });

  it('announces a warning and a receipt arriving together once each', () => {
    draw([]);
    draw([warn, info]);
    const problem = assertive()!.firstElementChild;
    const receipt = polite()!.firstElementChild;
    expect(problem?.textContent).toBe(`Warning: ${warn.text}`);
    expect(receipt?.textContent).toBe('Notice: Loaded “Goblin.ork”.');
    draw([{ ...warn }, { ...info }]);
    expect(assertive()!.firstElementChild).toBe(problem);
    expect(polite()!.firstElementChild).toBe(receipt);
    expect([assertive()!.childElementCount, polite()!.childElementCount]).toEqual([1, 1]);
  });

  it('shows information collapsed to a single line, announced politely', () => {
    draw([]);
    draw([info]);
    const el = bar()!;
    expect(el.textContent).toContain('Loaded “Goblin.ork”.');
    // The second line stays folded away until asked for.
    expect(el.textContent).not.toContain('Second line.');
    expect(toggle().textContent).toBe('⌃');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(toggle().getAttribute('aria-label')).toBe('Show 1 notice in full');
    expect(polite()!.textContent).toBe('Notice: Loaded “Goblin.ork”.');
    expect(assertive()!.textContent).toBe('');
    // The visible bar is NOT itself a live region any more: expanding or
    // collapsing it rewrites its content, which re-read the whole bar.
    expect(el.getAttribute('aria-live')).toBeNull();
    expect(el.getAttribute('role')).toBe('region');
  });

  it('opens itself for a warning and announces assertively', () => {
    draw([]);
    draw([warn]);
    const el = bar()!;
    expect(el.className).toContain('notice-warn');
    expect(el.className).toContain('expanded');
    expect(el.textContent).toContain('needed repair');
    expect(toggle().textContent).toBe('⌄');
    expect(more()).toBeNull();
    expect(assertive()!.textContent).toBe(`Warning: ${warn.text}`);
    expect(polite()!.textContent).toBe('');
  });

  /**
   * Audit 2026-09-22, measured: with the stale-session notice showing — every
   * returning user after every release — "Saved “X”" never rendered at all.
   * The collapsed bar led with the FIRST of equal severities, which was the
   * standing notice, and the live region changed only by "+1".
   */
  it('leads with the newest notice, and announces it, beside a standing one', () => {
    const stale: Notice = {
      id: 'stale-session', severity: 'info',
      text: 'This design was restored from autosave and was read in by an earlier build.',
    };
    const saved: Notice = { id: 'file-note', severity: 'info', text: 'Saved “Goblin.ork”.' };
    draw([stale]);
    draw([stale, saved]);
    expect(bar()!.querySelector('.notice-oneline')!.textContent).toBe('Notice: Saved “Goblin.ork”.');
    expect(toggle().textContent).toBe('2 notices — Show');
    expect(polite()!.textContent).toBe('Notice: Saved “Goblin.ork”.');

    // The same id with new words is new information: say it, and lead with it.
    draw([stale, { ...saved, text: 'Share link copied.' }]);
    expect(bar()!.querySelector('.notice-oneline')!.textContent).toBe('Notice: Share link copied.');
    expect(polite()!.textContent).toBe('Notice: Share link copied.');

    // It goes: the standing one leads again, and nothing new is announced.
    draw([stale]);
    expect(bar()!.querySelector('.notice-oneline')!.textContent).toContain('restored from autosave');
    expect(polite()!.textContent).toBe('Notice: Share link copied.');

    // The same words again after they went ARE a new event, and are said again.
    const before = polite()!.firstElementChild;
    draw([stale, { ...saved, text: 'Share link copied.' }]);
    expect(polite()!.textContent).toBe('Notice: Share link copied.');
    expect(polite()!.firstElementChild, 'identical text must still be a DOM change').not.toBe(before);
  });

  it('never lets the newest routine notice outrank an older problem', () => {
    draw([err]);
    draw([err, info]);
    expect(bar()!.className).toContain('notice-error');
    act(() => { buttonByLabel(/collapse notices/i).click(); });
    expect(bar()!.querySelector('.notice-oneline')!.textContent).toContain('Could not open that .ork file.');
    // The new routine notice is still announced — politely.
    expect(polite()!.textContent).toBe('Notice: Loaded “Goblin.ork”.');
  });

  it('leads with the most serious notice, not the first one handed to it', () => {
    draw([info, err]);
    const el = bar()!;
    expect(el.className).toContain('notice-error');
    expect(el.textContent).toContain('Could not open that .ork file.');
  });

  it('expands and collapses on demand, showing every notice in full', () => {
    draw([info]);
    expect(bar()!.textContent).not.toContain('Second line.');

    act(() => { buttonByLabel(/show 1 notice in full/i).click(); });
    expect(bar()!.textContent).toContain('Second line.');

    act(() => { buttonByLabel(/collapse notices/i).click(); });
    expect(bar()!.textContent).not.toContain('Second line.');
  });

  it.each([
    [{ unmatched: ['C6'] }, 'I12.motor-not-loaded'],
    [{ motorLoadoutRefusal: 'Refused loadout' }, 'I12.loadout-refused'],
  ] as const)('S13a-7-5 shows the current configuration label once in the expanded warning (%s)', (warning, code) => {
    const target: SavedConfig = { id: 'next', name: 'Renamed', isDefault: false, motors: {},
      ...('unmatched' in warning ? { unmatched: [...warning.unmatched] } : warning) };
    const plan = planConfigSwitch({ savedConfigs: [target], activeConfigId: null,
      tree: { components: [] }, mountMotors: {}, unmatchedRefs: {} }, target,
    { mass: String, length: String });
    draw([{ id: 'switch', ...plan.note }]);
    const receipt = 'Flight configuration “Renamed” applied.';
    expect(bar()!.querySelector('.notice-lines')?.textContent?.split(receipt)).toHaveLength(2);
    expect(bar()!.querySelector('.notice-lines')?.getAttribute('aria-label')).toBe('1 change');
    expect(assertive()?.textContent).toContain(receipt);
    act(() => { buttonByLabel(/collapse notices/i).click(); });
    expect(bar()!.querySelector('.notice-oneline')?.textContent).toContain(receipt);
    expect(plan.note.group?.lines.find(line => line.tier === 'caution')?.kind).toBe(code);
  });

  /**
   * Audit 2026-09-22: the bar re-opened whenever ANY notice changed while a
   * warning was still present, so after the user collapsed a warning, a
   * routine "Share link copied" threw it open again. Only a NEW problem
   * opens it now.
   */
  it('stays collapsed for a routine notice that arrives beside a warning already seen', () => {
    draw([warn]);
    act(() => { buttonByLabel(/collapse notices/i).click(); });
    draw([warn, info]);
    expect(bar()!.className, 'a new info notice re-opened the collapsed bar').not.toContain('expanded');
    draw([warn]);
    expect(bar()!.className).not.toContain('expanded');
  });

  it.each([warn, err])('reopens for changed $severity text but respects collapse on unchanged renders', (problem) => {
    draw([problem]);
    act(() => { buttonByLabel(/collapse notices/i).click(); });
    draw([{ ...problem, onDismiss: () => undefined }]);
    expect(bar()!.className).not.toContain('expanded');

    const changed = { ...problem, text: `${problem.text}\nAnother problem needs attention.` };
    draw([changed]);
    expect(bar()!.className).toContain('expanded');
    expect(bar()!.textContent).toContain('Another problem needs attention.');
    act(() => { buttonByLabel(/collapse notices/i).click(); });
    draw([{ ...changed }, info]);
    expect(bar()!.className).not.toContain('expanded');
    draw([{ ...changed }, { ...info, text: 'Share link copied.' }]);
    expect(bar()!.className).not.toContain('expanded');
  });

  it('still opens for a NEW problem, and for one that escalates', () => {
    draw([warn]);
    act(() => { buttonByLabel(/collapse notices/i).click(); });
    draw([warn, err]);
    expect(bar()!.className).toContain('expanded');

    act(() => { buttonByLabel(/collapse notices/i).click(); });
    draw([warn, err, { ...info, id: 'e' }]);
    expect(bar()!.className).not.toContain('expanded');
    // Same id, now a warning: that is new information.
    draw([warn, err, { ...info, id: 'e', severity: 'warn' }]);
    expect(bar()!.className).toContain('expanded');
  });

  it('counts every notice in the closed Show button, including the lead', () => {
    draw([info, { ...warn, severity: 'info' }, { ...err, severity: 'info' }]);
    expect(toggle().textContent).toBe('3 notices — Show');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(toggle().hasAttribute('aria-label')).toBe(false);
    expect(bar()!.querySelectorAll('.notice-item')).toHaveLength(1);
    expect(more()).toBeNull();
    const hidden = { ...err, id: 'hidden', announceOnly: true };
    draw([hidden, ...Array.from({ length: 5 }, (_, i) => ({ ...info, id: `receipt-${i}` }))]);
    expect(toggle().textContent).toBe('5 notices — Show');
    expect(toggle().hasAttribute('aria-label')).toBe(false);
    draw([info, hidden]);
    expect(toggle().textContent).toBe('⌃');
    expect(toggle().getAttribute('aria-label')).toBe('Show 1 notice in full');
  });

  it('lets a long lead shrink and ellipsize while keeping the Show label on one line', () => {
    const styles = document.createElement('style');
    styles.textContent = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../styles.css'), 'utf8');
    document.head.append(styles);
    try {
      draw([{ ...info, text: 'A long receipt '.repeat(16) }, { ...warn, severity: 'info' }]);
      const lead = host.querySelector<HTMLElement>('.notice-oneline')!;
      expect(getComputedStyle(bar()!).display).toBe('grid');
      expect(getComputedStyle(bar()!).gridTemplateColumns).toBe('minmax(0, 1fr) auto');
      expect(Number.parseFloat(getComputedStyle(lead).minWidth)).toBe(0);
      expect(getComputedStyle(lead).whiteSpace).toBe('nowrap');
      expect(getComputedStyle(lead).overflow).toBe('hidden');
      expect(getComputedStyle(lead).textOverflow).toBe('ellipsis');
      expect(getComputedStyle(toggle()).whiteSpace).toBe('nowrap');
    } finally {
      styles.remove();
    }
  });

  it('centers the closed toggle beside a framed lead and wraps unbroken text when open', () => {
    const styles = document.createElement('style');
    styles.textContent = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../styles.css'), 'utf8');
    document.head.append(styles);
    try {
      draw([{ ...info, tier: 'caution', text: 'long_file_name_'.repeat(14), onDismiss: () => {} }]);
      expect(bar()!.querySelector('.message-caution')).not.toBeNull();
      expect(getComputedStyle(toggle()).alignSelf).toBe('center');
      // The label already draws the Caution icon.
      const icon = () => getComputedStyle(bar()!.querySelector('.notice-glyph')!).display;
      expect(icon()).toBe('none');
      act(() => toggle().click());
      expect(icon()).toBe('none');
      expect(getComputedStyle(toggle()).alignSelf).not.toBe('center');
      expect(getComputedStyle(bar()!).alignItems).toBe('start');
      expect(getComputedStyle(host.querySelector('.notice-list .notice-text')!).overflowWrap).toBe('anywhere');
    } finally {
      styles.remove();
    }
  });

  it('shows a whole arriving batch when all are new, and a receipt that arrives while it is open', () => {
    draw([info, warn]);
    expect(shown()).toEqual([`Notice: ${info.text}`, `Warning: ${warn.text}`]);
    expect(more()).toBeNull();
    draw([info, warn, { ...info, id: 'routine', text: 'Later receipt.' }]);
    expect(shown()).toEqual([`Notice: ${info.text}`, `Warning: ${warn.text}`, 'Notice: Later receipt.']);
    expect(more()).toBeNull();
  });

  it('shows two problems and a routine notice arriving together above an older receipt', () => {
    draw([info]);
    const routine = { ...info, id: 'routine', text: 'New receipt.' };
    draw([err, info, routine, warn]);
    expect(shown()).toEqual([`Error: ${err.text}`, `Notice: ${routine.text}`, `Warning: ${warn.text}`]);
    expect(more()?.textContent).toBe('1 more notice — Show');
  });

  it('shows only the new problem when an older warning was collapsed', () => {
    draw([warn]);
    act(() => toggle().click());
    expect(shown()).toEqual([]);
    draw([warn, err]);
    expect(shown()).toEqual([`Error: ${err.text}`]);
    expect(more()?.textContent).toBe('1 more notice — Show');
  });

  it('shows the problem arriving in the same update as dismissal of the last new notice', () => {
    draw([info]);
    draw([info, { ...warn, onDismiss: () => root.render(<NoticeBar notices={[info, err]} />) }]);
    act(() => buttonByLabel(/^dismiss:/i).click());
    expect(shown()).toEqual([`Error: ${err.text}`]);
    expect(more()?.textContent).toBe('1 more notice — Show');
  });

  it('adds receipts and problems to the open notices, and closes when the last of them goes', () => {
    const older = { id: 'older', severity: 'info', text: 'Older receipt.' } satisfies Notice;
    const routine = { id: 'routine', severity: 'info', text: 'Routine receipt.' } satisfies Notice;
    draw([info, older]);
    draw([info, older, warn]);
    expect(shown()).toEqual([`Warning: ${warn.text}`]);
    expect(more()?.textContent).toBe('2 more notices — Show');
    draw([info, older, warn, routine]);
    expect(shown()).toEqual([`Warning: ${warn.text}`, `Notice: ${routine.text}`]);
    expect(more()?.textContent).toBe('2 more notices — Show');
    draw([info, older, warn, routine, err]);
    expect(shown()).toEqual([`Warning: ${warn.text}`, `Notice: ${routine.text}`, `Error: ${err.text}`]);
    expect(more()?.textContent).toBe('2 more notices — Show');
    draw([info, older, routine, err]);
    expect(shown()).toEqual([`Notice: ${routine.text}`, `Error: ${err.text}`]);
    expect(more()?.textContent).toBe('2 more notices — Show');
    draw([info, older, routine]);
    expect(shown()).toEqual([`Notice: ${routine.text}`]);
    draw([info, older]);
    expect(shown()).toEqual([]);
    expect(toggle().textContent).toBe('2 notices — Show');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it.each(['file-note', 'receipt'])('shows a receipt (%s) that replaces the only problem in view', id => {
    const older = { ...err, id: 'older' };
    draw([older]);
    act(() => toggle().click());
    draw([older, { ...warn, id: 'file-note' }]);
    expect(shown()).toEqual([`Warning: ${warn.text}`]);
    draw([older, { id, severity: 'info', text: 'Saved.' }]);
    expect(shown()).toEqual(['Notice: Saved.']);
    expect(more()?.textContent).toBe('1 more notice — Show');
    draw([older]);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps showing all notices after Show, including routine arrivals and new problems', () => {
    draw([info]);
    act(() => toggle().click());
    const routine = { ...warn, severity: 'info' } satisfies Notice;
    draw([info, routine]);
    expect(shown()).toEqual([`Notice: ${info.text}`, `Notice: ${routine.text}`]);
    draw([info, routine, err]);
    expect(shown()).toEqual([`Notice: ${info.text}`, `Notice: ${routine.text}`, `Error: ${err.text}`]);
    const later = { ...info, id: 'later', text: 'Later receipt.' };
    draw([info, routine, err, later]);
    expect(shown()).toEqual([`Notice: ${info.text}`, `Notice: ${routine.text}`, `Error: ${err.text}`, `Notice: ${later.text}`]);
    expect(more()).toBeNull();
  });

  it('starts closed when routine notices arrive after an emptied All view', () => {
    draw([info]);
    act(() => toggle().click());
    expect(shown()).toEqual([`Notice: ${info.text}`]);
    draw([{ ...warn, announceOnly: true }]);
    expect(bar()).toBeNull();
    draw([{ ...info, id: 'later', text: 'Later receipt.' }]);
    expect(shown()).toEqual([]);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('uses the previous view for two toggle clicks in the same update', () => {
    draw([info]);
    const button = toggle();
    act(() => { button.click(); button.click(); });
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps toggle focus through Show, More, collapse, and dismissal of the last new notice', () => {
    const older = { id: 'older', severity: 'info', text: 'Older receipt.' } satisfies Notice;
    const activate = (button: HTMLButtonElement) => {
      act(() => button.focus());
      expect(document.activeElement).toBe(button);
      act(() => button.click());
    };
    draw([info, older]);
    const control = toggle();
    activate(control);
    expect(document.activeElement).toBe(control);
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    activate(control);
    expect(document.activeElement).toBe(control);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');

    draw([info, older, warn]);
    activate(more()!);
    expect(document.activeElement).toBe(control);
    expect(shown()).toEqual([`Notice: ${info.text}`, `Notice: ${older.text}`, `Warning: ${warn.text}`]);
    expect(more()).toBeNull();
    activate(control);
    expect(document.activeElement).toBe(control);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');

    draw([info, older, warn, { ...err, onDismiss: () => root.render(<NoticeBar notices={[info, older, warn]} />) }]);
    expect(shown()).toEqual([`Error: ${err.text}`]);
    expect(more()?.textContent).toBe('3 more notices — Show');
    const dismiss = buttonByLabel(/^dismiss:/i);
    expect(dismiss.textContent).toBe('×');
    activate(dismiss);
    expect(document.activeElement).toBe(control);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(toggle().textContent).toBe('3 notices — Show');
    expect(bar()!.querySelector('.notice-oneline')!.textContent).toBe(`Warning: ${warn.text}`);
  });

  it('dismisses only the notice that offers it', () => {
    let dismissed = 0;
    draw([{ ...err, onDismiss: () => { dismissed += 1; } }]);
    act(() => { buttonByLabel(/^dismiss:/i).click(); });
    expect(dismissed).toBe(1);
    // The warning beside it carries no dismiss control at all.
    draw([warn]);
    expect([...host.querySelectorAll('button')]
      .some((b) => /^dismiss:/i.test(b.getAttribute('aria-label') ?? ''))).toBe(false);
  });

  it('marks the body so the page can reserve room for the bar', () => {
    draw([info]);
    expect(document.body.classList.contains('has-notice')).toBe(true);
    draw([]);
    expect(document.body.classList.contains('has-notice')).toBe(false);
  });

  it('publishes its measured height, and takes the reserve back when it goes', () => {
    // happy-dom reports offsetHeight 0, so the component deliberately leaves
    // --notice-h unset rather than writing a "0px" that looks measured. Stub
    // a real height to exercise the publishing path.
    const proto = Object.getPrototypeOf(host) as HTMLElement;
    const orig = Object.getOwnPropertyDescriptor(proto, 'offsetHeight');
    Object.defineProperty(proto, 'offsetHeight', { configurable: true, get: () => 34 });
    try {
      draw([info]);
      expect(document.documentElement.style.getPropertyValue('--notice-h')).toBe('34px');
      draw([]);
      expect(document.documentElement.style.getPropertyValue('--notice-h')).toBe('');
    } finally {
      if (orig) Object.defineProperty(proto, 'offsetHeight', orig);
      else delete (proto as unknown as Record<string, unknown>)['offsetHeight'];
    }
  });

  it('names the severity for a screen reader, not just by colour', () => {
    draw([err]);
    expect(bar()!.querySelector('.sr-only')?.textContent).toBe('Error: ');
  });
});
