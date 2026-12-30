// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { ScaleDialog } from './ScaleDialog.js';
import { loadPresets } from '../services/presets.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import type { ScaleResult } from '../tree/scaleRocket.js';
import { findNode } from '../tree/treeModel.js';
import * as scaleModel from '../tree/scaleRocket.js';
import * as finOutline from '../tree/finOutline.js';

/**
 * The dialog's own job is the FACTOR ↔ TARGET DIAMETER link — the pair desktop
 * OpenRocket calls "Scale from X to Y", and the half of the feature a user
 * actually reaches for ("I have 4 inch tube; what does this 2.6 inch plan
 * become?"). Getting that inverse wrong silently scales by the reciprocal, and
 * nothing downstream would notice.
 *
 * Rendered through react-dom's own root API with React's `act` — no
 * @testing-library in this workspace (see SiteBand.test.tsx).
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The preset catalogue is a 1.8 MB lazy import. Mocking it with an EMPTY array
 * (as this file first did) leaves the tube dropdown with no options, so the
 * catalogue -> factor division never runs — and that is the THIRD place a
 * reciprocal could hide, after the two NumFields. Mock it with real-shaped rows
 * instead, including a duplicate OD so the 0.1 mm bucketing is exercised.
 */
vi.mock('../services/presets.js', () => ({
  loadPresets: vi.fn(() => Promise.resolve([
    { kind: 'BodyTube', manufacturer: 'LOC', partNo: '4.0in', description: '', outsideDiameter: 0.102 },
    { kind: 'BodyTube', manufacturer: 'Other', partNo: 'dup', description: '', outsideDiameter: 0.10201 },
    { kind: 'BodyTube', manufacturer: 'Estes', partNo: 'BT-55', description: '', outsideDiameter: 0.0334 },
    { kind: 'NoseCone', manufacturer: 'X', partNo: 'nc', description: '', outsideDiameter: 0.5 },
  ])),
}));

let host: HTMLDivElement;
/** Text in any alert region: the regions stay mounted, empty, between messages. */
const alertTexts = () => [...host.querySelectorAll('[role="alert"]')].map((a) => a.textContent ?? '').filter(Boolean);
let root: Root;

/** 54 mm airframe: max body diameter 0.052 m. */
const tree = (): RocketTree => ({
  name: 'r',
  components: [{
    type: 'stage', id: 's', children: [
      { type: 'nosecone', id: 'n', length: 0.25, aftRadius: 0.026 } as ComponentNode,
      {
        type: 'bodytube', id: 'b', length: 0.8, outerRadius: 0.026, thickness: 0.0015,
        children: [{
          type: 'innertube', id: 'm', length: 0.3, outerRadius: 0.0145, thickness: 0.0008,
          motorMount: true, position: { method: 'bottom', offset: 0 },
        } as ComponentNode],
      } as ComponentNode,
    ],
  } as ComponentNode],
});

let applied: ScaleResult | null = null;
it('H1 keeps the catalogue alert mounted before failure and through retry', async () => {
  let fail!: (reason: Error) => void;
  vi.mocked(loadPresets).mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
  await render();
  const alerts = [...host.querySelectorAll('[role="alert"]')];
  expect(alertTexts()).toEqual([]);
  await act(async () => { fail(new Error('offline')); });
  const failureRegion = [...host.querySelectorAll('[role="alert"]')]
    .find(a => a.textContent?.includes('Could not load the catalogue'))!;
  expect(alerts).toContain(failureRegion);
  const retry = [...host.querySelectorAll('button')].find(b => b.textContent === 'Retry')!;
  retry.focus();
  await act(async () => retry.click());
  expect(failureRegion.isConnected).toBe(true);
  expect(failureRegion.textContent).toBe('');
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Close scale dialog');
});

it('H1 shows catalogue failure and retries without enabling an empty selector', async () => {
  vi.mocked(loadPresets).mockRejectedValueOnce(new Error('offline'));
  await render();
  expect(alertTexts().join(' ')).toContain('Could not load the catalogue');
  expect(alertTexts().join(' ')).toContain('Save this tab’s design as an .ork file');
  expect(alertTexts().join(' ')).toContain('reload the page');
  expect(host.querySelector<HTMLSelectElement>('#scale-tube')!.disabled).toBe(true);
  expect(host.querySelector('#scale-tube')!.textContent).toContain('Catalogue unavailable');
  expect(host.querySelector('#scale-tube')!.textContent).not.toContain('Loading');
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Retry')!.click());
  await flush();
  expect(host.querySelector<HTMLSelectElement>('#scale-tube')!.disabled).toBe(false);
});
let closes = 0;

/**
 * Flush the microtask the mocked `loadPresets` resolves on, INSIDE act(), so the
 * resulting setState is not an unwrapped update. Without it this file was the
 * only one in the suite printing React act() warnings.
 */
const flush = async () => { await act(async () => { await Promise.resolve(); }); };

const render = async (assigned: Record<string, number> = {}, design: RocketTree = tree()) => {
  applied = null;
  closes = 0;
  act(() => {
    root.render(
      <PrefsProvider>
        <ScaleDialog
          tree={design}
          assignedMotorDiameters={assigned}
          onApply={(r) => { applied = r; }}
          onSaveBackup={() => {}}
          onClose={() => { closes++; }}
        />
      </PrefsProvider>,
    );
  });
  // The mocked loadPresets resolves on a microtask; flush it INSIDE act() so
  // its setState is not an unwrapped update. Every test needs this, not just
  // the two that touch the dropdown.
  await flush();
};

const numberInputs = (): HTMLInputElement[] =>
  [...host.querySelectorAll('input')].filter((i) => i.type !== 'checkbox');

