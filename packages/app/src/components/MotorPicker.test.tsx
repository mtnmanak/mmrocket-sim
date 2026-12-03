// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { MotorPicker, MOTOR_PICKER_LABEL } from './MotorPicker.js';
import * as motorLoad from '../services/motorLoad.js';

/**
 * Quick Picks, ruled by Eric on 2026-09-21 (`issues-2026-09-18a` item 15):
 * offered only while the design is still the untouched starter rocket, and
 * filtered to what the mount takes. This component had NO test file at all,
 * which is how a 24 mm D12 came to be offered on an 18 mm mount for 91
 * releases while the browser refused it the whole time.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
});

const render = (props: { boreMm: number; showQuickPicks: boolean; selectedLabel?: string;
  beginSelection?: () => (() => boolean) & { settled?: () => void };
  recoveryAdviceFor?: (delay: number, auto: boolean) => string | null }) => {
  act(() => root.render(
    <PrefsProvider>
      <MotorPicker
        mountDiameterMm={props.boreMm}
        maxMotorLengthM={null}
        selectedLabel={props.selectedLabel ?? ''}
        onSelect={() => {}}
        beginSelection={props.beginSelection}
        showQuickPicks={props.showQuickPicks}
        recoveryAdviceFor={props.recoveryAdviceFor}
      />
    </PrefsProvider>,
  ));
};

/** The select the words "Quick picks" reach: the DOM's own `label.control`. */
const quickPicks = (): HTMLSelectElement | null =>
  ([...host.querySelectorAll('label')].find((l) => l.textContent === 'Quick picks')?.control ?? null) as
    HTMLSelectElement | null;

const options = (): string[] => [...(quickPicks()?.options ?? [])].map((o) => o.textContent ?? '');

it('renders the exported label used by motor import notes', () => {
  render({ boreMm: 18, showQuickPicks: false });
  expect(host.querySelector('button.file-btn')?.textContent?.trim()).toBe(`🔎 ${MOTOR_PICKER_LABEL}`);
});

