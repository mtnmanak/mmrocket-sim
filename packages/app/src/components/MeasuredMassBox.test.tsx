// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { MeasuredMassBox } from './MeasuredMassBox.js';
import type { BallastSolution } from '../services/buildAllowance.js';
import type { MeasuredFigures } from '../services/orkFile.js';

/**
 * THE UNIT BOUNDARY between a scale reading and the flight model.
 *
 * `solveBallast` is well covered (services/buildAllowance.test.ts) but it only
 * ever sees SI, so the layer that converts what the user typed — and the layer
 * that reads the answer back out — was unpinned. A slip here inserts a Build
 * allowance of the wrong mass at the wrong station and the app reports
 * success: swap uiToSi for siToUi with the default 'g' and a 1,240 g airframe
 * becomes 1,240,000 kg of ballast; with 'oz' selected the same slip is a
 * plausible-looking 28.35x. The result is a design whose CG and stability
 * margin are wrong in exactly the place the user trusted the app to be right.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PREFS_KEY = 'online-openrocket.prefs.v1';
const OZ = 0.0283495231; // units.ts's own factor
const IN = 0.0254;

let host: HTMLDivElement;
let root: Root;
let changes: MeasuredFigures[];
let applied: Extract<BallastSolution, { kind: 'ok' }>[];

beforeEach(() => {
  localStorage.clear();
  changes = [];
  applied = [];
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
});

/** Computed airframe: 1.000 kg balancing 500 mm from the nose tip, 1 m long. */
it('J4 r3 names a whitespace-only blocking stage consistently', () => {
  show({ massKg: 1.1, cgM: 0.5 }, { blockedBy: { name: '   ' }, onPinStage: () => {} });
  expect(host.querySelector('.measured-verdict strong')?.textContent).toBe('Stage');
  expect(host.textContent).toContain('Pin “Stage” to my measured mass & CG');
});

const show = (measured: MeasuredFigures, block?: { blockedBy: { name?: string; kind?: 'mass' | 'cg' }; onPinStage?: () => void }, bareMassKg = 1, bareCgM = 0.5) =>
  act(() => root.render(
    <PrefsProvider>
      <MeasuredMassBox
        bareMassKg={bareMassKg}
        bareCgM={bareCgM}
        rocketLengthM={1}
        hasAllowance={false}
        onRemove={() => {}}
        measured={measured}
        onChange={(n) => changes.push(n)}
        onApply={(s) => applied.push(s)}
        blockedBy={block?.blockedBy}
        onPinStage={block?.onPinStage}
      />
    </PrefsProvider>,
  ));

const field = (label: string) =>
  [...host.querySelectorAll('input')].find((i) => i.getAttribute('aria-label')?.startsWith(label))!;
const massBox = () => field('Measured mass');
const cgBox = () => field('Measured CG from nose tip');

it('S8-b1 leaves the computed CG and delta unavailable for zero computed mass', () => {
  show({ massKg: 1, cgM: 0.6 }, undefined, 0);
  const cg = [...host.querySelectorAll('.measured-compare dt')].find(term => term.textContent === 'Computed CG');
  expect(cg?.nextElementSibling?.textContent?.trim()).toBe('—');
  expect(cgBox().placeholder).toBe('');
});

/** Native setter + input event — how React sees a real keystroke. */
const type = (input: HTMLInputElement, text: string) => act(() => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, text);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

