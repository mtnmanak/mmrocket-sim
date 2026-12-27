// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NumField } from './NumField.js';
import { fmtFieldValue, LOCALE_DECIMAL_COMMA, siToUi, uiToSi, UNITS, type Quantity } from '../prefs/units.js';
import { PrefsProvider, usePrefs } from '../prefs/PrefsContext.js';

/**
 * NumField is the single numeric input every dimension in the app passes
 * through — 23 call sites, including the generic renderer that draws every
 * field in the property panel. It had no test file at all, so nothing caught a
 * regression on the path from a keystroke to a physical dimension, and `npm
 * test` is the deploy gate.
 *
 * Rendered through react-dom's own root API with React's `act` — no
 * @testing-library in this workspace (see SiteBand.test.tsx).
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let commits: (number | null)[];

type Props = Parameters<typeof NumField>[0];

/**
 * A fresh `key` per `render()`: every case starts from a newly mounted field,
 * so one case's focus cannot leak into the next. `rerender()` keeps the SAME
 * element, which is what the parent panel does when the selection, an undo or
 * a unit switch hands the field a new value — the case the draft used to
 * survive (audit 2026-09-22), pinned in "a spinner click leaves no draft".
 */
let seq = 0;
let current: Partial<Props> = {};
/** Re-render with each committed value, the way every real call site does. */
let controlled = false;

const element = () => (
  <NumField
    key={seq}
    value={undefined}
    onCommit={(v) => {
      commits.push(v);
      // Already inside the act() that dispatched the event.
      if (controlled) { current = { ...current, value: v ?? undefined }; root.render(element()); }
    }}
    {...current}
  />
);

const mount = () => act(() => { root.render(element()); });

const render = (props: Partial<Props> = {}, opts: { controlled?: boolean } = {}) => {
  commits = [];
  seq += 1;
  controlled = opts.controlled ?? false;
  current = props;
  mount();
};

/** Same element, new props — as a parent re-render. */
const rerender = (props: Partial<Props>) => {
  current = { ...current, ...props };
  mount();
};

const input = (): HTMLInputElement => host.querySelector('input')!;
const spinners = (): HTMLButtonElement[] => [...host.querySelectorAll('button')];

const focus = () => act(() => input().focus());
const blur = () => act(() => input().blur());
const focused = () => document.activeElement === input();

/**
 * Native setter + input event — how React sees a real keystroke. A keystroke
 * only reaches a focused input, so it focuses first when nothing has.
 */
const type = (value: string) => {
  if (!focused()) focus();
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input(), value);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
};

/** A key press, which likewise only reaches a focused input. */
const key = (k: string) => {
  if (!focused()) focus();
  act(() => {
    input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  });
};

const finishDraft = (...values: string[]) => {
  values.forEach(type);
  blur();
};

it.each(['75', '75x', '-', '.', ''])('Dec21:S3b-b3 rolls back a live prefix on Enter before ending the edit (%j)', end => {
  const valuesAtEnd: (number | undefined)[] = [];
  render({ value: 6, max: 60, onEditEnd: () => valuesAtEnd.push(current.value) }, { controlled: true });
  type('7');
  expect(current.value).toBe(7);
  type(end);
  key('Enter');
  expect(commits).toEqual([7, 6]);
  expect(valuesAtEnd).toEqual([6]);
  expect(input().value).toBe('6');
});

it.each([
  [['450', '450mm', '456mm'], 456], [['12.5', '12.5.'], 12.5], [['480mm'], 500], [['2 in'], 500], [['500 mm'], 500], [['450mm', '999mm'], 500], [['450', '45', ''], 500],
  [['1', '10', '10 ', '10 0', '10 00'], 500], [['1 50'], 500], [['0x10'], 500], [['100/2'], 500], [['7', 'abc'], 500], [['12', '12 1/2'], 500],
] as [string[], number][])('Dec21:S3b-b3 keeps the number in front of a unit, and no part of any other text (%j)', (drafts, stored) => {
  render({ value: 500, max: 600 }, { controlled: true });
  finishDraft(...drafts);
  expect(current.value).toBe(stored);
  expect(input().value).toBe(String(stored));
  expect(input().getAttribute('aria-invalid')).toBeNull();
});