it.each(['failure', 'cancel', 'changed delay'])('r5 reports browser selection loading until %s', async outcome => {
  let fail!: (error: Error) => void;
  const gate = new Promise<never>((_, reject) => { fail = reject; });
  vi.spyOn(motorLoad, 'loadMotorForMount').mockReturnValueOnce(gate);
  let pending = false;
  const beginSelection = () => {
    pending = true;
    return Object.assign(() => true, { settled: () => { pending = false; } });
  };
  render({ boreMm: 18, showQuickPicks: true, beginSelection });
  act(() => { [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Browse motors'))!.click(); });
  const row = [...host.querySelectorAll<HTMLTableRowElement>('tbody tr')]
    .find(tr => tr.cells[1]?.textContent === 'Estes' && tr.cells[0]?.textContent?.trim() === 'C6')!;
  act(() => row.click());
  await act(async () => { host.querySelector<HTMLButtonElement>('.motor-load-row button')!.click(); });
  expect(pending).toBe(true);
  if (outcome === 'cancel') {
    act(() => { [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Close'))!.click(); });
    expect(pending).toBe(false);
  }
  if (outcome === 'changed delay') {
    act(() => {
      const delay = host.querySelector<HTMLSelectElement>('.motor-load-row select')!;
      delay.value = '0'; delay.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(pending).toBe(false);
  }
  await act(async () => { fail(new Error('motor unavailable')); await gate.catch(() => {}); });
  expect(pending).toBe(false);
}, 30_000);

it('W2-WARN keeps recovery ownership advice when opening the motor browser', () => {
  render({ boreMm: 18, showQuickPicks: true, recoveryAdviceFor: (delay, auto) => delay === 0 && !auto ? 'Recovery at burnout.' : null });
  act(() => { [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Browse motors'))!.click(); });
  const row = [...host.querySelectorAll<HTMLTableRowElement>('tbody tr')]
    .find(tr => tr.cells[1]?.textContent === 'Estes' && tr.cells[0]?.textContent?.trim() === 'C6')!;
  expect(row).toBeTruthy();
  act(() => row.click());
  const delay = host.querySelector<HTMLSelectElement>('.motor-load-row select')!;
  act(() => { delay.value = '0'; delay.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(host.querySelector('.message-caution')?.textContent).toContain('Recovery at burnout.');
});

describe('Quick Picks — offered only on the untouched starter rocket', () => {
  it('lists picks when the design is still pristine', () => {
    render({ boreMm: 18, showQuickPicks: true });
    expect(quickPicks()?.tagName).toBe('SELECT');
    expect(host.textContent).toContain('Quick picks');
  });

  it('replaces the dropdown with a plain readout once the design is touched', () => {
    render({ boreMm: 18, showQuickPicks: false, selectedLabel: 'AeroTech J460T' });
    expect(host.querySelector('select')).toBeNull();
    // The dropdown's placeholder was the only place this card named the motor,
    // so the readout has to keep naming it — hiding the field outright would
    // strip the motor's name off every mount card.
    expect(host.textContent).toContain('AeroTech J460T');
    expect(host.textContent).toContain('Motor');
  });

  it('says so plainly when a touched design has no motor on the mount', () => {
    render({ boreMm: 18, showQuickPicks: false });
    expect(host.textContent).toContain('— no motor —');
  });

  it('keeps the browser button either way — blanking the picks must not remove the way to get a motor', () => {
    render({ boreMm: 18, showQuickPicks: false });
    expect(host.textContent).toContain('Browse motors');
    render({ boreMm: 18, showQuickPicks: true });
    expect(host.textContent).toContain('Browse motors');
  });
});

describe('Quick Picks — filtered to the mount bore', () => {
  it('drops the 24 mm D12 on the starter rocket’s 18 mm mount', () => {
    // The live defect: defaultTree()'s mount is outerRadius 0.0095 / wall
    // 0.0005, so bore = 18 mm, and MOUNT_TOLERANCE_MM is 1.
    render({ boreMm: 18, showQuickPicks: true });
    const o = options().join(' ');
    expect(o).toContain('A8-3');
    expect(o).toContain('B6-4');
    expect(o).toContain('C6-5');
    expect(o).not.toContain('D12');
  });

  it('offers all four on a 24 mm mount', () => {
    render({ boreMm: 24, showQuickPicks: true });
    const o = options().join(' ');
    for (const d of ['A8-3', 'B6-4', 'C6-5', 'D12-5']) expect(o).toContain(d);
  });

  it('falls back to the readout when nothing fits at all', () => {
    // A 13 mm mount takes none of the four; an empty dropdown would be worse
    // than none, so the field becomes the readout.
    render({ boreMm: 10, showQuickPicks: true, selectedLabel: 'Estes A10-3T' });
    expect(host.querySelector('select')).toBeNull();
    expect(host.textContent).toContain('Estes A10-3T');
  });
});

/**
 * Audit 2026-09-30, the class of the Preferences selects: "Quick picks" was a
 * bare <label> beside a select named by an aria-label repeating its words, the
 * label tied to nothing, and over the readout "Motor" was a <label> with no
 * control at all. Neither showed to jsx-a11y: the label held an expression.
 */
describe('Quick Picks — the words on screen name the field', () => {
  it('the Quick picks label is its select’s, and the select has no second name', () => {
    render({ boreMm: 18, showQuickPicks: true });
    const select = quickPicks();
    expect(select?.tagName).toBe('SELECT');
    expect(select!.hasAttribute('aria-label')).toBe(false);
    for (const l of host.querySelectorAll('label')) {
      expect(l.control, `"${l.textContent}" labels nothing`).not.toBeNull();
    }
  });

  it('over the readout, "Motor" is a caption, not a label that labels nothing', () => {
    render({ boreMm: 18, showQuickPicks: false, selectedLabel: 'AeroTech J460T' });
    for (const l of host.querySelectorAll('label')) {
      expect(l.control, `"${l.textContent}" labels nothing`).not.toBeNull();
    }
    expect(host.querySelector('.field-caption')?.textContent).toBe('Motor');
  });
});