describe('MeasuredMassBox — metric (the startup default: g and mm)', () => {
  it('S1a-g7 flags zero measurements and keeps the last positive values', () => {
    show({ massKg: 1, cgM: 0.5 });
    for (const input of [massBox(), cgBox()]) {
      act(() => input.focus());
      type(input, '0');
      expect(input.getAttribute('aria-invalid')).toBe('true');
      act(() => input.blur());
    }
    expect(changes).toEqual([]);
  });

  it('J4 S3c-g5 caps typed measured CG in the displayed length unit', () => {
    show({ massKg: 1, cgM: null });
    type(cgBox(), '2000000');
    expect(changes.at(-1)?.cgM).toBe(1000);
  });
  it('HF2 caps typed measured dry mass in preferred units', async () => {
    const { MAX_STATED_MASS_KG } = await import('../tree/schema.js');
    show({ massKg: null, cgM: null });
    type(massBox(), '1e103');
    expect(changes.at(-1)?.massKg).toBe(MAX_STATED_MASS_KG);
  });
  it('explains a covering CG override and withholds the allowance action', () => {
    show({ massKg: 1.2, cgM: 0.55 }, { blockedBy: { name: 'Pinned body', kind: 'cg' } });
    expect(host.textContent).toContain('Pinned body');
    expect(host.textContent).toContain('CG override');
    expect(host.textContent).toContain('would not move the CG');
    expect([...host.querySelectorAll('button')].some(b => /Add.*Build allowance/.test(b.textContent ?? ''))).toBe(false);
  });
  it('sends grams up as kilograms and millimetres as metres', () => {
    show({ massKg: null, cgM: null });
    type(massBox(), '1240');
    expect(changes.at(-1)!.massKg).toBeCloseTo(1.24, 12);
    type(cgBox(), '512');
    expect(changes.at(-1)!.cgM).toBeCloseTo(0.512, 12);
  });

  it('shows a stored SI value back in the display unit', () => {
    show({ massKg: 1.24, cgM: 0.512 });
    expect(massBox().value).toBe('1240');
    expect(cgBox().value).toBe('512');
  });

  it('clearing a box yields null, not zero', () => {
    // Zero here would be a rocket that weighs nothing, and the verdict below
    // would read "1000 g LIGHTER than the model" for a build nobody weighed.
    show({ massKg: 1.24, cgM: 0.512 });
    type(massBox(), '');
    expect(changes.at(-1)!.massKg).toBeNull();
    expect(changes.at(-1)!.cgM).toBeCloseTo(0.512, 12);
  });

  it('the placeholder is the computed figure in the display unit', () => {
    show({ massKg: null, cgM: null });
    expect(massBox().getAttribute('placeholder')).toBe('1000');
    expect(cgBox().getAttribute('placeholder')).toBe('500');
  });
});

/**
 * Audit 2026-09-22: each box's aria-label overrides the <label> wired to it,
 * and the CG box's dropped the visible words — "Measured balance point, …"
 * under a label reading "Measured CG from nose tip" — so voice control's
 * "click Measured CG" found nothing. A name must OPEN with what is shown.
 */
describe('MeasuredMassBox — the accessible names carry the visible labels', () => {
  it('opens each name with the words of its own label', () => {
    show({ massKg: null, cgM: null });
    for (const id of ['measured-mass', 'measured-cg']) {
      const input = host.querySelector<HTMLInputElement>(`#${id}`)!;
      const label = host.querySelector(`label[for="${id}"]`)!;
      // The label's words, without the unit chip that follows them.
      const words = (label.firstChild?.textContent ?? '').trim();
      expect(words.length).toBeGreaterThan(0);
      expect(input.getAttribute('aria-label')!.startsWith(words), `${id}: ${input.getAttribute('aria-label')}`)
        .toBe(true);
    }
  });
});

describe('MeasuredMassBox — imperial (oz and in)', () => {
  it.each(['3e15', '2204622621848776'])('HF16 r2 keeps typed %s lb inside the SI mass limit', async value => {
    const { MAX_STATED_MASS_KG } = await import('../tree/schema.js');
    localStorage.setItem(PREFS_KEY, JSON.stringify({ units: { mass: 'lb' } }));
    show({ massKg: null, cgM: null });
    type(massBox(), value);
    expect(changes.at(-1)!.massKg).toBe(MAX_STATED_MASS_KG);
  });
  const imperial = () => localStorage.setItem(
    PREFS_KEY, JSON.stringify({ units: { mass: 'oz', length: 'in' } }));

  it.each(['80000', '39370.079'])('J4 r4 keeps clamped CG %s in within the SI ceiling', async value => {
    const { MAX_DIMENSION_M } = await import('../tree/schema.js');
    imperial();
    show({ massKg: 1, cgM: null });
    type(cgBox(), value);
    expect(changes.at(-1)!.cgM).toBeLessThanOrEqual(MAX_DIMENSION_M);
    expect(changes.at(-1)!.cgM).toBe(MAX_DIMENSION_M);
  });

  it('converts ounces to kilograms and inches to metres', () => {
    imperial();
    show({ massKg: null, cgM: null });
    type(massBox(), '40');
    expect(changes.at(-1)!.massKg).toBeCloseTo(40 * OZ, 12);
    type(cgBox(), '21.5');
    expect(changes.at(-1)!.cgM).toBeCloseTo(21.5 * IN, 12);
  });

  it('round-trips: what it displays, converted back, is what it was given', () => {
    imperial();
    show({ massKg: 40 * OZ, cgM: 21.5 * IN });
    expect(Number(massBox().value)).toBeCloseTo(40, 6);
    expect(Number(cgBox().value)).toBeCloseTo(21.5, 6);
  });
});