it('Dec21:S3b-b3 restores a blank nullable field and preserves an outside update', () => {
  render({ value: undefined, nullable: true, max: 60 }, { controlled: true });
  finishDraft('7', '75');
  expect(commits).toEqual([7, null]);
  expect(input().value).toBe('');

  type('7');
  rerender({ value: 32 });
  finishDraft('75');
  expect(input().value).toBe('32');
});

it('Dec21:S3b-b3 keeps a focused arrow step before refused typing', () => {
  render({ value: 6, max: 60 }, { controlled: true });
  key('ArrowUp');
  finishDraft('8', '85');
  expect(commits).toEqual([7, 8, 7]);
});

it('Dec21:S3b-b3 never sends null to a non-nullable field with no starting number', () => {
  render({ value: undefined, max: 60 }, { controlled: true });
  finishDraft('7', '75');
  expect(commits).toEqual([7]);
});

it('Dec21:S3b-b3 starts a fresh transaction if typing resumes after an outside edit', () => {
  let checkpoint: number | undefined;
  const rolledBack: (number | undefined)[] = [];
  render({ value: 6, max: 60, onEditStart: () => { checkpoint = current.value; },
    onEditRollback: () => {
      rolledBack.push(checkpoint);
      current = { ...current, value: checkpoint };
      root.render(element());
      return true;
    } }, { controlled: true });
  type('7');
  rerender({ value: 32 });
  finishDraft('8', '85');
  expect(rolledBack).toEqual([32]);
  expect(commits).toEqual([7, 8]);
});

it.each(['onEditRollback', 'onEditCancel'] as const)('Dec21:S3b-b4 falls through when %s cannot restore', handler => {
  const restored: unknown[] = [];
  render({ value: 6, max: 60, [handler]: () => false,
    restore: { value: 'original', apply: before => restored.push(before) } }, { controlled: true });
  finishDraft('7', '75');
  expect(restored).toEqual(['original']);
  expect(commits).toEqual([7]);

  render({ value: 6, max: 60, [handler]: () => false }, { controlled: true });
  finishDraft('7', '75');
  expect(commits).toEqual([7, 6]);
});

it('Dec21:S3b-b3 discards the old rollback value across a unit switch', () => {
  let switchUnit!: () => void;
  function Field() {
    const { prefs, editPrefs } = usePrefs();
    const [si, setSi] = useState(0.06);
    const unit = prefs.units.length;
    switchUnit = () => { editPrefs(latest => ({ ...latest, units: { ...latest.units, length: 'cm' } })); };
    return <NumField value={siToUi('length', unit, si)} max={siToUi('length', unit, 0.06)}
      restore={{ value: si, apply: setSi }}
      onCommit={v => { if (v !== null) setSi(uiToSi('length', unit, v)); }} />;
  }
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { length: 'mm' } }));
  act(() => root.render(<PrefsProvider><Field /></PrefsProvider>));
  type('7');
  type('75');
  act(switchUnit);
  blur();
  expect(input().value).toBe('0.7');
});

it.each([{ isComposing: true }, { keyCode: 229 }])('Dec21:S3d-b9 leaves numeric editing keys to the IME (%j)', flags => {
  render({ value: 12, step: 1, onEditCancel: () => { throw new Error('IME cancelled the edit'); } });
  focus();
  for (const k of ['ArrowUp', 'ArrowDown', 'Enter', 'Escape']) {
    const event = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...flags });
    act(() => { input().dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(false);
    expect(focused()).toBe(true);
    expect(commits).toEqual([]);
  }
  key('ArrowUp');
  expect(commits).toEqual([13]);
});
/** A spinner click. ▴/▾ preventDefault their mousedown, so this never focuses. */
const click = (btn: HTMLButtonElement) => act(() => {
  btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
});

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

