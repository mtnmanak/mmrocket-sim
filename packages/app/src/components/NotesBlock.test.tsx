// @vitest-environment happy-dom
import { act, useLayoutEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { PrefsProvider, usePrefs } from '../prefs/PrefsContext.js';
import { METRIC_UNITS } from '../prefs/units.js';
import { isAcknowledged, type AckKey } from '../services/warningAck.js';
import { NotesBlock } from './NotesBlock.js';
import type { WarningNote } from './WarningNotes.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PREFS = 'online-openrocket.prefs.v1';
const ack = (type: string, subject: string): AckKey => ({ type, subject: [['name', subject]] });
const note = (text: string, props: Partial<WarningNote> = {}): WarningNote => ({
  kind: 'warning', type: 'MOTOR_TOO_LONG', tier: 'caution', high: false, text, label: text, content: text, ...props,
});
const hard = note('Hard danger', { tier: 'danger', type: 'NO_RECOVERY_DEVICE', ack: ack('NO_RECOVERY_DEVICE', 'rocket') });
const fit = note('Motor fit', { ack: ack('MOTOR_TOO_LONG', 'mount') });
const stability = note('Margin', { type: 'static-margin-over', ack: ack('static-margin-over', 'rocket') });
const info = note('Thick fin', { tier: 'information', type: 'THICK_FIN' });

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function draw(props: Parameters<typeof NotesBlock>[0]) {
  act(() => root.render(<PrefsProvider><NotesBlock {...props} /></PrefsProvider>));
}

function button(name: string) {
  const result = [...host.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === name);
  expect(result, name).toBeDefined();
  return result!;
}

function click(element: HTMLElement) {
  element.focus();
  act(() => element.click());
}

const summaries = () => [...host.querySelectorAll('summary')].map(el => el.textContent);

it('S3b-2 does not move a focused acknowledgement to a surviving note after undo', () => {
  const controls = { acks: [], onChange: vi.fn() };
  draw({ surface: 'design', notes: [fit, stability], controls });
  const removed = button('Acknowledge: Motor fit');
  const surviving = button('Acknowledge: Margin');
  removed.focus();
  draw({ surface: 'design', notes: [stability], controls });
  expect(removed.isConnected).toBe(false);
  expect(button('Acknowledge: Margin')).toBe(surviving);
  expect(document.activeElement).toBe(host.querySelector('.message-caution[tabindex="-1"]'));
  expect(controls.onChange).not.toHaveBeenCalled();
});

describe.each(['results', 'fly', 'design'] as const)('%s notes', surface => {
  it('shows the right header threshold and tier markup in all modes', () => {
    draw({ surface, notes: [] });
    expect(host.querySelector('.notes-header')).toBeNull();
    const designRegion = host.querySelector('.design-notes-danger');
    draw({ surface, notes: [hard] });
    expect(host.querySelector('.notes-header')).toBeNull();
    if (surface === 'design') {
      expect(designRegion?.getAttribute('role')).toBe('alert');
      expect(host.querySelector('.design-notes-danger')).toBe(designRegion);
    }
    draw({ surface, notes: [hard, fit] });
    expect(host.querySelectorAll('.notes-header')).toHaveLength(1);
    const notes = surface === 'fly' ? [hard, fit, stability] : [hard, fit, stability, info];
    draw({ surface, notes });
    expect(host.querySelectorAll('.notes-header')).toHaveLength(1);
    expect(button('Full').getAttribute('aria-pressed')).toBe('true');
    expect(summaries()).toEqual([]);
    expect(host.querySelector('.message-danger > :not(.message-label)')?.textContent).toBe(hard.text);
    click(button('Compact'));
    expect(button('Compact').getAttribute('aria-pressed')).toBe('true');
    expect(summaries()).toEqual(surface === 'fly' ? ['2 cautions — Show'] : ['2 cautions — Show', '1 note — Show']);
    expect(host.querySelector('.message-danger details')).toBeNull();
    click(button('Summary'));
    expect(button('Summary').getAttribute('aria-pressed')).toBe('true');
    expect(summaries()[0]).toBe('1 danger — Show');
    expect(host.querySelector('.message-danger summary')).not.toBeNull();
    draw({ surface, notes: [info] });
    expect(host.querySelector('.notes-header')).not.toBeNull();
    expect(summaries()).toEqual(['1 note — Show']);
  });
});

it('counts two occurrences independently even when they share a note object', () => {
  localStorage.setItem(PREFS, JSON.stringify({ noteMode: 'compact' }));
  draw({ surface: 'results', notes: [fit, fit], previous: { notes: [fit] } });
  expect(summaries()).toEqual(['1 unchanged — Show']);
  expect(host.querySelectorAll('.message-caution > p')).toHaveLength(1);
  expect(host.querySelectorAll('.message-caution details > p')).toHaveLength(1);
});

it('combines a tier count, acknowledgement and mute in one fold in note order', () => {
  localStorage.setItem(PREFS, JSON.stringify({ noteMode: 'summary', mutedNotes: [{ type: fit.type, tier: 'caution' }] }));
  draw({ surface: 'results', notes: [fit, stability, note('Unclassified caution', { type: undefined }), hard, { ...hard }],
    controls: { acks: [stability.ack!, hard.ack!], onChange: vi.fn() } });
  expect(summaries()).toEqual(['2 dangers — Show', '1 caution, 1 acknowledged, 1 muted — Show']);
  const details = host.querySelector<HTMLDetailsElement>('.message-caution details')!;
  click(details.querySelector('summary')!);
  expect(details.open).toBe(true);
  expect([...details.querySelectorAll('p')].map(el => el.firstChild?.textContent))
    .toEqual(['Motor fit', 'Margin', 'Unclassified caution']);
  expect(button('Un-acknowledge: Margin')).toBeDefined();
  expect(button('Unmute this type: Motor length')).toBeDefined();
  expect(host.querySelector('.message-danger button')).toBeNull();
});

it('names notes once in a mixed Information fold, which has no label of its own', () => {
  const old = note('Old note', { tier: 'information', type: 'HighSpeedDeployment', ack: ack('HighSpeedDeployment', 'chute') });
  const controls = { acks: [old.ack!], onChange: vi.fn() };
  draw({ surface: 'results', notes: [old, info], controls });
  expect(summaries()).toEqual(['1 acknowledged note — Show']);
  click(button('Summary'));
  expect(summaries()).toEqual(['1 note, 1 acknowledged — Show']);
});

it('keeps a hard Danger above stored acknowledgements and mutes in every mode', () => {
  localStorage.setItem(PREFS, JSON.stringify({ mutedNotes: [{ type: hard.type, tier: 'danger' }] }));
  draw({ surface: 'results', notes: [hard, fit], controls: { acks: [hard.ack!], onChange: vi.fn(), onAcknowledgeAll: vi.fn() } });
  for (const mode of ['Full', 'Compact', 'Summary']) {
    click(button(mode));
    const danger = host.querySelector('.message-danger')!;
    expect(danger.querySelector('summary')?.textContent ?? null).toBe(mode === 'Summary' ? '1 danger — Show' : null);
    expect(danger.textContent).toContain(hard.text);
    expect(danger.querySelector('button')).toBeNull();
  }
  const open = button('Mute note types…');
  click(open);
  expect(open.getAttribute('aria-expanded')).toBe('true');
  expect(host.querySelector('.notes-mute-panel')?.textContent).toContain("Safety-critical dangers can't be muted.");
  expect(host.querySelectorAll('.notes-mute-panel input')).toHaveLength(1);
});

describe.each(['results', 'fly', 'design'] as const)('%s: a block whose every note is settled', surface => {
  const landing = note('Fast landing', { tier: 'danger', type: 'landing-rate', ack: ack('landing-rate', 'main') });
  const drogue = note('Fast drogue', { tier: 'danger', type: 'drogue-descent', ack: ack('drogue-descent', 'drogue') });
  const controls = (...acks: WarningNote[]) => ({ acks: acks.map(entry => entry.ack!), onChange: vi.fn() });
  const labels = () => [...host.querySelectorAll('.message-label')].map(el => el.textContent?.trim());

  it('loses the Danger and Caution frames and labels, and keeps the counts and the way back', () => {
    draw({ surface, notes: [landing, drogue, fit], controls: controls(landing) });
    expect(host.querySelector('.message-danger summary')?.textContent).toBe('1 acknowledged — Show');
    expect(labels()).toEqual(['⛔ Danger:', '⚠ Caution:']);
    draw({ surface, notes: [landing, drogue, fit], controls: controls(landing, drogue) });
    expect(host.querySelector('.message-danger')).toBeNull();
    expect(labels()).toEqual(['⚠ Caution:']);
    expect(summaries()).toEqual(['2 acknowledged dangers — Show']);
    draw({ surface, notes: [landing, drogue, fit], controls: controls(landing, drogue, fit) });
    expect(host.querySelector('.message-tier')).toBeNull();
    expect(labels()).toEqual([]);
    expect(summaries()).toEqual(['2 acknowledged dangers — Show', '1 acknowledged caution — Show']);
    click(host.querySelector<HTMLElement>('summary')!);
    expect(host.querySelector('.notes-settled details')?.textContent).toContain('Fast landing');
    expect(button('Un-acknowledge: Fast landing')).toBeDefined();
    draw({ surface, notes: [landing, drogue, fit], controls: controls(drogue, fit) });
    expect(host.querySelector('.message-danger > :not(.message-label)')?.firstChild?.textContent).toBe('Fast landing');
  });

  it('keeps the focus when the last open note is acknowledged and taken back', () => {
    function Model() {
      const [acks, setAcks] = useState<AckKey[]>([]);
      return <NotesBlock surface={surface} notes={[landing]} controls={{ acks, onChange: (key, add) => setAcks(add ? [key] : []) }} />;
    }
    act(() => root.render(<PrefsProvider><Model /></PrefsProvider>));
    expect(host.querySelector('.message-danger')).not.toBeNull();
    click(button('Acknowledge: Fast landing'));
    expect(host.querySelector('.message-tier')).toBeNull();
    expect(document.activeElement).toBe(host.querySelector('.notes-settled summary'));
    click(host.querySelector<HTMLElement>('.notes-settled summary')!);
    click(button('Un-acknowledge: Fast landing'));
    expect(host.querySelector('.message-danger')).not.toBeNull();
    expect(document.activeElement).toBe(button('Acknowledge: Fast landing'));
  });

  it('does the same for muted notes, and in Summary, where an open Danger keeps its red count', () => {
    localStorage.setItem(PREFS, JSON.stringify({ noteMode: 'summary', mutedNotes: [{ type: 'drogue-descent', tier: 'danger' }] }));
    draw({ surface, notes: [landing, drogue], controls: controls() });
    expect(host.querySelector('.message-danger summary')?.textContent).toBe('1 danger, 1 muted — Show');
    draw({ surface, notes: [landing, drogue], controls: controls(landing) });
    expect(host.querySelector('.message-tier')).toBeNull();
    expect(summaries()).toEqual(['1 acknowledged danger, 1 muted — Show']);
    draw({ surface, notes: [drogue], controls: controls() });
    expect(host.querySelector('.message-tier')).toBeNull();
    expect(summaries()).toEqual(['1 muted danger — Show']);
  });

  it('keeps the frame of a Danger that cannot be acknowledged, and of Cautions only Compact folded', () => {
    localStorage.setItem(PREFS, JSON.stringify({ noteMode: 'compact' }));
    draw({ surface, notes: [hard, landing, fit, stability], previous: { notes: [fit, stability] }, controls: controls(hard, landing, stability) });
    expect(host.querySelector('.message-danger')?.textContent).toContain('Hard danger');
    expect(host.querySelector('.message-danger summary')?.textContent).toBe('1 acknowledged — Show');
    expect(host.querySelector('.message-caution summary')?.textContent).toBe('1 unchanged, 1 acknowledged — Show');
    expect(host.querySelector('.notes-settled')).toBeNull();
  });
});

it('keeps the open mixed fold through acknowledgement and unit changes', () => {
  const a = note('Unchanged A', { ack: ack('MOTOR_TOO_LONG', 'A') });
  const b = note('Unchanged B');
  const c = note('Unchanged C');
  const d = note('Unchanged D');
  const e = note('Unchanged E');
  const previous = { notes: [a, b, c, d, e] };
  localStorage.setItem(PREFS, JSON.stringify({ noteMode: 'compact' }));
  function Model() {
    const [acks, setAcks] = useState<AckKey[]>([]);
    const { editPrefs } = usePrefs();
    return <>
      <NotesBlock surface="results" previous={previous} notes={[a, b, c, d, e]}
        controls={{ acks, onChange: (key, add) => setAcks(add ? [key] : []) }} />
      <button onClick={() => editPrefs(latest => ({ ...latest, units: METRIC_UNITS }))}>Metric</button>
    </>;
  }
  act(() => root.render(<PrefsProvider><Model /></PrefsProvider>));
  expect(summaries()).toEqual(['5 unchanged — Show']);
  const details = host.querySelector('details')!;
  const summary = details.querySelector('summary')!;
  click(summary);
  expect(summaries()).toEqual(['5 unchanged — Hide']);
  click(button('Acknowledge: Unchanged A'));
  expect(summaries()).toEqual(['4 unchanged, 1 acknowledged — Hide']);
  expect(document.activeElement).toBe(summary);
  click(button('Metric'));
  expect(host.querySelector('details')).toBe(details);
  expect(details.open).toBe(true);
  click(button('Un-acknowledge: Unchanged A'));
  expect(document.activeElement).toBe(button('Acknowledge: Unchanged A'));
  click(button('Full'));
  expect(host.querySelector('details')).toBeNull();
  click(button('Compact'));
  expect(host.querySelector('details')?.open).toBe(true);
});

it('keeps keyboard focus in the mute panel, and moves it to the tier or the disclosure when a control goes', () => {
  draw({ surface: 'results', notes: [fit, stability, hard] });
  const disclosure = button('Mute note types…');
  click(disclosure);
  const checkbox = host.querySelector<HTMLInputElement>('input[aria-label="Mute Motor length"]')!;
  expect(host.querySelector('.notes-mute-panel li')?.textContent).toContain('Motor length (1)');
  click(checkbox);
  expect(document.activeElement).toBe(checkbox);
  const tier = host.querySelector('.message-caution')!;
  const summary = tier.querySelector('summary')!;
  expect(summary.textContent).toBe('1 muted — Show');
  click(summary);
  click(button('Unmute this type: Motor length'));
  expect(tier.querySelector('details')).toBeNull();
  expect(document.activeElement).toBe(tier);
  click(checkbox);
  click(checkbox);
  expect(checkbox.checked).toBe(false);
  expect(document.activeElement).toBe(checkbox);
  act(() => {
    checkbox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(disclosure.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(disclosure);
});

it.each([fit, { ...info, railFit: true }])('moves focus to the only note when Full takes the row away', lone => {
  localStorage.setItem(PREFS, JSON.stringify({ noteMode: 'summary' }));
  draw({ surface: 'design', notes: [lone] });
  click(button('Mute note types…'));
  click(button('Full'));
  expect(host.querySelector('.notes-controls')).toBeNull();
  expect(document.activeElement).toBe(host.querySelector('.file-note'));
  expect(document.activeElement?.textContent).toContain(lone.text);
  draw({ surface: 'design', notes: [lone, stability] });
  expect(host.querySelector('.notes-mute-panel')).toBeNull();
});

it('does not reopen the mute panel after an edit took its row away', () => {
  draw({ surface: 'design', notes: [fit, stability] });
  click(button('Mute note types…'));
  expect(host.querySelector('.notes-mute-panel')).not.toBeNull();
  draw({ surface: 'design', notes: [fit] });
  expect(host.querySelector('.notes-controls')).toBeNull();
  draw({ surface: 'design', notes: [fit, stability] });
  expect(host.querySelector('.notes-mute-panel')).toBeNull();
  expect(button('Mute note types…').getAttribute('aria-expanded')).toBe('false');
});

it('keeps the focus in the row when another flight arrives, and starts it with everything closed', () => {
  localStorage.setItem(PREFS, JSON.stringify({ noteMode: 'compact' }));
  const controls = { acks: [], onChange: vi.fn() };
  draw({ surface: 'results', flight: 'first', notes: [hard, fit, stability], controls });
  click(host.querySelector('summary')!);
  click(button('Mute note types…'));
  const checkbox = host.querySelector<HTMLInputElement>('input[aria-label="Mute Motor length"]')!;
  checkbox.focus();
  // The same flight drawn again keeps what is open.
  draw({ surface: 'results', flight: 'first', notes: [hard, fit, stability], controls });
  expect(document.activeElement).toBe(checkbox);
  expect(host.querySelector('details')?.open).toBe(true);
  draw({ surface: 'results', flight: 'second', notes: [hard, fit, stability], controls });
  expect(host.querySelector('.notes-mute-panel')).toBeNull();
  expect(host.querySelector('details')?.open).toBe(false);
  expect(document.activeElement).toBe(host.querySelector('.notes-header'));
  const mode = button('Compact');
  mode.focus();
  const acknowledge = host.querySelector('[data-ack-index]');
  draw({ surface: 'results', flight: 'third', notes: [hard, stability, fit], controls });
  expect(document.activeElement).toBe(mode);
  expect(host.contains(acknowledge)).toBe(false);
});

it('moves the focus on when an update takes away its control or the whole row, and never takes it from elsewhere', () => {
  const main = document.body.appendChild(document.createElement('main'));
  onTestFinished(() => main.remove());
  main.tabIndex = -1;
  main.append(host);
  for (const surface of ['design', 'results'] as const) {
    const behind = () => surface === 'design' ? host.querySelector('#design-notes') : main;
    draw({ surface, notes: [fit, stability] });
    click(button('Mute note types…'));
    host.querySelector<HTMLInputElement>('input[aria-label="Mute Motor length"]')!.focus();
    draw({ surface, notes: [stability, stability] });
    expect(document.activeElement).toBe(host.querySelector('.notes-header'));
    draw({ surface, notes: [stability] });
    expect(host.querySelector('.notes-controls')).toBeNull();
    expect(document.activeElement).toBe(behind());
    // Focus that left the row by itself stays where it is when the row goes.
    draw({ surface, notes: [fit, stability] });
    button('Compact').focus();
    button('Compact').blur();
    draw({ surface, notes: [stability] });
    expect(document.activeElement).toBe(document.body);
    // Switching to another window blurs the control but leaves it the active element.
    draw({ surface, notes: [fit, stability] });
    const compact = button('Compact');
    compact.focus();
    act(() => { compact.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    expect(document.activeElement).toBe(compact);
    draw({ surface, notes: [stability] });
    expect(document.activeElement).toBe(behind());
    act(() => root.render(null));
  }
  // With nothing around the notes that can take the focus, it is lost, and a later flight must not take it either.
  main.removeAttribute('tabindex');
  draw({ surface: 'fly', notes: [fit, stability] });
  button('Compact').focus();
  draw({ surface: 'fly', notes: [stability] });
  expect(document.activeElement).toBe(document.body);
  draw({ surface: 'fly', notes: [fit, stability] });
  expect(document.activeElement).toBe(document.body);
});

it('moves the focus from a note that another flight or an update takes away, without scrolling the page', () => {
  const main = document.body.appendChild(document.createElement('main'));
  onTestFinished(() => main.remove());
  main.tabIndex = -1;
  main.append(host);
  localStorage.setItem(PREFS, JSON.stringify({ noteMode: 'compact', mutedNotes: [{ type: stability.type, tier: 'caution' }] }));
  const controls = { acks: [], onChange: vi.fn() };
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  onTestFinished(() => focus.mockRestore());
  for (const inside of ['summary', '[data-ack-index]', '[aria-label^="Unmute this type"]']) {
    draw({ surface: 'results', flight: 'first', notes: [hard, fit, stability], controls });
    click(host.querySelector('summary')!);
    host.querySelector<HTMLElement>(`.message-caution ${inside}`)!.focus();
    expect(host.querySelector('.message-caution')!.contains(document.activeElement)).toBe(true);
    focus.mockClear();
    draw({ surface: 'results', flight: 'second', notes: [hard, fit, stability], controls });
    expect(document.activeElement).toBe(host.querySelector('.notes-header'));
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
  }
  // One note in Full has no row: the focus goes to what holds the notes.
  localStorage.setItem(PREFS, JSON.stringify({ noteMode: 'full' }));
  act(() => root.render(null));
  draw({ surface: 'design', notes: [fit], controls });
  host.querySelector<HTMLElement>('[data-ack-index]')!.focus();
  draw({ surface: 'design', notes: [], controls });
  expect(document.activeElement).toBe(host.querySelector('#design-notes'));
});

it('never takes the focus back once it has left the notes', () => {
  const elsewhere = document.body.appendChild(document.createElement('button'));
  onTestFinished(() => elsewhere.remove());
  function Grab() {
    useLayoutEffect(() => { elsewhere.focus(); }, []);
    return null;
  }
  const show = (grab: boolean, notes: WarningNote[]) => act(() => root.render(
    <PrefsProvider>{grab && <Grab />}<NotesBlock surface="design" notes={notes} /></PrefsProvider>));
  localStorage.setItem(PREFS, JSON.stringify({ noteMode: 'summary' }));
  // Full takes the row away and moves the focus to the only note. The reader then leaves it.
  show(false, [fit]);
  click(button('Full'));
  const lone = host.querySelector<HTMLElement>('.file-note')!;
  expect(document.activeElement).toBe(lone);
  lone.blur();
  show(false, [fit, stability]);
  expect(document.activeElement).toBe(document.body);
  // A dialog takes the focus in the same update that removes the control, and closes later.
  button('Compact').focus();
  show(true, [fit]);
  expect(document.activeElement).toBe(elsewhere);
  elsewhere.blur();
  show(false, [fit, stability]);
  expect(document.activeElement).toBe(document.body);
});

it('offers no mute for a comment whose level the flight did not record', () => {
  const old = note('Opening speed of an old flight', { kind: 'comment', type: 'opening-speed', tier: 'information' });
  const offered = () => [...host.querySelectorAll('.notes-mute-panel li > span')].map(el => el.textContent);
  draw({ surface: 'results', notes: [old, fit], levelsKnown: false });
  click(button('Mute note types…'));
  expect(offered()).toEqual(['Motor length (1)']);
  draw({ surface: 'results', notes: [old, fit] });
  expect(offered()).toEqual(['Recovery opening speed (1)', 'Motor length (1)']);
});

it('forgets a focus request when another flight arrives', () => {
  localStorage.setItem(PREFS, JSON.stringify({ mutedNotes: [{ type: fit.type, tier: 'caution' }] }));
  const focusable = () => host.querySelector('.message-caution')!.hasAttribute('tabindex');
  draw({ surface: 'results', flight: 'first', notes: [fit, stability] });
  click(host.querySelector('summary')!);
  click(button('Unmute this type: Motor length'));
  expect(focusable()).toBe(true);
  draw({ surface: 'results', flight: 'imported', notes: [fit, stability], readOnly: true });
  expect(focusable()).toBe(false);
});

it('leaves an imported flight out of the mutes', () => {
  localStorage.setItem(PREFS, JSON.stringify({ mutedNotes: [{ type: fit.type, tier: 'caution' }] }));
  draw({ surface: 'results', notes: [fit, stability] });
  expect(summaries()).toEqual(['1 muted — Show']);
  draw({ surface: 'results', notes: [fit, stability], readOnly: true });
  expect(summaries()).toEqual([]);
  expect(host.querySelectorAll('.message-caution > p')).toHaveLength(2);
});

it('folds, counts and mutes the rail-fit list on Design under its own heading', () => {
  const select = vi.fn<(text: string) => void>();
  const rail = (text: string) => note(text, { tier: 'information', type: 'rail-fin-inline', railFit: true,
    content: <>{text} <button type="button" onClick={() => select(text)}>Select “{text}”</button></> });
  const heading = 'Rail fit on the pad (the parts’ angles; no flight number changes):';
  const region = () => host.querySelector('.rail-fit-alert[role="status"]')!;
  draw({ surface: 'design', notes: [] });
  const mounted = region();
  expect(mounted.textContent).toBe('');
  draw({ surface: 'design', notes: [info, rail('Fin A'), rail('Fin B')] });
  expect(region()).toBe(mounted);
  expect(region().querySelector('.rail-fit-findings')?.id).toBe('');
  expect([...region().querySelectorAll('.rail-fit-findings > ul > li')].map(li => li.textContent))
    .toEqual(['Fin A Select “Fin A”', 'Fin B Select “Fin B”']);
  expect(host.querySelector('.design-notes-information')?.textContent).toBe(info.text);
  for (const mode of ['Compact', 'Summary']) {
    click(button(mode));
    expect(region().textContent).toContain(heading);
    expect(region().querySelector('.rail-fit-findings > ul')).toBeNull();
    expect(region().querySelector('summary')?.textContent).toBe('2 notes — Show');
    expect(region().querySelectorAll('details > ul > li')).toHaveLength(2);
    click(region().querySelector('summary')!);
    click(button('Select “Fin B”'));
    expect(select).toHaveBeenLastCalledWith('Fin B');
    select.mockClear();
    click(region().querySelector('summary')!);
  }
  click(button('Full'));
  click(button('Mute note types…'));
  click(host.querySelector<HTMLInputElement>('input[aria-label="Mute Fin in line with a rail button"]')!);
  expect(summaries()).toEqual(['2 muted notes — Show']);
  click(region().querySelector('summary')!);
  click(button('Unmute this type: Fin in line with a rail button'));
  expect(document.activeElement).toBe(region().querySelector('.rail-fit-findings'));
  expect(region().querySelectorAll('.rail-fit-findings > ul > li')).toHaveLength(2);
});

it('says so when none of the notes can be muted', () => {
  const panel = () => host.querySelector('.notes-mute-panel')?.textContent;
  const untyped = note('Older note', { type: undefined });
  draw({ surface: 'results', notes: [untyped, { ...untyped }] });
  click(button('Mute note types…'));
  expect(panel()).toContain('None of these notes can be muted.');
  draw({ surface: 'results', notes: [untyped, fit] });
  expect(panel()).not.toContain('None of these notes');
  draw({ surface: 'results', notes: [untyped, hard] });
  expect(panel()).toContain("Safety-critical dangers can't be muted.");
  expect(panel()).not.toContain('None of these notes');
});

it('counts folded eligible notes but excludes acknowledged, muted or deleted subjects', () => {
  const notes = [fit, stability, note('Fit twice', { ack: ack('MOTOR_TOO_LONG', 'two') }), hard,
    note('Deleted part', { ack: ack('MOTOR_TOO_LONG', 'deleted') }), note('Eligible other', { type: 'ground-wind', ack: ack('ground-wind', 'launch') })];
  const all = vi.fn();
  localStorage.setItem(PREFS, JSON.stringify({ noteMode: 'summary' }));
  const controls = {
    acks: [stability.ack!], canAcknowledge: (key: AckKey) => key.subject[0]?.[1] !== 'deleted',
    onChange: vi.fn(), onAcknowledgeAll: all,
  };
  draw({ surface: 'results', notes: [fit, hard, stability], controls });
  expect(host.querySelector('.notes-header')?.textContent).not.toContain('Acknowledge all');
  draw({ surface: 'results', notes: [fit, hard, notes[2]!], controls });
  expect(button('Acknowledge all (2)')).toBeDefined();
  draw({ surface: 'results', notes, controls });
  click(button('Acknowledge all (3)'));
  expect(all).toHaveBeenCalledExactlyOnceWith([notes[0]!.ack, notes[2]!.ack, notes[5]!.ack]);
  expect(document.activeElement).toBe(host.querySelector('.notes-header'));
  click(button('Mute note types…'));
  click(host.querySelector<HTMLInputElement>('input[aria-label="Mute Motor length"]')!);
  expect(host.querySelector('.notes-header')?.textContent).not.toContain('Acknowledge all');
  draw({ surface: 'results', notes, controls: { ...controls, acks: notes.flatMap(n => n.ack && !isAcknowledged(controls.acks, n.ack) ? [n.ack] : []) } });
  expect(host.querySelector('.notes-header')?.textContent).not.toContain('Acknowledge all');
});

it('stores the highest tier once and brings a type back if it becomes more serious', () => {
  const low = note('Usual descent', { type: 'landing-rate', tier: 'information' });
  const medium = note('Fast descent', { type: 'landing-rate' });
  const high = note('Dangerous descent', { type: 'landing-rate', tier: 'danger' });
  draw({ surface: 'results', notes: [low, medium] });
  click(button('Mute note types…'));
  expect(host.querySelectorAll('input[aria-label="Mute Landing rate"]')).toHaveLength(1);
  expect(host.querySelector('.notes-mute-panel li')?.textContent).toContain('Landing rate (2)');
  click(host.querySelector<HTMLInputElement>('input[aria-label="Mute Landing rate"]')!);
  expect(JSON.parse(localStorage.getItem(PREFS)!).mutedNotes).toEqual([{ type: 'landing-rate', tier: 'caution' }]);
  draw({ surface: 'results', notes: [low, medium, high] });
  expect(summaries()).toEqual(['1 muted caution — Show', '1 muted note — Show']);
  expect(host.querySelector('.message-danger > p')?.textContent).toBe(high.text);
});

it.each([{ surface: 'fly' }, { surface: 'design' }, { surface: 'results', readOnly: true }] as const)('keeps the tip off $surface', props => {
  draw({ ...props, notes: Array.from({ length: 7 }, (_, i) => note(`Note ${i}`)) });
  expect(host.querySelector('.notes-header')).not.toBeNull();
  expect(host.querySelector('.notes-tip')).toBeNull();
});

it.each(['Try Compact', 'No thanks'])('saves the tip dismissal after %s', label => {
  const notes = Array.from({ length: 7 }, (_, i) => note(`Note ${i}`));
  draw({ surface: 'results', notes: notes.slice(1) });
  expect(host.querySelector('.notes-tip')).toBeNull();
  draw({ surface: 'results', notes });
  expect(host.querySelector('.notes-tip')?.textContent).toContain('Many notes? Try Compact');
  expect(host.querySelector('.notes-tip [role]')).toBeNull();
  for (const mode of ['Compact', 'Summary']) {
    click(button(mode));
    expect(host.querySelector('.notes-tip')).toBeNull();
  }
  click(button('Full'));
  click(button(label));
  expect(document.activeElement).toBe(host.querySelector('.notes-header'));
  const stored = JSON.parse(localStorage.getItem(PREFS)!);
  expect(stored.noteMode).toBe(label === 'Try Compact' ? 'compact' : 'full');
  expect(stored.noteHintSeen).toBe(true);
  act(() => root.unmount());
  root = createRoot(host);
  draw({ surface: 'results', notes });
  click(button('Full'));
  expect(host.querySelector('.notes-tip')).toBeNull();
});