describe('MeasuredMassBox — the verdict quotes the same numbers back', () => {
  it.each([
    ['g', 'mm', 0.99, 0.499, '−10 g (−0.353 oz)', '−1 mm (−0.039 in)'],
    ['oz', 'in', 0.99, 0.499, '−0.353 oz (−10 g)', '−0.039 in (−1 mm)'],
    ['g', 'mm', 1.01, 0.501, '+10 g (+0.353 oz)', '+1 mm (+0.039 in)'],
    ['oz', 'in', 1.01, 0.501, '+0.353 oz (+10 g)', '+0.039 in (+1 mm)'],
    ['g', 'mm', 1, 0.5, '+0 g (+0 oz)', '+0 mm (+0 in)'],
  ] as const)('signs both counterparts for %s/%s differences', (mass, length, massKg, cgM, massDelta, cgDelta) => {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ units: { mass, length } }));
    show({ massKg, cgM });
    expect([...host.querySelectorAll('.measured-delta')].map(el => el.textContent?.trim()))
      .toEqual([massDelta, cgDelta]);
  });

  it('offers the ballast in the display unit and applies SI', () => {
    // 1.100 kg measured against 1.000 kg computed, both balancing at 500 mm:
    // 100 g of ballast, and it must go AT the CG or the balance point moves.
    show({ massKg: 1.1, cgM: 0.5 });
    const verdict = host.querySelector('.measured-verdict')!;
    expect(verdict.textContent).toContain('100 g');
    expect(verdict.textContent).toContain('500 mm');

    const apply = [...host.querySelectorAll('button')]
      .find((b) => /Build allowance/.test(b.textContent ?? ''))!;
    act(() => { apply.click(); });
    expect(applied).toHaveLength(1);
    expect(applied[0]!.massKg).toBeCloseTo(0.1, 9);
    expect(applied[0]!.stationM).toBeCloseTo(0.5, 9);
  });

  it('quotes the SAME solution in ounces and inches when those are selected', () => {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ units: { mass: 'oz', length: 'in' } }));
    show({ massKg: 1.1, cgM: 0.5 });
    const verdict = host.querySelector('.measured-verdict')!.textContent!;
    // 0.1 kg = 3.53 oz; 0.5 m = 19.685 in. The SI handed to onApply is
    // unchanged — only the wording moves.
    expect(verdict).toMatch(/3\.5\d* oz/);
    expect(verdict).toMatch(/19\.68\d* in/);
    const apply = [...host.querySelectorAll('button')]
      .find((b) => /Build allowance/.test(b.textContent ?? ''))!;
    act(() => { apply.click(); });
    expect(applied[0]!.massKg).toBeCloseTo(0.1, 9);
    expect(applied[0]!.stationM).toBeCloseTo(0.5, 9);
  });

  it('says nothing to add when the build matches, and offers no button', () => {
    show({ massKg: 1, cgM: 0.5 });
    expect(host.querySelector('.measured-verdict')!.textContent)
      .toContain('Your build matches the model');
    expect([...host.querySelectorAll('button')]
      .filter((b) => /Build allowance/.test(b.textContent ?? ''))).toHaveLength(0);
  });

  it('shows no verdict at all until BOTH numbers are in', () => {
    show({ massKg: 1.1, cgM: null });
    expect(host.querySelector('.measured-verdict')).toBeNull();
  });
});

/**
 * Audit 2026-09-30 (MeasuredMassBox.tsx:146): each verdict branch carried its
 * own role="status", mounted only once both boxes were filled — so the FIRST
 * verdict, and the first one after a box was cleared to retype it, inserted a
 * fresh live region with its text already in it, which a screen reader
 * announces unreliably. The 2026-09-08 fix put the region there so the verdict
 * is heard while typing; the first "Add 100 g at …" could go unheard. One
 * region is now always mounted, and the buttons sit outside it.
 *
 * (The audit also suspected every change of verdict KIND. Measured: no — React
 * unwraps a branch's unkeyed fragment and kept the same <p> across kinds, so
 * those updated the region in place. The second test still walks them, so the
 * one region cannot regress there either.)
 */