it('N005 changes resting precision without committing or truncating focused text', () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ fieldPrecision: 4 }));
  let choose!: (p: 3 | 4) => void;
  function Field() {
    const { editPrefs } = usePrefs();
    choose = (fieldPrecision) => editPrefs(latest => ({ ...latest, fieldPrecision }));
    return <NumField value={1.06251234567} onCommit={(v) => commits.push(v)} />;
  }
  commits = [];
  act(() => root.render(<PrefsProvider><Field /></PrefsProvider>));
  expect(input().value).toBe('1.0625');
  focus();
  expect(input().value).toBe('1.06251234567');
  act(() => choose(3));
  expect(input().value).toBe('1.06251234567');
  blur();
  expect(input().value).toBe('1.063');
  expect(commits).toEqual([]);
  localStorage.clear();
});

it('UI r4d keeps a snapped bound alias valid after the precision preference changes', () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ fieldPrecision: 3 }));
  let choose!: (p: 3 | 4) => void;
  let value = 1;
  function Field() {
    const { editPrefs } = usePrefs();
    choose = (fieldPrecision) => editPrefs(latest => ({ ...latest, fieldPrecision }));
    return <NumField value={value} max={Math.PI} onCommit={(v) => { if (v !== null) value = v; commits.push(v); }} />;
  }
  commits = [];
  act(() => root.render(<PrefsProvider><Field /></PrefsProvider>));
  focus();
  type('3.142');
  expect(commits).toEqual([Math.PI]);
  blur();
  act(() => choose(4));
  focus();
  expect(input().getAttribute('aria-invalid')).not.toBe('true');
  blur();
  expect(commits).toEqual([Math.PI]);
  localStorage.clear();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('NumField — typing', () => {
  const unitCases = (Object.keys(UNITS) as Quantity[]).flatMap(quantity =>
    UNITS[quantity].map(unit => [quantity, unit.symbol] as const));

  it.each(unitCases)('N005 round-trip editing in %s %s removes the intended digit', (quantity, symbol) => {
    let storedSi: number | undefined;
    commits = [];
    const draw = () => root.render(<NumField
      value={storedSi === undefined ? undefined : siToUi(quantity, symbol, storedSi)}
      allowNegative
      onCommit={v => {
        commits.push(v);
        if (v !== null) storedSi = uiToSi(quantity, symbol, v);
        draw();
      }}
    />);
    act(draw);
    for (const text of ['0.1', '1.1', '15.2', '0.0625', '-40', '98.6', '101.325', '-0.1', '0.01', '0.001', '-0.001',
      '1.23456789012', '0.123456789012']) {
      commits = [];
      type(text);
      expect(input().value).toBe(text);
      expect(commits).toEqual([Number(text)]);
      const stored = storedSi;
      blur();
      focus();
      expect(input().value, text).toBe(text);
      expect(input().getAttribute('aria-invalid')).toBeNull();
      expect(commits).toEqual([Number(text)]);
      expect(storedSi).toBe(stored);
      // happy-dom dispatches keys but does not apply the browser's text deletion.
      key('Backspace');
      type(input().value.slice(0, -1));
      expect(input().value).toBe(text.slice(0, -1));
      expect(commits).toEqual([Number(text), Number(text.slice(0, -1))]);
      blur();
    }
  });

  it('never commits a hex, binary or octal number (closure audit of v0.194, row C)', () => {
    render();
    for (const text of ['0x10', '0X1F', '0b110', '0o7']) {
      type(text);
      expect(commits.filter((v) => v !== null), text).toEqual([]);
      expect(input().getAttribute('aria-invalid'), text).toBe('true');
    }
    type('16');
    expect(commits.filter((v) => v !== null)).toEqual([16]);
  });

  it.each([
    [70.00000000000001, '70'],
    [0.30000000000000004, '0.3'],
    [0.7000000000000001, '0.7'],
  ])('N005 strips supplied conversion noise on focus: %s', (value, text) => {
    render({ value });
    focus();
    expect(input().value).toBe(text);
    blur();
    expect(commits).toEqual([]);
  });

  it.each([
    ['length', 'mm', 0.07, '70'],
    ['length', 'mm', 0.0003, '0.3'],
    ['length', 'cm', 0.07, '7'],
    ['length', 'in', 0.7 * 0.0254, '0.7'],
    ['length', 'in', 1.4 * 0.0254, '1.4'],
    ['temperature', '°C', 15.2 + 273.15, '15.2'],
  ] as const)('N005 strips conversion noise on focus: %s %s %s', (quantity, symbol, si, text) => {
    render({ value: siToUi(quantity, symbol, si) });
    focus();
    expect(input().value).toBe(text);
    expect(input().getAttribute('aria-invalid')).toBeNull();
    blur();
    expect(commits).toEqual([]);
  });

  it.each([
    [1.4210854715202004e-14, '0'],
    [0.009999999999990905, '0.01'],
    [-0.0009999999999763531, '-0.001'],
  ])('N005 strips affine noise near zero on focus (°F round trips): %s', (value, text) => {
    render({ value });
    focus();
    expect(input().value).toBe(text);
    blur();
    expect(commits).toEqual([]);
  });

  it.each([1.06251234567, 1.23456789012, 0.000000667, 1.5e-6])(
    'N005 retains meaningful focused precision and small values: %s', (value) => {
      render({ value });
      focus();
      expect(input().value).toBe(String(value));
      blur();
      expect(commits).toEqual([]);
    });

  it('N005 backspace after focusing a converted 70 mm edits the intended digit', () => {
    render({ value: 70.00000000000001 }, { controlled: true });
    focus();
    type(input().value.slice(0, -1));
    expect(input().value).toBe('7');
    expect(commits).toEqual([7]);
  });

  it('N005 keeps longer typed drafts exact and never commits focus formatting', () => {
    render({ value: 1 }, { controlled: true });
    const text = '1.2345678901234567';
    type(text);
    expect(input().value).toBe(text);
    expect(commits).toEqual([Number(text)]);
    blur();
    focus();
    // Refocusing what was just typed shows it as typed, all its digits.
    expect(input().value).toBe(text);
    blur();
    expect(current.value).toBe(Number(text));
    expect(commits).toEqual([Number(text)]);
  });

  it('fixup3: ordinary live-commit fields retain their Escape and blur behavior', () => {
    let ended = 0;
    render({ value: 1, onEditEnd: () => { ended++; } }, { controlled: true });
    type('9');
    key('Escape');
    expect(input().value).toBe('9');
    expect(focused()).toBe(true);
    expect(commits).toEqual([9]);
    blur();
    expect(ended).toBe(1);
  });

  it('fixup3: cancellation skips stale blur finalization and allows the next normal gesture', () => {
    let ended = 0;
    render({ value: 1, onEditCancel: () => rerender({ value: 1 }), onEditEnd: () => { ended++; } }, { controlled: true });
    type('9');
    key('Escape');
    expect(input().value).toBe('1');
    expect(focused()).toBe(false);
    expect(ended).toBe(0);
    type('3');
    key('Enter');
    expect(input().value).toBe('3');
    expect(ended).toBe(1);
  });

  it('N005 review: a cancelled nearby edit is not remembered on refocus', () => {
    render({ value: 1.23456789, onEditCancel: () => rerender({ value: 1.23456789 }) }, { controlled: true });
    type('1.234567891');
    key('Escape');
    focus();
    expect(input().value).toBe('1.23456789');
    blur();
  });

  it('N005 review: a nearby value supplied from elsewhere is not shown as the typed one', () => {
    render({ value: 1 }, { controlled: true });
    type('1.234567891');
    blur();
    rerender({ value: 1.23456789 });
    focus();
    expect(input().value).toBe('1.23456789');
    blur();
  });

  it('flags and refuses a conversion overflow, including with clampToMax', () => {
    render({ value: 2, max: 10, clampToMax: true, validate: (v) => Number.isFinite(v * 1000) });
    type('1e306');
    expect(commits).toEqual([]);
    expect(input().className).toBe('num-invalid');
    expect(input().getAttribute('aria-invalid')).toBe('true');
    type('3');
    expect(commits).toEqual([3]);
    expect(input().hasAttribute('aria-invalid')).toBe(false);
  });

  it('shows a committed value capped at 3 decimals, full precision on focus', () => {
    render({ value: 12.3456789 });
    expect(input().value).toBe('12.346');
    focus();
    expect(input().value).toBe('12.3456789');
  });

  it('keeps three significant figures where three decimals would round a value away', () => {
    // Audit 2026-09-22: in metres a 0.4 mm wall is 0.0004, and at a flat three
    // decimals the unfocused box showed "0" for a wall that is there.
    render({ value: 0.0004 });
    expect(input().value).toBe('0.0004');
    render({ value: 0.0123456 });
    expect(input().value).toBe('0.0123');
    // 0.1 and up read exactly as the three-decimal cap always did.
    render({ value: 0.1234567 });
    expect(input().value).toBe('0.123');
    render({ value: 1219.25 });
    expect(input().value).toBe('1219.25');
    render({ value: 0 });
    expect(input().value).toBe('0');
  });

  it('commits every draft that parses', () => {
    render({ value: 1 });
    type('2.5');
    expect(commits).toEqual([2.5]);
  });

  it('treats "-", "." and "-." as incomplete: no commit, no error styling', () => {
    render({ value: 1, allowNegative: true });
    for (const t of ['-', '.', '-.']) {
      type(t);
      expect(input().className).not.toBe('num-invalid');
    }
    expect(commits).toEqual([]);
  });

  it('refuses non-finite drafts — "1e400", "Infinity", "NaN"', () => {
    // Number('1e400') is Infinity and Number('NaN') is NaN; either one reaching
    // a dimension NaNs the whole rocket's mass and CG, so they must not commit.
    for (const t of ['1e400', 'Infinity', 'NaN']) {
      render({ value: 1 });
      type(t);
      expect(commits, t).toEqual([]);
      expect(input().className, t).toBe('num-invalid');
      expect(input().getAttribute('aria-invalid'), t).toBe('true');
    }
  });

  it('refuses a negative unless allowNegative, and refuses out-of-range', () => {
    render({ value: 1 });
    type('-3');
    expect(commits).toEqual([]);

    render({ value: 1, allowNegative: true });
    type('-3');
    expect(commits).toEqual([-3]);

    render({ value: 5, min: 2, max: 8 });
    type('1');
    type('9');
    expect(commits).toEqual([]);
    type('8');
    expect(commits).toEqual([8]);
  });

  it('H1 typing the displayed ceiling commits the exact bound across capped fields', () => {
    render({ value: 0.1, max: 0.01 / 0.0254 });
    focus();
    type('0.394');
    expect(input().getAttribute('aria-invalid')).not.toBe('true');
    expect(commits).toEqual([0.01 / 0.0254]);
    type('0.395');
    expect(input().getAttribute('aria-invalid')).toBe('true');
    expect(commits).toHaveLength(1);
  });

  it('clampToMax: a draft over max commits max, flagged until blur, instead of stranding the prefix', () => {
    // Every draft commits live, so typing "12" into a field capped at 8 went
    // through "1" first; refusing "12" then left that 1 as the stored value —
    // twelve fins asked for, ONE fin set (review of audit 2026-09-22).
    render({ value: 4, min: 1, max: 8, integer: true, clampToMax: true });
    focus();
    type('1');
    type('12');
    expect(commits).toEqual([1, 8]);
    expect(input().value).toBe('12');
    expect(input().getAttribute('aria-invalid')).toBe('true');
    // Below min and fractions are still refused, not clamped.
    type('0');
    type('7.5');
    expect(commits).toEqual([1, 8]);
  });

  it('refuses a fraction when integer', () => {
    render({ value: 3, integer: true });
    type('3.5');
    expect(commits).toEqual([]);
    type('4');
    expect(commits).toEqual([4]);
  });

  it('reads a decimal comma, and refuses a thousands group instead of misreading it', () => {
    // Audit 2026-09-22: "1,5" was NaN, so a comma-decimal iPhone user could
    // type no fraction at all. "10,000" must not become 10 in the process.
    render({ value: 1 });
    type('1,5');
    expect(commits).toEqual([1.5]);
    type('10,000');
    if (LOCALE_DECIMAL_COMMA) {
      expect(commits).toEqual([1.5, 10]); // "10,000" IS ten, where 1,5 is 1.5
    } else {
      expect(commits).toEqual([1.5]);
      expect(input().className).toBe('num-invalid');
    }
    // Mid-typing "-," is as incomplete as "-.", not an error.
    render({ value: 1, allowNegative: true });
    type('-,');
    expect(input().className).not.toBe('num-invalid');
  });

  it('clearing commits null when nullable, nothing otherwise', () => {
    render({ value: 4, nullable: true });
    type('');
    expect(commits).toEqual([null]);

    render({ value: 4 });
    type('');
    expect(commits).toEqual([]);
  });

  it('blur discards an invalid draft and redisplays the committed value', () => {
    render({ value: 7 });
    focus();
    type('abc');
    expect(input().value).toBe('abc');
    blur();
    expect(input().value).toBe('7');
    expect(commits).toEqual([]);
  });
});