const type = (el: HTMLInputElement, value: string) => {
  act(() => {
    el.focus();
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype, 'value')!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const text = () => host.textContent ?? '';

it('Dec21:S4a-b7 scans the original fin once while previewing successive factors', async () => {
  const design = tree();
  design.components[0]!.children![1]!.children!.push({
    type: 'freeformfinset', name: 'Preview fin', points: [[0, 0], [0.02, 0.03], [0.06, 0]],
  });
  const scan = vi.spyOn(finOutline, 'finOutlineProblem');
  try {
    await render({}, design);
    type(numberInputs()[0]!, '2');
    type(numberInputs()[0]!, '3');
    const tipXs = scan.mock.calls.map(([points]) => points?.[1]?.[0]);
    expect(tipXs.filter(x => x === 0.02)).toEqual([0.02]);
    expect(tipXs).toEqual(expect.arrayContaining([0.04, 0.06]));
  } finally { scan.mockRestore(); }
});

it('Dec21:S4a-b7 refuses an over-budget preview before scanning those outlines', async () => {
  const design = tree();
  const points = Array.from({ length: 5000 }, (_, i) =>
    [i / 4999, i === 4999 ? 0 : Math.sin(Math.PI * i / 4999) / 10]);
  design.components[0]!.children![1]!.children!.push(...Array.from({ length: 5 }, (_, i): ComponentNode =>
    ({ type: 'freeformfinset', name: `Preview fin ${i + 1}`, points })));
  const scan = vi.spyOn(finOutline, 'finOutlineProblem').mockReturnValue(null);
  try {
    await render({}, design);
    type(numberInputs()[0]!, '2');
    expect(applyButton().disabled).toBe(true);
    expect(text()).toMatch(/combined fin outline limit.*Preview fin 1/);
    expect(scan).not.toHaveBeenCalled();
  } finally { scan.mockRestore(); }
});
const applyButton = (): HTMLButtonElement => [...host.querySelectorAll('button')]
  .find((b) => b.textContent?.includes('Scale to'))!;

beforeEach(() => {
  localStorage.clear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('ScaleDialog', () => {
  it('Dec21:S13b-g1 gives the outside diameter for a mount whose bore the file did not state', async () => {
    const design = tree();
    await render({}, design);
    const row = () => host.querySelector('[aria-labelledby="scale-mounts"] li')!.textContent;
    expect(row()).not.toContain('estimated');
    act(() => root.unmount());
    root = createRoot(host);
    findNode(design, 'm')!['boreAssumed'] = true;
    await render({}, design);
    // The dialog opens at 2x: 29 mm outside becomes 58 mm.
    expect(row()).toMatch(/scaled outside diameter 58 mm .*The file’s bore was estimated\. Measure the actual bore before building\./);
  });

  it('S3b-b1 greys out a standard bore that puts the cluster through the airframe', async () => {
    const design: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'bodytube', id: 'body', length: 0.2, outerRadius: 0.016, thickness: 0.001, children: [
        { type: 'innertube', id: 'mount', motorMount: true, outerRadius: 0.0055,
          thickness: 0.0005, length: 0.1, cluster: '4-ring', clusterScale: 1 },
      ] },
    ] }] };
    await render({}, design);
    type(numberInputs()[0]!, '2');
    const mount = host.querySelector<HTMLSelectElement>('#mount-size-mount')!;
    expect(mount.querySelector<HTMLOptionElement>('option[value="c29"]')?.disabled).toBe(true);
    expect(mount.querySelector<HTMLOptionElement>('option[value="c18"]')?.disabled).toBe(false);
    act(() => { mount.value = 'c29'; mount.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(applyButton().disabled).toBe(true);
    expect(applied).toBeNull();
  });

  it.each([[0.0118309, '38.1236'], [0.0278309, '102.1236']] as const)(
    'Dec26 S3b-b10 shows a ceiling that can be entered at four places (%s m radius)', async (radius, expected) => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ fieldPrecision: 4 }));
    const design = tree();
    const body = design.components[0]!.children![1]!;
    body['outerRadius'] = radius;
    await render({}, design);
    type(numberInputs()[0]!, '2');
    const mount = [...host.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === 'custom'))!;
    act(() => { mount.value = 'custom'; mount.dispatchEvent(new Event('change', { bubbles: true })); });
    const hint = text().match(/at most ([\d.]+) mm \([\d.]+ in\) fits inside the part around it/);
    expect(hint?.[1]).toBe(expected);
    const custom = host.querySelector<HTMLInputElement>('input[aria-label^="Custom mount bore"]')!;
    type(custom, hint![1]!);
    expect(custom.getAttribute('aria-invalid')).toBeNull();
  });

  it('accepts a positive custom mount bore below 1 mm when the scaled bay permits it', async () => {
    const design = tree();
    design.components[0]!.children![1]!['outerRadius'] = 0.012;
    await render({}, design);
    type(numberInputs()[0]!, '0.03');
    const mount = [...host.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === 'custom'))!;
    act(() => { mount.value = 'custom'; mount.dispatchEvent(new Event('change', { bubbles: true })); });
    const custom = host.querySelector<HTMLInputElement>('input[aria-label^="Custom mount bore"]')!;
    type(custom, '0.5');
    expect(custom.getAttribute('aria-invalid')).toBeNull();
    type(custom, '0');
    expect(custom.getAttribute('aria-invalid')).toBe('true');
    type(custom, '0.5');
    expect(applyButton().disabled).toBe(false);
    act(() => applyButton().click());
    expect(applied).not.toBeNull();
  });

  it('retires an oversized standard choice when Custom starts with an invalid seed', async () => {
    await render();
    const mount = [...host.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === 'custom'))!;
    act(() => { mount.value = 'c54'; mount.dispatchEvent(new Event('change', { bubbles: true })); });
    type(numberInputs()[0]!, '0.01');
    act(() => { mount.value = 'custom'; mount.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(text()).not.toContain('mount you chose');
    expect(applyButton().disabled).toBe(false);
  });
  it('shows the design it is about to scale, in the preference units', async () => {
    await render();
    // Metric default: 1050 mm long, 52 mm across, doubling by default.
    expect(text()).toContain('1050 × 52 mm becomes 2100 × 104 mm');
    expect(text()).toContain('200.0 %');
  });

  it('keeps the design readable in metres and feet, not "1 × 0.1 m"', async () => {
    // Audit 2026-09-22: one fixed decimal in the DISPLAY unit made a 1050 mm ×
    // 52 mm rocket "1 × 0.1 m becomes 2 × 0.1 m", and two fixed decimals put
    // both catalogue sizes under one "0.03"/"0.10"-style label.
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { length: 'm' } }));
    await render();
    expect(text()).toContain('1.05 × 0.052 m becomes 2.1 × 0.104 m');
    expect(text()).toContain('The widest body diameter is 0.052 m today');
    const labels = [...(host.querySelector('#scale-tube') as HTMLSelectElement)
      .querySelectorAll('optgroup')].map((g) => g.label);
    expect(labels).toEqual(['0.0334 m', '0.102 m']);

    act(() => root.unmount());
    root = createRoot(host);
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { length: 'ft' } }));
    await render();
    expect(text()).toContain('3.44 × 0.171 ft becomes 6.89 × 0.341 ft');
  });

  it('typing a target diameter sets the reciprocal-correct factor', async () => {
    await render();
    const [, target] = numberInputs();
    // 52 mm airframe → 102 mm tube. The factor must be 102/52 = 1.9615…,
    // NOT 52/102. A reversed division still "works" and still scales the
    // rocket, which is exactly why this is pinned.
    type(target!, '102');
    expect(text()).toContain('196.2 %');
    expect(text()).toContain('× 102 mm');
  });

  it('typing a factor moves the target diameter with it', async () => {
    await render();
    const [factor] = numberInputs();
    type(factor!, '0.5');
    expect(text()).toContain('50.0 %');
    expect(text()).toContain('× 26 mm'); // half of 52 mm
  });

  it('names the motor mount it is about to make un-buyable', async () => {
    await render();
    // 27.4 mm bore doubled is 54.8 mm — close to the standard 54, but not it.
    expect(text()).toContain('Motor mount');
    expect(text()).toMatch(/not a motor size you can buy/);
  });

  /**
   * The "Motor mounts" caption was a <label> over the <ul> (audit 2026-09-30,
   * label-has-associated-control). A list is not labelable, so the label named
   * nothing and the list had no name: a screen reader entered an anonymous
   * list. The list is named by its caption now, and no label is left over.
   */
  it('names the motor-mount list by its caption, and no label in it labels nothing', async () => {
    await render();
    // getByRole('list', { name: 'Motor mounts' }) without Testing Library: a
    // <ul> takes its name from aria-labelledby, the ids' text joined.
    const name = (el: Element) => (el.getAttribute('aria-labelledby') ?? '').split(/\s+/)
      .filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
    const lists = [...host.querySelectorAll('ul')].filter((ul) => name(ul) === 'Motor mounts');
    expect(lists).toHaveLength(1);
    expect(lists[0]!.textContent).toMatch(/not a motor size you can buy/);
    // The DOM's own resolution: every label reaches a control.
    for (const label of host.querySelectorAll('label')) {
      expect(label.control, `"${label.textContent}" labels nothing`).not.toBeNull();
    }
  });

  it('warns when the loaded motor will no longer fit', async () => {
    await render({ m: 0.029 }); // a 29 mm motor in the mount, then halve the rocket
    const [factor] = numberInputs();
    type(factor!, '0.5');
    expect(text()).toContain('no longer fit');
  });

  it('a SOLID mount says it has no bore, and sends no one to pick another motor', async () => {
    // Solid (filled): no bore before the scale or after it. The line read
    // "0.0 → 0.0 mm — not a motor size you can buy; nearest is 6 mm. The 24 mm
    // motor loaded in it will no longer fit.", with a warning to pick a new
    // motor on Motors & Configuration, whose browser lists none for a 0 mm bore.
    const rod: RocketTree = {
      name: 'rod',
      components: [{
        type: 'stage', id: 's', children: [
          { type: 'nosecone', id: 'n', length: 0.2, aftRadius: 0.03 } as ComponentNode,
          {
            type: 'bodytube', id: 'b', name: 'Mount', length: 0.8, outerRadius: 0.03, thickness: 0.001,
            motorMount: true, filled: true,
          } as ComponentNode,
        ],
      } as ComponentNode],
    };
    await render({ b: 0.024 }, rod);
    expect(text()).toContain('Mount: no bore → no bore — solid (filled), so it has no bore and no motor fits it,'
      + ' scaled or not. Untick Solid (filled) on it to make it a tube.');
    expect(text()).not.toContain('nearest is 6');
    expect(text()).not.toContain('will no longer fit');
    expect(text()).not.toContain('A loaded motor will not fit the scaled mount');
  });

  it('S4a-4 explains a wall with no bore without calling it a filled tube', async () => {
    const design = tree();
    design.components[0]!.children![1]!.children![0]!['thickness'] = 0.015;
    await render({ m: 0.018 }, design);
    expect(text()).toContain('its wall reaches or passes its radius, so it has no bore');
    expect(host.querySelector('[aria-labelledby="scale-mounts"] li')?.textContent).not.toContain('→');
    expect(text()).not.toMatch(/nearest is 6|will no longer fit|Untick Solid/);
  });

  it.each(['nearest', 'c18'])('A1011:60 describes a wall-filled mount resized with %s as having no bore', async size => {
    const design = tree();
    const mount = design.components[0]!.children![1]!.children![0]!;
    Object.assign(mount, { name: 'Mount', outerRadius: 0.01, thickness: 0.012 });
    await render({}, design);
    type(numberInputs()[0]!, '2');
    const select = host.querySelector<HTMLSelectElement>('#mount-size-m')!;
    act(() => { select.value = size; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(host.querySelector('[aria-labelledby="scale-mounts"] li')?.textContent).toContain('no bore');
    expect(host.querySelector('[aria-labelledby="scale-mounts"] li')?.textContent).not.toMatch(/-\d+ mm/);
    expect(applyButton().disabled).toBe(false);
    act(() => applyButton().click());
    expect(applied?.notes.join(' ')).toContain('Mount: no bore becomes no bore');
    expect(applied?.notes.join(' ')).not.toMatch(/-\d+ mm/);
  });

  it('applies the factor that is on screen', async () => {
    await render();
    const [factor] = numberInputs();
    type(factor!, '3');
    const btn = [...host.querySelectorAll('button')]
      .find((b) => b.textContent?.includes('Scale to'))!;
    act(() => { btn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(applied).not.toBeNull();
    const bt = applied!.tree.components[0]!.children![1]!;
    expect(bt['outerRadius']).toBeCloseTo(0.026 * 3, 12);
    expect(bt['length']).toBeCloseTo(0.8 * 3, 12);
  });

  it('picking a catalogue tube sets the factor from ITS diameter, not the reciprocal', async () => {
    await render();
    const sel = host.querySelector('select') as HTMLSelectElement;
    // EVERY tube is now an option; the 0.1 mm buckets became the <optgroup>s.
    // 0.102 and 0.10201 are the same nominal 4 inch size so they share a group,
    // and BOTH are selectable, which is the point of the change.
    expect(sel.options.length).toBe(1 + 3); // placeholder + all three body tubes
    // Scoped to the TUBE select: each motor mount now has its own size
    // pulldown, which carries a 'Standard sizes' optgroup of its own.
    expect(sel.querySelectorAll('optgroup').length).toBe(2); // 33.4 mm and 102 mm
    const loc = [...sel.options].find((o) => o.textContent?.includes('LOC 4.0in'))!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLSelectElement.prototype, 'value')!.set!;
      setter.call(sel, loc.value);
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    // 102 / 52 = 1.9615… — a reversed division gives 51.0 % and SHRINKS it.
    expect(text()).toContain('196.2 %');
    // …and the widget keeps the choice rather than snapping back, which is what
    // made it unusable from the keyboard.
    expect(sel.value).toBe(loc.value);
    expect(sel.value).not.toBe('');
  });

  it('a tube hidden behind the old "(+N more)" is selectable, and applies ITS OWN diameter', async () => {
    // The reported bug (2026-09-01a). The list showed ONE row per 0.1 mm bucket,
    // so 'Other dup' - the same nominal 4 inch size as 'LOC 4.0in' - had no
    // option of its own and could not be chosen at all. On the shipped data that
    // hid 1,094 of 1,309 body tubes; the owner's own Composite Warehouse
    // "4 Inch Airframe" sat 13th of 13 in its bucket, behind a label naming a
    // different manufacturer entirely.
    await render();
    const sel = host.querySelector('select') as HTMLSelectElement;
    const dup = [...sel.options].find((o) => o.textContent?.includes('Other dup'));
    expect(dup, 'the second tube in the 102 mm bucket needs its own option').toBeTruthy();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLSelectElement.prototype, 'value')!.set!;
      setter.call(sel, dup!.value);
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    // The distinguishing assertion: 0.10201 is applied, NOT the bucket's first
    // row (0.102). Both round to "196.2 %" on screen, so the percentage cannot
    // tell them apart - the applied geometry can.
    const applyBtn = [...host.querySelectorAll('button')]
      .find((b) => b.textContent?.includes('Scale to'))!;
    act(() => { applyBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const bt = applied!.tree.components[0]!.children![1]!;
    expect((bt['outerRadius'] as number) * 2).toBeCloseTo(0.10201, 9);
  });

  it('in inches, two group labels do not collapse onto the same number', async () => {
    // fmt(od, 2) in inches is 0.254 mm of resolution, so distinct sizes print
    // the same label - on the shipped catalogue 84 of 215 sizes shared a number
    // with another. The group heading is the ONLY thing telling one 4-inch
    // bucket from another, so it gets three decimals in inches.
    // 0.102 m = 4.016 in and 0.10201 m = 4.017 in: the same label at two
    // decimals (4.02 / 4.02), distinct at three. The mock has them in separate
    // 0.1 mm buckets only if they differ by >= 0.1 mm - they do not, so this
    // uses the 33.4 mm tube against a 4-inch one instead.
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({
      units: { length: 'in' },
    }));
    await render();
    const tubeSel = host.querySelector('#scale-tube') as HTMLSelectElement;
    const labels = [...tubeSel.querySelectorAll('optgroup')].map((g) => g.label);
    expect(labels.length).toBe(2);
    for (const l of labels) expect(l).toMatch(/in$/);
    // Three decimals, not two: "4.016 in", never "4.02 in".
    expect(labels.some((l) => /\d\.\d{3} in/.test(l)), `got ${labels.join(' / ')}`).toBe(true);
  });

  it('setting the factor any other way clears the catalogue choice', async () => {
    // The catalogue select names a tube; the factor box names a number. Once
    // the factor is changed from anywhere else, the select is naming a tube
    // whose OD contradicts the factor on screen. This was pasted into two
    // handlers and MISSED on the 0.5x / 2x buttons, which is the bug — so all
    // three entry points are exercised here, not just the one that had it.
    const pick = (sel: HTMLSelectElement) => act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLSelectElement.prototype, 'value')!.set!;
      // The first real tube, whatever index it has.
      setter.call(sel, sel.options[1]!.value);
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });

    // 1. the quick buttons — the entry point that lacked the clear
    await render();
    let sel = host.querySelector('select') as HTMLSelectElement;
    pick(sel);
    expect(sel.value).not.toBe('');
    const quick = [...host.querySelectorAll('button')].find((b) => b.textContent === '2×')!;
    act(() => { quick.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(sel.value, 'the 2× button must clear the catalogue choice').toBe('');
    expect(text()).toContain('200.0 %');

    // 2. typing a factor
    await render();
    sel = host.querySelector('select') as HTMLSelectElement;
    pick(sel);
    type(numberInputs()[0]!, '3');
    expect(sel.value, 'typing a factor must clear the catalogue choice').toBe('');

    // 3. typing a target diameter
    await render();
    sel = host.querySelector('select') as HTMLSelectElement;
    pick(sel);
    type(numberInputs()[1]!, '78');
    expect(sel.value, 'typing a diameter must clear the catalogue choice').toBe('');
  });

  it('the snap checkbox reaches the transform and changes the result', async () => {
    await render();
    const box = host.querySelector('input[type=checkbox]') as HTMLInputElement;
    expect(box, 'the mount is off-class at 2x, so the box must be offered').toBeTruthy();
    // A real click: React tracks the node's checked value, so assigning it
    // directly and firing 'change' never reaches onChange - the checkbox
    // looked ticked and the state stayed false, which is precisely the
    // "checkbox is inert" symptom this test exists to rule out.
    act(() => { box.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const btn = [...host.querySelectorAll('button')]
      .find((b) => b.textContent?.includes('Scale to'))!;
    act(() => { btn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    // The LIST must show the bore the user gets, or it contradicts the fit
    // verdict on the same line: 54.0, not the 54.8 it passed through.
    expect(text()).toContain('54 mm (2.126 in)');
    // DOWN, and the word is not decorative. 54.8 snaps to 54: both the bore and
    // the outer radius get SMALLER, and the copy said "snapped up" in every
    // case because the direction was hard-coded. This fixture is one of the two
    // the suite already had, and both of them snap downward — so the assertion
    // that pinned "up" was pinning the bug.
    expect(text()).toContain('snapped down from 54.8 mm');
    expect(text()).not.toContain('snapped up');
    // 27.4 mm bore x2 = 54.8, snapped to the standard 54: outer radius is
    // 54/2 + the scaled 0.8 mm wall = 28.6 mm.
    const mount = applied!.tree.components[0]!.children![1]!.children![0]!;
    expect(mount['outerRadius']).toBeCloseTo(0.054 / 2 + 0.0008 * 2, 12);
    // The note carries the direction too, and says the same thing the list
    // says — they are rendered from one `verdict`, not from two re-derivations.
    expect(applied!.notes.join(' ')).toContain('snapped down to the standard 54 mm');
  });

  it('the preview follows the snap setting, so a fixed warning disappears', async () => {
    // 27.4 mm bore at 1.9x is 52.1 mm - a 54 motor will not enter it - but
    // snapped the bore is exactly 54 and it fits. If the preview ignores the
    // checkbox it keeps warning about a problem the user has just solved.
    await render({ m: 0.054 });
    const [factor] = numberInputs();
    type(factor!, '1.9');
    expect(text()).toContain('no longer fit');
    const box = host.querySelector('input[type=checkbox]') as HTMLInputElement;
    act(() => { box.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(text()).not.toContain('no longer fit');
  });

  it('refuses a factor of 1 rather than committing a no-op undo step', async () => {
    await render();
    const [factor] = numberInputs();
    type(factor!, '1');
    const btn = [...host.querySelectorAll('button')]
      .find((b) => b.textContent?.includes('Scale to')) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });

  it('re-selecting the placeholder leaves the factor alone', async () => {
    // The placeholder is a real <option value="">, and `Number('')` is 0 — so
    // clearing the tube choice used to index tubeRows[0]. That list is sorted
    // ASCENDING by outside diameter, so it landed on the smallest tube in the
    // catalogue (here Estes BT-55 at 33.4 mm) and nothing reset it:
    // setFactorOffCatalogue only runs when the factor is edited elsewhere.
    // Found by the 2026-09-08 audit.
    await render();
    const sel = host.querySelector('select') as HTMLSelectElement;
    const setValue = (v: string) => {
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(
          HTMLSelectElement.prototype, 'value')!.set!;
        setter.call(sel, v);
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      });
    };
    const loc = [...sel.options].find((o) => o.textContent?.includes('LOC 4.0in'))!;
    setValue(loc.value);
    const chosen = [...host.querySelectorAll('button')]
      .find((b) => b.textContent?.includes('Scale to'))!.textContent;
    // Now clear it. The factor must be exactly what the 4 inch tube set, not
    // the 33.4 mm one — which on this design reads a different percentage.
    setValue('');
    const after = [...host.querySelectorAll('button')]
      .find((b) => b.textContent?.includes('Scale to'))!.textContent;
    expect(after, 'clearing the tube choice must not re-scale off tubeRows[0]')
      .toBe(chosen);
  });

  /**
   * Audit 2026-09-22: the target-diameter spinner stepped 1 in the DISPLAY
   * unit, so in metres one ▴ added a metre to the airframe (×11.2 on a 98 mm
   * rocket). It steps a millimetre's worth in every unit now.
   */
  it('the target-diameter spinner steps a millimetre in metres, not a metre', async () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { length: 'm' } }));
    await render();
    const [, target] = numberInputs();
    const up = target!.closest('.numfield')!.querySelector('button')!;
    act(() => { up.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    // (0.104 + 0.001) / 0.052, not (0.104 + 1) / 0.052 = 2123.1 %.
    expect(applyButton().textContent).toBe('Scale to 201.9 %');
  });

  it('Dec21:S3b-b10 focuses and steps from the full catalogue diameter in metres', async () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { length: 'm' } }));
    await render();
    const select = host.querySelector('select')!;
    const option = [...select.options].find(o => o.textContent?.includes('Other dup'))!;
    act(() => {
      select.value = option.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const target = numberInputs()[1]!;
    act(() => target.focus());
    expect(target.value).toBe('0.10201');
    act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })); });
    expect(target.value).toBe('0.10301');
  });

  /**
   * Audit 2026-09-22: nothing bounded the mount sizes or the factor. A 380 mm
   * custom bore previewed as "resized" in a 98 mm rocket and applied a motor
   * tube four times wider than the airframe around it; the Standard sizes list
   * took an oversized class the same way; and the target diameter and the
   * catalogue could set a factor the factor box itself refuses.
   *
   * This design at ×2: the body tube is 2 × 49 = 98 mm inside and the mount's
   * scaled walls are 1.6 mm, so the widest bore that fits is 98 − 3.2 = 94.8 mm.
   */
  describe('bounds', () => {
    it('round 2 refuses a chosen bore when the scaled wall reaches the radius limit', async () => {
      await render({}, { components: [{ type: 'bodytube', outerRadius: 0.025, thickness: 0.001 },
        { type: 'innertube', id: 'm', motorMount: true, outerRadius: 800, thickness: 600 }] });
      pick(mountSelect(), 'c54');
      expect(applyButton().disabled).toBe(true);
      expect(text()).toContain("exceeds the property field's hard limit");
      act(() => applyButton().click());
      expect(applied).toBeNull();
    });
    it.each([0.04, 0.96])('shows an accepted sub-mm bore limit (%s mm)', async maxBoreMm => {
      const design: RocketTree = { components: [{ type: 'bodytube', outerRadius: (maxBoreMm + 0.4) / 4000,
        thickness: 0.00005, children: [{ type: 'innertube', id: 'm', motorMount: true,
          outerRadius: 0.00006, thickness: 0.00005 }] }] };
      await render({}, design);
      pick(mountSelect(), 'custom');
      const hint = text().match(/at most ([\d.]+) mm \([\d.]+ in\) fits/);
      expect(hint).not.toBeNull();
      const displayed = Number(hint![1]);
      expect(displayed).toBeGreaterThan(0);
      expect(displayed).toBeLessThanOrEqual(maxBoreMm + 1e-6);
      type(customBore(), String(displayed));
      expect(customBore().getAttribute('aria-invalid')).toBeNull();
      type(customBore(), String(maxBoreMm === 0.04 ? 0.03 : maxBoreMm / 2));
      expect(customBore().getAttribute('aria-invalid')).toBeNull();
      type(customBore(), '1');
      expect(customBore().getAttribute('aria-invalid')).toBe('true');
    });
    it('keeps choices applicable and explains an unresolved transition bore', async () => {
      const design: RocketTree = { components: [{ type: 'stage', children: [
        { type: 'transition', foreRadius: 0.03, length: 0.05 },
        { type: 'transition', aftRadius: 0.05, length: 0.2, thickness: 0.001,
          children: [{ type: 'tubecoupler', thickness: 0.001, length: 0.2, children: [{
            type: 'innertube', id: 'm', motorMount: true, outerRadius: 0.015,
            thickness: 0.0005, length: 0.15,
          }] }] },
      ] }] };
      await render({}, design);
      expect(text()).toContain('Available bore is unknown');
      expect(text()).not.toContain('NaN');
      expect(text()).not.toContain('has no room left');
      const snap = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      act(() => snap.click());
      expect(applyButton().disabled).toBe(false);
      expect([...mountSelect().options].find(o => o.value === 'c54')!.disabled).toBe(false);
      pick(mountSelect(), 'c54');
      expect(applyButton().disabled).toBe(false);
      pick(mountSelect(), 'custom');
      type(customBore(), '38');
      expect(applyButton().disabled).toBe(false);
      type(customBore(), '2500000');
      expect(customBore().getAttribute('aria-invalid')).toBe('true');
      expect(text()).not.toContain('2500000 mm');
      act(() => applyButton().click());
      expect(applied).not.toBeNull();
      expect(findNode(applied!.tree, 'm')!['outerRadius']).toBeCloseTo(0.02, 9);
    });
    it('blocks an enclosed 98 mm choice after its enclosing mount shrinks to 54 mm', async () => {
      const design: RocketTree = { components: [{ type: 'bodytube', outerRadius: 0.15, thickness: 0.001,
        children: [{ type: 'innertube', id: 'outer', motorMount: true, outerRadius: 0.04,
          thickness: 0.001, children: [{ type: 'tubecoupler', thickness: 0.001,
            children: [{ type: 'innertube', id: 'inner', motorMount: true, outerRadius: 0.015,
              thickness: 0.0005 }] }] }] }] };
      await render({}, design);
      const choose = (id: string, value: string) => act(() => {
        const select = host.querySelector<HTMLSelectElement>(`#mount-size-${id}`)!;
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      choose('inner', 'c98');
      choose('outer', 'c54');
      expect(text()).toContain('at most 48 mm (1.89 in) does');
      expect(applyButton().disabled).toBe(true);
      const inner = host.querySelector<HTMLSelectElement>('#mount-size-inner')!;
      expect([...inner.options].find(o => o.value === 'c98')!.disabled).toBe(true);
      act(() => applyButton().click());
      expect(applied).toBeNull();
      choose('inner', 'c38');
      expect(applyButton().disabled).toBe(false);
      act(() => applyButton().click());
      const outer = applied!.tree.components[0]!.children![0]!;
      expect(outer['outerRadius']).toBeCloseTo(0.029, 12);
      expect(outer.children![0]!.children![0]!['outerRadius']).toBeCloseTo(0.020, 12);
    });
    const mountSelect = () => host.querySelector<HTMLSelectElement>('#mount-size-m')!;
    const customBore = () =>
      host.querySelector<HTMLInputElement>('input[aria-label^="Custom mount bore"]')!;
    const pick = (el: HTMLSelectElement, v: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, v);
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const mountOf = (r: ScaleResult) => r.tree.components[0]!.children![1]!.children![0]!;

    it('S3b-g2 resets an empty custom bore to the applied value on blur', async () => {
      await render();
      pick(mountSelect(), 'custom');
      type(customBore(), '38');
      type(customBore(), '');
      expect(customBore().value).toBe('');
      act(() => customBore().blur());
      expect(customBore().value).toBe('38');
      expect(customBore().getAttribute('aria-invalid')).toBeNull();
    });

    it('S3b-g2 accepts a decimal comma without applying a partial prefix', async () => {
      await render();
      pick(mountSelect(), 'custom');
      type(customBore(), '38,5');
      expect(customBore().getAttribute('aria-invalid')).toBeNull();
      expect(text()).toContain('the 38.5 mm (1.516 in) mount you chose');
      act(() => applyButton().click());
      expect((mountOf(applied!)['outerRadius'] as number) * 2).toBeCloseTo(0.0385 + 0.0032, 9);
    });

    it('S3b-2 converts an inch custom bore to stored millimetres', async () => {
      localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { motorDimensions: 'in' } }));
      await render(); pick(mountSelect(), 'custom');
      expect(customBore().getAttribute('aria-label')).toContain(', in');
      type(customBore(), '1.5');
      expect(customBore().getAttribute('aria-invalid')).toBeNull();
      act(() => applyButton().click());
      expect((mountOf(applied!)['outerRadius'] as number) * 2).toBeCloseTo(0.0381 + 0.0032, 9);
    });

    it.each([
      { action: 'click', unit: 'in', step: 0.05, mmPerUnit: 25.4 },
      { action: 'ArrowUp', unit: 'in', step: 0.05, mmPerUnit: 25.4 },
      { action: 'ArrowUp', unit: 'mm', step: 1, mmPerUnit: 1 },
    ])('S3b-g5 steps a 29 mm custom bore by $step $unit with $action', async ({ action, unit, step, mmPerUnit }) => {
      localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { motorDimensions: unit } }));
      const design = tree();
      const body = findNode(design, 'b')!;
      body['outerRadius'] = 0.014;
      body['thickness'] = 0.0005;
      const mount = findNode(design, 'm')!;
      mount['outerRadius'] = 0.00775;
      mount['thickness'] = 0.0005;
      await render({}, design);
      type(numberInputs()[0]!, '2');
      pick(mountSelect(), 'custom');
      const bore = customBore();
      if (action === 'ArrowUp') {
        act(() => bore.focus());
        expect(document.activeElement).toBe(bore);
      }
      const before = Number(bore.value);
      expect(before * mmPerUnit).toBeCloseTo(29, 1);
      act(() => {
        if (action === 'click') bore.closest('.numfield')!.querySelector('button')!.click();
        else bore.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      });
      expect(Number(bore.value) - before).toBeCloseTo(step, 3);
      act(() => applyButton().click());
      expect(mountOf(applied!)['outerRadius']).toBeCloseTo((29 + step * mmPerUnit) / 2000 + 0.001, 6);
    });

    it.each([9, 13, 18, 26, 36])('S3b-2 keeps an entered %i mm bore exact in the scale choices', async boreMm => {
      const scale = vi.spyOn(scaleModel, 'scaleRocket');
      try {
        await render(); pick(mountSelect(), 'custom'); type(customBore(), String(boreMm));
        act(() => applyButton().click());
        expect(scale.mock.calls.at(-1)?.[2]?.mountChoices?.['m']).toEqual({ boreMm });
      } finally { scale.mockRestore(); }
    });

    it('refuses a custom bore wider than the body tube it sits in', async () => {
      await render();
      pick(mountSelect(), 'custom');
      type(customBore(), '380');
      expect(customBore().getAttribute('aria-invalid')).toBe('true');
      expect(text()).not.toContain('380.0 mm mount you chose');
      expect(text()).toContain('at most 94.8 mm');
      type(customBore(), '94');
      expect(customBore().getAttribute('aria-invalid')).toBeNull();
      expect(text()).toContain('the 94 mm (3.701 in) mount you chose');
      type(customBore(), '95');
      expect(customBore().getAttribute('aria-invalid')).toBe('true');
      act(() => { applyButton().dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      // The last size that fitted is the one applied, inside the 98 mm bore.
      const mt = mountOf(applied!);
      expect((mt['outerRadius'] as number) * 2).toBeCloseTo(0.094 + 0.0032, 9);
    });

    it('greys out a standard size that would not fit, and keeps the ones that do', async () => {
      await render();
      const opt = (v: string) => [...mountSelect().options].find((o) => o.value === v)!;
      for (const big of ['c98', 'c132', 'c152']) expect(opt(big).disabled, big).toBe(true);
      for (const ok of ['c54', 'c75']) expect(opt(ok).disabled, ok).toBe(false);
    });

    it('will not apply a snap that makes a mount wider than its body tube', async () => {
      // A mount that nearly fills its tube: 46.4 mm bore, 48 mm outside, in a
      // 49 mm bore. At ×1.13 the scaled bore is 52.43 mm and the room
      // (49 − 1.6) × 1.13 = 53.56 mm, but the nearest standard size is 54.
      const tight = tree();
      const mt = tight.components[0]!.children![1]!.children![0]!;
      mt['outerRadius'] = 0.024;
      await render({}, tight);
      type(numberInputs()[0]!, '1.13');
      const snap = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      act(() => { snap.click(); });
      expect(text()).toContain('snapped up from 52.432 mm (2.064 in)');
      expect(text()).toContain('at most 53.562 mm (2.109 in)');
      expect(applyButton().disabled).toBe(true);
      // Nearest is not offered as a choice either, and the scaled size still is.
      expect([...mountSelect().options].find((o) => o.value === 'nearest')!.disabled).toBe(true);
      pick(mountSelect(), 'scaled');
      expect(applyButton().disabled).toBe(false);
    });

    it('blocks an off-axis snap whose tube would hit the scaled airframe wall', async () => {
      const design = tree();
      const airframe = findNode(design, 'b')!;
      airframe['outerRadius'] = 0.027;
      airframe['thickness'] = 0.001;
      const mount = findNode(design, 'm')!;
      mount['outerRadius'] = 0.0145;
      mount['thickness'] = 0.001;
      mount['radialPosition'] = 0.013;
      await render({}, design);
      type(numberInputs()[0]!, '1.99');
      act(() => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
      expect([...mountSelect().options].find(o => o.value === 'c54')?.disabled).toBe(true);
      expect(applyButton().disabled).toBe(true);
      act(() => applyButton().click());
      expect(applied).toBeNull();
      pick(mountSelect(), 'c38');
      expect(applyButton().disabled).toBe(false);
      act(() => applyButton().click());
      expect(mountOf(applied!)['outerRadius']).toBeCloseTo(0.019 + 0.00199, 12);
    });

    it('offers only mount sizes that fit the imported transition around it', async () => {
      const design = tree();
      const airframe = findNode(design, 'b')!;
      airframe.type = 'transition';
      airframe['foreRadius'] = 0.025;
      airframe['aftRadius'] = 0.025;
      airframe['thickness'] = 0.001;
      findNode(design, 'm')!['thickness'] = 0.001;
      await render({}, design);
      const option = (value: string) => [...mountSelect().options].find(o => o.value === value)!;
      expect(option('c98').disabled).toBe(true);
      expect(option('c75').disabled).toBe(false);
      expect(text()).not.toContain('Available bore is unknown');
      pick(mountSelect(), 'c75');
      act(() => applyButton().click());
      expect(mountOf(applied!)['outerRadius']).toBeCloseTo(0.0375 + 0.002, 12);
    });

    it('refuses a 75 mm mount bore when its outer wall crosses the aft shoulder', async () => {
      const design = tree();
      const airframe = findNode(design, 'b')!;
      Object.assign(airframe, { type: 'transition', length: 0.2, foreRadius: 0.025, aftRadius: 0.025,
        thickness: 0.001, aftShoulderLength: 0.04, aftShoulderRadius: 0.02, aftShoulderThickness: 0.001 });
      Object.assign(findNode(design, 'm')!, { length: 0.04, thickness: 0.001, position: { method: 'top', offset: 0.18 } });
      await render({}, design);
      expect([...mountSelect().options].find(o => o.value === 'c75')?.disabled).toBe(true);
      pick(mountSelect(), 'custom');
      type(customBore(), '71');
      expect(customBore().getAttribute('aria-invalid')).toBeNull();
      type(customBore(), '75');
      expect(customBore().getAttribute('aria-invalid')).toBe('true');
      act(() => applyButton().click());
      expect(mountOf(applied!)['outerRadius']).toBeCloseTo(0.0375, 12);
    });

    it('inside a SOLID tube no size fits, and Custom… resizes nothing', async () => {
      // A tube ticked Solid (filled) has no bore, so there is no room around
      // the mount. It read 0 less the mount's two walls, -3.2 mm at ×2: the
      // box said "at most -3.2 mm", Custom… seeded a -4 mm bore with Apply on,
      // and Apply wrote the mount a NEGATIVE outer radius (-0.4 mm).
      const solid = tree();
      solid.components[0]!.children![1]!['filled'] = true;
      await render({}, solid);
      const opt = (v: string) => [...mountSelect().options].find((o) => o.value === v)!;
      for (const v of ['nearest', 'c6', 'c24', 'c54']) expect(opt(v).disabled, v).toBe(true);
      expect(opt('scaled').disabled).toBe(false);
      pick(mountSelect(), 'custom');
      // Today's bore, 54.8 mm to the millimetre — marked invalid, chosen for nothing.
      expect(customBore().value).toBe('55');
      expect(customBore().getAttribute('aria-invalid')).toBe('true');
      expect(text()).toContain('no size fits inside the part around it, which is solid (filled)');
      expect(text()).not.toContain('mount you chose');
      expect(text()).not.toMatch(/-\d[\d.]* mm/);
      act(() => { applyButton().dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      // The mount keeps its scaled size: the design's own geometry.
      expect(mountOf(applied!)['outerRadius'] as number).toBeCloseTo(0.0145 * 2, 9);
    });

    it('inside a SOLID tube a snap is refused, and the refusal says why', async () => {
      const solid = tree();
      solid.components[0]!.children![1]!['filled'] = true;
      await render({}, solid);
      act(() => { host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
      expect(applyButton().disabled).toBe(true);
      expect(text()).toContain('that part is solid (filled), so no size does. Choose the scaled size.');
      expect(text()).not.toMatch(/-\d[\d.]* mm/);
      pick(mountSelect(), 'scaled');
      expect(applyButton().disabled).toBe(false);
    });

    it('refuses a typed target diameter past the factor box’s own 100×', async () => {
      await render();
      const [, target] = numberInputs();
      act(() => target!.focus());
      type(target!, '6000'); // 6000 / 52 = 115×
      expect(target!.getAttribute('aria-invalid')).toBe('true');
      expect(applyButton().textContent).toBe('Scale to 200.0 %');
    });

    it('will not apply a catalogue factor outside 0.01–100', async () => {
      // A 1 mm model: the 102 mm catalogue tube is ×102.
      const tiny: RocketTree = {
        name: 'tiny',
        components: [{
          type: 'stage', id: 's', children: [
            { type: 'bodytube', id: 'b', length: 0.02, outerRadius: 0.0005, thickness: 0.0001 } as ComponentNode,
          ],
        } as ComponentNode],
      };
      await render({}, tiny);
      const sel = host.querySelector('#scale-tube') as HTMLSelectElement;
      pick(sel, [...sel.options].find((o) => o.textContent?.includes('LOC 4.0in'))!.value);
      expect(applyButton().textContent).toBe('Scale to 10200.0 %');
      expect(applyButton().disabled).toBe(true);
      expect(text()).toContain('between 0.01× and 100×');
      // D7 §5, X03: "not applied" in words beside the refusal.
      expect(text()).toContain('Nothing is scaled until then.');
    });
  });

  it('closes on a backdrop click, not on a text selection dragged off the card', async () => {
    // Audit 2026-09-22 (useBackdropClose): the click after a drag lands on the
    // backdrop, the nearest element holding both the press and the release.
    await render();
    const backdrop = host.querySelector('.prefs-overlay')!;
    const heading = host.querySelector('[role="dialog"] h2')!;
    const gesture = (down: Element, up: Element) => act(() => {
      down.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      up.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    gesture(heading, backdrop);
    expect(closes).toBe(0);
    gesture(backdrop, backdrop);
    expect(closes).toBe(1);
  });

  it('says there is nothing to scale when the design has no airframe', async () => {
    act(() => {
      root.render(
        <PrefsProvider>
          <ScaleDialog
            tree={{ name: 'empty', components: [] }}
            assignedMotorDiameters={{}}
            onApply={() => {}}
            onSaveBackup={() => {}}
            onClose={() => {}}
          />
        </PrefsProvider>,
      );
    });
    await flush();
    expect(text()).toContain('nothing to scale');
    expect([...host.querySelectorAll('button')].some((b) => b.textContent?.includes('Scale to')))
      .toBe(false);
  });
});

describe('B6 scaled freeform outlines are checked before Apply', () => {
  it.each([
    [[0, 0], [0.026, 0.01], [0.027, 0.02], [0.03, 0]],
    [[0, 0], [0.03, 0.01], [0.04, 0]],
  ])('blocks rejected or silently clamped fins and recovers at a smaller factor', async (...points) => {
    const design = tree();
    design.components[0]!.children![1]!.children = [{ type: 'freeformfinset', name: 'Oversize fins', points } as ComponentNode];
    await render({}, design);
    type(numberInputs()[0]!, '100');
    expect(applyButton().disabled).toBe(true);
    expect(host.querySelector('.scale-fin-alert[role="alert"]')!.textContent).toContain('Oversize fins');
    act(() => applyButton().click());
    expect(applied).toBeNull();
    type(numberInputs()[0]!, '2');
    expect(applyButton().disabled).toBe(false);
    expect(alertTexts()).toEqual([]);
    act(() => applyButton().click());
    expect(applied).not.toBeNull();
  });
});

it.each(['constructor', '__proto__', 'toString'])('S3b-1: renders and edits a restored mount named %s', async (id) => {
  const design = tree();
  design.components[0]!.children![1]!.children![0]!.id = id;
  await render({}, design);
  expect(text()).not.toContain('NaN');
  const select = [...host.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'custom'))!;
  expect(select.value).not.toBe('custom');
  act(() => { select.value = 'custom'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  act(() => { select.value = 'scaled'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(select.value).toBe('scaled');
  expect(applyButton().disabled).toBe(false);
});

it('keeps standard 75/76-mm class names and brackets the scaled-size option', async () => {
  const design: RocketTree = { components: [{ type: 'bodytube', id: 'body', length: 1, outerRadius: 0.1, thickness: 0.001,
    children: [{ type: 'innertube', id: 'mount', length: 0.3, outerRadius: 0.0385, thickness: 0.001, motorMount: true }] }] };
  await render({}, design);
  type(numberInputs()[0]!, '1.01');
  const nearest = host.querySelector<HTMLOptionElement>('option[value="nearest"]');
  expect(nearest?.textContent).toBe('Nearest standard (75/76 mm)');
  const scaled = host.querySelector<HTMLOptionElement>('option[value="scaled"]');
  expect(scaled?.textContent).toMatch(/^Scaled size \([\d.]+ mm \[[\d.]+ in\]\)$/);
});


it('shows the freeform scaling refusal in preferred inches and counterpart millimetres', async () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { length: 'in' } }));
  const t = tree();
  t.components[0]!.children![1]!.children!.push({ type: 'freeformfinset', name: 'Fins',
    points: [[0, 0], [1.3, 0.5], [1.35, 1], [1.5, 0]], thickness: 0.003, crossSection: 'airfoil' });
  await render({}, t);
  type(numberInputs()[0]!, '2');
  expect(text()).toContain('98.425 in (2500 mm)');
  expect(applyButton().disabled).toBe(true);
});


it.each(['mm', 'in'])('keeps a close mount overflow ordered in both systems (%s)', async unit => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { length: unit, motorDimensions: unit } }));
  const t = tree();
  const body = t.components[0]!.children![1]!;
  body['outerRadius'] = 28.9996 / 4000 + 0.0015 + 0.0008;
  body.children![0]!['outerRadius'] = 0.0078;
  await render({}, t);
  act(() => { host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
  expect(applyButton().disabled).toBe(true);
  if (text().includes('The mount is just over')) {
    const refusal=text().match(/The mount is just over the (.+?) maximum bore and does not fit/)!;
    expect(refusal).not.toBeNull();
    expect([...refusal[1]!.matchAll(/[0-9.]+ (?:mm|in)/g)]).toHaveLength(2);
    return;
  }
  const refusal = text().match(/A ([\d.]+ (?:mm|in) \([\d.]+ (?:mm|in)\)) mount does not fit inside the\s+part around it once scaled — at most (.+?) does\./)!;
  expect(refusal).not.toBeNull();
  const nums = refusal.slice(1).map(s => [...s.matchAll(/([0-9.]+) (?:mm|in)/g)].map(m => Number(m[1])));
  expect(nums[0]!.some((n,i)=>n>nums[1]![i]!)).toBe(true);
  for (const i of [0, 1]) expect(nums[0]![i]).toBeGreaterThanOrEqual(nums[1]![i]!);
});

it('Dec26 S4a-b7 makes the descent estimate conditional in the preview and apply receipt', async () => {
  const design = tree();
  design.components[0]!.children![1]!.children!.push({ type: 'parachute', id: 'chute', diameter: 0.1 });
  await render({}, design);
  type(numberInputs()[0]!, '0.5');
  expect(text()).toContain('If landing mass scaled with the cube');
  act(() => applyButton().click());
  expect(applied?.notes.join(' ')).toContain('If landing mass scaled with the cube');
  expect(applied?.notes.join(' ')).toContain('0.71×');
});