describe('MeasuredMassBox — the verdict is announced from one always-mounted region', () => {
  const regions = () => [...host.querySelectorAll('[role="status"]')];
  const region = () => {
    expect(regions(), 'exactly one live region in the box').toHaveLength(1);
    return regions()[0]!;
  };
  const button = (re: RegExp) => [...host.querySelectorAll('button')].find((b) => re.test(b.textContent ?? ''))!;

  it.each(['first mount', 'remount'])('inserts a prefilled verdict after its region on %s', (when) => {
    if (when === 'remount') {
      show({ massKg: 1.1, cgM: 0.5 });
      act(() => root.render(null));
    }
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((list) => { records.push(...list); });
    observer.observe(host, { childList: true, subtree: true });
    try {
      show({ massKg: 1.1, cgM: 0.5 });
      records.push(...observer.takeRecords());
      const live = region();
      const verdict = live.querySelector('.measured-verdict');
      expect(verdict?.textContent).toContain('Add 100 g');
      // A populated region inserted in one commit has no record targeting it.
      expect(records.some((r) => r.target === live && [...r.addedNodes].includes(verdict!))).toBe(true);
    } finally {
      observer.disconnect();
    }
  });

  it('is there, empty, before both numbers are in, and the first verdict lands in it', () => {
    show({ massKg: null, cgM: null });
    const live = region();
    expect(live.textContent).toBe('');
    show({ massKg: 1.1, cgM: null });
    expect(region()).toBe(live);
    expect(live.textContent).toBe('');
    show({ massKg: 1.1, cgM: 0.5 });
    expect(region()).toBe(live);
    expect(live.textContent).toBe('Add 100 g (3.53 oz) at 500 mm (19.685 in) from the nose tip.');
  });

  it('stays the same element as the verdict changes, a box is cleared, and the next verdict comes', () => {
    show({ massKg: 1.1, cgM: 0.5 }); // ok: a sentence and a button
    const live = region();
    show({ massKg: 1, cgM: 0.5 }); // matches: a sentence alone
    expect(region()).toBe(live);
    expect(live.textContent).toContain('Your build matches the model');
    expect(host.querySelector('.message-caution')).toBeNull();
    show({ massKg: 0.9, cgM: 0.5 }); // lighter than the model
    expect(region()).toBe(live);
    expect(live.textContent).toContain('LIGHTER than the model');
    expect(host.querySelector('.message-caution')!.textContent).toContain('LIGHTER than the model');
    show({ massKg: 1.1, cgM: 0.5 }, { blockedBy: { name: 'Sustainer' }, onPinStage: () => {} });
    expect(region()).toBe(live);
    expect(live.textContent).toContain('would weigh nothing');
    show({ massKg: null, cgM: 0.5 }); // a box cleared to retype it…
    expect(region()).toBe(live);
    expect(live.textContent).toBe('');
    show({ massKg: 1.05, cgM: 0.5 }); // …and the verdict on the new figure
    expect(region()).toBe(live);
    expect(live.textContent).toBe('Add 50 g (1.76 oz) at 500 mm (19.685 in) from the nose tip.');
  });

  it('keeps the Apply and Pin buttons out of the region, so an announcement is the verdict alone', () => {
    show({ massKg: 1.1, cgM: 0.5 });
    expect(region().contains(button(/Build allowance/))).toBe(false);
    show({ massKg: 1.1, cgM: 0.5 }, { blockedBy: { name: 'Sustainer' }, onPinStage: () => {} });
    expect(region().contains(button(/Pin “Sustainer”/))).toBe(false);
  });
});

/**
 * AIRFRAME ONLY, again (v0.118). v0.116 put a third field here — the pad
 * weight with the motor in — and it was the wrong home: the two figures in
 * this box are meant to survive a motor change, a pad weight cannot, and
 * nothing said whether the button applied it. That field now lives under the
 * motor on Motors & Configuration (components/MotorPadMass.tsx). These two pin the
 * box's return to its v0.115 shape, so the field cannot creep back.
 */