describe('NumField — stepping', () => {
  it('refuses a step whose conversion overflows', () => {
    render({ value: 1e305, step: 1e306, validate: (v) => Number.isFinite(v * 1000) });
    key('ArrowUp');
    expect(commits).toEqual([]);
  });

  it('refuses a step that is itself non-finite', () => {
    render({ value: 1e308, step: 1e308 });
    click(spinners()[0]!);
    expect(commits).toEqual([]);
  });

  it('steps from the current value and snaps float noise', () => {
    render({ value: 0.2, step: 0.1 });
    key('ArrowUp');
    expect(commits).toEqual([0.3]); // not 0.30000000000000004
    // A second step works off the draft the first one left, so it comes back
    // to 0.2 — again snapped, not 0.19999999999999998.
    key('ArrowDown');
    expect(commits).toEqual([0.3, 0.2]);
  });

  it('clamps a step to min/max and rounds when integer', () => {
    render({ value: 0.5, step: 1 });
    key('ArrowDown');
    expect(commits).toEqual([0]); // lowBound is 0 without allowNegative

    render({ value: 9, step: 5, max: 10 });
    key('ArrowUp');
    expect(commits).toEqual([10]);

    render({ value: 3, step: 0.5, integer: true });
    key('ArrowUp');
    expect(commits).toEqual([4]); // 3.5 rounded, not refused
  });

  /**
   * The measured-mass regression. A blank field is not zero — it means "use the
   * computed value the placeholder is showing". One click on ▾ used to commit a
   * hard 0, and solveBallast then reported "245.3 g LIGHTER than the model" for
   * a rocket nobody had weighed.
   */
  it('steps a blank field from the auto value its placeholder shows', () => {
    render({ value: undefined, nullable: true, step: 5, placeholder: '245.3' }, { controlled: true });
    click(spinners()[1]!); // ▾
    expect(commits).toEqual([240.3]);
    // The field is no longer blank after that first commit, so the second click
    // steps from what it now holds — the auto value is only the SEED.
    click(spinners()[0]!); // ▴
    expect(commits).toEqual([240.3, 245.3]);
  });

  /**
   * Audit 2026-09-22 (HIGH), measured through the real panel: the spinner never
   * focuses the input, but it wrote its result into the draft, which only a
   * blur clears. PropertyPanel is one element for every selected component, so
   * tube B's blank Mass override showed tube A's figure and one ▴ committed A's
   * mass plus a step onto B. The same element here, handed a new value the way
   * a selection change, an undo or a unit switch hands it one.
   */
  it('a spinner click leaves no draft: the display and the next step follow a new value', () => {
    render({ value: 45.1, step: 0.1, nullable: true });
    click(spinners()[0]!); // ▴ on "tube A", unfocused
    expect(commits).toEqual([45.2]);

    // "Tube B": a different committed value.
    rerender({ value: 7 });
    expect(input().value, 'the display follows the new value').toBe('7');
    click(spinners()[0]!);
    expect(commits, 'the next step works off 7, not off 45.2').toEqual([45.2, 7.1]);

    // "Tube C": blank, with its own computed mass in the placeholder.
    rerender({ value: undefined, placeholder: '120' });
    expect(input().value, 'a blank field stays blank').toBe('');
    click(spinners()[0]!);
    expect(commits, 'seeded from 120, not from any earlier figure').toEqual([45.2, 7.1, 120.1]);
  });

  it('a focused field keeps its draft across a parent re-render', () => {
    // The other half of the contract: while the user is typing, the draft is
    // theirs, and a re-render with the (just committed) value must not snap it.
    render({ value: 1, allowNegative: true });
    type('-');
    rerender({ value: 1 });
    expect(input().value).toBe('-');
  });

  it('reads the auto value out of a labelled placeholder', () => {
    // PropertyPanel writes "default: 0.333" (Haack shape parameter) and
    // "auto: 12.345" (tube-fin outer radius); App.tsx writes "design: 76.2".
    render({ value: undefined, nullable: true, step: 0.05, placeholder: 'default: 0.333' });
    click(spinners()[1]!);
    expect(commits).toEqual([0.283]);

    render({ value: undefined, nullable: true, step: 1, placeholder: 'design: 76.2' });
    click(spinners()[0]!);
    expect(commits).toEqual([77.2]);
  });

  it('prefers an explicit autoValue over the placeholder text', () => {
    // The placeholder is rounded for display; autoValue carries full precision.
    render({ value: undefined, nullable: true, step: 5, placeholder: '245.3', autoValue: 245.34 });
    click(spinners()[0]!);
    expect(commits).toEqual([250.34]);
  });

  /**
   * Audit 2026-09-22: a blank field whose placeholder names a state — "auto",
   * "standard", "plugged", "no limit", "—" — or shows nothing has no number to
   * step from. It used to seed from 0: ▴ on a blank Cd override committed 0.05
   * and ▾ committed 0, replacing the component's whole drag, and the time step
   * ("standard") committed its 0.01 s floor. Now it commits nothing and puts
   * the caret in the box.
   */
  it('a blank field with no number behind it commits nothing, and takes focus instead', () => {
    for (const placeholder of ['auto', 'standard', 'plugged', '—', undefined]) {
      render({ value: undefined, nullable: true, step: 0.05, placeholder });
      click(spinners()[0]!);
      click(spinners()[1]!);
      expect(commits, String(placeholder)).toEqual([]);
      expect(document.activeElement, String(placeholder)).toBe(input());
    }
    // And from the keyboard, where the field already has focus.
    render({ value: undefined, nullable: true, step: 0.05, placeholder: 'auto' });
    key('ArrowUp');
    key('ArrowDown');
    expect(commits).toEqual([]);
    expect(input().value).toBe('');
  });

  it('a typed draft still wins over value and autoValue', () => {
    render({ value: 2, step: 1, autoValue: 99 });
    focus();
    type('40');
    key('ArrowUp');
    expect(commits).toEqual([40, 41]);
  });
});