describe('MeasuredMassBox — airframe only, as in v0.115', () => {
  it('shows the v0.115 hint: with the motor out, nothing changes until you press the button', () => {
    show({ massKg: null, cgM: null });
    const hint = host.querySelector('.measured-hint')!;
    expect(hint.textContent).toBe('Weigh and balance the airframe with the motor out, then type what you got. Nothing changes until you press the button.');
    expect(hint.querySelector('strong')!.textContent).toBe('with the motor out');
    expect(host.textContent).not.toContain('with the motor in');
    expect(host.textContent).not.toContain('pad');
  });

  it('renders exactly two inputs', () => {
    show({ massKg: 9.308, cgM: 0.9 });
    expect(host.querySelectorAll('input')).toHaveLength(2);
    expect([...host.querySelectorAll('input')].map((i) => i.id)).toEqual(['measured-mass', 'measured-cg']);
    expect(host.querySelector('.measured-hardware')).toBeNull();
  });
});


describe('S3c-1 obsolete Build allowance', () => {
  it.each([[1, 0.5], [1, 0.55], [0.9, 0.5]])('offers removal for mass %s kg and CG %s m', (massKg, cgM) => {
    let removed = 0;
    act(() => root.render(<PrefsProvider><MeasuredMassBox bareMassKg={1} bareCgM={0.5} rocketLengthM={1}
      hasAllowance measured={{ massKg, cgM }} onChange={() => {}} onApply={() => {}}
      onRemove={() => { removed++; }} /></PrefsProvider>));
    expect(host.textContent).toContain('Computed figures exclude the existing Build allowance');
    expect(host.textContent).not.toContain('Nothing to add');
    const remove = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Remove Build allowance');
    expect(remove).toBeDefined();
    act(() => remove!.click());
    expect(removed).toBe(1);
  });

  it.each([/Remove Build allowance/, /Add “Build allowance”/, /Pin “Sustainer”/])('returns %s focus to Measured mass', label => {
    function Harness() {
      const [acted, setActed] = useState(false);
      const removing = label.source.startsWith('Remove');
      const pinning = label.source.startsWith('Pin');
      return <MeasuredMassBox bareMassKg={acted ? 1.1 : 1} bareCgM={0.5} rocketLengthM={1}
        hasAllowance={removing && !acted} measured={{ massKg: removing ? 1 : 1.1, cgM: 0.5 }} onChange={() => {}}
        blockedBy={pinning && !acted ? { name: 'Sustainer' } : null}
        onPinStage={() => setActed(true)} onApply={() => setActed(true)} onRemove={() => setActed(true)} />;
    }
    act(() => root.render(<PrefsProvider><Harness /></PrefsProvider>));
    const action = [...host.querySelectorAll('button')].find(b => label.test(b.textContent ?? ''))!;
    action.focus();
    act(() => action.click());
    expect(action.isConnected).toBe(false);
    expect(document.activeElement?.id).toBe('measured-mass');
  });
});


it('shows zero deltas when a typed measurement matches a summed model mass and CG', () => {
  function Harness() {
    const [measured, setMeasured] = useState<MeasuredFigures>({ massKg: null, cgM: null });
    return <MeasuredMassBox
      bareMassKg={0.1 + 0.2} bareCgM={0.1 + 0.2} rocketLengthM={1}
      hasAllowance={false} onRemove={() => {}} measured={measured}
      onChange={n => { changes.push(n); setMeasured(n); }} onApply={s => applied.push(s)}
    />;
  }
  act(() => root.render(<PrefsProvider><Harness /></PrefsProvider>));
  type(massBox(), '300');
  type(cgBox(), '300');
  expect(changes.at(-1)).toEqual({ massKg: 0.3, cgM: 0.3 });
  expect([...host.querySelectorAll('.measured-delta')].map(el => el.textContent?.trim()))
    .toEqual(['+0 g (+0 oz)', '+0 mm (+0 in)']);
  expect(host.textContent).toContain('Your build matches the model. Nothing to add.');
});

it('S3d-b5 increments the full computed mass and CG in kg and m', () => {
  localStorage.setItem(PREFS_KEY, JSON.stringify({ units: { mass: 'kg', length: 'm' } }));
  show({ massKg: null, cgM: null }, undefined, 10.34, 0.43246);
  act(() => host.querySelector<HTMLButtonElement>('#measured-mass ~ .numfield-spin button[aria-label="Increment"]')!.click());
  expect(changes.at(-1)?.massKg).toBeCloseTo(10.345, 9);
  act(() => host.querySelector<HTMLButtonElement>('#measured-cg ~ .numfield-spin button[aria-label="Increment"]')!.click());
  expect(changes.at(-1)?.cgM).toBeCloseTo(0.43746, 9);
});