describe('NumField — the on-screen keyboard', () => {
  it('a field that takes a negative asks for the full keyboard; the rest keep the decimal pad', () => {
    // iOS's decimal pad has no minus key (audit 2026-09-22): no negative cant,
    // offset or CG could be typed on an iPhone.
    render({ value: 1, allowNegative: true });
    expect(input().inputMode).toBe('text');
    render({ value: 1, min: -90, max: 90 });
    expect(input().inputMode).toBe('text');
    render({ value: 1 });
    expect(input().inputMode).toBe('decimal');
    render({ value: 1, min: 0.01 });
    expect(input().inputMode).toBe('decimal');
  });
});

describe('S3a-b2 r4 shared minimum aliases', () => {
  it.each([
    siToUi('length', 'ft', 0.001), // printer axis
    siToUi('length', 'in', 0.00002), // printer clearance
    siToUi('length', 'in', -1000), // ruler offset
    -30 * Math.PI / 180, // launch rod angle in radians
    siToUi('pressure', 'inHg', 10000), // launch pressure
    0.01, // scale factor
  ])('commits the exact fractional minimum %s from its displayed alias', min => {
    render({ value: min + 1, min, allowNegative: true }, { controlled: true });
    type(fmtFieldValue(min));
    expect(commits).toEqual([min]);
    expect(input().getAttribute('aria-invalid')).not.toBe('true');
  });

  it('snaps its own rounded focus seed only when seeded at the exact minimum', () => {
    const min = siToUi('length', 'ft', 0.004);
    render({ value: min, min }, { controlled: true });
    focus();
    expect(input().getAttribute('aria-invalid')).not.toBe('true');
    const seed = input().value;
    type('');
    type(seed);
    expect(commits).toEqual([min]);
    // An unrelated field value's seed must never become a minimum alias.
    render({ value: min / 2, min });
    focus();
    expect(input().getAttribute('aria-invalid')).toBe('true');
    type('0.01312');
    expect(commits).toEqual([]);
  });

  // A snap stores the exact bound, never its float noise as "typed text":
  // -76 °F typed at the -60 °C floor must refocus as -76, not -76.00000000000006.
  it.each([
    -76.00000000000006, // LaunchPanel's -60 °C floor shown in °F
    213.14999999999998, // the same floor in K
    siToUi('length', 'in', 0.004), // rail-button total height
  ])('refocuses a snapped minimum %s without conversion noise', min => {
    render({ value: min + 10, min, allowNegative: true }, { controlled: true });
    focus();
    type(fmtFieldValue(min));
    expect(commits).toEqual([min]);
    blur();
    focus();
    expect(input().value).toBe(fmtFieldValue(min));
    expect(input().getAttribute('aria-invalid')).not.toBe('true');
  });

  // The ceiling twin: "3.142" rad at a Math.PI maximum (Rod aim) refocuses as
  // the typed alias, valid; a 12-digit rounding (3.14159265359) exceeds pi.
  it.each([Math.PI, siToUi('length', 'in', 0.004) * 1000 / 3])('refocuses a snapped maximum %s as its typed alias', max => {
    render({ value: max / 2, max }, { controlled: true });
    focus();
    type(fmtFieldValue(max));
    expect(commits).toEqual([max]);
    blur();
    focus();
    expect(input().value).toBe(fmtFieldValue(max));
    expect(input().getAttribute('aria-invalid')).not.toBe('true');
  });

  it('does not reuse a focus seed as an alias after its minimum changes', () => {
    const min = siToUi('length', 'ft', 0.004);
    render({ value: min, min });
    focus();
    const seed = input().value;
    rerender({ min: min + 0.001 });
    type('');
    type(seed);
    expect(input().getAttribute('aria-invalid')).toBe('true');
    expect(commits).toEqual([]);
  });

  it.each([0, 1, -30, 60])('preserves exact integer/zero minimum %s', min => {
    render({ value: min, min, allowNegative: true });
    focus();
    type(String(min - 0.00001));
    expect(input().getAttribute('aria-invalid')).toBe('true');
    expect(commits).toEqual([]);
    type(String(min));
    expect(commits).toEqual([min]);
  });

  it('still applies caller validation after snapping a fractional minimum', () => {
    const min = siToUi('length', 'in', 0.004);
    render({ value: min, min, validate: v => v > min });
    type('0.157');
    expect(input().getAttribute('aria-invalid')).toBe('true');
    expect(commits).toEqual([]);
  });
});

describe('NumField — labelling', () => {
  it('puts id and aria-label on the real input, so a sibling label reaches it', () => {
    render({ value: 1, id: 'measured-mass', ariaLabel: 'Measured mass' });
    expect(input().id).toBe('measured-mass');
    expect(input().getAttribute('aria-label')).toBe('Measured mass');
  });

  it('invalid sets aria-invalid and describedBy sets aria-describedby on the input', () => {
    // v0.118: a weighed pad mass whose motor set changed since the weighing is
    // rendered greyed and NOT applied; the caller says so through these two,
    // and the line that explains it is what aria-describedby points at.
    render({ value: 10574, invalid: true, describedBy: 'pad-mass-mmt-line' });
    expect(input().getAttribute('aria-invalid')).toBe('true');
    expect(input().getAttribute('aria-describedby')).toBe('pad-mass-mmt-line');
    // Neither is the draft's error border: a committed value the caller calls
    // stale is not a typo, so the caller styles that state itself.
    expect(input().className).not.toBe('num-invalid');
    // Without them nothing changes for the existing call sites.
    render({ value: 1 });
    expect(input().hasAttribute('aria-invalid')).toBe(false);
    expect(input().hasAttribute('aria-describedby')).toBe(false);
  });
});
